import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = { operation_id: 'manage', document_id: 'doc-1', workflow_id: 'wf-1' };
const op = () => findStudioOp('dock_connection_manage');

test('the Dock registers a connection inventory operation for read-only modules', () => {
  const { workspaceContext } = createStudioFixture({ readOnly: true });
  assert.ok(op(), 'dock_connection_manage is registered');
  const prepared = op().prepare({ ...request, action: 'list' }, workspaceContext);
  assert.equal(prepared.browserTask.readOnly, true);
  assert.equal(op().action.action_key, 'connection.manage');
});

const sqlite = 'bg-vendor-icon-sqliteunidacdbconnection';
const rest = 'bg-vendor-icon-restclientconnection';
const xsd = 'bg-vendor-icon-xsdfilesconnection';
const id = n => 'd0000000-0000-4000-8000-' + String(n).padStart(12, '0');

function connectionFixture({ cards = [{}], readOnly = false, consumer, consumerEngine, submodel, accessError = false,
  testResult = 'success', deleteMessage, missingCrumb = false, storeOptions, filtered = [], collapsed = [],
  lock = false, menuBuffer = false, recycleRow = false } = {}) {
  const f = createStudioFixture({ readOnly });
  const { document, globals, pkg, workflow, controller, components } = f;
  const model = controller.FController;
  const { workflow_ref: ref } = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = ref.prefix;
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} };
  const connections = module.FConnectionsNode;
  workflow.ParentNode = module;
  class VariablesNode {}
  class ModelGenericNodeTreeNode {}
  globals.bg.app.ModelGenericNodeTreeNode = ModelGenericNodeTreeNode;
  const treeItems = [new VariablesNode()];
  const nodes = [{ data: new VariablesNode() }];
  if (submodel === 'tree') treeItems.push(new ModelGenericNodeTreeNode());
  if (submodel === 'diagram') nodes.push({ FIconCls: 'bg-vendor-icon-modelgeneric', data: {} });
  if (consumer) nodes.push({ FGuid: id(90), GetData: async () => ({ Component: {} }) });
  workflow.FSubNodes = { FItems: submodel === 'unavailable' ? undefined : treeItems };
  model.FDiagram = { FNodes: { FCollection: nodes } };
  globals.bg.IBGReferenceNodeComponent = {};

  // FakeElement supports exact attributes. Add the CSS attribute operators used by this view.
  const adapt = root => {
    const query = root.querySelectorAll.bind(root);
    root.querySelectorAll = css => {
      const match = /^\[data-tid([\^$*])="([^"]*)"\]$/.exec(css);
      if (!match) return query(css);
      const [, op, operand] = match;
      const method = { '^': 'startsWith', '$': 'endsWith', '*': 'includes' }[op];
      return query('[data-tid]').filter(el => el.getAttribute('data-tid')[method](operand));
    };
    return root;
  };
  adapt(document.body);
  const el = (parent, tid, text = '', options = {}) => adapt(f.addElement(parent, 'div', { tid, text, ...options }));
  const cmp = element => components.get(element.id);
  const body = document.body, gestures = [];
  let tick = Date.now(), chosen = [], nextId = cards.length + 1, backgroundAttempt;
  let lockedUntil = 0, modalLock = false;
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  const handlers = new Map();
  const control = (parent, tid, caption, fn, native = {}) => {
    const node = el(parent, tid, caption, { ext: native });
    handlers.set(node, fn);
    return node;
  };
  const moduleRoot = el(body, 'module');
  const listRoot = el(body, 'connections');
  const listEl = control(listRoot, prefix + ';ConnectionsViewWizard;cntTile;ListView', '', () => {});
  const gridEl = control(listEl, null, '', options => {
    assert.deepEqual({ ...options }, { button: 2, bubbles: true, cancelable: true });
    if (menuBuffer && backgroundAttempt === undefined) {
      backgroundAttempt = tick;
      return;
    }
    if (menuBuffer) assert.ok(tick - backgroundAttempt >= 250);
    openMenu(true);
  });
  const tabCard = el(body, 'MF;TF-1');
  f.card.el = { dom: tabCard };
  const modal = (tid, text, options) => {
    const node = el(body, tid, text, options);
    listRoot.classList.add('bg-mask-message');
    if (lock) tabCard.classList.add('bg-mask-message');
    modalLock = lock;
    return [node, () => {
      node.remove();
      if (!body.querySelectorAll('.x-window').some(window => window.checkVisibility())) {
        listRoot.classList.remove('bg-mask-message');
        tabCard.classList.remove('bg-mask-message');
        modalLock = false;
      }
    }];
  };
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), { FView: { el: { dom: listRoot } }, FCustomItems: {} });
  const lockQueue = Symbol('LockQueue');
  view.FView[lockQueue] = { get IsEmpty() { return !modalLock && tick >= lockedUntil; } };
  const moduleView = { FView: { el: { dom: moduleRoot } } };
  const navigate = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
    if (node === connections && lock) lockedUntil = tick + 240;
    gestures.push(node === workflow ? 'scenario' : node === module ? 'module' : 'connections');
  };
  const rowElements = new Map(), records = [];
  const visibleMenu = () => document.querySelectorAll('.x-menu').find(menu => menu.checkVisibility());
  function addCard(spec, n) {
    const {
      guid = id(n), title = 'Cache', group = 'SQLite', icon = sqlite, status = 0, path = '',
      deletable = true, auto = false, visibility = 0, hasName = false, publicName = '', activationError = false,
    } = spec;
    const record = { data: { Title: title, Group: group, IconCls: icon, ConnectionStatus: status, ConnectionPath: path,
      Deletable: deletable, GeneratedTitle: auto, hasName, publicName, activationError, Data: { Guid: Promise.resolve('{' + guid.toUpperCase() + '}'), Visibility: Promise.resolve(visibility) } } };
    records.push(record);
    const node = control(gridEl, 'row-' + n, title, opts => {
      assert.ok(view.FView[lockQueue].IsEmpty);
      if (opts.button !== 'right' || !chosen.includes(record)) chosen = [record];
      if (opts.button === 'right') openMenu();
    });
    if (collapsed.includes(n)) node.style.display = 'none';
    rowElements.set(record, node);
    return record;
  }
  cards.forEach((card, i) => addCard(card, i + 1));
  globals.safeCast = async () => {
    if (consumerEngine !== undefined) return { Engine: Promise.resolve(consumerEngine) };
    const guids = await Promise.all(records.map(record => record.data.Data.Guid));
    const sourceExists = guids.some(guid => guid.toLowerCase() === '{' + consumer + '}');
    return { Engine: Promise.resolve({ ReferencedNode: sourceExists ? { Guid: Promise.resolve(consumer) } : null }) };
  };
  if (recycleRow) rowElements.get(records[0]).scrollIntoView = () => rowElements.set(records[0], rowElements.get(records[1]));
  const render = { el: { dom: gridEl }, getNode: record => rowElements.get(record),
    getRecord: node => [...rowElements].filter(([, el]) => el === node).at(-1)?.[0] };
  const selection = { select: rows => { chosen = [...rows]; }, deselectAll: () => { chosen = []; } };
  view.ListView = { el: { dom: listEl }, getView: () => render, getSelectionModel: () => selection };
  Object.defineProperty(view, 'Store', { get: () => ({ ...f.makeStore(records, storeOptions),
    getRange: () => records.filter((_, i) => !filtered.includes(i + 1)) }) });
  // Studio returns an Ext.util.Collection with a stable identity.
  const source = { getRange: () => [...records], getCount: () => records.length };
  const nativeError = { FMessageBox: null };
  globals.bg.ext = { GetStoreSource: () => source, GetSelectedGridRecords: () => [...chosen],
    errormessage: { ErrorMsg: { FInstance: nativeError } } };
  navigate(workflow, model);
  gestures.length = 0;

  const enterModule = () => navigate(module, moduleView);
  if (!missingCrumb) control(body, prefix + ';cnrNaviMode;b.s_0', 'Module', enterModule, { _node: { data: { node: module } } });
  else control(body, 'MF;cntMain;tlbMainToolbar;btnNavigator', 'Navigator', () => {
    let item;
    const tree = el(body, 'MF;MapTreeForm;tree', '', { ext: { getRecord: () => ({ data: { node: module } }),
      findItemByChild: () => item } });
    item = control(tree, 'MF;MapTreeForm;Module;TreeText', 'Module', () => { tree.remove(); enterModule(); });
  });
  control(moduleRoot, prefix + ';ListView;headercontainer;title_1', 'Подключения', () => navigate(connections, view));
  control(moduleRoot, prefix + ';ListView;headercontainer;title_2', 'Scenario', () => navigate(workflow, model));

  const openBox = (title, message, { error = false, buttons = {}, field = false } = {}) => {
    const [box, close] = modal('msgbox-2', message, { className: 'x-window x-message-box', ext: { cfg: { title, message } } });
    if (error) nativeError.FMessageBox = cmp(box);
    else globals.Ext.Msg = cmp(box);
    const input = field && control(box, 'msgbox-2;cnt;cnt;txt', '', () => {});
    for (const [name, [caption, use]] of Object.entries(buttons)) {
      control(box, 'msgbox-2;tlb;' + name, caption, () => { close(); use?.(input?.value); });
    }
  };
  // Studio leaves hidden menus mounted.
  const hidden = el(body, 'mn', '', { className: 'x-menu' });
  hidden.style.display = 'none';
  control(hidden, 'mn;btnDeactivateAll', 'Деактивировать все', () => assert.fail('hidden menu item clicked')).style.display = 'none';
  function openMenu(background = false) {
    const menuTid = background ? 'mn-1' : 'mn';
    const menu = el(body, menuTid, '', { className: 'x-menu', ext: { hide: () => menu.remove() } });
    const data = chosen[0]?.data;
    const item = (name, caption, fn, native) => control(menu, menuTid + ';' + name, caption, () => {
      assert.equal(visibleMenu(), menu);
      if (name !== 'btnToggleGenerateTitleMode') menu.remove();
      gestures.push(name);
      fn();
    }, native);
    item('btnRenameConnection', 'Переименовать подключение... F2', () => {
      openBox('Переименование подключения', 'Метка:', { field: true, buttons: { cancel: ['Отмена'], ok: ['OK', value => {
        data.Title = value;
        data.GeneratedTitle = false;
      }] } });
    });
    item('btnToggleGenerateTitleMode', 'Автоматическая метка', () => {
      data.GeneratedTitle = !data.GeneratedTitle;
      data.Title = 'SQLite';
    }, { checked: data?.GeneratedTitle });
    if (background || chosen.length > 1) {
      item('mniAutogenerateSelectedTitles', 'Сгенерировать автоматические метки', () => {
        for (const { data } of chosen.length ? chosen : records) {
          data.GeneratedTitle = true;
          data.Title = data.ConnectionPath || 'SQLite';
        }
      });
    }
    item('btnDeactivateAll', 'Деактивировать все', () => {
      for (const record of records) if (record.data.ConnectionStatus === 1) record.data.ConnectionStatus = 2;
    });
  }
  const toolbar = (name, action) => {
    const button = control(listRoot, prefix + ';ConnectionsViewWizard;tbrActions;' + name, name, async () => {
      assert.ok(view.FView[lockQueue].IsEmpty);
      gestures.push(name);
      await action(chosen[0].data);
    });
    view.FCustomItems[name] = cmp(button);
  };
  toolbar('btnCloneConnection', async data => addCard({ title: data.Title + '-1', group: data.Group, icon: data.IconCls,
    path: data.ConnectionPath, visibility: await data.Data.Visibility }, nextId++));
  toolbar('btnAccessModification', async data => {
    const formTid = prefix + ';ConnectionsViewWizard;SelectVisibilityForm';
    const [form, close] = modal(formTid, '', { className: 'x-window', ext: { title: 'Выбор модификатора доступа', modal: true } });
    let selected = await data.Data.Visibility;
    const guid = await data.Data.Guid;
    control(form, formTid + ';edtGUID', '', undefined, { readOnly: true, getValue: () => guid });
    const descriptions = ['Текущий модуль', 'Модуль и подмодели', 'Весь пакет', 'Все пакеты'];
    let nameField;
    ['rdoPrivate', 'rdoPrivateEx', 'rdoInternal', 'rdoPublic'].forEach((name, i) =>
      control(form, formTid + ';' + name, descriptions[i], () => {
        selected = i;
        if (nameField) cmp(nameField).disabled = i !== 3;
      }, { getValue: () => selected === i }));
    if (data.hasName) {
      nameField = control(form, formTid + ';edtName', '', () => {}, {
        disabled: selected !== 3, getValue: () => nameField.value,
      });
      nameField.value = data.publicName;
    }
    control(form, formTid + ';btnCancel', 'Отмена', close);
    control(form, formTid + ';btnApply', 'OK', () => {
      const duplicate = nameField?.value && records.some(record => record.data !== data && record.data.publicName === nameField.value);
      if (accessError || duplicate) openBox('Loginom 7.4.2', duplicate ? 'Элемент с таким именем уже существует' : 'Unexpected error',
        { error: true, buttons: { ok: ['OK'] } });
      else {
        data.Data.Visibility = Promise.resolve(selected);
        if (nameField) data.publicName = nameField.value;
        close();
      }
    });
  });
  toolbar('btnTestConnection', () => {
    if (testResult === 'password') {
      const [form, close] = modal('DBLoginPromptForm', '', { className: 'x-window' });
      control(form, 'DBLoginPromptForm;btnCancel', 'Отмена', () => {
        gestures.push('cancel password');
        close();
        openBox('Loginom 7.4.2', 'Подключение прервано', { error: true, buttons: { ok: ['OK'] } });
      });
      return;
    }
    const error = testResult === 'error' || testResult === 'partial';
    openBox('Loginom 7.4.2', error ? 'Private diagnostic text' : 'Тестирование соединения прошло успешно', {
      error, buttons: { ok: ['OK', () => {
        chosen.forEach(({ data }, i) => { data.ConnectionStatus = testResult === 'error' || (error && i === 0) ? 3 : 2; });
      }] },
    });
  });
  toolbar('btnConnect', () => {
    const pressed = chosen.some(record => record.data.ConnectionStatus === 1);
    for (const { data } of chosen) {
      if (!pressed) data.ConnectionStatus = data.activationError ? 3 : 1;
      else if (data.ConnectionStatus === 1) data.ConnectionStatus = 2;
    }
  });
  toolbar('btnDeleteConnection', () => {
    const selection = [...chosen];
    openBox('Удаление подключения', deleteMessage ?? 'Действительно удалить подключение ' + selection.map(row => row.data.Title).join(', ') + '?', {
      buttons: { no: ['Нет', () => gestures.push('cancel delete')], yes: ['Удалить', () => {
        gestures.push('confirm delete');
        for (const record of selection) {
          rowElements.get(record).remove();
          records.splice(records.indexOf(record), 1);
        }
      }] },
    });
  });

  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    locator(selector) {
      const check = () => {
        const node = selector.startsWith('#')
          ? document.querySelectorAll('[id=' + JSON.stringify(selector.slice(1, -8)) + ']').find(el => el.checkVisibility())
          : document.querySelectorAll(selector.slice(0, -8)).find(el => el.checkVisibility());
        assert.ok(node, selector);
        return node;
      };
      const click = async opts => { const node = check(); if (!opts.trial) await handlers.get(node)(opts); };
      return { click, dblclick: click, dispatchEvent: (type, options) => {
        assert.equal(type, 'contextmenu');
        return click(options);
      }, fill: async value => { check().value = value; } };
    },
  };
  const journal = [];
  let operation = 0;
  const runtime = createActionRuntime({ ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: record => journal.push(record) });
  return {
    records, gestures, journal, async run(action, parameters = {}) {
      const result = await runtime.runStudioOp(op(), { ...request, operation_id: 'manage-' + ++operation, action, ...parameters });
      assert.equal(result.cleanup_complete, true, JSON.stringify(result));
      assert.equal(controller.Node.data.node, workflow);
      assert.equal(document.querySelectorAll('.x-window,.x-menu').filter(el => el.checkVisibility()).length, 0);
      return result;
    },
  };
}

test('list returns complete redacted inventory and restores the root in both access modes', async () => {
  for (const readOnly of [true, false]) {
    const f = connectionFixture({ readOnly, missingCrumb: readOnly, cards: [
      { title: 'Русская метка', status: 1, auto: true, visibility: 2 },
      { title: 'https://example.invalid/path', icon: rest, group: 'REST-сервис' },
      { title: 'apiKey=example', icon: xsd },
      { title: 'name:value@example.invalid', icon: rest },
    ] });
    const result = await f.run('list');
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.effect_possible, false);
    assert.deepEqual(result.output.connections[0], { connection_id: id(1), provider: 'sqlite', group: 'SQLite',
      label: 'Русская метка', status: 'on', active: true, access_modifier: 'internal', deletable: true, generated_title: true });
    assert.ok(result.output.connections.slice(1).every(row => row.label_redacted && !Object.hasOwn(row, 'label')));
    assert.ok(op().redactForLog(result).output.connections.every(row => !Object.hasOwn(row, 'label')));
    assert.deepEqual(f.gestures, ['module', 'connections', 'module', 'scenario']);
  }
  const f = connectionFixture({ storeOptions: { remoteFilter: true } });
  assert.equal((await f.run('list')).status, 'NOT_APPLIED');
});

test('list recognizes a Deductor Warehouse Firebird card', async () => {
  const f = connectionFixture({ cards: [
    { icon: 'bg-vendor-icon-fbddwconnection', group: 'Deductor Warehouse [Firebird]', title: 'Warehouse' },
  ] });
  const result = await f.run('list');
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.connections[0].provider, 'warehouse');
});

test('list hides labels derived from configured connection paths', async () => {
  const f = connectionFixture({ cards: [
    { icon: rest, path: ' intranet-gw ', title: 'Gateway card', auto: true },
    { icon: rest, path: ' intranet-gw ', title: 'Copy of INTRANET-GW' },
    { path: 'data/demo.db', title: 'SQLite data/demo.db' },
    { path: 'C:demo.db', title: 'SQLite database', auto: true },
    { path: 'demo.db', title: 'demo.db', auto: true },
    { path: 'demo.db', title: 'demo.db', auto: false },
    { path: 'ManageSmoke', title: 'SQLite', auto: true },
    { icon: rest, path: 'internal.local/api', title: 'SmokeREST' },
    { path: '', title: 'SQLite', auto: true },
    { path: 'ManageSmoke', title: 'SmokeSQLite', auto: false },
  ] });
  const result = await f.run('list');
  assert.equal(result.status, 'SUCCEEDED');
  const rows = result.output.connections;
  for (const row of rows.slice(0, 7)) {
    assert.equal(row.label_redacted, true, row.connection_id);
    assert.equal(Object.hasOwn(row, 'label'), false);
  }
  assert.deepEqual(rows.slice(7).map(row => row.label), ['SmokeREST', 'SQLite', 'SmokeSQLite']);
});

test('list and prepare share the filter for secret and address-like labels', async () => {
  const sensitive = [
    'REST: internal.local/api', 'internal.local/api', 'internal.local:8080', 'localhost:8080',
    'localhost/api', '192.0.2.1', 'Пароль: demo', 'Токен: demo', 'Password: demo', 'Bearer demo-tok',
    'Доступ (Секрет = demo)', 'КЛЮЧ: demo', 'Passwd = demo', 'PWD: demo', 'Authorization: demo',
    'Api-Key: demo', 'Access_Key=demo', 'PrivateKey: demo', 'Auth = demo', 'Secret: demo',
  ];
  const safe = ['SmokeSQLite', 'SQLite smoke label', 'REST-сервис', 'v2.1', 'Отчёт 2026.12',
    'Ключевые клиенты', 'Парольная политика', 'межпароль: демо'];
  const f = connectionFixture({ cards: [
    { icon: rest, path: 'internal.local/api', title: 'REST: internal.local/api', auto: true },
    { icon: rest, path: 'internal.local/api', title: 'REST: internal.local/api' },
    ...sensitive.map(title => ({ title })),
    { icon: rest, path: 'internal.local/api', title: 'SmokeREST' },
    ...safe.map(title => ({ title })),
  ] });
  const result = await f.run('list');
  assert.equal(result.status, 'SUCCEEDED');
  const hidden = result.output.connections.slice(0, sensitive.length + 2);
  const visible = result.output.connections.slice(sensitive.length + 2);
  assert.ok(hidden.every(row => row.label_redacted === true && !Object.hasOwn(row, 'label')));
  assert.deepEqual(visible.map(row => row.label), ['SmokeREST', ...safe]);

  const context = createStudioFixture().workspaceContext;
  for (const label of sensitive) {
    assert.throws(() => op().prepare({ ...request, action: 'clone', label }, context), /safe nonblank label/, label);
    assert.throws(() => op().prepare({ ...request, action: 'rename', connection_id: id(1), new_label: label }, context),
      /safe nonblank label/, label);
  }
  for (const label of ['SmokeREST', ...safe]) {
    const prepared = op().prepare({ ...request, action: 'rename', label, new_label: label }, context);
    assert.equal(prepared.browserTask.parameters.label, label);
    assert.equal(prepared.browserTask.parameters.new_label, label);
  }
});

test('receipt validation independently rejects sensitive labels in list and card outputs', () => {
  const row = { connection_id: id(2), provider: 'rest', group: 'REST-сервис', generated_title: true,
    active: false, status: 'untested', access_modifier: 'private', deletable: true };
  for (const [action, extras] of [
    ['list', {}], ['clone', { source_connection_id: id(1) }], ['reset_label', {}], ['set_access', {}],
    ['test', { test_passed: true, status: 'off' }],
  ]) {
    const parameters = { document_id: request.document_id, workflow_id: request.workflow_id, action };
    if (action !== 'list') parameters.connection_id = action === 'clone' ? id(1) : id(2);
    if (action === 'set_access') parameters.access_modifier = 'private';
    const validate = labelFields => {
      const card = { ...row, ...extras, ...labelFields };
      const output = { document_id: parameters.document_id, workflow_id: parameters.workflow_id, action, package_saved: false,
        ...(action === 'list' ? { connections: [card] } : card) };
      op().validateReceipt({ parameters }, { status: 'SUCCEEDED', effect_possible: action !== 'list', output });
    };
    assert.doesNotThrow(() => validate({ label_redacted: true }), action);
    assert.doesNotThrow(() => validate({ label: 'SmokeREST' }), action);
    for (const label of ['REST: internal.local/api', 'internal.local/api', 'Пароль: demo']) {
      assert.throws(() => validate({ label }), /receipt differs/, `${action}: ${label}`);
    }
  }
});

test('rename and reset confirm label mode, close the menu and avoid clicking an already automatic label', async () => {
  const f = connectionFixture();
  assert.equal((await f.run('rename', { label: 'Cache', new_label: 'Обновлённая метка' })).output.label, 'Обновлённая метка');
  const reset = await f.run('reset_label', { connection_id: id(1) });
  assert.equal(reset.status, 'SUCCEEDED');
  assert.equal(reset.output.generated_title, true);
  assert.equal((await f.run('reset_label', { connection_id: id(1) })).effect_possible, false);
  assert.equal(f.gestures.filter(action => action === 'btnToggleGenerateTitleMode').length, 1);
  for (const { parameters, outcome } of f.journal) {
    assert.doesNotMatch(JSON.stringify({ parameters, outcome }), /Обновлённая метка|"label":/);
  }
  assert.equal(op().redactForLog({ output: { label: 'Sample' } }).output.label, undefined);
});

test('rename refuses a new label that would expose the target address before editing', async () => {
  for (const { newLabel, ...card } of [
    { icon: rest, path: 'intranet-gw', title: 'SmokeREST', newLabel: 'Copy of INTRANET-GW' },
    { icon: sqlite, path: 'demo.db', title: 'SmokeSQLite', newLabel: 'demo.db' },
  ]) {
    const f = connectionFixture({ cards: [card] });
    const result = await f.run('rename', { connection_id: id(1), new_label: newLabel });
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'CONNECTION_RENAME_LABEL_UNSAFE');
    assert.equal(result.effect_possible, false);
    assert.equal(f.records[0].data.Title, card.title);
    assert.ok(!f.gestures.includes('btnRenameConnection'));
  }
});

test('clone keeps original status, assigns a new GUID and inherits access', async () => {
  for (const status of [0, 1]) {
    const f = connectionFixture({ cards: [{ status, visibility: 3 }] });
    const result = await f.run('clone', { connection_id: id(1) });
    assert.partialDeepStrictEqual(result.output, { connection_id: id(2), source_connection_id: id(1),
      access_modifier: 'public', status: 'untested', active: false });
    assert.equal(f.records[0].data.ConnectionStatus, status);
  }
  const f = connectionFixture({ cards: Array(200).fill({}) });
  assert.equal((await f.run('clone', { connection_id: id(1) })).error?.code, 'CONNECTION_CAPACITY');
  assert.ok(!f.gestures.includes('btnCloneConnection'));
});

test('set_access confirms all visibility choices by reopening the GUID-bound dialog', async () => {
  const f = connectionFixture();
  for (const modifier of ['protected', 'internal', 'public', 'private']) {
    const result = await f.run('set_access', { label: 'Cache', access_modifier: modifier });
    assert.equal(result.output.access_modifier, modifier);
  }
  const noop = await f.run('set_access', { label: 'Cache', access_modifier: 'private' });
  assert.equal(noop.effect_possible, false);
  assert.equal(f.gestures.filter(step => step === 'btnAccessModification').length, 8);
  const error = connectionFixture({ accessError: true });
  const result = await error.run('set_access', { label: 'Cache', access_modifier: 'public' });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'CONNECTION_ACCESS_NOT_APPLIED');
  assert.equal(await error.records[0].data.Data.Visibility, 0);
});

test('test reports a local success or local error without exposing the diagnostic', async () => {
  for (const [testResult, passed, status, cards] of [
    ['success', true, 'off', [{}]], ['error', false, 'error', [{ icon: rest }]],
    ['success', true, 'off', [{ icon: xsd, path: '/inputs/example.xsd' }]],
  ]) {
    const f = connectionFixture({ testResult, cards });
    const result = await f.run('test', { label: 'Cache' });
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.test_passed, passed);
    assert.equal(result.output.status, status);
    assert.doesNotMatch(JSON.stringify(result), /Private diagnostic text|example\.xsd/);
  }
  const prompt = connectionFixture({ testResult: 'password' });
  const result = await prompt.run('test', { label: 'Cache' });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error?.code, 'CONNECTION_PASSWORD_PROMPT_REQUIRED');
  assert.ok(prompt.gestures.includes('cancel password'));
});

test('test refuses active cards, file SQLite, unconfirmed SQLite mode and configured external connections before testing', async () => {
  for (const [card, reason] of [[{ status: 1 }, 'TEST_UNAVAILABLE'], [{ path: '/file.db' }, 'TEST_USE_SQLITE_WIZARD'],
    [{ path: 'relative.db' }, 'TEST_USE_SQLITE_WIZARD'],
    [{ icon: rest, path: 'https://example.invalid/' }, 'EXTERNAL_TEST_BLOCKED']]) {
    const f = connectionFixture({ cards: [card] });
    const result = await f.run('test', { connection_id: id(1) });
    assert.equal(result.error?.code, 'CONNECTION_' + reason);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.ok(!f.gestures.includes('btnTestConnection'));
  }
});

test('a populated SQLite address requires the existing wizard to confirm memory mode', async t => {
  let mode = 'file';
  const cardOp = findStudioOp('dock_connection_card');
  t.mock.method(cardOp, 'browserCode', task => {
    assert.equal(task.parameters.action, 'read_sqlite');
    return JSON.stringify({ status: 'SUCCEEDED', cleanup_complete: true,
      output: { connection_id: task.parameters.connection_id, settings: { mode } } });
  });
  const file = connectionFixture({ cards: [{ path: 'example.db' }] });
  const refused = await file.run('test', { connection_id: id(1) });
  assert.equal(refused.error?.code, 'CONNECTION_TEST_USE_SQLITE_WIZARD');
  assert.ok(!file.gestures.includes('btnTestConnection'));
  mode = 'memory';
  const memory = connectionFixture({ cards: [{ path: 'example.db' }] });
  assert.equal((await memory.run('test', { connection_id: id(1) })).output.test_passed, true);
  assert.equal(memory.gestures.filter(action => action === 'btnTestConnection').length, 1);
});

test('deactivate_all uses the visible menu item and leaves untested cards untested', async () => {
  const f = connectionFixture({ cards: [{ status: 1 }, { status: 1 }, {}] });
  const result = await f.run('deactivate_all', { confirm_deactivate_all: true });
  assert.partialDeepStrictEqual(result.output, { deactivated_count: 2, active_after: 0 });
  assert.deepEqual(f.records.map(r => r.data.ConnectionStatus), [2, 2, 0]);
  const noop = await f.run('deactivate_all', { confirm_deactivate_all: true });
  assert.partialDeepStrictEqual(noop.output, { deactivated_count: 0, active_after: 0 });
  assert.equal(noop.effect_possible, false);
  assert.equal(f.gestures.filter(name => name === 'btnDeactivateAll').length, 1);
});

test('delete confirms one GUID and refuses consumers, unknown submodels and mismatched dialogs', async () => {
  const f = connectionFixture({ cards: [{}, { title: 'Keep' }] });
  const deleted = await f.run('delete', { connection_id: id(1), confirm_delete: true });
  assert.equal(deleted.status, 'SUCCEEDED');
  assert.partialDeepStrictEqual(deleted.output, { connection_id: id(1), deleted: true });
  assert.deepEqual(await Promise.all(f.records.map(r => r.data.Data.Guid)), ['{' + id(2).toUpperCase() + '}']);
  for (const [options, reason] of [[{ consumer: id(1) }, 'HAS_CONSUMERS'],
    [{ submodel: 'tree' }, 'CONSUMERS_UNVERIFIABLE'], [{ submodel: 'diagram' }, 'CONSUMERS_UNVERIFIABLE'],
    [{ submodel: 'unavailable' }, 'CONSUMERS_UNVERIFIABLE'],
    [{ cards: [{ deletable: false }] }, 'DELETE_UNAVAILABLE'], [{ deleteMessage: 'Delete another card?' }, 'DELETE_UNAVAILABLE']]) {
    const refused = connectionFixture(options);
    const result = await refused.run('delete', { label: 'Cache', confirm_delete: true });
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error?.code, 'CONNECTION_' + reason);
    assert.equal(refused.records.length, 1);
    assert.equal(refused.gestures.includes('btnDeleteConnection'), Boolean(options.deleteMessage));
    assert.equal(refused.gestures.includes('cancel delete'), Boolean(options.deleteMessage));
    assert.ok(!refused.gestures.includes('confirm delete'));
  }
});

test('selectors distinguish missing and ambiguous labels', async () => {
  const f = connectionFixture({ cards: [{}, {}] });
  for (const [label, code] of [['Unknown', 'CONNECTION_NOT_FOUND'], ['Cache', 'CONNECTION_LABEL_AMBIGUOUS']]) {
    assert.equal((await f.run('clone', { label })).error?.code, code);
  }
});

test('prepare rejects invalid action arguments and suppresses labels in action records', () => {
  const context = createStudioFixture().workspaceContext;
  for (const input of [
    { action: 'delete', label: 'Cache' }, { action: 'deactivate_all' }, { action: 'deactivate_all', confirm_deactivate_all: false },
    { action: 'test', label: 'Cache', connection_id: id(1) }, { action: 'list', label: 'Cache' },
    { action: 'rename', label: 'Cache', new_label: '  ' }, { action: 'rename', label: 'Cache', new_label: 'bad|label' },
    { action: 'rename', label: 'Cache', new_label: 'x'.repeat(201) }, { action: 'clone', label: 'https://example.invalid/' },
    { action: 'test', connection_id: 'a'.repeat(36) }, { action: 'test', label: 'Cache', new_label: 'Other' },
  ]) assert.throws(() => op().prepare({ ...request, ...input }, context));
  const readOnly = createStudioFixture({ readOnly: true }).workspaceContext;
  assert.throws(() => op().prepare({ ...request, action: 'clone', label: 'Cache' }, readOnly), /writable/);
  const prepared = op().prepare({ ...request, action: 'rename', label: 'Cache', new_label: 'Other' }, context);
  assert.equal(prepared.parameters.label, undefined);
  assert.equal(prepared.parameters.new_label, undefined);
  assert.equal(prepared.browserTask.parameters.new_label, 'Other');
  for (const term of ['list', 'rename', 'reset_label', 'clone', 'set_access', 'test', 'delete', 'deactivate_all',
    'confirm_delete: true', 'confirm_deactivate_all: true', 'CONNECTION_NOT_FOUND', 'CONNECTION_LABEL_AMBIGUOUS',
    'CONNECTION_RENAME_LABEL_UNSAFE', 'CONNECTION_HAS_CONSUMERS', 'CONNECTION_CONSUMERS_UNVERIFIABLE', 'CONNECTION_TEST_UNAVAILABLE',
    'CONNECTION_TEST_USE_SQLITE_WIZARD', 'CONNECTION_EXTERNAL_TEST_BLOCKED', 'CONNECTION_PASSWORD_PROMPT_REQUIRED']) {
    assert.ok(op().tool.description.includes(term), term);
  }
});

test('read_access opens and cancels the GUID-bound dialog in a read-only package', async () => {
  const f = connectionFixture({ readOnly: true, cards: [{ visibility: 3 }] });
  const result = await f.run('read_access', { connection_id: id(1) });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, false);
  assert.partialDeepStrictEqual(result.output, {
    connection_id: id(1), access_modifier: 'public', public_name_available: false, public_name: null,
  });
});

test('batch_set_active activates only the inactive members of a mixed selection', async () => {
  const f = connectionFixture({ cards: [{ icon: xsd, status: 1 }, { icon: xsd }, { icon: xsd }] });
  const result = await f.run('batch_set_active', { connection_ids: [id(1), id(2)], active: true });
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.results.map(row => [row.connection_id, row.status]), [[id(1), 'on'], [id(2), 'on']]);
  assert.equal(f.records[2].data.ConnectionStatus, 0);
});

test('batch_set_active activates a local XSD alongside an already active REST connection', async () => {
  const f = connectionFixture({ cards: [{ icon: rest, status: 1 }, { icon: xsd }] });
  const result = await f.run('batch_set_active', { connection_ids: [id(1), id(2)], active: true });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.results.map(row => [row.connection_id, row.status]), [[id(1), 'on'], [id(2), 'on']]);
});

test('batch_test returns partial results by GUID and omits labels and diagnostics from the journal', async () => {
  const f = connectionFixture({ testResult: 'partial', lock: true, cards: [
    { title: 'First fixture' }, { title: 'Second fixture', icon: xsd }, { title: 'Neighbor' },
  ] });
  const result = await f.run('batch_test', { labels: ['First fixture', 'Second fixture'] });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.all_passed, false);
  assert.deepEqual(result.output.results.map(row => [row.connection_id, row.status, row.test_passed]),
    [[id(1), 'error', false], [id(2), 'off', true]]);
  assert.equal(f.records[2].data.ConnectionStatus, 0);
  assert.equal(f.gestures.filter(name => name === 'btnTestConnection').length, 1);
  assert.doesNotMatch(JSON.stringify(f.journal), /First fixture|Second fixture|Private diagnostic text/);
  assert.doesNotMatch(JSON.stringify(result), /Private diagnostic text/);
});

test('batch_test cancels a password prompt under both native masks and the modal lock', async () => {
  const f = connectionFixture({ testResult: 'password', lock: true, cards: [{}, {}] });
  const result = await f.run('batch_test', { connection_ids: [id(1), id(2)] });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error?.code, 'CONNECTION_PASSWORD_PROMPT_REQUIRED');
  assert.ok(f.gestures.includes('cancel password'));
});

test('batch_test refuses duplicate or missing labels and filtered, collapsed, or recycled rows', async () => {
  const cards = [{ title: 'One' }, { title: 'Two' }];
  const cases = [
    [{ cards }, { labels: ['One', 'One'] }, 'LABEL_AMBIGUOUS'],
    [{ cards: [cards[0], cards[0]] }, { labels: ['One'] }, 'LABEL_AMBIGUOUS'],
    [{ cards }, { labels: ['One', 'Unknown'] }, 'NOT_FOUND'],
    [{ cards, filtered: [2] }, { connection_ids: [id(1), id(2)] }, 'HIDDEN_BY_VIEW_FILTER'],
    [{ cards, collapsed: [2] }, { connection_ids: [id(1), id(2)] }, 'HIDDEN_BY_VIEW_FILTER'],
    [{ cards, recycleRow: true }, { connection_ids: [id(1), id(2)] }, 'HIDDEN_BY_VIEW_FILTER'],
    [{ cards: [cards[0], { status: 1 }] }, { connection_ids: [id(1), id(2)] }, 'TEST_UNAVAILABLE'],
    [{ cards: [cards[0], { icon: rest, path: 'example.invalid/rest' }] },
      { connection_ids: [id(1), id(2)] }, 'EXTERNAL_TEST_BLOCKED'],
  ];
  for (const [options, selector, code] of cases) {
    const f = connectionFixture(options);
    const result = await f.run('batch_test', selector);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error?.code, 'CONNECTION_' + code);
    assert.ok(!f.gestures.includes('btnTestConnection'));
  }
});

test('batch activation proves every changed SQLite mode before touching the selection', async t => {
  const cardOp = findStudioOp('dock_connection_card');
  let secondMode = 'file';
  t.mock.method(cardOp, 'browserCode', ({ parameters }) => {
    assert.equal(parameters.action, 'read_sqlite');
    return `({ status: 'SUCCEEDED', cleanup_complete: true, output: { connection_id: null,
      settings: { mode: connectionId === ${JSON.stringify(id(1))} ? 'memory' : ${JSON.stringify(secondMode)} } } })`
      .replace('connection_id: null', '"connection_id":null');
  });
  const f = connectionFixture({ cards: [{ path: 'First' }, { path: 'Second', activationError: true }] });
  const input = { connection_ids: [id(1), id(2)], active: true };
  const denied = await f.run('batch_set_active', input);
  assert.equal(denied.error?.code, 'CONNECTION_EXTERNAL_ACTIVATION');
  assert.ok(!f.gestures.includes('btnConnect'));
  secondMode = 'memory';
  const activated = await f.run('batch_set_active', input);
  assert.equal(activated.status, 'SUCCEEDED');
  assert.deepEqual(activated.output.results.map(row => row.status), ['on', 'error']);
});

test('SQLite memory operations refuse saved passwords before clicking the toolbar', async t => {
  for (const [action, isBatch, isActivation] of [
    ['set_active', false, true], ['batch_set_active', true, true],
    ['test', false, false], ['batch_test', true, false],
  ]) {
    await t.test(action, async t => {
      const guardedId = id(isBatch ? 2 : 1);
      let loginPrompt = false;
      t.mock.method(findStudioOp('dock_connection_card'), 'browserCode', ({ parameters }) => {
        assert.equal(parameters.action, 'read_sqlite');
        return `({ status: 'SUCCEEDED', cleanup_complete: true, output: { "connection_id":null,
          settings: { mode: 'memory', encrypted: connectionId === ${JSON.stringify(guardedId)},
            login_prompt: ${loginPrompt} && connectionId === ${JSON.stringify(guardedId)} } } })`;
      });
      const f = connectionFixture({ cards: [{ path: 'First' }, ...(isBatch ? [{ path: 'Second' }] : [])] });
      const input = {
        ...(isBatch ? { connection_ids: [id(1), id(2)] } : { connection_id: id(1) }),
        ...(isActivation ? { active: true } : {}),
      };
      const button = isActivation ? 'btnConnect' : 'btnTestConnection';
      const denied = await f.run(action, input);
      assert.equal(denied.error?.code, 'SQLITE_SAVED_PASSWORD_UNSUPPORTED');
      assert.equal(denied.status, 'NOT_APPLIED');
      assert.equal(denied.effect_possible, false);
      assert.ok(!f.gestures.includes(button));
      assert.ok(f.records.every(row => row.data.ConnectionStatus === 0));

      loginPrompt = true;
      const allowed = await f.run(action, input);
      assert.equal(allowed.status, 'SUCCEEDED', allowed.error?.code);
      assert.equal(f.gestures.filter(gesture => gesture === button).length, 1);
    });
  }
});

test('set_active skips eligibility checks for already active REST and file SQLite cards', async () => {
  for (const card of [{ icon: rest, path: 'example.invalid/rest' }, { path: '/example.db' }]) {
    const active = connectionFixture({ cards: [{ ...card, status: 1 }] });
    const noop = await active.run('set_active', { connection_id: id(1), active: true });
    assert.equal(noop.status, 'SUCCEEDED', noop.error?.code);
    assert.equal(noop.effect_possible, false);
    assert.partialDeepStrictEqual(noop.output, { connection_id: id(1), active: true });
    assert.ok(!active.gestures.includes('btnConnect'));

    const inactive = connectionFixture({ cards: [card] });
    const denied = await inactive.run('set_active', { connection_id: id(1), active: true });
    assert.equal(denied.status, 'NOT_APPLIED');
    assert.equal(denied.error?.code, 'CONNECTION_EXTERNAL_ACTIVATION');
    assert.ok(!inactive.gestures.includes('btnConnect'));
  }
});

test('set_active deactivates an external connection and refuses to activate it or empty SQLite', async () => {
  const f = connectionFixture({ cards: [{ icon: rest, path: 'example.invalid/rest', status: 1 }, {}] });
  assert.partialDeepStrictEqual((await f.run('set_active', { connection_id: id(1), active: false })).output,
    { active: false, status: 'off' });
  for (const n of [1, 2]) {
    const denied = await f.run('set_active', { connection_id: id(n), active: true });
    assert.equal(denied.error?.code, 'CONNECTION_EXTERNAL_ACTIVATION');
  }
  assert.equal(f.gestures.filter(name => name === 'btnConnect').length, 1);
});

test('batch_reset_label supports selected rows and retries the buffered grid background menu for all rows', async () => {
  const f = connectionFixture({ menuBuffer: true, cards: [{ title: 'One', path: 'Relative' }, { title: 'Two' }, { title: 'Keep' }] });
  const selected = await f.run('batch_reset_label', { connection_ids: [id(2), id(1)] });
  assert.equal(selected.status, 'SUCCEEDED');
  assert.deepEqual(selected.output.connections.map(row => [row.connection_id, row.generated_title]),
    [[id(2), true], [id(1), true]]);
  assert.equal(selected.output.connections[1].label_redacted, true);
  assert.equal(f.records[2].data.Title, 'Keep');
  const all = await f.run('batch_reset_label', { all: true });
  assert.equal(all.status, 'SUCCEEDED', all.error?.code);
  assert.equal(all.output.connections.length, 3);
  assert.ok(all.output.connections.every(row => row.generated_title));
});

test('batch_reset_label resets only the requested card when a single row is selected', async () => {
  const f = connectionFixture({ cards: [{ title: 'Keep' }, { title: 'Reset' }] });
  const result = await f.run('batch_reset_label', { connection_ids: [id(2)] });
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.connections.map(row => [row.connection_id, row.generated_title]), [[id(2), true]]);
  assert.equal(f.records[0].data.Title, 'Keep');
  assert.equal(f.records[0].data.GeneratedTitle, false);
});

test('batch_reset_label with all resets the full source despite an active filter', async t => {
  for (const [name, filtered] of [['one hidden row', [2]], ['no visible rows', [1, 2]]]) {
    await t.test(name, async () => {
      const f = connectionFixture({ cards: [{ title: 'One' }, { title: 'Two' }], filtered });
      const result = await f.run('batch_reset_label', { all: true });
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.deepEqual(result.output.connections.map(row => [row.connection_id, row.generated_title]),
        [[id(1), true], [id(2), true]]);
    });
  }
});

test('batch_reset_label refuses an explicitly requested card hidden by the view filter', async () => {
  const f = connectionFixture({ cards: [{ title: 'One' }, { title: 'Two' }], filtered: [2] });
  const result = await f.run('batch_reset_label', { labels: ['Two'] });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error?.code, 'CONNECTION_HIDDEN_BY_VIEW_FILTER');
  assert.equal(f.records[1].data.Title, 'Two');
});

test('batch_delete uses selection order in the exact prompt and requires explicit force for root consumers', async () => {
  const cards = [{ title: 'One' }, { title: 'Two' }, { title: 'Keep' }];
  const f = connectionFixture({ cards, consumer: id(1) });
  const args = { connection_ids: [id(2), id(1)], confirm_delete: true };
  const denied = await f.run('batch_delete', args);
  assert.equal(denied.error?.code, 'CONNECTION_HAS_CONSUMERS');
  assert.ok(!f.gestures.includes('btnDeleteConnection'));
  const deleted = await f.run('batch_delete', { ...args, force_delete: true });
  assert.equal(deleted.status, 'SUCCEEDED');
  assert.partialDeepStrictEqual(deleted.output, {
    deleted_ids: [id(2), id(1)], affected_consumer_ids: [id(90)], deleted: true,
  });
  assert.deepEqual(f.records.map(row => row.data.Title), ['Keep']);
  const unexpected = connectionFixture({ cards, deleteMessage: 'Действительно удалить подключение One, Two?' });
  const refused = await unexpected.run('batch_delete', args);
  assert.equal(refused.error?.code, 'CONNECTION_DELETE_UNAVAILABLE');
  assert.ok(unexpected.gestures.includes('cancel delete'));
  assert.equal(unexpected.records.length, 3);
});

test('force_delete preserves the single-card receipt and refuses an unverifiable submodel', async () => {
  const args = { connection_id: id(1), confirm_delete: true, force_delete: true };
  const f = connectionFixture({ consumer: id(1) });
  assert.partialDeepStrictEqual((await f.run('delete', args)).output, {
    connection_id: id(1), deleted_ids: [id(1)], affected_consumer_ids: [id(90)], deleted: true,
  });
  const nested = connectionFixture({ consumer: id(1), submodel: 'tree' });
  const denied = await nested.run('delete', args);
  assert.equal(denied.error?.code, 'CONNECTION_CONSUMERS_UNVERIFIABLE');
  assert.ok(!nested.gestures.includes('btnDeleteConnection'));
});

test('delete and batch_delete allow free cards after force_delete leaves an orphaned reference', async t => {
  for (const [action, selectors, deletedIds] of [
    ['delete', { connection_id: id(2) }, { connection_id: id(2) }],
    ['batch_delete', { connection_ids: [id(2), id(3)] }, { deleted_ids: [id(2), id(3)] }],
  ]) {
    await t.test(action, async () => {
      const f = connectionFixture({ cards: [{ title: 'Source' }, { title: 'Free one' }, { title: 'Free two' }],
        consumer: id(1) });
      const forced = await f.run('delete', { connection_id: id(1), confirm_delete: true, force_delete: true });
      assert.equal(forced.status, 'SUCCEEDED', forced.error?.code);
      assert.deepEqual(forced.output.affected_consumer_ids, [id(90)]);
      const deleted = await f.run(action, { ...selectors, confirm_delete: true });
      assert.equal(deleted.status, 'SUCCEEDED', deleted.error?.code);
      assert.partialDeepStrictEqual(deleted.output, { ...deletedIds, deleted: true });
    });
  }
});

test('delete remains fail-closed when a reference source cannot be verified', async t => {
  for (const [name, consumerEngine] of [
    ['missing engine', null],
    ['undefined source', {}],
    ['unreadable source', { get ReferencedNode() { throw Error('Read failed'); } }],
    ['source without GUID', { ReferencedNode: {} }],
  ]) {
    await t.test(name, async () => {
      const f = connectionFixture({ consumer: id(90), consumerEngine });
      const denied = await f.run('delete', { connection_id: id(1), confirm_delete: true, force_delete: true });
      assert.equal(denied.status, 'NOT_APPLIED');
      assert.equal(denied.error?.code, 'CONNECTION_CONSUMERS_UNVERIFIABLE');
      assert.ok(!f.gestures.includes('btnDeleteConnection'));
    });
  }
});

test('set_access verifies public name changes and clearing, with safe failure and journal redaction', async () => {
  const f = connectionFixture({ lock: true, cards: [{ hasName: true }, { visibility: 3, hasName: true, publicName: 'Taken' }, {}] });
  const args = { connection_id: id(1), access_modifier: 'public' };
  const invalid = await f.run('set_access', { ...args, public_name: '1Name' });
  assert.equal(invalid.error?.code, 'CONNECTION_PUBLIC_NAME_INVALID');
  const duplicate = await f.run('set_access', { ...args, public_name: 'Taken' });
  assert.equal(duplicate.error?.code, 'CONNECTION_PUBLIC_NAME_DUPLICATE');
  assert.equal(duplicate.effect_possible, false);
  assert.equal(await f.records[0].data.Data.Visibility, 0);
  const unavailable = await f.run('set_access', { ...args, connection_id: id(3), public_name: 'PublishDemo' });
  assert.equal(unavailable.error?.code, 'CONNECTION_PUBLIC_NAME_UNAVAILABLE');
  assert.equal(await f.records[2].data.Data.Visibility, 0);
  const named = await f.run('set_access', { ...args, public_name: 'PublishDemo' });
  assert.equal(named.status, 'SUCCEEDED');
  assert.partialDeepStrictEqual(named.output, { public_name_available: true, public_name: 'PublishDemo' });
  const read = await f.run('read_access', { connection_id: id(1) });
  assert.partialDeepStrictEqual(read.output, { visibility_description: 'Все пакеты', public_name: 'PublishDemo' });
  const cleared = await f.run('set_access', { ...args, public_name: '' });
  assert.equal(cleared.output.public_name, '');
  assert.doesNotMatch(JSON.stringify(f.journal), /PublishDemo|Taken|1Name/);
});

test('prepare enforces exact batch selector forms and unique normalized GUIDs', () => {
  const context = createStudioFixture().workspaceContext;
  for (const input of [
    { action: 'batch_test', connection_ids: [] },
    { action: 'batch_test', connection_ids: [id(1), '{' + id(1).toUpperCase() + '}'] },
    { action: 'batch_test', connection_ids: Array.from({ length: 201 }, (_, n) => id(n)) },
    { action: 'batch_test', labels: ['safe|unsafe'] },
    { action: 'batch_test', connection_ids: [id(1)], labels: ['One'] },
    { action: 'batch_reset_label', all: true, labels: ['One'] },
    { action: 'batch_delete', connection_ids: [id(1)], force_delete: true },
    { action: 'set_access', connection_id: id(1), access_modifier: 'protected', public_name: 'Publishing' },
  ]) assert.throws(() => op().prepare({ ...request, ...input }, context));
});

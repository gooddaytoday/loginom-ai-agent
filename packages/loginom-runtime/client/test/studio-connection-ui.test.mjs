import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = { operation_id: 'connection-ui', document_id: 'doc-1', workflow_id: 'wf-1' };
const op = () => findStudioOp('dock_connection_ui');

test('Dock admits connection workbench inspection on a read-only prepared scenario', () => {
  const { workspaceContext } = createStudioFixture({ readOnly: true });
  assert.ok(op(), 'dock_connection_ui is registered');
  assert.equal(op().action.action_key, 'connection.ui');
  assert.doesNotThrow(() => op().prepare({ ...request, action: 'inspect_workbench' }, workspaceContext));
  assert.throws(() => op().prepare({ ...request, action: 'create_blank', provider_name: 'SQLite' }, workspaceContext),
    /writable/);
});

const id = n => 'd0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const provider = 'ClickHouse', icon = 'bg-vendor-icon-clickhouseconnection';

function workbenchFixture({ readOnly = false, initial = [], filters = {}, remoteFilter = false } = {}) {
  const f = createStudioFixture({ readOnly });
  const { document, globals, pkg, workflow, controller, components } = f;
  const model = controller.FController;
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = ref.prefix, base = prefix + ';ConnectionsViewWizard', body = document.body;
  const connections = {}, module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: connections };
  workflow.ParentNode = module;
  model.FDiagram = { FNodes: { FCollection: [] }, FLinks: { FCollection: [] } };
  const handlers = new Map(), journal = [], clicks = [];
  const el = (parent, tid, text, ext, className) => f.addElement(parent, 'div', { tid, text, ext, className });
  const cmp = element => components.get(element.id);
  const control = (parent, tid, caption, fn, native = {}) => {
    const node = el(parent, tid, caption, native);
    handlers.set(node, fn ?? (() => {}));
    return node;
  };
  const moduleRoot = el(body, 'module');
  const root = el(body, base);
  const listBackground = control(root, base + ';ListView', '', opts => {
    assert.equal(opts.button, 2);
    assert.equal(picked[0], storeRecords[1], 'the inspector background menu preserves the target selection');
    openBackgroundMenu();
  });
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), { FView: { el: { dom: root } } });
  const queue = Symbol('LockQueue');
  view.FView[queue] = { IsEmpty: true };
  const navigate = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    root.style.display = node === connections ? '' : 'none';
  };
  const enterModule = () => navigate(module, { FView: { el: { dom: moduleRoot } } });
  control(body, prefix + ';cnrNaviMode;b.s_0', 'Module', enterModule, { _node: { data: { node: module } } });
  control(moduleRoot, prefix + ';ListView;headercontainer;title_1', 'Подключения', () => navigate(connections, view));
  control(moduleRoot, prefix + ';ListView;headercontainer;title_2', 'Scenario', () => navigate(workflow, model));

  const storeRecords = [], rowNodes = new Map(), rowRecords = new Map();
  const fieldFor = { 'Группа': 'Group', 'Метка': 'Title', 'Путь подключения': 'ConnectionPath' };
  const options = Object.keys(fieldFor);
  let picked = [], sorter, grouped;
  const groupHeaders = new Map(), collapsed = new Set();
  const getVisible = () => {
    const visible = storeRecords.filter(record => Object.entries(filters).every(([caption, setting]) =>
      !setting.enabled || (setting.text !== '' && record.data[fieldFor[caption]].toLowerCase().includes(setting.text.toLowerCase()))));
    return sorter ? [...visible].sort((a, b) => String(a.data[sorter.property]).localeCompare(String(b.data[sorter.property]))
      * (sorter.direction === 'DESC' ? -1 : 1)) : visible;
  };
  const addCard = ({ title = provider, group = provider, path = '', generated = true, status = 0 } = {}) => {
    const record = { data: { Data: { Guid: Promise.resolve(id(storeRecords.length + 1)) }, Title: title,
      IconCls: icon, Group: group, ConnectionPath: path, GeneratedTitle: generated, ConnectionStatus: status } };
    storeRecords.push(record);
    const row = control(listBackground, 'row-' + storeRecords.length, title, opts => {
      picked = [record];
      if (opts.button === 'right') openCardMenu(record);
    });
    rowNodes.set(record, row);
    rowRecords.set(row, record);
    return record;
  };
  initial.forEach(addCard);
  const source = { getRange: () => storeRecords.slice(), getCount: () => storeRecords.length };
  const store = {
    getRange: getVisible, getCount: () => getVisible().length,
    getData: () => ({ items: getVisible(), getSource: () => ({ items: storeRecords }) }),
    isLoading: () => false, isLoaded: () => false, complete: false, isFiltered: () => getVisible().length !== storeRecords.length,
    getRemoteFilter: () => remoteFilter,
    sort: (property, direction) => { sorter = { property, direction }; },
    getSorters: () => ({ items: sorter ? [{ getProperty: () => sorter.property, getDirection: () => sorter.direction }] : [] }),
    getGrouper: () => grouped && { getProperty: () => grouped },
    getGroups: () => ({ items: [...new Set(getVisible().map(record => record.data[grouped]))].sort().map(key => ({
      getGroupKey: () => key, items: getVisible().filter(record => record.data[grouped] === key),
    })) }),
    group: property => {
      grouped = property;
      for (const header of groupHeaders.values()) header.remove();
      groupHeaders.clear();
      collapsed.clear();
      if (grouped) for (const group of store.getGroups().items) {
        const key = group.getGroupKey();
        const header = control(listBackground, 'group-' + key, options.find(caption => fieldFor[caption] === grouped) + ': ' + key, () => {
          if (collapsed.has(key)) collapsed.delete(key);
          else collapsed.add(key);
        });
        header.className = 'x-grid-group-hd';
        groupHeaders.set(key, header);
      }
    },
  };
  view.Store = store;
  view.ListView = {
    isGrouping: false,
    getColumns: () => [{ dataIndex: 'ConnectionPath' }],
    el: { dom: listBackground }, getView: () => ({ el: { dom: listBackground },
      getNode: record => rowNodes.get(record), getRecord: row => rowRecords.get(row),
      findFeature: () => ({ isExpanded: key => !collapsed.has(key) }),
    }),
    getSelectionModel: () => ({ deselectAll: () => { picked = []; }, select: records => { picked = records; } }),
  };
  globals.bg.ext = { GetStoreSource: () => source, GetSelectedGridRecords: () => picked };
  const treeView = { animate: true };
  const catalogExpansion = [];
  let familyExpanded = false;
  const family = { data: { text: 'Хранилища данных' }, isLoaded: () => false, isExpanded: () => familyExpanded, expand() {
    catalogExpansion.push(treeView.animate);
    familyExpanded = true;
  } };
  const leaf = { data: { text: provider, iconCls: icon }, parentNode: family, isLeaf: () => true };
  const treeRoot = { childNodes: [family], isLoaded: () => false,
    cascadeBy: visit => (familyExpanded ? [treeRoot, family, leaf] : [treeRoot, family]).forEach(visit) };
  const catalog = el(root, base + ';pnlConnectionsTree', '', {});
  const vendor = control(catalog, base + ';pnlConnectionsTree;ClickHouse;TreeText', provider, opts => {
    assert.equal(opts.double, true);
    addCard();
  });
  Object.assign(treeView, { getNode: () => vendor, getRecord: row => row === vendor ? leaf : null });
  Object.assign(cmp(catalog), { getStore: () => ({ getRoot: () => treeRoot, getProxy: () => ({ type: 'memory' }) }), getView: () => treeView });
  view.Items = { pnlConnectionsTree: cmp(catalog) };

  const rename = record => {
    const release = el(body, 'msgbox', 'Метка:', { cfg: { title: 'Переименование подключения', message: 'Метка:' } }, 'x-window');
    globals.Ext.Msg = cmp(release);
    const field = control(release, 'msgbox;cnt;cnt;txt', '', null);
    control(release, 'msgbox;tlb;ok', 'OK', () => {
      record.data.Title = field.value;
      record.data.GeneratedTitle = false;
      release.remove();
    });
  };
  const inspector = () => root.querySelectorAll('[data-tid=' + JSON.stringify(base + ';PropertyInspector;trpInspector') + ']')[0];
  const openCardMenu = record => {
    const menu = el(body, 'mn', '', {}, 'x-menu');
    control(menu, 'mn;btnRenameConnection', 'Переименовать', () => { menu.remove(); rename(record); });
    handlers.set(menu, () => menu.remove());
  };
  const openBackgroundMenu = () => {
    const menu = el(body, 'mn', '', {}, 'x-menu');
    control(menu, 'mn;btnShowDescription', 'Инспектор свойств', () => {
      menu.remove();
      if (inspector()) return inspector().remove();
      const names = [
        { text: 'Подключение', Value: 'sensitive-placeholder' },
        { text: 'Управляющие переменные', Value: true },
      ];
      const root = {};
      const records = names.map(data => ({ data, parentNode: root }));
      root.childNodes = records;
      root.cascadeBy = fn => [root, ...records].forEach(fn);
      el(view.FView.el.dom, base + ';PropertyInspector;trpInspector', '', { getStore: () => ({ getRoot: () => root }) });
    });
  };
  const toolbar = (name, fn, ext) => control(root, base + ';tbrActions;' + name, name, fn, ext);
  for (const name of ['btnConfigConnection', 'btnAccessModification', 'btnCloneConnection', 'btnTestConnection', 'btnConnect', 'btnDeleteConnection'])
    toolbar(name, null, { disabled: true });
  const table = control(root, base + ';btnTable', 'Table', () => { cmp(table).pressed = true; }, { pressed: false });
  control(root, base + ';btnMedium', 'Tiles', () => { cmp(table).pressed = false; });
  toolbar('btnGroupConnections', () => {
    view.ListView.isGrouping = !view.ListView.isGrouping;
    if (view.ListView.isGrouping) store.group('Group');
  });
  toolbar('btnShowVendors', () => { catalog.style.display = catalog.style.display ? '' : 'none'; });
  toolbar('btnSortConnections', null, { showMenu: () => {
    const menu = el(body, base + ';tbrActions;btnSortConnections;mn', '', {}, 'x-menu');
    control(menu, menu.getAttribute('data-tid') + ';mn.i', 'Сброс сортировки', () => { sorter = undefined; menu.remove(); });
  } });

  let remembered = { filter: 'Группа', search: 'Везде' };
  function openForm(kind) {
    const filtering = kind === 'filter', names = filtering ? options : ['Везде', ...options];
    const tid = base + ';GridMenuItemController' + (filtering ? '-1' : '');
    const panel = el(body, tid, '', {}, 'x-menu');
    let display = remembered[kind], checked = false;
    const field = control(panel, tid + ';fldInput', '', null, { getRawValue: () => field.value });
    if (filtering) control(panel, tid + ';chkItem', '', () => { checked = !checked; }, { getValue: () => checked });
    const load = () => {
      const current = filters[display];
      field.value = filtering ? current?.text ?? '' : '';
      checked = current?.enabled ?? false;
    };
    load();
    const changeColumn = value => { display = value; remembered[kind] = value; load(); };
    control(panel, tid + ';cbxColumns', '', null, { displayField: 'DisplayText', valueField: 'value',
      getStore: () => ({ getRange: () => names.map(DisplayText => ({
        data: { DisplayText, value: DisplayText }, get: field => field === 'value' ? DisplayText : undefined,
      })) }),
      getRawValue: () => display, getValue: () => display,
      getPicker: () => ({ getSelectionModel: () => ({ select() {} }) }),
      select: record => {
        if (record.data.DisplayText !== 'Путь подключения') changeColumn(record.data.DisplayText);
      },
      setValue: changeColumn,
    });
    control(panel, tid + ';btnApply', filtering ? 'Фильтровать' : 'Найти', () => {
      if (filtering) filters[display] = { enabled: checked, text: field.value };
      else {
        const match = getVisible().find(record => (display === 'Везде' ? Object.values(fieldFor) : [fieldFor[display]])
          .some(fieldName => record.data[fieldName].toLowerCase().includes(field.value.toLowerCase())));
        if (match) picked = collapsed.has(match.data[grouped]) ? [] : [match];
      }
      panel.remove();
    });
    handlers.set(panel, () => panel.remove());
  }
  toolbar('btnFilterConnections', () => openForm('filter'));
  toolbar('btnFindConnection', () => openForm('search'));

  let tick = Date.now(), index = 0;
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  navigate(workflow, model);
  const page = {
    ...f.page,
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, arg) => structuredClone(await fn(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) { tick += ms; },
    mouse: { async click(x, y, { button }) {
      assert.equal(button, 'right');
      await handlers.get(document.elementFromPoint(x, y))({ button });
    } },
    locator(value) {
      const locate = () => {
        const [target, child] = value.slice(0, -8).split(' ');
        const query = target.startsWith('#') ? '[id=' + JSON.stringify(target.slice(1)) + ']' : target;
        let nodes = document.querySelectorAll(query);
        if (child) nodes = nodes.flatMap(row => child === '.x-tree-checkbox'
          ? row.querySelectorAll(child) : row.querySelectorAll('[data-tid]')
            .filter(el => el.getAttribute('data-tid').endsWith(';TreeCheckbox')));
        const node = nodes.find(el => el.checkVisibility());
        assert.ok(node, 'Locator points to a visible fixture control');
        return node;
      };
      const click = async (opts, double = false) => {
        const node = locate();
        if (opts.trial) return;
        clicks.push(node.getAttribute('data-tid'));
        await handlers.get(node)({ ...opts, double });
      };
      return { click, dblclick: opts => click(opts, true), fill: async value => { locate().value = value; },
        dispatchEvent: async (name, opts) => {
          assert.equal(name, 'contextmenu');
          await handlers.get(locate())(opts);
        },
        press: async key => {
          assert.equal(key, 'Escape');
          const menu = locate().closest('.x-menu');
          assert.ok(menu);
          handlers.get(menu)();
        },
      };
    },
  };
  const runtime = createActionRuntime({ ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: record => journal.push(record) });
  return { ...f, journal, clicks, model, records: storeRecords, catalog, catalogExpansion, view, filters, el, cmp, handlers, control, navigate,
    async run(action, args = {}) {
      const outcome = await runtime.runStudioOp(op(), { ...request, operation_id: 'ui-' + ++index, action, ...args });
      assert.equal(outcome.cleanup_complete, true, JSON.stringify(outcome));
      assert.equal(controller.Node.data.node, workflow);
      assert.equal(document.querySelectorAll('.x-window,.x-menu').filter(el => el.checkVisibility()).length, 0);
      assert.ok(!clicks.some(tid => /btnSave|btnConnect|btnTestConnection/.test(tid)));
      return outcome;
    },
  };
}

test('reads the memory catalog and client-populated counts in a read-only package', async () => {
  const f = workbenchFixture({ readOnly: true, initial: [
    { title: 'Manual card', generated: false, group: 'Local' },
    { title: 'Automatic label', path: 'example.private.invalid/opaque', group: 'Local' },
    { title: 'Another card', group: 'Remote' },
  ], filters: { Группа: { enabled: true, text: 'Local' } } });
  const result = await f.run('inspect_workbench');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.partialDeepStrictEqual(result.output, {
    catalog: [{ family: 'Хранилища данных', provider_name: provider, icon_cls: icon }],
    view_mode: 'tiles', group_by: 'none', tree_visible: true, package_saved: false,
    visible_count: 2, total_count: 3, hidden_count: 1,
    filters: [{ field: 'group', enabled: true, active: true }, { field: 'label', enabled: false, active: false },
      { field: 'path', enabled: false, active: false }],
  });
  assert.equal(result.output.visible_connections[0].label, 'Manual card');
  assert.equal(result.output.visible_connections[1].label_redacted, true);
  assert.deepEqual(f.catalogExpansion, [false]);
  assert.equal(f.cmp(f.catalog).getView().animate, true);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /example\.private|Automatic label/);
  const remote = workbenchFixture({ remoteFilter: true });
  assert.equal((await remote.run('inspect_workbench')).status, 'NOT_APPLIED');
});

const sensitiveLabels = ['Auth = demo', 'key: abc', 'user:pass@host', 'srv-db:db'];

test('redacts sensitive manual labels across workbench receipts', async () => {
  const f = workbenchFixture({ initial: sensitiveLabels.map(title => ({ title, generated: false })) });
  const configured = await f.run('configure_view', { group_by: 'label' });
  assert.equal(configured.status, 'SUCCEEDED', JSON.stringify(configured));
  for (const row of [...configured.output.visible_connections, ...configured.output.groups]) {
    assert.equal(row.label_redacted, true, 'sensitive label is redacted');
    assert.equal(Object.hasOwn(row, 'label'), false);
  }
});

test('rejects a successful receipt carrying an unredacted sensitive label', async () => {
  const f = workbenchFixture({ initial: [{ title: 'Demo card', generated: false }] });
  const action = 'inspect_workbench';
  const prepared = op().prepare({ ...request, action }, f.workspaceContext);
  const result = await f.run(action);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  for (const label of sensitiveLabels) {
    const row = { ...result.output.visible_connections[0], label };
    const forged = { ...result, output: { ...result.output, visible_connections: [row] } };
    assert.throws(() => op().validateReceipt(prepared, forged), /receipt does not match/);
  }
});

test('creates exactly one untested card using the catalog leaf and optionally renames it', async () => {
  const f = workbenchFixture();
  f.catalog.style.display = 'none';
  const result = await f.run('create_blank', { provider_name: provider, label: 'QA demo card' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.partialDeepStrictEqual(result.output, {
    provider_name: provider, connection_id: id(1), status: 'untested', active: false, label: 'QA demo card', package_saved: false,
  });
  assert.equal(f.records.length, 1);
  assert.equal(f.catalog.style.display, 'none');
  assert.doesNotMatch(JSON.stringify(f.journal), /QA demo card/);
});

test('clears all applied filters and searches the restored list without echoing the query', async () => {
  const f = workbenchFixture({ initial: [{ title: 'First item', group: 'Local' }, { title: 'Second item', group: 'Remote' }],
    filters: { Группа: { enabled: true, text: 'Local' }, Метка: { enabled: true, text: 'First' } } });
  const clear = await f.run('filter', { clear_all: true });
  assert.equal(clear.status, 'SUCCEEDED', JSON.stringify(clear));
  assert.equal(clear.output.visible_count, 2);
  assert.ok(clear.output.filters.every(entry => !entry.enabled && !entry.active));
  assert.equal(f.filters.Группа.enabled, false);
  assert.equal(f.filters.Метка.enabled, false);
  const search = await f.run('search', { scope: 'label', query: 'Second' });
  assert.equal(search.status, 'SUCCEEDED', JSON.stringify(search));
  assert.equal(search.output.matched, true);
  assert.equal(search.output.selected_connection_id, id(2));
  assert.equal(search.effect_possible, false);
  assert.equal((await f.run('search', { scope: 'label', query: 'missing' })).output.matched, false);
  assert.doesNotMatch(JSON.stringify(f.journal), /Second|missing/);
});

test('confirms that applying an enabled empty filter leaves no visible records', async () => {
  const f = workbenchFixture({ initial: [{ title: 'First item' }, { title: 'Second item' }] });
  const result = await f.run('filter', { field: 'label', enabled: true, value: '' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output, { visible_count: 0, hidden_count: 2, total_count: 2 });
  const disabled = await f.run('filter', { field: 'label', enabled: false });
  assert.equal(disabled.output.visible_count, 2);
});

test('inspects property metadata and restores the inspector in a read-only scenario', async () => {
  const f = workbenchFixture({ readOnly: true, initial: [{}, {}] });
  const result = await f.run('inspect_properties', { connection_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.properties, [
    { name: 'Подключение', depth: 0, type: 'section', value_redacted: true },
    { name: 'Управляющие переменные', depth: 0, type: 'section', value: true },
  ]);
  assert.equal(result.effect_possible, false);
  assert.equal(f.clicks.filter(tid => tid === 'mn;btnShowDescription').length, 2);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /sensitive-placeholder/);
  assert.equal((await f.run('inspect_properties', { label: provider })).error.code, 'CONNECTION_LABEL_AMBIGUOUS');
});

test('confirms sorting with the direction key before the field key', async () => {
  const f = workbenchFixture({ initial: [{ title: 'Gamma' }, { title: 'Alpha' }] });
  const result = await f.run('configure_view', { sort: { direction: 'asc', field: 'label' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.visible_connections.map(row => row.label), ['Alpha', 'Gamma']);
});

test('configures table ordering and reports a found card in a collapsed group', async () => {
  const f = workbenchFixture({ initial: [{ title: 'Gamma' }, { title: 'Alpha' }, { title: 'Beta' }] });
  const result = await f.run('configure_view', { view_mode: 'table', tree_visible: false,
    sort: { field: 'label', direction: 'desc' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tree_visible, false);
  assert.deepEqual(result.output.visible_connections.map(row => row.label), ['Gamma', 'Beta', 'Alpha']);

  const grouped = await f.run('configure_view', { group_by: 'label', collapsed_groups: ['Beta'] });
  assert.equal(grouped.status, 'SUCCEEDED', JSON.stringify(grouped));
  assert.deepEqual(grouped.output.groups.map(group => [group.label, group.collapsed]),
    [['Alpha', false], ['Beta', true], ['Gamma', false]]);
  const found = await f.run('search', { scope: 'label', query: 'Beta' });
  assert.equal(found.status, 'SUCCEEDED', JSON.stringify(found));
  assert.partialDeepStrictEqual(found.output, { matched: true, hidden_in_collapsed_group: true, visible_count: 2 });
  assert.equal(Object.hasOwn(found.output, 'selected_connection_id'), false);
  const expanded = await f.run('configure_view', { expand_all_groups: true, sort: 'reset' });
  assert.equal(expanded.output.sort, null);
  assert.equal(expanded.output.visible_count, 3);
  const ungrouped = await f.run('configure_view', { view_mode: 'tiles', group_by: 'none' });
  assert.equal(ungrouped.status, 'SUCCEEDED', JSON.stringify(ungrouped));
  assert.partialDeepStrictEqual(ungrouped.output, { view_mode: 'tiles', group_by: 'none', groups: [] });
});

test('reports the hidden first search match when a later match is visible', async () => {
  const f = workbenchFixture({ initial: [{ title: 'Beta archive' }, { title: 'Beta live' }] });
  const grouped = await f.run('configure_view', { group_by: 'label', collapsed_groups: ['Beta archive'] });
  assert.equal(grouped.status, 'SUCCEEDED', JSON.stringify(grouped));
  assert.deepEqual(grouped.output.visible_connections.map(row => row.label), ['Beta live']);

  const found = await f.run('search', { scope: 'label', query: 'Beta' });
  assert.equal(found.status, 'SUCCEEDED', JSON.stringify(found));
  assert.partialDeepStrictEqual(found.output, { matched: true, hidden_in_collapsed_group: true, visible_count: 1 });
  assert.equal(Object.hasOwn(found.output, 'selected_connection_id'), false);
});

function scenarioFixture({ duplicate = false, derivedPosition, onePage = false, sourceId } = {}) {
  const f = workbenchFixture();
  const { model, workflow, globals, document, el, cmp, control, navigate } = f;
  const prefix = f.workspaceContext.studioWorkspace.metadata.workflowRef.prefix, body = document.body;
  const diagram = model.FDiagram, nodes = diagram.FNodes.FCollection, links = diagram.FLinks.FCollection;
  const canvas = el(body, prefix + ';ModelForm;cmpDiagram');
  canvas.rect = { x: 200, y: 200, width: 400, height: 300 };
  const shapes = new Map();
  diagram.FmxGraph = {
    container: canvas, view: { getState: cell => ({ shape: { node: shapes.get(cell) } }) },
    isCellMovable: () => true, moveCells: ([cell], dx, dy) => { cell.geometry.x += dx; cell.geometry.y += dy; },
  };
  globals.bg.IBGReferenceNodeComponent = {};
  globals.safeCast = async component => component.reference ? component : null;
  let refSource = sourceId ? { Guid: sourceId } : null, selectedNode;
  const addNode = (number, { ref = false, derived = false } = {}) => {
    const component = ref ? { reference: true, Engine: { get ReferencedNode() { return refSource; } } } : {};
    const data = { Component: component }, cell = { geometry: { x: 64, y: 64, width: 40, height: 20 } };
    const node = { FGuid: id(number), FCell: cell, GetData: () => data, FModelNode: data };
    const shape = f.addElement(canvas, 'g');
    shape.rect = { x: 210 + (number - 50) * 55, y: 210, width: 40, height: 20 };
    f.handlers.set(shape, () => {
      selectedNode = node;
      const menu = el(body, 'mn', '', {}, 'x-menu');
      model.FNodeContextMenu = cmp(menu);
      control(menu, 'mn;mniSetupNode', 'Настроить', () => { menu.remove(); openWizard(node); });
    });
    shapes.set(cell, shape);
    node.FPorts = [{ FCollection: (derived ? ['Output_Connection-0', 'Input_Var-0'] : ref ? ['Output_Connection-0'] : [])
      .map(port => {
        const cell = { parent: node.FCell };
        shapes.set(cell, el(canvas, prefix + ';Graph;node-' + number + ';' + port));
        const isVariable = port === 'Input_Var-0';
        return { parent: node, FCell: cell, FType: isVariable ? 0 : 1, FSubType: isVariable ? 1 : 6, FPortIndex: 0 };
      }) }];
    nodes.push(node);
    return node;
  };
  model.GetOneSelectedNode = () => selectedNode;
  const ref = addNode(50, { ref: true }), consumer = addNode(51);
  links.push({ FGuid: id(52), FSourcePort: { parent: ref, FPortIndex: 0 }, FTargetPort: { parent: consumer, FPortIndex: 1 } });

  let paletteSelection = [];
  const treeAnimation = [];
  const accordion = { collapsed: 'left', expand() { this.collapsed = false; }, collapse() { this.collapsed = 'left'; } };
  const section = { collapsed: true, expand() { this.collapsed = false; }, collapse() { this.collapsed = true; } };

  function treeAt(parent, tid, includeOther, contextMenu) {
    const panel = el(parent, tid, '', {});
    const render = { animate: true };
    const current = { data: { text: 'Текущий модуль' },
      expand() { treeAnimation.push(render.animate); this.expanded = true; },
      collapse() { treeAnimation.push(render.animate); this.expanded = false; },
      isExpanded() { return this.expanded ?? false; } };
    const other = { data: { text: 'Другой модуль' } };
    const card = (parentNode, number) => ({ data: { Title: 'Demo connection', node: { Guid: id(number) },
      ConnectionPath: '', checked: false, leaf: true }, parentNode, isLeaf: () => true });
    const first = card(current, 1);
    const cards = duplicate || !includeOther ? [first, card(current, 2)] : [first];
    const external = card(other, 3);
    const root = { childNodes: includeOther ? [current, other] : [current] };
    current.cascadeBy = fn => [current, ...cards].forEach(fn);
    root.cascadeBy = fn => [root, current, ...cards, ...(includeOther ? [other, external] : [])].forEach(fn);
    const rows = new Map(), records = new Map();
    for (const record of [...cards, external]) {
      const row = control(panel, tid + ';row-' + record.data.node.Guid, '', () => contextMenu(record));
      rows.set(record, row);
      records.set(row, record);
      const checkbox = f.addElement(row, 'span', {
        tid: onePage ? null : tid + ';TreeCheckbox',
        className: 'x-tree-checkbox',
      });
      f.handlers.set(checkbox, () => { record.data.checked = true; });
    }
    const tree = cmp(panel);
    Object.assign(render, {
      getNode: record => rows.get(record), getRecord: row => records.get(row),
    });
    Object.assign(tree, { getStore: () => ({ getRoot: () => root }), getView: () => render, getSelectionModel: () => ({
      getSelection: () => paletteSelection, deselectAll: () => { paletteSelection = []; },
      select: records => { paletteSelection = records; },
    }), getChecked: () => cards.filter(record => record.data.checked) });
    return { tree };
  }

  const palette = treeAt(body, prefix + ';ModelForm;pnlConnections', true, record => {
    paletteSelection = [record];
    const menu = el(body, 'mn', '', {}, 'x-menu');
    control(menu, 'mn;mniAddConnectionInheritedNode', 'Добавить узел подключения', () => {
      menu.remove();
      const { FCell } = addNode(53, { derived: true });
      Object.assign(FCell.geometry, derivedPosition);
    });
  });
  model.Items = { pnlConnections: palette.tree, pnlVendorsAccordeon: accordion, pnlConnectionsContainer: section };
  class WizardTreeNode {}
  globals.bg.app.WizardTreeNode = WizardTreeNode;
  class WizardModelComponentForm {}
  function openWizard(node) {
    const tid = prefix + ';WizrdMCF';
    const root = el(body, tid, '', {});
    const form = Object.assign(new WizardModelComponentForm(), { FView: cmp(root), FModelNode: node.FModelNode });
    const active = Object.assign(new WizardTreeNode(), { ParentNode: { FGuid: node.FGuid, ParentNode: workflow } });
    const { tree } = treeAt(root, tid + ';ReferenceNodeComponentWizard;pnlNodesTree', false, () => {});
    let nextClicked = false;
    const close = () => { root.remove(); navigate(workflow, model); };
    control(root, tid + ';btnClose', 'Закрыть', close);
    if (!onePage) control(root, tid + ';btnNext', 'Далее', () => {
      assert.equal(tree.getChecked().length, 1);
      nextClicked = true;
      tree.el.dom.remove();
    });
    control(root, tid + ';btnDone', 'Готово', () => {
      assert.equal(nextClicked, !onePage);
      const [checked] = tree.getChecked();
      assert.equal(tree.getChecked().length, 1);
      refSource = { Guid: checked.data.node.Guid };
      close();
    });
    navigate(active, form);
  }
  return { ...f, treeAnimation, currentClosed: () => accordion.collapsed === 'left' && section.collapsed, nodeCount: () => nodes.length };
}

test('targets the current module when adding a derived node and restores the palette', async () => {
  const f = scenarioFixture();
  const before = await f.run('inspect_scenario_connections');
  assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before));
  assert.equal(before.effect_possible, false);
  assert.deepEqual(before.output.palette.map(row => row.connection_id), [id(1)]);
  assert.partialDeepStrictEqual(before.output.references[0], { broken: true,
    consumers: [{ link_id: id(52), node_id: id(51), input_index: 1 }] });
  const added = await f.run('add_derived', { label: 'Demo connection' });
  assert.equal(added.status, 'SUCCEEDED', JSON.stringify(added));
  assert.partialDeepStrictEqual(added.output, { source_connection_id: id(1), node_id: id(53),
    ports: ['Output_Connection-0', 'Input_Var-0'] });
  const after = await f.run('inspect_scenario_connections');
  assert.equal(after.status, 'SUCCEEDED', JSON.stringify(after));
  assert.deepEqual(after.output.derived_nodes, [{ node_id: added.output.node_id, ports: added.output.ports }]);
  assert.equal(f.currentClosed(), true);
  assert.deepEqual(f.treeAnimation, [false, false]);
  assert.equal(f.model.Items.pnlConnections.getView().animate, true);
  assert.equal(f.nodeCount(), 3);

  const duplicate = scenarioFixture({ duplicate: true });
  assert.equal((await duplicate.run('add_derived', { label: 'Demo connection' })).error.code, 'CONNECTION_LABEL_AMBIGUOUS');
  assert.equal(duplicate.nodeCount(), 2);
});

test('moves a derived node whose default position is outside the canvas bounds', async () => {
  for (const [x, y] of [[0, 0], [-64, 64], [10001, 64], [64, 10001]]) {
    const f = scenarioFixture({ derivedPosition: { x, y } });
    const result = await f.run('add_derived', { connection_id: id(1) });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    const { geometry } = f.model.FDiagram.FNodes.FCollection.find(node => node.FGuid === id(53)).FCell;
    for (const value of [geometry.x, geometry.y]) assert.ok(value >= 64 && value <= 10000, JSON.stringify(geometry));
  }
});

test('repairs a broken reference in place and preserves its consumer', async () => {
  await assertReferenceRepair(scenarioFixture({ duplicate: true }));
});

test('repairs an existing reference in a single-page wizard', async () => {
  await assertReferenceRepair(scenarioFixture({ duplicate: true, onePage: true, sourceId: id(1) }));
});

test('leaves a reference untouched when a different element covers the node shape', async () => {
  const f = scenarioFixture({ duplicate: true, sourceId: id(1) });
  const blocker = f.addElement(f.document.body, 'div');
  blocker.rect = { x: 210, y: 210, width: 40, height: 20 };
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal((await f.run('inspect_scenario_connections')).output.references[0].source_connection_id, id(1));
});

async function assertReferenceRepair(f) {
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output, { node_id: id(50), target_connection_id: id(2), consumers_preserved: true });
  assert.equal(f.nodeCount(), 2);
  const after = await f.run('inspect_scenario_connections');
  assert.partialDeepStrictEqual(after.output.references[0], { source_connection_id: id(2), broken: false,
    consumers: [{ link_id: id(52), node_id: id(51), input_index: 1 }] });
  assert.equal(f.currentClosed(), true);
}

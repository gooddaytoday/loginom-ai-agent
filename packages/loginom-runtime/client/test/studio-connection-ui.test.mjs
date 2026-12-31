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
  assert.throws(() => op().prepare({ ...request, action: 'configure_view', group_by: 'label' }, workspaceContext),
    /selected connection UI action/);
});

const id = n => 'd0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const provider = 'ClickHouse', icon = 'bg-vendor-icon-clickhouseconnection';

function workbenchFixture({ readOnly = false, initial = [], filters = {}, remoteFilter = false, propertyRows, restoreFilterFails = false, nativeRename = false,
  restoreFiltersOnEntry = false, asyncInspector = false, inspectorOpen = false, ignoreSort = false, collapsedRender = 'placeholder',
  batchedFilters = false, packagePath } = {}) {
  const f = createStudioFixture({ readOnly, packagePath });
  const { document, globals, pkg, workflow, controller, components } = f;
  const model = controller.FController;
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const prefix = ref.prefix, base = prefix + ';ConnectionsViewWizard', body = document.body;
  const connections = {}, module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: connections };
  workflow.ParentNode = module;
  model.FDiagram = { FNodes: { FCollection: [] }, FLinks: { FCollection: [] } };
  const handlers = new Map(), journal = [], clicks = [], pending = [];
  const el = (parent, tid, text, ext, className) => f.addElement(parent, 'div', { tid, text, ext, className });
  const cmp = element => components.get(element.id);
  const control = (parent, tid, caption, fn, native = {}) => {
    const node = el(parent, tid, caption, native);
    handlers.set(node, fn ?? (() => {}));
    return node;
  };
  const moduleRoot = el(body, 'module');
  const root = el(body, base);
  const listBackground = el(root, base + ';ListView');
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
  control(moduleRoot, prefix + ';ListView;headercontainer;title_1', 'Подключения', () => {
    if (restoreFiltersOnEntry) {
      for (const setting of Object.values(filters)) setting.enabled = setting.text !== '';
    }
    navigate(connections, view);
  });
  control(moduleRoot, prefix + ';ListView;headercontainer;title_2', 'Scenario', () => navigate(workflow, model));

  const storeRecords = [], rowNodes = new Map(), rowRecords = new Map();
  const fieldFor = { 'Группа': 'Group', 'Метка': 'Title', 'Путь подключения': 'ConnectionPath' };
  const options = Object.keys(fieldFor);
  let picked = [], sorter, grouped, exposureDisabled = false;
  const groupHeaders = new Map(), collapsed = new Set();
  const getVisible = () => {
    const visible = storeRecords.filter(record => Object.entries(filters).every(([caption, setting]) =>
      exposureDisabled || !setting.enabled || (setting.text !== '' && record.data[fieldFor[caption]].toLowerCase().includes(setting.text.toLowerCase()))));
    return sorter ? [...visible].sort((a, b) => String(a.data[sorter.property]).localeCompare(String(b.data[sorter.property]))
      * (sorter.direction === 'DESC' ? -1 : 1)) : visible;
  };
  const addCard = ({ title = provider, group = provider, path = '', generated = true, status = 0 } = {}) => {
    const record = { data: { Data: { Guid: Promise.resolve(id(storeRecords.length + 1)) }, Title: title,
      IconCls: icon, Group: group, ConnectionPath: path, GeneratedTitle: generated, ConnectionStatus: status } };
    storeRecords.push(record);
    const row = control(listBackground, 'row-' + storeRecords.length, title, opts => {
      if (nativeRename && opts.button !== 'right') pending.push(() => { picked = [record]; });
      else picked = [record];
      if (opts.button === 'right') openCardMenu(record);
      else if (!description.getCollapsed()) prepareInspector();
    });
    rowNodes.set(record, row);
    rowRecords.set(row, record);
    return record;
  };
  initial.forEach(addCard);
  const source = { getRange: () => storeRecords.slice(), getCount: () => storeRecords.length };
  let filterDisabled = false, updatingFilters = false;
  const nativeFilter = {
    getDisabled: () => filterDisabled,
    setDisabled(disabled) {
      if (!disabled && restoreFilterFails === 'throw') throw Error('Filter restore failed');
      if (!disabled && restoreFilterFails) return;
      filterDisabled = disabled;
      if (!batchedFilters) exposureDisabled = disabled;
    },
  };
  const filterCollection = {
    get items() { return Object.values(filters).some(setting => setting.enabled) ? [nativeFilter] : []; },
    beginUpdate() { updatingFilters = true; },
    endUpdate() {
      assert.equal(updatingFilters, true);
      updatingFilters = false;
      exposureDisabled = filterDisabled;
    },
  };
  const store = {
    getRange: getVisible, getCount: () => getVisible().length,
    getData: () => ({ items: getVisible(), getSource: () => ({ items: storeRecords }) }),
    isLoading: () => false, isLoaded: () => false, complete: false, isFiltered: () => getVisible().length !== storeRecords.length,
    getRemoteFilter: () => remoteFilter,
    sort: (property, direction) => { if (!ignoreSort) sorter = { property, direction }; },
    getSorters: () => ({ items: sorter ? [{ getProperty: () => sorter.property, getDirection: () => sorter.direction }] : [] }),
    getFilters: () => filterCollection,
    getGrouper: () => grouped && { getProperty: () => grouped },
    clearGrouping: () => store.group(null),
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
          header.className = collapsed.has(key) ? 'x-grid-group-hd x-grid-group-hd-collapsed' : 'x-grid-group-hd';
        });
        header.className = 'x-grid-group-hd';
        groupHeaders.set(key, header);
        rowRecords.set(header, { isCollapsedPlaceholder: true });
      }
    },
  };
  view.Store = store;
  view.ListView = {
    isGrouping: false,
    getColumns: () => [{ dataIndex: 'ConnectionPath' }],
    el: { dom: listBackground }, getView: () => ({ el: { dom: listBackground },
      getNode: record => rowNodes.get(record), getRecord: row => rowRecords.get(row),
      findFeature: () => ({
        isExpanded: key => !collapsed.has(key),
        expand: key => collapsed.delete(key),
        collapse: key => collapsed.add(key),
      }),
      getNodes: () => {
        if (!grouped) return getVisible().map(record => rowNodes.get(record));
        const nodes = store.getGroups().items.flatMap(group => {
          const key = group.getGroupKey();
          if (!collapsed.has(key) || collapsedRender === 'real-card') {
            return group.items.map(record => rowNodes.get(record));
          }
          if (collapsedRender === 'unknown') rowRecords.delete(groupHeaders.get(key));
          return [groupHeaders.get(key)];
        });
        return collapsed.size && collapsedRender === 'reversed' ? nodes.reverse() : nodes;
      },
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
  }, collapse() { familyExpanded = false; } };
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
    const box = nativeRename ? { title: 'Переименование подключения', msg: { el: { dom: { textContent: 'Метка:' } } } }
      : { cfg: { title: 'Переименование подключения', message: 'Метка:' } };
    const tid = nativeRename ? 'msgbox-1' : 'msgbox';
    const release = el(body, null, 'Метка:', box, 'x-window');
    globals.Ext.Msg = cmp(release);
    if (nativeRename) {
      root.classList.add('bg-mask-message');
      view.FView[queue].IsEmpty = false;
    }
    const field = control(release, tid + (nativeRename ? ';field' : ';cnt;cnt;txt'), '', null);
    const close = () => {
      release.remove();
      root.classList.remove('bg-mask-message');
      view.FView[queue].IsEmpty = true;
    };
    const ok = control(release, tid + ';tlb;ok', 'OK', () => {
      record.data.Title = field.value;
      record.data.GeneratedTitle = false;
      close();
    });
    const cancel = control(release, tid + ';tlb;cancel', 'Отмена', close);
    if (nativeRename) {
      globals.Ext.Msg.textField = { inputEl: { dom: field } };
      globals.Ext.Msg.getButton = name => cmp(name === 'ok' ? ok : cancel);
    }
  };
  const openCardMenu = record => {
    const menu = el(body, 'mn', '', {}, 'x-menu');
    control(menu, 'mn;btnRenameConnection', 'Переименовать', () => { menu.remove(); rename(record); });
    handlers.set(menu, () => menu.remove());
  };
  let collapsedDescription = !inspectorOpen, activeInspectorCard;
  const descriptionPanel = el(root, base + ';cntDescription');
  const description = view.Items.cntDescription = {
    el: { dom: descriptionPanel }, getCollapsed: () => collapsedDescription,
  };
  descriptionPanel.style.display = inspectorOpen ? '' : 'none';
  const propertyTreeRoot = {};
  const records = (propertyRows ?? [
    { text: 'Подключение', Value: 'sensitive-placeholder' },
    { text: 'Управляющие переменные', Value: true },
  ]).map(data => ({ data, parentNode: propertyTreeRoot }));
  propertyTreeRoot.childNodes = records;
  propertyTreeRoot.cascadeBy = fn => {
    const visit = record => { fn(record); record.childNodes?.forEach(visit); };
    visit(propertyTreeRoot);
  };
  const propertyStore = { getRoot: () => propertyTreeRoot, getProxy: () => ({ type: 'memory' }) };
  const propertyRender = { animate: true };
  const panel = el(descriptionPanel, base + ';PropertyInspector;trpInspector', '', {
    getStore: () => propertyStore, getView: () => propertyRender,
  });
  const propertyTree = cmp(panel), stub = {};
  const propertyInspector = view.FPropertyInspector = {
    View: { getLayout: () => ({ getActiveItem: () => activeInspectorCard }), [queue]: { IsEmpty: true } },
    FModelNode: storeRecords[0]?.data.Data, [queue]: { IsEmpty: true },
  };
  activeInspectorCard = inspectorOpen ? propertyTree : stub;
  const inspectorExpansions = [];
  for (const record of records.filter(record => record.data.leaf === false)) {
    record.isExpanded = () => record.childNodes?.length > 0;
    record.expand = () => {
      assert.equal(propertyInspector[queue].IsEmpty, true);
      assert.equal(propertyInspector.View[queue].IsEmpty, true);
      assert.equal(activeInspectorCard, propertyTree);
      assert.equal(globals.bg.ObjectEqualsCached(propertyInspector.FModelNode, picked[0]?.data.Data), true);
      inspectorExpansions.push(propertyRender.animate);
      propertyInspector[queue].IsEmpty = false;
      pending.push(() => {
        record.childNodes = (record.data.children ?? []).map(data => ({ data, parentNode: record }));
        propertyInspector[queue].IsEmpty = true;
      });
    };
  }
  function prepareInspector() {
    activeInspectorCard = stub;
    if (!asyncInspector) {
      propertyInspector.FModelNode = picked[0]?.data.Data;
      activeInspectorCard = propertyTree;
      return;
    }
    const selectedModel = picked[0]?.data.Data;
    const remoteModel = { ...selectedModel };
    globals.bg.ObjectEqualsCached = (a, b) => a === remoteModel && b === selectedModel;
    propertyInspector[queue].IsEmpty = false;
    propertyInspector.View[queue].IsEmpty = false;
    pending.push(
      () => { propertyInspector[queue].IsEmpty = true; },
      () => { propertyInspector.View[queue].IsEmpty = true; },
      () => { activeInspectorCard = propertyTree; },
      () => { propertyInspector.FModelNode = remoteModel; },
    );
  }
  control(root, base + ';btnShowDescription', 'Инспектор свойств', () => {
    if (collapsedDescription) {
      collapsedDescription = false;
      descriptionPanel.style.display = '';
      prepareInspector();
      return;
    }
    descriptionPanel.style.display = 'none';
    if (!asyncInspector) { collapsedDescription = true; return; }
    picked = [];
    pending.push(() => {}, () => { collapsedDescription = true; });
  });
  const inspector = () => collapsedDescription ? undefined : panel;
  const toolbar = (name, fn, ext) => control(root, base + ';tbrActions;' + name, name, fn, ext);
  for (const name of ['btnConfigConnection', 'btnAccessModification', 'btnCloneConnection', 'btnTestConnection', 'btnConnect', 'btnDeleteConnection'])
    toolbar(name, null, { disabled: true });
  const table = control(root, base + ';btnTable', 'Table', () => { cmp(table).pressed = true; }, { pressed: false });
  control(root, base + ';btnMedium', 'Tiles', () => { cmp(table).pressed = false; });
  toolbar('btnGroupConnections', () => {
    view.ListView.isGrouping = !view.ListView.isGrouping;
    if (grouped !== 'Title') store.group(view.ListView.isGrouping ? 'Group' : null);
  });
  toolbar('btnShowVendors', () => { catalog.style.display = catalog.style.display ? '' : 'none'; });
  let sortMenu;
  toolbar('btnSortConnections', null, { getMenu: () => sortMenu, showMenu: () => {
    const menu = el(body, base + ';tbrActions;btnSortConnections;menu', '', {}, 'x-menu');
    sortMenu = cmp(menu);
    control(menu, menu.getAttribute('data-tid') + ';reset', 'Сброс сортировки', () => {
      sorter = { property: 'DefaultOrder', direction: 'ASC' };
      menu.remove();
    });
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
    async waitForTimeout(ms) { tick += ms; pending.shift()?.(); },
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
    selection: () => picked.slice(), select: records => { picked = records; }, inspector, inspectorExpansions, family,
    tableMode: () => cmp(table).pressed,
    async run(action, args = {}, { cleanup = true } = {}) {
      const outcome = await runtime.runStudioOp(op(), { ...request, operation_id: 'ui-' + ++index, action, ...args });
      if (cleanup) {
        assert.equal(outcome.cleanup_complete, true, JSON.stringify(outcome));
        assert.equal(controller.Node.data.node, workflow);
        assert.equal(document.querySelectorAll('.x-window,.x-menu').filter(el => el.checkVisibility()).length, 0);
      }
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
  const result = await f.run('inspect_workbench');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.ok(result.output.visible_connections.every(row => row.label_redacted && row.label === undefined));
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /Auth = demo|key: abc|user:pass@host|srv-db:db/);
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
  const miss = await f.run('search', { scope: 'label', query: 'missing' });
  assert.equal(miss.status, 'SUCCEEDED', JSON.stringify(miss));
  assert.equal(miss.output.matched, false);
  assert.equal(Object.hasOwn(miss.output, 'selected_connection_id'), false);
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
  assert.equal(f.clicks.filter(tid => tid.endsWith(';btnShowDescription')).length, 2);
  assert.doesNotMatch(JSON.stringify([result, f.journal]), /sensitive-placeholder/);
  assert.equal((await f.run('inspect_properties', { label: provider })).error.code, 'CONNECTION_LABEL_AMBIGUOUS');
});

test('waits for the native property inspector, expands async branches once and restores the panel', async () => {
  const cases = [
    { text: 'Управляющие переменные', leaf: true, TuneValue: true, DisplayValue: false },
    { text: 'Включено', leaf: true, TuneValue: true, TuneVariable: true, TuneVariableDisplayName: 'нет' },
    { text: 'Обязательный', leaf: true, DisplayValue: 'да',
      node: { PropertyInfo: Promise.resolve({ PropertyName: Promise.resolve('Required') }) } },
    { text: 'Включено', leaf: true, TuneVariable: true, DisplayValue: false },
    { text: 'Параметр', leaf: true, TuneValue: true,
      node: { PropertyInfo: Promise.resolve({ PropertyName: Promise.resolve('Password') }) } },
    { text: 'Обязательный', leaf: true, TuneValue: true,
      node: { get PropertyInfo() { throw Error('Metadata unavailable'); } } },
  ];
  const f = workbenchFixture({ readOnly: true, initial: [{}, {}], asyncInspector: true, propertyRows: [
    { text: 'Включено', leaf: false, children: cases },
    { text: 'Пустая секция', leaf: false },
    { text: 'Управляющие переменные', leaf: false, children: [{ text: 'Включено', leaf: true, TuneValue: true }],
      node: { PropertyInfo: Promise.resolve({ PropertyName: Promise.resolve('Password') }) } },
  ] });
  f.select([f.records[0]]);
  const result = await f.run('inspect_properties', { connection_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.properties.map(({ value, value_redacted: redacted, depth }) => [depth, redacted ?? false, value]), [
    [0, false, null], [1, false, true], [1, false, 'нет'], [1, false, 'да'], [1, false, false],
    [1, true, undefined], [1, true, undefined], [0, true, undefined], [0, true, undefined], [1, true, undefined],
  ]);
  assert.deepEqual(f.inspectorExpansions, [false, false, false]);
  assert.equal(f.view.Items.cntDescription.getCollapsed(), true);
  assert.deepEqual(f.selection(), [f.records[0]]);
  assert.equal(f.clicks.filter(tid => tid.endsWith(';btnShowDescription')).length, 2);
});

test('accepts identical properties after the open inspector switches to a different model', async () => {
  const f = workbenchFixture({ initial: [{}, {}], inspectorOpen: true, asyncInspector: true });
  f.select([f.records[0]]);
  const result = await f.run('inspect_properties', { connection_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(f.view.Items.cntDescription.getCollapsed(), false);
  assert.ok(!f.clicks.some(tid => tid.endsWith(';btnShowDescription')));
});

test('confirms sorting with the direction key before the field key', async () => {
  const f = workbenchFixture({ initial: [{ title: 'Gamma' }, { title: 'Alpha' }] });
  const result = await f.run('configure_view', { sort: { direction: 'asc', field: 'label' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.visible_connections.map(row => row.label), ['Alpha', 'Gamma']);
});

test('configures table ordering and reports a found card in a collapsed group', async () => {
  const f = workbenchFixture({ initial: ['Gamma', 'Alpha', 'Beta'].map(title => ({ title, group: title })) });
  const result = await f.run('configure_view', { view_mode: 'table', tree_visible: false,
    sort: { field: 'label', direction: 'desc' } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.tree_visible, false);
  assert.deepEqual(result.output.visible_connections.map(row => row.label), ['Gamma', 'Beta', 'Alpha']);

  const grouped = await f.run('configure_view', { group_by: 'group', collapsed_groups: ['Beta'] });
  assert.equal(grouped.status, 'SUCCEEDED', JSON.stringify(grouped));
  assert.deepEqual(grouped.output.groups.map(group => [group.label, group.collapsed]),
    [['Alpha', false], ['Beta', true], ['Gamma', false]]);
  assert.deepEqual(grouped.output.visible_connections.map(row => row.label), ['Alpha', 'Gamma']);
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

for (const source of ['list feature', 'untyped render feature', 'header class']) {
  test('confirms collapsed groups using the ' + source, async () => {
    const f = workbenchFixture({ initial: [{ group: 'SQLite' }, { group: 'REST' }] });
    const list = f.view.ListView;
    const render = list.getView();
    const feature = render.findFeature();
    render.findFeature = () => null;
    render.features = [source === 'untyped render feature' ? feature : {}];
    list.getView = () => render;
    if (source === 'list feature') {
      list.groupingFeature = feature;
      render.features = [{ isExpanded: () => true }];
    }

    const result = await f.run('configure_view', { view_mode: 'table', group_by: 'group', collapsed_groups: ['SQLite'] });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.groups.map(group => [group.label, group.collapsed]), [['REST', false], ['SQLite', true]]);
    assert.equal(result.output.visible_count, 1);
  });
}

for (const collapsedRender of ['real-card', 'unknown', 'reversed']) {
  test('refuses to confirm collapsed groups when rendered rows are ' + collapsedRender, async () => {
    const f = workbenchFixture({ collapsedRender, initial: ['Gamma', 'Alpha', 'Beta'].map(title => ({ title, group: title })) });
    const result = await f.run('configure_view', { view_mode: 'table', group_by: 'group', collapsed_groups: ['Beta'] });
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.match(result.error.message, /stage=verifyView/);
  });
}

for (const group_by of ['none', 'group']) {
  test('exits label grouping for ' + group_by + ' when the toolbar leaves the Title grouper', async () => {
    const f = workbenchFixture({ initial: [{ title: 'First', group: 'Local' }] });
    f.view.Store.group('Title');
    f.view.ListView.isGrouping = true;
    const before = await f.run('inspect_workbench');
    assert.equal(before.output.group_by, 'label');

    const result = await f.run('configure_view', { group_by });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.group_by, group_by);
    assert.equal(f.view.Store.getGrouper()?.getProperty(), group_by === 'group' ? 'Group' : undefined);
    assert.equal(f.view.ListView.isGrouping, group_by === 'group');
  });
}

test('reports the hidden first search match when a later match is visible', async () => {
  const f = workbenchFixture({ initial: [{ title: 'Beta archive', group: 'Archive' }, { title: 'Beta live', group: 'Live' }] });
  const grouped = await f.run('configure_view', { group_by: 'group', collapsed_groups: ['Archive'] });
  assert.equal(grouped.status, 'SUCCEEDED', JSON.stringify(grouped));
  assert.deepEqual(grouped.output.visible_connections.map(row => row.label), ['Beta live']);

  const found = await f.run('search', { scope: 'label', query: 'Beta' });
  assert.equal(found.status, 'SUCCEEDED', JSON.stringify(found));
  assert.partialDeepStrictEqual(found.output, { matched: true, hidden_in_collapsed_group: true, visible_count: 1 });
  assert.equal(Object.hasOwn(found.output, 'selected_connection_id'), false);
});

test('redacts inspector values when any internal property name is sensitive', async () => {
  const f = workbenchFixture({ initial: [{}, {}], propertyRows: [
    { text: 'Управляющие переменные', Name: 'Password', Value: true },
  ] });
  const result = await f.run('inspect_properties', { connection_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.properties, [
    { name: 'Управляющие переменные', depth: 0, type: 'section', value_redacted: true },
  ]);
});

test('redacts sensitive and unknown inspector numbers and rejects them at the receipt boundary', async () => {
  const f = workbenchFixture({ initial: [{}, {}], propertyRows: [
    { text: 'Параметр', PropertyName: 'SecretCode', Value: 7 },
    { text: 'Неизвестный параметр', Value: 8 },
  ] });
  const action = 'inspect_properties', args = { connection_id: id(2) };
  const result = await f.run(action, args);
  assert.equal(result.status, 'SUCCEEDED');
  const prepared = op().prepare({ ...request, action, ...args }, f.workspaceContext);
  const forged = { ...result, output: { ...result.output, properties: [
    { name: 'Неизвестный параметр', depth: 0, type: 'section', value: 8 },
  ] } };
  assert.throws(() => op().validateReceipt(prepared, forged), /receipt/);
  assert.ok(result.output.properties.every(row => row.value_redacted && !Object.hasOwn(row, 'value')));
});

test('exposes an inspector target behind a batched filter and restores its collapsed group before reapplying the filter', async () => {
  const f = workbenchFixture({ batchedFilters: true,
    initial: [{ title: 'Shown', group: 'Live' }, { title: 'Hidden', group: 'Archive' }] });
  const grouped = await f.run('configure_view', { group_by: 'group', collapsed_groups: ['Archive'] });
  assert.equal(grouped.status, 'SUCCEEDED');
  const filtered = await f.run('filter', { field: 'label', enabled: true, value: 'Shown' });
  assert.equal(filtered.status, 'SUCCEEDED');
  assert.equal(filtered.output.visible_count, 1);

  const result = await f.run('inspect_properties', { connection_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.connection_id, id(2));
  assert.equal(f.inspector(), undefined);
  const restored = await f.run('inspect_workbench');
  assert.deepEqual(restored.output.filters, filtered.output.filters);
  assert.deepEqual(restored.output.visible_connections, filtered.output.visible_connections);

  await f.run('filter', { clear_all: true });
  const unfiltered = await f.run('configure_view', { group_by: 'group' });
  assert.deepEqual(unfiltered.output.groups.map(group => [group.label, group.collapsed]), [['Archive', true], ['Live', false]]);
});

test('does not confirm inspector cleanup when the exposed filter fails to return', async () => {
  const f = workbenchFixture({ initial: [{ title: 'Shown' }, { title: 'Hidden' }],
    filters: { 'Метка': { enabled: true, text: 'Shown' } }, restoreFilterFails: true });
  const result = await f.run('inspect_properties', { connection_id: id(2) }, { cleanup: false });
  assert.equal(result.cleanup_complete, false);
  assert.notEqual(result.status, 'SUCCEEDED');
});

test('restores inspector and earlier selection independently of filter cleanup', async () => {
  const f = workbenchFixture({ initial: [{ title: 'Shown' }, { title: 'Hidden' }],
    filters: { 'Метка': { enabled: true, text: 'Shown' } }, restoreFilterFails: 'throw', asyncInspector: true });
  f.select([f.records[0]]);
  await f.run('inspect_properties', { connection_id: id(2) }, { cleanup: false });
  assert.equal(f.inspector(), undefined);
  assert.deepEqual(f.selection(), [f.records[0]]);

  const tiles = workbenchFixture({ initial: [{}], ignoreSort: true });
  const result = await tiles.run('configure_view', { sort: { field: 'label', direction: 'desc' } });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(tiles.tableMode(), false);
});

test('reports the possible effect of entering table mode before a group lookup fails', async () => {
  const f = workbenchFixture({ initial: [{}] });
  const result = await f.run('configure_view', { view_mode: 'table', collapsed_groups: ['missing'] });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
});

test('clears filter text when disabling it and when clearing all filters', async () => {
  for (const args of [{ clear_all: true }, { field: 'label', enabled: false }]) {
    const f = workbenchFixture({ initial: [{ title: 'Shown' }, { title: 'Hidden' }],
      filters: { 'Метка': { enabled: true, text: 'Shown' } }, restoreFiltersOnEntry: true });
    assert.equal((await f.run('filter', args)).status, 'SUCCEEDED');
    assert.deepEqual(f.filters['Метка'], { enabled: false, text: '' });
    assert.equal((await f.run('inspect_workbench')).output.visible_count, 2);
  }
});

test('renames a blank card through a numbered message box without a root data-tid while the parent queue is locked', async () => {
  const f = workbenchFixture({ initial: [{}], nativeRename: true });
  f.select([f.records[0]]);
  const result = await f.run('create_blank', { provider_name: provider, label: 'Manual card' }, { cleanup: false });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output, { connection_id: id(2), generated_title: false, label: 'Manual card' });
  assert.deepEqual(f.selection(), [f.records[0]]);
});

function scenarioFixture({ duplicate = false, derivedPosition, onePage = false, sourceId,
  foreignWizard = false, onRepairReadback, derivedSource = id(1), wizardGroup = 'Текущий модуль',
  nodeMenuTid = 'mn', genericPorts = false, invalidPaletteGuid, confirmWizardClose = false,
  referencePort = true, ordinaryReference = false, wrongWizardClass = false, changeRepairPort = false,
  wizardDuplicate, reopened = false, persistedDerived = false, controlVarLink = false, orderLink = false } = {}) {
  const f = workbenchFixture({ packagePath: reopened ? '/fixture/Scenario.lgp' : null });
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
  globals.bg.IBGModelConnectionReferenceComponent = {};
  const connectionSource = Guid => ({ Guid });
  globals.bg.IBGVendorInfo = {};
  const referenceType = globals.bg.IBGReferenceNodeComponent, vendorType = globals.bg.IBGVendorInfo;
  const connectionReferenceType = globals.bg.IBGModelConnectionReferenceComponent;
  globals.safeCast = async (value, type) => (type === connectionReferenceType && value.connectionReference
    || type === referenceType && value.reference || type === vendorType && value.vendor) ? value : null;
  let refSource = sourceId ? connectionSource(sourceId) : null, selectedNode, finished = false;
  class GenericInputNode {}
  class GenericOutputNode {}
  globals.mx = { node: { GenericInputNode, GenericOutputNode } };
  function addPort(node, direction, subtype, name, index = 0) {
    const cell = { parent: node.FCell };
    if (name) shapes.set(cell, el(canvas, prefix + ';Graph;' + node.FGuid + ';' + name));
    const port = { parent: node, FCell: cell, FType: direction, FSubType: subtype };
    if (!reopened) port.FPortIndex = index;
    node.FPorts[direction].FCollection.push(port);
    return port;
  }
  const addNode = (number, { ref = false, ordinary = false, derived = false, type } = {}) => {
    const component = ref || ordinary ? { reference: true, connectionReference: ref, Engine: { get ReferencedNode() {
      if (!finished || !onRepairReadback) return refSource;
      return Promise.resolve().then(() => { onRepairReadback(links); return refSource; });
    } } } : {};
    const data = { Component: component, Vendor: derived && !type ? { vendor: true, Guid: derivedSource } : undefined }, cell = { geometry: { x: 64, y: 64, width: 40, height: 20 } };
    const node = Object.assign(type ? new type() : {}, { FGuid: id(number), FCell: cell, GetData: () => data, FModelNode: data });
    const shape = f.addElement(canvas, 'g');
    shape.rect = { x: 210 + (number - 50) * 55, y: 210, width: 40, height: 20 };
    f.handlers.set(shape, () => {
      selectedNode = node;
      const menu = el(body, nodeMenuTid, '', {}, 'x-menu');
      model.FNodeContextMenu = cmp(menu);
      control(menu, nodeMenuTid + ';mniSetupNode', 'Настроить', () => { menu.remove(); openWizard(node); });
    });
    shapes.set(cell, shape);
    node.FPorts = [{ FCollection: [] }, { FCollection: [] }];
    if (derived || ordinary || ref && referencePort) {
      addPort(node, 1, 6, derived && reopened ? null : 'Output_Connection-0');
    }
    if (derived) addPort(node, 0, 3, 'Input_Var-0');
    nodes.push(node);
    return node;
  };
  model.GetOneSelectedNode = () => selectedNode;
  const ref = addNode(50, { ref: true }), consumer = addNode(51);
  const addLink = (number, source, target) => {
    links.push({ FGuid: id(number), FSourcePort: source, FTargetPort: target,
      FCell: { source: source.FCell, target: target.FCell } });
  };
  if (referencePort) {
    addPort(consumer, 0, 3, 'Input_Var-0');
    addPort(consumer, 0, 6, 'Input_Connection-0');
    const target = addPort(consumer, 0, 6, 'Input_Connection-1', 1);
    const [source] = ref.FPorts[1].FCollection;
    addLink(52, source, target);
  }
  if (controlVarLink) {
    const source = addPort(addNode(57), 1, 3, 'Output_Var-0');
    const target = addPort(addNode(58), 0, 4, 'Input_ControlVar', 2);
    addLink(59, source, target);
  }
  if (orderLink) {
    const successor = addNode(57);
    const source = addPort(consumer, 1, 9, 'Output_Order');
    const target = addPort(successor, 0, 9, 'Input_Order');
    consumer.FOrderOutputPort = consumer.FPorts[1].FCollection.pop();
    successor.FOrderInputPort = successor.FPorts[0].FCollection.pop();
    addLink(60, source, target);
  }
  if (ordinaryReference) addNode(56, { ordinary: true });
  if (persistedDerived) addNode(53, { derived: true });

  if (genericPorts) {
    addNode(54, { derived: true, type: GenericInputNode });
    addNode(55, { derived: true, type: GenericOutputNode });
  }
  let paletteSelection = [];
  const treeAnimation = [];
  const accordion = { collapsed: 'left', expand() { this.collapsed = false; }, collapse() { this.collapsed = 'left'; } };
  const section = { collapsed: true, expand() { this.collapsed = false; }, collapse() { this.collapsed = true; } };

  let wizardPackageExpansions = 0;
  function treeAt(parent, tid, includeOther, contextMenu) {
    const panel = el(parent, tid, '', {});
    const render = { animate: true };
    const hasPackage = !includeOther && Boolean(wizardDuplicate);
    const current = { data: { text: includeOther ? 'Текущий модуль' : wizardGroup },
      expanded: hasPackage,
      expand() { treeAnimation.push(render.animate); this.expanded = true; },
      collapse() { treeAnimation.push(render.animate); this.expanded = false; },
      isExpanded() { return this.expanded ?? false; } };
    if (hasPackage) current.data.nodeType = 3;
    const other = hasPackage ? {
      data: { text: 'Package1', nodeType: 1 },
      isExpanded: () => wizardPackageExpansions > 0,
      isLoaded: () => wizardPackageExpansions > 0,
      expand() { wizardPackageExpansions++; },
    } : { data: { text: 'Другой модуль' } };
    const card = (parentNode, number) => ({ data: { Title: 'Demo connection', node: { Guid: id(number) },
      ConnectionPath: '', checked: false, leaf: true }, parentNode, isLeaf: () => true });
    const first = card(current, 1);
    const cards = duplicate || !includeOther ? [first, card(current, 2)] : [first];
    if (hasPackage && wizardDuplicate === 'current module') cards.push(card(current, 2));
    if (includeOther && invalidPaletteGuid !== undefined) cards.push(card(current, invalidPaletteGuid));
    const external = card(other, hasPackage ? 2 : 3);
    const root = { childNodes: includeOther || hasPackage ? [current, other] : [current] };
    current.cascadeBy = fn => [current, ...cards].forEach(fn);
    root.cascadeBy = fn => {
      fn(root);
      current.cascadeBy(fn);
      if (includeOther || hasPackage) fn(other);
      if (includeOther || wizardPackageExpansions) fn(external);
    };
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
  class ConnectionReferenceComponentWizard {}
  class ReferenceNodeComponentWizard {}
  function openWizard(node) {
    const tid = prefix + ';WizrdMCF';
    const root = el(body, tid, '', {});
    const form = Object.assign(new WizardModelComponentForm(), { FView: cmp(root), FModelNode: node.FModelNode });
    const active = Object.assign(new WizardTreeNode(), { ParentNode: { FGuid: node.FGuid, ParentNode: workflow } });
    const { tree } = treeAt(root, tid + ';ConnectionReferenceComponentWizard;pnlNodesTree', false, () => {});
    const Wizard = wrongWizardClass ? ReferenceNodeComponentWizard : ConnectionReferenceComponentWizard;
    form.FWizardItems = { FItems: [{ FWizard: new Wizard() }] };
    let nextClicked = false;
    const close = () => { root.remove(); navigate(workflow, model); };
    control(root, tid + ';btnClose', 'Закрыть', () => {
      if (!confirmWizardClose) return close();
      const message = 'Вы действительно хотите закрыть мастер настройки?';
      const dialog = el(body, null, message, { cfg: { message } }, 'x-window');
      globals.Ext.Msg = cmp(dialog);
      control(dialog, 'msgbox-1;tlb;yes', 'Да', () => { dialog.remove(); close(); });
    });
    control(root, tid + ';btnNext', 'Далее', () => {
      assert.equal(tree.getChecked().length, 1);
      nextClicked = true;
      tree.el.dom.remove();
    }, { disabled: onePage || confirmWizardClose });
    control(root, tid + ';btnDone', 'Готово', () => {
      assert.equal(nextClicked, !onePage);
      const [checked] = tree.getChecked();
      assert.equal(tree.getChecked().length, 1);
      refSource = connectionSource(checked.data.node.Guid);
      if (!referencePort) addPort(node, 1, 6, 'Output_Connection-0');
      if (changeRepairPort) addPort(node, 0, 4, 'Input_ControlVar');
      finished = true;
      close();
    }, { disabled: confirmWizardClose });
    if (!foreignWizard) navigate(active, form);
  }
  return { ...f, treeAnimation, currentClosed: () => accordion.collapsed === 'left' && section.collapsed,
    nodeCount: () => nodes.length, wizardPackageExpansions: () => wizardPackageExpansions };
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
    ports: ['Input_Var-0', 'Output_Connection-0'] });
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

test('inventories and repairs a reference beside an explicitly indexed control-variable line', async () => {
  const f = scenarioFixture({ duplicate: true, sourceId: id(1), controlVarLink: true });
  const { FLinks, FNodes } = f.model.FDiagram;
  const lines = FLinks.FCollection.map(edge => ({ edge, ...edge }));
  const [reference, consumer] = FNodes.FCollection;
  const before = await f.run('inspect_scenario_connections');
  assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before));
  assert.equal(before.cleanup_complete, true);
  assert.equal(before.output.package_saved, false);
  assert.equal(before.effect_possible, false);
  assert.deepEqual(before.output.references, [{
    node_id: id(50), source_connection_id: id(1), broken: false,
    consumers: [{ link_id: id(52), node_id: id(51), input_index: 1 }],
  }]);
  assert.deepEqual(f.clicks, []);

  await assertReferenceRepair(f, 4);
  assert.equal(FNodes.FCollection[0], reference);
  assert.equal(FNodes.FCollection[1], consumer);
  assert.equal(FLinks.FCollection.length, 2);
  for (const [i, edge] of FLinks.FCollection.entries()) {
    assert.equal(edge, lines[i].edge);
    assert.equal(edge.FGuid, lines[i].FGuid);
    assert.equal(edge.FSourcePort, lines[i].FSourcePort);
    assert.equal(edge.FTargetPort, lines[i].FTargetPort);
    assert.equal(edge.FCell, lines[i].FCell);
    assert.equal(edge.FCell.source, edge.FSourcePort.FCell);
    assert.equal(edge.FCell.target, edge.FTargetPort.FCell);
  }
  assert.equal(FLinks.FCollection[1].FTargetPort.FPortIndex, 2);
  assert.ok(!f.clicks.some(tid => /btnSave/.test(tid)));
});

test('inventories a reopened reference beside a native order line indexed at zero', async () => {
  const f = scenarioFixture({ reopened: true, sourceId: id(1), orderLink: true });
  const links = f.model.FDiagram.FLinks.FCollection;
  const [, order] = links;
  order.FSourcePort.FPortIndex = order.FTargetPort.FPortIndex = 0;
  const result = await f.run('inspect_scenario_connections');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(result.output.references, [{
    node_id: id(50), source_connection_id: id(1), broken: false,
    consumers: [{ link_id: id(52), node_id: id(51), input_index: 1 }],
  }]);
  assert.deepEqual(links.map(line => line.FGuid), [id(52), id(60)]);
  assert.deepEqual(f.clicks, []);
});

test('repairs a reopened reference beside a native order line without stored indexes', async () => {
  const f = scenarioFixture({ duplicate: true, reopened: true, sourceId: id(1), orderLink: true });
  const { FLinks, FNodes } = f.model.FDiagram;
  const originals = FLinks.FCollection.map(edge => ({ edge, ...edge }));
  const nodes = FNodes.FCollection.slice();
  const [, order] = FLinks.FCollection;
  order.FSourcePort.FPortIndex = null;

  await assertReferenceRepair(f, 3);

  assert.equal(FLinks.FCollection.length, 2);
  for (const [i, edge] of FLinks.FCollection.entries()) {
    assert.equal(edge, originals[i].edge);
    assert.equal(edge.FGuid, originals[i].FGuid);
    assert.equal(edge.FSourcePort, originals[i].FSourcePort);
    assert.equal(edge.FTargetPort, originals[i].FTargetPort);
    assert.equal(edge.FCell, originals[i].FCell);
    assert.equal(edge.FCell.source, edge.FSourcePort.FCell);
    assert.equal(edge.FCell.target, edge.FTargetPort.FCell);
  }
  for (const [i, node] of FNodes.FCollection.entries()) assert.equal(node, nodes[i]);
  assert.equal(order.FSourcePort.FPortIndex, null);
  assert.ok(!Object.hasOwn(order.FTargetPort, 'FPortIndex'));
  assert.ok(!f.clicks.some(tid => /btnSave/.test(tid)));
});

test('refuses repair before opening a wizard when native order endpoints cannot be proved', async t => {
  const invalid = {
    'different port object': order => { order.FSourcePort = { ...order.FSourcePort }; },
    'different owner with the same GUID': ({ FSourcePort: port }) => { port.parent = { ...port.parent }; },
    'cell with a different owner': ({ FSourcePort: port, FTargetPort: target }) => {
      port.FCell = { parent: target.parent.FCell };
    },
    'missing cell': ({ FSourcePort: port }) => { delete port.FCell; },
    'wrong direction': ({ FSourcePort: port }) => { port.FType = 0; },
    'wrong subtype': ({ FSourcePort: port }) => { port.FSubType = 6; },
    'nonzero index': ({ FSourcePort: port }) => { port.FPortIndex = 1; },
    'string zero index': ({ FSourcePort: port }) => { port.FPortIndex = '0'; },
    'port listed only in FPorts': ({ FSourcePort: port }) => {
      delete port.parent.FOrderOutputPort;
      port.parent.FPorts[1].FCollection.push(port);
    },
    'same port in FPorts': ({ FSourcePort: port }) => { port.parent.FPorts[1].FCollection.push(port); },
    'same cell in the opposite FPorts group': ({ FSourcePort: port }) => {
      port.parent.FPorts[0].FCollection[0].FCell = port.FCell;
    },
    'same port in the opposite order slot': ({ FSourcePort: port }) => { port.parent.FOrderInputPort = port; },
    'same cell in the opposite order slot': ({ FSourcePort: port }) => {
      port.parent.FOrderInputPort = { parent: port.parent, FType: 0, FSubType: 9, FCell: port.FCell };
    },
    'invalid FPorts group': ({ FSourcePort: port }) => { port.parent.FPorts[0].FCollection = null; },
  };
  for (const [description, corrupt] of Object.entries(invalid)) {
    await t.test(description, async () => {
      const f = scenarioFixture({ duplicate: true, reopened: true, sourceId: id(1), orderLink: true });
      const links = f.model.FDiagram.FLinks.FCollection;
      const [reference, order] = links;
      order.FSourcePort.FPortIndex = order.FTargetPort.FPortIndex = 0;
      corrupt(order);

      const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });

      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, 'CONNECTION_UI_UNCONFIRMED');
      assert.match(result.error.message, /stage=repairBaseline/);
      assert.equal(result.cleanup_complete, true);
      assert.equal(result.effect_possible, false);
      assert.deepEqual(f.clicks, []);
      assert.deepEqual(links.map(line => line.FGuid), [id(52), id(60)]);
      assert.equal(links[0], reference);
      assert.equal(links[1], order);
      assert.equal((await reference.FSourcePort.parent.GetData().Component.Engine.ReferencedNode).Guid, id(1));
    });
  }
});

test('repairs a reopened reference in place with unindexed line endpoints', async () => {
  const f = scenarioFixture({ duplicate: true, reopened: true, sourceId: id(1) });
  const links = f.model.FDiagram.FLinks.FCollection;
  const [edge] = links;
  const { FSourcePort: source, FTargetPort: target } = edge;
  await assertReferenceRepair(f);
  assert.equal(links.length, 1);
  assert.equal(links[0], edge);
  assert.equal(edge.FSourcePort, source);
  assert.equal(edge.FTargetPort, target);
  assert.ok([source, target].every(port => !Object.hasOwn(port, 'FPortIndex')));
  assert.ok(!f.clicks.some(tid => /btnSave/.test(tid)));
});

test('refuses repair before opening a wizard when line endpoints cannot be proved', async t => {
  const invalid = {
    'foreign node with the same GUID': edge => {
      const port = edge.FTargetPort;
      port.parent = { ...port.parent };
    },
    'different port object': edge => { edge.FTargetPort = { ...edge.FTargetPort }; },
    'wrong cell parent': edge => { edge.FTargetPort.FCell.parent = edge.FSourcePort.parent.FCell; },
    'missing cell': edge => { delete edge.FTargetPort.FCell; },
    'missing collection membership': edge => { edge.FTargetPort.parent.FPorts[0].FCollection.pop(); },
    'ambiguous collection membership': edge => {
      edge.FTargetPort.parent.FPorts[0].FCollection.push(edge.FTargetPort);
    },
    'wrong direction': edge => { edge.FTargetPort.FType = 1; },
    'invalid subtype': edge => { edge.FTargetPort.FSubType = -1; },
    'contradictory index': edge => { edge.FTargetPort.FPortIndex = 2; },
    'negative index': edge => { edge.FTargetPort.FPortIndex = -1; },
    'control port in the wrong direction collection': (_edge, control) => {
      const { FTargetPort: port } = control;
      port.parent.FPorts[1].FCollection.push(port.parent.FPorts[0].FCollection.pop());
    },
    'fractional explicit control index': (_edge, control) => { control.FTargetPort.FPortIndex = 1.5; },
  };
  for (const [description, corrupt] of Object.entries(invalid)) {
    await t.test(description, async () => {
      const f = scenarioFixture({ duplicate: true, sourceId: id(1), controlVarLink: true });
      const links = f.model.FDiagram.FLinks.FCollection;
      const [edge, control] = links;
      corrupt(edge, control);
      const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, 'CONNECTION_UI_UNCONFIRMED');
      assert.match(result.error.message, /stage=repairBaseline/);
      assert.equal(result.cleanup_complete, true);
      assert.equal(result.effect_possible, false);
      assert.deepEqual(f.clicks, []);
      assert.equal(links[0], edge);
      assert.equal((await edge.FSourcePort.parent.GetData().Component.Engine.ReferencedNode).Guid, id(1));
    });
  }
});

test('repairs a reference without expanding the wizard package branch that duplicates the target', async () => {
  const f = scenarioFixture({ duplicate: true, sourceId: id(1), wizardDuplicate: 'package', wizardGroup: 'Модуль сценария' });
  await assertReferenceRepair(f);
  assert.equal(f.wizardPackageExpansions(), 0);
});

test('refuses to repair when the wizard current module duplicates the target', async () => {
  const f = scenarioFixture({ duplicate: true, sourceId: id(1), wizardDuplicate: 'current module' });
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.match(result.error.message, /stage=wizardTarget/);
  assert.ok(!f.clicks.some(tid => /btnDone|btnNext|TreeCheckbox/.test(tid)));
  assert.equal(f.wizardPackageExpansions(), 0);
  assert.equal((await f.run('inspect_scenario_connections')).output.references[0].source_connection_id, id(1));
});

test('inventories native connection references with or without ports and excludes ordinary references', async () => {
  for (const [sourceId, referencePort] of [[id(1), true], [undefined, false], [id(2), false]]) {
    const f = scenarioFixture({ sourceId, referencePort, ordinaryReference: true });
    const result = await f.run('inspect_scenario_connections');
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.references, [{
      node_id: id(50), source_connection_id: sourceId ?? null, broken: !sourceId,
      consumers: referencePort ? [{ link_id: id(52), node_id: id(51), input_index: 1 }] : [],
    }]);
  }
});

test('inventories a reopened line using the consumer index within its port subtype', async () => {
  const f = scenarioFixture({ reopened: true, sourceId: id(1) });
  const [edge] = f.model.FDiagram.FLinks.FCollection;
  edge.FTargetPort.FPortIndex = null;
  const result = await f.run('inspect_scenario_connections');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(result.output.references, [{
    node_id: id(50), source_connection_id: id(1), broken: false,
    consumers: [{ link_id: id(52), node_id: id(51), input_index: 1 }],
  }]);
  assert.equal(edge.FTargetPort.FPortIndex, null);
  assert.ok(!Object.hasOwn(edge.FSourcePort, 'FPortIndex'));
  assert.deepEqual(f.clicks, []);
});

test('identifies a reopened derived connection by the native output without a drawing tag', async () => {
  const f = scenarioFixture({ reopened: true, sourceId: id(1), persistedDerived: true });
  const derived = f.model.FDiagram.FNodes.FCollection.find(node => node.FGuid === id(53));
  const [output] = derived.FPorts[1].FCollection;
  output.FPortIndex = null;
  const result = await f.run('inspect_scenario_connections');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.derived_nodes, [{ node_id: id(53), ports: ['Input_Var-0', 'Output_Connection-0'] }]);
  assert.equal(output.FPortIndex, null);
  assert.deepEqual(f.clicks, []);
});

test('repairs a broken reference whose connection port appears after Done', async () => {
  const f = scenarioFixture({ duplicate: true, referencePort: false });
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output, { node_id: id(50), target_connection_id: id(2), consumers_preserved: true });
  assert.equal(f.model.FDiagram.FNodes.FCollection[0].FPorts[1].FCollection.length, 1);
  assert.deepEqual((await f.run('inspect_scenario_connections')).output.references, [{
    node_id: id(50), source_connection_id: id(2), broken: false, consumers: [],
  }]);
});

test('requires a healthy reference to retain its exact ports during repair', async () => {
  const f = scenarioFixture({ duplicate: true, sourceId: id(1), changeRepairPort: true });
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.error.code, 'CONNECTION_CONSUMERS_CHANGED');
});

test('requires the connection reference wizard class before selecting a target', async () => {
  const f = scenarioFixture({ duplicate: true, sourceId: id(1), wrongWizardClass: true });
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.ok(!f.clicks.some(tid => /btnDone|btnNext|TreeCheckbox/.test(tid)));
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

test('confirms closing its reference wizard through a message box without a root data-tid', async () => {
  const f = scenarioFixture({ duplicate: true, sourceId: id(1), confirmWizardClose: true });
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.ok(f.clicks.includes('msgbox-1;tlb;yes'));
  assert.equal((await f.run('inspect_scenario_connections')).output.references[0].source_connection_id, id(1));
});

test('does not click a foreign reference wizard with an identical tree', async () => {
  const f = scenarioFixture({ duplicate: true, foreignWizard: true, sourceId: id(1) });
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) }, { cleanup: false });
  assert.notEqual(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, false);
  assert.ok(!f.clicks.some(tid => /btnDone|btnNext|TreeCheckbox|btnClose/.test(tid)));
});

test('refuses to confirm consumers if a link is removed during reference readback', async () => {
  const f = scenarioFixture({ duplicate: true, onRepairReadback: links => links.splice(0), sourceId: id(1) });
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.output.consumers_preserved, undefined);
});

test('refuses to confirm repair if the order line disappears during readback', async () => {
  const f = scenarioFixture({
    duplicate: true, reopened: true, sourceId: id(1), orderLink: true,
    onRepairReadback: links => { links.splice(1, 1); },
  });
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'CONNECTION_CONSUMERS_CHANGED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.consumers_preserved, undefined);
  assert.ok(!f.clicks.some(tid => /btnSave/.test(tid)));
});

test('refuses to confirm repair if the adjacent control port index changes during readback', async () => {
  const f = scenarioFixture({
    duplicate: true, sourceId: id(1), controlVarLink: true,
    onRepairReadback: ([, control]) => { control.FTargetPort.FPortIndex = 3; },
  });
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'CONNECTION_CONSUMERS_CHANGED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.consumers_preserved, undefined);
  assert.ok(!f.clicks.some(tid => /btnSave/.test(tid)));
});

test('does not move the newly added node when the native vendor GUID differs', async () => {
  const f = scenarioFixture({ derivedSource: id(2), derivedPosition: { x: 0, y: 0 } });
  const result = await f.run('add_derived', { connection_id: id(1) });
  assert.equal(result.status, 'AMBIGUOUS');
  const node = f.model.FDiagram.FNodes.FCollection.find(node => node.FGuid === id(53));
  assert.deepEqual([node.FCell.geometry.x, node.FCell.geometry.y], [0, 0]);
});

test('repairs through Done with Next disabled and without a current-module group in the wizard', async () => {
  await assertReferenceRepair(scenarioFixture({ duplicate: true, onePage: true, wizardGroup: 'Модуль' }));
});

test('opens the actual node context menu when its tag ends with mnuNode', async () => {
  await assertReferenceRepair(scenarioFixture({ duplicate: true, nodeMenuTid: 'ModelForm;mnuNode' }));
});

test('excludes generic input and output nodes from derived connections even when ports match', async () => {
  const f = scenarioFixture({ genericPorts: true });
  const result = await f.run('inspect_scenario_connections');
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.derived_nodes, []);
});

test('fails inventory when palette leaves have duplicate or unavailable GUIDs', async () => {
  for (const invalidPaletteGuid of [1, 'unavailable']) {
    const f = scenarioFixture({ invalidPaletteGuid });
    const result = await f.run('inspect_scenario_connections');
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'CONNECTION_PALETTE_IDENTITIES');
  }
});

async function assertReferenceRepair(f, nodeCount = 2) {
  const result = await f.run('repair_reference', { node_id: id(50), target_connection_id: id(2) });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, true);
  assert.partialDeepStrictEqual(result.output, {
    node_id: id(50), target_connection_id: id(2), consumers_preserved: true, package_saved: false,
  });
  assert.equal(f.nodeCount(), nodeCount);
  const after = await f.run('inspect_scenario_connections');
  assert.partialDeepStrictEqual(after.output.references[0], { node_id: id(50), source_connection_id: id(2), broken: false,
    consumers: [{ link_id: id(52), node_id: id(51), input_index: 1 }] });
  assert.equal(f.currentClosed(), true);
}

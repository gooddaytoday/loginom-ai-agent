import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const op = () => findStudioOp('dock_connection_selection');
const request = { operation_id: 'connection-selection', document_id: 'doc-1', workflow_id: 'wf-1' };
const prepare = (args, fixture = createStudioFixture()) => op().prepare({ ...request, ...args }, fixture.workspaceContext);

test('Dock registers selection inspection for a prepared scenario and gates delete preview on write access', () => {
  const fixture = createStudioFixture({ readOnly: true });
  assert.ok(op(), 'dock_connection_selection is registered');
  assert.equal(op().action.action_key, 'connection.selection');
  assert.equal(op().tool.inputSchema.additionalProperties, false);
  assert.equal(op().action.output_schema.properties.package_saved.const, false);
  assert.doesNotThrow(() => prepare({ action: 'inspect_empty_menus' }, fixture));
  assert.throws(() => prepare({ action: 'preview_delete_prompt', method: 'delete_key', label: 'SQLite' }, fixture), /writable/);
});

test('selection validates the target count, duplicate IDs and safe labels before dispatch', () => {
  for (const args of [
    { action: 'inspect_empty_menus', mode: 'clear' },
    { action: 'select_and_inspect_menus', mode: 'single', label: 'A', labels: ['A'] },
    { action: 'select_and_inspect_menus', mode: 'shift_range', labels: ['Alpha'] },
    { action: 'select_and_inspect_menus', mode: 'ctrl_toggle', connection_ids: [id(1), '{' + id(1) + '}'] },
    { action: 'preview_delete_prompt', method: 'row_cross', labels: ['Alpha', 'Beta'] },
    { action: 'preview_delete_prompt', method: 'delete_key', label: 'https:' + '//example.invalid' },
  ]) assert.throws(() => prepare(args));
  assert.doesNotThrow(() => prepare({ action: 'preview_delete_prompt', method: 'delete_key', connection_ids: [id(1), id(2)] }));
});

const id = number => 'c0000000-0000-4000-8000-' + String(number).padStart(12, '0');
const placeholder = 'Выделите узел, чтобы посмотреть его свойства';
const cardCommands = ['btnConfigConnection', 'btnAccessModification', 'btnCloneConnection',
  'btnTestConnection', 'btnConnect', 'btnDeleteConnection'];
const backgroundCommands = ['btnShowVendors', 'btnGroupConnections', 'btnMedium', 'btnTable',
  'btnShowDescription', 'btnDeactivateAll', 'mniAutogenerateSelectedTitles', 'btnSortConnections'];
const fields = ['Везде', 'Группа', 'Метка', 'Путь подключения'];

function workbench({ titles = ['Alpha', 'Beta', 'Alpha'], promptMismatch = false, noButton = true,
  foreignModal = false, changesOnCancel = false, groupMenuOnBackground = false, incompleteForm = false,
  inputsBranch = 'expandable', inputsTitle = 'Входные порты', delayedInspector = false, extraColumnItems = false } = {}) {
  const f = createStudioFixture();
  const { globals, document, workflow, pkg, controller, components, workspaceContext } = f;
  const body = document.body, model = controller.FController;
  const ref = workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Сценарий' }];
  const prefix = ref.prefix, base = prefix + ';ConnectionsViewWizard';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} };
  workflow.ParentNode = module;
  model.FDiagram = {};
  const actions = new Map(), keys = new Map(), events = [], journal = [];
  const add = (parent, tid, text = '', handler, options) => {
    const node = f.addElement(parent, options?.tag ?? 'div', { tid, text, ext: {}, ...options });
    node.querySelector = query => node.querySelectorAll(query)[0] ?? null;
    if (handler) actions.set(node, handler);
    return node;
  };
  const cmp = el => components.get(el.id);
  const el = dom => ({ dom });
  const moduleRoot = add(body, 'module');
  const root = add(body, base);
  const listDom = add(root, base + ';ListView');
  listDom.rect = { x: 0, left: 0, y: 0, width: 800, height: 560, bottom: 560 };
  const inspector = add(root, base + ';description');
  const stub = add(inspector, base + ';PropertyInspector;lblStubView', placeholder);
  let picked = [], openInspector = false, treeOpen = true, grouping = false, groupsBy, drafts = '';
  const records = titles.map((Title, i) => ({ data: { Title, Guid: id(i + 1), Data: { Guid: id(i + 1) },
    Group: 'SQLite', IconCls: 'sqlite', ConnectionPath: i === 1 ? 'example.invalid/private' : '',
    GeneratedTitle: i === 1, ConnectionStatus: i, Deletable: true } }));
  const rows = new Map(), toolbar = {};
  const selectionModel = { getSelection: () => picked, deselectAll: () => { picked = []; }, select: records => { picked = records.slice(); } };
  const data = { getRange: () => records.slice(), getCount: () => records.length };
  let collapsed = true;
  const store = { ...data, getData: () => ({ items: records }), getGrouper: () => groupsBy,
    getGroups: () => ({ items: records.length ? [{ getGroupKey: () => 'SQLite', items: records }] : [] }),
    group: value => { groupsBy = value; }, clearGrouping: () => { groupsBy = undefined; } };
  const feature = { isExpanded: () => !collapsed, expand: () => { collapsed = false; }, collapse: () => { collapsed = true; } };
  const list = { el: el(listDom), getSelectionModel: () => selectionModel, isGrouping: false,
    groupingFeature: feature, getNode: record => rows.get(record), getRecord: node => [...rows].find(([, v]) => v === node)?.[0] };
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), { FView: { el: el(root) }, ListView: list, Store: store, Items: {} });
  globals.bg.ext = { GetStoreSource: () => data, GetSelectedGridRecords: () => picked };
  const go = (node, form) => {
    controller.Node.data.node = node;
    controller.FController = form;
    moduleRoot.style.display = node === module ? '' : 'none';
    root.style.display = node === module.FConnectionsNode ? '' : 'none';
  };
  go(workflow, model);
  const crumb = add(body, prefix + ';cnrNaviMode;b.s_0', 'Module', () => go(module, { FView: { el: el(moduleRoot) } }));
  cmp(crumb)._node = { data: { node: module } };
  add(moduleRoot, prefix + ';ListView;headercontainer;title_1', 'Подключения', () => go(module.FConnectionsNode, view));
  add(moduleRoot, prefix + ';ListView;headercontainer;title_2', 'Сценарий', () => go(workflow, model));

  const catalog = add(root, base + ';pnlConnectionsTree');
  const family = add(catalog, 'family', 'Базы данных'), leaf = add(catalog, 'leaf', 'SQLite');
  const catalogRoot = { childNodes: [] };
  const familyRecord = { parentNode: catalogRoot, data: { text: 'Базы данных' }, isLeaf: () => false, isExpanded: () => true };
  const leafRecord = { parentNode: familyRecord, data: { text: 'SQLite', iconCls: 'sqlite' }, isLeaf: () => true };
  catalogRoot.cascadeBy = visitor => [catalogRoot, familyRecord, leafRecord].forEach(visitor);
  Object.assign(cmp(catalog), { getStore: () => ({ getRoot: () => catalogRoot }), getNode: r => r === familyRecord ? family : leaf,
    getRecord: node => node === family ? familyRecord : leafRecord,
    getSelectionModel: () => catalogModel });
  const catalogModel = { getSelection: () => [], deselectAll() {} };
  actions.set(family, () => {});
  actions.set(leaf, () => {});
  keys.set(family, key => assert.equal(key, 'Enter'));
  view.Items.pnlConnectionsTree = cmp(catalog);
  view.Items.cntDescription = { el: el(inspector), getCollapsed: () => !openInspector };
  inspector.style.display = 'none';
  const propTree = add(inspector, base + ';PropertyInspector;trpInspector');
  const branchNode = add(propTree, 'inspector-inputs', inputsTitle);
  const variablesNode = add(branchNode, 'inspector-variables', 'Управляющие переменные');
  const detailNode = add(propTree, 'inspector-detail', 'Подключение');
  let expanded = true;
  const propRoot = {};
  const setExpanded = value => {
    expanded = value;
    variablesNode.style.display = value ? '' : 'none';
  };
  const branch = { parentNode: propRoot, data: { text: inputsTitle }, isLeaf: () => inputsBranch === 'leaf', isExpanded: () => expanded,
    expand: () => setExpanded(true), collapse: () => setExpanded(false) };
  const variables = { parentNode: branch, data: { text: variablesNode.textContent }, isLeaf: () => false, isExpanded: () => false };
  const detail = { parentNode: propRoot, data: { text: 'Подключение' }, isLeaf: () => true };
  let inspectorFrame = 'ready';
  const inspectorUpdates = [];
  const showInspectorFrame = frame => {
    inspectorFrame = frame;
    stub.style.display = frame === 'stub' || !picked.length ? '' : 'none';
    propTree.style.display = stub.style.display ? '' : 'none';
  };
  view.FPropertyInspector = {
    View: { getLayout: () => ({ getActiveItem: () => stub.style.display ? cmp(propTree) : cmp(stub) }) },
    get FModelNode() { return (inspectorFrame === 'previous' ? records[0] : picked[0])?.data.Data; },
  };
  propRoot.cascadeBy = visitor => {
    visitor(propRoot);
    if (inspectorFrame === 'stub' || inspectorFrame === 'empty') return;
    visitor(detail);
    if (inspectorFrame === 'ready' && inputsBranch !== 'absent') {
      visitor(branch);
      if (!branch.isLeaf()) visitor(variables);
    }
  };
  Object.assign(cmp(propTree), { getStore: () => ({ getRoot: () => propRoot }),
    getNode: record => record === branch ? branchNode : detailNode, getRecord: node => node === branchNode ? branch : detail });
  actions.set(branchNode, () => setExpanded(!expanded));

  let transient;
  const close = () => {
    if (transient?.matches('.bg-buttonmenu-form.x-layer')) {
      for (const node of [transient, ...transient.querySelectorAll('[data-tid],input')]) node.style.display = 'none';
    } else transient?.remove();
    transient = null;
  };
  const openMenu = (items, tid = 'mn') => {
    close();
    transient = add(body, tid, '', null, { className: 'x-menu', ext: { ownerCt: null } });
    cmp(transient).items = { items: items.map(item => {
      const [id, caption = id] = Array.isArray(item) ? item : [item];
      return cmp(add(transient, tid + ';' + id, caption, null, { className: 'x-menu-item' }));
    }) };
    keys.set(transient, key => { assert.equal(key, 'Escape'); close(); });
    return cmp(transient);
  };
  const context = (background = false) => {
    if (background) return openMenu(backgroundCommands);
    const items = ['btnRenameConnection', 'btnToggleGenerateTitleMode', 'btnConfigConnection',
      'btnAccessModification', 'btnCloneConnection', 'btnDeleteConnection', 'btnTestConnection', 'btnConnect', 'btnDeactivateAll'];
    const multi = picked.length > 1;
    if (multi) items.push('mniAutogenerateSelectedTitles');
    const opened = openMenu(items);
    for (const [index, control] of opened.items.items.entries()) {
      control.disabled = multi && index < 5;
      if (items[index] === 'btnConnect') control.checked = picked.some(row => row.data.ConnectionStatus === 1);
    }
    return opened;
  };
  const openDelete = targets => {
    const { dialog, mask, yesButton } = f.showCloseConfirm(root, { dualMask: false });
    yesButton.textContent = 'Удалить';
    actions.set(yesButton, () => assert.fail('Deletion must never be accepted'));
    globals.Ext.Msg = cmp(dialog);
    globals.Ext.Msg.cfg = { title: foreignModal ? 'Другой диалог' : 'Удаление подключения',
      message: promptMismatch ? 'Другое сообщение' : 'Действительно удалить подключение '
        + targets.map(record => record.data.Title).join(', ') + '?' };
    if (noButton) add(dialog, 'msgbox;tlb;no', 'Нет', () => {
      events.push('Нет');
      if (changesOnCancel) records[0].data.ConnectionStatus = 3;
      dialog.remove();
      mask.remove();
    });
  };
  let updateSelection;
  const keyForList = key => {
    if (key === 'Control+a') {
      if ([...rows.values()].includes(document.activeElement)) updateSelection = () => { picked = records.slice(); };
    }
    else if (key === 'Delete') openDelete(picked);
    else if (key === 'Control+f') form('search');
    else if (key === 'Control+d') form('filter');
    else assert.fail('Unexpected list key: ' + key);
  };
  for (const record of records) {
    const row = add(listDom, 'card-row', record.data.Title, opts => {
      document.activeElement = row;
      if (opts.modifiers?.includes('Control') && opts.button !== 'right') {
        picked = picked.includes(record) ? picked.filter(r => r !== record) : [...picked, record];
      } else if (opts.modifiers?.includes('Control') && !picked.includes(record)) {
        picked = [...picked, record];
      } else if (opts.modifiers?.includes('Shift')) {
        const a = records.indexOf(picked[0]), b = records.indexOf(record);
        picked = records.slice(Math.min(a, b), Math.max(a, b) + 1);
      } else if (opts.button !== 'right' || !picked.includes(record)) picked = [record];
      if (opts.button === 'right') context();
    }, { tag: 'tr', className: 'x-grid-row bg-listview-connection' });
    rows.set(record, row);
    keys.set(row, keyForList);
    const cell = add(row, base + ';cntTile;ListView;headercontainer;delete_0');
    add(cell, null, '', () => openDelete([record]), {
      tag: 'img', className: 'x-action-col-icon', attrs: { 'data-qtip': 'Удалить' },
    });
  }
  keys.set(listDom, keyForList);
  let columnMenu, sortMenu;
  const titleHeader = base + ';cntTile;ListView;headercontainer;title';
  const header = add(listDom, titleHeader, 'Метка');
  const column = { dataIndex: 'Title', getOwnerHeaderCt: () => ({ getMenu: () => columnMenu }) };
  const trigger = add(header, titleHeader + ';HeaderTrg', '', () => {
    columnMenu = openMenu([
      ['ascItem', 'Сортировать по возрастанию'], ['descItem', 'Сортировать по убыванию'],
      ['clearItem', 'Сбросить сортировку'], ['columnItemSeparator', ''], ['columnItem', 'Столбцы'], ['mn.sep', ''],
      ['groupMenuItem', 'Группировать по этому полю'], ['groupToggleMenuItem', 'Отображать по группам'],
      ['mn.sep-1', ''], ['mn.sep-2', ''],
      ...(extraColumnItems ? [['extraItem', 'Дополнительный пункт'], ['example.invalid/private', 'example.invalid/private']] : []),
    ], titleHeader + ';mn');
    Object.assign(columnMenu, { ownerCmp: column, activeHeader: column, getRefOwner: () => column });
    const items = columnMenu.items.items;
    items[2].disabled = true;
    items[7].disabled = true;
    items[7].checked = false;
    for (const [index, kind, caption] of [[9, 'filter', 'Фильтровать'], [11, 'search', 'Найти']]) {
      const suffix = kind === 'filter' ? '' : '-1';
      const panel = add(transient, base + ';GridMenuItemController' + suffix, caption,
        null, { className: 'x-panel bg-buttonmenu-form', ext: { itemId: 'bg-' + kind + '-menu' } });
      items.splice(index, 0, cmp(panel));
    }
  });
  trigger.style.display = 'none';
  column.triggerEl = el(trigger);
  list.getColumns = () => [column];
  const controls = {
    btnMedium: () => { cmp(toolbar.btnTable).pressed = false; },
    btnTable: () => { cmp(toolbar.btnTable).pressed = true; },
    btnShowDescription: () => {
      openInspector = !openInspector;
      inspector.style.display = openInspector ? '' : 'none';
      if (openInspector && delayedInspector) {
        showInspectorFrame('stub');
        inspectorUpdates.push('previous', 'empty', 'ready');
      } else if (openInspector) showInspectorFrame('ready');
    },
    btnShowVendors: () => { treeOpen = !treeOpen; catalog.style.display = treeOpen ? '' : 'none'; },
    btnGroupConnections: () => {
      grouping = !grouping;
      cmp(toolbar.btnGroupConnections).pressed = list.isGrouping = grouping;
      groupsBy = grouping ? { getProperty: () => 'Group' } : undefined;
    },
    btnFindConnection: () => form('search'),
    btnFilterConnections: () => form('filter'),
  };
  for (const name of new Set([...Object.keys(controls), ...cardCommands, 'btnSortConnections'])) {
    const path = ['btnMedium', 'btnTable', 'btnShowDescription'].includes(name) ? ';' : ';tbrActions;';
    toolbar[name] = add(root, base + path + name, '', controls[name], { ext: { pressed: false } });
  }
  for (const [index, name] of cardCommands.entries()) {
    Object.defineProperty(cmp(toolbar[name]), 'disabled', { get: () => !picked.length || index < 3 && picked.length > 1 });
  }
  Object.defineProperty(cmp(toolbar.btnConnect), 'pressed', {
    get: () => picked.some(row => row.data.ConnectionStatus === 1),
  });
  Object.assign(cmp(toolbar.btnSortConnections), {
    getMenu: () => sortMenu,
    showMenu() {
      sortMenu = openMenu([['mn.i', 'Сброс сортировки']], base + ';tbrActions;btnSortConnections;mn');
      Object.assign(sortMenu, { ownerCmp: this, getRefOwner: () => this });
      sortMenu.items.items[0].itemId = '';
    },
  });
  const form = kind => {
    close();
    const search = kind === 'search', formTid = base + ';GridMenuItemController-' + (search ? 2 : 3);
    const panel = transient = add(body, formTid, '', null, {
      className: 'x-panel bg-buttonmenu-form x-layer', ext: { ownerCt: null, itemId: 'bg-' + kind + '-menu' },
    });
    const keyForControl = (node, name) => key => {
      assert.equal(document.activeElement, node);
      if (key === 'Escape') {
        events.push('Escape:' + kind + ':' + name);
        close();
        document.activeElement = rows.get(picked[0]) ?? listDom;
      } else assert.ok(search && name === 'fldInput' && ['ArrowUp', 'ArrowDown'].includes(key));
    };
    let scope = search ? fields[0] : fields[1], raw = search ? drafts : '', checked = false;
    const combo = add(panel, formTid + ';cbxColumns', '', null, { ext: { getRawValue: () => scope,
      getStore: () => ({ getRange: () => (search ? fields : fields.slice(1)).map(DisplayText => ({ data: { DisplayText } })) }),
      select: option => { scope = option.data.DisplayText; if (!search) { checked = false; raw = ''; sync(); } } } });
    const columnInput = add(combo, null, '', null, { tag: 'input', attrs: { role: 'combobox' } });
    cmp(combo).inputEl = el(columnInput);
    keys.set(columnInput, keyForControl(columnInput, 'cbxColumns'));
    document.activeElement = columnInput;
    if (incompleteForm) return;
    const valueFields = add(panel, formTid + ';cntValueFields');
    const field = add(valueFields, formTid + ';fldInput');
    const input = add(field, null, '', null, { tag: 'input', attrs: { role: 'textbox' } });
    const setRawValue = value => { raw = value; if (search) drafts = value; };
    Object.assign(cmp(field), { inputEl: el(input), getRawValue: () => raw, setRawValue });
    cmp(input).setRawValue = setRawValue;
    const sync = () => { input.disabled = !search && !checked; };
    const footer = add(panel, formTid + ';cnt');
    add(footer, formTid + ';btnApply', search ? 'Найти' : 'Фильтровать',
      () => assert.fail('Search or filter must never apply'), { tag: 'a' });
    if (!search) {
      const wrapper = add(footer, formTid + ';chkItem', '', null, { ext: { getValue: () => checked } });
      const check = add(wrapper, formTid + ';chkItem;InputEl', '', () => {
        document.activeElement = check;
        checked = !checked;
        sync();
      }, { tag: 'input', attrs: { role: 'checkbox' } });
      keys.set(check, keyForControl(check, 'chkItem'));
    }
    keys.set(input, keyForControl(input, 'fldInput'));
    if (search) document.activeElement = input;
    sync();
  };

  let tick = Date.now();
  let controlDown = false;
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (cb, arg) => structuredClone(await cb(dispatch, arg)), dispose: async () => {} };
    },
    async waitForTimeout(ms) {
      tick += ms;
      updateSelection?.();
      updateSelection = null;
      if (openInspector && inspectorUpdates.length) showInspectorFrame(inspectorUpdates.shift());
    },
    keyboard: {
      async down(key) { assert.equal(key, 'Control'); controlDown = true; },
      async up(key) { assert.equal(key, 'Control'); controlDown = false; },
      async press(key) { keys.get(document.activeElement)(key); },
    },
    mouse: { async click(_x, _y, options) {
      if (options.button === 'right') context(controlDown || !groupMenuOnBackground || picked.length < 2);
    } },
    locator(value) {
      const match = /^#([\w-]+):visible(?: (.*?)[:]visible)?$/.exec(value);
      assert.ok(match, 'Expected a fixture control selector');
      const root = document.querySelectorAll('[id=' + JSON.stringify(match[1]) + ']')[0];
      const node = match[2] ? root.querySelector(match[2]) : root;
      assert.ok(node?.checkVisibility(), 'Expected a visible fixture control');
      const click = async opts => { if (!opts.trial) await actions.get(node)(opts); };
      return { click, dblclick: click, hover: async () => { if (node === header) trigger.style.display = ''; },
        press: key => keys.get(node)(key),
        fill: async value => cmp(node).setRawValue(value) };
    },
  };
  const runtime = createActionRuntime({ ...workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => tick, execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: record => journal.push(record) });
  return { events, journal, records, initialScenario: () => controller.Node.data.node === workflow,
    selected: () => picked.map(record => record.data.Guid), expandState: () => expanded,
    visibleFormControls: () => body.querySelectorAll('input,[data-tid]').filter(node => node.checkVisibility()
      && node.closest('.bg-buttonmenu-form.x-layer')).length,
    selectInitial: (...indexes) => { picked = indexes.map(index => records[index]); },
    setGroup: () => controls.btnGroupConnections(), groupState: () => [grouping, collapsed],
    setTable: () => controls.btnTable(), tableState: () => cmp(toolbar.btnTable).pressed,
    async run(action, args = {}) { return runtime.runStudioOp(op(), { ...request, action, ...args }); } };
}

test('delete preview cancels with Нет, keeps duplicate names in order and redacts path-derived labels', async () => {
  const f = workbench({ titles: ['Twin', 'example.invalid/private', 'Twin'] });
  const outcome = await f.run('preview_delete_prompt', { method: 'delete_key', connection_ids: [id(1), id(2), id(3)] });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.deepEqual(outcome.output.targets, [
    { connection_id: id(1), label: 'Twin' }, { connection_id: id(2), label_redacted: true }, { connection_id: id(3), label: 'Twin' },
  ]);
  assert.equal(outcome.output.confirmed, false);
  assert.equal(outcome.output.deleted, false);
  assert.equal(outcome.output.package_saved, false);
  assert.equal(outcome.output.inventory_preserved, true);
  assert.deepEqual(f.events, ['Нет']);
  assert.deepEqual(f.selected(), []);
  assert.ok(f.initialScenario());
  assert.doesNotMatch(JSON.stringify(f.journal), /example\.invalid\/private|Twin/);
});

test('row cross previews one card and preserves the selection', async () => {
  const f = workbench();
  f.selectInitial(0, 1);
  const outcome = await f.run('preview_delete_prompt', { method: 'row_cross', label: 'Beta' });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.deepEqual(outcome.output.selected_connection_ids, [id(1), id(2)]);
  assert.deepEqual(outcome.output.targets, [{ connection_id: id(2), label_redacted: true }]);
  assert.deepEqual(f.events, ['Нет']);
  assert.deepEqual(f.selected(), [id(1), id(2)]);
  assert.ok(f.initialScenario());
});

test('mismatched and foreign modals fail closed; an owned mismatch still gets cancelled', async () => {
  for (const [options, expected, cancelled] of [
    [{ promptMismatch: true }, 'NOT_APPLIED', true],
    [{ noButton: false }, 'AMBIGUOUS', false],
    [{ foreignModal: true }, 'AMBIGUOUS', false],
    [{ changesOnCancel: true }, 'AMBIGUOUS', true],
  ]) {
    const f = workbench(options);
    const outcome = await f.run('preview_delete_prompt', { method: 'delete_key', label: 'Beta' });
    assert.equal(outcome.status, expected, JSON.stringify(outcome));
    assert.deepEqual(f.events, cancelled ? ['Нет'] : []);
    if (expected === 'NOT_APPLIED') {
      assert.deepEqual(f.selected(), []);
      assert.ok(f.initialScenario());
    }
  }
});

test('duplicate labels require GUIDs before any delete gesture', async () => {
  const f = workbench();
  const outcome = await f.run('preview_delete_prompt', { method: 'delete_key', label: 'Alpha' });
  assert.equal(outcome.status, 'NOT_APPLIED');
  assert.match(JSON.stringify(outcome), /CONNECTION_SELECTION_LABEL_AMBIGUOUS/);
  assert.deepEqual(f.events, []);
  assert.ok(f.initialScenario());
});

test('inspects empty list context and observes the catalog and inspector without adding cards', async () => {
  const f = workbench({ titles: [] });
  const outcome = await f.run('inspect_empty_menus');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.empty, true);
  assert.equal(outcome.output.menu.length, 8);
  assert.equal(outcome.output.inspector_placeholder, placeholder);
  assert.ok(Object.values(outcome.output.buttons).every(enabled => !enabled));
  assert.ok(outcome.output.leaf_click_no_op && outcome.output.menu_closed_by_escape);
  assert.equal(f.records.length, 0);
  assert.ok(f.initialScenario());
});

test('exercises selection gestures in both views and restores the inspector branch', async () => {
  for (const [mode, targets, selected] of [
    ['single', { connection_id: id(2), toggle_inspector_inputs: true }, [id(2)]],
    ['right_click', { connection_id: id(2) }, [id(2)]],
    ['ctrl_toggle', { connection_ids: [id(1), id(3)] }, [id(1), id(3)]],
    ['shift_range', { connection_ids: [id(1), id(3)] }, [id(1), id(2), id(3)]],
    ['clear', {}, []],
    ['click_empty_bottom', {}, []],
  ]) {
    const f = workbench({ inputsTitle: 'Входы' });
    const outcome = await f.run('select_and_inspect_menus', { mode, view_mode: 'table', ...targets });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify({ mode, outcome }));
    assert.deepEqual(outcome.output.selected_connection_ids, selected);
    assert.equal(outcome.output.menu.length, selected.length === 0 ? 8 : selected.length === 1 ? 9 : 10);
    if (targets.toggle_inspector_inputs) {
      assert.equal(outcome.output.inspector_inputs_toggled, true);
      assert.deepEqual(outcome.output.inspector_inputs, { present: true, expanded: false });
    }
    assert.deepEqual(f.selected(), []);
    assert.equal(f.expandState(), true);
    assert.equal(f.tableState(), false);
    assert.ok(f.initialScenario());
  }
});

test('reports an absent expandable Inputs branch in the inspector and returns to Scenario', async () => {
  for (const inputsBranch of ['absent', 'leaf']) {
    const f = workbench({ inputsBranch });
    const outcome = await f.run('select_and_inspect_menus', {
      mode: 'single', connection_id: id(1), toggle_inspector_inputs: true,
    });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.deepEqual(outcome.output.inspector_inputs, { present: false });
    assert.equal(outcome.output.inspector_inputs_toggled, false);
    assert.ok(f.initialScenario());
  }
});

test('waits for the selected card inspector before collapsing and restoring Входные порты', async () => {
  const f = workbench({ delayedInspector: true });
  const outcome = await f.run('select_and_inspect_menus', {
    mode: 'single', connection_id: id(2), toggle_inspector_inputs: true,
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.deepEqual(outcome.output.inspector_inputs, { present: true, expanded: false });
  assert.equal(outcome.output.inspector_inputs_toggled, true);
  assert.equal(f.expandState(), true);
  assert.ok(f.initialScenario());
});

test('focuses a card before Ctrl+A and waits for the full selection in tiles and table', async () => {
  for (const view_mode of ['tiles', 'table']) {
    const f = workbench();
    const outcome = await f.run('select_and_inspect_menus', { mode: 'ctrl_all', view_mode });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.deepEqual(outcome.output.selected_connection_ids, [id(1), id(2), id(3)]);
    assert.equal(outcome.output.menu_kind, 'group');
    assert.deepEqual(f.selected(), []);
    assert.ok(f.initialScenario());
  }
});

test('reports mixed active and untested toolbar states and honors the background menu with Ctrl', async () => {
  const f = workbench();
  f.selectInitial(0);
  const outcome = await f.run('select_and_inspect_menus', { mode: 'right_click', connection_id: id(2), menu_ctrl: true });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.deepEqual(outcome.output.selected_connection_ids, [id(1), id(2)]);
  assert.deepEqual(outcome.output.buttons, { configure: false, access_modifier: false, clone: false,
    test: true, activate: true, delete: true });
  assert.equal(outcome.output.activate_pressed, true);
  assert.deepEqual(outcome.output.menu.find(item => item.command === 'btnConnect'),
    { command: 'btnConnect', enabled: true, checked: true });
  const background = workbench();
  background.selectInitial(0, 1);
  const result = await background.run('select_and_inspect_menus', {
    mode: 'click_empty_bottom', menu_target: 'background', menu_ctrl: true,
  });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.selected_connection_ids, [id(1), id(2)]);
  assert.equal(result.output.menu.length, 8);
});

test('reports the eight background commands with a preserved selection in both views', async () => {
  for (const view_mode of ['tiles', 'table']) {
    for (const menu_ctrl of [false, true]) {
      const f = workbench();
      f.selectInitial(0, 1);
      const outcome = await f.run('select_and_inspect_menus', {
        mode: 'click_empty_bottom', view_mode, menu_target: 'background', menu_ctrl,
      });
      assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
      assert.equal(outcome.output.menu_kind, 'background');
      assert.deepEqual(outcome.output.menu.map(item => item.command), backgroundCommands);
      assert.deepEqual(outcome.output.selected_connection_ids, [id(1), id(2)]);
      assert.ok(f.initialScenario());
    }
  }
});

test('reads the group menu when right-clicking the tile background without Ctrl', async () => {
  const f = workbench({ groupMenuOnBackground: true });
  f.selectInitial(0, 1);
  const outcome = await f.run('select_and_inspect_menus', {
    mode: 'click_empty_bottom', view_mode: 'tiles', menu_target: 'background', menu_ctrl: false,
  });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.menu_kind, 'group');
  assert.deepEqual(outcome.output.selected_connection_ids, [id(1), id(2)]);
  assert.deepEqual(outcome.output.menu, [
    { command: 'btnRenameConnection', enabled: false },
    { command: 'btnToggleGenerateTitleMode', enabled: false },
    { command: 'btnConfigConnection', enabled: false },
    { command: 'btnAccessModification', enabled: false },
    { command: 'btnCloneConnection', enabled: false },
    { command: 'btnDeleteConnection', enabled: true },
    { command: 'btnTestConnection', enabled: true },
    { command: 'btnConnect', enabled: true, checked: true },
    { command: 'btnDeactivateAll', enabled: true },
    { command: 'mniAutogenerateSelectedTitles', enabled: true },
  ]);
  assert.deepEqual(f.selected(), [id(1), id(2)]);
  assert.ok(f.initialScenario());
});

const columnCommands = [
  { command: 'sort_ascending', enabled: true },
  { command: 'sort_descending', enabled: true },
  { command: 'reset_sort', enabled: false },
  { command: 'columns', enabled: true },
  { command: 'group_by_field', enabled: true },
  { command: 'show_in_groups', enabled: false, checked: false },
];

test('reads the live label and sort menus with separators and embedded column forms', async () => {
  const f = workbench();
  f.setTable();
  f.setGroup();
  const outcome = await f.run('inspect_view_controls');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.alternate_view, 'tiles');
  assert.equal(outcome.output.groups_preserved, true);
  assert.deepEqual(outcome.output.column_menu, columnCommands);
  assert.deepEqual(outcome.output.sort_menu, [{ command: 'reset_sort', enabled: true }]);
  assert.deepEqual(f.groupState(), [true, true]);
  assert.equal(f.tableState(), true);
  assert.ok(f.initialScenario());
});

test('redacts sensitive metadata on unknown label column menu items', async () => {
  const f = workbench({ extraColumnItems: true });
  const outcome = await f.run('inspect_view_controls');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  const [extra, masked] = outcome.output.column_menu.slice(columnCommands.length);
  assert.match(extra.data_tid, /;title;mn;extraItem$/);
  assert.deepEqual(extra, { command: 'unknown', enabled: true, data_tid: extra.data_tid, caption: 'Дополнительный пункт' });
  assert.deepEqual(masked, { command: 'unknown', enabled: true, data_tid_redacted: true, caption_redacted: true });
});

test('search and filter draft probes close without apply, expose only observations and return to Scenario', async () => {
  const f = workbench({ titles: ['XSD'] });
  f.selectInitial(0);
  const outcome = await f.run('inspect_search_filter_dialogs');
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(outcome.output.filter_unchecked_input_disabled, true);
  assert.equal(outcome.output.filter_unchecked_draft_retained, true);
  assert.equal(outcome.output.search_draft_retained, true);
  assert.equal(outcome.output.search_scope_reset, true);
  assert.equal(outcome.output.filter_draft_reset, true);
  assert.equal(outcome.output.applied, false);
  assert.equal(outcome.output.list_preserved, true);
  assert.equal(outcome.cleanup_complete, true);
  assert.deepEqual(f.events, ['Escape:filter:cbxColumns', 'Escape:search:fldInput', 'Escape:filter:cbxColumns']);
  assert.equal(f.visibleFormControls(), 0);
  assert.deepEqual(f.selected(), [id(1)]);
  assert.doesNotMatch(JSON.stringify(outcome), /Dock draft/);
  assert.ok(f.initialScenario());
});

test('closes an opened form with missing controls and returns to Scenario after a failed read', async () => {
  const f = workbench({ incompleteForm: true });
  const outcome = await f.run('inspect_search_filter_dialogs');
  assert.equal(outcome.status, 'NOT_APPLIED', JSON.stringify(outcome));
  assert.match(outcome.error.message, /step=form/);
  assert.equal(outcome.cleanup_complete, true);
  assert.deepEqual(f.events, ['Escape:filter:cbxColumns']);
  assert.equal(f.visibleFormControls(), 0);
  assert.ok(f.initialScenario());
});

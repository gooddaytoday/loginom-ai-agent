import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {actionReply} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {boundedUserToolReply} from '../lib/user-response-budget.mjs';
import {compactActionResult} from '../lib/user-results.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const request = {
  operation_id: 'check-locale', document_id: 'doc-1', workflow_id: 'wf-1',
  action: 'read', package_name: 'Receiver',
};
const labels = new Map([
  ['', 'Не задана'], ['root', 'Инвариантная'], ['ar_SA', 'Arabic (Saudi Arabia)'],
  ['en_US', 'English (United States)'], ['ru_RU', 'Russian (Russia)'], ['zu_ZA', 'Zulu (South Africa)'],
]);
const savedPath = '/examples/receiver.lgp';

function fixture({
  key = 'ru_RU', pending = false, packagePath = savedPath, readOnly = false, disabled = false,
  rows, localeLabels = labels, totalCount = localeLabels.size, revertInput = true,
  onOpen, onCancel, separateList = false,
} = {}) {
  const f = createStudioFixture({packagePath, readOnly, ...(separateList ? {prefix: 'MF;TF-4'} : {})});
  const scope = runInNewContext('globalThis', {...f.globals, setTimeout, Event, TextEncoder});
  f.page.evaluate = async code => structuredClone(await scope.eval(code));
  const {prefix} = f.workspaceContext.studioWorkspace.metadata.workflowRef;
  const {body} = f.document;
  const model = f.controller.FController;
  const canvas = f.addElement(body, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  model.FDiagram = {FmxGraph: {container: canvas}};
  const packages = f.pkg.ParentNode = {};
  const listPrefix = separateList ? 'MF;TF-2' : prefix;
  const root = f.addElement(body, 'div', {tid: listPrefix + ';PackagesListForm'});
  root.style.display = 'none';
  const listModel = {FView: {el: {dom: root}}};
  const workspace = f.main.Items.Workspace;
  let listCard;
  if (separateList) {
    const listTab = f.addElement(body, 'div', {tid: 'MF;Workspace;t.br;tb-2', text: 'Пакеты', className: 'x-tab'});
    listCard = {Controller: {Node: {data: {node: packages}}, FController: listModel}, tab: {el: {dom: listTab}}};
    let active = f.card;
    workspace.items = {items: [f.card, listCard]};
    workspace.getActiveTab = () => active;
    workspace.setActiveTab = card => {
      active.tab.el.dom.classList.remove('x-tab-active');
      card.tab.el.dom.classList.add('x-tab-active');
      active = card;
      root.style.display = card === listCard ? '' : 'none';
      canvas.style.display = card === f.card ? '' : 'none';
    };
  }
  f.controller.FMapStore = {GetNodeByRef: node => ({data: {node}})};
  f.controller.DoShowNode = async record => {
    const inList = record.data.node === packages;
    if (inList && listCard) return workspace.setActiveTab(listCard);
    f.controller.Node = record;
    f.controller.FController = inList ? listModel : model;
    root.style.display = inList ? '' : 'none';
    canvas.style.display = inList ? 'none' : '';
  };

  const events = [];
  const original = {Name: 'Receiver', Path: packagePath, PackageNode: f.pkg};
  const records = (rows?.(original) ?? [original]).map(data => ({data}));
  const rowNodes = new Map();
  let selected = [];
  const grid = f.addElement(root, 'div', {tid: listPrefix + ';PackagesListForm;grdPackagesList', ext: {
    getStore: () => f.makeStore(records, {loaded: false, totalCount: 0}),
    getSelectionModel: () => ({getSelection: () => selected}),
  }});
  const table = f.addElement(grid, 'div', {tid: listPrefix + ';PackagesListForm;grdPackagesList;tbl', ext: {
    getNode: record => rowNodes.get(record),
  }});
  const button = (parent, tid, click, ext = {}) => {
    const el = f.addElement(parent, 'button', {tid, ext});
    el.click = click;
    return el;
  };
  records.forEach(record => {
    const row = f.addElement(table, 'tr');
    rowNodes.set(record, row);
    button(row, 'PackagesListForm;colName_' + record.data.Name, () => {
      events.push(['select package', record.data.Name]);
      selected = [record];
    });
    const localeCell = f.addElement(row, 'td', {
      tid: 'PackagesListForm;colLocale_' + record.data.Name,
      className: key === '' ? 'bg-locale-none' : '',
      attrs: pending ? {'data-qtip': 'Текущая локаль "English (United States)".<br>Новая локаль будет применена после закрытия пакета и всех зависимых от него открытых пакетов.'} : {},
    });
    f.addElement(localeCell, 'div', {
      className: pending ? 'x-grid-cell-inner bg-grid-cell-invalid' : 'x-grid-cell-inner',
    });
  });
  button(root, 'PackagesListForm;btnEdit', () => {
    events.push('open');
    const form = f.addElement(body, 'div', {tid: 'PackageForm', className: 'x-window'});
    f.addElement(form, 'div', {tid: 'PackageForm;edtName', ext: {
      getValue: () => selected[0].data.Name,
    }});
    let value = key;
    const choices = [...localeLabels].map(([Name, text]) => ({data: {Name, text}}));
    const nodes = new Map();
    const inputEl = {};
    const field = f.addElement(form, 'div', {tid: 'PackageForm;cbxLocale', ext: {
      inputEl, isDisabled: () => disabled, readOnly,
      getValue: () => value, getRawValue: () => inputEl.dom.value,
      getStore: () => f.makeStore(choices, {totalCount}),
      getPicker: () => f.components.get(picker.id),
      collapse: () => { picker.style.display = 'none'; },
    }});
    const editor = inputEl.dom = f.addElement(field, 'input');
    editor.value = localeLabels.get(value) ?? '';
    editor.focus = () => { f.document.activeElement = editor; };
    editor.dispatchEvent = event => events.push([event.type, editor.value]);
    editor.blur = () => {
      events.push('blur');
      f.document.activeElement = body;
      if (revertInput) editor.value = localeLabels.get(value) ?? '';
    };
    const picker = f.addElement(body, 'div', {tid: 'PackageForm;cbxLocale;boundlist', ext: {getNode: record => nodes.get(record)}});
    picker.style.display = 'none';
    for (const record of choices) {
      const {Name: candidate, text: label} = record.data;
      const item = button(picker, 'PackageForm;cbxLocale;boundlist;' + label, () => {
        events.push(['select locale', candidate]);
        value = candidate;
        editor.value = label;
        picker.style.display = 'none';
      });
      item.textContent = label;
      item.classList.add('x-boundlist-item');
      nodes.set(record, item);
    }
    button(field, 'PackageForm;cbxLocale;trg_picker', () => { picker.style.display = ''; });
    button(form, 'PackageForm;btnApply', () => events.push('apply'));
    button(form, 'PackageForm;btnCancel', () => {
      events.push('cancel');
      picker.remove();
      form.remove();
      onCancel?.(newKey => { key = newKey; });
    });
    onOpen?.();
  }, {isDisabled: () => selected.length !== 1});
  for (const tid of ['btnSave', 'btnSaveAll', 'btnSaveAs']) button(root, tid, () => events.push(tid));

  const execute = code => runInNewContext(code)(f.page);
  const runtime = createActionRuntime({pinned: {actions: new Map(), selectors: new Map()}, execute, ...f.workspaceContext});
  const run = (input = request) => {
    const op = findStudioOp('dock_local_locale_check');
    assert.ok(op, 'Dock locale check is registered');
    return runtime.runStudioOp(op, input);
  };
  return {...f, run, events, workspace, listCard};
}

test('LOC-03–05 reads the selected package locale and Properties availability with Cancel only', async () => {
  const f = fixture();
  const result = await f.run();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.selection, {key: 'ru_RU', label: labels.get('ru_RU'), disabled: false, read_only: false});
  assert.deepEqual(result.output.properties_available, {before_selection: false, after_selection: true});
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(f.events, [['select package', 'Receiver'], 'open', 'cancel']);
  assert.equal(f.controller.Node.data.node, f.workflow);
});

test('LOC-05 and LOC-11 read root by exact path with Packages already in a different tab', async () => {
  const f = fixture({key: 'root', separateList: true});
  const {package_name, ...ids} = request;
  const result = await f.run({...ids, package_path: savedPath});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output.selection, {key: 'root', label: labels.get('root'), disabled: false, read_only: false});
  assert.deepEqual(f.events, [['select package', 'Receiver'], 'open', 'cancel']);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.deepEqual(f.workspace.items.items, [f.card, f.listCard]);
});

test('refuses a Packages tab bound to a different list node before switching tabs', async () => {
  const f = fixture({separateList: true});
  f.listCard.Controller.Node = {data: {node: {}}};
  const result = await f.run();
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_LOCAL_LIST_UNVERIFIED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.deepEqual(f.events, []);
});

test('leaves a manual switch to another tab in place during the locale check', async () => {
  const f = fixture({separateList: true, onOpen: () => f.workspace.setActiveTab(other)});
  const tab = f.addElement(f.document.body, 'div', {tid: 'MF;Workspace;t.br;tb-3', className: 'x-tab'});
  const other = {tab: {el: {dom: tab}}};
  f.workspace.items.items.push(other);
  const result = await f.run({...request, action: 'probe', locale_key: 'ar_SA'});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_WORKSPACE_CHANGED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, false);
  assert.equal(f.workspace.getActiveTab(), other);
  assert.deepEqual(f.workspace.items.items, [f.card, f.listCard, other]);
  assert.deepEqual(f.events, [['select package', 'Receiver'], 'open']);
});

test('LOC-07 reads the complete native key and label catalog', async () => {
  const f = fixture();
  const result = await f.run({...request, action: 'catalog'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.catalog, [...labels].map(([key, label]) => ({key, label})));
  assert.deepEqual(f.events, [['select package', 'Receiver'], 'open', 'cancel']);
});

test('LOC-07 delivers all 625 native choices through the user MCP response budget', async t => {
  const displayNames = new Intl.DisplayNames('ru', {type: 'language'});
  const languages = 'af am az be bg bn bs ca cs cy da de el es et eu fa fi fr ga gl gu he hi hr hu'.split(' ');
  const regions = 'AT AU BE BR CA CH CL CN CZ DE EG ES FR GB IN JP MX NZ PT RS SG US VN ZA'.split(' ');
  const regionalLabels = languages.flatMap(language => regions.map(region => [
    language + '_' + region, displayNames.of(language + '-' + region),
  ]));
  const localeLabels = new Map([
    ...[...labels].slice(0, -1), ...regionalLabels.slice(0, 619), ['zu_ZA', labels.get('zu_ZA')],
  ]);
  assert.equal(localeLabels.size, 625);
  const f = fixture({localeLabels, separateList: true});
  const deliveredCatalog = [];
  let maxWireBytes = 0;
  let pages = 0;

  for (let offset = 0; offset !== null;) {
    const operation_id = 'catalog-' + offset;
    const result = await f.run({
      ...request, action: 'catalog', operation_id, ...(offset ? {catalog_offset: offset} : {}),
    });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, true);
    assert.equal(result.effect_possible, false);
    assert.equal(f.workspace.getActiveTab(), f.card);

    const receipt = compactActionResult(result);
    const reply = {...actionReply(receipt, {userProfile: true}), structuredContent: receipt};
    const wireBytes = Buffer.byteLength(JSON.stringify(reply), 'utf8');
    const delivered = boundedUserToolReply(reply, {tool: 'dock_local_locale_check', operationId: operation_id});
    assert.notEqual(delivered.isError, true, wireBytes + ' bytes: ' + delivered.content[0].text);
    assert.deepEqual(JSON.parse(delivered.content[0].text), delivered.structuredContent);
    const {catalog, catalog_page} = delivered.structuredContent.output;
    assert.equal(catalog_page.total, localeLabels.size);
    assert.equal(catalog_page.offset, offset);
    assert.ok(catalog.length > 0);
    deliveredCatalog.push(...catalog);
    assert.ok(deliveredCatalog.length <= localeLabels.size);
    assert.equal(catalog_page.next_offset, deliveredCatalog.length < localeLabels.size ? deliveredCatalog.length : null);
    offset = catalog_page.next_offset;
    maxWireBytes = Math.max(maxWireBytes, wireBytes);
    pages++;
  }

  assert.ok(pages > 1);
  assert.deepEqual(deliveredCatalog, [...localeLabels].map(([key, label]) => ({key, label})));
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.deepEqual(f.events, [['select package', 'Receiver'], ...Array.from({length: pages}, () => ['open', 'cancel']).flat()]);
  t.diagnostic(pages + ' pages, largest MCP reply ' + maxWireBytes + ' bytes');
});

test('LOC-28 probes the exact locale and preserves a previously deferred choice', async () => {
  const f = fixture({key: 'root', pending: true, separateList: true});
  const result = await f.run({...request, action: 'probe', locale_key: 'ar_SA'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.probe, {outcome: 'selected', key: 'ar_SA', label: labels.get('ar_SA')});
  assert.equal(result.output.selection.key, 'root');
  assert.deepEqual(result.output.after_cancel, {
    selection: result.output.selection,
    cell: {unset_style: false, deferred: true, current_locale_hint: labels.get('en_US')},
  });
  assert.equal(result.effect_possible, false);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.deepEqual(f.events, [
    ['select package', 'Receiver'], 'open', ['select locale', 'ar_SA'], 'cancel', 'open', 'cancel',
  ]);
});

test('LOC-08 enters an unknown label, observes Studio reverting it on blur and cancels', async () => {
  const f = fixture();
  const unknown_label = 'Unknown Locale (Test)';
  const result = await f.run({...request, action: 'probe', unknown_label});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.probe, {outcome: 'unknown_label_reverted', key: 'ru_RU', label: labels.get('ru_RU')});
  assert.deepEqual(result.output.after_cancel, {selection: result.output.selection, cell: result.output.cell});
  assert.deepEqual(f.events, [
    ['select package', 'Receiver'], 'open', ['input', unknown_label], 'blur', 'cancel', 'open', 'cancel',
  ]);
});

test('LOC-03 refuses absent, ambiguous and foreign rows before selecting any package', async () => {
  for (const [options, code] of [
    [{rows: () => []}, 'ACCESS_LOCAL_TARGET_MISSING'],
    [{rows: own => [own, {...own, Path: '/examples/other.lgp', PackageNode: {}}]}, 'ACCESS_LOCAL_TARGET_AMBIGUOUS'],
    [{rows: own => [{...own, PackageNode: {}}]}, 'ACCESS_LOCAL_TARGET_FOREIGN'],
  ]) {
    const f = fixture({...options, separateList: true});
    const result = await f.run();
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, code);
    assert.notEqual(result.error.message, code);
    assert.deepEqual(f.events, []);
    assert.equal(f.workspace.getActiveTab(), f.card);
    assert.equal(f.controller.Node.data.node, f.workflow);
  }
});

test('LOC-05 and LOC-55 read by exact path and distinguish disabled from read-only', async () => {
  for (const [disabled, readOnly] of [[false, false], [true, false], [false, true]]) {
    const f = fixture({
      key: 'en_US', disabled, readOnly,
      rows: own => [{...own, Path: '/examples/other.lgp', PackageNode: {}}, own],
    });
    const {package_name, ...ids} = request;
    const result = await f.run({...ids, package_path: savedPath});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.selection, {key: 'en_US', label: labels.get('en_US'), disabled, read_only: readOnly});
    assert.deepEqual(f.events, [['select package', 'Receiver'], 'open', 'cancel']);
  }
});

test('LOC-07 refuses a partial native catalog and closes its Properties form', async () => {
  const f = fixture({totalCount: labels.size + 1});
  const result = await f.run({...request, action: 'catalog', catalog_offset: 1});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_LOCAL_CATALOG_INCOMPLETE');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.events, [['select package', 'Receiver'], 'open', 'cancel']);
  assert.equal(f.document.querySelectorAll('.x-window').length, 0);
});

test('LOC-07 rejects invalid catalog offsets and closes Properties after an out-of-range request', async () => {
  const f = fixture({separateList: true});
  await assert.rejects(() => f.run({...request, catalog_offset: 0}), /only with action catalog/);
  await assert.rejects(() => f.run({...request, action: 'catalog', catalog_offset: -1}), /catalog_offset/);
  assert.deepEqual(f.events, []);
  const result = await f.run({...request, action: 'catalog', catalog_offset: labels.size});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_LOCAL_CATALOG_OFFSET');
  assert.match(result.error.message, /offset 0.*catalog_page\.next_offset/);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.events, [['select package', 'Receiver'], 'open', 'cancel']);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.equal(f.controller.Node.data.node, f.workflow);
});

test('LOC-07 and LOC-10–12 keep empty key, root, explicit ru_RU and null distinct', async () => {
  for (const key of ['', 'root', 'ru_RU', null]) {
    const f = fixture({key, packagePath: null});
    const result = await f.run();
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.selection.key, key);
    assert.deepEqual(result.output.cell, {unset_style: key === '', deferred: false, current_locale_hint: null});
  }
  for (const locale_key of ['', 'root', 'zu_ZA']) {
    const f = fixture();
    const result = await f.run({...request, action: 'probe', locale_key});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.probe.key, locale_key);
    assert.equal(result.output.probe.label, labels.get(locale_key));
    assert.equal(result.output.after_cancel.selection.key, 'ru_RU');
    assert.deepEqual(f.events, [
      ['select package', 'Receiver'], 'open', ['select locale', locale_key], 'cancel', 'open', 'cancel',
    ]);
  }
});

test('LOC-08 preserves the failed blur check and cancels its own editor', async () => {
  const f = fixture({revertInput: false, separateList: true});
  const unknown_label = 'Unknown Locale (Test)';
  const result = await f.run({...request, action: 'probe', unknown_label});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_LOCAL_REVERT_UNVERIFIED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.deepEqual(f.events, [
    ['select package', 'Receiver'], 'open', ['input', unknown_label], 'blur', 'cancel',
  ]);
});

test('LOC-28 reports failed readback if Cancel leaves a different selected key', async () => {
  const f = fixture({onCancel: change => change('root')});
  const result = await f.run({...request, action: 'probe', locale_key: 'ar_SA'});
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_LOCAL_READBACK_CHANGED');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.events, [
    ['select package', 'Receiver'], 'open', ['select locale', 'ar_SA'], 'cancel', 'open', 'cancel',
  ]);
});

test('LOC-28 leaves an existing Properties form untouched', async () => {
  const f = fixture();
  const foreign = f.addElement(f.document.body, 'div', {tid: 'PackageForm', className: 'x-window'});
  f.addElement(foreign, 'button', {tid: 'PackageForm;btnCancel'}).click = () => foreign.remove();
  const result = await f.run({...request, action: 'probe', locale_key: 'root'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_WORKSPACE_BUSY');
  assert.equal(foreign.isConnected, true);
  assert.deepEqual(f.events, []);
});

test('rejects invalid probe arguments before Studio actions and read-only probes before entry', async () => {
  const f = fixture({readOnly: true});
  await assert.rejects(() => f.run({...request, action: 'probe'}), /exactly one/);
  await assert.rejects(() => f.run({...request, action: 'probe', locale_key: '', unknown_label: 'Unknown'}), /exactly one/);
  await assert.rejects(() => f.run({...request, action: 'probe', unknown_label: ' '}), /pattern/);
  await assert.rejects(() => f.run({...request, locale_key: ''}), /Omit both/);
  await assert.rejects(() => f.run({...request, package_path: savedPath}), /exactly one/);
  assert.deepEqual(f.events, []);
  const result = await f.run({...request, action: 'probe', locale_key: 'root'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_LOCAL_PROBE_READ_ONLY');
  assert.deepEqual(f.events, [['select package', 'Receiver'], 'open', 'cancel']);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function inspectorFixture() {
  const studio = createStudioFixture({readOnly:true});
  const {addElement, controller, document, globals, page, workspaceContext} = studio;
  const {workflowRef} = workspaceContext.studioWorkspace.metadata;
  const base = workflowRef.prefix + ';ModelForm';
  const model = controller.FController;
  const form = addElement(document.body, 'div', {tid:base});
  model.FView.el.dom = form;
  const canvas = addElement(form, 'div', {tid:base + ';cmpDiagram'});
  const node = {FGuid:'calc', FCell:{}, FLabel:{FRawValue:'Пользовательская метка'}, data:{}};
  const selection = [node.FCell];
  model.FDiagram = {
    FNodes:{FCollection:[node]},
    FmxGraph:{container:canvas, getSelectionCells:() => selection},
  };
  addElement(form, 'button', {tid:base + ';btnWorkFlow', ext:{pressed:true}});
  addElement(form, 'button', {tid:base + ';btnTogglePropInspector', ext:{pressed:true}});
  const panel = addElement(form, 'div', {tid:base + ';PropertyInspector', ext:{}});
  const treeTid = base + ';PropertyInspector;trpInspector';
  const root = {data:{text:'Калькулятор', DisplayValue:node.FLabel.FRawValue}};
  let records = [root];
  const store = {getRoot:() => root, getRange:() => records, getCount:() => records.length, isLoading:() => false};
  const tree = addElement(panel, 'div', {tid:treeTid, ext:{getStore:() => store}});
  addElement(tree, 'div', {tid:treeTid + ';headercontainer;text', text:'Свойство'});
  addElement(tree, 'div', {tid:treeTid + ';headercontainer;DisplayValue', text:'Значение'});
  model.FPropertyInspector = {FView:studio.components.get(panel.id), FModelNode:node.data};
  studio.main.Save = studio.main.SaveAs = () => assert.fail('Unexpected package save');
  let elapsed = 0;
  class BrowserDate extends Date {
    static now() { return Date.now() + elapsed; }
  }
  const expire = () => { elapsed += 16_000; };
  const advance = ms => { elapsed += ms; };
  page.waitForTimeout = async () => expire();
  const focusEvents = new EventTarget();
  document.hasFocus = () => true;
  document.addEventListener = globals.addEventListener = focusEvents.addEventListener.bind(focusEvents);
  document.removeEventListener = globals.removeEventListener = focusEvents.removeEventListener.bind(focusEvents);
  let selectionChanges = [];
  globals.MutationObserver = class {
    observe(target) { assert.equal(target, tree); }
    takeRecords() { return selectionChanges.splice(0); }
    disconnect() { selectionChanges = []; }
  };
  const moveFocus = target => {
    document.activeElement = target;
    focusEvents.dispatchEvent(Object.assign(new Event('focusout'), {relatedTarget:target}));
  };
  const runtime = createActionRuntime({
    pinned:{actions:new Map(), selectors:new Map()}, ...workspaceContext,
    execute:async code => structuredClone(await runInNewContext(code, {Date:BrowserDate})(page)),
  });
  let operation = 0;
  const run = (tool, parameters) => runtime.runStudioOp(findStudioOp('dock_canvas_nodes_' + tool), {
    document_id:studio.prep.id, workflow_id:workflowRef.workflow_id, operation_id:'inspector-' + ++operation,
    ...parameters,
  });
  return {...studio, run, base, form, canvas, model, node, selection, panel, tree, root, store, expire, advance, moveFocus,
    blurWindow: () => focusEvents.dispatchEvent(new Event('blur')),
    selectionChanges: changes => selectionChanges.push(...changes),
    setRecords:rows => { records = rows; }};
}

test('PI-18/20 reads the sole selected node even when a link or note is also selected', async () => {
  const {run, selection} = inspectorFixture();
  selection.push({}, {});
  const view = await run('view', {action:'inspect'});
  assert.equal(view.output.inspector, 'node_selected');
  assert.deepEqual(view.output.selected_node_ids, ['calc']);
  const result = await run('inspector', {action:'read', node_id:'calc'});
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.rows, [{property:'Калькулятор', value:'Пользовательская метка', depth:0}]);
});

test('PI-40/109 waits for all 62 children after expand reports success', async () => {
  const {run, root, page, setRecords, expire} = inspectorFixture();
  const branch = {data:{text:'Выходной набор данных'}, parentNode:root, childNodes:[]};
  let expanded = false;
  branch.isExpanded = () => expanded;
  branch.expand = () => { expanded = true; };
  const fields = Array.from({length:62}, (_, index) => ({
    data:{text:'Поле ' + (index + 1)}, parentNode:branch,
  }));
  setRecords([root, branch]);
  let polls = 0;
  page.waitForTimeout = async () => {
    if (++polls === 1) {
      branch.childNodes = fields;
      setRecords([root, branch, ...fields.slice(0, 50)]);
    } else if (polls === 2) {
      setRecords([root, branch, ...fields]);
    } else {
      expire();
    }
  };
  const result = await run('inspector', {action:'expand', node_id:'calc', branch:['Выходной набор данных']});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.rows.length, 64);
});

test('PI-81/82/84 waits for the selected table row and refuses a completed wrong selection', async () => {
  const {run, node, base, canvas, form, components, addElement, page, document, panel, tree, root, expire} = inspectorFixture();
  const flow = form.querySelectorAll('[data-tid="' + base + ';btnWorkFlow"]')[0];
  components.get(flow.id).pressed = false;
  canvas.style.display = 'none';
  addElement(form, 'button', {tid:base + ';btnTable', ext:{pressed:true}});
  const tid = base + ';cntTile;ListView';
  const list = addElement(form, 'div', {tid, ext:{}});
  const row = addElement(list, 'div', {className:'x-grid-item-selected'});
  const record = {};
  const stub = addElement(panel, 'div', {tid:base + ';PropertyInspector;cntStubView', ext:{}});
  addElement(stub, 'div', {
    tid:base + ';PropertyInspector;lblStubView', ext:{}, text:'Выделите узел, чтобы посмотреть его свойства',
  });
  stub.style.display = 'none';
  let selected = [record];
  const selectionModel = {
    getSelection:() => selected,
    select:records => {
      selected = records;
      row.classList.add('x-grid-item-selected');
      stub.style.display = 'none';
      tree.style.display = '';
    },
    deselectAll:() => {
      selected = [];
      row.classList.remove('x-grid-item-selected');
      tree.style.display = 'none';
      stub.style.display = '';
    },
  };
  let loading = true;
  const tableStore = {isLoading:() => loading, getRange:() => [record], getCount:() => 1};
  Object.assign(components.get(list.id), {
    getStore:() => tableStore, getSelectionModel:() => selectionModel,
    getView:() => ({getNode:() => row, getRecord:() => record}),
  });
  addElement(row, 'td', {tid:tid + ';headercontainer;title_' + node.FLabel.FRawValue, text:node.FLabel.FRawValue});
  let polls = 0;
  page.waitForTimeout = async () => {
    if (++polls === 1) loading = false;
    else if (polls === 2) row.classList.add('x-grid-item-selected');
    else expire();
  };
  row.classList.remove('x-grid-item-selected');
  assert.equal((await run('inspector', {action:'read', node_id:'calc'})).status, 'SUCCEEDED');
  assert.equal(polls, 2);

  const header = tree.querySelectorAll('div')[1];
  root.getId = () => 'root';
  header.id = 'value-column';
  components.set(header.id, {id:header.id, el:{dom:header}, sortable:false});
  document.elementFromPoint = () => header;
  let clicks = 0;
  page.mouse = {click:async () => {
    assert.equal(polls, 2);
    clicks++;
  }};
  row.classList.remove('x-grid-item-selected');
  polls = 1;
  assert.equal((await run('inspector_ui', {action:'sort', node_id:'calc', column:'value'})).status, 'SUCCEEDED');
  assert.equal(clicks, 1);

  const cleared = await run('inspector_ui', {action:'select_table_nodes', node_ids:[]});
  assert.equal(cleared.status, 'SUCCEEDED');
  assert.deepEqual(cleared.output.selected_node_ids, []);
  const wrongRead = await run('inspector', {action:'read', node_id:'calc'});
  const wrongSort = await run('inspector_ui', {action:'sort', node_id:'calc', column:'value'});
  for (const result of [wrongRead, wrongSort]) {
    assert.equal(result.status, 'NOT_APPLIED');
    assert.match(result.error.message, /not the sole selected node/);
    assert.equal(result.output?.rows, undefined);
  }
  assert.equal(polls, 2);
  assert.equal(clicks, 1);
  const selectedAgain = await run('inspector_ui', {action:'select_table_nodes', node_ids:['calc']});
  assert.equal(selectedAgain.status, 'SUCCEEDED');
  assert.deepEqual(selectedAgain.output.selected_node_ids, ['calc']);
  row.remove();
  tableStore.getRange = () => [];
  tableStore.getCount = () => 0;
  const stale = await run('inspector', {action:'read', node_id:'calc'});
  assert.equal(stale.status, 'NOT_APPLIED');
  assert.equal(stale.output?.rows, undefined);
});

test('PI-48/52 expands delayed descendants, then collapses branches while keeping the root open', async () => {
  const {run, root, setRecords, page, expire} = inspectorFixture();
  const parent = {data:{text:'Входные порты', expandable:true}, parentNode:root, childNodes:[]};
  const nested = {data:{text:'Вход', expandable:true}, parentNode:parent, childNodes:[]};
  const field = {data:{text:'Поле', leaf:true}, parentNode:nested};
  root.childNodes = [parent];
  root.isExpanded = () => true;
  const calls = [];
  let pending;
  const sync = () => setRecords([root, parent, ...(parent.isExpanded() ? [nested, ...(nested.isExpanded() ? [field] : [])] : [])]);
  for (const [index, [record, child]] of [[parent, nested], [nested, field]].entries()) {
    let expanded = false;
    record.getId = () => index;
    record.isExpanded = () => expanded;
    record.expand = () => {
      calls.push('expand ' + index);
      expanded = true;
      pending = () => { record.childNodes = [child]; sync(); };
    };
    record.collapse = () => { calls.push('collapse ' + index); expanded = false; sync(); };
  }
  page.waitForTimeout = async () => {
    if (!pending) return expire();
    pending();
    pending = null;
  };
  sync();
  const expanded = await run('inspector', {action:'expand_all', node_id:'calc'});
  assert.equal(expanded.status, 'SUCCEEDED');
  assert.equal(expanded.output.rows.length, 4);
  const shallow = await run('inspector', {action:'collapse', node_id:'calc', branch:['Входные порты']});
  assert.equal(shallow.status, 'SUCCEEDED');
  assert.deepEqual(calls, ['expand 0', 'expand 1', 'collapse 0']);
  const collapsed = await run('inspector', {action:'collapse_all', node_id:'calc'});
  assert.equal(collapsed.status, 'SUCCEEDED');
  assert.equal(collapsed.output.rows.length, 2);
  assert.deepEqual(calls, ['expand 0', 'expand 1', 'collapse 0', 'collapse 1']);
});

test('PI-115 delivers only display scalars and omits unmasked credential values', async () => {
  const {run, root, setRecords} = inspectorFixture();
  const credential = {data:{text:'Пароль', DisplayValue:'example-unmasked-value'}, parentNode:root};
  const empty = {data:{text:'Пустой порт', DisplayValue:'\u00a0'}, parentNode:root};
  Object.defineProperty(empty.data, 'TuneValue', {get:() => assert.fail('Read the displayed value only')});
  const opaque = {data:{text:'Внутреннее значение', DisplayValue:{toString:() => 'unexpected object'}}, parentNode:root};
  setRecords([root, credential, empty, opaque]);
  const result = await run('inspector', {action:'read', node_id:'calc'});
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.rows.slice(1).map(row => row.value), [null, '\u00a0', null]);
});

test('PI-115 hides credential labels and all descendants of custom header settings', async () => {
  const {run, root, setRecords} = inspectorFixture();
  const makeRecord = (text, DisplayValue, parentNode = root) => ({data:{text, DisplayValue}, parentNode});
  const headers = makeRecord('Настройки пользовательских заголовков', 'fixture-value');
  const group = makeRecord('Параметры запроса', undefined, headers);
  const entry = makeRecord('Заголовок 1', undefined, group);
  const credentials = [
    'Ключ API', 'Ключ доступа', 'DB Password', 'User password', 'passwd',
    'API Key', 'Access Key', 'Access Token', 'Client Secret', 'Private Key', 'HTTP Cookies',
  ].map(label => makeRecord(label, 'fixture-value'));
  const hidden = [
    ...credentials, headers, group, entry,
    makeRecord('X-Session-Id', 'fixture-value', entry),
    makeRecord('X-Client-Key', '***', entry),
  ];
  const masked = makeRecord('X-Client-Key', '********', entry);
  const ordinary = makeRecord('Режим обработки', 'fixture-value');

  setRecords([root, ...hidden, masked, ordinary]);
  const result = await run('inspector', {action:'read', node_id:'calc'});
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.rows.slice(1).map(row => row.value), [
    ...hidden.map(() => null), '********', 'fixture-value',
  ]);
});

test('PI-52/109 expands and collapses all 62 field descriptions with bounded readback', async () => {
  const {run, root, setRecords} = inspectorFixture();
  const visible = record => [record, ...(record.isExpanded?.() ? record.childNodes.flatMap(visible) : [])];
  const sync = () => setRecords(visible(root));
  const branch = (parentNode, text, open = false) => {
    const record = {
      data:{text, expandable:true}, parentNode, childNodes:[], isExpanded:() => open,
      expand:() => { open = true; sync(); }, collapse:() => { open = false; sync(); },
    };
    return record;
  };
  root.isExpanded = () => true;
  const ports = branch(root, 'Выходные порты', true);
  const outputs = branch(ports, 'Выходной набор данных');
  root.childNodes = [ports];
  ports.childNodes = [outputs];
  const fields = Array.from({length:62}, (_, index) => {
    const field = branch(outputs, 'Поле ' + (index + 1));
    const description = branch(field, 'Описание');
    field.childNodes = [description];
    description.childNodes = Array.from({length:6}, (_, i) => ({
      parentNode:description, data:{leaf:true, text:'Параметр ' + (i + 1)},
    }));
    return field;
  });
  const act = (action, path) => run('inspector', {action, node_id:'calc', ...(path && {branch:path})});
  const outputPath = ['Выходные порты', 'Выходной набор данных'];
  outputs.childNodes = fields.slice(0, 2);
  sync();
  assert.equal((await act('expand', outputPath)).output.rows.filter(row => row.depth === 3).length, 2);
  outputs.childNodes = fields;
  sync();
  assert.equal((await act('read')).output.rows.filter(row => row.depth === 3).length, 62);
  for (const field of fields.slice(0, 2)) {
    const result = await act('expand_all', [...outputPath, field.data.text]);
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(field.childNodes[0].childNodes.length, 6);
  }
  assert.equal((await act('read')).output.rows.filter(row => row.depth === 5).length, 12);

  const expanded = await act('expand_all');
  assert.equal(expanded.status, 'SUCCEEDED', expanded.error?.message);
  assert.equal(expanded.output.rows.length, 200);
  assert.equal(expanded.output.rows_total, 499);
  assert.equal(expanded.output.rows_truncated, true);
  assert.equal(visible(root).length, 499);
  assert.equal((await act('read')).status, 'NOT_APPLIED');

  const collapsed = await act('collapse_all');
  assert.equal(collapsed.status, 'SUCCEEDED', collapsed.error?.message);
  assert.equal(collapsed.output.rows_truncated, false);
  assert.equal(collapsed.output.rows_total, 2);
  assert.deepEqual(visible(root), [root, ports]);
  assert.equal([ports, outputs, ...fields, ...fields.flatMap(field => field.childNodes)].some(row => row.isExpanded()), false);
});

test('PI-37/81 selects either duplicate by native identity and refuses a conflicting row binding', async () => {
  const {run, node, model, base, canvas, form, components, addElement, root, page, expire} = inspectorFixture();
  const flow = form.querySelectorAll('[data-tid="' + base + ';btnWorkFlow"]')[0];
  components.get(flow.id).pressed = false;
  canvas.style.display = 'none';
  addElement(form, 'button', {tid:base + ';btnTable', ext:{pressed:true}});
  const tid = base + ';cntTile;ListView';
  const list = addElement(form, 'div', {tid, ext:{}});
  const duplicate = {...node, FGuid:'calc-b', data:{}, FCell:{}};
  model.FDiagram.FNodes.FCollection = [node, duplicate];
  const entries = [duplicate, node].map(target => {
    const row = addElement(list, 'div');
    const label = target.FLabel.FRawValue;
    addElement(row, 'td', {tid:tid + ';headercontainer;title_' + label, text:label});
    const record = {getId:() => target.FGuid, get:key => ({id:target.FGuid, Data:target.data})[key]};
    return [record, row];
  });
  const records = entries.map(([record]) => record);
  let selected = [];
  let pending = false;
  let dispatches = 0;
  Object.assign(components.get(list.id), {
    getStore:() => ({isLoading:() => false, getRange:() => records, getCount:() => records.length}),
    getSelectionModel:() => ({
      getSelection:() => selected,
      select:chosen => {
        dispatches++;
        selected = chosen;
        pending = true;
        for (const [record, row] of entries)
          row.classList[chosen.includes(record) ? 'add' : 'remove']('x-grid-item-selected');
      },
      deselectAll:() => assert.fail('Unexpected deselection'),
    }),
    getView:() => ({
      getNode:record => entries.find(entry => entry[0] === record)?.[1],
      getRecord:row => entries.find(entry => entry[1] === row)?.[0],
    }),
  });
  page.waitForTimeout = async () => {
    if (!pending) return expire();
    pending = false;
    model.FPropertyInspector.FModelNode = selected[0].get('Data');
    root.data.DisplayValue = node.FLabel.FRawValue;
  };
  const select = id => run('inspector_ui', {action:'select_table_nodes', node_ids:[id]});
  for (const [id, record] of [['calc-b', records[0]], ['calc', records[1]]]) {
    const result = await select(id);
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.selected_node_ids, [id]);
    assert.equal(result.output.tree_ready, true);
    assert.equal(selected[0], record);
    assert.equal((await run('inspector', {action:'read', node_id:id})).status, 'SUCCEEDED');
  }
  records[0].get = key => ({id:'calc-b', Data:node.data})[key];
  assert.equal((await select('calc-b')).status, 'NOT_APPLIED');
  assert.equal(dispatches, 2);
  assert.equal(selected[0], records[1]);
});

test('PI-81 clears an ambiguous selection or replaces it with a unique row and confirms the panel', async () => {
  const {run, node, model, base, canvas, form, components, addElement, panel, tree, page, expire} = inspectorFixture();
  const flow = form.querySelectorAll('[data-tid="' + base + ';btnWorkFlow"]')[0];
  components.get(flow.id).pressed = false;
  canvas.style.display = 'none';
  addElement(form, 'button', {tid:base + ';btnTable', ext:{pressed:true}});
  const tid = base + ';cntTile;ListView';
  const list = addElement(form, 'div', {tid, ext:{}});
  const nodes = [node, ...['dup-a', 'dup-b'].map(FGuid => ({FGuid, FLabel:{FRawValue:'Одинаковая метка'}}))];
  model.FDiagram.FNodes.FCollection = nodes;
  const records = nodes.map(() => ({}));
  const rows = nodes.map(({FLabel}) => {
    const row = addElement(list, 'div');
    const label = FLabel.FRawValue;
    addElement(row, 'td', {tid:tid + ';headercontainer;title_' + label, text:label});
    return row;
  });
  const stub = addElement(panel, 'div', {tid:base + ';PropertyInspector;cntStubView', ext:{}});
  addElement(stub, 'div', {
    tid:base + ';PropertyInspector;lblStubView', ext:{}, text:'Выделите узел, чтобы посмотреть его свойства',
  });
  let selected;
  let selections = 0;
  const select = chosen => {
    selected = chosen;
    rows.forEach((row, i) => row.classList[chosen.includes(records[i]) ? 'add' : 'remove']('x-grid-item-selected'));
  };
  const showTree = show => {
    tree.style.display = show ? '' : 'none';
    stub.style.display = show ? 'none' : '';
  };
  let polls = 0;
  page.waitForTimeout = async () => {
    if (++polls === 1) {
      showTree(selected.length === 1);
      model.FPropertyInspector.FModelNode = selected.length ? node.data : null;
    } else expire();
  };
  Object.assign(components.get(list.id), {
    getStore:() => ({isLoading:() => false, getRange:() => records, getCount:() => records.length}),
    getSelectionModel:() => ({
      getSelection:() => selected,
      select:chosen => {
        selections++;
        select(chosen);
      },
      deselectAll:() => select([]),
    }),
    getView:() => ({getNode:record => rows[records.indexOf(record)], getRecord:row => records[rows.indexOf(row)]}),
  });
  select([records[1]]);
  showTree(true);
  model.FPropertyInspector.FModelNode = {};
  const cleared = await run('inspector_ui', {action:'select_table_nodes', node_ids:[]});
  assert.equal(cleared.status, 'SUCCEEDED', cleared.error?.message);
  assert.deepEqual(cleared.output.selected_node_ids, []);
  assert.equal(cleared.output.card, 'prompt');
  assert.equal(cleared.output.node_id, null);
  assert.equal(polls, 1);

  select([records[1]]);
  polls = 0;
  const result = await run('inspector_ui', {action:'select_table_nodes', node_ids:['calc']});
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.selected_node_ids, ['calc']);
  assert.equal(result.output.node_id, 'calc');
  assert.equal(result.output.tree_ready, true);
  assert.equal(polls, 1);
  const ambiguous = await run('inspector_ui', {action:'select_table_nodes', node_ids:['dup-a']});
  assert.equal(ambiguous.status, 'NOT_APPLIED');
  assert.equal(selected.length, 1);
  assert.equal(selected[0], records[0]);
  assert.equal(selections, 1);
});

test('PI-56 inspect reports the native selected-cell count and observes the reset on a new node', async () => {
  const {run, node, model, selection, root, components, tree} = inspectorFixture();
  let count = 4;
  components.get(tree.id).getSelectionModel = () => ({
    getSelected:() => count ? {getCount:() => count} : null,
  });
  const inspect = () => run('inspector_ui', {action:'inspect'});
  const before = await inspect();
  assert.equal(before.output.tree_ready, true);
  assert.equal(before.output.selected_cells, 4);

  const next = {...node, FGuid:'calc-b', FCell:{}, data:{}};
  model.FDiagram.FNodes.FCollection.push(next);
  selection[0] = next.FCell;
  const stale = await inspect();
  assert.equal(stale.output.tree_ready, false);
  assert.equal(stale.output.selected_cells, null);

  model.FPropertyInspector.FModelNode = next.data;
  root.data.DisplayValue = next.FLabel.FRawValue;
  count = 0;
  const after = await inspect();
  assert.equal(after.output.node_id, next.FGuid);
  assert.equal(after.output.tree_ready, true);
  assert.equal(after.output.selected_cells, 0);
});

test('PI-53 arrows move the focused inspector cell one row or column at a time', async () => {
  const {run, document, page, tree, root, components, addElement, setRecords} = inspectorFixture();
  root.getId = () => 'root';
  const child = {parentNode:root, data:{text:'Поле', leaf:true}, getId:() => 'child'};
  const records = [root, child];
  setRecords(records);
  const columns = tree.querySelectorAll('div').map((header, i) => {
    header.id = 'column-' + i;
    const column = {id:header.id, el:{dom:header}};
    components.set(header.id, column);
    return column;
  });
  const rows = records.map(() => addElement(tree, 'div'));
  const cells = rows.map(row => columns.map(column =>
    addElement(row, 'td', {className:'x-grid-cell x-grid-cell-' + column.id})));
  let row = 0;
  let col = 0;
  let presses = 0;
  const focus = () => {
    cells.flat().forEach(cell => cell.classList.remove('x-grid-cell-selected'));
    document.activeElement = cells[row][col];
    document.activeElement.classList.add('x-grid-cell-selected');
  };
  focus();
  components.get(tree.id).getView = () => ({
    getNode:record => rows[records.indexOf(record)],
    getRecord:element => records[rows.indexOf(element)],
    getNavigationModel:() => ({getPosition:() => ({record:records[row], column:columns[col]})}),
  });
  components.get(tree.id).getSelectionModel = () => ({getSelected:() => ({getCount:() => 1})});
  page.keyboard = {press:async key => {
    presses++;
    assert.equal(document.activeElement, cells[row][col]);
    row += Number(key === 'ArrowDown') - Number(key === 'ArrowUp');
    col += Number(key === 'ArrowRight') - Number(key === 'ArrowLeft');
    focus();
  }};
  const navigate = direction => run('inspector_ui', {action:'navigate', node_id:'calc', direction});
  for (const [direction, expectedRow, expectedCol] of [['right', 0, 1], ['down', 1, 1], ['left', 1, 0], ['up', 0, 0]]) {
    const result = await navigate(direction);
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(result.output.selected_cells, 1);
    assert.equal(document.activeElement, cells[expectedRow][expectedCol]);
  }
  assert.equal((await navigate('left')).status, 'NOT_APPLIED');
  document.activeElement = document.body;
  assert.equal((await navigate('right')).status, 'NOT_APPLIED');
  assert.equal(presses, 4);
});

test('PI-57/59/115 copies only confirmed display text through Studio', async t => {
  const cases = [
    // Description, DisplayValue, rendered text, whether Copy is allowed, optional column and path.
    ['literal NBSP', '\u00a0', '\u00a0', true],
    ['empty string rendered as NBSP', '', '\u00a0', true],
    ['empty string rendered as empty', '', '', true],
    ['null rendered as NBSP', null, '\u00a0', true],
    ['null rendered as empty', null, '', true],
    ['undefined rendered as NBSP', undefined, '\u00a0', true],
    ['undefined rendered as empty', undefined, '', true],
    ['literal space', ' ', ' ', true],
    ['space substituted for an empty value', '', ' ', false],
    ['literal space rendered as empty', ' ', '', false],
    ['zero', '0', '0', true],
    ['zero with leading whitespace', '0', ' 0', false],
    ['false', 'false', 'false', true],
    ['false rendered as NBSP', 'false', '\u00a0', false],
    ['DOM differs from the model', 'Строка', 'Другая строка', false],
    ['property label', null, 'Пустой порт', true, 'property'],
    ['property label rendered as NBSP', null, '\u00a0', false, 'property'],
    ['property label with trailing whitespace', '', 'Пустой порт ', false, 'property'],
    ['credential rendered as NBSP', 'secret', '\u00a0', false, 'value', ['DB Password']],
    ['credential rendered as empty', 'secret', '', false, 'value', ['DB Password']],
    ['unmasked custom header', 'fixture-value', 'fixture-value', false, 'value',
      ['Настройки пользовательских заголовков', 'Параметры запроса', 'X-Session-Id']],
    ['short credential mask', '***', '***', false, 'value', ['Ключ API']],
    ['eight-character credential mask', '********', '********', true, 'value', ['Ключ API']],
  ];
  for (const [name, displayValue, shown, canCopy, column = 'value', path = ['Пустой порт']] of cases) {
    await t.test(name, async () => {
      const {result, gestures} = await copyInspectorCell({displayValue, shown, column, path});
      if (!canCopy) {
        assert.equal(result.status, 'NOT_APPLIED');
        assert.match(result.error.message, /safe confirmed display value/);
        assert.deepEqual(gestures, ['permissions']);
        return;
      }
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.equal(result.output.copy_dispatched, true);
      assert.equal(result.output.selected_cells, 1);
      assert.deepEqual(gestures, ['permissions', 'click', 'Control+c']);
    });
  }
});

async function copyInspectorCell({displayValue, shown, column, path}) {
  const {run, document, page, tree, root, components, addElement, setRecords, advance} = inspectorFixture();
  const dataIndex = column === 'property' ? 'text' : 'DisplayValue';
  const header = tree.querySelectorAll('[data-tid="' + tree.getAttribute('data-tid') + ';headercontainer;' + dataIndex + '"]')[0];
  header.id = column + '-column';
  components.set(header.id, {id:header.id, el:{dom:header}, dataIndex});
  const records = [root];
  for (const text of path) records.push({data:{text}, parentNode:records.at(-1)});
  const record = records.at(-1);
  record.data.DisplayValue = displayValue;
  setRecords(records);
  const row = addElement(tree, 'div');
  const cell = addElement(row, 'td', {className:'x-grid-cell x-grid-cell-' + header.id, text:shown});
  components.get(tree.id).getView = () => ({getNode:target => target === record && row, getRecord:() => record});
  document.elementFromPoint = () => cell;
  const gestures = [];
  page.context = () => ({grantPermissions:async () => gestures.push('permissions')});
  page.waitForTimeout = async ms => advance(ms);
  page.mouse = {click:async () => {
    gestures.push('click');
    cell.classList.add('x-grid-cell-selected');
    document.activeElement = cell;
  }};
  page.keyboard = {press:async key => {
    assert.equal(document.activeElement, cell);
    gestures.push(key);
  }};
  const result = await run('inspector_ui', {action:'copy', node_id:'calc', cell:{path, column}});
  return {result, gestures};
}

test('PI-54/55 verifies the native property sort cycle and the inert value header', async () => {
  const {run, tree, components, document, page, root} = inspectorFixture();
  const headers = tree.querySelectorAll('div');
  for (const [index, header] of headers.entries()) {
    header.id = 'column-' + index;
    header.rect.x += 130 * index;
    components.set(header.id, {id:header.id, el:{dom:header}, sortable:index === 0});
  }
  root.getId = () => 'root';
  let clicks = 0;
  document.elementFromPoint = x => x >= headers[1].rect.x ? headers[1] : headers[0];
  page.mouse = {click:async x => {
    if (document.elementFromPoint(x) !== headers[0]) return;
    headers[0].className = ['x-column-header-sort-ASC', 'x-column-header-sort-DESC', ''][clicks++];
  }};
  for (const sort of ['asc', 'desc', 'none']) {
    const result = await run('inspector_ui', {action:'sort', node_id:'calc', column:'property'});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.sort, sort);
  }
  const value = await run('inspector_ui', {action:'sort', node_id:'calc', column:'value'});
  assert.equal(value.status, 'SUCCEEDED');
  assert.equal(value.output.sort, 'none');
  assert.equal(clicks, 3);
});

test('PI-08/62 measures the right panel after dragging while the actual locked card is visible', async () => {
  const {run, tree, base, form, panel, document, page, addElement} = inspectorFixture();
  form.rect.width = 800;
  tree.style.display = 'none';
  const tid = panel.getAttribute('data-tid');
  const stub = addElement(panel, 'div', {tid:tid + ';cntStubView', ext:{}});
  addElement(stub, 'div', {tid:tid + ';lblStubView', text:'Узел заблокирован, попробуйте позже', ext:{}});
  const right = addElement(form, 'div', {tid:base + ';pnlRight', ext:{}});
  right.rect = {x:400, y:0, width:400, height:500};
  const splitter = addElement(form, 'div', {tid:base + ';pnlWorkarea;bordersplitter', className:'x-splitter-vertical', ext:{}});
  splitter.rect = {x:396, y:0, width:8, height:500};
  document.elementFromPoint = () => splitter;
  let x;
  page.mouse = {move:async position => { x = position; }, down:async () => {}, up:async () => { right.rect.width = 800 - x; }};
  const result = await run('inspector_ui', {action:'resize', width_px:480});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.width_px, 480);
  assert.equal(result.output.card, 'locked');
  assert.equal(result.output.tree_ready, false);
  const view = await run('view', {action:'inspect'});
  assert.equal(view.output.inspector, 'node_locked');
});

function inspectorMenuFixture() {
  const fixture = inspectorFixture();
  const {run, document, page, tree, root, components, addElement} = fixture;
  root.isExpanded = () => true;
  root.childNodes = [];
  const setRecords = records => {
    root.childNodes = records.filter(record => record.parentNode === root);
    fixture.setRecords(records);
  };
  const header = tree.querySelectorAll('[data-tid="' + tree.getAttribute('data-tid') + ';headercontainer;DisplayValue"]')[0];
  header.id = 'value-column';
  components.set(header.id, {id:header.id, el:{dom:header}});
  const row = addElement(tree, 'div');
  const cell = addElement(row, 'td', {className:'x-grid-cell x-grid-cell-value-column', text:root.data.DisplayValue});
  components.get(tree.id).getView = () => ({getNode:() => row, getRecord:() => root});
  let dismissals = 0;
  const menu = addElement(document.body, 'div', {tid:'mnInspector', className:'x-menu', ext:{hide:() => {
    dismissals++;
    menu.remove();
  }}});
  menu.style.display = 'none';
  const expand = addElement(menu, 'div', {tid:'mnInspector;mniExpand', ext:{}});
  const collapse = addElement(menu, 'div', {tid:'mnInspector;mniCollapse', ext:{}});
  expand.rect.x = 150;
  collapse.rect.x = 300;
  document.elementFromPoint = x => x >= 300 ? collapse : x >= 150 ? expand : cell;
  const openMenu = () => {
    cell.classList.add('x-grid-cell-selected');
    menu.style.display = '';
  };
  const runMenu = (command, path = []) => run('inspector_ui', {
    action:'menu', node_id:'calc', cell:{path, column:'value'}, ...(command && {menu_command:command}),
  });
  return {...fixture, setRecords, cell, menu, openMenu, runMenu, dismissals:() => dismissals};
}

test('PI-50 opens and dismisses the owned inspector menu for the requested value cell', async () => {
  const {page, menu, openMenu, runMenu} = inspectorMenuFixture();
  page.mouse = {click:async (_x, _y, options) => {
    assert.equal(options.button, 'right');
    openMenu();
  }};
  const result = await runMenu();
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.menu_expand, true);
  assert.equal(result.output.menu_collapse, true);
  assert.equal(menu.isConnected, false);
});

test('PI-52 dismisses a persistent inspector menu only after the tree command takes effect', async t => {
  for (const command of ['expand', 'collapse']) {
    await t.test(command, async () => {
      const {page, root, store, setRecords, cell, menu, openMenu, runMenu, dismissals, expire} = inspectorMenuFixture();
      let expanded = command === 'collapse';
      const branch = {data:{text:'Сортировки'}, parentNode:root, isExpanded:() => expanded};
      const field = {data:{text:'Поле', leaf:true}, parentNode:branch};
      branch.childNodes = [field];
      const sync = () => setRecords(expanded ? [root, branch, field] : [root, branch]);
      sync();
      let applyCommand;
      page.mouse = {click:async (x, _y, options) => {
        if (options?.button === 'right') return openMenu();
        assert.ok(command === 'expand' ? x >= 150 && x < 300 : x >= 300);
        applyCommand = () => {
          expanded = !expanded;
          sync();
          cell.classList.remove('x-grid-cell-selected');
        };
      }};
      page.waitForTimeout = async () => {
        if (!applyCommand) return expire();
        assert.equal(dismissals(), 0);
        assert.equal(menu.style.display, '');
        applyCommand();
        applyCommand = null;
      };
      const result = await runMenu(command);
      assert.equal(store.getCount(), command === 'expand' ? 3 : 2);
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.equal(dismissals(), 1);
      assert.equal(menu.isConnected, false);
    });
  }
});

function sortingInspectorMenuFixture() {
  const fixture = inspectorMenuFixture();
  const {root, setRecords} = fixture;
  Object.assign(root.data, {text:'Сортировка', leaf:false, expandable:false, loaded:true});
  root.isLeaf = () => false;
  const portGroup = (text, labels) => {
    const group = {
      data:{text, leaf:false, expandable:true, loaded:false}, parentNode:root,
      isExpanded:() => group.data.loaded, isLoading:() => false, childNodes:[],
    };
    const ports = labels.map(label => ({
      data:{text:label, leaf:false, expandable:true, loaded:false}, parentNode:group,
      isExpanded() { return this.data.loaded; }, isLoading:() => false, childNodes:[],
    }));
    return {group, ports};
  };
  const {group:inputs, ports:inputPorts} = portGroup('Входные порты', ['Входной источник данных', 'Управляющие переменные']);
  const {group:outputs, ports:outputPorts} = portGroup('Выходные порты', ['Выходной набор данных']);
  const leaf = (text, parentNode = root) => ({data:{text, leaf:true}, parentNode});
  const first = ['Кэшировать все данные', 'Сравнивать с учётом локали', 'Максимальное количество потоков'].map(text => leaf(text));
  const last = ['Логировать количество строк', 'Локаль', 'Бинарное сравнение строковых уникальных значений'].map(text => leaf(text));
  root.isLoading = () => false;
  setRecords([root, ...first, inputs, outputs, ...last]);
  const showPorts = ({deep = false} = {}) => {
    inputs.data.loaded = outputs.data.loaded = true;
    inputs.childNodes = inputPorts;
    outputs.childNodes = outputPorts;
    if (deep) {
      for (const port of [...inputPorts, ...outputPorts]) {
        port.data.loaded = true;
        port.childNodes = [leaf('Автоматическая синхронизация', port)];
      }
      outputPorts[0].childNodes.push(leaf('Тип создания производных столбцов', outputPorts[0]));
    }
    const portRows = ports => ports.flatMap(port => [port, ...port.childNodes]);
    setRecords([root, ...first, inputs, ...portRows(inputPorts), outputs, ...portRows(outputPorts), ...last]);
  };
  return {...fixture, showPorts};
}

test('PI-52 rejects a no-op root expand with two unloaded direct branches', async () => {
  const {page, store, menu, openMenu, runMenu} = sortingInspectorMenuFixture();
  let commandClicks = 0;
  page.mouse = {click:async (x, _y, options) => {
    if (options?.button === 'right') return openMenu();
    assert.ok(x >= 150 && x < 300);
    commandClicks++;
    menu.remove();
  }};
  const result = await runMenu('expand');
  assert.equal(store.getCount(), 9);
  assert.equal(commandClicks, 1);
  assert.equal(menu.isConnected, false);
  assert.equal(result.status, 'AMBIGUOUS', result.error?.message);
});

test('PI-52 confirms one root expand from 9 to 12 rows with three unloaded port branches', async () => {
  const {page, store, menu, openMenu, runMenu, showPorts} = sortingInspectorMenuFixture();
  assert.equal(store.getCount(), 9);
  let commandClicks = 0;
  page.mouse = {click:async (x, _y, options) => {
    if (options?.button === 'right') return openMenu();
    assert.ok(x >= 150 && x < 300);
    commandClicks++;
    showPorts();
    menu.remove();
  }};
  const result = await runMenu('expand');
  assert.equal(store.getCount(), 12);
  assert.equal(commandClicks, 1);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
});

test('PI-52 confirms root expand when all branches open and 16 rows are visible', async () => {
  const {page, store, menu, openMenu, runMenu, showPorts} = sortingInspectorMenuFixture();
  assert.equal(store.getCount(), 9);
  page.mouse = {click:async (x, _y, options) => {
    if (options?.button === 'right') return openMenu();
    assert.ok(x >= 150 && x < 300);
    showPorts({deep:true});
    menu.remove();
  }};
  const result = await runMenu('expand');
  assert.equal(store.getCount(), 16);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
});

test('PI-52 confirms expand of a selected branch that reveals an unloaded child', async () => {
  const {page, root, tree, cell, components, store, setRecords, menu, openMenu, runMenu} = inspectorMenuFixture();
  let expanded = false;
  const branch = {
    data:{text:'Входные порты', expandable:true, loaded:true}, parentNode:root, childNodes:[],
    isExpanded:() => expanded,
  };
  const child = {
    data:{text:'Входной источник данных', expandable:true, loaded:false}, parentNode:branch,
    isExpanded:() => false, isLoading:() => false, childNodes:[],
  };
  setRecords([root, branch]);
  components.get(tree.id).getView = () => ({
    getNode:record => record === branch && cell.parentElement, getRecord:() => branch,
  });
  page.mouse = {click:async (x, _y, options) => {
    if (options?.button === 'right') return openMenu();
    assert.ok(x >= 150 && x < 300);
    expanded = true;
    branch.childNodes = [child];
    setRecords([root, branch, child]);
    menu.remove();
  }};
  const result = await runMenu('expand', [branch.data.text]);
  assert.equal(store.getCount(), 3);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
});

test('PI-52 requires loaded branches to expand and waits while a branch is loading', async t => {
  for (const [mode, data] of [
    ['loaded', {loaded:true}],
    ['load state missing', {}],
    ['loading', {loaded:false}],
  ]) {
    await t.test(mode, async () => {
      const {page, root, setRecords, menu, openMenu, runMenu, expire} = inspectorMenuFixture();
      let loading = false;
      const branch = {
        data:{text:'Входные порты', ...data}, parentNode:root, childNodes:[],
        isExpanded:() => false, isLoading:() => loading,
      };
      setRecords([root, branch]);
      page.mouse = {click:async (_x, _y, options) => {
        if (options?.button === 'right') return openMenu();
        loading = mode === 'loading';
        menu.remove();
      }};
      let waits = 0;
      page.waitForTimeout = async () => { waits++; expire(); };
      assert.equal((await runMenu('expand')).status, 'AMBIGUOUS');
      assert.equal(waits, 1);
    });
  }
});

test('PI-52 requires the expand target itself to open even if it is unloaded', async t => {
  for (const atRoot of [true, false]) {
    await t.test(atRoot ? 'root' : 'branch', async () => {
      const {page, root, tree, cell, components, setRecords, menu, openMenu, runMenu} = inspectorMenuFixture();
      const branch = {data:{text:'Входные порты'}, parentNode:root, childNodes:[]};
      const target = atRoot ? root : branch;
      Object.assign(target.data, {leaf:false, expandable:!atRoot, loaded:false});
      target.isExpanded = () => false;
      target.isLoading = () => false;
      if (!atRoot) {
        setRecords([root, branch]);
        components.get(tree.id).getView = () => ({
          getNode:record => record === branch && cell.parentElement, getRecord:() => branch,
        });
      }
      page.mouse = {click:async (_x, _y, options) => {
        if (options?.button === 'right') return openMenu();
        menu.remove();
      }};
      const result = await runMenu('expand', atRoot ? [] : [branch.data.text]);
      assert.equal(result.status, 'AMBIGUOUS', result.error?.message);
    });
  }
});

test('PI-52 requires a confirmed tree result and a clean inspector after the command', async t => {
  for (const [mode, applied, expectedDismissals, command = 'expand'] of [
    ['no result with menu open', false, 0],
    ['no result with menu closed', false, 0],
    ['branch remains open after collapse', false, 0, 'collapse'],
    ['different menu ID', true, 0],
    ['different menu data-tid', true, 0],
    ['menu stays open after hide', true, 1],
    ['tree result lost after hide', true, 1],
  ]) {
    await t.test(mode, async () => {
      const {page, document, components, addElement, root, setRecords, menu, openMenu, runMenu} = inspectorMenuFixture();
      let expanded = command === 'collapse';
      const branch = {data:{text:'Сортировки'}, parentNode:root, isExpanded:() => expanded};
      const field = {data:{text:'Поле', leaf:true}, parentNode:branch};
      branch.childNodes = [field];
      setRecords(expanded ? [root, branch, field] : [root, branch]);
      let foreignDismissals = 0;
      const component = components.get(menu.id);
      const hide = component.hide;
      let dismissals = 0;
      component.hide = () => {
        dismissals++;
        if (mode === 'menu stays open after hide') return;
        hide();
        if (mode === 'tree result lost after hide') {
          expanded = false;
          setRecords([root, branch]);
        }
      };
      page.mouse = {click:async (_x, _y, options) => {
        if (options?.button === 'right') return openMenu();
        if (applied) expanded = command === 'expand';
        if (expanded) setRecords([root, branch, field]);
        if (mode === 'no result with menu closed' || mode === 'different menu ID') menu.remove();
        if (mode === 'different menu ID') addElement(document.body, 'div', {
          tid:'mnInspector', className:'x-menu', ext:{hide:() => { foreignDismissals++; }},
        });
        if (mode === 'different menu data-tid') menu.setAttribute('data-tid', 'mnOther');
      }};
      const result = await runMenu(command);
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error.code, 'CANVAS_NODES_UNCONFIRMED');
      assert.equal(dismissals, expectedDismissals);
      assert.equal(foreignDismissals, 0);
    });
  }
});

test('PI-45 drags the property header boundary while keeping the tree and panel width', async () => {
  const {run, tree, panel, components, document, globals, page} = inspectorFixture();
  tree.rect = panel.rect = {x:400, y:0, width:400, height:500};
  const [property, value] = tree.querySelectorAll('div');
  property.rect = {x:400, y:0, width:266, height:24};
  value.rect = {x:666, y:0, width:132, height:24};
  for (const header of [property, value]) {
    header.id = header === property ? 'property-column' : 'value-column';
    components.set(header.id, {id:header.id, el:{dom:header}, getWidth:() => header.rect.width});
  }
  document.elementFromPoint = x => x >= value.rect.x ? value : property;
  const style = globals.getComputedStyle;
  let x;
  globals.getComputedStyle = element => ({
    ...style(element),
    cursor:element === property && x >= value.rect.x - 2 ? 'col-resize' : 'auto',
  });
  let drags = 0;
  let start;
  page.mouse = {
    move:async position => { x = position; },
    down:async () => {
      assert.equal(globals.getComputedStyle(document.elementFromPoint(x)).cursor, 'col-resize');
      start = x;
    },
    up:async () => {
      drags++;
      property.rect.width += x - start;
      value.rect.x += x - start;
      value.rect.width -= x - start;
    },
  };
  const resize = () => run('inspector_ui', {action:'resize_column', node_id:'calc', width_px:212});
  const result = await resize();
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.width_px, 400);
  assert.equal(result.output.column_width_px, 212);
  assert.equal(value.rect.width, 186);
  assert.equal(tree.rect.width, 400);
  assert.equal((await resize()).status, 'SUCCEEDED');
  assert.equal(drags, 1);
});

function tooltipFixture() {
  const {run, document, page, tree, root, components, addElement, advance} = inspectorFixture();
  const header = tree.querySelectorAll('[data-tid="' + tree.getAttribute('data-tid') + ';headercontainer;DisplayValue"]')[0];
  header.id = 'value-column';
  components.set(header.id, {id:header.id, el:{dom:header}});
  const row = addElement(tree, 'div');
  const cell = addElement(row, 'td', {className:'x-grid-cell x-grid-cell-value-column'});
  const inner = addElement(cell, 'div', {className:'x-grid-cell-inner', text:root.data.DisplayValue});
  inner.scrollWidth = 120;
  inner.clientWidth = 100;
  components.get(tree.id).getView = () => ({getNode:() => row, getRecord:() => root});
  document.elementFromPoint = () => inner;
  const showTooltip = () => addElement(document.body, 'div', {tid:'ttip', className:'x-tip', text:root.data.DisplayValue});
  const readTooltip = () => run('inspector_ui', {action:'tooltip', node_id:'calc', cell:{path:[], column:'value'}});
  return {page, root, inner, advance, showTooltip, readTooltip};
}

test('PI-45 reads the owned overflow tooltip without trimming its display text', async () => {
  const {page, root, showTooltip, readTooltip} = tooltipFixture();
  page.mouse = {move:async () => { showTooltip(); }};
  const result = await readTooltip();
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.overflow, true);
  assert.equal(result.output.tooltip, root.data.DisplayValue);
});

test('PI-45 waits for the fading tooltip to clear before hovering at the current cell position', async () => {
  const {page, root, inner, advance, showTooltip, readTooltip} = tooltipFixture();
  const staleTip = showTooltip();
  page.waitForTimeout = async ms => {
    advance(ms);
    staleTip.style.display = 'none';
    inner.rect.x = 40;
  };
  let moves = 0;
  page.mouse = {move:async x => {
    assert.equal(staleTip.style.display, 'none');
    assert.equal(x, 100);
    moves++;
    showTooltip();
  }};
  const result = await readTooltip();
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.tooltip, root.data.DisplayValue);
  assert.equal(moves, 1);
});

test('PI-45 refuses a tooltip that stays visible through the wait window without moving the mouse', async () => {
  const {page, advance, showTooltip, readTooltip} = tooltipFixture();
  showTooltip();
  let waited = 0;
  page.waitForTimeout = async ms => {
    waited += ms;
    advance(ms);
  };
  let moves = 0;
  page.mouse = {move:async () => { moves++; }};
  const result = await readTooltip();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'CANVAS_NODES_PREFLIGHT');
  assert.equal(result.error.message, 'The requested inspector tooltip cannot be isolated');
  assert.equal(moves, 0);
  assert.ok(waited > 0 && waited <= 1500);
});

test('PI-04 confirms both directions through the scenario background menu', async t => {
  for (const mode of ['persistent menu', 'auto-closing menu', 'button out of sync', 'stale tree', 'foreign menu']) {
    await t.test(mode, async () => {
      const {run, document, page, canvas, model, base, form, panel, node, components, addElement, expire} = inspectorFixture();
      model.FDiagram.FmxGraph.getCellAt = () => null;
      canvas.scrollLeft = canvas.scrollTop = 0;
      const toggle = form.querySelectorAll('[data-tid="' + base + ';btnTogglePropInspector"]')[0];
      const button = components.get(toggle.id);
      button.pressed = false;
      panel.style.display = 'none';
      const gestures = [];
      const menu = addElement(document.body, 'div', {tid:'mn', className:'x-menu', ext:{hide:() => {
        gestures.push('dismiss');
        menu.style.display = 'none';
      }}});
      menu.style.display = 'none';
      const item = addElement(menu, 'div', {tid:'mn;btnTogglePropInspector', ext:{checked:false}});
      const flag = components.get(item.id);
      item.rect.x = 200;
      document.elementFromPoint = x => x >= 200 ? item : canvas;
      page.mouse = {click:async (x, _y, options) => {
        gestures.push(options?.button ?? 'left');
        if (options?.button === 'right') {
          flag.checked = button.pressed;
          menu.style.display = '';
          return;
        }
        assert.equal(document.elementFromPoint(x), item);
        flag.checked = !flag.checked;
        button.pressed = flag.checked;
        if (mode !== 'button out of sync') toggle.className = flag.checked ? 'x-btn-pressed' : '';
        panel.style.display = flag.checked ? '' : 'none';
        if (mode === 'auto-closing menu' || mode === 'button out of sync' || mode === 'stale tree')
          menu.style.display = 'none';
        if (mode === 'foreign menu') {
          menu.style.display = 'none';
          addElement(document.body, 'div', {tid:'other', className:'x-menu', ext:{hide:() => assert.fail('Foreign menu')}});
        }
        if (mode === 'persistent menu' || mode === 'stale tree') model.FPropertyInspector.FModelNode = {};
      }};
      if (mode === 'persistent menu') page.waitForTimeout = async () => {
        model.FPropertyInspector.FModelNode = node.data;
        page.waitForTimeout = async () => expire();
      };
      const opened = await run('inspector_ui', {action:'toggle_from_menu'});
      if (mode === 'button out of sync' || mode === 'stale tree' || mode === 'foreign menu') {
        assert.equal(opened.status, 'AMBIGUOUS');
        assert.match(opened.error.message, /Timed out waiting/);
        assert.equal(opened.output?.tree_ready, undefined);
        assert.deepEqual(gestures, ['right', 'left']);
        return;
      }
      assert.equal(opened.status, 'SUCCEEDED');
      assert.equal(opened.output.card, 'tree');
      assert.equal(opened.output.toggle_pressed, true);
      assert.equal(opened.output.tree_ready, true);
      const closed = await run('inspector_ui', {action:'toggle_from_menu'});
      assert.equal(closed.status, 'SUCCEEDED');
      assert.equal(closed.output.card, 'closed');
      assert.equal(closed.output.toggle_pressed, false);
      assert.equal(closed.output.tree_ready, false);
      const toggleGesture = mode === 'persistent menu' ? ['right', 'left', 'dismiss'] : ['right', 'left'];
      assert.deepEqual(gestures, [...toggleGesture, ...toggleGesture]);
    });
  }
});

test('PI-58/60 confirms the exact focused range around native Copy', async t => {
  for (const mode of ['unchanged', 'clipboard focus restores', 'clipboard focus never restores',
    'canvas before Copy', 'canvas after Copy', 'range changed after Copy', 'permission refused', 'permission API missing',
    'delayed clipboard denial', 'unrelated message box', 'clipboard denial stays open',
    'canvas focus recovers', 'unknown focus recovers', 'range recovers', 'window focus recovers']) {
    await t.test(mode, async () => {
      const {run, document, page, tree, root, canvas, components, addElement, setRecords, advance,
        showErrorDialog, globals, moveFocus, blurWindow, selectionChanges} = inspectorFixture();
      const port = {data:{text:'Вход', DisplayValue:'\u00a0'}, parentNode:root};
      const records = [root, port];
      setRecords(records);
      for (const [index, header] of tree.querySelectorAll('div').entries()) {
        header.id = 'column-' + index;
        components.set(header.id, {id:header.id, el:{dom:header}});
      }
      const rows = records.map(() => addElement(tree, 'div'));
      const range = records.flatMap((record, row) => [record.data.text, record.data.DisplayValue].map((text, col) => {
        const cell = addElement(rows[row], 'td', {className:'x-grid-cell x-grid-cell-column-' + col, text});
        cell.rect = {x:100 + 50 * col, y:100 + 30 * row, width:48, height:28};
        return cell;
      }));
      components.get(tree.id).getView = () => ({
        getNode:record => rows[records.indexOf(record)],
        getRecord:row => records[rows.indexOf(row)],
      });
      let ok, dialog, mask;
      document.elementFromPoint = (x, y) => x === 480 && y === 314
        ? ok : range[(y >= 130 ? 2 : 0) + (x >= 150 ? 1 : 0)];
      const gestures = [];
      if (mode !== 'permission API missing') {
        page.context = () => ({
          grantPermissions:async (permissions, options) => {
            assert.deepEqual(structuredClone(permissions), ['clipboard-read', 'clipboard-write']);
            assert.deepEqual(structuredClone(options), {origin:globals.location.origin});
            gestures.push('permissions');
            if (mode === 'permission refused') throw Error('Permission denied');
          },
        });
      }
      page.mouse = {
        move:async (x, y) => gestures.push([x, y]),
        down:async () => gestures.push('down'),
        up:async () => {
          gestures.push('up');
          range.forEach(cell => cell.classList.add('x-grid-cell-selected'));
          document.activeElement = range[3];
        },
        click:async (x, y) => {
          assert.equal(document.elementFromPoint(x, y), ok);
          gestures.push('OK');
          if (mode !== 'clipboard denial stays open') {
            dialog.remove();
            mask.remove();
            document.activeElement = range[3];
          }
        },
      };
      let elapsedAfterCopy = 0;
      let copied = false;
      let readsAfterCopy = 0;
      let clipboard;
      page.waitForTimeout = async ms => {
        advance(ms);
        if (!copied) return;
        elapsedAfterCopy += ms;
        if (mode === 'clipboard focus restores' && document.activeElement === clipboard)
          document.activeElement = range[3];
        if (!dialog && elapsedAfterCopy >= 67 &&
          ['delayed clipboard denial', 'unrelated message box', 'clipboard denial stays open'].includes(mode)) {
          assert.ok(readsAfterCopy > 0, 'Observe the clean first snapshot before the delayed message box');
          dialog = showErrorDialog(mode === 'unrelated message box' ? 'Пакет недоступен' :
            "Failed to execute 'writeText' on 'Clipboard': Write permission denied.");
          dialog.setAttribute('data-tid', 'msgbox');
          mask = addElement(document.body, 'div', {className:'x-mask'});
          ok = addElement(dialog, 'a', {tid:'msgbox;tlb;ok', ext:{}, text:'OK'});
          ok.rect = {x:420, y:300, width:120, height:28};
          moveFocus(ok);
        }
      };
      page.keyboard = {press:async key => {
        assert.equal(document.activeElement, range[3]);
        gestures.push(key);
        copied = true;
        if (mode === 'canvas after Copy') document.activeElement = canvas;
        if (mode === 'range changed after Copy') {
          range[0].classList.remove('x-grid-cell-selected');
          addElement(rows[0], 'td', {className:'x-grid-cell-selected'});
        }
        if (mode === 'canvas focus recovers' || mode === 'unknown focus recovers') {
          moveFocus(mode === 'canvas focus recovers' ? canvas : addElement(document.body, 'input'));
          moveFocus(range[3]);
        }
        if (mode === 'window focus recovers') blurWindow();
        if (mode === 'range recovers') {
          const cell = range[0];
          const oldSelected = cell.className;
          cell.classList.remove('x-grid-cell-selected');
          selectionChanges([{target:cell, oldValue:oldSelected}, {target:cell, oldValue:cell.className}]);
          cell.classList.add('x-grid-cell-selected');
        }
        if (mode.startsWith('clipboard focus')) {
          clipboard = addElement(document.body, 'textarea');
          clipboard.tabIndex = -1;
          Object.assign(clipboard.style, {position:'absolute', top:'-1000px', width:'1px', height:'1px'});
          Object.defineProperty(clipboard, 'value', {get:() => assert.fail('Unexpected clipboard read')});
          document.activeElement = clipboard;
        }
      }};
      const evaluate = page.evaluate;
      let reads = 0;
      page.evaluate = async (...args) => {
        if (++reads === 3 && mode === 'canvas before Copy') document.activeElement = canvas;
        if (copied) readsAfterCopy++;
        return evaluate(...args);
      };

      const result = await run('inspector_ui', {action:'copy', node_id:'calc',
        cell:{path:[], column:'property'}, end_cell:{path:['Вход'], column:'value'}});
      if (mode === 'unchanged' || mode === 'clipboard focus restores') {
        assert.equal(result.status, 'SUCCEEDED');
        assert.equal(result.output.selected_cells, 4);
        assert.equal(result.output.copy_dispatched, true);
        assert.ok(elapsedAfterCopy > 67);
      } else if (mode.startsWith('permission ')) {
        assert.equal(result.status, 'NOT_APPLIED');
        assert.equal(result.effect_possible, false);
        assert.equal(result.cleanup_complete, true);
        assert.deepEqual(gestures, mode === 'permission refused' ? ['permissions'] : []);
        return;
      } else {
        assert.equal(result.status, 'AMBIGUOUS');
        assert.equal(result.output?.copy_dispatched, undefined);
        if (mode === 'delayed clipboard denial') {
          assert.match(result.error.message, /denied/);
          assert.equal(result.cleanup_complete, true);
          assert.equal(dialog.isConnected, false);
          assert.equal(mask.isConnected, false);
        } else if (mode === 'unrelated message box' || mode === 'clipboard denial stays open') {
          assert.equal(result.cleanup_complete, false);
          assert.equal(dialog.isConnected, true);
        } else {
          assert.match(result.error.message, mode === 'clipboard focus never restores' ? /Timed out waiting/ : /changed/);
        }
      }
      assert.deepEqual(gestures, ['permissions', [124, 114], 'down', [174, 144], 'up',
        ...(mode === 'canvas before Copy' ? [] : ['Control+c']),
        ...(['delayed clipboard denial', 'clipboard denial stays open'].includes(mode) ? ['OK'] : [])]);
    });
  }
});

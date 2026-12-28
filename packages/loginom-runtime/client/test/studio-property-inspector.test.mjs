import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function inspectorFixture() {
  const studio = createStudioFixture({readOnly:true});
  const {addElement, controller, document, page, workspaceContext} = studio;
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
  page.waitForTimeout = async () => expire();
  const runtime = createActionRuntime({
    pinned:{actions:new Map(), selectors:new Map()}, ...workspaceContext,
    execute:async code => structuredClone(await runInNewContext(code, {Date:BrowserDate})(page)),
  });
  let operation = 0;
  const run = (tool, parameters) => runtime.runStudioOp(findStudioOp('dock_canvas_nodes_' + tool), {
    document_id:studio.prep.id, workflow_id:workflowRef.workflow_id, operation_id:'inspector-' + ++operation,
    ...parameters,
  });
  return {...studio, run, base, form, canvas, model, node, selection, panel, tree, root, store, expire,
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

test('PI-81/84 reads a selected table row and refuses the stale tree after the row disappears', async () => {
  const {run, node, base, canvas, form, components, addElement} = inspectorFixture();
  const flow = form.querySelectorAll('[data-tid="' + base + ';btnWorkFlow"]')[0];
  components.get(flow.id).pressed = false;
  canvas.style.display = 'none';
  addElement(form, 'button', {tid:base + ';btnTable', ext:{pressed:true}});
  const tid = base + ';cntTile;ListView';
  const list = addElement(form, 'div', {tid, ext:{}});
  const row = addElement(list, 'div', {className:'x-grid-item-selected'});
  const record = {};
  let selected = [record];
  const selectionModel = {
    getSelection:() => selected,
    select:records => { selected = records; row.classList.add('x-grid-item-selected'); },
    deselectAll:() => { selected = []; row.classList.remove('x-grid-item-selected'); },
  };
  const tableStore = {isLoading:() => false, getRange:() => [record], getCount:() => 1};
  Object.assign(components.get(list.id), {
    getStore:() => tableStore, getSelectionModel:() => selectionModel,
    getView:() => ({getNode:() => row, getRecord:() => record}),
  });
  addElement(row, 'td', {tid:tid + ';headercontainer;title_' + node.FLabel.FRawValue, text:node.FLabel.FRawValue});
  assert.equal((await run('inspector', {action:'read', node_id:'calc'})).status, 'SUCCEEDED');
  const cleared = await run('inspector_ui', {action:'select_table_nodes', node_ids:[]});
  assert.equal(cleared.status, 'SUCCEEDED');
  assert.deepEqual(cleared.output.selected_node_ids, []);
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

test('PI-57/59 copies the owned focused cell through Studio, without reading the clipboard', async () => {
  const {run, document, page, tree, root, components, addElement, setRecords} = inspectorFixture();
  const header = tree.querySelectorAll('[data-tid="' + tree.getAttribute('data-tid') + ';headercontainer;DisplayValue"]')[0];
  header.id = 'value-column';
  components.set(header.id, {id:header.id, el:{dom:header}, dataIndex:'DisplayValue'});
  const row = addElement(tree, 'div');
  const cell = addElement(row, 'td', {className:'x-grid-cell x-grid-cell-value-column', text:'\u00a0'});
  const empty = {data:{text:'Пустой порт', DisplayValue:'\u00a0'}, parentNode:root};
  setRecords([root, empty]);
  components.get(tree.id).getView = () => ({getNode:record => record === empty && row, getRecord:() => empty});
  document.elementFromPoint = () => cell;
  const gestures = [];
  page.mouse = {click:async () => {
    gestures.push('click');
    cell.classList.add('x-grid-cell-selected');
    document.activeElement = cell;
  }};
  page.keyboard = {press:async key => {
    assert.equal(document.activeElement, cell);
    gestures.push(key);
  }};
  const result = await run('inspector_ui', {action:'copy', node_id:'calc', cell:{path:['Пустой порт'], column:'value'}});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.copy_dispatched, true);
  assert.equal(result.output.selected_cells, 1);
  assert.deepEqual(gestures, ['click', 'Control+c']);
});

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

test('PI-50 opens and dismisses the owned inspector menu for the requested value cell', async () => {
  const {run, document, page, tree, root, components, addElement} = inspectorFixture();
  const header = tree.querySelectorAll('[data-tid="' + tree.getAttribute('data-tid') + ';headercontainer;DisplayValue"]')[0];
  header.id = 'value-column';
  components.set(header.id, {id:header.id, el:{dom:header}});
  const row = addElement(tree, 'div');
  const cell = addElement(row, 'td', {className:'x-grid-cell x-grid-cell-value-column', text:root.data.DisplayValue});
  components.get(tree.id).getView = () => ({getNode:() => row, getRecord:() => root});
  const menu = addElement(document.body, 'div', {tid:'mnInspector', className:'x-menu', ext:{hide:() => menu.remove()}});
  menu.style.display = 'none';
  const expand = addElement(menu, 'div', {tid:'mnInspector;mniExpand', ext:{}});
  const collapse = addElement(menu, 'div', {tid:'mnInspector;mniCollapse', ext:{}});
  expand.rect.x = 150;
  collapse.rect.x = 300;
  document.elementFromPoint = x => x >= 300 ? collapse : x >= 150 ? expand : cell;
  page.mouse = {click:async (_x, _y, options) => {
    assert.equal(options.button, 'right');
    cell.classList.add('x-grid-cell-selected');
    menu.style.display = '';
  }};
  const result = await run('inspector_ui', {action:'menu', node_id:'calc', cell:{path:[], column:'value'}});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.menu_expand, true);
  assert.equal(result.output.menu_collapse, true);
  assert.equal(menu.isConnected, false);
});

test('PI-45 reads the owned overflow tooltip without trimming its display text', async () => {
  const {run, document, page, tree, root, components, addElement} = inspectorFixture();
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
  page.mouse = {move:async () => {
    addElement(document.body, 'div', {tid:'ttip', className:'x-tip', text:root.data.DisplayValue});
  }};
  const result = await run('inspector_ui', {action:'tooltip', node_id:'calc', cell:{path:[], column:'value'}});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.overflow, true);
  assert.equal(result.output.tooltip, root.data.DisplayValue);
});

test('PI-04 toggles the inspector through the checked scenario background menu item', async () => {
  const {run, document, page, canvas, model, base, form, panel, components, addElement} = inspectorFixture();
  model.FDiagram.FmxGraph.getCellAt = () => null;
  canvas.scrollLeft = canvas.scrollTop = 0;
  const toggle = form.querySelectorAll('[data-tid="' + base + ';btnTogglePropInspector"]')[0];
  const menu = addElement(document.body, 'div', {tid:'mn', className:'x-menu', ext:{}});
  menu.style.display = 'none';
  const item = addElement(menu, 'div', {tid:'mn;btnTogglePropInspector', ext:{checked:true}});
  item.rect.x = 200;
  document.elementFromPoint = x => x >= 200 ? item : canvas;
  const gestures = [];
  page.mouse = {click:async (x, _y, options) => {
    gestures.push(options?.button ?? 'left');
    if (options?.button === 'right') menu.style.display = '';
    else {
      assert.equal(document.elementFromPoint(x), item);
      components.get(toggle.id).pressed = false;
      panel.style.display = 'none';
      menu.style.display = 'none';
    }
  }};
  const result = await run('inspector_ui', {action:'toggle_from_menu'});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.card, 'closed');
  assert.deepEqual(gestures, ['right', 'left']);
});

test('PI-58/60 requires all four selected cells and inspector focus before native Copy', async t => {
  for (const focusLost of [false, true]) {
    await t.test(focusLost ? 'focus is taken by the canvas' : 'range retains inspector focus', async () => {
      const {run, document, page, tree, root, canvas, components, addElement, setRecords} = inspectorFixture();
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
      document.elementFromPoint = (x, y) => range[(y >= 130 ? 2 : 0) + (x >= 150 ? 1 : 0)];
      const gestures = [];
      page.mouse = {
        move:async (x, y) => gestures.push([x, y]),
        down:async () => gestures.push('down'),
        up:async () => {
          gestures.push('up');
          range.forEach(cell => cell.classList.add('x-grid-cell-selected'));
          document.activeElement = range[3];
        },
      };
      page.keyboard = {press:async key => gestures.push(key)};
      const evaluate = page.evaluate;
      let reads = 0;
      page.evaluate = async (...args) => {
        if (++reads === 3 && focusLost) document.activeElement = canvas;
        return evaluate(...args);
      };

      const result = await run('inspector_ui', {action:'copy', node_id:'calc',
        cell:{path:[], column:'property'}, end_cell:{path:['Вход'], column:'value'}});
      if (focusLost) {
        assert.equal(result.status, 'AMBIGUOUS');
        assert.deepEqual(gestures, [[124, 114], 'down', [174, 144], 'up']);
      } else {
        assert.equal(result.status, 'SUCCEEDED');
        assert.equal(result.output.selected_cells, 4);
        assert.deepEqual(gestures, [[124, 114], 'down', [174, 144], 'up', 'Control+c']);
      }
    });
  }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function fixture(options) {
  const studio = createStudioFixture(options);
  const {addElement, controller, workspaceContext, document, components, page} = studio;
  studio.main.Save = studio.main.SaveAs = () => assert.fail('Scenario tools must not save the package');
  const {workflowRef} = workspaceContext.studioWorkspace.metadata;
  const base = workflowRef.prefix + ';ModelForm';
  const form = addElement(document.body, 'div', {tid:base});
  controller.FController.FView.el.dom = form;
  const canvas = addElement(form, 'div', {tid:base + ';cmpDiagram'});
  Object.assign(canvas, {scrollLeft:0, scrollTop:0, scrollWidth:1600, scrollHeight:1200, clientWidth:800, clientHeight:600});
  const graph = {container:canvas, getSelectionCells:() => []};
  controller.FController.FDiagram = {FmxGraph:graph, FNodes:{FCollection:[]}};
  const list = addElement(form, 'div', {tid:base + ';cntTile;ListView', ext:{}});
  list.style.display = 'none';
  const clicks = [];
  const handlers = new Map();
  const control = (name, spec = {}) => {
    const button = addElement(form, 'button', {tid:base + ';' + name, ext:spec});
    button.rect = {x:200 + handlers.size * 40, y:100, width:30, height:20};
    handlers.set(button, () => {});
    return button;
  };
  const flow = control('btnWorkFlow', {pressed:true});
  const table = control('btnTable', {pressed:false});
  handlers.set(table, () => {
    components.get(flow.id).pressed = false;
    components.get(table.id).pressed = true;
    canvas.style.display = 'none';
    list.style.display = '';
  });
  page.mouse = {click:async (x, y, options) => {
    const hit = document.elementFromPoint(x, y);
    clicks.push(hit.getAttribute('data-tid'));
    handlers.get(hit)?.(options);
  }};
  let elapsed = 0;
  class BrowserDate extends Date {
    static now() { return Date.now() + elapsed; }
  }
  const expireBrowserDeadline = async () => { elapsed += 16_000; };
  const runtime = createActionRuntime({
    pinned:{actions:new Map(), selectors:new Map()}, ...workspaceContext,
    execute:async code => structuredClone(await runInNewContext(code, {Date:BrowserDate})(page)),
  });
  const run = (tool, params, operation_id = 'canvas-' + params.action) => {
    const op = findStudioOp('dock_canvas_nodes_' + tool);
    assert.ok(op?.enabled({userProfile:true}), 'Canvas operation is registered in the user profile');
    return runtime.runStudioOp(op, {
      document_id:studio.prep.id, workflow_id:workflowRef.workflow_id, operation_id, ...params,
    });
  };
  return {...studio, run, base, form, canvas, graph, list, table, clicks, control, handlers, expireBrowserDeadline};
}

test('SCNC-04/05 switches the prepared graph to the visible table and verifies the pressed view', async () => {
  const {run, clicks, base} = fixture({readOnly:true});
  const result = await run('view', {action:'table'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.view, 'table');
  assert.equal(result.output.read_only, true);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(clicks, [base + ';btnTable']);
});

function graphFixture(options) {
  const studio = fixture(options);
  const {controller, graph, addElement, document, components, control, handlers} = studio;
  const diagram = controller.FController.FDiagram;
  const nodes = diagram.FNodes.FCollection;
  const links = [];
  let selection = [];
  diagram.FLinks = {FCollection:links};
  diagram.FAnnotation = {FCollection:[]};
  diagram.SelectItems = (items) => { selection = items.map(node => node.FCell); };
  graph.getSelectionCells = () => selection;
  const addNode = (id, x, y = 64) => {
    const node = {
      FGuid:id, FLabel:{FRawValue:id}, FIconCls:'bg-vendor-icon-javascript',
      FCell:{geometry:{x, y, width:64, height:64}},
    };
    nodes.push(node);
    return node;
  };
  const addLink = (id, from, to) => links.push({
    FGuid:id, FSourcePort:{parent:from, FGuid:'out-' + from.FGuid},
    FTargetPort:{parent:to, FGuid:'in-' + to.FGuid},
  });
  const a = addNode('a', 64), b = addNode('b', 136, 160);
  const unrelated = addNode('c', 256);
  addLink('ab', a, b);
  const align = control('btnCellsAlign', {disabled:false});
  const menu = addElement(document.body, 'div', {className:'x-menu'});
  menu.rect = {x:700, y:200, width:140, height:160};
  menu.style.display = 'none';
  const left = addElement(menu, 'div', {tid:'mniVerticalAlignLeft', ext:{disabled:false}});
  left.rect = {x:700, y:210, width:140, height:20};
  const cmp = components.get(align.id);
  cmp.getMenu = () => ({el:{dom:menu}});
  cmp.showMenu = () => { menu.style.display = ''; };
  handlers.set(left, () => {
    menu.style.display = 'none';
    b.FCell.geometry.x = a.FCell.geometry.x;
  });
  return {...studio, a, b, unrelated, nodes, links, addNode, addLink, left, menu};
}

test('SCNC-37 aligns exactly two nodes left and verifies native positions and link ends', async () => {
  const {run, clicks, b, unrelated} = graphFixture();
  const result = await run('layout', {action:'align_left', node_ids:['a', 'b']});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.positions.find(node => node.node_id === 'b').x, 64);
  assert.equal(result.output.links_preserved, true);
  assert.equal(result.output.package_saved, false);
  assert.equal(b.FCell.geometry.x, 64);
  assert.equal(unrelated.FCell.geometry.x, 256);
  assert.deepEqual(clicks, ['mniVerticalAlignLeft']);
});

test('SCNC-41 waits for the layout menu click buffer before selecting nodes', async t => {
  for (const mode of ['opens after buffer', 'buffer timeout', 'showMenu refuses', 'refused after selection']) {
    await t.test(mode, async () => {
      const {run, graph, nodes, a, b, canvas, document, addElement, control, handlers, components, page,
        expireBrowserDeadline, controller, clicks} = graphFixture();
      const drawings = new Map(nodes.map(node => [node.FCell, addElement(canvas, 'g')]));
      graph.view = {getState:cell => ({shape:{node:drawings.get(cell)}})};
      const diagram = controller.FController.FDiagram;
      diagram.SelectItems([b]);
      const select = diagram.SelectItems;
      let selections = 0;
      diagram.SelectItems = nodes => {
        selections += 1;
        select(nodes);
      };
      const menu = addElement(document.body, 'div', {className:'x-menu'});
      menu.style.display = 'none';
      const front = addElement(menu, 'div', {tid:'btnOrderNodesFront', ext:{}});
      front.rect = {x:700, y:240, width:80, height:20};
      handlers.set(front, () => {
        canvas.appendChild(drawings.get(a.FCell));
        menu.style.display = 'none';
      });
      const toolbar = control('btnOrderNodes');
      const button = components.get(toolbar.id);
      const buffered = mode === 'opens after buffer' || mode === 'buffer timeout';
      const menuCmp = {el:{dom:menu}, menuClickBuffer:250, lastHide:buffered ? Date.now() + 1000 : 0};
      button.getMenu = () => menuCmp;
      let opens = 0;
      button.showMenu = () => {
        opens += 1;
        if (mode === 'refused after selection') toolbar.remove();
        if (Date.now() - menuCmp.lastHide >= menuCmp.menuClickBuffer && mode === 'opens after buffer')
          menu.style.display = '';
      };
      let polls = 0;
      page.waitForTimeout = async () => {
        polls += 1;
        if (mode === 'opens after buffer' && polls === 1) {
          assert.equal(selections, 0);
          assert.equal(opens, 0);
          menuCmp.lastHide = Date.now() - 250;
        } else if (mode !== 'opens after buffer' && (mode !== 'refused after selection' || polls > 1)) {
          await expireBrowserDeadline();
        }
      };
      const result = await run('layout', {action:'bring_front', node_ids:['a']});
      if (mode === 'opens after buffer') {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
        assert.deepEqual(result.output.draw_order, ['b', 'c', 'a']);
        assert.deepEqual(clicks, ['btnOrderNodesFront']);
        assert.equal(selections, 1);
        assert.equal(opens, 1);
        return;
      }
      const effect = mode !== 'buffer timeout';
      assert.equal(result.status, effect ? 'AMBIGUOUS' : 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.effect_possible, effect);
      assert.equal(result.cleanup_complete, !effect);
      assert.deepEqual(clicks, []);
      assert.equal(graph.getSelectionCells().length, 1);
      assert.equal(graph.getSelectionCells()[0], effect ? a.FCell : b.FCell);
      assert.equal(selections, effect ? 1 : 0);
      assert.equal(opens, effect ? 1 : 0);
      assert.match(result.error.message, mode === 'refused after selection' ? /layout command is unavailable/ : /owned layout menu$/);
    });
  }
});

test('SCNC-39/40 verifies auto-layout against native graph inventory', async () => {
  const {run, control, handlers, a, b} = graphFixture();
  const button = control('btnLayout', {disabled:false});
  handlers.set(button, () => { b.FCell.geometry.x = 2 * a.FCell.geometry.x; });
  const result = await run('layout', {action:'auto_layout'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.positions.find(node => node.node_id === 'b').x, 128);
  assert.equal(result.output.links_preserved, true);
});

test('SCNC-37 reports uncertainty when alignment changes a native link and does not retry', async () => {
  const {run, a, b, left, links, handlers, clicks, menu} = graphFixture();
  handlers.set(left, () => {
    b.FCell.geometry.x = a.FCell.geometry.x;
    links.pop();
    menu.style.display = 'none';
  });
  const result = await run('layout', {action:'align_left', node_ids:['a', 'b']});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(clicks, ['mniVerticalAlignLeft']);
});

for (const mode of ['immediate', 'delayed', 'foreign menu', 'foreign mask', 'selection changed']) {
  test('SCNC-38 reorders the requested node without moving coordinates: ' + mode, async () => {
    const {run, graph, nodes, canvas, document, components, addElement, control, handlers, base, page, clicks, controller} = graphFixture();
    const drawings = new Map(nodes.map(node => [node.FCell, addElement(canvas, 'g')]));
    graph.view = {getState:cell => ({shape:{node:drawings.get(cell)}})};
    const button = control('btnOrderNodes', {disabled:false});
    const menu = addElement(document.body, 'div', {className:'x-menu'});
    menu.rect = {x:700, y:200, width:140, height:160};
    menu.style.display = 'none';
    const behind = mode === 'immediate';
    const action = behind ? 'send_back' : 'bring_front';
    const tid = base + (behind ? ';btnOrderNodesBack' : ';btnOrderNodesFront');
    const item = addElement(menu, 'div', {tid, ext:{disabled:false}});
    item.rect = {x:700, y:210, width:140, height:20};
    const cmp = components.get(button.id);
    cmp.getMenu = () => ({el:{dom:menu}});
    cmp.showMenu = () => { if (behind) menu.style.display = ''; };
    let waited = false;
    page.waitForTimeout = async () => {
      if (behind || waited) return;
      waited = true;
      if (mode === 'foreign menu') addElement(document.body, 'div', {className:'x-menu'});
      else if (mode === 'foreign mask') addElement(document.body, 'div', {className:'x-mask'});
      else if (mode === 'selection changed') controller.FController.FDiagram.SelectItems([nodes[0]]);
      else menu.style.display = '';
    };
    handlers.set(item, () => {
      if (behind) canvas.appendChild(drawings.get(nodes[0].FCell));
      canvas.appendChild(drawings.get(nodes[behind ? 2 : 1].FCell));
      menu.style.display = 'none';
    });
    const result = await run('layout', {action, node_ids:['b']});
    if (mode !== 'immediate' && mode !== 'delayed') {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(waited, true);
      assert.deepEqual(clicks, []);
      return;
    }
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(clicks, [tid]);
    assert.deepEqual(result.output.draw_order, behind ? ['b', 'a', 'c'] : ['a', 'c', 'b']);
    assert.deepEqual(result.output.positions, [{node_id:'b', x:136, y:160}]);
  });
}

test('SCNC-11/12 replaces graph selection and returns command availability from the new selection', async () => {
  const {run, a, graph, control, components, controller} = graphFixture({readOnly:true});
  const setup = control('btnSetup', {disabled:true});
  const diagram = controller.FController.FDiagram;
  const select = diagram.SelectItems;
  diagram.SelectItems = nodes => {
    select(nodes);
    components.get(setup.id).disabled = nodes.length !== 1;
  };
  const pair = await run('view', {action:'select_nodes', node_ids:['a', 'b']}, 'select-pair');
  assert.equal(pair.status, 'SUCCEEDED', JSON.stringify(pair));
  assert.deepEqual(pair.output.selected_node_ids, ['a', 'b']);
  assert.equal(pair.output.commands.btnSetup, 'disabled');
  const single = await run('view', {action:'select_nodes', node_ids:['a']}, 'select-single');
  assert.deepEqual(single.output.selected_node_ids, ['a']);
  assert.equal(single.output.commands.btnSetup, 'available');
  assert.equal(graph.getSelectionCells()[0], a.FCell);
  const clear = await run('view', {action:'select_nodes', node_ids:[]}, 'deselect');
  assert.deepEqual(clear.output.selected_node_ids, []);
  assert.equal(clear.output.commands.btnSetup, 'disabled');
});

function inspectorFixture(options) {
  const studio = graphFixture(options);
  const {control, handlers, form, addElement, base, components, controller} = studio;
  const model = controller.FController;
  const tid = base + ';PropertyInspector';
  const panel = addElement(form, 'div', {tid, ext:{}});
  const tree = addElement(panel, 'div', {tid:tid + ';trpInspector', ext:{}});
  tree.textContent = 'Удалённый калькулятор';
  const stub = addElement(panel, 'div', {tid:tid + ';cntStubView', ext:{}});
  const label = addElement(stub, 'div', {tid:tid + ';lblStubView', ext:{},
    text:'Выделите узел, чтобы посмотреть его свойства'});
  const button = control('btnTogglePropInspector', {disabled:false, pressed:false});
  const toggle = components.get(button.id);
  const showStub = () => {
    panel.style.display = stub.style.display = label.style.display = '';
    tree.style.display = 'none';
  };
  const hide = () => { panel.style.display = tree.style.display = stub.style.display = label.style.display = 'none'; };
  model.FPropertyInspector = {FView:components.get(panel.id)};
  hide();
  handlers.set(button, () => {
    toggle.pressed = !toggle.pressed;
    if (toggle.pressed) showStub();
    else hide();
  });
  return {...studio, model, panel, tree, stub, label, button, toggle, showStub, hide};
}

test('SCNC-18 opens the inspector with the empty-selection stub and a hidden tree', async () => {
  const {run, clicks, base, tree} = inspectorFixture();
  const result = await run('view', {action:'show_inspector'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.inspector, 'no_selected_node');
  assert.deepEqual(result.output.selected_node_ids, []);
  assert.doesNotMatch(JSON.stringify(result), /Удалённый калькулятор/);
  assert.equal(tree.checkVisibility(), false);
  assert.deepEqual(clicks, [base + ';btnTogglePropInspector']);
});

test('SCNC-18 confirms the inspector panel after the toggle changes and keeps repeated toggles idempotent', async () => {
  const {run, clicks, base, page, panel, showStub, hide, button, toggle, handlers} = inspectorFixture();
  let polls = 0;
  handlers.set(button, () => { toggle.pressed = !toggle.pressed; });
  page.waitForTimeout = async () => {
    polls += 1;
    if (toggle.pressed) showStub();
    else hide();
  };
  const show = await run('view', {action:'show_inspector'});
  const inspect = await run('view', {action:'inspect'});
  const showAgain = await run('view', {action:'show_inspector'}, 'inspector-show-again');
  for (const result of [show, inspect, showAgain]) {
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.inspector, 'no_selected_node');
  }
  assert.equal(showAgain.effect_possible, false);
  assert.equal(polls, 1);
  const hidden = await run('view', {action:'hide_inspector'});
  const hideAgain = await run('view', {action:'hide_inspector'}, 'inspector-hide-again');
  for (const result of [hidden, hideAgain]) {
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.inspector, 'closed');
  }
  assert.equal(panel.checkVisibility(), false);
  assert.equal(hideAgain.effect_possible, false);
  assert.equal(polls, 2);
  assert.deepEqual(clicks, Array(2).fill(base + ';btnTogglePropInspector'));
});

test('SCNC-19 reads inspector state across a change of selected node', async () => {
  const {run, model, tree, stub, label, showStub, toggle, a, b, components} = inspectorFixture();
  a.data = {};
  b.data = {};
  toggle.pressed = true;
  showStub();
  stub.style.display = label.style.display = 'none';
  tree.style.display = '';
  model.FDiagram.SelectItems([a], []);
  const root = {data:{text:'Калькулятор', DisplayValue:'a'}};
  components.get(tree.id).getStore = () => ({
    getRoot:() => root, isLoading:() => false, getRange:() => [root], getCount:() => 1,
  });
  model.FPropertyInspector.FModelNode = a.data;
  const inspect = async (id, inspector, selected) => {
    const result = await run('view', {action:'inspect'}, 'inspector-' + id);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.inspector, inspector);
    assert.deepEqual(result.output.selected_node_ids, selected);
  };
  await inspect('first-node', 'node_selected', ['a']);
  model.FDiagram.SelectItems([b], []);
  await inspect('stale-tree', 'selection_unknown', ['b']);
  root.data.DisplayValue = 'b';
  model.FPropertyInspector.FModelNode = b.data;
  await inspect('second-node', 'node_selected', ['b']);
  b.FLocked = true;
  showStub();
  await inspect('locked-node', 'node_locked', ['b']);
  model.FDiagram.SelectItems([], []);
  await inspect('empty-selection', 'no_selected_node', []);
});

test('SCNC-19 waits for the selected node’s property tree after the owned placeholder', async t => {
  for (const [tool, action] of [['view', 'show_inspector'], ['view', 'inspect'], ['inspector', 'read']]) {
    await t.test(action, async () => {
      const {run, a, b, model, tree, stub, label, showStub, toggle, page, clicks, components, addElement} =
        inspectorFixture();
      a.data = {};
      b.data = {};
      model.FDiagram.SelectItems([a], []);
      model.FPropertyInspector.FModelNode = b.data;
      if (action !== 'show_inspector') {
        toggle.pressed = true;
        showStub();
      }
      const root = {data:{text:'Калькулятор', DisplayValue:'b'}};
      const tid = tree.getAttribute('data-tid');
      Object.assign(components.get(tree.id), {getStore:() => ({
        getRoot:() => root, isLoading:() => false, getRange:() => [root], getCount:() => 1,
      })});
      addElement(tree, 'div', {tid:tid + ';headercontainer;text', text:'Свойство'});
      addElement(tree, 'div', {tid:tid + ';headercontainer;DisplayValue', text:'Значение'});
      let polls = 0;
      page.waitForTimeout = async () => {
        if (++polls === 1) {
          tree.style.display = '';
          stub.style.display = label.style.display = 'none';
          model.FPropertyInspector.FModelNode = a.data;
        }
        if (polls === 2) root.data.DisplayValue = 'a';
        assert.ok(polls <= 2);
      };
      const result = await run(tool, tool === 'view' ? {action} : {action, node_id:'a'});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(polls, 2);
      if (tool === 'view') assert.equal(result.output.inspector, 'node_selected');
      else assert.deepEqual(result.output.rows, [{property:'Калькулятор', value:'a', depth:0}]);
      assert.equal(clicks.length, action === 'show_inspector' ? 1 : 0);
    });
  }
});

test('SCNC-19 refuses a closed or foreign inspector and stops waiting when selection changes', async t => {
  for (const mode of ['closed', 'foreign', 'changed selection']) {
    await t.test(mode, async () => {
      const {run, a, b, model, showStub, toggle, document, addElement, page, clicks} = inspectorFixture();
      a.data = {};
      model.FDiagram.SelectItems([a], []);
      if (mode !== 'closed') {
        showStub();
        toggle.pressed = true;
      }
      if (mode === 'foreign') model.FPropertyInspector.FView = {el:{dom:addElement(document.body, 'div')}};
      let polls = 0;
      page.waitForTimeout = async () => {
        polls += 1;
        model.FDiagram.SelectItems([b], []);
        assert.equal(mode, 'changed selection');
        assert.equal(polls, 1);
      };
      const result = await run('inspector', {action:'read', node_id:'a'});
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(polls, mode === 'changed selection' ? 1 : 0);
      assert.deepEqual(clicks, []);
    });
  }
});

test('SCNC-18 refuses a visible inspector that belongs to a different form before any toggle', async () => {
  const {run, model, document, addElement, showStub, toggle, clicks} = inspectorFixture();
  showStub();
  toggle.pressed = true;
  const otherForm = addElement(document.body, 'div');
  model.FPropertyInspector.FView = {el:{dom:addElement(otherForm, 'div')}};
  for (const action of ['inspect', 'show_inspector', 'hide_inspector']) {
    const result = await run('view', {action});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'CANVAS_NODES_PREFLIGHT');
    assert.equal(result.effect_possible, false);
  }
  assert.deepEqual(clicks, []);
});

test('SCNC-07 changes the scale by one native outline step and reads back both slider and graph scale', async () => {
  const {run, graph, base, form, addElement, handlers} = graphFixture();
  const owner = addElement(form, 'div', {tid:base + ';cntDiagram'});
  const outline = addElement(owner, 'div', {className:'bg-workflow-outline-toolbar'});
  let value = 45;
  graph.view = {scale:0.8};
  addElement(outline, 'div', {tid:'cnt;tlb;slider', ext:{getValue:() => value}});
  const plus = addElement(outline, 'div', {
    tid:'cnt;tlb;b-1', ext:{disabled:false}, attrs:{'data-qtip':'Увеличить масштаб'},
  });
  plus.rect = {x:700, y:210, width:140, height:20};
  handlers.set(plus, () => { value += 5; graph.view.scale = 1; });
  const result = await run('viewport', {action:'zoom_in'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.scale, 1);
  assert.equal(result.output.slider, 50);
});

test('SCNC-07 waits for the graph viewport before zooming out', async t => {
  for (const available of [true, false]) {
    await t.test(available ? 'viewport reappears' : 'viewport stays unavailable', async () => {
      const {run, graph, canvas, base, form, addElement, handlers, clicks, page,
        expireBrowserDeadline} = graphFixture();
      const owner = addElement(form, 'div', {tid:base + ';cntDiagram'});
      const outline = addElement(owner, 'div', {className:'bg-workflow-outline-toolbar'});
      let slider = 55;
      graph.view = {scale:1.1};
      addElement(outline, 'div', {tid:'cnt;tlb;slider', ext:{getValue:() => slider}});
      const button = addElement(outline, 'div', {
        tid:'cnt;tlb;b', ext:{disabled:false}, attrs:{'data-qtip':'Уменьшить масштаб'},
      });
      button.rect = {x:700, y:210, width:140, height:20};
      handlers.set(button, () => { slider = 50; graph.view.scale = 1; });

      canvas.style.display = 'none';
      page.waitForTimeout = async () => {
        assert.deepEqual(clicks, []);
        if (available) canvas.style.display = '';
        else await expireBrowserDeadline();
      };

      const result = await run('viewport', {action:'zoom_out'});
      if (available) {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
        assert.deepEqual([result.output.slider, result.output.scale], [50, 1]);
        assert.deepEqual(clicks, ['cnt;tlb;b']);
      } else {
        assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
        assert.equal(result.error.code, 'CANVAS_NODES_PREFLIGHT');
        assert.match(result.error.message, /Timed out waiting for active graph viewport/);
        assert.equal(result.effect_possible, false);
        assert.equal(result.cleanup_complete, true);
        assert.deepEqual(clicks, []);
      }
    });
  }
});

test('SCNC-07 respects outline limits and verifies the initial zoom synchronization', async t => {
  const cases = [
    {action:'zoom_out', slider:0, scale:1, status:'NOT_APPLIED'},
    {action:'zoom_in', slider:100, scale:1, status:'NOT_APPLIED'},
    {action:'zoom_out', slider:10, scale:1, minValue:10, status:'NOT_APPLIED'},
    {action:'zoom_in', slider:90, scale:1, maxValue:90, status:'NOT_APPLIED'},
    {action:'zoom_in', slider:0, scale:1, after:[5, 0.4241], status:'SUCCEEDED'},
    {action:'zoom_in', slider:5, scale:0.4241, after:[10, 0.4665], status:'SUCCEEDED'},
    {action:'zoom_in', slider:5, scale:0.4241, after:[10, 0.4241], status:'AMBIGUOUS'},
    {action:'zoom_out', slider:10, scale:0.4665, after:[5, 0.4241], status:'SUCCEEDED'},
  ];
  for (const {action, slider, scale, minValue, maxValue, after, status} of cases) {
    await t.test([action, slider, scale, after?.[1]].join(' '), async () => {
      const {run, graph, base, form, addElement, handlers, clicks, page, expireBrowserDeadline} = graphFixture();
      const owner = addElement(form, 'div', {tid:base + ';cntDiagram'});
      const outline = addElement(owner, 'div', {className:'bg-workflow-outline-toolbar'});
      let value = slider;
      graph.view = {scale};
      addElement(outline, 'div', {tid:'cnt;tlb;slider', ext:{getValue:() => value, minValue, maxValue}});
      const up = action === 'zoom_in';
      const tid = up ? 'cnt;tlb;b-1' : 'cnt;tlb;b';
      const button = addElement(outline, 'div', {
        tid, ext:{disabled:false}, attrs:{'data-qtip':up ? 'Увеличить масштаб' : 'Уменьшить масштаб'},
      });
      button.rect = {x:700, y:210, width:140, height:20};
      handlers.set(button, () => {
        if (after) [value, graph.view.scale] = after;
      });
      page.waitForTimeout = expireBrowserDeadline;
      const result = await run('viewport', {action});
      assert.equal(result.status, status, JSON.stringify(result));
      assert.equal(result.effect_possible, Boolean(after));
      assert.deepEqual(clicks, after ? [tid] : []);
      if (status === 'SUCCEEDED') assert.deepEqual([result.output.slider, result.output.scale], after);
    });
  }
});

test('SCNC-27 filters the standard component palette and can restore visible rows', async () => {
  const {run, base, form, addElement} = graphFixture();
  const palette = base + ';colVendors_Компоненты';
  const calc = addElement(form, 'div', {tid:palette + '>Обработка>Калькулятор;TreeText', text:'Калькулятор'});
  const sort = addElement(form, 'div', {tid:palette + '>Обработка>Сортировка;TreeText', text:'Сортировка'});
  let value = '';
  addElement(form, 'div', {tid:base + ';txtVendorFilterField', ext:{
    getValue:() => value,
    setValue(next) {
      value = next;
      for (const row of [calc, sort]) row.style.display = row.textContent.toLowerCase().includes(next) ? '' : 'none';
    },
  }});
  const filtered = await run('palette', {action:'filter', query:'куля'}, 'filter-calc');
  assert.equal(filtered.status, 'SUCCEEDED', JSON.stringify(filtered));
  assert.deepEqual(filtered.output.visible_components, ['Калькулятор']);
  const cleared = await run('palette', {action:'clear'}, 'clear-palette');
  assert.equal(cleared.status, 'SUCCEEDED', JSON.stringify(cleared));
  assert.deepEqual(cleared.output.visible_components, ['Калькулятор', 'Сортировка']);
});

function overlayFixture({overlay = true, dismiss = true, empty = true, movable = true, foreign = false,
  changed = false, readOnly = false} = {}) {
  const studio = graphFixture({readOnly});
  const {a, b, controller, graph, canvas, document, addElement, handlers} = studio;
  const diagram = controller.FController.FDiagram;
  diagram.SelectItems([a], []);
  canvas.rect = {x:324, y:100, width:910, height:680};
  const background = addElement(canvas, 'svg', {tid:'DiagramBackground'});
  background.rect = canvas.rect;
  Object.assign(a.FCell, {id:96, movable, geometry:{x:512, y:112, width:56, height:76}});
  const tid = 'MF;TF-1;Graph;a';
  const shape = addElement(canvas, 'g', {tid});
  shape.rect = {x:836, y:212, width:56, height:76};
  const body = addElement(shape, 'rect');
  body.rect = shape.rect;
  const vertex = addElement(canvas, 'g', {tid:tid + ';Vertex'});
  const vertexBody = addElement(vertex, 'rect');
  vertex.rect = vertexBody.rect = shape.rect;
  const vertexCell = {id:105, parent:a.FCell, movable:false};
  const controls = addElement(canvas, 'g', {tid:tid + ';NodesControls'});
  const controlsBody = addElement(controls, 'rect');
  controls.rect = controlsBody.rect = {x:836, y:224, width:56, height:52};
  const controlsCell = {id:97, parent:a.FCell, movable:false};
  const buttons = ['Launch', 'Setting', 'Visualizers', 'Actions', 'Info'].map((name, i) => {
    const button = addElement(canvas, 'image', {tid:tid + ';' + name, ext:{disabled:name === 'Actions'}});
    button.rect = {x:838 + 10 * i, y:i === 4 ? 290 : 244, width:9, height:18};
    return button;
  });
  const removeOverlay = () => {
    for (const element of [vertex, controls, ...buttons]) element.remove();
  };
  if (!overlay) removeOverlay();
  if (foreign) addElement(canvas, 'g', {tid:'MF;TF-1;Graph;b'}).rect = {x:861, y:247, width:6, height:6};
  handlers.set(background, () => {
    diagram.SelectItems([], []);
    if (dismiss) removeOverlay();
    if (changed) b.FCell.geometry.x += 8;
  });
  graph.view = {scale:1, getState:cell => cell === a.FCell ? {shape:{node:shape}} : null};
  graph.isCellMovable = cell => cell.movable === true;
  graph.isCellSelectable = cell => cell === a.FCell;
  graph.getCellAt = (x, y) => {
    const hit = document.elementFromPoint(x + canvas.rect.x, y + canvas.rect.y);
    if (hit === body) return a.FCell;
    if (hit === vertexBody) return vertexCell;
    if (hit === controlsBody || buttons.includes(hit)) return controlsCell;
    return hit === background && empty ? null : b.FCell;
  };
  return {...studio, body, tid, diagram};
}

test('SCNC-36 moves from cell 96 after one background click clears the insertion overlay', async t => {
  for (const [mode, options, succeeds, backgroundClicks] of [
    ['own overlay', {}, true, 1],
    ['open shape', {overlay:false}, true, 0],
    ['overlay stays', {dismiss:false}, false, 1],
    ['no empty point', {empty:false}, false, 0],
    ['immovable node', {overlay:false, movable:false}, false, 0],
    ['foreign node covers a sample', {foreign:true}, false, 0],
    ['graph changes during dismissal', {changed:true}, false, 1],
  ]) await t.test(mode, async () => {
    const {run, a, graph, document, page, body, links, clicks} = overlayFixture(options);
    const originalLink = links[0];
    let pointer, pressedAt;
    let presses = 0, releases = 0;
    page.mouse.move = async (x, y, options) => {
      if (pressedAt) assert.deepEqual({...options}, {steps:12});
      pointer = {x, y};
    };
    page.mouse.down = async () => {
      presses += 1;
      pressedAt = pointer;
      assert.equal(document.elementFromPoint(pointer.x, pointer.y), body);
      assert.equal(graph.getCellAt(pointer.x - 324, pointer.y - 100).id, 96);
      assert.equal(graph.isCellMovable(a.FCell), true);
      assert.deepEqual([...graph.getSelectionCells()], [a.FCell]);
    };
    page.mouse.up = async () => {
      releases += 1;
      a.FCell.geometry.x += pointer.x - pressedAt.x;
      a.FCell.geometry.y += pointer.y - pressedAt.y;
    };
    const result = await run('layout', {action:'move_node', node_ids:['a'], x:528, y:128});
    assert.equal(result.status, succeeds ? 'SUCCEEDED' : 'NOT_APPLIED', JSON.stringify(result));
    assert.deepEqual(clicks, Array(backgroundClicks).fill('DiagramBackground'));
    assert.equal(presses, succeeds ? 1 : 0);
    assert.equal(releases, presses);
    assert.deepEqual([...graph.getSelectionCells()], [a.FCell]);
    assert.deepEqual(links, [originalLink]);
    assert.equal(a.FCell.geometry.x, succeeds ? 528 : 512);
    assert.equal(a.FCell.geometry.y, succeeds ? 128 : 112);
    if (succeeds) {
      assert.equal(result.effect_possible, true);
      assert.equal(result.output.links_preserved, true);
    } else {
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.equal(result.error.code, 'CANVAS_NODES_PREFLIGHT');
      if (options.changed) assert.equal(result.error.message, 'The graph changed before the drag');
      if (options.dismiss === false) assert.equal(result.error.message, 'Timed out waiting for uncovered node body');
    }
  });
});

test('SCNC-36 reports an ambiguous move when dismissal clears selection and restoration fails', async t => {
  for (const [mode, message] of [
    ['selection stays empty', 'The original node selection could not be restored'],
    ['reselection throws', 'Reselection failed'],
  ]) await t.test(mode, async () => {
    const {run, graph, diagram, clicks} = overlayFixture();
    const selectItems = diagram.SelectItems;
    diagram.SelectItems = (items, links) => {
      if (items.length === 0) return selectItems(items, links);
      if (mode === 'reselection throws') throw Error(message);
    };

    const result = await run('layout', {action:'move_node', node_ids:['a'], x:528, y:128});

    assert.deepEqual(clicks, ['DiagramBackground']);
    assert.deepEqual(graph.getSelectionCells(), []);
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.effect_possible, true);
    assert.equal(result.cleanup_complete, false);
    assert.equal(result.error.code, 'CANVAS_NODES_UNCONFIRMED');
    assert.equal(result.error.message, message);
  });
});

test('SCNC-17 inspects buttons before clearing the overlay and opens the owned menu on cell 96', async t => {
  for (const [mode, overlay] of [['own overlay', true], ['open shape', false], ['missing hide', false], ['stuck menu', false]]) {
    await t.test(mode, async () => {
      const {run, a, graph, diagram, controller, document, addElement, handlers, page, clicks, body, expireBrowserDeadline} =
        overlayFixture({overlay, readOnly:true});
      let hides = 0;
      const menu = addElement(document.body, 'div', {tid:'mn', className:'x-menu', ext:{
        hide:mode === 'missing hide' ? undefined : () => {
          hides += 1;
          if (mode !== 'stuck menu') menu.style.display = 'none';
        },
      }});
      menu.rect = {x:700, y:300, width:200, height:140};
      menu.style.display = 'none';
      controller.FController.FNodeContextMenu = {el:{dom:menu}};
      addElement(menu, 'div', {tid:'mn;mniAddSchedulerJobByNode', ext:{disabled:false}}).rect =
        {x:700, y:320, width:200, height:24};
      handlers.set(body, ({button}) => {
        assert.equal(button, 'right');
        diagram.SelectItems([a], []);
        assert.deepEqual(graph.getSelectionCells(), [a.FCell]);
        menu.style.display = '';
      });
      page.keyboard = {press:async () => {}};
      page.waitForTimeout = expireBrowserDeadline;
      const result = await run('commands', {action:'inspect', node_id:'a'});
      if (mode === 'missing hide' || mode === 'stuck menu') {
        assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
        assert.equal(result.effect_possible, true);
        assert.equal(result.cleanup_complete, false);
        assert.match(result.error.message, mode === 'missing hide' ? /cannot be dismissed/ : /closed node context menu/);
        assert.equal(hides, mode === 'missing hide' ? 0 : 1);
        return;
      }
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.deepEqual(clicks, overlay ? ['DiagramBackground', null] : [null]);
      assert.deepEqual(result.output.node_buttons, {
        Setting:overlay ? 'available' : 'unavailable',
        Visualizers:overlay ? 'available' : 'unavailable',
        Actions:overlay ? 'disabled' : 'unavailable',
        Info:overlay ? 'available' : 'unavailable',
      });
      assert.equal(result.output.scheduler, 'available');
      assert.equal(hides, 1);
      assert.equal(menu.checkVisibility(), false);
    });
  }
});

test('SCNC-17 reports ambiguous inspection when a background click clears selection but the body is unconfirmed', async t => {
  for (const [mode, options, message] of [
    ['graph changes during dismissal', {changed:true}, 'The graph changed before opening the menu'],
    ['overlay stays', {dismiss:false}, 'Timed out waiting for uncovered node body'],
  ]) await t.test(mode, async () => {
    const {run, clicks, graph} = overlayFixture({...options, readOnly:true});
    const result = await run('commands', {action:'inspect', node_id:'a'});

    assert.deepEqual(clicks, ['DiagramBackground']);
    assert.deepEqual(graph.getSelectionCells(), []);
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.effect_possible, true);
    assert.equal(result.cleanup_complete, false);
    assert.equal(result.error.code, 'CANVAS_NODES_UNCONFIRMED');
    assert.equal(result.error.message, message);
  });
});

test('SCNC-36 releases the mouse once after pressing and verifies successful drags', async t => {
  for (const failure of [null, 'move', 'up']) await t.test(failure ? failure + ' rejects' : 'drag succeeds', async () => {
    const {run, graph, canvas, a, b, addElement, page, controller} = graphFixture();
    controller.FController.FDiagram.SelectItems([a], []);
    const shape = addElement(canvas, 'g', {tid:'MF;TF-1;Graph;a'});
    const box = {x:20, y:20, width:420, height:420};
    canvas.rect = box;
    shape.rect = {x:140, y:140, width:32, height:32};
    graph.view = {scale:1, getState:cell => cell === a.FCell ? {shape:{node:shape}} : null};
    graph.getCellAt = (x, y) => x === 136 && y === 136 ? a.FCell : null;
    const gestures = [];
    page.mouse.move = async (x, y) => {
      gestures.push([graph.isMouseDown ? 'move' : 'hover', x, y]);
      if (graph.isMouseDown && failure === 'move') throw Error('Drag movement rejected');
    };
    page.mouse.down = async () => {
      gestures.push(['down']);
      graph.isMouseDown = true;
    };
    page.mouse.up = async () => {
      gestures.push(['up']);
      if (failure === 'up') throw Error('Mouse release rejected');
      graph.isMouseDown = false;
      a.FCell.geometry.x = 80;
      a.FCell.geometry.y = 80;
    };
    const result = await run('layout', {action:'move_node', node_ids:['a'], x:77, y:83});
    assert.deepEqual(gestures, [['hover', 156, 156], ['down'], ['move', 172, 172], ['up']]);
    assert.equal(result.status, failure ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.effect_possible, true);
    if (failure) {
      assert.equal(result.error.code, 'CANVAS_NODES_UNCONFIRMED');
      assert.deepEqual(result.output, {});
    } else {
      assert.deepEqual(result.output.positions, [{node_id:'a', x:80, y:80}]);
      assert.equal(result.output.links_preserved, true);
    }
    assert.equal(b.FCell.geometry.x, 136);
  });
});

test('SCNC-36 drags only from a confirmed hit on the selected node body', async t => {
  for (const [mode, succeeds] of [
    ['covered center', true], ['center covered on hover', true],
    ['covered body', false], ['foreign cell', false], ['cell replaced on hover', false],
  ]) await t.test(mode, async () => {
    const {run, graph, canvas, a, b, addElement, document, page, controller} = graphFixture();
    const diagram = controller.FController.FDiagram;
    diagram.SelectItems([a], []);
    canvas.rect = {x:20, y:20, width:420, height:420};
    canvas.scrollLeft = 32;
    canvas.scrollTop = 16;
    const shape = addElement(canvas, 'g', {tid:'MF;TF-1;Graph;a'});
    shape.rect = {x:140, y:140, width:56, height:56};
    const controls = addElement(canvas, 'g', {tid:'NodesControls'});
    controls.rect = mode === 'covered body' ? shape.rect : {x:160, y:160, width:16, height:16};
    if (mode.endsWith('on hover') || mode === 'foreign cell') controls.style.display = 'none';
    graph.view = {scale:2, getState:cell => cell === a.FCell ? {shape:{node:shape}} : null};
    graph.getCellAt = (x, y) => mode === 'foreign cell' || document.elementFromPoint(x - 12, y + 4) === controls
      ? b.FCell : a.FCell;
    let pointer, grabbed;
    let presses = 0, releases = 0;
    page.mouse.move = async (x, y) => {
      pointer = {x, y};
      if (mode === 'center covered on hover') controls.style.display = '';
      if (mode === 'cell replaced on hover') {
        a.FCell = {...a.FCell};
        diagram.SelectItems([a], []);
      }
    };
    page.mouse.down = async () => {
      presses += 1;
      assert.equal(document.elementFromPoint(pointer.x, pointer.y), shape);
      grabbed = pointer;
    };
    page.mouse.up = async () => {
      releases += 1;
      a.FCell.geometry.x += (pointer.x - grabbed.x) / 2;
      a.FCell.geometry.y += (pointer.y - grabbed.y) / 2;
    };
    const result = await run('layout', {action:'move_node', node_ids:['a'], x:77, y:83});
    assert.equal(result.status, succeeds ? 'SUCCEEDED' : 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(presses, succeeds ? 1 : 0);
    assert.equal(releases, succeeds ? 1 : 0);
    assert.equal(a.FCell.geometry.x, succeeds ? 80 : 64);
    assert.equal(a.FCell.geometry.y, succeeds ? 80 : 64);
    assert.equal(b.FCell.geometry.x, 136);
  });
});

test('SCNC-42/44 verifies automatic title on the same node after its rendered TID changes', async () => {
  const {run, a, graph, canvas, document, addElement, components, handlers, controller} = graphFixture();
  const label = a.FLabel;
  label.parent = a;
  label.FCell = {parent:a.FCell};
  const text = addElement(canvas, 'g', {tid:'Graph;a;Label'});
  text.rect = {x:700, y:140, width:140, height:20};
  graph.view = {getState:cell => cell === label.FCell ? {text:{node:text}} : null};
  const menu = addElement(document.body, 'div', {className:'x-menu', ext:{}});
  menu.rect = {x:700, y:210, width:140, height:80};
  menu.style.display = 'none';
  const check = addElement(menu, 'div', {tid:'mn;mniGenerateNodeTitle', ext:{checked:false}});
  check.rect = {x:700, y:220, width:140, height:20};
  components.get(menu.id).hide = () => { menu.style.display = 'none'; };
  handlers.set(text, ({button}) => {
    assert.equal(button, 'right');
    controller.FController.FDiagram.SelectItems([a], []);
    menu.style.display = '';
  });
  handlers.set(check, () => {
    components.get(check.id).checked = true;
    label.FRawValue = 'JS: Score';
    text.setAttribute('data-tid', 'Graph;JS:_Score@0;Label');
    menu.style.display = 'none';
  });
  const result = await run('label', {action:'set_auto', node_id:'a'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.label, 'JS: Score');
  assert.equal(result.output.automatic, true);
  assert.equal(result.output.node_id, 'a');
});

for (const mode of [
  'plain', 'disabled header without confirmation', 'disabled header with confirmation',
  'foreign mask', 'enabled header', 'loading message',
]) {
  test('SCNC-09/10/15 opens and cancels the exact node wizard and verifies the returned graph: ' + mode, async () => {
    const {run, a, graph, base, page, clicks, addWizard, addElement, document, workflow, controller, globals,
      control, handlers, showCloseConfirm, expireBrowserDeadline} = graphFixture();
    const original = controller.FController;
    const setup = control('btnSetup', {disabled:false});
    a.data = {Guid:a.FGuid};
    original.FDiagram.SelectItems([a], []);
    graph.view = {scale:1, translate:{x:0, y:0}};
    page.waitForTimeout = expireBrowserDeadline;
    const wizard = addWizard(base.replace(';ModelForm', ';WizrdMCF'));
    wizard.style.display = 'none';
    const close = addElement(wizard, 'button', {tid:wizard.getAttribute('data-tid') + ';btnClose', ext:{disabled:false}});
    close.rect = {x:700, y:210, width:140, height:20};
    const tree = {ParentNode:workflow, FGuid:a.FGuid, FModelNode:a.data};
    const nativeWizard = Object.assign(new globals.bg.app.WizardTreeNode(), {ParentNode:tree});
    handlers.set(setup, () => {
      wizard.style.display = '';
      if (mode !== 'plain') {
        const header = addElement(wizard, 'div', {
          tid:wizard.getAttribute('data-tid') + ';TuneDataSourceInputPortWizard;colTargetDelete',
          ext:{disabled:mode !== 'enabled header'},
        });
        const mask = addElement(mode === 'foreign mask' ? wizard : header, 'div', {className:'x-mask x-border-box'});
        header._extData = {maskEl:{dom:mask}};
        if (mode === 'loading message') addElement(mask, 'div', {className:'x-mask-msg', text:'Загрузка'});
      }
      controller.Node.data.node = nativeWizard;
      controller.FController = {FModelNode:a.data, FView:{el:{dom:wizard}}};
    });
    const returnToGraph = () => {
      wizard.remove();
      controller.Node.data.node = workflow;
      controller.FController = original;
    };
    handlers.set(close, () => {
      if (mode === 'disabled header without confirmation') return returnToGraph();
      const {mask, dialog, yesButton} = showCloseConfirm(wizard);
      yesButton.rect = {x:700, y:240, width:140, height:20};
      handlers.set(yesButton, () => {
        mask.remove();
        dialog.remove();
        returnToGraph();
      });
    });
    assert.ok(page.mouse && document.body.contains(wizard));
    const result = await run('setup', {action:'inspect_cancel', node_id:'a'});
    if (['foreign mask', 'enabled header', 'loading message'].includes(mode)) {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.deepEqual(clicks, [base + ';btnSetup']);
      return;
    }
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.cancelled, true);
    assert.equal(result.output.package_saved, false);
    assert.deepEqual(clicks, [
      base + ';btnSetup', close.getAttribute('data-tid'),
      ...(mode === 'disabled header without confirmation' ? [] : ['msgbox;tlb;yes']),
    ]);
  });
}

test('SCNC-43/51 cancels inline title input without writing it to the node', async () => {
  const {run, a, graph, canvas, document, addElement, page} = graphFixture();
  const label = a.FLabel;
  label.parent = a;
  label.FCell = {parent:a.FCell};
  const text = addElement(canvas, 'g', {tid:'Graph;a;Label'});
  text.rect = {x:700, y:140, width:140, height:20};
  graph.view = {getState:cell => cell === label.FCell ? {text:{node:text}} : null};
  const keys = [];
  let editor;
  graph.cellEditor = {getEditingCell:() => editor?.isConnected ? label.FCell : null};
  page.mouse.dblclick = async () => {
    editor = addElement(canvas, 'textarea', {className:'mxCellEditor', attrs:{maxlength:'5000'}});
    editor.value = label.FRawValue;
    graph.cellEditor.textarea = editor;
    document.activeElement = editor;
  };
  page.keyboard = {
    insertText:async value => { editor.value = value; },
    press:async key => {
      keys.push(key);
      if (key === 'Escape') editor.remove();
    },
  };
  const draft = 'А'.repeat(4999) + '😀';
  const result = await run('label_edit', {action:'cancel', node_id:'a', text:draft});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.label, 'a');
  assert.equal(editor.value.length, 4999);
  assert.deepEqual(keys, ['ControlOrMeta+A', 'Escape']);
  assert.equal(a.FLabel.FRawValue, 'a');
});

test('SCNC-06 clamps canvas scroll to its actual range after a pan', async () => {
  const {run, graph, canvas, clicks} = graphFixture({readOnly:true});
  graph.view = {scale:1};
  const result = await run('viewport', {action:'pan', delta_x:1200, delta_y:-200});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.scroll_x, 800);
  assert.equal(result.output.scroll_y, 0);
  assert.equal(canvas.scrollLeft, 800);
  assert.deepEqual(clicks, []);
});

test('SCNC-03/52 refuses a native graph mutation when the package is read-only or the node is running', async () => {
  const locked = graphFixture();
  locked.a.FRunning = true;
  const outcome = await locked.run('layout', {action:'align_left', node_ids:['a', 'b']});
  assert.equal(outcome.status, 'NOT_APPLIED');
  assert.equal(outcome.effect_possible, false);
  assert.deepEqual(locked.clicks, []);
  const readOnly = graphFixture({readOnly:true});
  await assert.rejects(readOnly.run('layout', {action:'auto_layout'}), /writable prepared/);
  assert.deepEqual(readOnly.clicks, []);
});

test('SCNC-37 aligns horizontal centers with different node heights and keeps connections', async () => {
  const {run, a, b, left, handlers, menu, base} = graphFixture();
  const geometry = b.FCell.geometry;
  geometry.height = 32;
  left.setAttribute('data-tid', base + ';mniHorizontalAlignCenter');
  handlers.set(left, () => {
    geometry.y = a.FCell.geometry.y + 16;
    menu.style.display = 'none';
  });
  const result = await run('layout', {action:'align_middle', node_ids:['a', 'b']});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.positions, [{node_id:'a', x:64, y:64}, {node_id:'b', x:136, y:80}]);
  assert.equal(result.output.links_preserved, true);
});

test('SCNC-22/24 waits for the selected node to own the inspector and returns its rows and columns', async () => {
  const {run, a, b, model, tree, stub, label, showStub, toggle, addElement, components, page} = inspectorFixture({readOnly:true});
  toggle.pressed = true;
  showStub();
  stub.style.display = label.style.display = 'none';
  tree.style.display = '';
  a.data = {};
  b.data = {};
  model.FDiagram.SelectItems([b], []);
  model.FPropertyInspector.FModelNode = a.data;
  const root = {data:{text:'Калькулятор', DisplayValue:'a', node:{}}};
  const locale = {data:{text:'Локаль', DisplayValue:'Russian (Russia)'}, parentNode:root};
  let loading = true;
  const store = {
    isLoading:() => loading, getRange:() => [root, locale], getCount:() => 2,
  };
  const tid = tree.getAttribute('data-tid');
  Object.assign(components.get(tree.id), {getStore:() => store, getRootNode:() => root});
  addElement(tree, 'div', {tid:tid + ';headercontainer;text', text:'Свойство'});
  addElement(tree, 'div', {tid:tid + ';headercontainer;DisplayValue', text:'Значение'});
  let polls = 0;
  page.waitForTimeout = async () => {
    if (++polls === 1) model.FPropertyInspector.FModelNode = b.data;
    if (polls === 2) {
      loading = false;
      root.data.DisplayValue = 'b';
    }
  };
  const result = await run('inspector', {action:'read', node_id:'b'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(polls, 2);
  assert.deepEqual(result.output.columns, ['Свойство', 'Значение']);
  assert.deepEqual(result.output.rows, [
    {property:'Калькулятор', value:'b', depth:0},
    {property:'Локаль', value:'Russian (Russia)', depth:1},
  ]);
});

for (const [action, source, unexpectedMessage, lock] of [
  ['delete', 'toolbar', 'Узлы: 3'], ['delete', 'toolbar', 'Узлы: 2 • Связи: 1'],
  ['cancel', 'toolbar'], ['delete', 'toolbar'], ['cancel', 'keyboard'], ['cancel', 'foreign focus'],
  ['cancel', 'disabled keyboard command'], ['cancel', 'selection changed before Delete'],
  ['cancel', 'toolbar', null, 'owned form lock'], ['delete', 'toolbar', null, 'owned form lock'],
  ['delete', 'toolbar', null, 'foreign form lock'], ['delete', 'toolbar', null, 'mask message on form'],
  ['delete', 'toolbar', null, 'foreign x-mask'], ['delete', 'toolbar', null, 'form lock without confirmation'],
  ['delete', 'toolbar', null, 'foreign dialog'],
]) {
  test('SCNC-69/70 handles the exact group confirmation for ' + action + ' via ' + source +
    (unexpectedMessage || lock ? ' with ' + (unexpectedMessage ?? lock) : ''), async () => {
    const {run, a, b, controller, graph, control, document, addElement, handlers, clicks, base, links, canvas, form, page, expireBrowserDeadline} = graphFixture();
    const c = controller.FController.FDiagram.FNodes.FCollection[2];
    controller.FController.FDiagram.SelectItems([a, c]);
    const button = source === 'toolbar' ? control('btnRemoveSelected') : addElement(
      addElement(form, 'div', {tid:base + ';tlbModel'}), 'a', {
        tid:base + ';btnRemoveSelected', className:'x-btn x-toolbar-item',
        attrs:{'data-qtip':'Удалить выбранное... (Delete)'}, ext:{disabled:source === 'disabled keyboard command'},
      },
    );
    let keys = 0;
    if (source !== 'toolbar') {
      button.style.display = 'none';
      document.activeElement = source === 'foreign focus' ? addElement(form, 'input') : canvas;
      if (source === 'selection changed before Delete') {
        let reads = 0;
        graph.getSelectionCells = () => ++reads === 1 ? [a.FCell, c.FCell] : [b.FCell, c.FCell];
      }
      page.keyboard = {press:async key => {
        assert.equal(key, 'Delete');
        keys += 1;
        handlers.get(button)();
      }};
    }
    const dialog = addElement(document.body, 'div', {className:'x-message-box', ext:{getTitle:() => 'Loginom 7.4.2'}});
    dialog.style.display = 'none';
    const text = 'Удалить выделенные объекты?• ' + (unexpectedMessage ?? 'Узлы: 2');
    const content = addElement(dialog, 'div', {tid:'msgbox;cnt;cnt', text:text + '0%0%'});
    addElement(content, 'div', {tid:'msgbox;cnt;cnt;cmp', text});
    addElement(content, 'div', {text:'0%0%'}).style.display = 'none';
    const yes = addElement(dialog, 'button', {tid:'msgbox;tlb;yes', ext:{}, text:'Удалить'});
    const no = addElement(dialog, 'button', {tid:'msgbox;tlb;no', ext:{}, text:'Нет'});
    yes.rect = {x:700, y:200, width:50, height:20};
    no.rect = {x:765, y:200, width:50, height:20};
    const clearConfirmation = () => {
      dialog.remove();
      form.classList.remove('bg-mask-message');
    };
    if (lock) page.waitForTimeout = async () => {
      if (dialog.isConnected) await expireBrowserDeadline();
    };
    if (lock === 'form lock without confirmation') form.classList.add('bg-mask-message');
    handlers.set(button, () => {
      dialog.style.display = '';
      if (lock) form.classList.add('bg-mask-message');
      if (lock === 'foreign form lock') addElement(form, 'div', {className:'bg-mask-message'});
      if (lock === 'mask message on form') form.classList.add('x-mask-msg');
      if (lock === 'foreign x-mask') addElement(form, 'div', {className:'x-mask'});
      if (lock === 'foreign dialog') addElement(document.body, 'div', {className:'x-message-box'});
    });
    handlers.set(yes, () => {
      assert.equal(action, 'delete');
      const diagram = controller.FController.FDiagram;
      diagram.FNodes.FCollection = [b];
      diagram.FLinks.FCollection.length = 0;
      diagram.SelectItems([]);
      clearConfirmation();
    });
    handlers.set(no, clearConfirmation);
    const result = await run('delete_selection', {action, node_ids:['a', 'c']});
    if (lock === 'form lock without confirmation') {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.effect_possible, false);
      assert.deepEqual(clicks, []);
      return;
    }
    if (unexpectedMessage || lock && lock !== 'owned form lock') {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual(clicks, [base + ';btnRemoveSelected']);
      assert.deepEqual(graph.getSelectionCells(), [a.FCell, c.FCell]);
      return;
    }
    if (source !== 'toolbar' && source !== 'keyboard') {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.effect_possible, false);
      assert.equal(keys, 0);
      assert.deepEqual(clicks, []);
      return;
    }
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    const deleting = action === 'delete';
    assert.deepEqual(result.output.deleted_node_ids, deleting ? ['a', 'c'] : []);
    assert.deepEqual(result.output.removed_incident_link_ids, deleting ? ['ab'] : []);
    assert.equal(keys, source === 'keyboard' ? 1 : 0);
    assert.deepEqual(clicks, [
      ...(source === 'toolbar' ? [base + ';btnRemoveSelected'] : []),
      deleting ? 'msgbox;tlb;yes' : 'msgbox;tlb;no',
    ]);
    assert.deepEqual(graph.getSelectionCells(), deleting ? [] : [a.FCell, c.FCell]);
    if (!deleting) assert.equal(links[0].FTargetPort.parent, b);
  });
}

for (const [action, mode, initial, text, delay] of [
  ['cancel', 'unnamed link', '', undefined, 1],
  ['cancel', 'unexpected label on cancel', '', undefined, 1],
  ['cancel', 'existing label', 'Existing label', undefined, 1],
  ['cancel', 'applied label covering the link midpoint', '', undefined, 1],
  ['apply', 'clear label', 'Existing label', '', 2],
  ['apply', 'wrapped SVG text', 'Existing label', 'Выходной набор данных', 2],
  ['apply', 'mxGraph foreignObject', 'Existing label', 'New label', 2],
  ['cancel', 'mxGraph foreignObject with zero bounds', 'Existing label', undefined, 1],
  ['apply', 'clear mxGraph foreignObject label', 'Existing label', '', 2],
  ['apply', 'hidden mxGraph foreignObject', 'Existing label', 'New label', 1],
  ['cancel', 'missing selection', '', undefined, Infinity],
  ['apply', 'foreign selection on settle', 'Existing label', 'New label', 1],
  ['apply', 'missing SVG text', 'Existing label', 'New label', 1],
  ['apply', 'foreign label cell', 'Existing label', 'New label', 1],
  ['apply', 'stale SVG text', 'Existing label', '', 1],
]) {
  test('SCNC-53 verifies the exact link label after editing: ' + mode, async () => {
    const {run, graph, links, canvas, document, addElement, page, base, expireBrowserDeadline} = graphFixture();
    const link = links[0];
    const source = link.FSourcePort.FCell = {};
    const target = link.FTargetPort.FCell = {};
    const cell = link.FCell = {edge:true, source, target};
    const labelCell = {parent:cell};
    cell.children = [labelCell];
    const link_tid = base.replace(';ModelForm', '') + ';Graph;a|Output_Data-0|b|Input_Data-0';
    const edge = addElement(canvas, 'g', {tid:link_tid});
    const path = addElement(edge, 'path');
    path.rect = {x:700, y:200, width:100, height:20};
    path.getTotalLength = () => 100;
    path.getPointAtLength = x => ({x, y:10});
    path.getScreenCTM = () => ({a:1, b:0, c:0, d:1, e:700, f:200});
    let caption = null;
    const setCaption = value => {
      link.FLabel = value ? {FCell:labelCell, FRawValue:value} : null;
      if (!value) {
        caption?.remove();
        caption = null;
        return;
      }
      caption?.remove();
      caption = addElement(canvas, 'g');
      if (mode.includes('foreignObject')) {
        caption.setAttribute('data-tid', link_tid + ';LinkLabel;Label');
        const group = addElement(caption, 'g');
        const foreignObject = addElement(group, 'foreignObject');
        const div = addElement(foreignObject, 'div', {text:value});
        caption.textContent = value;
        if (mode.endsWith('zero bounds')) {
          foreignObject.rect = {x:0, y:0, width:0, height:0};
          foreignObject.style.overflow = 'visible';
        }
        if (mode.startsWith('hidden')) {
          foreignObject.style.visibility = 'hidden';
          div.style.visibility = 'hidden';
        }
        // The shared fixture only matches compound selectors. Support descendants on this SVG group.
        const query = caption.querySelectorAll.bind(caption);
        caption.querySelectorAll = selector => [...new Set(selector.split(',').flatMap(part => {
          const [ancestor, descendant] = part.trim().split(/\s+/);
          const matches = query(ancestor);
          return descendant ? matches.flatMap(el => el.querySelectorAll(descendant)) : matches;
        }))];
        return;
      }
      const svgText = addElement(caption, 'text', {text:value});
      if (mode === 'applied label covering the link midpoint' && value === 'New label')
        caption.rect = svgText.rect = {x:740, y:200, width:20, height:20};
      caption.textContent = value;
      if (mode === 'wrapped SVG text' && value === text) {
        addElement(svgText, 'tspan', {text:'Выходной'});
        addElement(svgText, 'tspan', {text:'набор данных'});
        svgText.textContent = 'Выходнойнабор данных';
        caption.textContent = svgText.textContent;
      }
    };
    setCaption(initial);
    graph.view = {getState:owner => {
      if (owner === cell) return {shape:{node:edge}};
      if (owner === labelCell && caption) return {text:{node:caption}};
      return null;
    }};
    let selected = [];
    graph.getSelectionCells = () => selected;
    graph.getSelectionCell = () => selected[0];
    page.mouse.click = async (x, y) => {
      assert.equal(document.elementFromPoint(x, y), path);
    };
    let waits = 0;
    page.waitForTimeout = async () => {
      if (++waits === delay) selected = [cell];
      if (!Number.isFinite(delay)) await expireBrowserDeadline();
    };
    let editor;
    graph.cellEditor = {};
    graph.isEditing = () => Boolean(editor?.isConnected);
    page.keyboard = {
      insertText:async value => { editor.value = value; },
      press:async key => {
        if (key === 'F2') {
          if (!link.FLabel) setCaption('Выходной набор данных');
          editor = addElement(canvas, 'textarea', {className:'mxCellEditor'});
          editor.value = link.FLabel.FRawValue;
          document.activeElement = editor;
          Object.assign(graph.cellEditor, {editingCell:labelCell, textarea:editor});
        } else if (key === 'Backspace') editor.value = '';
        else if (key === 'Escape' || key === 'Enter') {
          if (mode === 'stale SVG text') link.FLabel = null;
          else setCaption(mode === 'unexpected label on cancel' ? 'Выходной набор данных' : editor.value);
          if (mode === 'missing SVG text') caption.remove();
          if (mode === 'foreign label cell') link.FLabel.FCell = {parent:{}};
          editor.remove();
          document.activeElement = document.body;
          selected = mode === 'foreign selection on settle' ? [{}] : [];
        } else assert.equal(key, 'ControlOrMeta+A');
      },
    };
    if (mode === 'applied label covering the link midpoint') {
      const applied = await run('link_label', {action:'apply', link_tid, text:'New label'});
      assert.equal(applied.status, 'SUCCEEDED', JSON.stringify(applied));
      assert.equal(applied.output.label, 'New label');
      assert.ok(caption.contains(document.elementFromPoint(750, 210)));
      waits = 0;
    }
    const before = link.FLabel?.FRawValue ?? '';
    const result = await run('link_label', {action, link_tid, ...(action === 'apply' ? {text} : {})});
    if (mode === 'hidden mxGraph foreignObject') {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.effect_possible, false);
      assert.match(result.error.message, /The rendered text does not match the model label/);
      return;
    }
    if (!Number.isFinite(delay)) {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.match(result.error.message, /Timed out waiting for selected connection/);
      assert.equal(editor, undefined);
      return;
    }
    const expectedError = {
      'foreign selection on settle':/The selected link changed/,
      'missing SVG text':/rendered text.*does not match/,
      'foreign label cell':/model label.*does not belong/,
      'stale SVG text':/rendered text.*does not match/,
      'unexpected label on cancel':/did not preserve the original link label/,
    }[mode];
    if (expectedError) {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
      assert.match(result.error.message, expectedError);
      return;
    }
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.effect_possible, true);
    assert.equal(waits, delay);
    assert.equal(result.output.editor_value, before || 'Выходной набор данных');
    assert.equal(result.output.label, action === 'apply' ? text : before);
    assert.equal(link.FLabel?.FRawValue ?? '', result.output.label);
    assert.deepEqual(graph.getSelectionCells(), []);
    assert.equal(result.output.links_preserved, true);
    assert.equal(graph.isEditing(), false);
  });
}

test('SCNC-26 expands the exact Quick Access branch and reads its visible rows', async () => {
  const {run, base, form, addElement, handlers} = graphFixture();
  const tid = base + ';colVendors_Компоненты>Быстрый_доступ';
  let expanded = false;
  const record = {childNodes:[{}], isLoaded:() => true, isExpanded:() => expanded};
  const viewId = 'quick-access-treeview';
  const table = addElement(form, 'table', {attrs:{'data-boundview':viewId}, ext:{id:viewId, getRecord:() => record}});
  const branch = addElement(table, 'tr');
  const expander = addElement(branch, 'div', {tid:tid + ';TreeExpander'});
  expander.rect = {x:700, y:210, width:25, height:20};
  addElement(branch, 'div', {tid:tid + ';TreeText', text:'Быстрый доступ'});
  const component = addElement(form, 'div', {tid:tid + '>Сортировка;TreeText', text:'Сортировка'});
  component.style.display = 'none';
  handlers.set(expander, () => {
    expanded = true;
    component.style.display = '';
  });
  const result = await run('quick_access', {action:'expand'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.expanded, true);
  assert.deepEqual(result.output.components, [{path:'Быстрый_доступ>Сортировка', label:'Сортировка'}]);
});

for (const action of ['expand', 'collapse']) {
  for (const [phase, timeout] of [['before', false], ['after', false], ['before', true], ['after', true]]) {
    test(`SCNC-26 ${action} ${timeout ? 'times out on' : 'waits for'} animation ${phase} the click`, async () => {
      const {run, base, form, addElement, handlers, clicks, page, expireBrowserDeadline} = graphFixture();
      const tid = base + ';colVendors_Компоненты>Быстрый_доступ';
      const expected = action === 'expand';
      let expanded = !expected;
      const record = {isExpanded:() => expanded, isExpandingOrCollapsing:phase === 'before'};
      const viewId = 'quick-access-treeview';
      const table = addElement(form, 'table', {attrs:{'data-boundview':viewId}, ext:{id:viewId, getRecord:() => record}});
      const branch = addElement(table, 'tr');
      const expander = addElement(branch, 'div', {tid:tid + ';TreeExpander'});
      expander.rect = {x:700, y:210, width:25, height:20};
      addElement(branch, 'div', {tid:tid + ';TreeText'});
      let clickedWhileAnimating = false;
      handlers.set(expander, () => {
        clickedWhileAnimating = record.isExpandingOrCollapsing;
        if (clickedWhileAnimating) return;
        expanded = expected;
        record.isExpandingOrCollapsing = phase === 'after';
      });
      let waits = 0;
      page.waitForTimeout = async () => {
        waits += 1;
        if (timeout) await expireBrowserDeadline();
        else if (waits === 2) record.isExpandingOrCollapsing = false;
        else if (waits > 2) await expireBrowserDeadline();
      };

      const result = await run('quick_access', {action});
      const effectPossible = !timeout || phase === 'after';
      assert.equal(result.status, timeout ? (effectPossible ? 'AMBIGUOUS' : 'NOT_APPLIED') : 'SUCCEEDED',
        JSON.stringify(result));
      assert.equal(result.effect_possible, effectPossible);
      assert.deepEqual(clicks, effectPossible ? [tid + ';TreeExpander'] : []);
      assert.equal(clickedWhileAnimating, false);
      if (timeout) {
        assert.equal(result.cleanup_complete, !effectPossible);
        assert.match(result.error.message, /Timed out waiting for/);
      } else {
        assert.equal(waits, 2);
        assert.equal(record.isExpandingOrCollapsing, false);
        assert.equal(result.output.expanded, expected);
      }
    });
  }
}

test('SCNC-26 reports missing Quick Access without waiting or clicking', async () => {
  const {run, clicks, page, expireBrowserDeadline} = graphFixture();
  let waited = false;
  page.waitForTimeout = async () => {
    waited = true;
    await expireBrowserDeadline();
  };
  const result = await run('quick_access', {action:'expand'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.match(result.error.message, /Quick Access or the requested palette component is unavailable/);
  assert.equal(waited, false);
  assert.deepEqual(clicks, []);
});


test('SCNC-55 reads exact connected port labels and preserves a whitespace-only model value', async () => {
  const {run, a, b, graph, links, canvas, addElement, base} = graphFixture({readOnly:true});
  const shapes = new Map();
  for (const node of [a, b]) shapes.set(node.FCell, addElement(canvas, 'g', {tid:base + ';Graph;' + node.FGuid}));
  const ports = [links[0].FSourcePort, links[0].FTargetPort];
  for (const [port, type, suffix, name] of [[ports[0], 1, 'Output_Data-0', '   '], [ports[1], 0, 'Input_Data-0', 'DataSource']]) {
    const node = port.parent;
    Object.assign(port, {FType:type, FSubType:1, FCell:{parent:node.FCell}, data:{}, FDisplayName:name});
    node.FPorts = [{FCollection:[port]}];
    shapes.set(port.FCell, addElement(canvas, 'g', {tid:base + ';Graph;' + node.FGuid + ';' + suffix}));
  }
  graph.view = {getState:cell => ({shape:{node:shapes.get(cell)}})};
  const result = await run('port_label', {action:'inspect', node_id:'a', port:'Output_Data-0'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.label, '   ');
  assert.deepEqual(result.output.connected, [{link_id:'ab', node_id:'b', port_id:'in-b', label:'DataSource'}]);
});


test('SCNC-54/55 inspects a redrawn port only through its exact prepared identity', async t => {
  for (const mode of ['redrawn', 'stale drawing', 'stale drawing with foreign hit', 'different TID', 'claimed TID', 'different cell', 'different data', 'other preparation']) {
    await t.test(mode, async () => {
      const {run, a, graph, links, canvas, addElement, base, prep, prepReceipt, clicks} = graphFixture();
      const nodeTid = base + ';Graph;a';
      const tid = nodeTid + ';Output_Data-0';
      const owner = addElement(canvas, 'g', {tid:nodeTid});
      const original = addElement(canvas, 'g', {tid});
      const port = links.pop().FSourcePort;
      Object.assign(port, {FType:1, FSubType:1, FCell:{parent:a.FCell}, data:{}, FDisplayName:'Выход'});
      a.FPorts = [{FCollection:[port]}];
      const identities = new WeakMap([[port, {
        graph, node:a, cell:port.FCell, guid:port.FGuid, data:port.data, nodeTid, type:1, subtype:1, tid,
      }]]);
      if (mode === 'other preparation') {
        prep.receipts.set('other-preparation', {...prepReceipt, nodeTargetPortIdentities:identities});
      } else {
        prepReceipt.nodeTargetPortIdentities = identities;
      }
      if (mode === 'redrawn') original.remove();
      canvas.rect = {x:300, y:100, width:800, height:600};
      const redrawn = addElement(canvas, 'g', {tid:mode === 'different TID' ? nodeTid + ';Output_Data-1' : null});
      redrawn.rect = {x:700, y:210, width:30, height:20};
      graph.getCellAt = (x, y) => x === 415 && y === 120 && mode !== 'stale drawing with foreign hit' ? port.FCell : null;
      const claimed = mode === 'claimed TID' ? original : null;
      const impostor = {...port, FGuid:'other', FCell:{parent:a.FCell}};
      if (claimed) a.FPorts[0].FCollection.push(impostor);
      if (mode === 'different cell') port.FCell = {parent:a.FCell};
      if (mode === 'different data') port.data = {};
      port.FDisplayName = 'Продажи';
      const shapes = new Map([[a.FCell, owner], [port.FCell, redrawn], [impostor.FCell, claimed]]);
      graph.view = {getState:cell => ({shape:{node:shapes.get(cell)}})};
      const result = await run('port_label', {action:'inspect', node_id:'a', port:'Output_Data-0'});
      const expected = mode === 'redrawn' || mode === 'stale drawing';
      assert.equal(result.status, expected ? 'SUCCEEDED' : 'NOT_APPLIED', JSON.stringify(result));
      if (expected) {
        assert.equal(result.output.port_id, port.FGuid);
        assert.equal(result.output.label, 'Продажи');
      }
      assert.deepEqual(clicks, []);
    });
  }
});

test('SCNC-56 leaves cut nodes in place and moves a linked pair within a graph at both limits', async () => {
  const {run, a, b, graph, nodes, links, addNode, addLink, control, handlers, controller, globals, workspaceContext} = graphFixture();
  const model = controller.FController;
  model.FWorkFlow = {};
  while (nodes.length < 200) addNode('existing-' + nodes.length, 8 * nodes.length);
  while (links.length < 400) {
    const index = links.length;
    addLink('existing-' + index, nodes[2 + index % 196], nodes[3 + index % 196]);
  }
  for (const endpoint of [links[0].FSourcePort, links[0].FTargetPort]) endpoint.FPortIndex = 0;
  for (const node of [a, b]) {
    node.data = {};
    node.GetData = () => node.data;
  }
  const diagram = model.FDiagram;
  diagram.SelectItems([a, b], []);
  let buffer;
  globals.bg.app.ModelNodesClipboard = {
    IsPastable:() => Boolean(buffer),
    GetBuffer() {
      const current = buffer;
      if (buffer?.Cut) buffer = null;
      return current;
    },
    SetBuffer:value => { buffer = value; },
  };
  const cut = control('btnCut');
  const paste = control('btnPaste');
  handlers.set(cut, () => {
    buffer = {WorkFlow:model.FWorkFlow, Cut:true, Nodes:[a.data, b.data], Annotations:[]};
  });
  handlers.set(paste, () => {
    assert.equal(buffer.Cut, true);
    buffer = null;
    a.FCell.geometry.x += 32;
    b.FCell.geometry.x += 32;
  });
  const armed = await run('clipboard', {action:'cut', node_ids:['a', 'b']}, 'explicit-cut');
  assert.equal(armed.status, 'SUCCEEDED', JSON.stringify(armed));
  assert.equal(a.FCell.geometry.x, 64);
  const {workflow_id} = workspaceContext.studioWorkspace.metadata.workflowRef;
  const pasted = await run('clipboard', {
    action:'paste', node_ids:['a', 'b'], source_workflow_id:workflow_id, clipboard_operation_id:'explicit-cut',
  });
  assert.equal(pasted.status, 'SUCCEEDED', JSON.stringify(pasted));
  assert.deepEqual(pasted.output.pasted_node_ids, ['a', 'b']);
  assert.equal(buffer, null);
  assert.equal(a.FCell.geometry.x, 96);
  assert.deepEqual(graph.getSelectionCells(), [a.FCell, b.FCell]);
  assert.equal(nodes.length, 200);
  assert.equal(links.length, 400);
});


for (const cut of [false, true]) for (const [nodeCount, linkCount, accepted] of [
  [198, 399, true], [199, 399, false], [198, 400, false],
]) test(`SCNC-60/64 ${cut ? 'Cut' : 'Copy'} to a graph with ${nodeCount} nodes and ${linkCount} links`, async () => {
  const studio = graphFixture();
  const {run, a, b, controller, graph, links, globals, workspaceContext, prep, prepReceipt, tab, main,
    document, addElement, handlers, clicks} = studio;
  const {metadata} = workspaceContext.studioWorkspace;
  const sourceID = metadata.workflowRef.workflow_id;
  const source = controller.FController;
  source.FWorkFlow = {};
  source.FDiagram.SelectItems([a, b], []);
  for (const node of [a, b]) node.GetData = () => node.data ??= {};
  for (const endpoint of [links[0].FSourcePort, links[0].FTargetPort]) endpoint.FPortIndex = 0;
  let buffer;
  globals.bg.app.ModelNodesClipboard = {
    IsPastable:() => Boolean(buffer),
    GetBuffer() {
      const current = buffer;
      if (buffer?.Cut) buffer = null;
      return current;
    },
    SetBuffer:value => { buffer = value; },
  };
  handlers.set(studio.control(cut ? 'btnCut' : 'btnCopy'), () => {
    buffer = {WorkFlow:source.FWorkFlow, Cut:cut, Nodes:[a.GetData(), b.GetData()], Annotations:[]};
  });
  const staged = await run('clipboard', {action:cut ? 'cut' : 'copy', node_ids:['a', 'b']}, 'stage-pair');
  assert.equal(staged.status, 'SUCCEEDED', JSON.stringify(staged));

  const {app} = globals.bg;
  const pkg = Object.assign(new app.PackageTreeNode(), {ReadOnly:false, PackageFileName:'/destination.lgp'});
  const workflow = Object.assign(new app.WorkFlowTreeNode(), {ParentNode:pkg});
  const destTab = addElement(document.body, 'div', {tid:'destination-tab', className:'x-tab x-tab-active'});
  tab.className = 'x-tab';
  studio.form.style.display = 'none';
  const base = 'Destination;ModelForm';
  const form = addElement(document.body, 'div', {tid:base});
  const canvas = addElement(form, 'div', {tid:base + ';cmpDiagram'});
  addElement(form, 'button', {tid:base + ';btnWorkFlow', ext:{pressed:true}});
  const paste = addElement(form, 'button', {tid:base + ';btnPaste', ext:{disabled:false}});
  paste.rect = {x:700, y:200, width:50, height:20};
  let selection = [];
  const target = Object.assign(new app.ModelForm(), {
    FView:{el:{dom:form}}, FWorkFlow:{},
    FDiagram:{FmxGraph:{container:canvas, getSelectionCells:() => selection},
      FNodes:{FCollection:[]}, FLinks:{FCollection:[]}, FAnnotation:{FCollection:[]}},
  });
  const destNodes = target.FDiagram.FNodes.FCollection;
  const destLinks = target.FDiagram.FLinks.FCollection;
  for (let i = 0; i < nodeCount; i++) {
    destNodes.push({FGuid:'dest-' + i, FCell:{geometry:{x:8 * i, y:64, width:64, height:64}}});
  }
  for (let i = 0; i < linkCount; i++) {
    destLinks.push({FGuid:'dest-link-' + i,
      FSourcePort:{parent:destNodes[i % (nodeCount - 1)], FGuid:'dest-out-' + i},
      FTargetPort:{parent:destNodes[1 + i % (nodeCount - 1)], FGuid:'dest-in-' + i}});
  }
  const destCard = {Controller:{Node:{data:{node:workflow}}, FController:target}, tab:{el:{dom:destTab}}};
  main.Items.Workspace.getActiveTab = () => destCard;
  const ref = Object.assign(metadata.workflowRef, {
    workflow_id:'destination-flow', prefix:'Destination', tab_tid:'destination-tab',
  });
  metadata.workspacePreparation = {
    operation_id:'dest-preparation',
    state:{...metadata.workspacePreparation.state, workflow_ref:ref, package_ref:{read_only:false, path:'/destination.lgp'}},
  };
  prep.receipts.set('dest-preparation', {...prepReceipt, tab:destTab, workflowId:ref.workflow_id,
    packageNode:pkg, nodeTargetWorkflowNode:workflow});
  handlers.set(paste, () => {
    const clones = [a, b].map(node => ({FGuid:node.FGuid + '-copy', FIconCls:node.FIconCls,
      FLabel:{FRawValue:node.FLabel.FRawValue + '-1'},
      FCell:{geometry:{...node.FCell.geometry, x:node.FCell.geometry.x + 32}}}));
    destNodes.push(...clones);
    destLinks.push({FGuid:'ab-copy',
      FSourcePort:{parent:clones[0], FGuid:'out-copy', FPortIndex:0},
      FTargetPort:{parent:clones[1], FGuid:'in-copy', FPortIndex:0}});
    selection = clones.map(node => node.FCell);
    if (cut) {
      buffer = null;
      source.FDiagram.FNodes.FCollection.splice(0, 2);
      links.pop();
      source.FDiagram.SelectItems([], []);
    }
  });
  const wrong = await run('clipboard', {
    action:'paste', node_ids:['a','b'], source_workflow_id:'unrelated', clipboard_operation_id:'stage-pair',
  }, 'wrong-source');
  assert.equal(wrong.status, 'NOT_APPLIED');
  const pasted = await run('clipboard', {
    action:'paste', node_ids:['a','b'], source_workflow_id:sourceID, clipboard_operation_id:'stage-pair',
  }, 'paste-pair');
  assert.equal(pasted.status, accepted ? 'SUCCEEDED' : 'NOT_APPLIED', JSON.stringify(pasted));
  assert.equal(pasted.effect_possible, accepted);
  if (accepted) assert.deepEqual(pasted.output.pasted_node_ids, ['a-copy', 'b-copy']);
  assert.deepEqual(clicks.slice(1), accepted ? [base + ';btnPaste'] : []);
  const removed = cut && accepted;
  assert.deepEqual(source.FDiagram.FNodes.FCollection.map(node => node.FGuid), removed ? ['c'] : ['a', 'b', 'c']);
  assert.deepEqual(graph.getSelectionCells(), removed ? [] : [a.FCell, b.FCell]);
  assert.equal(links.length, removed ? 0 : 1);
  assert.equal(destNodes.length, accepted ? 200 : nodeCount);
  assert.equal(destLinks.length, accepted ? 400 : linkCount);
});


test('SCNC-17 reports a disabled scheduler entry without executing it', async () => {
  const {run, a, graph, controller, canvas, document, addElement, handlers, clicks, base} = graphFixture();
  const drawing = addElement(canvas, 'g', {tid:base + ';Graph;a'});
  drawing.rect = {x:700, y:150, width:64, height:50};
  graph.view = {getState:cell => cell === a.FCell ? {shape:{node:drawing}} : null};
  graph.getCellAt = () => a.FCell;
  const info = addElement(drawing, 'g', {tid:base + ';Graph;a;Info'});
  info.rect = {x:770, y:150, width:16, height:16};
  const overlappingNode = addElement(canvas, 'g', {tid:base + ';Graph;c'});
  overlappingNode.rect = info.rect;
  const menu = addElement(document.body, 'div', {tid:'mn', className:'x-menu', ext:{hide:() => menu.remove()}});
  menu.style.display = 'none';
  controller.FController.FNodeContextMenu = {el:{dom:menu}};
  const item = addElement(menu, 'div', {tid:'mn;mniAddSchedulerJobByNode', ext:{disabled:true}});
  handlers.set(item, () => assert.fail('Scheduler command was executed'));
  handlers.set(drawing, ({button}) => {
    assert.equal(button, 'right');
    controller.FController.FDiagram.SelectItems([a], []);
    menu.style.display = '';
  });
  const result = await run('commands', {action:'inspect', node_id:'a'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.scheduler, 'disabled');
  assert.equal(result.output.node_buttons.Info, 'unavailable');
  assert.deepEqual(clicks, [base + ';Graph;a']);
});


function inspectorBranchFixture() {
  const {run, page, a, model, tree, stub, label, showStub, toggle, addElement, components} = inspectorFixture();
  toggle.pressed = true;
  showStub();
  stub.style.display = label.style.display = 'none';
  tree.style.display = '';
  a.data = {};
  model.FDiagram.SelectItems([a], []);
  model.FPropertyInspector.FModelNode = a.data;
  const root = {data:{text:'Калькулятор', DisplayValue:'a'}};
  const branch = {data:{text:'Входные порты'}, parentNode:root, childNodes:[]};
  const children = [
    {data:{text:'Входной источник данных', DisplayValue:'DataSource'}, parentNode:branch},
    {data:{text:'Управляющие переменные'}, parentNode:branch},
  ];
  const collapsed = [root, branch, ...Array.from({length:7}, (_, index) => (
    {data:{text:'Свойство ' + (index + 1)}, parentNode:root}
  ))];
  const complete = [...collapsed.slice(0, 2), ...children, ...collapsed.slice(2)];
  let expanded = false;
  let visible = collapsed;
  branch.isExpanded = () => expanded;
  branch.expand = deep => {
    assert.equal(deep, false);
    expanded = true;
  };
  const store = {
    updating:0, getRoot:() => root, isLoading:() => false,
    getRange:() => visible, getCount:() => visible.length,
  };
  const tid = tree.getAttribute('data-tid');
  components.get(tree.id).getStore = () => store;
  addElement(tree, 'div', {tid:tid + ';headercontainer;text', text:'Свойство'});
  addElement(tree, 'div', {tid:tid + ';headercontainer;DisplayValue', text:'Значение'});
  const expand = () => run('inspector', {action:'expand', node_id:'a', branch:['Входные порты']});
  const read = () => run('inspector', {action:'read', node_id:'a'});
  const showRows = records => { visible = records; };
  return {expand, read, page, branch, store, children, complete, collapsed, showRows};
}

function assertInspectorRows(result, records) {
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.rows.map(row => row.property), records.map(record => record.data.text));
}

test('SCNC-21 waits for the inspector store to finish updating after expansion', async () => {
  const {expand, page, branch, store, children, complete, showRows} = inspectorBranchFixture();
  const markExpanded = branch.expand;
  branch.expand = deep => {
    store.updating = 1;
    markExpanded(deep);
  };
  page.waitForTimeout = async () => {
    assert.equal(branch.isExpanded(), true);
    assert.equal(store.updating, 1);
    assert.equal(store.getCount(), 9);
    branch.childNodes = children;
    showRows(complete);
    store.updating = 0;
  };
  assertInspectorRows(await expand(), complete);
});

test('SCNC-21 read waits for the inspector store to finish preparing rows', async () => {
  const {read, page, store, collapsed, showRows} = inspectorBranchFixture();
  showRows(collapsed.slice(0, 1));
  store.updating = 1;
  page.waitForTimeout = async () => {
    assert.equal(store.updating, 1);
    showRows(collapsed);
    store.updating = 0;
  };
  assertInspectorRows(await read(), collapsed);
});

test('SCNC-21 waits for branch loading and for every child to appear in the visible rows', async () => {
  const {expand, page, branch, children, complete, collapsed, showRows} = inspectorBranchFixture();
  const markExpanded = branch.expand;
  let loading = false;
  branch.isLoading = () => loading;
  branch.expand = deep => {
    markExpanded(deep);
    loading = true;
  };
  let polls = 0;
  page.waitForTimeout = async () => {
    if (++polls === 1) {
      loading = false;
      branch.childNodes = children;
      showRows([...collapsed.slice(0, 2), children[0], ...collapsed.slice(2)]);
    } else {
      assert.equal(polls, 2);
      showRows(complete);
    }
  };
  assertInspectorRows(await expand(), complete);
  assert.equal(polls, 2);
});

test('SCNC-21 expands a collapsed branch whose children are already cached', async () => {
  const {expand, page, branch, children, complete, showRows} = inspectorBranchFixture();
  const markExpanded = branch.expand;
  branch.childNodes = children;
  branch.expand = deep => {
    markExpanded(deep);
    showRows(complete);
  };
  page.waitForTimeout = async () => assert.fail('A collapsed branch does not list its cached children');
  const result = await expand();
  assertInspectorRows(result, complete);
  assert.equal(branch.isExpanded(), true);
  assert.deepEqual(result.output.rows.slice(2, 4), [
    {property:'Входной источник данных', value:'DataSource', depth:2},
    {property:'Управляющие переменные', value:null, depth:2},
  ]);
});


const diagramLayerHits = ['old SVG group', 'diagram SVG', 'canvas container', 'link path'];
const blockedHits = ['HTML overlay', 'outside canvas', 'clipped by canvas', 'clipped by viewport'];
for (const mode of [
  'tagged', 'previously redrawn', 'stale drawing', 'redrawn during cancel', 'stale during cancel',
  'unbound', 'foreign hit', 'duplicate cell', ...diagramLayerHits, ...blockedHits,
]) {
  test('SCNC-54 cancels only the exact port label dialog for a ' + mode + ' port', async () => {
    const {run, a, b, graph, canvas, document, globals, addElement, page, handlers, base, links, prepReceipt, clicks} = graphFixture();
    const {FSourcePort:native, FTargetPort:peer} = links[0];
    Object.assign(native, {FType:1, FSubType:1, FCell:{parent:a.FCell}, data:{}, FDisplayName:'Выход'});
    Object.assign(peer, {FCell:{parent:b.FCell}, FDisplayName:'Вход'});
    a.FPorts = [{FCollection:[native]}];
    const tid = base + ';Graph;a';
    const owner = addElement(canvas, 'g', {tid});
    const portTid = tid + ';Output_Data-0';
    const tagged = ['tagged', 'redrawn during cancel', 'stale during cancel'].includes(mode);
    if (!tagged && mode !== 'unbound') {
      prepReceipt.nodeTargetPortIdentities = new WeakMap([[native, {
        graph, node:a, cell:native.FCell, guid:native.FGuid, data:native.data, nodeTid:tid, type:1, subtype:1, tid:portTid,
      }]]);
    }
    if (mode === 'duplicate cell') a.FPorts[0].FCollection.push({...native, FGuid:'other'});
    const right = mode === 'clipped by canvas' ? 715 : 1434;
    canvas.rect = {x:324, y:100, left:324, top:100, right, bottom:894, width:right - 324, height:794};
    const rect = {x:700, y:210, width:30, height:20};
    owner.rect = {x:650, y:200, width:50, height:60};
    if (mode === 'stale drawing') addElement(canvas, 'g', {tid:portTid});
    let port = addElement(canvas, 'g', {tid:tagged ? portTid : null});
    port.rect = rect;
    graph.view = {getState:cell => ({shape:{node:cell === a.FCell ? owner : port}})};
    graph.getCellAt = (x, y) => x === 391 && y === 120 && mode !== 'foreign hit' ? native.FCell : b.FCell;
    graph.getSelectionCells = () => [];
    let hit = port;
    if (diagramLayerHits.includes(mode)) {
      const svg = addElement(canvas, 'svg');
      svg.appendChild(port);
      port.ownerSVGElement = svg;
      graph.view.getDrawPane = () => ({ownerSVGElement:svg});
      if (mode === 'old SVG group') {
        hit = addElement(svg, 'g', {tid:portTid});
        hit.ownerSVGElement = svg;
      } else if (mode === 'link path') {
        hit = addElement(svg, 'path');
        hit.ownerSVGElement = svg;
      } else {
        hit = mode === 'diagram SVG' ? svg : canvas;
      }
    } else if (mode === 'HTML overlay') {
      hit = addElement(canvas, 'div', {tid:'NodesControls'});
    } else if (mode === 'outside canvas') {
      hit = addElement(document.body, 'div');
    } else if (mode === 'clipped by viewport') {
      globals.innerWidth = 715;
      globals.innerHeight = 800;
    }
    if (diagramLayerHits.includes(mode) || blockedHits.includes(mode)) {
      const hitTest = document.elementFromPoint.bind(document);
      document.elementFromPoint = (x, y) => x === 715 && y === 220 ? hit : hitTest(x, y);
      assert.equal(port.getAttribute('data-tid'), null);
    }
    handlers.set(hit, () => { graph.getSelectionCells = () => [native.FCell]; });
    let keys = 0;
    page.keyboard = {press:async key => {
      assert.equal(key, 'F2');
      keys += 1;
      if (mode === 'redrawn during cancel' || mode === 'stale during cancel') {
        if (mode === 'redrawn during cancel') port.remove();
        port = addElement(canvas, 'g');
        port.rect = rect;
      }
      const dialog = addElement(document.body, 'div', {className:'x-message-box',
        ext:{getTitle:() => 'Редактирование метки порта'}});
      const field = addElement(dialog, 'input', {tid:'msgbox;cnt;cnt;txt'});
      field.value = 'Выход';
      document.activeElement = field;
      addElement(dialog, 'button', {tid:'msgbox;tlb;ok', ext:{}, text:'ОК'});
      const cancel = addElement(dialog, 'button', {tid:'msgbox;tlb;cancel', ext:{}, text:'Отмена'});
      cancel.rect = {x:760, y:210, width:45, height:20};
      handlers.set(cancel, () => dialog.remove());
    }};
    const result = await run('port_label', {action:'cancel', node_id:'a', port:'Output_Data-0'});
    if (mode === 'unbound' || mode === 'foreign hit' || mode === 'duplicate cell' || blockedHits.includes(mode)) {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.deepEqual(clicks, []);
      assert.equal(keys, 0);
      return;
    }
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(keys, 1);
    assert.deepEqual(clicks, [hit.getAttribute('data-tid'), 'msgbox;tlb;cancel']);
    assert.equal(result.output.label, 'Выход');
    assert.equal(result.output.editor_value, 'Выход');
    assert.deepEqual(result.output.connected, [{link_id:'ab', node_id:'b', port_id:'in-b', label:'Вход'}]);
  });
}

test('SCNC-28–30 verifies the selected palette row and the native Quick Access effect', async t => {
  for (const [action, mode] of [
    ['component_commands', 'inspect'], ['component_commands', 'missing hide'], ['component_commands', 'stuck menu'],
    ['component_commands', 'already closed'], ['component_commands', 'delayed hide after busy canvas'],
    ['add_favorite', 'catalog'], ['add_favorite', 'Python below viewport'], ['add_favorite', 'Kafka below viewport'],
    ['add_favorite', 'row changes while scrolling'], ['add_favorite', 'suffixed shortcut'], ['add_favorite', 'quick access'], ['remove_favorite', 'quick access'],
    ['remove_frequent', 'quick access'], ['remove_frequent', 'hidden item'], ['add_favorite', 'disabled item'],
    ['add_favorite', 'foreign selection'], ['add_favorite', 'effect absent'],
  ]) await t.test(action + ': ' + mode, async () => {
    const {run, base, form, document, addElement, handlers, page, clicks, controller, components,
      expireBrowserDeadline} = graphFixture();
    const alreadyClosed = mode === 'already closed';
    const delayedHide = mode === 'delayed hide after busy canvas';
    const quickPath = mode === 'quick access' || alreadyClosed || delayedHide;
    const rebound = mode === 'row changes while scrolling';
    const belowViewport = mode.endsWith('below viewport') || rebound;
    const path = quickPath ? 'Быстрый_доступ>Сортировка' : mode.startsWith('Kafka')
      ? 'Экспорт>Kafka' : belowViewport ? 'Программирование>Python' : 'Трансформация>Сортировка';
    const palette = base + ';colVendors_Компоненты>';
    const prefix = palette + 'Быстрый_доступ';
    const guid = 'vendor-sort';
    let targetRecord = {data:{guid}};
    const favorite = new Set(action === 'remove_favorite' ? [guid] : []);
    const stats = new Map(action === 'remove_frequent' || quickPath && action !== 'remove_favorite'
      ? [[guid, 1]] : []);
    const displayed = [...stats.keys()];
    const group = {childNodes:[], isExpanded:() => true};
    const qa = {FQuickAccessGroup:group, FFavoriteVendors:favorite, FVendorStatsByGuid:stats, FDisplayedFreqUsed:displayed};
    const model = controller.FController;
    model.FVendorsQuickAccess = qa;
    let selected = group;
    model.Items = {pnlVendors:{getSelection:() => [selected]}};
    const viewId = 'vendor-grid';
    const table = addElement(form, 'table', {attrs:{'data-boundview':viewId}, ext:{
      id:viewId, getRecord:el => el === header ? group : el === row || el === shortcutRow ? targetRecord : undefined,
    }});
    const header = addElement(table, 'tr');
    addElement(header, 'div', {tid:prefix + ';TreeExpander'});
    addElement(header, 'div', {tid:prefix + ';TreeText'});
    const row = addElement(table, 'tr');
    const tid = palette + path + ';TreeText';
    const target = addElement(row, 'div', {tid, text:'Сортировка'});
    target.rect = {x:700, y:belowViewport ? (mode.startsWith('Kafka') ? 2027 : 1475) : 150, width:80, height:20};
    let scrolls = 0;
    if (belowViewport) {
      const hit = document.elementFromPoint.bind(document);
      document.elementFromPoint = (x, y) => y < 900 ? hit(x, y) : null;
      target.scrollIntoView = () => {
        scrolls++;
        target.rect.y = 150;
        if (rebound) targetRecord = {data:{guid:'different-vendor'}};
      };
    }
    const quickTid = prefix + (mode === 'suffixed shortcut' ? '>Сортировка-2;TreeText' : '>Сортировка;TreeText');
    let shortcutRow = null;
    let quickRow = path.startsWith('Быстрый_доступ>') ? target : null;
    const syncRows = () => {
      group.childNodes = favorite.has(guid) || displayed.includes(guid) ? [targetRecord] : [];
      if (group.childNodes.length && !quickRow) {
        shortcutRow = addElement(table, 'tr');
        quickRow = addElement(shortcutRow, 'div', {tid:quickTid, text:'Сортировка'});
        quickRow.rect = {x:700, y:175, width:80, height:20};
      }
      if (!group.childNodes.length && quickRow) {
        (shortcutRow ?? quickRow).remove();
        shortcutRow = quickRow = null;
      }
    };
    syncRows();
    let hides = 0;
    const menuTid = 'mnComponentsContextMenu';
    const menu = addElement(document.body, 'div', {tid:menuTid, className:'x-menu', ext:{
      hide:mode === 'missing hide' ? undefined : () => {
        hides += 1;
        if (mode !== 'stuck menu' && !delayedHide) menu.style.display = 'none';
      },
    }});
    menu.style.display = 'none';
    addElement(menu, 'div', {tid:menuTid + ';mniAddNewNode', ext:{disabled:true}});
    const items = Object.fromEntries([
      ['add_favorite', 'mniAddToFavorite'], ['remove_favorite', 'mniRemoveFromFavorite'],
      ['remove_frequent', 'mniRemoveFromFrequentlyUsed'],
    ].map(([name, suffix], i) => {
      const item = addElement(menu, 'div', {tid:menuTid + ';' + suffix, ext:{disabled:mode === 'disabled item'}});
      item.rect = {x:700, y:230 + 25 * i, width:80, height:20};
      return [name, item];
    }));
    let correctAtOpen;
    handlers.set(target, ({button} = {}) => {
      if (button !== 'right') {
        selected = targetRecord;
        return;
      }
      correctAtOpen = selected === targetRecord;
      if (mode === 'foreign selection') selected = group;
      const isQuickPath = path.startsWith('Быстрый_доступ>');
      items.add_favorite.style.display = !isQuickPath || !favorite.has(guid) ? '' : 'none';
      items.remove_favorite.style.display = isQuickPath && favorite.has(guid) ? '' : 'none';
      items.remove_frequent.style.display = isQuickPath && displayed.includes(guid) ? '' : 'none';
      menu.style.display = '';
    });
    let applied = 0;
    for (const [name, item] of Object.entries(items)) handlers.set(item, () => {
      applied += 1;
      assert.equal(name, action);
      assert.equal(selected, targetRecord);
      assert.equal(components.get(item.id).disabled, false);
      if (mode !== 'effect absent') {
        if (name === 'add_favorite') favorite.add(guid);
        if (name === 'remove_favorite') favorite.delete(guid);
        if (name === 'remove_frequent') {
          stats.delete(guid);
          displayed.length = 0;
        }
        syncRows();
      }
      menu.style.display = 'none';
    });
    page.keyboard = {press:async () => {}};
    page.waitForTimeout = expireBrowserDeadline;
    let waits = 0;
    if (alreadyClosed || delayedHide) {
      const evaluate = page.evaluate.bind(page);
      page.evaluate = async expression => {
        const observed = await evaluate(expression);
        if (observed?.commands?.add_node) {
          if (alreadyClosed) menu.style.display = 'none';
          if (delayedHide) model.FSynchronizeCount = 1;
        }
        return observed;
      };
    }
    if (delayedHide) page.waitForTimeout = async () => {
      waits += 1;
      if (waits === 1) model.FSynchronizeCount = 0;
      if (hides === 1 && waits === 3) menu.style.display = 'none';
      if (waits > 3) await expireBrowserDeadline();
    };
    const result = await run('quick_access', {action, component_path:path});
    if (belowViewport) assert.equal(scrolls, 1, JSON.stringify(result));
    if (rebound) {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.deepEqual(clicks, []);
      assert.equal(applied, 0);
      return;
    }
    assert.equal(correctAtOpen, true, JSON.stringify(result));
    assert.deepEqual(clicks.slice(0, 2), [tid, tid]);
    if (['missing hide', 'stuck menu', 'effect absent'].includes(mode)) {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
      assert.equal(hides, mode === 'stuck menu' ? 1 : 0);
      assert.match(result.error.message, mode === 'missing hide' ? /cannot be dismissed/ :
        mode === 'stuck menu' ? /closed component context menu/ : /Quick Access update/);
      return;
    }
    const refused = ['hidden item', 'disabled item', 'foreign selection'].includes(mode);
    if (!refused) assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    if (refused || action === 'component_commands') {
      assert.equal(hides, alreadyClosed ? 0 : 1);
      if (delayedHide) assert.equal(waits, 3);
      assert.equal(menu.checkVisibility(), false);
      assert.equal(applied, 0);
      assert.equal(clicks.length, 2);
    }
    if (refused) {
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, 'CANVAS_NODES_PREFLIGHT');
      assert.equal(result.cleanup_complete, true);
      return;
    }
    assert.equal(result.output.commands.add_node, 'disabled');
    if (action === 'component_commands') return;
    assert.equal(result.output.commands[action], 'available');
    assert.equal(applied, 1);
    assert.deepEqual(clicks.slice(2), [items[action].getAttribute('data-tid')]);
    assert.deepEqual(result.output.components, action === 'add_favorite'
      ? [{path:quickTid.slice(palette.length, -';TreeText'.length), label:'Сортировка'}] : []);
  });
});

test('SCNC-26 refuses to expand an unloaded empty Quick Access branch before clicking', async () => {
  const {run, base, form, addElement, clicks, page, expireBrowserDeadline} = graphFixture();
  const branch = base + ';colVendors_Компоненты>Быстрый_доступ';
  const record = {childNodes:[], isLoaded:() => false, isExpanded:() => false};
  const viewId = 'quick-access-treeview';
  const table = addElement(form, 'table', {attrs:{'data-boundview':viewId}, ext:{id:viewId, getRecord:() => record}});
  const row = addElement(table, 'tr');
  addElement(row, 'div', {tid:branch + ';TreeText'});
  const expander = addElement(row, 'div', {tid:branch + ';TreeExpander'});
  expander.rect = {x:700, y:210, width:25, height:20};
  page.waitForTimeout = expireBrowserDeadline;
  const result = await run('quick_access', {action:'expand'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'CANVAS_NODES_PREFLIGHT');
  assert.match(result.error.message, /Empty Quick Access cannot be expanded/);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(clicks, []);
});

test('SCNC-26 reads Quick Access expansion from the bound TreeGrid record', async () => {
  const {run, base, form, addElement} = graphFixture();
  const branch = base + ';colVendors_Компоненты>Быстрый_доступ';
  const viewId = 'quick-access-treeview';
  const table = addElement(form, 'table', {attrs:{'data-boundview':viewId}, ext:{
    id:viewId,
    getRecord:el => el === row ? {isExpanded:() => true} : undefined,
  }});
  const row = addElement(table, 'tr', {className:'x-grid-row'});
  addElement(row, 'div', {tid:branch + ';TreeExpander'});
  addElement(row, 'div', {tid:branch + ';TreeText'});
  const result = await run('quick_access', {action:'inspect'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.expanded, true);
  assert.deepEqual(result.output.components, []);
});

test('E8012 matches inspector root against DisplayValue for renamed, derived, reference, and auto-labeled nodes', async t => {
  const cases = [
    ['renamed', 'Калькулятор', 'CalcCheck'],
    ['derived', 'Выполнение узла', '↶Калькулятор'],
    ['reference', 'Узел-ссылка', '↶Калькулятор'],
    ['auto-labeled', 'JavaScript', 'a, b, c (+59)'],
  ];
  for (const [kind, type, nodeLabel] of cases) {
    await t.test(kind, async () => {
      const {run, a, model, tree, stub, label, showStub, toggle, addElement, components, page,
        expireBrowserDeadline} = inspectorFixture({readOnly:true});
      a.data = {};
      a.FLabel = {FRawValue:nodeLabel};
      model.FDiagram.SelectItems([a], []);
      model.FPropertyInspector.FModelNode = a.data;
      const root = {data:{text:type, DisplayValue:nodeLabel}};
      const tid = tree.getAttribute('data-tid');
      Object.assign(components.get(tree.id), {
        getStore:() => ({getRoot:() => root, isLoading:() => false, getRange:() => [root], getCount:() => 1}),
        getRootNode:() => root,
      });
      addElement(tree, 'div', {tid:tid + ';headercontainer;text', text:'Свойство'});
      addElement(tree, 'div', {tid:tid + ';headercontainer;DisplayValue', text:'Значение'});
      let polls = 0;
      page.waitForTimeout = async () => {
        if (++polls === 1) {
          tree.style.display = '';
          stub.style.display = label.style.display = 'none';
        } else {
          await expireBrowserDeadline();
        }
      };

      const shown = await run('view', {action:'show_inspector'}, 'show-' + kind);
      assert.equal(shown.status, 'SUCCEEDED', JSON.stringify(shown));
      assert.equal(shown.output.inspector, 'node_selected');

      const inspected = await run('view', {action:'inspect'}, 'inspect-' + kind);
      assert.equal(inspected.status, 'SUCCEEDED', JSON.stringify(inspected));
      assert.equal(inspected.output.inspector, 'node_selected');

      const read = await run('inspector', {action:'read', node_id:'a'}, 'read-' + kind);
      assert.equal(read.status, 'SUCCEEDED', JSON.stringify(read));
      assert.deepEqual(read.output.rows, [{property:type, value:nodeLabel, depth:0}]);
    });
  }
});

test('E8012 rejects stale DisplayValue, missing DisplayValue, and foreign owner even when component text matches', async t => {
  const cases = [
    {name:'stale DisplayValue', rootData:{text:'Калькулятор', DisplayValue:'OtherCalc'}, nodeLabel:'CalcCheck', sameOwner:true},
    {name:'missing DisplayValue', rootData:{text:'Калькулятор'}, nodeLabel:'Калькулятор', sameOwner:true},
    {name:'foreign owner', rootData:{text:'Калькулятор', DisplayValue:'CalcCheck'}, nodeLabel:'CalcCheck', sameOwner:false},
  ];
  for (const {name, rootData, nodeLabel, sameOwner} of cases) {
    await t.test(name, async () => {
      const {run, a, b, model, tree, stub, label, showStub, toggle, addElement, components, page,
        expireBrowserDeadline} = inspectorFixture({readOnly:true});
      a.data = {};
      b.data = {};
      a.FLabel = {FRawValue:nodeLabel};
      toggle.pressed = true;
      showStub();
      stub.style.display = label.style.display = 'none';
      tree.style.display = '';
      model.FDiagram.SelectItems([a], []);
      model.FPropertyInspector.FModelNode = sameOwner ? a.data : b.data;
      const root = {data:rootData};
      const tid = tree.getAttribute('data-tid');
      Object.assign(components.get(tree.id), {
        getStore:() => ({getRoot:() => root, isLoading:() => false, getRange:() => [root], getCount:() => 1}),
        getRootNode:() => root,
      });
      addElement(tree, 'div', {tid:tid + ';headercontainer;text', text:'Свойство'});
      addElement(tree, 'div', {tid:tid + ';headercontainer;DisplayValue', text:'Значение'});
      page.waitForTimeout = expireBrowserDeadline;

      const inspected = await run('view', {action:'inspect'}, 'inspect-neg');
      assert.equal(inspected.status, 'SUCCEEDED', JSON.stringify(inspected));
      assert.equal(inspected.output.inspector, 'selection_unknown');

      const read = await run('inspector', {action:'read', node_id:'a'}, 'read-neg');
      assert.equal(read.status, 'NOT_APPLIED', JSON.stringify(read));
      assert.equal(read.error.code, 'CANVAS_NODES_PREFLIGHT');
    });
  }
});

test('PAL-04 hides and restores the active palette width and filter using its toolbar button', async () => {
  const {run, clicks, toggle, panel, sections, handlers} = palettePanelFixture({pressed:false, readOnly:true});
  panel.rect.width = 318;
  sections.standard.field.setValue('Дата и время');
  handlers.set(toggle, () => {
    const hide = panel.style.visibility !== 'hidden';
    panel.style.visibility = hide ? 'hidden' : 'visible';
    panel.rect.width = hide ? 1 : 318;
  });

  const hidden = await run('palette_panel', {action:'hide'});
  assert.equal(hidden.status, 'SUCCEEDED', JSON.stringify(hidden));
  assert.equal(hidden.output.visible, false);
  assert.equal(hidden.output.width, 0);
  assert.equal(hidden.output.section, null);

  const shown = await run('palette_panel', {action:'show'});
  assert.equal(shown.status, 'SUCCEEDED', JSON.stringify(shown));
  assert.equal(shown.output.visible, true);
  assert.equal(shown.output.width, 318);
  assert.equal(shown.output.section, 'standard');
  assert.equal(shown.output.query, 'Дата и время');
  assert.equal(shown.output.package_saved, false);
  assert.deepEqual(clicks, Array(2).fill(toggle.getAttribute('data-tid')));
});

function palettePanelFixture({pressed = true, readOnly} = {}) {
  const studio = fixture({readOnly});
  const {base, form, addElement, control, handlers, components} = studio;
  studio.page.evaluate = async expression => structuredClone(await runInNewContext(expression, studio.globals));
  const toggle = control('btnShowVendors', {pressed});
  const panel = addElement(form, 'div', {tid:base + ';pnlVendorsAccordeon', ext:{}});
  const sections = Object.fromEntries([
    ['standard', 'pnlVendors', 'txtVendorFilterField'],
    ['derived', 'pnlDerivedVendors', 'txtDerivedVendorFilterField'],
    ['connections', 'pnlConnections', 'txtConnectionFilterField'],
  ].map(([name, treeName, fieldName], index) => {
    const collapsed = index !== 0;
    const section = addElement(panel, 'div', {tid:base + ';' + treeName + 'Container', ext:{collapsed}});
    const cmp = components.get(section.id);
    const header = addElement(section, 'div', {tid:base + ';' + treeName + 'Container;p.h'});
    header.rect = {x:30, y:160 + index * 36, width:140, height:28};
    const body = addElement(section, 'div');
    body.rect.height = collapsed ? 0 : 120;
    body.style.visibility = collapsed ? 'hidden' : 'visible';
    cmp.body = {dom:body};
    const root = {childNodes:[]};
    const store = {getRoot:() => root, isLoading:() => false};
    const tree = addElement(body, 'div', {tid:base + ';' + treeName, ext:{getStore:() => store}});
    tree.style.visibility = collapsed ? 'hidden' : 'visible';
    const field = {value:'', getValue() { return this.value; }, setValue(value) { this.value = value; }};
    const wrapper = addElement(tree, 'div', {tid:base + ';' + fieldName, ext:field});
    const input = addElement(wrapper, 'input');
    return [name, {cmp, header, body, tree, root, store, field:components.get(wrapper.id), wrapper, input}];
  }));
  for (const [name, section] of Object.entries(sections)) {
    handlers.set(section.header, () => {
      for (const [otherName, other] of Object.entries(sections)) {
        other.cmp.collapsed = name === otherName ? false : 'top';
        other.body.rect.height = other.cmp.collapsed ? 0 : 120;
        other.body.style.visibility = other.cmp.collapsed ? 'hidden' : 'visible';
        other.tree.style.visibility = other.cmp.collapsed ? 'hidden' : 'visible';
      }
    });
  }
  return {...studio, sections, panel, toggle};
}

test('palette panel explains when to supply or omit section before acting', async t => {
  const {run, clicks} = palettePanelFixture();

  await t.test('advertises the section contract', () => {
    const {section} = findStudioOp('dock_canvas_nodes_palette_panel').tool.inputSchema.properties;
    assert.equal(section.description,
      'Required for select_section, filter/clear/set_text/focus/set_mode, expand_branch/collapse_branch, and settings; omit for inspect/show/hide/resize.');
  });

  for (const [params, message] of [
    [{action:'filter', query:'JavaScript'}, 'Supply section (standard, derived, or connections) for this action'],
    [{action:'set_mode', mode:'search'}, 'Supply section (standard, derived, or connections) for this action'],
    [{action:'inspect', section:'standard'}, 'Omit section for inspect, show, hide, and resize'],
    [{action:'resize', section:'standard', width_delta:100}, 'Omit section for inspect, show, hide, and resize'],
  ]) {
    await t.test(params.action, async () => {
      await assert.rejects(run('palette_panel', params), {message});
    });
  }
  assert.deepEqual(clicks, []);
});

test('PAL-01 confirms the open standard section without clicking when the palette button is unpressed', async () => {
  const {run, clicks} = palettePanelFixture({pressed:false});
  const result = await run('palette_panel', {action:'select_section', section:'standard'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.visible, true);
  assert.equal(result.output.section, 'standard');
  assert.deepEqual(clicks, []);
});

test('PAL-10 opens the addressed palette section and checks which tree is visible', async () => {
  const {run, clicks, sections, panel} = palettePanelFixture({pressed:false});
  const sequence = ['derived', 'connections', 'standard'];
  for (const section of sequence) {
    const result = await run('palette_panel', {action:'select_section', section}, 'palette-' + section);
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.section, section);
    assert.equal(result.output.width, panel.rect.width);
    assert.deepEqual(Object.keys(sections).filter(name => sections[name].cmp.collapsed === false), [section]);
  }
  assert.deepEqual(clicks, sequence.map(section => sections[section].header.getAttribute('data-tid')));
});

test('PAL-06/10 refuses to act while two palette bodies are visible', async () => {
  const {run, clicks, sections, page, expireBrowserDeadline} = palettePanelFixture({pressed:false});
  sections.derived.body.rect.height = 100;
  sections.derived.body.style.visibility = 'visible';
  page.waitForTimeout = expireBrowserDeadline;

  const result = await run('palette_panel', {action:'select_section', section:'connections'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'CANVAS_NODES_PREFLIGHT');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(clicks, []);
});

test('PAL-04 refuses to toggle when the palette is outside the active form', async () => {
  const {run, clicks, document, panel, page, expireBrowserDeadline} = palettePanelFixture({pressed:false});
  document.body.appendChild(panel);
  page.waitForTimeout = expireBrowserDeadline;

  const result = await run('palette_panel', {action:'show'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'CANVAS_NODES_PREFLIGHT');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(clicks, []);
});

test('PAL-09/PAL-95 reads the settled filter for the addressed tree in table view', async () => {
  const {run, sections} = palettePanelFixture();
  const {derived, standard} = sections;
  standard.field.setValue('Калькулятор');
  const definition = {data:{text:'MapBase', leaf:true, visible:true, vendorGuid:'derived-1'}, childNodes:[]};
  const folder = {data:{text:'Текущий модуль', leaf:false, expanded:true}, childNodes:[definition]};
  derived.root.childNodes.push(folder);
  derived.field.setValue = value => {
    derived.field.value = value;
    definition.data.visible = definition.data.text.toLowerCase().includes(value.toLowerCase());
  };
  await run('view', {action:'table'});
  await run('palette_panel', {action:'select_section', section:'derived'});
  const filtered = await run('palette_panel', {action:'filter', section:'derived', query:'pBa'});
  assert.equal(filtered.status, 'SUCCEEDED', JSON.stringify(filtered));
  assert.equal(filtered.output.view, 'table');
  assert.equal(filtered.output.query, 'pBa');
  assert.equal(filtered.output.rows[1].guid, 'derived-1');
  const missing = await run('palette_panel', {action:'filter', section:'derived', query:'.*'}, 'literal-query');
  assert.equal(missing.output.rows[1].visible, false);
  assert.equal(standard.field.value, 'Калькулятор');
});

test('PAL-88 expands the requested package branch by matching its tree record', async () => {
  const {run, base, sections, addElement, handlers} = palettePanelFixture();
  const {derived} = sections;
  const branch = {data:{text:'Источник', leaf:false, expanded:false, loaded:false}, childNodes:[]};
  const leaf = {data:{text:'MapBase', leaf:true, vendorGuid:'derived-1'}, childNodes:[]};
  derived.root.childNodes.push(branch);
  const tid = base + ';colDerivedVendors_Root>Источник';
  const table = addElement(derived.tree, 'table');
  const row = addElement(table, 'tr');
  const expander = addElement(row, 'span', {tid:tid + ';TreeExpander'});
  for (const element of [derived.tree.parentElement.parentElement.parentElement, derived.tree.parentElement.parentElement, derived.tree.parentElement, derived.tree, table, row]) {
    element.rect = {x:20, y:20, width:400, height:360};
  }
  expander.rect = {x:30, y:290, width:16, height:16};
  addElement(row, 'span', {tid:tid + ';TreeText'}).rect = {x:60, y:290, width:100, height:16};
  addElement(derived.tree, 'div', {tid:base + ';pnlDerivedVendors;tree', ext:{getRecord:el => el === row ? branch : null}}).rect.x = 410;
  handlers.set(expander, () => {
    branch.data.expanded = branch.data.loaded = true;
    branch.childNodes.push(leaf);
  });
  await run('palette_panel', {action:'select_section', section:'derived'});
  const expanded = await run('palette_panel', {action:'expand_branch', section:'derived', path:['Источник']});
  assert.equal(expanded.status, 'SUCCEEDED', JSON.stringify(expanded));
  assert.deepEqual(expanded.output.rows.map(row => row.path), [['Источник'], ['Источник', 'MapBase']]);
  assert.equal(expanded.output.rows[0].loaded, true);
});

test('PAL-80 toggles frequent items using the active standard settings menu', async () => {
  const {run, base, form, document, sections, panel, addElement, handlers, components} = palettePanelFixture();
  const standard = sections.standard;
  const quick = {data:{text:'Быстрый доступ', leaf:false, expanded:true}, childNodes:[
    {data:{text:'Сортировка', leaf:true, guid:'frequent-1'}, childNodes:[]},
    {data:{text:'Калькулятор', leaf:true, guid:'favorite-1'}, childNodes:[]},
  ]};
  standard.root.childNodes.push(quick);
  const settings = addElement(standard.tree, 'button', {tid:base + ';btnSettingComponents', ext:{}});
  const menu = addElement(document.body, 'div', {tid:base + ';btnSettingComponents;mn', className:'x-menu', ext:{
    hide:() => { menu.style.display = 'none'; },
  }});
  menu.style.display = 'none';
  const option = addElement(menu, 'div', {tid:base + ';mniFrequentlyUsedVisibility', ext:{checked:true}});
  components.get(settings.id).menu = components.get(menu.id);
  settings.rect = {x:146, y:30, width:24, height:20};
  for (const element of [form, panel, standard.body.parentElement, standard.body, standard.tree])
    element.rect = {x:20, y:20, width:220, height:155};
  menu.rect = option.rect = {x:150, y:60, width:120, height:24};
  handlers.set(settings, () => { menu.style.display = ''; });
  handlers.set(option, () => {
    components.get(option.id).checked = false;
    quick.childNodes.shift();
  });
  const result = await run('palette_panel', {action:'hide_frequent', section:'standard'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.frequent_visible, false);
  assert.deepEqual(result.output.rows.map(row => row.path.at(-1)), ['Быстрый доступ', 'Калькулятор']);
  assert.equal(menu.style.display, 'none');
});

async function paletteItemFixture({section = 'standard', mode = 'execute', path, data, node}) {
  const studio = palettePanelFixture();
  const {run, base, document, sections, addElement, handlers, components, controller, graph} = studio;
  const activeSection = sections[section];
  const derived = section === 'derived';
  if (derived) await run('palette_panel', {action:'select_section', section});
  const item = {data:{text:path[1], leaf:true, ...data}, childNodes:[]};
  activeSection.root.childNodes.push({data:{text:path[0], leaf:false, expanded:true}, childNodes:[item]});
  const table = addElement(activeSection.tree, 'table');
  const row = addElement(table, 'tr');
  const target = addElement(row, 'span', {tid:base + ';colVendors_Компоненты>' + path.join('>') + ';TreeText'});
  for (let element = row; element !== document.body; element = element.parentElement)
    element.rect = {x:20, y:20, width:480, height:420};
  target.rect = {x:35, y:310, width:130, height:24};
  const tree = components.get(activeSection.tree.id);
  let picked;
  tree.getSelection = () => picked ? [picked] : [];
  tree.getView = () => ({getRecord:element => element === row ? item : null});
  const menuTid = derived ? 'mn-1' : 'mnComponentsContextMenu';
  const menu = addElement(document.body, 'div', {tid:menuTid, className:'x-menu', ext:{
    ownerCmp:{el:{dom:activeSection.tree}},
    hide:() => { menu.style.display = 'none'; },
  }});
  menu.style.display = 'none';
  const command = derived ? {execute:'mniAddExecNode', loop:'mniAddLoop', derived:'mniAddDerivedNode'}[mode] : 'mniAddNewNode';
  const insert = addElement(menu, 'div', {tid:menuTid + ';' + command, ext:{}});
  menu.rect = insert.rect = {x:40, y:350, width:150, height:25};
  handlers.set(target, ({button} = {}) => {
    picked = item;
    if (button === 'right') menu.style.display = '';
  });
  const diagram = controller.FController.FDiagram;
  diagram.FLinks = {FCollection:[]};
  handlers.set(insert, () => {
    node.FCell = {geometry:{x:72, y:72}};
    diagram.FNodes.FCollection.push(node);
    graph.getSelectionCells = () => [node.FCell];
    menu.style.display = 'none';
  });
  return {...studio, address:{section, path, guid:data.guid}, diagram, menu, insert,
    addClicks:[target.getAttribute('data-tid'), target.getAttribute('data-tid'), insert.getAttribute('data-tid')]};
}

test('PAL-31 confirms Подмодель with distinct row and node GUIDs and a native vendor without GUIDs', async () => {
  const path = ['Управление', 'Подмодель'];
  const iconCls = 'bg-vendor-icon-modelgeneric';
  const data = {guid:'submodel-row', iconCls, vendor:{component:'submodel'}};
  const node = {
    FGuid:'inserted-submodel', FIconCls:iconCls, FLabel:{FRawValue:'Подмодель'},
    GetData:() => ({Vendor:Promise.resolve({component:'submodel'}), VendorMetadata:null}),
  };
  const {run, address, globals, clicks, addClicks} = await paletteItemFixture({path, data, node});
  globals.bg.ObjectEquals = async (left, right) => left.component === right.component;
  const result = await run('palette_item', {action:'add', ...address});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(findStudioOp('dock_canvas_nodes_palette_item').mutates_package, true);
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.guid, 'submodel-row');
  assert.deepEqual(result.output.added, {node_id:'inserted-submodel', x:72, y:72, selected:true, label:'Подмодель'});
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(clicks, addClicks);
});

test('PAL-31 polls a form mask after one insertion', async t => {
  const path = ['Управление', 'Подмодель'];
  const iconCls = 'bg-vendor-icon-modelgeneric';
  const vendor = {component:'submodel'};
  const data = {guid:'submodel-row', iconCls, vendor};
  for (const [title, clears] of [
    ['confirms Подмодель once a transient form mask clears', true],
    ['leaves Подмодель unconfirmed when the form stays masked until the deadline', false],
  ]) await t.test(title, async () => {
    const node = {
      FGuid:'inserted-submodel', FIconCls:iconCls,
      GetData:async () => ({Vendor:Promise.resolve(vendor), DisplayName:path[1]}),
    };
    const {run, address, diagram, globals, form, page, clicks, addClicks, expireBrowserDeadline} =
      await paletteItemFixture({path, data, node});
    let waits = 0;
    globals.bg.ObjectEquals = async (left, right) => {
      if (waits === 0) form.className = 'bg-mask-message';
      return left.component === right.component;
    };
    page.waitForTimeout = async () => {
      waits++;
      if (clears) form.className = '';
      if (!clears || waits > 1) await expireBrowserDeadline();
    };

    const result = await run('palette_item', {action:'add', ...address});
    assert.deepEqual(clicks, addClicks);
    assert.deepEqual(diagram.FNodes.FCollection, [node]);
    if (clears) {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.deepEqual(result.output.added, {node_id:node.FGuid, x:72, y:72, selected:true, label:path[1]});
    } else {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.equal(result.error.code, 'CANVAS_NODES_UNCONFIRMED');
      assert.match(result.error.message, /Timed out waiting for one new node/);
    }
    assert.equal(waits, 1);
  });
});

test('PAL-31 refuses model or inventory changes during insertion confirmation', async t => {
  const path = ['Управление', 'Подмодель'];
  const iconCls = 'bg-vendor-icon-modelgeneric';
  const vendor = {component:'submodel'};
  const data = {guid:'submodel-row', iconCls, vendor};
  for (const [title, change] of [
    ['model replacement', ({controller, globals}) => {
      controller.FController = Object.assign(new globals.bg.app.ModelForm(), controller.FController);
    }],
    ['package becomes read-only', ({pkg}) => { pkg.ReadOnly = true; }],
    ['an existing node moves', ({nodes}) => { nodes[0].FCell.geometry.x += 8; }],
    ['an existing link changes', ({links}) => { links[0].FTargetPort.FGuid = 'other-input'; }],
    ['a second node appears', ({nodes}) => {
      nodes.push({FGuid:'extra-node', FCell:{geometry:{x:144, y:72}}});
    }],
    ['the inserted node GUID changes', ({node}) => { node.FGuid = 'replacement-guid'; }],
  ]) await t.test(title, async () => {
    const node = {
      FGuid:'inserted-submodel', FIconCls:iconCls,
      GetData:async () => ({Vendor:Promise.resolve(vendor), DisplayName:path[1]}),
    };
    const {run, address, diagram, controller, pkg, globals, page, clicks, addClicks, expireBrowserDeadline} =
      await paletteItemFixture({path, data, node});
    const nodes = diagram.FNodes.FCollection;
    const links = diagram.FLinks.FCollection;
    const from = {FGuid:'from-node', FCell:{geometry:{x:144, y:128}}};
    const to = {FGuid:'to-node', FCell:{geometry:{x:216, y:128}}};
    nodes.push(from, to);
    links.push({FGuid:'existing-link', FSourcePort:{parent:from, FGuid:'output'}, FTargetPort:{parent:to, FGuid:'input'}});
    globals.bg.ObjectEquals = async (left, right) => {
      change({controller, pkg, globals, nodes, links, node});
      return left.component === right.component;
    };
    let waits = 0;
    page.waitForTimeout = async () => {
      waits++;
      await expireBrowserDeadline();
    };

    const result = await run('palette_item', {action:'add', ...address});
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.error.code, 'CANVAS_NODES_UNCONFIRMED');
    assert.match(result.error.message, /The active scenario changed during palette insertion/);
    assert.deepEqual(clicks, addClicks);
    assert.equal(waits, 0);
  });
});

test('PAL-31 enforces the 200-node insertion limit and rechecks the graph at the menu', async t => {
  for (const [title, count, graphChanges] of [
    ['199 nodes allow one confirmed insertion', 199, false],
    ['200 nodes refuse all clicks', 200, false],
    ['201 nodes refuse all clicks', 201, false],
    ['a change while opening the menu prevents insertion', 199, true],
  ]) await t.test(title, async () => {
    const path = ['Трансформация', 'Калькулятор'];
    const iconCls = 'bg-vendor-icon-calcdata';
    const vendor = {component:'calculator'};
    const data = {guid:'calculator-row', iconCls, vendor};
    const node = {FGuid:'inserted-calculator', FIconCls:iconCls, GetData:() => ({Vendor:vendor, DisplayName:path[1]})};
    const {run, address, diagram, globals, page, clicks, addClicks} = await paletteItemFixture({path, data, node});
    globals.bg.ObjectEquals = (left, right) => left.component === right.component;
    const nodes = diagram.FNodes.FCollection;
    const links = diagram.FLinks.FCollection;
    for (let i = 0; i < count; i++) nodes.push({FGuid:'node-' + i, FCell:{geometry:{x:64 + i * 80, y:64}}});
    links.push({FGuid:'link-0', FSourcePort:{parent:nodes[0], FGuid:'out-0'}, FTargetPort:{parent:nodes[1], FGuid:'in-1'}});
    const before = structuredClone({nodes, links});
    if (graphChanges) {
      const click = page.mouse.click;
      page.mouse.click = async (x, y, options) => {
        await click(x, y, options);
        if (options?.button === 'right') nodes[0].FCell.geometry.x += 8;
      };
      before.nodes[0].FCell.geometry.x += 8;
    }

    const result = await run('palette_item', {action:'add', ...address});
    if (count >= 200) {
      assert.deepEqual({status:result.status, effect:result.effect_possible, clicks:clicks.length, nodes:nodes.length},
        {status:'NOT_APPLIED', effect:false, clicks:0, nodes:count});
      assert.equal(result.error.code, 'CANVAS_NODES_PREFLIGHT');
    } else if (graphChanges) {
      assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
      assert.match(result.error.message, /The scenario graph changed before inserting/);
      assert.deepEqual(clicks, addClicks.slice(0, -1));
    } else {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.guid, 'calculator-row');
      assert.deepEqual(result.output.added, {node_id:'inserted-calculator', x:72, y:72, selected:true, label:path[1]});
      assert.equal(result.output.package_saved, false);
      assert.deepEqual(clicks, addClicks);
      assert.equal(nodes.length, 200);
      assert.equal(nodes.at(-1), node);
    }
    assert.deepEqual({nodes:nodes.slice(0, count), links}, before);
    if (graphChanges) assert.equal(nodes.length, count);
  });
});

test('PAL-31 waits for delayed Калькулятор vendor and icon after a single add click', async () => {
  const path = ['Трансформация', 'Калькулятор'];
  const iconCls = 'bg-vendor-icon-calcdata';
  const data = {guid:'calculator-row', iconCls, vendor:{component:'calculator'}};
  let nativeVendor;
  const node = {
    FGuid:'inserted-calculator', FLabel:{FRawValue:'Калькулятор'},
    GetData:() => ({Vendor:Promise.resolve(nativeVendor), VendorMetadata:null}),
  };
  const {run, address, globals, page, clicks, addClicks, expireBrowserDeadline} =
    await paletteItemFixture({path, data, node});
  globals.bg.ObjectEquals = async (left, right) => left.component === right.component;
  let waits = 0;
  page.waitForTimeout = async () => {
    assert.deepEqual(clicks, addClicks);
    waits++;
    if (waits === 1) nativeVendor = {component:'calculator'};
    if (waits === 2) node.FIconCls = iconCls;
    if (waits > 2) await expireBrowserDeadline();
  };
  const result = await run('palette_item', {action:'add', ...address});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.added.node_id, 'inserted-calculator');
  assert.equal(waits, 2);
  assert.deepEqual(clicks, addClicks);
});

test('PAL-31 leaves conflicting or incomplete component evidence ambiguous', async t => {
  const path = ['Управление', 'Подмодель'];
  const iconCls = 'bg-vendor-icon-modelgeneric';
  const vendor = {component:'submodel'};
  const data = {guid:'submodel-row', iconCls, vendor};
  const compareVendors = async (left, right) => left.component === right.component;
  for (const [title, insertedVendor, insertedIcon, objectEquals, error] of [
    ['different vendor with the same icon and label', {component:'other'}, iconCls, compareVendors, /different component vendor/],
    ['different icon with the same vendor', vendor, 'bg-vendor-icon-calcdata', compareVendors, /different component icon/],
    ['vendor identity cannot be proved', vendor, iconCls, undefined, /Timed out waiting/],
  ]) await t.test(title, async () => {
    const node = {
      FGuid:'inserted-unconfirmed', FIconCls:insertedIcon, FLabel:{FRawValue:'Подмодель'},
      GetData:() => ({Vendor:Promise.resolve(insertedVendor)}),
    };
    const {run, address, globals, page, clicks, addClicks, expireBrowserDeadline} =
      await paletteItemFixture({path, data, node});
    globals.bg.ObjectEquals = objectEquals;
    page.waitForTimeout = expireBrowserDeadline;
    const result = await run('palette_item', {action:'add', ...address});
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.error.code, 'CANVAS_NODES_UNCONFIRMED');
    assert.match(result.error.message, error);
    assert.equal(result.effect_possible, true);
    assert.deepEqual(clicks, addClicks);
  });
});

test('PAL-176 inspects and uses the numbered derived menu for the selected row', async () => {
  class ExecuteNode {}
  const node = Object.assign(new ExecuteNode(), {
    FGuid:'inserted-calc', FLabel:{FRawValue:'Калькулятор (выполнение)'},
    GetData:() => ({Vendor:{Guid:'calc-guid'}}),
  });
  const {run, address, globals, diagram, menu, components, sections, clicks} = await paletteItemFixture({
    section:'derived', path:['Трансформация', 'Калькулятор'], data:{guid:'calc-guid', vendor:{Targets:1}}, node,
  });
  globals.bg.IBGDerivedModelComponentVendor = Symbol('derived vendor interface');
  globals.safeCast = vendor => vendor;
  class InheritanceLink {}
  class InheritancePort {}
  globals.mx = {node:{ExecuteNode}};
  const link = Object.assign(new InheritanceLink(), {
    FGuid:'definition-relation', FSourcePort:new InheritancePort(), FTargetPort:{},
  });
  diagram.FLinks.FCollection.push(link);
  clicks.length = 0;
  const invalid = await run('palette_item', {action:'add', ...address, mode:'execute'}, 'invalid-link');
  assert.match(invalid.error.message, /ambiguous node or link identities/);
  assert.deepEqual(clicks, []);
  link.FTargetPort = new InheritancePort();
  const inspection = await run('palette_item', {action:'inspect_commands', ...address});
  assert.equal(inspection.status, 'SUCCEEDED', JSON.stringify(inspection));
  assert.deepEqual(inspection.output.commands[0], {id:'mniAddExecNode',state:'available'});
  assert.equal(menu.style.display, 'none');
  assert.equal(diagram.FNodes.FCollection.length, 0);
  const result = await run('palette_item', {action:'add', ...address, mode:'execute'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.added, {node_id:'inserted-calc', x:72, y:72, selected:true,
    label:'Калькулятор (выполнение)'});
  assert.equal(result.output.package_saved, false);
  components.get(menu.id).ownerCmp = {el:{dom:sections.standard.tree}};
  const foreign = await run('palette_item', {action:'inspect_commands', ...address}, 'foreign-menu');
  assert.match(foreign.error.message, /belongs to another Studio control/);
  assert.equal(menu.style.display, '');
  assert.equal(diagram.FNodes.FCollection.length, 1);
});

test('PAL-118/119/120 waits for the allowed insert command and never clicks a forbidden or disabled option', async t => {
  class ExecuteNode {}
  class LoopNode extends ExecuteNode {}
  class InheritedNode {}
  const cases = [
    {mode:'execute', targets:1},
    {mode:'loop', targets:1},
    {mode:'derived', targets:2},
    {mode:'execute', targets:2, denied:true},
    {mode:'execute', targets:1, absent:true},
    {mode:'execute', targets:1, expires:true},
  ];
  for (const {mode, targets, denied, absent, expires} of cases) {
    await t.test(mode + (denied ? ' forbidden' : absent ? ' unavailable' : expires ? ' expires' : ' enables'), async () => {
      const types = {execute:ExecuteNode, loop:LoopNode, derived:InheritedNode};
      const vendor = {Targets:Promise.resolve(mode === 'loop' ? new Set(['execute']) : targets)};
      const node = Object.assign(new types[mode](), {FGuid:'inserted', GetData:async () => ({Vendor:{Guid:'calc-guid'}})});
      const {run, address, globals, controller, diagram, menu, insert, components, page, clicks, addClicks, addElement,
        expireBrowserDeadline} = await paletteItemFixture({
        section:'derived', mode, path:['Текущий модуль', 'Калькулятор'], data:{guid:'calc-guid', vendor}, node,
      });
      const type = Symbol('derived vendor interface');
      globals.bg.IBGDerivedModelComponentVendor = type;
      if (mode === 'loop') {
        globals.bg.TBGDerivedModelComponentTarget = {ctExecNode:'execute', ctDerivedNode:'derived'};
        globals.SetOf = {in:(target, mask) => mask.has(target)};
      }
      globals.safeCast = (source, cast) => {
        assert.equal(source, vendor);
        assert.equal(cast, type);
        return source;
      };
      globals.mx = {node:{ExecuteNode, LoopNode, InheritedNode}};
      controller.FController.FModelUnit = {};
      const command = components.get(insert.id);
      command.disabled = !denied;
      if (absent) {
        insert.style.display = 'none';
        addElement(menu, 'div', {tid:'mn-1;mniTuneDerivedVendor', ext:{}});
      }
      let waits = 0;
      page.waitForTimeout = async () => {
        waits++;
        if (expires) await expireBrowserDeadline();
        else command.disabled = false;
      };
      clicks.length = 0;
      const result = await run('palette_item', {action:'add', ...address, mode});
      const applied = !denied && !absent && !expires;
      assert.equal(result.status, applied ? 'SUCCEEDED' : 'NOT_APPLIED', JSON.stringify(result));
      assert.deepEqual(clicks, applied ? addClicks : addClicks.slice(0, 2));
      assert.equal(diagram.FNodes.FCollection.length, applied ? 1 : 0);
      assert.equal(waits, applied || expires ? 1 : 0);
      if (!expires) assert.equal(menu.style.display, 'none');
    });
  }
});

test('palette inspect reads the exact connection menu in a read-only package', async () => {
  const {run, base, document, sections, addElement, handlers, components} = palettePanelFixture({readOnly:true});
  await run('palette_panel', {action:'select_section', section:'connections'});
  const {root, tree} = sections.connections;
  const nativeTree = components.get(tree.id);
  const entries = [
    {modelNode:Promise.resolve({Guid:Promise.resolve('{model-guid}')}),guid:'legacy-guid'},
    {node:{Guid:Promise.resolve('{node-guid}')}},
    {Data:{Guid:Promise.resolve('{data-guid}')}},
  ];
  const records = new Map();
  let selected = [], opened;
  nativeTree.getSelection = () => selected;
  nativeTree.getView = () => ({getRecord:element => records.get(element)});
  const menu = addElement(document.body, 'div', {tid:'mn', className:'x-menu', ext:{
    ownerCmp:{el:{dom:tree}}, hide:() => {menu.style.display = 'none';},
  }});
  menu.style.display = 'none';
  addElement(menu, 'div', {tid:'mn;mniGoToConnection', ext:{}});
  entries.forEach((value,i) => {
    const record = {data:{...value,text:'Источник',leaf:true}};
    root.childNodes.push(record);
    const row = addElement(tree, 'tr');
    const text = addElement(row, 'span', {tid:base + ';source-' + i + ';TreeText'});
    row.rect = text.rect = {x:30,y:305+i*26,width:125,height:23};
    records.set(row,record);
    handlers.set(text, ({button} = {}) => {
      selected = [record];
      if (button === 'right') {opened = record; menu.style.display = '';}
    });
  });
  const panel = await run('palette_panel', {action:'inspect'});
  assert.equal(panel.status, 'SUCCEEDED', JSON.stringify(panel));
  assert.deepEqual(panel.output.rows.map(row => row.guid), ['{model-guid}','{node-guid}','{data-guid}']);
  const {path,guid} = panel.output.rows[0];
  const result = await run('palette_item', {action:'inspect_commands',section:'connections',path,guid});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(result.output.commands[1], {id:'mniGoToConnection',state:'available'});
  assert.equal(opened, root.childNodes[0]);
  assert.equal(menu.style.display, 'none');
});

test('PAL-149 distinguishes the package folder in an empty Connections tree from module and unknown menus', async t => {
  for (const [label,opensMenu,status,filter = ''] of [
    ['Пустой пакет',false,'SUCCEEDED'],
    ['Пустой пакет',false,'AMBIGUOUS','SQLite'],
    ['Текущий модуль',true,'SUCCEEDED'],
    ['Текущий модуль',false,'AMBIGUOUS'],
    ['Пустой_пакет',false,'AMBIGUOUS'],
  ]) {
    await t.test(label + (opensMenu?' with menu':' without menu') + (filter?' while filtered':''),async()=>{
      const {run,base,pkg,document,sections,addElement,components,handlers,expireBrowserDeadline} = palettePanelFixture();
      pkg.DisplayName = 'Пустой пакет';
      await run('palette_panel',{action:'select_section',section:'connections'});
      const {root,tree,field} = sections.connections;
      field.setValue(filter);
      const folder = text => ({data:{text,leaf:text==='Текущий модуль'},childNodes:[]});
      const group = folder(label);
      root.childNodes = label==='Текущий модуль' ? [group,folder(pkg.DisplayName)] : [folder('Текущий модуль'),group];
      const row = addElement(tree,'tr');
      const drawing = addElement(row,'span',{
        tid:base+';pnlConnections;headercontainer;text_Root>'+label.replaceAll(' ','_')+';TreeText',
      });
      row.rect = drawing.rect = {x:30,y:320,width:140,height:24};
      const treeCmp = components.get(tree.id);
      let selected = [], rightClicks = 0;
      treeCmp.getSelection = () => selected;
      treeCmp.getView = () => ({getRecord:node => node===row?group:null});
      handlers.set(drawing,({button} = {}) => {
        selected = [group];
        if (button!=='right') return;
        rightClicks++;
        if (opensMenu) {
          const menu = addElement(document.body,'div',{tid:'mn-1',className:'x-menu',
            ext:{hide:()=>menu.remove(),ownerCmp:{el:{dom:tree}}}});
          addElement(menu,'span',{tid:'mn-1;mniGoToConnections',ext:{}});
        } else if (status==='AMBIGUOUS') expireBrowserDeadline();
      });
      const result = await run('palette_item',{action:'inspect_commands',section:'connections',path:[label]});
      assert.equal(result.status,status,JSON.stringify(result));
      assert.equal(rightClicks,1);
      if (status==='SUCCEEDED') {
        assert.deepEqual(result.output.commands.filter(command=>command.state==='available'),
          opensMenu?[{id:'mniGoToConnections',state:'available'}]:[]);
        if (!opensMenu) {
          assert.deepEqual(result.output.commands,[]);
          const next = await run('palette_panel',{action:'inspect'});
          assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
          assert.equal(next.output.section,'connections');
        }
      }
    });
  }
});

test('PAL-25 reads the native search mode independently of the retained filter text and rows', async () => {
  const {run, base, document, sections, addElement, handlers} = palettePanelFixture();
  const standard = sections.standard;
  const javaScript = {data:{text:'JavaScript', leaf:true, visible:true}, childNodes:[]};
  standard.root.childNodes.push({data:{text:'Программирование', leaf:false, expanded:true}, childNodes:[javaScript]});
  standard.field.value = 'JavaScript';
  standard.wrapper.classList.add('bg-filterfield-filter-before');
  const icon = addElement(standard.wrapper, 'span');
  for (let element = icon; element !== document.body; element = element.parentElement)
    element.rect = {x:20, y:20, width:420, height:280};
  standard.input.rect.x = 80;
  icon.rect.width = 25;
  const menu = addElement(document.body, 'div', {className:'x-menu', ext:{
    hide:() => { menu.style.display = 'none'; },
  }});
  menu.style.display = 'none';
  const filter = addElement(menu, 'div', {text:'Фильтровать', ext:{}});
  const search = addElement(menu, 'div', {text:'Искать', ext:{}});
  menu.rect = {x:30, y:99, width:150, height:60};
  filter.rect = {x:30, y:99, width:150, height:28};
  search.rect = {x:30, y:128, width:150, height:28};
  handlers.set(icon, () => { menu.style.display = ''; });
  handlers.set(search, () => {
    standard.wrapper.classList.remove('bg-filterfield-filter-before');
    standard.wrapper.classList.add('bg-filterfield-search-before');
    menu.style.display = 'none';
  });
  const result = await run('palette_panel', {action:'set_mode', section:'standard', mode:'search'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.mode, 'search');
  assert.equal(result.output.query, 'JavaScript');
  assert.equal(result.output.rows[1].visible, true);
});

test('PAL-25 chooses a mode only from the active field’s floating layer', async t => {
  for (const layout of ['nested', 'separate', 'detached']) {
    await t.test(layout, async () => {
      const {run, document, sections, addElement, components, handlers, clicks, page, expireBrowserDeadline} =
        palettePanelFixture();
      const {wrapper, input} = sections.standard;
      wrapper.classList.add('bg-filterfield-filter-before');
      const icon = addElement(wrapper, 'span');
      for (let element = icon; element !== document.body; element = element.parentElement)
        element.rect = {x:20, y:20, width:420, height:280};
      input.rect.x = 80;
      icon.rect.width = 25;

      const makeLayer = y => {
        const layer = addElement(document.body, 'div', {className:'x-layer', ext:{ownerCmp:null}});
        layer.rect = {x:20, y, width:150, height:60};
        return layer;
      };
      const addOption = (parent, title, offset) => {
        const container = addElement(parent, 'div', {ext:{ownerCt:components.get(parent.id)}});
        const button = addElement(container, 'button', {ext:{ownerCt:components.get(container.id)}});
        const label = addElement(button, 'span', {className:'x-btn-inner', text:title});
        container.rect = button.rect = label.rect = {...parent.rect, y:parent.rect.y + offset, height:28};
        return label;
      };
      handlers.set(icon, () => {
        const layer = makeLayer(layout === 'detached' ? 605 : 65);
        const searchLayer = layout === 'separate' ? makeLayer(145) : layer;
        addOption(layer, 'Фильтровать', 0);
        const search = addOption(searchLayer, 'Искать', 30);
        handlers.set(search, () => {
          wrapper.classList.remove('bg-filterfield-filter-before');
          wrapper.classList.add('bg-filterfield-search-before');
          layer.remove();
        });
      });
      const wait = page.waitForTimeout;
      page.waitForTimeout = ms => clicks.length === 1 ? expireBrowserDeadline() : wait(ms);

      const result = await run('palette_panel', {action:'set_mode', section:'standard', mode:'search'});
      if (layout === 'nested') {
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
        assert.equal(result.output.mode, 'search');
        assert.equal(clicks.length, 2);
      } else {
        assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
        assert.equal(result.error.code, 'CANVAS_NODES_UNCONFIRMED');
        assert.equal(clicks.length, 1, 'Only the field trigger may be clicked');
      }
    });
  }
});

test('PAL-07 resizes the palette using its adjacent vertical splitter', async () => {
  const {run, base, form, page, addElement} = palettePanelFixture();
  const panel = form.querySelectorAll('[data-tid]').find(el => el.getAttribute('data-tid') === base + ';pnlVendorsAccordeon');
  form.rect = {x:0, y:0, width:800, height:500};
  panel.rect = {x:0, y:70, width:270, height:400};
  const splitter = addElement(form, 'div', {tid:base + ';bordersplitter', className:'x-splitter x-splitter-vertical', ext:{}});
  splitter.rect = {x:270, y:70, width:5, height:400};
  let x;
  let down;
  page.mouse.move = async next => { x = next; };
  page.mouse.down = async () => { down = x; };
  page.mouse.up = async () => { panel.rect.width += x - down; };
  const result = await run('palette_panel', {action:'resize', width_delta:-120});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.width, 150);
});

test('PAL-07 clamps a large resize and waits for the prepared canvas to recover', async t => {
  for (const blocked of [false, true]) {
    await t.test(blocked ? 'canvas stays blocked' : 'canvas recovers after the drag', async () => {
      const {run, base, form, panel, canvas, graph, page, globals, addElement, expireBrowserDeadline} = palettePanelFixture();
      globals.innerWidth = 1440;
      form.rect = {x:0, y:0, width:1385, height:500};
      panel.rect = {x:0, y:70, width:40, height:400};
      canvas.rect = {x:45, y:70, width:1340, height:400};
      const splitter = addElement(form, 'div', {tid:base + ';bordersplitter', className:'x-splitter x-splitter-vertical', ext:{}});
      splitter.rect = {x:40, y:70, width:5, height:400};
      const [flow] = form.querySelectorAll('[data-tid=' + JSON.stringify(base + ';btnWorkFlow') + ']');
      let x, start, draggedBy;
      let releases = 0, waitsWithBlockedCanvas = 0;
      page.mouse.move = async next => { x = next; };
      page.mouse.down = async () => { start = x; };
      page.mouse.up = async () => {
        releases++;
        draggedBy = x - start;
        const actualDelta = Math.min(draggedBy, 1307);
        panel.rect.width += actualDelta;
        canvas.rect.width -= actualDelta;
        if (canvas.rect.width <= 212) flow.style.display = 'none';
        graph.isMouseDown = true;
      };
      page.waitForTimeout = async () => {
        if (!graph.isMouseDown) return;
        waitsWithBlockedCanvas++;
        if (blocked || waitsWithBlockedCanvas > 2) {
          await expireBrowserDeadline();
        } else if (waitsWithBlockedCanvas === 2) {
          graph.isMouseDown = false;
        }
      };
      const result = await run('palette_panel', {action:'resize', width_delta:1700});
      assert.equal(result.status, blocked ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result));
      assert.equal(draggedBy, 1120);
      assert.equal(releases, 1);
      assert.equal(panel.rect.width, 1160);
      assert.equal(canvas.rect.width, 220);
      if (blocked) {
        assert.equal(result.error.code, 'CANVAS_NODES_UNCONFIRMED');
        assert.equal(result.effect_possible, true);
      } else {
        assert.equal(waitsWithBlockedCanvas, 2);
        assert.equal(result.output.width, 1160);
        const inspection = await run('palette_panel', {action:'inspect'});
        assert.equal(inspection.status, 'SUCCEEDED', JSON.stringify(inspection));
        assert.equal(inspection.output.width, 1160);
      }
    });
  }
});

test('PAL-67/PAL-68 moves favorites by GUID and preserves usage and the graph', async () => {
  const {run, base, document, globals, sections, addElement, page, components, controller} = palettePanelFixture();
  const leaf = (text, guid) => ({data:{text, guid, leaf:true, cls:'bg-favorite-indicator'}, childNodes:[]});
  const first = leaf('Текстовый файл', 'import');
  const second = leaf('Текстовый файл', 'export');
  const group = {data:{text:'Быстрый доступ', leaf:false, expanded:true}, childNodes:[first, second]};
  const {standard} = sections;
  standard.root.childNodes.push(group);
  const area = {x:20, y:20, width:420, height:420};
  for (let element = standard.tree; element !== document.body; element = element.parentElement) element.rect = area;
  standard.wrapper.rect = standard.input.rect = {x:50, y:272, width:140, height:20};
  const records = new Map();
  components.get(standard.tree.id).getView = () => ({getRecord:element => records.get(element)});
  const shortcut = (record, suffix, y) => {
    const row = addElement(standard.tree, 'tr');
    row.rect = {x:30, y, width:140, height:24};
    records.set(row, record);
    const text = addElement(row, 'span', {tid:base + ';colVendors_Компоненты>Быстрый_доступ>' + suffix + ';TreeText'});
    text.rect = row.rect;
  };
  shortcut(first, 'Текстовый_файл-0', 310);
  shortcut(second, 'Текстовый_файл-1', 350);
  const proxy = addElement(document.body, 'div', {className:'x-dd-drag-proxy x-dd-drag-current x-dd-drop-ok'});
  proxy.style.display = 'none';
  const model = controller.FController;
  model.FDiagram.FLinks = {FCollection:[]};
  model.FVendorsQuickAccess = {FQuickAccessGroup:group, FDisplayedFreqUsed:[]};
  const store = new Map([
    ['analyst:FavoriteVendors', JSON.stringify(['import', 'export'])],
    ['analyst:VendorUsageStats', JSON.stringify([{Guid:'import', UsageCount:8, LastUsedDate:1000}])],
  ]);
  globals.localStorage = {getItem: key => store.get(key) ?? null};
  let moved;
  page.mouse.move = async (x, y) => {
    moved = {x, y};
    proxy.className = 'x-dd-drag-proxy x-dd-drag-current ' + (y > 362 ? 'x-dd-drop-ok' : 'x-dd-drop-nodrop');
  };
  page.mouse.down = async () => { proxy.style.display = ''; };
  page.mouse.up = async () => {
    proxy.style.display = 'none';
    if (moved.y > 362 && moved.y < 374) {
      store.set('analyst:FavoriteVendors', JSON.stringify(['export', 'import']));
      group.childNodes = [second, first];
    }
  };
  const result = await run('quick_access_order', {action:'move_favorite', guid:'import', after_guid:'export'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.favorites, ['export', 'import']);
  assert.deepEqual(result.output.usage, [{guid:'import', count:8, last_used:1000}]);
  const cancelled = await run('quick_access_order', {action:'cancel_drag', guid:'export'});
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
  assert.deepEqual(cancelled.output, result.output);
  assert.equal(moved.y, 282);
});

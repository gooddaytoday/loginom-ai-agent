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
  const runtime = createActionRuntime({
    pinned:{actions:new Map(), selectors:new Map()}, ...workspaceContext,
    execute:async code => structuredClone(await runInNewContext(code)(page)),
  });
  const run = (tool, params, operation_id = 'canvas-' + params.action) => {
    const op = findStudioOp('dock_canvas_nodes_' + tool);
    assert.ok(op?.enabled({userProfile:true}), 'Canvas operation is registered in the user profile');
    return runtime.runStudioOp(op, {
      document_id:studio.prep.id, workflow_id:workflowRef.workflow_id, operation_id, ...params,
    });
  };
  return {...studio, run, base, form, canvas, graph, list, table, clicks, control, handlers};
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
  return {...studio, a, b, unrelated, nodes, links, left, menu};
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

test('SCNC-38 moves the requested node behind its neighbors without moving coordinates', async () => {
  const {run, graph, nodes, canvas, document, components, addElement, control, handlers, base} = graphFixture();
  const drawings = new Map(nodes.map(node => [node.FCell, addElement(canvas, 'g')]));
  graph.view = {getState:cell => ({shape:{node:drawings.get(cell)}})};
  const button = control('btnOrderNodes', {disabled:false});
  const menu = addElement(document.body, 'div', {className:'x-menu'});
  menu.rect = {x:700, y:200, width:140, height:160};
  menu.style.display = 'none';
  const back = addElement(menu, 'div', {tid:base + ';btnOrderNodesBack', ext:{disabled:false}});
  back.rect = {x:700, y:210, width:140, height:20};
  const cmp = components.get(button.id);
  cmp.getMenu = () => ({el:{dom:menu}});
  cmp.showMenu = () => { menu.style.display = ''; };
  handlers.set(back, () => {
    canvas.appendChild(drawings.get(nodes[0].FCell));
    canvas.appendChild(drawings.get(nodes[2].FCell));
    menu.style.display = 'none';
  });
  const result = await run('layout', {action:'send_back', node_ids:['b']});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.draw_order, ['b', 'a', 'c']);
  assert.deepEqual(result.output.positions, [{node_id:'b', x:136, y:160}]);
});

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

test('SCNC-05/18/19 opens the inspector without reporting a stale deleted node from its tree', async () => {
  const {run, control, handlers, form, addElement, base} = graphFixture();
  const tree = addElement(form, 'div', {tid:base + ';PropertyInspector;trpInspector', ext:{}});
  tree.textContent = 'Удалённый калькулятор';
  tree.style.display = 'none';
  const button = control('btnTogglePropInspector', {disabled:false});
  handlers.set(button, () => { tree.style.display = ''; });
  const result = await run('view', {action:'show_inspector'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.inspector, 'no_selected_node');
  assert.deepEqual(result.output.selected_node_ids, []);
  assert.doesNotMatch(JSON.stringify(result), /Удалённый калькулятор/);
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

test('SCNC-36 moves a node to its verified 8-pixel grid coordinates and preserves linked peers', async () => {
  const {run, graph, canvas, a, b, addElement, page, controller} = graphFixture();
  controller.FController.FDiagram.SelectItems([a], []);
  const shape = addElement(canvas, 'g');
  const box = {x:20, y:20, width:420, height:420};
  canvas.rect = box;
  shape.rect = {x:140, y:140, width:32, height:32};
  graph.view = {scale:1, getState:cell => cell === a.FCell ? {shape:{node:shape}} : null};
  graph.getCellAt = (x, y) => x === 136 && y === 136 ? a.FCell : null;
  let held = false;
  const gestures = [];
  page.mouse.move = async (x,y) => { if (held) gestures.push([x,y]); };
  page.mouse.down = async () => { held = true; };
  page.mouse.up = async () => {
    held = false;
    a.FCell.geometry.x = 80;
    a.FCell.geometry.y = 80;
  };
  const result = await run('layout', {action:'move_node', node_ids:['a'], x:77, y:83});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.positions, [{node_id:'a', x:80, y:80}]);
  assert.deepEqual(gestures, [[172, 172]]);
  assert.equal(result.output.links_preserved, true);
  assert.equal(b.FCell.geometry.x, 136);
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

test('SCNC-09/10/15 opens and cancels the exact node wizard and verifies the returned graph', async () => {
  const {run, a, graph, base, page, clicks, addWizard, addElement, document, workflow, controller, globals,
    control, handlers, showCloseConfirm} = graphFixture();
  const original = controller.FController;
  const setup = control('btnSetup', {disabled:false});
  a.data = {Guid:a.FGuid};
  original.FDiagram.SelectItems([a], []);
  graph.view = {scale:1, translate:{x:0, y:0}};
  const wizard = addWizard(base.replace(';ModelForm', ';WizrdMCF'));
  wizard.style.display = 'none';
  const close = addElement(wizard, 'button', {tid:wizard.getAttribute('data-tid') + ';btnClose', ext:{disabled:false}});
  close.rect = {x:700, y:210, width:140, height:20};
  const tree = {ParentNode:workflow, FGuid:a.FGuid, FModelNode:a.data};
  const nativeWizard = Object.assign(new globals.bg.app.WizardTreeNode(), {ParentNode:tree});
  handlers.set(setup, () => {
    wizard.style.display = '';
    controller.Node.data.node = nativeWizard;
    controller.FController = {FModelNode:a.data, FView:{el:{dom:wizard}}};
  });
  handlers.set(close, () => {
    const {mask, dialog, yesButton} = showCloseConfirm(wizard);
    yesButton.rect = {x:700, y:240, width:140, height:20};
    handlers.set(yesButton, () => {
      mask.remove();
      dialog.remove();
      wizard.remove();
      controller.Node.data.node = workflow;
      controller.FController = original;
    });
  });
  assert.ok(page.mouse && document.body.contains(wizard));
  const result = await run('setup', {action:'inspect_cancel', node_id:'a'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.cancelled, true);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(clicks, [base + ';btnSetup', close.getAttribute('data-tid'), 'msgbox;tlb;yes']);
});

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

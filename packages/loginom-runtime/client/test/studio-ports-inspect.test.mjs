import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function fixture() {
  const ui = createStudioFixture({readOnly: true});
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const canvas = ui.addElement(ui.document.body, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  canvas.rect = {x: 0, y: 0, width: 800, height: 600};
  const layer = ui.addElement(canvas, 'g');
  const nodeTid = prefix + ';Graph;Одинаковая метка';
  const nodeDrawing = ui.addElement(layer, 'g', {tid: nodeTid});
  const frame = ui.addElement(nodeDrawing, 'rect', {attrs: {stroke: '#71b1e4'}});
  frame.rect = {x: 100, y: 100, width: 60, height: 48};
  const node = {FGuid: 'node-1', FCell: {}, FPorts: [{FCollection: []}]};
  const diagrams = new Map([[node.FCell, nodeDrawing]]);
  const nodes = [node];
  const graph = {container: canvas, view: {getState: cell => ({shape: {node: diagrams.get(cell)}})}};
  const model = ui.controller.FController;
  model.FDiagram = {FmxGraph: graph, FNodes: {FCollection: nodes}};
  const gestures = [];
  ui.page.waitForTimeout = ms => new Promise(resolve => setTimeout(resolve, ms));
  ui.page.mouse = {
    async move() { gestures.push('hover'); },
    async click() { gestures.push('click'); },
  };
  const runtime = createActionRuntime({
    ...ui.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code)(ui.page),
  });
  function addPort(suffix, subtype, asset, x, direction = 0) {
    const port = {FGuid: suffix, parent: node, FType: direction, FSubType: subtype, FCell: {parent: node.FCell}};
    node.FPorts[0].FCollection.push(port);
    const drawing = ui.addElement(layer, 'g', {tid: nodeTid + ';' + suffix});
    const image = ui.addElement(drawing, 'image', {attrs: {
      href: '/app/bg/app/css/images/ports/' + asset + '?v=1', width: '15', height: '24',
    }});
    image.rect = drawing.rect = {x, y: 110, width: 30, height: 48};
    diagrams.set(port.FCell, drawing);
    return {port, drawing, image};
  }
  function run(fields = {}) {
    const op = findStudioOp('dock_ports_inspect');
    assert.ok(op, 'the read-only port diagnostic must be available in Dock');
    return runtime.runStudioOp(op, {
      operation_id: 'ports-inspect-1', document_id: 'doc-1', workflow_id: 'wf-1', node_id: 'node-1', ...fields,
    });
  }
  return {...ui, canvas, model, graph, nodes, node, layer, nodeTid, addPort, run, gestures};
}

function portMenu(ui, target, items, {tooltip, owner = target.port, opensOnLeft = false} = {}) {
  const {port, image} = target;
  const {document, model, graph, gestures} = ui;
  let menu, tip;
  document.elementFromPoint = (x, y) => {
    const box = image.rect;
    return x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height ? image : null;
  };
  graph.getCellAt = (x, y) => document.elementFromPoint(x, y) === image ? port.FCell : null;
  ui.page.mouse.move = async (x, y) => {
    assert.equal(document.elementFromPoint(x, y), image);
    gestures.push('hover');
    if (tooltip) tip = ui.addElement(document.body, 'div', {className: 'x-tip', text: tooltip});
  };
  ui.page.mouse.click = async (x, y, {button = 'left'} = {}) => {
    assert.equal(document.elementFromPoint(x, y), image);
    gestures.push(button);
    tip?.remove();
    if (button === 'left' && !opensOnLeft) return;
    menu = ui.addElement(document.body, 'div', {tid: 'mn', className: 'x-menu', ext: {
      hide() {
        gestures.push('hide-owned-menu');
        menu.style.display = 'none';
      },
    }});
    model.FPortContextMenu = ui.components.get(menu.id);
    model.FCurrentPortMenu = owner;
    for (const [name, className = '', hidden = false] of items) {
      const el = ui.addElement(menu, 'div', {tid: 'mn;' + name, className: 'x-menu-item ' + className});
      el.click = () => assert.fail('menu commands must never run');
      if (hidden) el.style.display = 'none';
    }
  };
  return () => menu;
}

test('reads only the native node’s visible SVG ports and separates optionality, status and size', async () => {
  const ui = fixture();
  ui.addPort('Input_Data-0', 1, 'optional_input_table_inactive_no_automapping.svg', 70);
  const hidden = ui.addPort('Input_Data-1', 1, 'input_table_error.svg', 70);
  hidden.drawing.style.display = 'none';
  ui.addPort('Input_Connection-0', 6, 'input_connection_error.svg', 70);
  ui.addPort('Input_Var-0', 3, 'optional_input_variable_inactive.svg', 70);
  ui.addPort('Output_DataTree-0', 2, 'output_datatree_warning.svg', 160, 1);
  ui.addPort('Output_Data-0', 1, 'output_table_active.svg', 160, 1);
  ui.addPort('Input_Add', 10, 'add_inactive.svg', 70);
  ui.addPort('Input_ControlVar', 4, 'input_variable_future.svg', 70);
  const other = ui.addElement(ui.layer, 'g', {tid: ui.nodeTid + ';Output_Data-5'});
  ui.addElement(other, 'image', {attrs: {href: '/app/bg/app/css/images/ports/output_table_active.svg'}});
  const result = await ui.run();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(result.output.node_frame, {stroke: '#71b1e4', selected: true, status: null});
  const {ports} = result.output;
  assert.deepEqual(ports.map(({suffix, kind, optional}) => [suffix, kind, optional]), [
    ['Input_Data-0', 'table', true],
    ['Input_Connection-0', 'connection', false],
    ['Input_Var-0', 'variables', true],
    ['Output_DataTree-0', 'tree', null],
    ['Output_Data-0', 'table', null],
    ['Input_Add', 'add', null],
    ['Input_ControlVar', 'service', null],
  ]);
  assert.deepEqual(ports[0], {
    suffix: 'Input_Data-0', port_id: 'Input_Data-0', direction: 'input', kind: 'table', side: 'left',
    icon: 'optional_input_table_inactive_no_automapping.svg', status: 'inactive', optional: true,
    no_automapping: true, svg_size: {width: 15, height: 24}, rendered_size: {width: 30, height: 48},
  });
  assert.equal(ports[3].side, 'right');
  assert.equal(result.output.menu, null);
  assert.deepEqual(ui.gestures, []);
});

test('PORTS-01 recognizes an Add socket whose current native SVG has no suffix', async () => {
  const ui = fixture();
  const {port, drawing} = ui.addPort('Output_Add', 10, 'add_inactive.svg', 160, 1);
  delete drawing.attrs['data-tid'];
  delete port.FGuid;
  const result = await ui.run();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.ports.map(({kind, suffix, optional, port_id}) => [kind, suffix, optional, port_id]),
    [['add', null, null, null]]);
  assert.deepEqual(ui.gestures, []);
});

test('PORTS-13 observes a table input tooltip and left-click absence before reading and hiding its right-click menu', async () => {
  const ui = fixture();
  const port = ui.addPort('Input_Data-0', 1, 'input_table_inactive.svg', 70);
  const menu = portMenu(ui, port, [
    ['mniConfigurePort', 'x-menu-item-disabled'],
    ['mniEditPortDisplayName'],
    ['mniShowDataPreview', 'bg-menuitem-main', true],
  ], {tooltip: 'Обязательный порт'});
  const result = await ui.run({port_suffix: 'Input_Data-0'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.menu, {
    port_suffix: 'Input_Data-0', port_id: 'Input_Data-0', left_click_opened_menu: false,
    tooltip_optionality: 'required',
    items: [
      {id: 'mniConfigurePort', enabled: false, main: false},
      {id: 'mniEditPortDisplayName', enabled: true, main: false},
    ],
  });
  assert.deepEqual(ui.gestures, ['hover', 'left', 'right', 'hide-owned-menu']);
  assert.equal(menu().style.display, 'none');
});

test('PORTS-09 reads the connection input menu and tooltip with a right click only', async () => {
  const ui = fixture();
  const target = ui.addPort('Input_Connection-0', 6, 'input_connection_error.svg', 70);
  portMenu(ui, target, [['mniConfigurePort'], ['mniEditPortDisplayName']], {tooltip: 'Обязательный порт'});
  const result = await ui.run({port_suffix: 'Input_Connection-0'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.menu.left_click_opened_menu, null);
  assert.equal(result.output.menu.tooltip_optionality, 'required');
  assert.deepEqual(result.output.menu.items.map(item => item.id), ['mniConfigurePort', 'mniEditPortDisplayName']);
  assert.deepEqual(ui.gestures, ['hover', 'right', 'hide-owned-menu']);
});

test('PORTS-03 reads optionality on a variable input tooltip independently of its icon status', async () => {
  const ui = fixture();
  const target = ui.addPort('Input_Var-0', 3, 'optional_input_variable_inactive.svg', 70);
  portMenu(ui, target, [['mniConfigurePort']], {tooltip: 'Необязательный порт'});
  const result = await ui.run({port_suffix: 'Input_Var-0'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.menu.tooltip_optionality, 'optional');
  assert.equal(result.output.ports[0].status, 'inactive');
  assert.equal(result.output.ports[0].optional, true);
  assert.deepEqual(ui.gestures, ['hover', 'right', 'hide-owned-menu']);
});

for (const [suffix, subtype, icon] of [
  ['Output_Data-0', 1, 'output_table_warning.svg'],
  ['Output_Var-0', 3, 'output_variable_warning.svg'],
  ['Output_DataTree-0', 2, 'output_datatree_warning.svg'],
]) {
  test('PORTS-14 observes enabled main Quick Preview on ' + suffix, async () => {
    const ui = fixture();
    const target = ui.addPort(suffix, subtype, icon, 160, 1);
    portMenu(ui, target, [['mniShowDataPreview', 'bg-menuitem-main']]);
    const result = await ui.run({port_suffix: suffix});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.menu.items, [{id: 'mniShowDataPreview', enabled: true, main: true}]);
    assert.equal(result.output.menu.tooltip_optionality, null);
    assert.deepEqual(ui.gestures, ['hover', 'right', 'hide-owned-menu']);
  });
}

for (const [suffix, subtype, icon] of [
  ['Input_Add', 10, 'add_inactive.svg'],
  ['Output_Add', 10, 'add_inactive.svg'],
  ['Input_ControlVar', 4, 'input_variable_inactive.svg'],
  ['Input_Data-0', 1, 'unknown.svg'],
]) {
  test('refuses gestures on an unconfirmed ordinary port ' + suffix, async () => {
    const ui = fixture();
    ui.addPort(suffix, subtype, icon, 70, suffix.startsWith('Output_') ? 1 : 0);
    const result = await ui.run({port_suffix: suffix});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.equal(result.output.package_saved, false);
    assert.match(result.error.message, /choose an ordinary socket/);
    assert.deepEqual(ui.gestures, []);
  });
}

test('refuses an ambiguous visible suffix before touching either port', async () => {
  const ui = fixture();
  ui.addPort('Input_Data-0', 1, 'input_table_inactive.svg', 70);
  ui.addPort('Input_Data-0', 1, 'input_table_inactive.svg', 70);
  const result = await ui.run({port_suffix: 'Input_Data-0'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /Ambiguous visible port suffix/);
  assert.deepEqual(ui.gestures, []);
});

for (const [kind, overlay, reason] of [
  ['menu', 'x-menu', /Close the existing Studio menu/],
  ['mask', 'x-mask', /dialog or mask covers the canvas/],
]) {
  test('leaves a pre-existing ' + kind + ' alone', async () => {
    const ui = fixture();
    ui.addPort('Input_Data-0', 1, 'input_table_inactive.svg', 70);
    const obstruction = ui.addElement(ui.document.body, 'div', {className: overlay});
    const result = await ui.run({port_suffix: 'Input_Data-0'});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.match(result.error.message, reason);
    assert.equal(obstruction.checkVisibility(), true);
    assert.deepEqual(ui.gestures, []);
  });
}

test('never dismisses a right-click menu repointed to a different native port with the same GUID', async () => {
  const ui = fixture();
  const target = ui.addPort('Output_Data-0', 1, 'output_table_warning.svg', 160, 1);
  const menu = portMenu(ui, target, [['mniShowDataPreview']], {owner: {...target.port}});
  const result = await ui.run({port_suffix: 'Output_Data-0'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, false);
  assert.match(result.error.message, /foreign or ambiguous Studio menu/);
  assert.equal(menu().checkVisibility(), true);
  assert.deepEqual(ui.gestures, ['hover', 'right']);
});

test('dismisses the owned menu and stops if a single left click unexpectedly opens an empty menu', async () => {
  const ui = fixture();
  const target = ui.addPort('Input_Data-0', 1, 'input_table_inactive.svg', 70);
  const menu = portMenu(ui, target, [], {opensOnLeft: true, tooltip: 'Обязательный порт'});
  const result = await ui.run({port_suffix: 'Input_Data-0'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /single left click unexpectedly opened/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(menu().checkVisibility(), false);
  assert.deepEqual(ui.gestures, ['hover', 'left', 'hide-owned-menu']);
});

test('stops after hover when the prepared native workflow changes', async () => {
  const ui = fixture();
  const target = ui.addPort('Output_Data-0', 1, 'output_table_warning.svg', 160, 1);
  portMenu(ui, target, []);
  const move = ui.page.mouse.move;
  ui.page.mouse.move = async (...args) => {
    await move(...args);
    ui.controller.Node.data.node = {};
  };
  const result = await ui.run({port_suffix: 'Output_Data-0'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /active Studio workflow changed/);
  assert.deepEqual(ui.gestures, ['hover']);
});

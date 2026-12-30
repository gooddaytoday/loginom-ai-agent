import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function fixture({loseReply = false} = {}) {
  const ui = createStudioFixture({readOnly: true});
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const canvas = ui.addElement(ui.document.body, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  canvas.rect = {x: 0, y: 0, width: 800, height: 600};
  const svg = ui.addElement(canvas, 'svg');
  const layer = ui.addElement(svg, 'g');
  const hoverLayer = ui.addElement(svg, 'g');
  function addGroup(parent, options) {
    const group = ui.addElement(parent, 'g', options);
    Object.defineProperty(group, 'ownerSVGElement', {
      get: () => group.parentElement?.closest('svg') ?? null,
    });
    return group;
  }
  const nodeTid = prefix + ';Graph;Одинаковая метка';
  const nodeDrawing = addGroup(layer, {tid: nodeTid});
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
    execute: async code => {
      if (code.includes('function workspaceUiCapability(')) {
        const tabTid = ui.main.Items.Workspace.getActiveTab().tab.el.dom.getAttribute('data-tid');
        return {
          status: 'SUCCEEDED', action_key: 'workspace.observe', action_revision: '1',
          operation_id: 'observe-ports', phase: 'observed', effect_possible: false, error: null, trace: [],
          output: {
            origin: ui.globals.location.origin, loginom_build: '7.4.2', authenticated: true,
            workflow_ref: {tab_tid: tabTid, prefix: 'MF;TF-' + tabTid.split('-').at(-1)}, ui: {elements: []},
          },
        };
      }
      const outcome = await runInNewContext(code)(ui.page);
      if (loseReply && code.includes('function browserReceipt(') && !code.includes('"receipt_read":true')) {
        loseReply = false;
        throw Error('Fixture reply lost');
      }
      return outcome;
    },
  });
  function addPort(suffix, subtype, asset, x, direction = 0) {
    const port = {FGuid: suffix, parent: node, FType: direction, FSubType: subtype, FCell: {parent: node.FCell}};
    node.FPorts[0].FCollection.push(port);
    const drawing = addGroup(layer, {tid: nodeTid + ';' + suffix});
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
  return {...ui, canvas, model, graph, diagrams, nodes, node, layer, hoverLayer, nodeTid, addGroup, addPort, run, gestures, runtime};
}

function portMenu(ui, target, items, {
  tooltip, hoverIcon, splitHover = false, moveMarked = false, markedHoverOnClick = false,
  owner = target.port, opensOnLeft = false,
} = {}) {
  const {port, drawing} = target;
  let {image} = target;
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
    if (splitHover) {
      if (moveMarked) {
        ui.hoverLayer.appendChild(drawing);
      } else {
        const marked = ui.addGroup(ui.hoverLayer, {tid: drawing.getAttribute('data-tid')});
        marked.rect = drawing.rect;
        const originalImage = image;
        image = ui.addElement(marked, 'image', {attrs: originalImage.attrs});
        image.rect = originalImage.rect;
        drawing.remove();
      }
      const overlay = ui.addGroup(ui.layer);
      overlay.rect = drawing.rect;
      const highlight = ui.addElement(overlay, 'image', {attrs: {
        ...image.attrs, href: '/app/bg/app/css/images/ports/' + hoverIcon,
      }});
      highlight.rect = image.rect;
      ui.diagrams.set(port.FCell, overlay);
    } else if (hoverIcon) {
      image.attrs.href = '/app/bg/app/css/images/ports/' + hoverIcon + '?v=1';
    }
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
    if (button === 'right' && markedHoverOnClick) {
      image.setAttribute('href', '/app/bg/app/css/images/ports/' + hoverIcon);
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
  ], {tooltip: 'Обязательный порт', hoverIcon: 'input_table_hover.svg'});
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
  assert.equal(result.output.ports[0].status, 'inactive');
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

for (const [suffix, subtype, iconKind, status, splitHover, moveMarked, markedHoverOnClick] of [
  ['Output_Data-0', 1, 'table', 'warning', true],
  ['Output_Data-0', 1, 'table', 'warning', true, true],
  ['Output_Data-0', 1, 'table', 'warning', true, false, true],
  ['Output_Var-0', 3, 'variable', 'inactive', true],
  ['Output_DataTree-0', 2, 'datatree', 'warning', false],
]) {
  const label = suffix + (moveMarked ? ' after moving its tagged group' : '')
    + (markedHoverOnClick ? ' when its tagged icon switches to hover after right click' : '');
  test('PORTS-14 observes enabled main Quick Preview on ' + label, async () => {
    const ui = fixture();
    const target = ui.addPort(suffix, subtype, `output_${iconKind}_${status}.svg`, 160, 1);
    if (splitHover) target.image.rect = target.drawing.rect = {x: 160, y: 110, width: 15, height: 24};
    const menu = portMenu(ui, target, [['mniShowDataPreview', 'bg-menuitem-main']], {
      hoverIcon: `output_${iconKind}_hover.svg`, splitHover, moveMarked, markedHoverOnClick,
    });
    const result = await ui.run({port_suffix: suffix});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(result.output.menu.items, [{id: 'mniShowDataPreview', enabled: true, main: true}]);
    assert.equal(result.output.menu.tooltip_optionality, null);
    assert.equal(result.output.ports[0].status, status);
    assert.equal(result.output.package_saved, false);
    assert.deepEqual(ui.gestures, ['hover', 'right', 'hide-owned-menu']);
    assert.equal(menu().checkVisibility(), false);
  });
}

for (const [suffix, subtype, icon] of [
  ['Input_Add', 10, 'add_inactive.svg'],
  ['Output_Add', 10, 'add_inactive.svg'],
  ['Input_ControlVar', 4, 'input_variable_inactive.svg'],
  ['Input_Data-0', 1, 'unknown.svg'],
  ['Input_Data-0', 1, 'input_table_hover.svg'],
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

test('refuses a different port kind shown after hover before clicking', async () => {
  const ui = fixture();
  const target = ui.addPort('Output_Data-0', 1, 'output_table_warning.svg', 160, 1);
  portMenu(ui, target, [], {hoverIcon: 'output_variable_hover.svg'});
  const result = await ui.run({port_suffix: 'Output_Data-0'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /original visible port changed/);
  assert.deepEqual(ui.gestures, ['hover']);
});

test('refuses a substituted native cell even when the hover icon and suffix still match', async () => {
  const ui = fixture();
  const target = ui.addPort('Output_Data-0', 1, 'output_table_warning.svg', 160, 1);
  portMenu(ui, target, [], {hoverIcon: 'output_table_hover.svg', splitHover: true});
  const move = ui.page.mouse.move;
  ui.page.mouse.move = async (...args) => {
    await move(...args);
    target.port.FCell = {...target.port.FCell};
  };
  const result = await ui.run({port_suffix: 'Output_Data-0'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /original native port or scenario changed/);
  assert.deepEqual(ui.gestures, ['hover']);
});

test('refuses a native port drawing in a different layer of the same SVG before hovering', async () => {
  const ui = fixture();
  const target = ui.addPort('Output_Data-0', 1, 'output_table_warning.svg', 160, 1);
  ui.hoverLayer.appendChild(target.drawing);
  const result = await ui.run({port_suffix: 'Output_Data-0'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.match(result.error.message, /visible port does not match the native node/);
  assert.deepEqual(ui.gestures, []);
});

for (const [label, change, reason] of [
  ['only the native highlight remains', ({hit}) => hit.parentElement.remove(),
    /original visible port changed/],
  ['the tagged group belongs to another node', ({hit}) => {
    hit.parentElement.setAttribute('data-tid', 'OtherNode;Output_Data-0');
  }, /original visible port changed/],
  ['the tagged group belongs to another SVG within the canvas', ({ui, hit}) => {
    const otherSvg = ui.addElement(ui.canvas, 'svg');
    ui.addElement(otherSvg, 'g').appendChild(hit.parentElement);
  }, /visible port does not match the native node/],
  ['the tagged group is outside the canvas', ({ui, hit}) => {
    ui.document.body.appendChild(hit.parentElement);
  }, /original visible port changed/],
  ['the native highlight belongs to another layer of the same SVG', ({ui, highlight}) => {
    ui.hoverLayer.appendChild(highlight.parentElement);
  }, /visible port does not match the native node/],
  ['another group takes the tag while the original group remains connected', ({ui, drawing}) => {
    delete drawing.attrs['data-tid'];
    ui.layer.appendChild(drawing);
  }, /original visible port changed/],
  ['two visible groups have the exact tag', ({ui, hit}) => {
    const duplicate = ui.addElement(ui.layer, 'g', {tid: hit.parentElement.getAttribute('data-tid')});
    duplicate.rect = hit.parentElement.rect;
  }, /Ambiguous visible drawings/],
  ['the tagged icon disagrees with the native highlight', ({hit}) => {
    hit.setAttribute('href', '/app/bg/app/css/images/ports/output_variable_warning.svg');
  }, /original visible port changed/],
  ['the tagged icon switches to hover', ({hit}) => {
    hit.setAttribute('href', '/app/bg/app/css/images/ports/output_table_hover.svg');
  }, /Align the tagged output/],
  ['the highlight is offset from the tagged group', ({highlight}) => {
    highlight.rect = {...highlight.rect, x: highlight.rect.x + 1};
  }, /Align the tagged output/],
  ['the group rectangles differ with aligned images', ({hit}) => {
    const group = hit.parentElement;
    group.rect = {...group.rect, x: group.rect.x + 1};
  }, /Align the tagged output/],
  ['the pointer hits the highlight instead of the tagged image', ({ui, highlight, port}) => {
    ui.document.elementFromPoint = () => highlight;
    ui.graph.getCellAt = () => port.FCell;
  }, /outside the viewport or covered/],
  ['graph hit-testing finds another cell', ({ui, port}) => {
    ui.graph.getCellAt = () => ({...port.FCell});
  }, /outside the viewport or covered/],
]) {
  test('PORTS-14 refuses before clicking when ' + label, async () => {
    const ui = fixture();
    const target = ui.addPort('Output_Data-0', 1, 'output_table_warning.svg', 160, 1);
    portMenu(ui, target, [], {hoverIcon: 'output_table_hover.svg', splitHover: true});
    const move = ui.page.mouse.move;
    ui.page.mouse.move = async (x, y) => {
      await move(x, y);
      const {port, drawing} = target;
      const hit = ui.document.elementFromPoint(x, y);
      const highlight = ui.graph.view.getState(port.FCell).shape.node.querySelectorAll('image')[0];
      change({ui, port, drawing, hit, highlight});
    };
    const result = await ui.run({port_suffix: 'Output_Data-0'});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.match(result.error.message, reason);
    assert.deepEqual(ui.gestures, ['hover']);
  });
}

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
  const menu = portMenu(ui, target, [['mniShowDataPreview']], {
    owner: {...target.port}, hoverIcon: 'output_table_hover.svg', splitHover: true,
  });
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

for (const [label, change, reason] of [
  ['its icon becomes unknown', hit => {
    hit.setAttribute('href', '/app/bg/app/css/images/ports/unknown.svg');
  }, /original visible port changed/],
  ['its icon switches to hover but the group shifts', hit => {
    hit.setAttribute('href', '/app/bg/app/css/images/ports/output_table_hover.svg');
    const marked = hit.parentElement;
    marked.rect = {...marked.rect, x: marked.rect.x + 1};
  }, /Align the tagged output/],
]) {
  test('PORTS-14 dismisses the owned menu and refuses readback after right click when ' + label, async () => {
    const ui = fixture();
    const target = ui.addPort('Output_Data-0', 1, 'output_table_warning.svg', 160, 1);
    const menu = portMenu(ui, target, [['mniShowDataPreview']], {
      hoverIcon: 'output_table_hover.svg', splitHover: true,
    });
    const click = ui.page.mouse.click;
    ui.page.mouse.click = async (x, y, options) => {
      await click(x, y, options);
      change(ui.document.elementFromPoint(x, y));
    };
    const result = await ui.run({port_suffix: 'Output_Data-0'});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.match(result.error.message, reason);
    assert.equal(result.cleanup_complete, true);
    assert.equal(menu().checkVisibility(), false);
    assert.deepEqual(ui.gestures, ['hover', 'right', 'hide-owned-menu']);
  });
}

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

test('recovers a tab-switch refusal only after returning to the prepared canvas with the menu closed', async () => {
  const ui = fixture();
  const target = ui.addPort('Output_Data-0', 1, 'output_table_warning.svg', 160, 1);
  const menu = portMenu(ui, target, [['mniShowDataPreview']]);
  const otherTab = ui.addElement(ui.document.body, 'div', {tid: 'MF;Workspace;t.br;tb-2', className: 'x-tab'});
  const workspace = ui.main.Items.Workspace;
  const click = ui.page.mouse.click;
  ui.page.mouse.click = async (...args) => {
    await click(...args);
    ui.tab.className = 'x-tab';
    otherTab.className = 'x-tab x-tab-active';
    workspace.getActiveTab = () => ({tab: {el: {dom: otherTab}}, Controller: {}});
    menu().style.display = 'none';
  };
  const result = await ui.run({port_suffix: 'Output_Data-0'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, false);
  assert.match(result.error.message, /original Studio session is unavailable/);
  assert.deepEqual(ui.gestures, ['hover', 'right']);

  const inspect = () => ui.runtime.inspect({operationId: result.operation_id});
  const held = await inspect();
  assert.equal(held.output.state, 'pending');
  assert.deepEqual(held.output.recovery_options, ['accept_observed_state']);
  const observe = async () => {
    const observation = await ui.runtime.observe({scope: 'roots'});
    assert.equal(observation.status, 'SUCCEEDED', JSON.stringify(observation));
    assert.ok(observation.output.workflow_ref, JSON.stringify(observation));
    return observation;
  };
  const recover = (observation, recoveryOperationId) => ui.runtime.recover(result.operation_id, {
    strategy: 'accept_observed_state', observationId: observation.output.observation_id, recoveryOperationId,
  });
  const wrongTab = await observe();
  assert.equal(wrongTab.output.workflow_ref.tab_tid, otherTab.getAttribute('data-tid'));
  await assert.rejects(() => recover(wrongTab, 'other-tab'), /Observe the original module tab/);

  otherTab.className = 'x-tab';
  ui.tab.className = 'x-tab x-tab-active';
  workspace.getActiveTab = () => ui.card;
  menu().style.display = '';
  const originalTab = await observe();
  await assert.rejects(() => recover(originalTab, 'still-open'), /menu.*open/i);
  assert.equal(menu().checkVisibility(), true);
  const foreign = ui.addElement(ui.document.body, 'div', {tid: 'mn', className: 'x-menu'});
  await assert.rejects(() => recover(originalTab, 'ambiguous'), /menu.*open/i);
  assert.equal(foreign.checkVisibility(), true);
  assert.equal((await inspect()).output.state, 'pending');
  await assert.rejects(() => ui.run({operation_id: 'next-inspection'}), /pending Dock operation/);

  menu().style.display = 'none';
  foreign.remove();
  const recovered = await recover(await observe(), 'menu-closed');
  assert.equal(recovered.operation_id, result.operation_id);
  assert.equal(recovered.status, 'NOT_APPLIED');
  assert.equal(recovered.effect_possible, false);
  assert.equal(recovered.cleanup_complete, true);
  assert.equal(recovered.error.code, result.error.code);
  assert.match(recovered.error.message, /original Studio session is unavailable/);
  assert.equal((await inspect()).output.state, 'resolved');
  assert.equal((await ui.run({operation_id: 'next-inspection'})).status, 'SUCCEEDED');
  assert.deepEqual(ui.gestures, ['hover', 'right']);
});

test('inspection reconciles a lost successful reply without repeating the menu probe', async () => {
  const ui = fixture({loseReply: true});
  const target = ui.addPort('Output_Data-0', 1, 'output_table_warning.svg', 160, 1);
  portMenu(ui, target, [['mniShowDataPreview']], {hoverIcon: 'output_table_hover.svg', splitHover: true});
  const result = await ui.run({port_suffix: 'Output_Data-0'});
  assert.equal(result.status, 'AMBIGUOUS');
  const inspected = await ui.runtime.inspect({operationId: result.operation_id});
  assert.equal(inspected.output.state, 'resolved', JSON.stringify(inspected));
  assert.equal(inspected.output.outcome.status, 'SUCCEEDED');
  assert.deepEqual(inspected.output.outcome.output.menu.items, [{id: 'mniShowDataPreview', enabled: true, main: false}]);
  assert.deepEqual(ui.gestures, ['hover', 'right', 'hide-owned-menu']);
});

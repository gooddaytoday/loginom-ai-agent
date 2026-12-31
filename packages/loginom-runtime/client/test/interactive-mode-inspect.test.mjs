import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function fixture() {
  const studio = createStudioFixture({readOnly:true});
  const {addElement, controller, document, page, workspaceContext} = studio;
  const {workflowRef} = workspaceContext.studioWorkspace.metadata;
  const prefix = workflowRef.prefix;
  const base = prefix + ';ModelForm';
  const form = addElement(document.body, 'div', {tid:base});
  const canvas = addElement(form, 'div', {tid:base + ';cmpDiagram'});
  canvas.rect = {x:0, y:80, width:800, height:600};
  Object.assign(canvas, {scrollLeft:0, scrollTop:0});
  controller.FController.FView.el.dom = form;
  let cells = [];
  const nodes = [];
  const graph = {
    container:canvas, getSelectionCells:() => cells, view:{getState:cell => ({shape:{node:cell.drawing}})},
    getCellAt(x, y) {
      const hit = document.elementFromPoint(x + canvas.rect.x, y + canvas.rect.y);
      const port = nodes.flatMap(node => node.FPorts?.flatMap(group => group.FCollection) ?? [])
        .find(({FCell}) => FCell.drawing.contains(hit));
      if (port) return port.FCell;
      return nodes.find(({FCell}) => {
        const rect = FCell.drawing.rect;
        return x >= rect.x && x <= rect.x + rect.width
          && y >= rect.y - canvas.rect.y && y <= rect.y + rect.height - canvas.rect.y;
      })?.FCell;
    },
  };
  function addNode(id, label, x, stroke) {
    const tid = prefix + ';Graph;' + label;
    const drawing = addElement(canvas, 'g', {tid});
    drawing.rect = {x, y:150, width:64, height:50};
    const border = addElement(drawing, 'rect', {attrs:{stroke}});
    border.rect = drawing.rect;
    const outputs = [];
    const node = {FGuid:id, FCell:{drawing}, FPorts:[{FCollection:[]}, {FCollection:outputs}]};
    nodes.push(node);
    return {node, border, drawing, icon(name, image, y = 152) {
      const group = addElement(canvas, 'g', {tid:tid + ';' + name});
      group.rect = {x:x + 68, y, width:12, height:12};
      const icon = addElement(group, 'image', {attrs:{href:'/assets/' + image + '.svg'}});
      icon.rect = group.rect;
      const kind = /^Output_(Data|Var)-(\d+)$/.exec(name);
      const port = kind && {FType:1, FSubType:kind[1] === 'Data' ? 1 : 3, FPortIndex:Number(kind[2]),
        FGuid:id + '-' + name, data:{}, parent:node, FCell:{parent:node.FCell, drawing:group}};
      if (port) outputs.push(port);
      return {group, icon, port};
    }};
  }
  controller.FController.FDiagram = {FmxGraph:graph, FNodes:{FCollection:nodes},
    SelectItems:() => assert.fail('Inspection must leave selection alone')};
  const button = (name, tooltip, ext = {}) => addElement(form, 'button', {
    tid:base + ';' + name, attrs:{'data-qtip':tooltip}, ext,
  });
  button('btnWorkFlow', '', {pressed:true});
  studio.main.Save = studio.main.SaveAs = () => assert.fail('Inspection must not save');
  page.mouse = {click:() => assert.fail('Inspection must not click'), move:() => assert.fail('Inspection must not hover')};
  page.keyboard = {press:() => assert.fail('Inspection must not press keys')};
  const evaluate = page.evaluate.bind(page);
  page.evaluate = async (...args) => {
    try {
      return await evaluate(...args);
    } catch (error) {
      throw new Error(`page.evaluate: Error: ${error.message}\n    at evaluate (<anonymous>)`);
    }
  };
  const runtime = createActionRuntime({
    pinned:{actions:new Map(), selectors:new Map()}, ...workspaceContext,
    execute:code => runInNewContext(code, {})(page),
  });
  let id = 0;
  return {...studio, addNode, button, canvas, form, graph, nodes, prefix, select:selection => { cells = selection; },
    run(params = {}) {
      const op = findStudioOp('dock_interactive_mode_inspect');
      assert.ok(op?.enabled({userProfile:true}), 'Interactive inspector is registered in the user profile');
      assert.equal(op.tool.annotations.readOnlyHint, true);
      assert.equal(op.mutates_package, false);
      return runtime.runStudioOp(op, {
        document_id:studio.prep.id, workflow_id:workflowRef.workflow_id, operation_id:'interactive-' + ++id, ...params,
      }).catch(error => runtime.requestFailure(error));
    },
  };
}

test('reads commands and live DOM tooltips for current selection in a read-only scenario', async () => {
  const f = fixture();
  const first = {FGuid:'node-a', FCell:{}};
  const second = {FGuid:'node-b', FCell:{}};
  f.nodes.push(first, second);
  f.select([first.FCell]);
  const toggle = f.button('btnToggleActivateCurrent', 'Выполнить узел (F9)', {tooltip:'Деактивировать узел'});
  const teach = f.button('btnRetrain', 'Обучить узел');
  const mode = f.button('btnBatchMode', 'Настроить режим активации узла');
  f.button('btnActivateAll', 'Выполнить все');
  const before = await f.run();
  assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before.error));
  assert.equal(before.effect_possible, false);
  assert.equal(before.output.package_saved, false);
  assert.deepEqual(before.output.selection, {cell_count:1, node_ids:['node-a']});
  assert.deepEqual(before.output.commands.btnToggleActivateCurrent,
    {visible:true, availability:'available', tooltip:'Выполнить узел (F9)'});
  assert.equal(before.output.commands.btnRetrain.availability, 'available');
  assert.equal(before.output.commands.btnBatchMode.availability, 'available');
  assert.equal(before.output.target, null);

  toggle.setAttribute('data-qtip', 'Деактивировать узел');
  assert.equal((await f.run()).output.commands.btnToggleActivateCurrent.tooltip, 'Деактивировать узел');
  toggle.disabled = true;
  teach.setAttribute('aria-disabled', 'true');
  mode.style.display = 'none';
  for (const cells of [[], [first.FCell, second.FCell], [{}]]) {
    f.select(cells);
    const after = await f.run();
    assert.equal(after.status, 'SUCCEEDED', JSON.stringify(after.error));
    assert.deepEqual(after.output.selection, {
      cell_count:cells.length, node_ids:cells.length === 2 ? ['node-a', 'node-b'] : [],
    });
    assert.equal(after.output.commands.btnToggleActivateCurrent.availability, 'disabled');
    assert.equal(after.output.commands.btnRetrain.availability, 'disabled');
    assert.deepEqual(after.output.commands.btnBatchMode,
      {visible:false, availability:'unavailable', tooltip:'unknown'});
    assert.equal(after.output.commands.btnActivateAll.availability, 'available');
  }
});

test('preserves the three dots in the disabled batch mode tooltip with no selection', async () => {
  const f = fixture();
  const tooltip = 'Настроить режим активации узла...';
  const mode = f.button('btnBatchMode', tooltip, {disabled:true});
  f.button('btnActivateAll', tooltip);

  const result = await f.run();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(result.output.selection, {cell_count:0, node_ids:[]});
  assert.equal(result.output.target, null);
  assert.deepEqual(result.output.commands.btnBatchMode,
    {visible:true, availability:'disabled', tooltip});
  assert.equal(result.output.commands.btnActivateAll.tooltip, 'unknown');

  mode.setAttribute('data-qtip', 'Настроить режим активации узла');
  assert.equal((await f.run()).output.commands.btnBatchMode.tooltip, 'Настроить режим активации узла');

  mode.setAttribute('data-qtip', tooltip + ' (F9)');
  assert.equal((await f.run()).output.commands.btnBatchMode.tooltip, 'unknown');
});

test('observes an exact target independently of the selected node', async () => {
  const f = fixture();
  const selected = f.addNode('node-a', 'SameLabel', 100, '#71b1e4');
  const target = f.addNode('node-b', 'SameLabel@0', 260, '#39b54a');
  f.select([selected.node.FCell]);
  f.button('btnToggleActivateCurrent', 'Выполнить узел');
  selected.icon('Output_Data-0', 'output_table_inactive');
  target.icon('Output_Data-0', 'output_table_active');
  target.icon('Output_Var-1', 'output_variable_warning', 170);
  target.icon('Output_Data-10', 'output_table_inactive', 188);
  target.icon('Input_Data-0', 'input_table_error', 206);
  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.selection, {cell_count:1, node_ids:['node-a']});
  assert.equal(result.output.commands.btnToggleActivateCurrent.tooltip, 'Выполнить узел');
  assert.equal(result.output.target.node_id, 'node-b');
  assert.equal(result.output.target.execution, 'active');
  assert.deepEqual(result.output.target.outputs, [
    {port:'Output_Data-0', state:'active'},
    {port:'Output_Data-10', state:'inactive'},
    {port:'Output_Var-1', state:'warning'},
  ]);
});

test('reads exact output and execution signals for compound Studio node labels', async t => {
  for (const label of [
    'cols:_Category;__rows:_Region;__cells:_Amount',
    'Дубликаты:__out:_Value_Amount;_in:_Key_(+1)',
    'a;b;c;Output_Data-0',
  ]) {
    await t.test(label, async () => {
      const f = fixture();
      const selected = f.addNode('node-a', label.slice(0, label.indexOf(';')), 100, '#71b1e4');
      const target = f.addNode('node-b', label, 260, '#ff0000');
      const selection = [selected.node.FCell];
      f.select(selection);
      f.document.activeElement = f.canvas;
      selected.icon('ControlStop', 'stop', 170);
      selected.icon('Output_Data-0', 'output_table_active');
      target.icon('Output_Data-0', 'output_table_warning');
      target.icon('Output_Var-1', 'output_variable_error', 170);
      target.icon('Status', 'status', 188);

      const result = await f.run({node_id:'node-b'});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(result.output.target, {node_id:'node-b', border:'error', execution:'error',
        stop_visible:false, status_icon_visible:true, outputs:[
          {port:'Output_Data-0', state:'warning'}, {port:'Output_Var-1', state:'error'},
        ]});
      assert.deepEqual(result.output.selection, {cell_count:1, node_ids:['node-a']});
      assert.equal(result.effect_possible, false);
      assert.equal(result.output.package_saved, false);
      assert.equal(f.graph.getSelectionCells(), selection);
      assert.equal(f.document.activeElement, f.canvas);
    });
  }
});

function outputCollision(label = 'a;b;c;Output_Data-0') {
  const f = fixture();
  const first = f.addNode('node-a', 'a;b;c', 100, '#39b54a');
  const second = f.addNode('node-b', label, 260, '#ff0000');
  const output = first.icon('Output_Data-0', 'output_table_active');
  const secondOutput = second.icon('Output_Data-0', 'output_table_warning');
  return {f, first, second, output, secondOutput};
}

function outputAfterPreview({f, secondOutput}, {tagged = true, wrapped = false} = {}) {
  const {group, icon, port} = secondOutput;
  const tag = group.getAttribute('data-tid');
  delete group.attrs['data-tid'];
  icon.setAttribute('href', '/assets/output_table_hover.svg');
  const drawings = [...f.canvas.children];
  const svg = f.addElement(f.canvas, 'svg');
  svg.rect = f.canvas.rect;
  for (const drawing of drawings) svg.appendChild(drawing);
  const wrapper = wrapped ? f.addElement(svg, 'g', {tid:tag}) : null;
  if (wrapper) wrapper.rect = {...group.rect};
  const image = f.addElement(wrapper ?? svg, 'image', {
    tid:tagged ? tag : undefined, attrs:{href:'/assets/output_table_hover.svg'},
  });
  group.ownerSVGElement = image.ownerSVGElement = svg;
  image.namespaceURI = 'http://www.w3.org/2000/svg';
  image.rect = {...group.rect};
  const diagram = f.controller.FController.FDiagram;
  diagram.TestIdentifier = {GetId:cell => cell === port.FCell ? tag : null};
  const getCellAt = f.graph.getCellAt;
  f.graph.getCellAt = (x, y) => {
    const {x:left, y:top, width, height} = group.rect;
    const canvasX = x + f.canvas.rect.x;
    const canvasY = y + f.canvas.rect.y;
    if (canvasX >= left && canvasX < left + width && canvasY >= top && canvasY < top + height) return port.FCell;
    return getCellAt(x, y);
  };
  return {image, svg, tag, wrapper};
}

test('reads the selected output after preview when sibling nodes share a port GUID and the wrapper carries the tag',
  () => assertOutputAfterPreview({tagged:false, wrapped:true, sharedGuid:true}));

test('reads the selected output after preview with each observed change in isolation', async t => {
  await t.test('shared port GUID across nodes', () => assertOutputAfterPreview({tagged:false, sharedGuid:true}));
  await t.test('exact native tag on the wrapper', () => assertOutputAfterPreview({tagged:false, wrapped:true}));
});

test('reads the selected output beneath its separate SVG image after preview', async t => {
  for (const tagged of [true, false]) {
    await t.test(tagged ? 'exact native tag' : 'no data-tid', () => assertOutputAfterPreview({tagged}));
  }
});

async function assertOutputAfterPreview({tagged, wrapped, sharedGuid}) {
  const pair = outputCollision();
  const {f, second, output, secondOutput} = pair;
  if (sharedGuid) secondOutput.port.FGuid = output.port.FGuid;
  output.icon.setAttribute('href', '/assets/output_table_warning.svg');
  secondOutput.icon.setAttribute('href', '/assets/output_table_active.svg');
  second.border.setAttribute('stroke', '#71b1e4');
  const selection = [second.node.FCell, secondOutput.port.FCell];
  const data = Object.freeze(secondOutput.port.data);
  f.select(selection);
  f.document.activeElement = f.canvas;
  const neighbor = await f.run({node_id:'node-a'});
  assert.equal(neighbor.status, 'SUCCEEDED', JSON.stringify(neighbor.error));
  assert.deepEqual(neighbor.output.target.outputs, [{port:'Output_Data-0', state:'warning'}]);
  const before = await f.run({node_id:'node-b'});
  assert.equal(before.status, 'SUCCEEDED', JSON.stringify(before.error));
  assert.deepEqual(before.output.target.outputs, [{port:'Output_Data-0', state:'active'}]);

  const {image, tag, wrapper} = outputAfterPreview(pair, {tagged, wrapped});
  const identifier = f.controller.FController.FDiagram.TestIdentifier;
  const getId = identifier.GetId;
  identifier.GetId = cell => cell === output.port.FCell ? output.group.getAttribute('data-tid') : getId(cell);
  assert.equal(image.getAttribute('data-tid'), tagged ? tag : null);
  if (wrapped) assert.equal(wrapper.getAttribute('data-tid'), tag);
  assert.ok(image.ownerSVGElement);
  assert.equal(image.ownerSVGElement, secondOutput.group.ownerSVGElement);
  assert.equal(secondOutput.group.contains(image), false);
  assert.equal(f.document.elementFromPoint(image.rect.x + 6, image.rect.y + 6), image);
  assert.equal(f.graph.getCellAt(image.rect.x + 6, image.rect.y + 6 - f.canvas.rect.y), secondOutput.port.FCell);
  const after = await f.run({node_id:'node-b'});
  assert.equal(after.status, 'SUCCEEDED', JSON.stringify(after.error));
  assert.deepEqual(after.output.target, {node_id:'node-b', border:'selected', execution:'unknown',
    stop_visible:false, status_icon_visible:false, outputs:[{port:'Output_Data-0', state:'unknown'}]});
  assert.deepEqual(after.output.selection, {cell_count:2, node_ids:['node-b']});
  assert.equal(after.effect_possible, false);
  assert.equal(after.output.package_saved, false);
  assert.equal(f.graph.getSelectionCells(), selection);
  assert.equal(f.document.activeElement, f.canvas);
  assert.equal(secondOutput.port.data, data);

  // The hover image is still on top when a stale active icon is underneath.
  secondOutput.icon.setAttribute('href', '/assets/output_table_active.svg');
  const stale = await f.run({node_id:'node-b'});
  assert.equal(stale.status, 'SUCCEEDED', JSON.stringify(stale.error));
  assert.deepEqual(stale.output.target, after.output.target);
}

test('refuses a separate preview image with conflicting port evidence', async t => {
  for (const [problem, change, wrapped = false] of [
    ['untagged active image', ({image}) => image.setAttribute('href', '/assets/output_table_active.svg')],
    ['wrong hover kind', ({image}) => image.setAttribute('href', '/assets/output_variable_hover.svg')],
    ['different owner SVG', ({f, image}) => {
      const svg = f.addElement(f.canvas, 'svg');
      svg.rect = image.rect;
      svg.appendChild(image);
      image.ownerSVGElement = svg;
    }],
    ['missing owner SVG', ({image, secondOutput}) => {
      image.ownerSVGElement = secondOutput.group.ownerSVGElement = null;
    }],
    ['foreign tagged ancestor', ({f, image, svg}) => {
      const wrapper = f.addElement(svg, 'g', {tid:f.prefix + ';Graph;Other'});
      wrapper.rect = image.rect;
      wrapper.appendChild(image);
    }],
    ['foreign body drawing', ({f, first, image, svg}) => {
      const bodyTag = first.drawing.getAttribute('data-tid');
      const identifier = f.controller.FController.FDiagram.TestIdentifier;
      const getId = identifier.GetId;
      identifier.GetId = cell => cell === first.node.FCell ? bodyTag : getId(cell);
      delete first.drawing.attrs['data-tid'];
      svg.appendChild(first.drawing).appendChild(image);
    }],
    ['foreign output drawing', ({output, image, svg}) => {
      delete output.group.attrs['data-tid'];
      svg.appendChild(output.group).appendChild(image);
    }],
    ['foreign input drawing', ({f, first, image, svg}) => {
      const drawing = f.addElement(svg, 'g');
      drawing.rect = image.rect;
      drawing.appendChild(image);
      first.node.FPorts[0].FCollection.push({FType:0, FCell:{drawing}});
    }],
    ['empty output tag', ({image}) => image.setAttribute('data-tid', '')],
    ['foreign output tag', ({first, image}) => {
      const {group} = first.icon('Output_Data-1', 'output_table_active', 170);
      image.setAttribute('data-tid', group.getAttribute('data-tid'));
    }],
    ['foreign graph cell', ({f, output, secondOutput}) => {
      const getCellAt = f.graph.getCellAt;
      f.graph.getCellAt = (x, y) => {
        const cell = getCellAt(x, y);
        return cell === secondOutput.port.FCell ? output.port.FCell : cell;
      };
    }],
    ['missing native tag', ({f}) => { delete f.controller.FController.FDiagram.TestIdentifier; }],
    ['unknown image namespace', ({image}) => { image.namespaceURI = 'http://www.w3.org/1999/xhtml'; }],
    ['second real output', ({second}) => second.icon('Output_Data-0', 'output_table_error', 170)],
    ['shared port GUID within one node', ({second, secondOutput}) => {
      const {port} = second.icon('Output_Data-1', 'output_table_warning', 170);
      port.FGuid = secondOutput.port.FGuid;
    }, true],
    ['unclaimed duplicate tag', ({f, image, tag}) => {
      const duplicate = f.addElement(f.canvas, 'g', {tid:tag});
      duplicate.rect = {...image.rect, y:170};
    }],
    ['conflicting native tag from another port', ({f, first, tag}) => {
      const {port} = first.icon('Output_Data-1', 'output_table_active', 170);
      const identifier = f.controller.FController.FDiagram.TestIdentifier;
      const getId = identifier.GetId;
      identifier.GetId = cell => cell === port.FCell ? tag : getId(cell);
    }],
    ['conflicting tag from another node', ({f, tag}) => {
      f.addNode('node-c', tag.slice((f.prefix + ';Graph;').length), 460, '#9a9faf');
    }],
    ['ambiguous output owner', ({first, secondOutput}) => {
      first.node.FPorts[1].FCollection.push(secondOutput.port);
    }],
    ['third-party copy of the wrapper tag', ({f, image, svg, tag}) => {
      const duplicate = f.addElement(svg, 'g', {tid:tag});
      duplicate.rect = {...image.rect, y:170};
    }, true],
    ['two ancestors with the native tag', ({f, image, wrapper, tag}) => {
      const inner = f.addElement(wrapper, 'g', {tid:tag});
      inner.rect = image.rect;
      inner.appendChild(image);
    }, true],
    ['empty ancestor tag', ({f, image, wrapper}) => {
      const inner = f.addElement(wrapper, 'g', {attrs:{'data-tid':''}});
      inner.rect = image.rect;
      inner.appendChild(image);
    }, true],
  ]) {
    await t.test(problem, async () => {
      const pair = outputCollision();
      const layer = outputAfterPreview(pair, {tagged:false, wrapped});
      change({...pair, ...layer});
      await assertCollisionRefused(pair.f, 'node-b', 'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED');
    });
  }
});

test('refuses a tagged preview wrapper containing a graph drawing', async t => {
  for (const [role, getDrawing] of [
    ['foreign body', ({first}) => first.drawing],
    ['foreign output', ({output}) => output.group],
    ['foreign input', ({f, first, svg}) => {
      const drawing = f.addElement(svg, 'g');
      drawing.rect = {x:90, y:152, width:12, height:12};
      first.node.FPorts[0].FCollection.push({FType:0, FCell:{drawing}});
      return drawing;
    }],
    ['foreign order output', ({f, first, svg}) => {
      const drawing = f.addElement(svg, 'g');
      drawing.rect = {x:168, y:170, width:12, height:12};
      first.node.FOrderOutputPort = {FType:1, FSubType:9, FCell:{drawing}};
      return drawing;
    }],
    ['foreign order input', ({f, first, svg}) => {
      const drawing = f.addElement(svg, 'g');
      drawing.rect = {x:90, y:170, width:12, height:12};
      first.node.FOrderInputPort = {FType:0, FSubType:9, FCell:{drawing}};
      return drawing;
    }],
    ['base output', ({secondOutput}) => secondOutput.group],
  ]) {
    await t.test(role, async () => {
      const pair = outputCollision();
      const {f, secondOutput} = pair;
      const layer = outputAfterPreview(pair, {tagged:false, wrapped:true});
      const {image, wrapper} = layer;
      wrapper.appendChild(getDrawing({...pair, ...layer}));
      wrapper.appendChild(image);
      assert.equal(secondOutput.group.contains(image), false);
      assert.equal(f.document.elementFromPoint(image.rect.x + 6, image.rect.y + 6), image);
      await assertCollisionRefused(f, 'node-b', 'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED');
    });
  }
});

test('refuses to inspect a preview hover while the graph is blocked', async t => {
  for (const [blocker, show] of [
    ['dialog', f => f.showErrorDialog()],
    ['menu', f => f.addElement(f.document.body, 'div', {className:'x-menu'})],
    ['mask', f => f.addElement(f.document.body, 'div', {className:'x-mask'})],
  ]) {
    await t.test(blocker, async () => {
      const pair = outputCollision();
      outputAfterPreview(pair, {tagged:false});
      show(pair.f);
      await assertCollisionRefused(pair.f, 'node-b', 'INTERACTIVE_MODE_GRAPH_UNAVAILABLE');
    });
  }
});

test('reads each node when a body and another node’s output share a tag', async t => {
  for (const [node_id, border, execution, state] of [
    ['node-a', 'active', 'active', 'active'],
    ['node-b', 'error', 'error', 'warning'],
  ]) {
    await t.test(node_id, async () => {
      for (const label of ['a;b;c;child', 'a;b;c;Output_Data-0']) {
        const {f, first, second, output} = outputCollision(label);
        const selection = [first.node.FCell];
        f.select(selection);
        f.document.activeElement = f.canvas;
        assert.equal(output.group.getAttribute('data-tid') === second.drawing.getAttribute('data-tid'),
          label.endsWith('Output_Data-0'));

        const result = await f.run({node_id});
        assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
        assert.deepEqual(result.output.target, {node_id, border, execution, stop_visible:false,
          status_icon_visible:false, outputs:[{port:'Output_Data-0', state}]});
        assert.deepEqual(result.output.selection, {cell_count:1, node_ids:['node-a']});
        assert.equal(result.effect_possible, false);
        assert.equal(result.output.package_saved, false);
        assert.equal(f.graph.getSelectionCells(), selection);
        assert.equal(f.document.activeElement, f.canvas);
      }
    });
  }
});

test('refuses ambiguous bodies and outputs even with a cross-role tag collision', async t => {
  for (const [problem, change] of [
    ['duplicate body', ({f}) => f.addNode('node-c', 'a;b;c;Output_Data-0', 460, '#9a9faf')],
    ['duplicate output', ({first}) => first.icon('Output_Data-0', 'output_table_error', 170)],
    ['duplicate native output tag', ({f, first, output}) => {
      const {port, group} = first.icon('Output_Data-1', 'output_table_error', 170);
      delete group.attrs['data-tid'];
      f.controller.FController.FDiagram.TestIdentifier = {
        GetId:cell => cell === port.FCell ? output.group.getAttribute('data-tid') : null,
      };
    }],
    ['extra unowned element', ({f, output}) => {
      const extra = f.addElement(f.canvas, 'g', {tid:output.group.getAttribute('data-tid')});
      extra.rect = {...output.group.rect, x:460};
    }],
    ['conflicting body tag', ({f, second}) => {
      f.controller.FController.FDiagram.TestIdentifier = {
        GetId:cell => cell === second.node.FCell ? f.prefix + ';Graph;conflict' : null,
      };
    }],
    ['output hit resolves to another cell', ({f, first, output}) => {
      const getCellAt = f.graph.getCellAt;
      f.graph.getCellAt = (x, y) => {
        const cell = getCellAt(x, y);
        return cell === output.port.FCell ? first.node.FCell : cell;
      };
    }],
  ]) {
    await t.test(problem, async () => {
      const pair = outputCollision();
      change(pair);
      await assertCollisionRefused(pair.f, 'node-a', 'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED');
      await assertCollisionRefused(pair.f, 'node-b', 'INTERACTIVE_MODE_NODE_UNAVAILABLE');
    });
  }
});

test('requires a graph identity for the other drawing sharing a tag', async t => {
  for (const [problem, nodeId, change] of [
    ['unowned body', 'node-a', ({f}) => f.nodes.pop()],
    ['unowned output', 'node-b', ({first}) => first.node.FPorts[1].FCollection.pop()],
    ['ambiguous output owner', 'node-b', ({f, output}) => {
      const other = f.addNode('node-c', 'Other', 460, '#9a9faf');
      other.node.FPorts[1].FCollection.push(output.port);
    }],
    ['wrong output parent cell', 'node-b', ({second, output}) => {
      output.port.FCell.parent = second.node.FCell;
    }],
    ['conflicting output tag', 'node-b', ({f, output}) => {
      f.controller.FController.FDiagram.TestIdentifier = {
        GetId:cell => cell === output.port.FCell ? f.prefix + ';Graph;a;b;c;Output_Data-1' : null,
      };
    }],
    ['wrong output index', 'node-b', ({output}) => { output.port.FPortIndex = 1; }],
  ]) {
    await t.test(problem, async () => {
      const pair = outputCollision();
      change(pair);
      await assertCollisionRefused(pair.f, nodeId, nodeId === 'node-a'
        ? 'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED' : 'INTERACTIVE_MODE_NODE_UNAVAILABLE');
    });
  }
});

async function assertCollisionRefused(f, node_id, code) {
  const result = await f.run({node_id});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.output));
  assert.equal(result.error.code, code);
  assert.deepEqual(result.output, {});
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
}

test('reads an intact native compound label when the body loses data-tid', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'a;b;c;Output_Data-0', 260, '#71b1e4');
  target.icon('Output_Data-0', 'output_table_active');
  target.icon('ControlStop', 'stop', 170);
  const tid = target.drawing.getAttribute('data-tid');
  delete target.drawing.attrs['data-tid'];

  const unanchored = await f.run({node_id:'node-b'});
  assert.equal(unanchored.status, 'NOT_APPLIED');
  assert.equal(unanchored.error.code, 'INTERACTIVE_MODE_CONTROLS_UNCONFIRMED');
  assert.deepEqual(unanchored.output, {});

  const vertex = f.addElement(f.canvas, 'g', {tid:tid + ';Vertex'});
  vertex.rect = target.drawing.rect;
  const vertexCell = {parent:target.node.FCell, drawing:vertex};
  const getCellAt = f.graph.getCellAt;
  f.graph.getCellAt = (x, y) => vertex.contains(f.document.elementFromPoint(x, y + f.canvas.rect.y))
    ? vertexCell : getCellAt(x, y);
  f.select([target.node.FCell]);
  f.controller.FController.FDiagram.TestIdentifier = {GetId:cell => cell === target.node.FCell ? tid : null};
  const confirmed = await f.run({node_id:'node-b'});
  assert.equal(confirmed.status, 'SUCCEEDED', JSON.stringify(confirmed.error));
  assert.deepEqual(confirmed.output.target, {node_id:'node-b', border:'selected', execution:'running',
    stop_visible:true, status_icon_visible:false, outputs:[{port:'Output_Data-0', state:'active'}]});
  assert.deepEqual(confirmed.output.selection, {cell_count:1, node_ids:['node-b']});
});

test('ignores an output owned by another node under the same label prefix', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'a;b;c', 260, '#71b1e4');
  const foreign = f.addNode('node-a', 'a;b;c;child', 100, '#39b54a');
  target.icon('Output_Data-0', 'output_table_inactive');
  foreign.icon('Output_Data-0', 'output_table_error');
  f.select([target.node.FCell]);

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.target, {node_id:'node-b', border:'selected', execution:'inactive',
    stop_visible:false, status_icon_visible:false, outputs:[{port:'Output_Data-0', state:'inactive'}]});
});

test('refuses duplicate DOM output tags on the requested node', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'a;b;c', 260, '#71b1e4');
  const own = target.icon('Output_Data-0', 'output_table_inactive');
  const misplaced = target.icon('Output_Data-1', 'output_table_error', 170);
  misplaced.group.setAttribute('data-tid', own.group.getAttribute('data-tid'));
  await assertCollisionRefused(f, 'node-b', 'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED');
});

test('does not interpret other node bodies with control suffixes as execution controls', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'a;b;c', 260, '#71b1e4');
  target.icon('Output_Data-0', 'output_table_inactive');
  for (const [index, [suffix, image]] of [['ControlStop', 'stop'], ['Status', 'status']].entries()) {
    const foreign = f.addNode('node-' + index, 'a;b;c;' + suffix, 100 + 380 * index, '#39b54a');
    const artwork = f.addElement(foreign.drawing, 'image', {attrs:{href:'/assets/' + image + '.svg'}});
    artwork.rect = foreign.drawing.rect;
  }

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.target, {node_id:'node-b', border:'selected', execution:'inactive',
    stop_visible:false, status_icon_visible:false, outputs:[{port:'Output_Data-0', state:'inactive'}]});

  target.icon('ControlStop', 'stop', 170);
  const duplicate = target.icon('ControlStop', 'stop', 188);
  duplicate.icon.remove();
  const ambiguous = await f.run({node_id:'node-b'});
  assert.equal(ambiguous.status, 'NOT_APPLIED');
  assert.equal(ambiguous.error.code, 'INTERACTIVE_MODE_CONTROLS_UNCONFIRMED');
  assert.deepEqual(ambiguous.output, {});
});

test('refuses a compound body with conflicting, duplicate or unconfirmed identity', async t => {
  for (const problem of ['conflicting native tag', 'duplicate body', 'duplicate native tag', 'duplicate GUID', 'wrong cell hit']) {
    await t.test(problem, async () => {
      const f = fixture();
      const label = 'a;b;c;Output_Data-0';
      const target = f.addNode('node-b', label, 260, '#39b54a');
      const other = f.addNode(problem === 'duplicate GUID' ? 'node-b' : 'node-a',
        problem === 'duplicate body' ? label : 'a;b;c', 100, '#9a9faf');
      const ownTag = target.drawing.getAttribute('data-tid');
      if (problem === 'conflicting native tag') {
        f.controller.FController.FDiagram.TestIdentifier = {
          GetId:cell => cell === target.node.FCell ? other.drawing.getAttribute('data-tid') : null,
        };
      }
      if (problem === 'duplicate native tag') {
        f.controller.FController.FDiagram.TestIdentifier = {GetId:cell => cell === other.node.FCell ? ownTag : null};
      }
      if (problem === 'wrong cell hit') f.graph.getCellAt = () => other.node.FCell;

      const result = await f.run({node_id:'node-b'});
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error.code, problem === 'duplicate GUID'
        ? 'INTERACTIVE_MODE_NODE_NOT_FOUND' : 'INTERACTIVE_MODE_NODE_UNAVAILABLE');
      assert.equal(result.effect_possible, false);
      assert.deepEqual(result.output, {});
      assert.ok(!JSON.stringify(result).includes(label));
    });
  }
});

test('scopes matching compound tags to the prepared active tab', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'a;b;c;Output_Data-0', 260, '#39b54a');
  const output = target.icon('Output_Data-0', 'output_table_active');
  const otherTab = f.addElement(f.document.body, 'div', {tid:'MF;Workspace;t.br;tb-2', className:'x-tab'});
  for (const [element, x] of [[target.drawing, 460], [output.group, 528]]) {
    const copy = f.addElement(otherTab, 'g', {tid:element.getAttribute('data-tid')});
    copy.rect = {...element.rect, x};
  }

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.target.outputs, [{port:'Output_Data-0', state:'active'}]);

  f.main.Items.Workspace.getActiveTab = () => ({Controller:f.controller, tab:{el:{dom:otherTab}}});
  const switched = await f.run({node_id:'node-b'});
  assert.equal(switched.status, 'NOT_APPLIED');
  assert.equal(switched.error.code, 'INTERACTIVE_MODE_SESSION_UNAVAILABLE');
  assert.equal(switched.effect_possible, false);
  assert.deepEqual(switched.output, {});
});

test('excludes the JavaScript AddPort control from outputs and execution state', async t => {
  for (const source of ['untagged', 'DOM tag', 'native tag', 'disagreeing tags']) {
    await t.test(source, async () => {
      const f = fixture();
      const target = f.addNode('node-b', 'JavaScript', 260, '#71b1e4');
      f.select([target.node.FCell]);
      target.icon('Output_Data-0', 'output_table_inactive');

      const prefix = target.drawing.getAttribute('data-tid') + ';';
      const drawing = f.addElement(f.canvas, 'g');
      if (source === 'DOM tag' || source === 'disagreeing tags') drawing.setAttribute('data-tid', prefix + 'Output_Add');
      drawing.rect = {x:328, y:170, width:12, height:12};
      const cell = {parent:target.node.FCell, drawing, visible:true};
      target.node.FPorts[1].FCollection.push({FType:1, FSubType:10, parent:target.node, FCell:cell});
      if (source === 'native tag' || source === 'disagreeing tags') {
        const tag = prefix + (source === 'native tag' ? 'Output_Add' : 'Output_Data-1');
        f.controller.FController.FDiagram.TestIdentifier = {GetId:portCell => portCell === cell ? tag : null};
      }

      const result = await f.run({node_id:'node-b'});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(result.output.target, {node_id:'node-b', border:'selected', execution:'inactive',
        stop_visible:false, status_icon_visible:false, outputs:[{port:'Output_Data-0', state:'inactive'}]});
      assert.equal(result.effect_possible, false);
      assert.equal(result.output.package_saved, false);
    });
  }
});

test('reports running, completed, error and unknown from separate SVG signals', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#71b1e4');
  const data = target.icon('Output_Data-0', 'output_table_inactive');
  const stop = target.icon('ControlStop', 'stop', 170);
  f.select([target.node.FCell]);
  const read = async () => {
    const result = await f.run({node_id:'node-b'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    return result.output.target;
  };

  assert.deepEqual(await read(), {node_id:'node-b', border:'selected', execution:'running',
    stop_visible:true, status_icon_visible:false, outputs:[{port:'Output_Data-0', state:'inactive'}]});

  stop.group.remove();
  data.icon.setAttribute('href', '/assets/output_table_active.svg?theme=current');
  const complete = await read();
  assert.equal(complete.stop_visible, false);
  assert.equal(complete.execution, 'active');

  target.border.setAttribute('stroke', '#39b54a');
  data.icon.setAttribute('href', '/assets/output_table_inactive.svg');
  const duringRedraw = await read();
  assert.equal(duringRedraw.border, 'active');
  assert.equal(duringRedraw.execution, 'unknown');
  assert.equal(duringRedraw.outputs[0].state, 'inactive');

  target.border.setAttribute('stroke', '#9a9faf');
  assert.equal((await read()).execution, 'inactive');

  target.border.setAttribute('stroke', '#ff0000');
  target.icon('Status', 'status', 170);
  data.icon.setAttribute('href', '/assets/output_table_warning.svg');
  const failed = await read();
  assert.equal(failed.execution, 'error');
  assert.equal(failed.status_icon_visible, true);
  assert.equal(failed.outputs[0].state, 'warning');

  // Selection hides the stroke state. The generic status icon and a warning are inconclusive.
  target.border.setAttribute('stroke', '#71b1e4');
  assert.equal((await read()).execution, 'unknown');

  data.icon.setAttribute('href', '/assets/output_table_error.svg');
  assert.equal((await read()).execution, 'error');

  data.icon.setAttribute('href', '/assets/output_table_hover.svg');
  const uncertain = await read();
  assert.equal(uncertain.execution, 'unknown');
  assert.equal(uncertain.outputs[0].state, 'unknown');
});

test('reads xlink:href for a selected JavaScript output, stop control, and status icon', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'JavaScript', 260, '#71b1e4');
  f.select([target.node.FCell]);
  const signals = [
    target.icon('Output_Data-0', 'output_table_warning'),
    target.icon('ControlStop', 'stop', 170),
    target.icon('Status', 'status', 188),
  ];
  for (const {icon} of signals) {
    icon.setAttribute('xlink:href', icon.getAttribute('href') + '?theme=current#icon');
    delete icon.attrs.href;
  }

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.target.outputs, [{port:'Output_Data-0', state:'warning'}]);
  assert.equal(result.output.target.execution, 'running');
  assert.equal(result.output.target.stop_visible, true);
  assert.equal(result.output.target.status_icon_visible, true);
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.package_saved, false);
});

test('treats ambiguous SVGs as unknown for the output and stop, and inconclusive for status', async t => {
  for (const ambiguity of ['duplicate image', 'image without a link', 'conflicting attributes']) {
    await t.test(ambiguity, async () => {
      const f = fixture();
      const target = f.addNode('node-b', 'JavaScript', 260, '#71b1e4');
      f.select([target.node.FCell]);
      const signals = [
        target.icon('Output_Data-0', 'output_table_warning'),
        target.icon('ControlStop', 'stop', 170),
        target.icon('Status', 'status', 188),
      ];
      for (const {group, icon} of signals) {
        const href = icon.getAttribute('href');
        if (ambiguity === 'conflicting attributes') {
          icon.setAttribute('xlink:href', href + '?theme=other');
        } else {
          const attrs = ambiguity === 'duplicate image' ? {href} : {};
          const extra = f.addElement(group, 'image', {attrs});
          extra.rect = group.rect;
        }
      }

      const result = await f.run({node_id:'node-b'});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(result.output.target, {node_id:'node-b', border:'selected', execution:'unknown',
        stop_visible:true, status_icon_visible:false, outputs:[{port:'Output_Data-0', state:'unknown'}]});
      assert.equal(result.effect_possible, false);
      assert.equal(result.output.package_saved, false);
    });
  }
});

test('refuses to assign an index to an untagged variable output after a data output', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#71b1e4');
  target.icon('Output_Data-0', 'output_table_active');
  const variable = target.icon('Output_Var-0', 'output_variable_error', 170);
  delete variable.group.attrs['data-tid'];
  delete variable.port.FPortIndex;

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.output));
  assert.equal(result.error.code, 'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED');
  assert.match(result.error.message, /index.*retry/i);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output, {});
});

test('reads an active output after preview removes its tag and native test ID', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#71b1e4');
  f.select([target.node.FCell]);
  const hidden = target.icon('Output_Data-0', 'output_table_inactive');
  hidden.group.style.display = 'none';
  const active = target.icon('Output_Data-1', 'output_table_active', 170);
  delete active.group.attrs['data-tid'];
  const variable = target.icon('Output_Var-0', 'output_variable_warning', 188);
  delete variable.group.attrs['data-tid'];

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.target.outputs, [
    {port:'Output_Data-1', state:'active'}, {port:'Output_Var-0', state:'warning'},
  ]);
  assert.equal(result.output.target.execution, 'active');
});

test('refuses an untagged error output whose confirmed index collides with an active output', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#71b1e4');
  target.icon('Output_Var-0', 'output_variable_inactive');
  const failed = target.icon('Output_Data-0', 'output_table_error', 170);
  target.icon('Output_Data-1', 'output_table_active', 188);
  delete failed.group.attrs['data-tid'];
  failed.port.FPortIndex = 1;

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.output));
  assert.equal(result.error.code, 'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED');
  assert.deepEqual(result.output, {});
});

test('refuses a confirmed index when the untagged drawing hits a different graph cell', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#71b1e4');
  const first = target.icon('Output_Data-0', 'output_table_error');
  const second = target.icon('Output_Data-1', 'output_table_active', 170);
  delete first.group.attrs['data-tid'];
  const getCellAt = f.graph.getCellAt;
  f.graph.getCellAt = (x, y) => {
    const cell = getCellAt(x, y);
    return cell === first.port.FCell ? second.port.FCell : cell;
  };

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.output));
  assert.equal(result.error.code, 'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED');
});

test('reads the exact graph node when its visible body loses data-tid after preview', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#71b1e4');
  target.icon('Output_Data-0', 'output_table_active');
  delete target.drawing.attrs['data-tid'];

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.deepEqual(result.output.target.outputs, [{port:'Output_Data-0', state:'active'}]);
});

test('reads only the target execution controls when the body has no tag or native test ID', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#71b1e4');
  const other = f.addNode('node-a', 'Other', 100, '#71b1e4');
  f.select([target.node.FCell]);
  target.icon('Output_Data-0', 'output_table_inactive');
  const stop = target.icon('ControlStop', 'stop', 170);
  const status = target.icon('Status', 'status', 188);
  other.icon('ControlStop', 'stop', 170);
  other.icon('Status', 'status', 188);
  delete target.drawing.attrs['data-tid'];

  const running = await f.run({node_id:'node-b'});
  assert.equal(running.status, 'SUCCEEDED', JSON.stringify(running.error));
  assert.deepEqual(running.output.target, {node_id:'node-b', border:'selected', execution:'running',
    stop_visible:true, status_icon_visible:true, outputs:[{port:'Output_Data-0', state:'inactive'}]});
  assert.deepEqual(running.output.selection, {cell_count:1, node_ids:['node-b']});
  assert.equal(running.output.package_saved, false);

  stop.group.remove();
  status.group.remove();
  const stopped = await f.run({node_id:'node-b'});
  assert.equal(stopped.status, 'SUCCEEDED', JSON.stringify(stopped.error));
  assert.deepEqual(stopped.output.target, {node_id:'node-b', border:'selected', execution:'inactive',
    stop_visible:false, status_icon_visible:false, outputs:[{port:'Output_Data-0', state:'inactive'}]});
});

test('refuses to infer control absence when no node tag can be confirmed', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#9a9faf');
  const output = target.icon('Output_Data-0', 'output_table_inactive');
  target.icon('ControlStop', 'stop', 170);
  delete target.drawing.attrs['data-tid'];
  delete output.group.attrs['data-tid'];

  const result = await f.run({node_id:'node-b'});
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.output));
  assert.equal(result.error.code, 'INTERACTIVE_MODE_CONTROLS_UNCONFIRMED');
  assert.match(result.error.message, /tagged output.*retry/i);
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output, {});
});

test('discards output tags that disagree with the node, port index or native tag', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#71b1e4');
  const other = f.addNode('node-a', 'Other', 100, '#39b54a');
  const ownTag = target.drawing.getAttribute('data-tid');
  const otherTag = other.drawing.getAttribute('data-tid');
  const active = target.icon('Output_Data-0', 'output_table_active');
  const diagram = f.controller.FController.FDiagram;
  const read = async () => {
    const result = await f.run({node_id:'node-b'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    return result.output.target.outputs;
  };

  active.group.setAttribute('data-tid', ownTag + ';Output_Data-1');
  assert.deepEqual(await read(), []);
  delete target.drawing.attrs['data-tid'];
  active.group.setAttribute('data-tid', otherTag + ';Output_Data-0');
  assert.equal((await f.run({node_id:'node-b'})).error?.code, 'INTERACTIVE_MODE_CONTROLS_UNCONFIRMED');
  diagram.TestIdentifier = {GetId:cell => cell === active.port.FCell ? ownTag + ';Output_Data-0' : null};
  assert.equal((await f.run({node_id:'node-b'})).error?.code, 'INTERACTIVE_MODE_CONTROLS_UNCONFIRMED');
  delete active.group.attrs['data-tid'];
  assert.deepEqual(await read(), [{port:'Output_Data-0', state:'active'}]);
});

test('preserves uncertainty when a visible owned output has invalid tags', async t => {
  for (const [name, domTag, nativeTag] of [
    ['wrong DOM index', 'JavaScript;Output_Data-2', null],
    ['wrong DOM kind', 'JavaScript;Output_Var-0', null],
    ['DOM and native disagree', 'JavaScript;Output_Data-0', 'JavaScript;Output_Data-2'],
    ['wrong native index without a DOM tag', null, 'JavaScript;Output_Data-1'],
    ['foreign DOM prefix', 'JavaScript;Child;Output_Data-0', null],
    ['foreign native prefix without a DOM tag', null, 'JavaScript;Child;Output_Data-0'],
    ['matching foreign prefixes', 'JavaScript;Child;Output_Data-0', 'JavaScript;Child;Output_Data-0'],
    ['different foreign prefixes', 'JavaScript;Child;Output_Data-0', 'Other;Output_Data-0'],
    ['foreign DOM prefix with the correct native tag', 'JavaScript;Child;Output_Data-0', 'JavaScript;Output_Data-0'],
    ['unparseable DOM tag', 'JavaScript;Invalid', null],
    ['unparseable native tag without a DOM tag', null, 'JavaScript;Invalid'],
  ]) {
    await t.test(name, async () => {
      const f = fixture();
      const target = f.addNode('node-b', 'JavaScript', 260, '#71b1e4');
      f.addNode('node-a', 'JavaScript;Child', 100, '#39b54a');
      const active = target.icon('Output_Data-0', 'output_table_active');
      target.icon('Output_Data-1', 'output_table_inactive', 170);
      const selection = [target.node.FCell];
      f.select(selection);
      f.document.activeElement = f.canvas;
      const params = {node_id:'node-b'};

      const control = await f.run(params);
      assert.equal(control.status, 'SUCCEEDED', JSON.stringify(control.error));
      assert.equal(control.output.target.execution, 'active');

      const prefix = f.prefix + ';Graph;';
      if (domTag) active.group.setAttribute('data-tid', prefix + domTag);
      else delete active.group.attrs['data-tid'];
      if (nativeTag) {
        f.controller.FController.FDiagram.TestIdentifier = {
          GetId:cell => cell === active.port.FCell ? prefix + nativeTag : null,
        };
      }

      const result = await f.run(params);
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.deepEqual(result.output.target, {node_id:'node-b', border:'selected', execution:'unknown',
        stop_visible:false, status_icon_visible:false, outputs:[{port:'Output_Data-1', state:'inactive'}]});
      assert.equal(result.effect_possible, false);
      assert.equal(result.output.package_saved, false);
      assert.equal(f.graph.getSelectionCells(), selection);
      assert.equal(f.document.activeElement, f.canvas);
    });
  }
});

test('retains confirmed execution signals when an owned output tag conflicts', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'JavaScript', 260, '#71b1e4');
  const disputed = target.icon('Output_Data-0', 'output_table_inactive');
  const confirmed = target.icon('Output_Data-1', 'output_table_inactive', 170);
  f.select([target.node.FCell]);
  const read = async () => {
    const result = await f.run({node_id:'node-b'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    return result.output.target.execution;
  };

  assert.equal(await read(), 'inactive');
  disputed.group.setAttribute('data-tid', target.drawing.getAttribute('data-tid') + ';Output_Data-2');
  disputed.group.style.display = 'none';
  assert.equal(await read(), 'inactive');
  disputed.group.style.display = '';

  target.border.setAttribute('stroke', '#39b54a');
  assert.equal(await read(), 'unknown');
  target.border.setAttribute('stroke', '#9a9faf');
  assert.equal(await read(), 'unknown');
  confirmed.icon.setAttribute('href', '/assets/output_table_active.svg');
  assert.equal(await read(), 'unknown');
  target.border.setAttribute('stroke', '#71b1e4');
  assert.equal(await read(), 'active');
  confirmed.icon.setAttribute('href', '/assets/output_table_error.svg');
  assert.equal(await read(), 'error');
  target.icon('ControlStop', 'stop', 188);
  assert.equal(await read(), 'running');
});

test('reads a selected node through its own Vertex, NodesControls and button layers', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#71b1e4');
  const foreign = f.addNode('node-a', 'Other', 100, '#39b54a');
  const tid = target.drawing.getAttribute('data-tid');
  const vertex = f.addElement(f.canvas, 'g', {tid:tid + ';Vertex'});
  vertex.rect = target.drawing.rect;
  const controls = f.addElement(f.canvas, 'g', {tid:tid + ';NodesControls'});
  controls.rect = {...vertex.rect, height:30};
  const button = f.addElement(f.canvas, 'image', {tid:tid + ';Launch'});
  button.rect = {...controls.rect, width:24};
  const cells = new Map([
    [vertex, {parent:target.node.FCell, drawing:vertex}],
    [controls, {parent:target.node.FCell, drawing:controls}],
    [button, {parent:{parent:target.node.FCell}, drawing:button}],
  ]);
  f.graph.getCellAt = (x, y) => cells.get(f.document.elementFromPoint(x, y + f.canvas.rect.y));
  f.select([target.node.FCell]);

  for (const bodyTagged of [true, false]) {
    if (!bodyTagged) delete target.drawing.attrs['data-tid'];
    const result = await f.run({node_id:'node-b'});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
    assert.deepEqual(result.output.selection, {cell_count:1, node_ids:['node-b']});
    assert.equal(result.effect_possible, false);
  }

  target.drawing.setAttribute('data-tid', tid);
  const otherTag = foreign.drawing.getAttribute('data-tid');
  const layers = [[vertex, 'Vertex'], [controls, 'NodesControls'], [button, 'Launch']];
  for (const [layer, suffix] of layers) {
    layer.setAttribute('data-tid', otherTag + ';' + suffix);
  }
  const wrongTag = await f.run({node_id:'node-b'});
  assert.equal(wrongTag.status, 'NOT_APPLIED');
  assert.equal(wrongTag.error.code, 'INTERACTIVE_MODE_NODE_UNAVAILABLE');
  for (const [layer, suffix] of layers) {
    layer.setAttribute('data-tid', tid + ';' + suffix);
  }
  cells.get(vertex).parent = cells.get(controls).parent = cells.get(button).parent.parent = foreign.node.FCell;
  const refused = await f.run({node_id:'node-b'});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'INTERACTIVE_MODE_NODE_UNAVAILABLE');
});

test('refuses an obscured graph even without a node target', async () => {
  const f = fixture();
  f.addNode('node-b', 'Worker', 260, '#39b54a');
  const cover = f.addElement(f.document.body, 'div');
  cover.rect = f.canvas.rect;
  for (const params of [{}, {node_id:'node-b'}]) {
    const result = await f.run(params);
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(result.error.code, 'INTERACTIVE_MODE_GRAPH_UNAVAILABLE');
    assert.match(result.error.message, /uncover/i);
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(result.output, {});
  }
});

test('refuses labels, foreign drawings, and inaccessible targets without leaking their content', async () => {
  const f = fixture();
  const target = f.addNode('node-b', 'Worker', 260, '#39b54a');
  const foreign = f.addElement(f.document.body, 'g', {tid:'MF;TF-2;Graph;Worker'});
  foreign.rect = {x:480, y:150, width:64, height:50};
  for (const node_id of ['Worker', 'missing']) {
    const refused = await f.run({node_id});
    assert.equal(refused.status, 'NOT_APPLIED');
    assert.equal(refused.error.code, 'INTERACTIVE_MODE_NODE_NOT_FOUND');
    assert.match(refused.error.message, /exact node_id/);
  }
  target.node.FCell.drawing = foreign;
  let refused = await f.run({node_id:'node-b'});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'INTERACTIVE_MODE_NODE_UNAVAILABLE');

  target.node.FCell.drawing = target.drawing;
  const cover = f.addElement(f.document.body, 'div');
  cover.rect = target.drawing.rect;
  refused = await f.run({node_id:'node-b'});
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'INTERACTIVE_MODE_NODE_UNAVAILABLE');
  assert.match(refused.error.message, /reveal/i);
  assert.deepEqual(refused.output, {});
});

test('rejects mismatched preparation and stops safely at a foreign modal', async () => {
  const f = fixture();
  const rejected = await f.run({workflow_id:'wf-other'});
  assert.equal(rejected.error.code, 'REQUEST_REJECTED');
  assert.match(rejected.error.message, /dock_prepare.*document_id.*workflow_id/);
  assert.equal(rejected.effect_possible, false);
  f.showErrorDialog('synthetic dialog contents');
  const blocked = await f.run();
  assert.equal(blocked.status, 'NOT_APPLIED');
  assert.equal(blocked.error.code, 'INTERACTIVE_MODE_GRAPH_UNAVAILABLE');
  assert.match(blocked.error.message, /dismiss any dialog/i);
  assert.doesNotMatch(JSON.stringify(blocked), /synthetic dialog contents/);
});

test('asks the user to return to the prepared graph after a workflow change', async () => {
  const f = fixture();
  f.controller.Node.data.node = {};

  const result = await f.run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.deepEqual(result.error, {
    code:'INTERACTIVE_MODE_WORKFLOW_CHANGED',
    message:'The active Studio workflow changed. Return to the prepared workflow graph and retry with a fresh operation ID.',
  });
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(result.output, {});
});

test('asks the user to prepare again after losing the original session', async () => {
  const f = fixture();
  f.main.FMapTree.FServerConnection.Connected = false;

  const result = await f.run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.deepEqual(result.error, {
    code:'INTERACTIVE_MODE_SESSION_UNAVAILABLE',
    message:'The original Studio session is unavailable. Run dock_prepare again and retry with the document_id and workflow_id from its Ready receipt and a fresh operation ID.',
  });
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(result.output, {});
});

test('reports an unexpected read failure without exposing browser details', async () => {
  const f = fixture();
  f.graph.getSelectionCells = () => {
    throw new Error('The active Studio workflow changed at https://studio.invalid/private <svg>');
  };

  const result = await f.run();
  assert.equal(result.status, 'NOT_APPLIED');
  assert.deepEqual(result.error, {
    code:'INTERACTIVE_MODE_SURFACE_UNCONFIRMED',
    message:'The prepared Studio graph could not be verified. Check that the graph is available and retry with a fresh operation ID.',
  });
  assert.doesNotMatch(JSON.stringify(result), /studio\.invalid|<svg>|at evaluate/);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(result.output, {});
});

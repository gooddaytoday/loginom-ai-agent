import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createTextRedactor} from '../lib/redact.mjs';
import {canvasContext, redactCanvasDiagnostic, requireCanvas} from '../lib/studio-ops/canvas-runtime-browser.mjs';
import {studioBrowserRuntime} from '../lib/studio-ops/shared-browser.mjs';
import {canvasRuntimeSubmodelOp} from '../lib/studio-ops/canvas-runtime-submodel.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

for (const [label, raw, expected] of [
  ['an ODBC value containing an ampersand',
    'Pwd=example&private-suffix; Server=db', 'Pwd= [redacted]; Server=db'],
  ['a URL query value', 'https://host/p?token=abc&next=1', 'https://host/p?token= [redacted]&next=1'],
  ['a token followed by diagnostic fields', 'token=abc, code=2; detail=ok', 'token= [redacted], code=2; detail=ok'],
]) {
  test(`canvas diagnostics redact ${label} and preserve adjacent fields`, () => {
    assert.equal(redactCanvasDiagnostic(raw, createTextRedactor().text), expected);
  });
}

function stimulus({readOnly = false} = {}) {
  const fixture = createStudioFixture({readOnly});
  const {document, controller, addElement, components} = fixture;
  const model = controller.FController;
  const prefix = 'MF;TF-1;ModelForm';
  const form = addElement(document.body, 'div', {tid: prefix});
  const canvas = addElement(form, 'div', {tid: prefix + ';cmpDiagram'});
  const button = addElement(form, 'button', {
    tid: prefix + ';btnComposeExpandGenericModel', ext: {disabled: true},
  });
  const control = components.get(button.id);
  const state = {selections: 0, clicks: 0, selected: [], annotations: []};
  const nodes = ['upstream', 'outside', 'downstream', 'submodel-2'].map(FGuid => ({
    FGuid, FIconCls: FGuid.startsWith('submodel') ? 'bg-vendor-icon-modelgeneric' : 'bg-vendor-icon-sorting',
    FLocked: false, FRunning: false, FCell: {id: FGuid},
  }));
  function link(id, source, target, type) {
    return {
      FGuid: id,
      FSourcePort: {parent: nodes[source], FGuid: id + '-source', FType: 1, FSubType: type},
      FTargetPort: {parent: nodes[target], FGuid: id + '-target', FType: 0, FSubType: type},
    };
  }
  const links = [link('data', 0, 1, 1), link('order', 1, 2, 9)];
  const diagram = {
    FNodes: {FCollection: nodes},
    FLinks: {FCollection: links},
    FmxGraph: {
      container: canvas,
      model: {updateLevel: 0},
      getSelectionCells: () => [...state.selected.map(node => node.FCell), ...state.annotations],
      setSelectionCells(cells) {
        state.selected = nodes.filter(node => cells.includes(node.FCell));
        state.annotations = cells.filter(cell => !state.selected.some(node => node.FCell === cell));
      },
    },
    GetSelectedNodes: () => state.selected,
    GetSelectedAnnotations: () => [],
    SelectItems(selected) {
      state.selections++;
      state.selected = [...selected];
      state.annotations = [];
      control.disabled = !selected.length;
      control.tooltip = selected.length === 1 && selected[0].FIconCls.endsWith('modelgeneric')
        ? 'Развернуть подмодель' : 'Свернуть в подмодель';
    },
  };
  Object.assign(model, {FDiagram: diagram, FView: {el: {dom: form}},
    Items: {btnComposeExpandGenericModel: control}});
  button.rect = {x: 400, y: 120, width: 100, height: 30};
  button.click = () => {
    state.clicks++;
    state.compose?.();
  };
  state.selected = [nodes[1]];
  return {fixture, state, nodes, links, diagram};
}

async function invoke(fixture, mode, node_ids, {deadline = Date.now() + 500, verifyOnly = false} = {}) {
  const request = {operation_id: 'canvas-test', document_id: 'doc-1', workflow_id: 'wf-1', mode, node_ids};
  const {browserTask} = canvasRuntimeSubmodelOp.prepare(request, fixture.workspaceContext);
  const task = {...browserTask, deadline, operationId: request.operation_id};
  const code = verifyOnly ? '(' + canvasRuntimeSubmodelOp.verifyCode(task) + ')(page)' : canvasRuntimeSubmodelOp.browserCode(task);
  const page = {
    evaluate: async expression => structuredClone(
      await runInNewContext(expression, {...fixture.globals, setTimeout}),
    ),
  };
  return new Function('page', 'return ' + code)(page);
}

test('SCNC-140 blocks a path that exits and re-enters the selection before changing selection or clicking', async () => {
  const {fixture, state, links, diagram} = stimulus();
  const original = [...links];
  const result = await invoke(fixture, 'safe_collapse', ['upstream', 'downstream']);
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.output.reason, 'SUBMODEL_COLLAPSE_CYCLE_BLOCKED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.package_saved, false);
  assert.equal(state.clicks, 0);
  assert.equal(state.selections, 0);
  assert.deepEqual(diagram.FLinks.FCollection, original);
});

test('SCNC-137 inspects empty, regular, and submodel selections in a read-only document', async () => {
  for (const [ids, expected] of [
    [[], 'disabled'],
    [['upstream'], 'collapse'],
    [['submodel-2'], 'expand'],
    [['submodel-2', 'downstream'], 'collapse'],
  ]) {
    const {fixture, state, nodes} = stimulus({readOnly: true});
    if (ids.length === 2) nodes[2].FIconCls = 'bg-vendor-icon-modelgeneric';
    state.annotations = [{id: 'selected-annotation'}];
    const original = [...state.annotations];
    const result = await invoke(fixture, 'inspect_command', ids);
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.expected_action, expected);
    assert.equal(result.output.would_cycle, false);
    if (ids.includes('upstream')) assert.equal(result.output.graph_links[0].to.node, 'outside');
    assert.equal(result.effect_possible, false);
    assert.equal(state.clicks, 0);
    assert.deepEqual(state.selected, [nodes[1]]);
    assert.deepEqual(state.annotations, original);
  }
});

test('SCNC-146 waits for the compose mask before reporting retained boundary paths', async () => {
  const {fixture, state, nodes, links, diagram} = stimulus();
  state.compose = () => {
    const mask = fixture.addElement(fixture.document.body, 'div', {className: 'bg-mask-message'});
    const submodel = {FGuid: 'created-submodel', FIconCls: 'bg-vendor-icon-modelgeneric', data: {}};
    const port = {...links[0].FTargetPort, parent: submodel};
    submodel.FPorts = [{FCollection: [port]}];
    const app = fixture.globals.bg.app;
    app.ModelGenericNodeTreeNode = class {};
    const tree = Object.assign(new app.ModelGenericNodeTreeNode(), {
      FGuid: submodel.FGuid, FModelNode: submodel.data, ParentNode: fixture.workflow,
    });
    tree.UnitTreeNode = {
      WorkflowNode: Object.assign(new app.WorkFlowTreeNode(), {
        ParentNode: {ParentNode: tree},
        FWorkFlow: {Nodes: {Count: 2, Items: i => ({Guid: ['outside', 'downstream'][i]})}},
      }),
    };
    fixture.main.FMapTree.FindInNodesLocator = data => data === submodel.data ? tree : null;
    diagram.FNodes.FCollection = [nodes[0], nodes[3], submodel];
    diagram.FLinks.FCollection = [{
      ...links[0], FTargetPort: port,
    }];
    setTimeout(() => mask.remove(), 15);
  };
  const result = await invoke(fixture, 'safe_collapse', ['outside', 'downstream']);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, true);
  assert.equal(result.output.submodel_id, 'created-submodel');
  assert.deepEqual(result.output.boundary_paths, [{
    direction: 'input', outside: {node: 'upstream', port: 'data-source', kind: 1}, kind: 1,
  }]);
  assert.equal(result.output.package_saved, false);
  const verify = () => invoke(fixture, 'safe_collapse', ['outside', 'downstream'], {verifyOnly: true});
  assert.deepEqual(await verify(), result);
  diagram.FLinks.FCollection = [];
  assert.equal((await verify()).status, 'AMBIGUOUS');
  assert.equal(state.clicks, 1);
});

test('missing readback after compose remains ambiguous and the command is never repeated', async () => {
  const {fixture, state} = stimulus();
  const result = await invoke(fixture, 'safe_collapse', ['outside', 'downstream'], {deadline: Date.now() + 180});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.equal(result.output.package_saved, false);
  const verified = await invoke(fixture, 'safe_collapse', ['outside', 'downstream'], {verifyOnly: true});
  assert.equal(verified.status, 'AMBIGUOUS');
  assert.equal(verified.effect_possible, true);
  assert.equal(state.clicks, 1);
});

test('L1 the port right-button gesture opens the menu bound to that port', async () => {
  const {fixture, nodes, diagram} = stimulus();
  const {container: canvas} = diagram.FmxGraph;
  const model = fixture.controller.FController;
  const node = nodes[0], port = {FCell: {}};
  const hit = fixture.addElement(canvas, 'div', {tid: 'port'});
  const menu = fixture.addElement(fixture.document.body, 'div', {className: 'x-menu', ext: {}});
  menu.style.display = 'none';
  model.FPortContextMenu = fixture.components.get(menu.id);
  const events = [];
  hit.dispatchEvent = event => {
    events.push(event.type);
    if (event.type === 'mouseup' && event.button === 2 && events.includes('mousedown')) {
      model.FCurrentPortMenu = port;
      menu.style.display = 'block';
    }
  };
  Object.assign(diagram.FmxGraph, {
    view: {getState: cell => cell === port.FCell ? {shape: {node: hit}} : null},
    getCellAt: () => port.FCell,
  });
  const {browserTask} = canvasRuntimeSubmodelOp.prepare({
    operation_id: 'port-menu', document_id: 'doc-1', workflow_id: 'wf-1', mode: 'inspect_command', node_ids: [],
  }, fixture.workspaceContext);
  const task = {...browserTask, deadline: Date.now() + 250};
  const script = '(async () => {'
    + 'const rt = (' + studioBrowserRuntime + ')(task);'
    + 'const initial = (' + requireCanvas + ')(rt, false);'
    + 'const ui = (' + canvasContext + ')(rt, task, initial, false);'
    + 'return ui.nodeMenu(node, port);})()';
  const MouseEvent = class { constructor(type, props) { Object.assign(this, {type}, props); } };
  const opened = await runInNewContext(script, {...fixture.globals, task, node, port, MouseEvent, setTimeout});
  assert.equal(opened, menu);
  assert.deepEqual(events, ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'contextmenu']);
});

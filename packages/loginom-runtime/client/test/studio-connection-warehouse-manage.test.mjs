import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {assertActionOutcome, validateActionParameters} from '../lib/action-catalog.mjs';
import {STUDIO_OPS} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const cardId = 'a0a00000-0000-4000-8000-000000000001';
const previousId = 'a0a00000-0000-4000-8000-000000000002';
const icon = 'bg-vendor-icon-fbddwconnection';
const prefix = 'MF;TF-1';
const outputPort = 'Output_Connection-0';
const orphanPort = 'Output_Undefined-0';
const inputPort = 'Input_Connection-0';

function warehouseFixture(options) {
  const f = createStudioFixture(options);
  const {document, addElement, workflow, pkg, controller, page} = f;
  f.globals.innerWidth = document.body.rect.width;
  f.globals.innerHeight = document.body.rect.height;
  const module = {ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {}};
  workflow.ParentNode = module;
  const root = addElement(document.body, 'div', {tid: prefix + ';ModelForm'});
  const canvas = addElement(root, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  root.rect = canvas.rect = {x: 0, y: 0, width: 800, height: 600};
  const drawings = new Map(), nodes = [], links = [];
  const graph = {container: canvas, view: {getState: cell => ({shape: {node: drawings.get(cell)}})}};
  controller.FController.FView.el.dom = root;
  controller.FController.FDiagram = {
    FmxGraph: graph, FNodes: {FCollection: nodes}, FLinks: {FCollection: links},
  };
  function addNode(id, {portName = inputPort, marker = 'fixture-node', source = null} = {}) {
    const nodeTid = prefix + ';Graph;' + id;
    const drawing = addElement(canvas, 'g', {tid: nodeTid});
    const body = addElement(drawing, 'rect');
    const FCell = {geometry: {x: 120, y: 120, width: 90, height: 45}};
    const node = {FGuid: id, FIconCls: marker, FCell, data: {SourceNode: source}};
    const portCell = {id: `${id};${portName}`, parent: FCell, edges: []};
    const port = {parent: node, FCell: portCell};
    node.FPorts = [{FCollection: [port]}];
    const portDrawing = addElement(canvas, 'g', {tid: nodeTid + ';' + portName});
    portDrawing.rect = {x: 20 + nodes.length * 100, y: 350, width: 10, height: 10};
    drawings.set(FCell, drawing);
    drawings.set(portCell, portDrawing);
    nodes.push(node);
    return {node, port, body, drawing, portDrawing};
  }
  function link(id, from, to) {
    const source = from.port, target = to.port;
    const FCell = {source: source.FCell, target: target.FCell, edge: true};
    const sourceTid = from.portDrawing.getAttribute('data-tid').slice((prefix + ';Graph;').length);
    const targetTid = to.portDrawing.getAttribute('data-tid').slice((prefix + ';Graph;').length);
    const drawing = addElement(canvas, 'g', {
      tid: prefix + ';Graph;' + [sourceTid.replace(/;([^;]+)$/, '|$1'), targetTid.replace(/;([^;]+)$/, '|$1')].join('|'),
    });
    drawings.set(FCell, drawing);
    const edge = {FGuid: id, FCell, FSourcePort: source, FTargetPort: target};
    source.FCell.edges.push(FCell);
    target.FCell.edges.push(FCell);
    links.push(edge);
    return edge;
  }
  const browserErrors = [];
  page.evaluateHandle = async expression => {
    const dispatch = runInNewContext(expression, f.globals);
    return {
      async evaluate(fn, arg) {
        try {
          return structuredClone(await fn(dispatch, structuredClone(arg)));
        } catch (error) {
          browserErrors.push(error.message);
          throw new Error('jsHandle.evaluate: ' + String(error), {cause: error});
        }
      },
      dispose: async () => {},
    };
  };
  async function run(action, args = {}) {
    const op = STUDIO_OPS.find(op => op.tool.name === 'dock_connection_warehouse_manage');
    assert.ok(op, 'Warehouse management is registered in Dock');
    const operationId = 'dw-' + action;
    const prepared = op.prepare({
      operation_id: operationId, document_id: 'doc-1', workflow_id: 'wf-1', action, ...args,
    }, f.workspaceContext);
    const operation = {id: operationId, ...prepared};
    try {
      await op.beforeExecute?.(operation, null, this.redactor);
      const code = op.browserCode({...prepared.browserTask, operationId, deadline: Date.now() + 200});
      const result = assertActionOutcome(await Function('page', 'return ' + code)(page));
      if (result.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, result.output, 'output');
      op.validateReceipt(operation, result);
      return result;
    } finally {
      op.cleanup?.(operation);
    }
  }
  return {...f, module, root, canvas, drawings, nodes, links, graph, addNode, link, run, browserErrors};
}

test('inspects DW links and orphaned links by native ports without disclosing canvas labels', async () => {
  const f = warehouseFixture({readOnly: true});
  const reference = f.addNode('dw-reference', {marker: icon, portName: outputPort, source: {
    Guid: cardId, ParentNode: f.module.FConnectionsNode, Active: true,
  }});
  reference.node.FLabel = {FRawValue: 'database.example.invalid:demo'};
  const orphan = f.addNode('orphan', {marker: icon, portName: orphanPort});
  orphan.node.data.SourceNodeId = previousId;
  f.link('link-a', reference, f.addNode('consumer-a'));
  f.link('link-b', reference, f.addNode('consumer-b'));
  f.link('link-c', orphan, f.addNode('consumer-c'));
  f.link('other', f.addNode('other-reference', {portName: outputPort}), f.addNode('consumer-d'));

  const result = await f.run('inspect_references');
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(result.output.references, [
    {node_id: 'dw-reference', canvas_label: null, connection_id: cardId, orphaned: false,
      card_active: true, consumer_node_ids: ['consumer-a', 'consumer-b'], output_port: outputPort},
    {node_id: 'orphan', canvas_label: null, connection_id: previousId, orphaned: true,
      card_active: false, consumer_node_ids: ['consumer-c'], output_port: orphanPort},
  ]);
});

function addOffscreenMessageBox(f) {
  const clone = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box x-hidden-offsets'});
  clone.rect = {...clone.rect, x: -10000};
  f.addElement(clone, 'div', {tid: 'msgbox;cnt;cnt;cmp', text: 'Предыдущее сообщение'});
}

function consumerWizard(f, target, {
  kind = 'import', state = 'configured', activate, onSubmit, addTuneMask, onCloseConfirm, numberedCloseConfirm,
  onCloseFrame, objectTreeView,
} = {}) {
  const {addElement, controller, globals, workflow, page, graph} = f;
  const wizardTid = prefix + ';WizrdMCF';
  const actions = [];
  const clicks = f.clicks ??= new Map();
  const control = (parent, name, text, click, ext = {}) => {
    const element = addElement(parent, 'button', {tid: name, text, ext});
    if (click) clicks.set(element, click);
    return element;
  };
  page.locator = selector => ({
    async click({trial} = {}) {
      const match = /^(?:\[id=("|')(.+)\1\]|\[data-tid=("|')(.+)\3\]):visible$/.exec(selector);
      assert.ok(match, selector);
      const element = globals.document.querySelectorAll(match[2] ? '[id="' + match[2] + '"]' : '[data-tid="' + match[4] + '"]')[0];
      assert.ok(clicks.has(element), selector);
      if (!trial) await clicks.get(element)();
    },
  });
  const canvasController = controller.FController;
  const menu = addElement(f.document.body, 'div', {tid: 'mn', className: 'x-menu', ext: {}});
  menu.style.display = 'none';
  canvasController.FNodeContextMenu = globals.Ext.getCmp(menu.id);
  graph.getSelectionCells = () => [target.node.FCell];
  target.drawing.rect = target.body.rect = {x: 400, y: 120, width: 90, height: 45};
  page.mouse = {async click(x, y, {button}) {
    assert.equal(button, 'right');
    assert.equal(x, 406);
    assert.equal(y, 159);
    menu.style.display = 'block';
  }};
  control(menu, 'mn;mniSetupNode', 'Настроить', () => {
    menu.style.display = 'none';
    f.root.style.display = 'none';
    const tree = {ParentNode: workflow, FGuid: target.node.FGuid, FModelNode: {}};
    controller.Node.data.node = Object.assign(new globals.bg.app.WizardTreeNode(), {ParentNode: tree});
    const wizard = f.addWizard();
    controller.FController = {FModelNode: tree.FModelNode, FView: {el: {dom: wizard}}};
    const step = name => addElement(wizard, 'div', {tid: wizardTid + ';' + name, ext: {}});
    const first = kind === 'import' ? null : step(kind === 'export' ? 'TuneDataSourceInputPortWizard' : 'OtherWizard');
    const tuneMask = addTuneMask?.(first);
    const objectStep = step('DWObjectWizard');
    const importStep = step('DWImportWizard');
    objectStep.style.display = first ? 'none' : 'block';
    importStep.style.display = 'none';
    const inside = wizardTid + ';DWObjectWizard;';
    const treeEl = addElement(objectStep, 'div', {
      tid: inside + 'trpObjectsTree', ext: {getView: objectTreeView},
    });
    const field = addElement(objectStep, 'div', {tid: inside + 'edtConnection',
      ext: {getValue: () => ({none: 'Нет подключения', error: 'Ошибка'})[state] ?? 'database.example.invalid:demo'}});
    assert.ok(field);
    function treeRows() {
      if (state !== 'activated') return;
      for (const [group, name, object] of [[0, 'Процессы', 'SALES'], [1, 'Измерения', 'PRODUCT']]) {
        const base = inside + 'trpObjectsTree;colTree_0>' + group;
        addElement(treeEl, 'span', {tid: base + ';TreeText', text: name});
        control(treeEl, base + '>' + object + ';TreeText', object, () => actions.push(object));
      }
    }
    const connect = control(objectStep, inside + 'btnConnect', state === 'activated' ? 'Активировано' : 'Активировать', () => {
      actions.push('activate');
      if (activate !== 'prompt') return update(activate ?? 'activated');
      const prompt = addElement(f.document.body, 'div', {tid: 'DBLoginPromptForm', className: 'x-window',
        ext: {$className: 'bg.app.view.DBLoginPromptForm'}});
      let password, login;
      addElement(prompt, 'div', {tid: 'DBLoginPromptForm;edtPassword', ext: {setValue: value => { password = value; }}});
      addElement(prompt, 'div', {tid: 'DBLoginPromptForm;edtLogin', ext: {setValue: value => { login = value; }}});
      control(prompt, 'DBLoginPromptForm;btnCancel', 'Отмена', () => {
        prompt.remove();
        actions.push('cancel');
        update('error');
      });
      control(prompt, 'DBLoginPromptForm;btnApply', 'Подключиться', () => {
        onSubmit?.({login, password});
        prompt.remove();
        actions.push('submit');
        update('activated');
      });
    }, {disabled: state === 'none' || state === 'activated'});
    function update(next) {
      state = next;
      connect.textContent = state === 'activated' ? 'Активировано' : 'Активировать';
      globals.Ext.getCmp(connect.id).disabled = state === 'activated';
      treeRows();
    }
    treeRows();
    control(wizard, wizardTid + ';btnNext', 'Далее', () => {
      actions.push('next');
      if (first?.checkVisibility()) {
        first.style.display = 'none';
        if (tuneMask) tuneMask.style.display = 'none';
        objectStep.style.display = 'block';
      } else {
        objectStep.style.display = 'none';
        importStep.style.display = 'block';
      }
    });
    const importBase = wizardTid + ';DWImportWizard;';
    const grid = addElement(importStep, 'div', {tid: importBase + 'grdFields;tbl'});
    addElement(grid, 'div', {tid: importBase + 'grdFields;tbl;colField_AMOUNT', text: 'Amount'});
    addElement(grid, 'div', {tid: importBase + 'grdFields;tbl;colChecked_AMOUNT', attrs: {'aria-checked': 'true'}});
    addElement(importStep, 'div', {tid: importBase + 'colMDNode_Sales>Amount;TreeText', text: 'Amount'});
    control(wizard, wizardTid + ';btnPrev', 'Назад', () => {
      actions.push('prev');
      importStep.style.display = 'none';
      objectStep.style.display = 'block';
    });
    control(wizard, wizardTid + ';btnClose', 'Закрыть', () => {
      actions.push('close');
      const {mask, dialog, yesButton} = f.showCloseConfirm(wizard);
      onCloseConfirm?.(first);
      if (numberedCloseConfirm) {
        f.root.style.display = 'block';
        f.root.classList.add('bg-mask-message');
        addOffscreenMessageBox(f);
        dialog.querySelectorAll('[data-tid="msgbox;cnt;cnt"]')[0].setAttribute('data-tid', 'msgbox-1;cnt;cnt;cmp');
        yesButton.setAttribute('data-tid', 'msgbox-1;tlb;yes');
      }
      clicks.set(yesButton, () => {
        actions.push('confirm-close');
        for (const el of [mask, dialog, wizard]) el.remove();
        const restoreCanvas = () => {
          controller.Node.data.node = workflow;
          controller.FController = canvasController;
          if (numberedCloseConfirm) f.root.classList.remove('bg-mask-message');
          f.root.style.display = 'block';
        };
        if (onCloseFrame) {
          onCloseFrame({tree, canvasController});
          page.waitForTimeout = async () => {
            actions.push('restore-canvas');
            restoreCanvas();
          };
        } else {
          restoreCanvas();
        }
      });
    });
  });
  return actions;
}

test('inspects an export in a read-only package and closes its wizard without activating it', async () => {
  const f = warehouseFixture({readOnly: true});
  const actions = consumerWizard(f, f.addNode('dw-export'), {kind: 'export', state: 'activated',
    addTuneMask: step => f.addElement(step, 'div', {className: 'x-mask x-border-box'})});
  const result = await f.run('inspect_consumer', {target_node_id: 'dw-export'});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.output.consumer_kind, 'export');
  assert.equal(result.output.connection_state, 'configured');
  assert.deepEqual(result.output.processes, [{id: 'SALES', label: 'SALES'}]);
  assert.deepEqual(result.output.dimensions, [{id: 'PRODUCT', label: 'PRODUCT'}]);
  assert.equal(result.output.package_saved, false);
  assert.ok(!JSON.stringify(result).includes('database.example.invalid'));
  assert.deepEqual(actions, ['next', 'close', 'confirm-close']);
});

test('closes a masked export on the input-columns step when import was requested', async () => {
  const f = warehouseFixture();
  const actions = consumerWizard(f, f.addNode('dw-export'), {kind: 'export',
    addTuneMask: step => f.addElement(step, 'div', {className: 'x-mask x-border-box'})});
  const result = await f.run('inspect_consumer', {target_node_id: 'dw-export', consumer_kind: 'import'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WAREHOUSE_NOT_DW_CONSUMER');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(actions, ['close', 'confirm-close']);
});

test('blocks export close confirmation when another mask appears', async t => {
  for (const [name, className, text, nested] of [
    ['message mask', 'x-mask x-mask-msg', '', true],
    ['mask with text', 'x-mask', 'Загрузка', true],
    ['mask outside the input-columns step', 'x-mask', '', false],
  ]) {
    await t.test(name, async () => {
      const f = warehouseFixture();
      const actions = consumerWizard(f, f.addNode('dw-export'), {kind: 'export',
        addTuneMask: step => f.addElement(step, 'div', {className: 'x-mask x-border-box'}),
        onCloseConfirm: step => {
          const container = nested ? step : f.addElement(step.parentElement, 'div');
          f.addElement(container, 'div', {className, text});
        }});
      const result = await f.run('inspect_consumer', {target_node_id: 'dw-export', consumer_kind: 'import'});
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual(actions, ['close']);
    });
  }
});

test('closes the consumer wizard through msgbox-1 with a graph backdrop and an offscreen clone', async () => {
  const f = warehouseFixture();
  const actions = consumerWizard(f, f.addNode('dw-import'), {numberedCloseConfirm: true});
  const result = await f.run('inspect_consumer', {target_node_id: 'dw-import'});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(actions, ['close', 'confirm-close']);
});

test('waits for the canvas after an owned wizard close frame', async t => {
  for (const [name, closeFrame] of [
    ['wizard node with no controller', controller => { controller.FController = null; }],
    ['wizard node with the canvas controller', (controller, {canvasController}) => {
      controller.FController = canvasController;
    }],
    ['target node with no controller', (controller, {tree}) => {
      controller.Node.data.node = tree;
      controller.FController = null;
    }],
  ]) {
    await t.test(name, async () => {
      const f = warehouseFixture();
      const actions = consumerWizard(f, f.addNode('dw-import'), {
        onCloseFrame: frame => closeFrame(f.controller, frame),
      });
      const result = await f.run('inspect_consumer', {target_node_id: 'dw-import'});
      assert.deepEqual([result.status, result.cleanup_complete, f.browserErrors], ['SUCCEEDED', true, []]);
      assert.deepEqual(actions, ['close', 'confirm-close', 'restore-canvas']);
    });
  }
});

test('fails closed immediately on a foreign node or controller after wizard close', async t => {
  for (const [name, closeFrame] of [
    ['foreign active node', (controller, {tree}) => {
      controller.Node.data.node = {...tree, FGuid: 'other-node'};
      controller.FController = null;
    }],
    ['foreign wizard node with no controller', controller => {
      controller.Node.data.node.ParentNode.FGuid = 'other-node';
      controller.FController = null;
    }],
    ['foreign wizard controller', controller => {
      controller.FController = {...controller.FController, FModelNode: {}};
    }],
  ]) {
    await t.test(name, async () => {
      const f = warehouseFixture();
      const actions = consumerWizard(f, f.addNode('dw-import'), {
        onCloseFrame: frame => closeFrame(f.controller, frame),
      });
      const result = await f.run('inspect_consumer', {target_node_id: 'dw-import'});
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual(f.browserErrors, ['Unowned warehouse wizard']);
      assert.deepEqual(actions, ['close', 'confirm-close']);
    });
  }
});

test('closes the consumer wizard after reading the object tree throws', async () => {
  const f = warehouseFixture();
  const actions = consumerWizard(f, f.addNode('dw-import'), {
    objectTreeView() { throw new Error('Object tree unavailable'); },
  });
  const result = await f.run('inspect_consumer', {target_node_id: 'dw-import'});
  assert.deepEqual([result.status, result.cleanup_complete], ['NOT_APPLIED', true]);
  assert.equal(result.error.code, 'WAREHOUSE_MANAGE_UNCONFIRMED');
  assert.deepEqual(f.browserErrors, ['Object tree unavailable']);
  assert.deepEqual(actions, ['close', 'confirm-close']);
});

test('activates an export through the masked input-columns step', async () => {
  const f = warehouseFixture();
  const actions = consumerWizard(f, f.addNode('dw-export'), {kind: 'export',
    addTuneMask: step => f.addElement(step, 'div', {className: 'x-mask x-border-box'})});
  const result = await f.run('activate_consumer', {target_node_id: 'dw-export'});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.activated, true);
  assert.deepEqual(actions, ['next', 'activate', 'close', 'confirm-close']);
});

test('blocks export navigation and close for other input-columns masks', async t => {
  for (const [name, className, text, nested] of [
    ['message mask', 'x-mask-msg', '', true],
    ['mask with text', 'x-mask', 'Загрузка', true],
    ['mask outside the input-columns step', 'x-mask', '', false],
  ]) {
    await t.test(name, async () => {
      const f = warehouseFixture();
      const actions = consumerWizard(f, f.addNode('dw-export'), {kind: 'export',
        addTuneMask: step => f.addElement(nested ? step : step.parentElement, 'div', {className, text})});
      const result = await f.run('inspect_consumer', {target_node_id: 'dw-export'});
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.cleanup_complete, false);
      assert.deepEqual(actions, []);
    });
  }
});

test('submits an indirect password and reads import fields through Next and Previous', async t => {
  const name = 'LOGINOM_DW_SECRET_TEST_FIXTURE';
  const value = ['synthetic', 'DW', 'fixture'].join('-');
  const previous = process.env[name];
  process.env[name] = value;
  t.after(() => previous === undefined ? delete process.env[name] : (process.env[name] = previous));
  const f = warehouseFixture();
  const primed = [];
  f.redactor = {prime({secret}) { primed.push(secret); }};
  const actions = consumerWizard(f, f.addNode('dw-import'), {activate: 'prompt',
    onSubmit: fields => assert.deepEqual(fields, {login: 'fixture-user', password: value}),
  });
  const result = await f.run('activate_consumer', {target_node_id: 'dw-import', inspect_object: 'SALES',
    prompt_auth: {login: 'fixture-user', password_ref: {env: name}}});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.activated, true);
  assert.equal(result.output.already_activated, false);
  assert.deepEqual(result.output.object_fields, {
    saved: [{id: 'AMOUNT', label: 'Amount', checked: true}],
    source: [{id: 'Sales>Amount', label: 'Amount'}],
  });
  assert.ok(primed.includes(value));
  for (const privateValue of [value, name, 'fixture-user']) assert.ok(!JSON.stringify(result).includes(privateValue));
  assert.deepEqual(actions, ['activate', 'submit', 'SALES', 'next', 'prev', 'close', 'confirm-close']);
});

test('refuses or confirms password cancellation only after verifying the empty error state', async () => {
  for (const action of [undefined, 'cancel']) {
    const f = warehouseFixture();
    const actions = consumerWizard(f, f.addNode('dw-import'), {activate: 'prompt'});
    const result = await f.run('activate_consumer', {target_node_id: 'dw-import',
      ...(action ? {prompt_auth: {action}} : {})});
    if (action) {
      assert.equal(result.status, 'SUCCEEDED');
      assert.equal(result.output.prompt_cancelled, true);
      assert.equal(result.output.activated, false);
      assert.equal(result.output.connection_state, 'error');
      assert.equal(result.output.connect_enabled, true);
      assert.deepEqual(result.output.processes, []);
      assert.deepEqual(result.output.dimensions, []);
    } else {
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error.code, 'WAREHOUSE_PASSWORD_PROMPT_REQUIRED');
    }
    assert.deepEqual(actions, ['activate', 'cancel', 'close', 'confirm-close']);
  }
});

test('reports activation errors and already activated consumers without repeating a request', async () => {
  for (const [state, expected] of [['configured', ['activate']], ['activated', []], ['none', []]]) {
    const f = warehouseFixture();
    const actions = consumerWizard(f, f.addNode('dw-import'), {state, activate: 'error'});
    const result = await f.run('activate_consumer', {target_node_id: 'dw-import'});
    if (state === 'none') {
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error.code, 'WAREHOUSE_CONSUMER_UNCONNECTED');
    } else {
      assert.equal(result.status, 'SUCCEEDED');
      assert.equal(result.output.already_activated, state === 'activated');
      assert.equal(result.output.activated, state === 'activated');
      assert.equal(result.output.connection_state, state === 'configured' ? 'error' : 'configured');
    }
    assert.deepEqual(actions, [...expected, 'close', 'confirm-close']);
  }
});

test('closes the wizard of a non-DW node without advancing it', async () => {
  const f = warehouseFixture();
  const actions = consumerWizard(f, f.addNode('other'), {kind: 'other'});
  const result = await f.run('inspect_consumer', {target_node_id: 'other'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'WAREHOUSE_NOT_DW_CONSUMER');
  assert.deepEqual(actions, ['close', 'confirm-close']);
});

function replaceReferenceFixture(initialCompatibility, {numberedConfirm = false} = {}) {
  const f = warehouseFixture();
  const target = f.addNode('dw-import');
  const sibling = f.addNode('dw-export');
  const previous = f.addNode('old-ref', {marker: icon, portName: orphanPort});
  const old = f.link('old-link', previous, target);
  const neighbor = f.link('neighbor-link', previous, sibling);
  const actions = consumerWizard(f, target, {state: 'error'});
  const model = f.controller.FController, section = {collapsed: true};
  const cache = {};
  model.FDiagram.FValidatedConnectionsCache = {FCache: cache};
  const formTid = prefix + ';ModelForm';
  const address = {Guid: cardId, ParentNode: f.module.FConnectionsNode, Active: false};
  const treeElement = f.addElement(f.root, 'div', {tid: formTid + ';pnlConnections'});
  treeElement.style.display = 'none';
  const row = f.addElement(treeElement, 'div', {attrs: {'data-recordid': 'card-record'}});
  f.addElement(row, 'span', {className: icon});
  const card = {data: {modelNode: address}};
  const group = {childNodes: [card], data: {text: 'Текущий модуль'}, isExpanded: () => true};
  card.parentNode = group;
  const treeRoot = {childNodes: [group]};
  model.Items = {pnlConnectionsContainer: section, pnlConnections: {
    el: {dom: treeElement}, getStore: () => ({getRoot: () => treeRoot}),
    getView: () => ({getNode: () => row, getRecord: () => card}),
    getSelectionModel: () => ({getSelection: () => [card]}),
  }};
  section.collapse = () => {
    section.collapsed = true;
    treeElement.style.display = 'none';
  };
  const button = (parent, tid, text, click) => {
    const element = f.addElement(parent, 'button', {tid, text, ext: {}});
    f.clicks.set(element, click);
    return element;
  };
  button(f.root, formTid + ';pnlConnectionsContainer;p.h;expand-bottom', '', () => {
    section.collapsed = false;
    treeElement.style.display = 'block';
  });
  const rowText = button(row, formTid + ';pnlConnections;headercontainer;text_Root>Текущий_модуль>DW;TreeText', 'DW', () => {
    menu.style.display = 'block';
  });
  const originalLocator = f.page.locator;
  f.page.locator = selector => {
    const locator = originalLocator(selector);
    return {...locator, async click(options) {
      if (selector === '[id="' + rowText.id + '"]:visible') assert.equal(options.button, 'right');
      return locator.click(options);
    }};
  };
  const menu = f.addElement(f.document.body, 'div', {tid: 'mn', className: 'x-menu'});
  menu.style.display = 'none';
  let added;
  button(menu, 'mn;mniAddConnectionReferenceNode', 'Добавить узел-ссылку', () => {
    menu.style.display = 'none';
    added = f.addNode('new-ref', {marker: icon, portName: outputPort, source: address});
    cache[added.port.FCell.id] = {[target.port.FCell.id]: initialCompatibility};
  });
  let selection = [];
  f.graph.setSelectionCell = cell => { selection = [cell]; };
  const getSetupSelection = f.graph.getSelectionCells;
  f.graph.getSelectionCells = () => selection.length ? selection : getSetupSelection();
  button(f.root, formTid + ';btnRemoveSelected', 'Удалить', () => {
    assert.deepEqual(selection, [old.FCell]);
    const messageBox = numberedConfirm ? 'msgbox-1' : 'msgbox';
    if (numberedConfirm) {
      f.root.classList.add('bg-mask-message');
      addOffscreenMessageBox(f);
    }
    const dialog = f.addElement(f.document.body, 'div', {className: 'x-window x-message-box', ext: {}});
    f.addElement(dialog, 'div', {tid: messageBox + ';cnt;cnt;cmp', text: 'Удалить выделенную связь?'});
    button(dialog, messageBox + ';tlb;yes', 'Удалить', () => {
      f.links.splice(f.links.indexOf(old), 1);
      previous.port.FCell.edges = [neighbor.FCell];
      target.port.FCell.edges = [];
      f.drawings.get(old.FCell).remove();
      dialog.remove();
      if (numberedConfirm) f.root.classList.remove('bg-mask-message');
    });
  });
  const drops = [];
  const targetCell = target.port.FCell;
  let mousePoint, fromPoint;
  f.page.mouse.move = async (x, y) => {
    mousePoint = {x, y};
    if (f.graph.isMouseDown) {
      const {x: left, y: top, width, height} = target.portDrawing.rect;
      const atTarget = x >= left && x < left + width && y >= top && y < top + height;
      f.graph.connectionHandler = {first: fromPoint, previous: {cell: added.port.FCell},
        marker: {validState: atTarget ? {cell: targetCell} : null}};
    }
  };
  f.page.mouse.down = async () => {
    f.graph.isMouseDown = true;
    fromPoint = mousePoint;
  };
  f.page.mouse.up = async () => {
    f.graph.isMouseDown = false;
    const atTarget = f.graph.connectionHandler.marker.validState?.cell === targetCell;
    const compatible = cache[added.port.FCell.id][targetCell.id];
    drops.push({atTarget, compatible});
    if (atTarget && compatible === true) f.link('new-link', added, target);
  };
  const setCompatibility = value => { cache[added.port.FCell.id][targetCell.id] = value; };
  return {f, target, previous, neighbor, actions, section, drops, setCompatibility};
}

test('replaces only the selected link through the numbered deletion dialog', async () => {
  const {f, target, neighbor} = replaceReferenceFixture(true, {numberedConfirm: true});
  const result = await f.run('replace_reference', {target_node_id: target.node.FGuid, connection_id: cardId});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.new_reference_node_id, 'new-ref');
  assert.equal(f.links[0], neighbor);
  assert.deepEqual(f.links.map(edge => edge.FGuid), ['neighbor-link', 'new-link']);
});

test('holds the mouse while compatibility is pending and replaces only the requested input after approval', async () => {
  const {f, target, previous, neighbor, actions, section, drops, setCompatibility} = replaceReferenceFixture();
  const pendingLinks = [];
  f.page.waitForTimeout = async () => {
    if (!f.graph.isMouseDown) return;
    pendingLinks.push(f.links.map(edge => edge.FGuid));
    setCompatibility(true);
  };
  const result = await f.run('replace_reference', {target_node_id: target.node.FGuid, connection_id: cardId});
  assert.deepEqual(drops, [{atTarget: true, compatible: true}]);
  assert.deepEqual(pendingLinks, [['neighbor-link']]);
  assert.equal(result.status, 'SUCCEEDED');
  assert.match(result.output.new_reference_node_id, /^new-ref$/);
  assert.equal(result.output.old_reference_node_id, previous.node.FGuid);
  assert.equal(result.output.connection_id, cardId);
  assert.equal(result.output.package_saved, false);
  assert.equal(f.links[0], neighbor);
  assert.deepEqual(f.links.map(edge => edge.FGuid), ['neighbor-link', 'new-link']);
  assert.deepEqual(actions, ['close', 'confirm-close']);
  assert.equal(section.collapsed, true);
});

test('follows a moving input port under an mxGraph overlay and drops only after approval', async () => {
  const {f, target, neighbor, drops, setCompatibility} = replaceReferenceFixture();
  const {x, y, width, height} = target.portDrawing.rect;
  const selectedIcon = f.addElement(f.canvas, 'g');
  selectedIcon.rect = target.portDrawing.rect;
  selectedIcon.style.display = 'none';
  const heldMoves = [];
  const move = f.page.mouse.move;
  f.page.mouse.move = async (x, y, options) => {
    if (f.graph.isMouseDown) {
      heldMoves.push({x, y, steps: options?.steps});
      selectedIcon.style.display = 'block';
    }
    await move(x, y);
  };
  let polls = 0;
  f.page.waitForTimeout = async () => {
    if (!f.graph.isMouseDown) return;
    if (++polls === 1) {
      target.portDrawing.rect = {x: x + 30, y, width: width * 2, height};
      selectedIcon.rect = target.portDrawing.rect;
      f.graph.connectionHandler.marker.validState = null;
    } else {
      setCompatibility(true);
    }
  };

  const result = await f.run('replace_reference', {target_node_id: target.node.FGuid, connection_id: cardId});
  assert.equal(f.document.elementFromPoint(x + 30 + width, y + height / 2), selectedIcon);
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(heldMoves, [
    {x: x + width / 2, y: y + height / 2, steps: 16},
    {x: x + 30 + width, y: y + height / 2, steps: 1},
  ]);
  assert.deepEqual(drops, [{atTarget: true, compatible: true}]);
  assert.equal(result.output.new_reference_node_id, 'new-ref');
  assert.equal(f.links[0], neighbor);
  assert.deepEqual(f.links.map(edge => edge.FGuid), ['neighbor-link', 'new-link']);
});

test('cancels the drag without creating a link when Studio rejects compatibility', async () => {
  const {f, target, neighbor, drops} = replaceReferenceFixture(false);
  let waitedForCompatibility = false;
  f.page.waitForTimeout = async () => { waitedForCompatibility ||= f.graph.isMouseDown; };
  const result = await f.run('replace_reference', {target_node_id: target.node.FGuid, connection_id: cardId});
  assert.equal(waitedForCompatibility, false);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WAREHOUSE_LINK_INCOMPATIBLE');
  assert.deepEqual(drops, [{atTarget: false, compatible: false}]);
  assert.deepEqual(f.links, [neighbor]);
});

test('resolves a regular secret file under the configured directory and rejects traversal', async t => {
  const root = await mkdtemp(join(tmpdir(), 'dock-dw-test-'));
  const name = 'LOGINOM_DW_SECRETS_DIR', previous = process.env[name];
  process.env[name] = root;
  t.after(async () => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
    await rm(root, {recursive: true, force: true});
  });
  const value = ['fixture', 'file', 'value'].join('-');
  await mkdir(join(root, 'nested'));
  await writeFile(join(root, 'nested', 'input.txt'), value + '\n');
  const f = warehouseFixture();
  const actions = consumerWizard(f, f.addNode('dw-file'), {
    activate: 'prompt', onSubmit: fields => assert.equal(fields.password, value),
  });
  const run = file => f.run('activate_consumer', {
    target_node_id: 'dw-file', prompt_auth: {password_ref: {file}},
  });
  await assert.rejects(run('../input.txt'), /^Error: WAREHOUSE_SECRET_REF_UNAVAILABLE$/);
  if (process.platform !== 'win32') {
    await symlink('nested', join(root, 'linked'));
    await assert.rejects(run('linked/input.txt'), /^Error: WAREHOUSE_SECRET_REF_UNAVAILABLE$/);
  }
  assert.deepEqual(actions, []);
  const result = await run('nested/input.txt');
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.activated, true);
  assert.ok(!JSON.stringify(result).includes(value));
});

test('rejects raw passwords and writable actions on read-only packages before opening Studio', async () => {
  const f = warehouseFixture({readOnly: true});
  const actions = consumerWizard(f, f.addNode('dw-import'));
  await assert.rejects(f.run('activate_consumer', {target_node_id: 'dw-import'}), /writable prepared Studio scenario/);
  await assert.rejects(f.run('activate_consumer', {target_node_id: 'dw-import',
    prompt_auth: {password: ['fixture', 'raw'].join('-')},
  }), /prompt_auth/);
  assert.deepEqual(actions, []);
});

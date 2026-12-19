import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const request = {operation_id: 'postgres-manage', document_id: 'doc-1', workflow_id: 'wf-1'};
const id = n => 'd0000000-0000-4000-8000-' + String(n).padStart(12, '0');
const op = () => findStudioOp('dock_connection_postgres_manage');

test('only PostgreSQL reference inspection admits a read-only prepared package', () => {
  const {workspaceContext} = createStudioFixture({readOnly: true});
  assert.ok(op());
  op().prepare({...request, action: 'inspect_references'}, workspaceContext);
  assert.throws(() => op().prepare({...request, action: 'force_delete', connection_id: id(1),
    confirm_force_delete: true}, workspaceContext), /writable/);
});

test('PostgreSQL management requires explicit delete confirmation and distinct normalized batch GUIDs', () => {
  const {workspaceContext} = createStudioFixture();
  assert.throws(() => op().prepare({...request, action: 'force_delete', connection_id: id(1)}, workspaceContext), /confirm/);
  assert.throws(() => op().prepare({...request, action: 'batch_reset_labels',
    connection_ids: [id(1), '{' + id(1).toUpperCase() + '}']}, workspaceContext), /unique/);
});

function fixture({readOnly = false, foreignMenu = false, sharedReference = false, orphanedTarget = false,
  refuseConfirmation = false, retainConnectionOutput = false} = {}) {
  const f = createStudioFixture({readOnly});
  const {globals, document, workflow, pkg, controller, components} = f;
  const body = document.body, model = controller.FController;
  const ref = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state.workflow_ref;
  const prefix = ref.prefix;
  const graphPrefix = prefix + ';Graph;';
  const icon = 'bg-vendor-icon-postgresunidacdbconnection';
  const module = {ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {}};
  workflow.ParentNode = module;
  const connections = module.FConnectionsNode;
  const query = document.querySelectorAll.bind(document);
  document.querySelectorAll = css => {
    const prefix = /^\[data-tid\^="([^"]*)"\]$/.exec(css)?.[1];
    return prefix === undefined ? query(css) : query('[data-tid]').filter(el => el.getAttribute('data-tid').startsWith(prefix));
  };
  const handlers = new Map(), gestures = [], journal = [];
  const add = (parent, tid, text = '', handler, options) => {
    const element = f.addElement(parent, 'div', {tid, text, ...options});
    if (handler) handlers.set(element, handler);
    const bounds = element.getBoundingClientRect.bind(element);
    element.getBoundingClientRect = () => {
      const r = bounds(), rect = {...r, left: r.x, top: r.y, right: r.x + r.width, bottom: r.y + r.height};
      return {...rect, toJSON: () => rect};
    };
    return element;
  };
  const moduleRoot = add(body, 'module');
  const listRoot = add(body, 'connections');
  const crumbModule = prefix + ';cnrNaviMode;b.s_module';
  const crumbFlow = prefix + ';cnrNaviMode;b.s_flow';
  const moduleView = {FView: {el: {dom: moduleRoot}}};
  class ConnectionsViewWizard {}
  Object.defineProperty(moduleView, 'constructor', {value: {name: 'ListViewForm'}});
  const view = Object.assign(new ConnectionsViewWizard(), {FView: {el: {dom: listRoot}}});
  function show(node, view) {
    controller.Node.data.node = node;
    controller.FController = view;
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === connections ? '' : 'none';
  }
  add(body, crumbModule, 'Module', () => show(module, moduleView));
  add(body, crumbFlow, 'Scenario');
  ref.navigation_path = [{tid: crumbModule, label: 'Module'}, {tid: crumbFlow, label: 'Scenario'}];
  const tiles = prefix + ';ListViewForm;cntTile;ListView;headercontainer;title_';
  add(moduleRoot, tiles + 'connections', 'Подключения', () => show(connections, view));
  add(moduleRoot, tiles + 'scenario', 'Scenario', () => show(workflow, model));

  const cards = [], selected = [], cardRows = new Map();
  function menu() {
    const menuTid = foreignMenu ? 'mn-extra' : 'mn-7';
    const root = add(body, menuTid, '', undefined, {className: 'x-menu', ext: {}});
    components.get(root.id).hide = () => root.remove();
    add(root, menuTid + ';btnToggleGenerateTitleMode', '', undefined, {className: 'x-menu-item-disabled'});
    add(root, menuTid + ';mniAutogenerateSelectedTitles', 'Сгенерировать автоматические метки', () => {
      gestures.push('batch');
      for (const card of selected) card.data.GeneratedTitle = true;
      root.remove();
    });
  }
  for (const n of [1, 2, 3]) {
    const record = {data: {Title: 'Card ' + n, Data: {Guid: Promise.resolve(id(n))}, Group: 'PostgreSQL',
      IconCls: icon, ConnectionStatus: n === 1 ? 1 : 0, Deletable: true, GeneratedTitle: false,
      ConnectionPath: n === 2 ? 'pg.example.test:5432:demo' : ''}};
    cards.push(record);
    cardRows.set(record, add(listRoot, 'row-' + n, record.data.Title, opts => {
      if (opts.button === 'right') {menu(); return;}
      if (!opts.modifiers?.includes('Control')) selected.splice(0);
      selected.push(record);
    }));
  }
  view.ListView = {getNode: record => cardRows.get(record)};
  view.Store = {getRange: () => cards, getCount: () => cards.length, getAt: i => cards[i]};
  globals.bg.ext = {GetStoreSource: store => store, GetSelectedGridRecords: () => selected};

  function confirm(maskedRoot, title, message, caption, dispatch) {
    const root = add(body, null, '', undefined, {className: 'x-message-box', ext: {title}});
    const prefix = title ? 'msgbox' : 'msgbox-4';
    const close = () => {
      maskedRoot.classList.remove('bg-mask-message');
      root.remove();
    };
    maskedRoot.classList.add('bg-mask-message');
    add(root, prefix + ';cnt;cnt;cmp', message);
    add(root, prefix + ';tlb;yes', caption, () => {dispatch(); close();});
    add(root, prefix + (title ? ';tlb;no' : ';tlb;cancel'), 'Отмена', () => {
      gestures.push('dismiss');
      close();
    });
  }
  add(listRoot, prefix + ';ConnectionsViewWizard;tbrActions;btnDeleteConnection', '', async () => {
    const [record] = selected;
    const deletedGuid = await record.data.Data.Guid;
    const caption = refuseConfirmation ? 'Да' : 'Удалить';
    confirm(listRoot, 'Удаление подключения', 'Действительно удалить подключение ' + record.data.Title + '?', caption, () => {
      gestures.push('delete card');
      cards.splice(cards.indexOf(record), 1);
      cardRows.get(record).remove();
      for (const reference of nodes.filter(node => node.FReferenceGuid === deletedGuid)) {
        reference.SourceNode = null;
        if (retainConnectionOutput) continue;
        const [port] = reference.FPorts[0].FCollection;
        for (const cell of [port.FCell, ...port.FCell.edges]) {
          const element = states.get(cell).shape.node;
          element.setAttribute('data-tid', element.getAttribute('data-tid').replace('Output_Connection-0', 'Output_Undefined-0'));
        }
      }
    });
  });

  const graphContainer = add(body, 'diagram-container');
  const canvas = add(graphContainer, prefix + ';ModelForm;cmpDiagram');
  model.FView.el.dom = canvas;
  Object.assign(canvas, {rect: {x: 240, y: 120, width: 900, height: 610}, scrollLeft: 0, scrollTop: 0});
  Object.assign(globals, {innerWidth: 1280, innerHeight: 800});
  globals.getComputedStyle = el => ({...el.style, overflowX: 'visible', overflowY: 'visible'});
  document.documentElement = body;
  const paletteTid = prefix + ';ModelForm;pnlConnections;headercontainer;text_Root>Текущий_модуль';
  const palette = add(body, 'palette');
  const root = add(palette, paletteTid + ';TreeText', 'Текущий модуль');
  const treeRow = add(palette, 'tree-row', '', undefined, {attrs: {'data-recordid': 'replacement'}});
  const treeItem = add(treeRow, paletteTid + '>Card_2;TreeText', 'Card 2');
  treeItem.rect = {x: 20, y: 200, width: 140, height: 28};
  treeItem.scrollIntoView = () => {};
  model.Items = {pnlConnections: {getView: () => ({getRecord: el => el === treeRow ? {data: {modelNode: {Guid: id(2)}}} : null})}};
  const componentsTab = prefix + ';ModelForm;pnlVendorsContainer;p.h;p.t';
  add(body, componentsTab, '', () => {root.style.display = treeItem.style.display = 'none';});
  const nodes = [], states = new Map();
  let selectedNode;
  const graph = {container: canvas, view: {getState: cell => states.get(cell), scale: 1, translate: {x: 0, y: 0}},
    getSelectionCells: () => selectedNode ? [selectedNode.FCell] : []};
  model.FDiagram = {FNodes: {FCollection: nodes}, FmxGraph: graph};
  model.FCreateDraggedNodeStarted = model.FDraggingOverGraph = false;
  function node(nodeId, label, FIconCls, portName, FReferenceGuid) {
    const FCell = {geometry: {x: 100, y: 120}};
    const node = {FGuid: nodeId, FIconCls, FCell, FReferenceGuid};
    const drawingName = nodeId === 'reference' ? '↶Canvas_label@0' : nodeId;
    const drawing = add(canvas, graphPrefix + drawingName, label, () => {selectedNode = node;});
    const portCell = {parent: FCell, id: nodeId, edges: []};
    const port = {parent: node, FCell: portCell};
    const portEl = add(canvas, graphPrefix + drawingName + ';' + portName);
    drawing.rect = {x: 640 + 160 * (nodes.length % 2), y: 170 + 130 * Math.floor(nodes.length / 2), width: 55, height: 70};
    portEl.rect = {x: drawing.rect.x + 55, y: drawing.rect.y + 35, width: 12, height: 12};
    node.FLabel = {parent: node, FCell: {parent: FCell}, FRawValue: label};
    node.FPorts = [{FCollection: [port]}];
    states.set(FCell, {shape: {node: drawing}});
    states.set(portCell, {shape: {node: portEl}});
    nodes.push(node);
    return portCell;
  }
  const output = node('reference', 'Canvas label', icon,
    orphanedTarget ? 'Output_Undefined-0' : 'Output_Connection-0', id(orphanedTarget ? 99 : 1));
  node('orphan', 'Old label', icon, 'Output_Undefined-0', id(99));
  const input = node('import', 'Import', 'bg-vendor-icon-dbimport', 'Input_Connection-0');
  const free = node('free', 'Free import', 'bg-vendor-icon-dbimport', 'Input_Connection-0');
  function connect(source, target) {
    const edge = {source, target};
    source.edges.push(edge); target.edges.push(edge);
    const terminal = cell => states.get(cell).shape.node.getAttribute('data-tid').slice(graphPrefix.length).replace(';', '|');
    const drawing = add(canvas, graphPrefix + terminal(source) + '|' + terminal(target));
    states.set(edge, {shape: {node: drawing}});
  }
  connect(output, input);
  if (sharedReference) connect(output, free);
  add(body, prefix + ';ModelForm;btnRemoveSelected', '', () => {
    confirm(graphContainer, '', 'Удалить выделенный узел?', 'Да', () => {
      gestures.push('delete reference');
      const [port] = selectedNode.FPorts[0].FCollection;
      for (const edge of port.FCell.edges) {
        states.get(edge).shape.node.remove();
        edge.target.edges.splice(edge.target.edges.indexOf(edge), 1);
      }
      states.get(port.FCell).shape.node.remove();
      states.get(selectedNode.FCell).shape.node.remove();
      nodes.splice(nodes.indexOf(selectedNode), 1);
      selectedNode = null;
    });
    if (refuseConfirmation) selectedNode = null;
  });
  show(workflow, model);

  let tick = Date.now();
  globals.Date = {now: () => tick};
  const evaluate = (fn, ...args) => typeof fn === 'string'
    ? runInNewContext(fn, globals)
    : runInNewContext('(' + fn.toString() + ')(...args)', {...globals, args});
  const locator = (css, parent = () => [body]) => {
    const visible = css.endsWith(':visible');
    const selector = css.replace(/:visible$/, '');
    const find = () => parent().flatMap(p => p.querySelectorAll('[data-tid]')).filter(el => {
      const parts = [...selector.matchAll(/\[([a-z-]+)([\^$*]?=)("(?:\\.|[^"])*")\]/g)];
      if (selector.startsWith('[data-recordid=') && selector.endsWith(' [data-tid]'))
        return el.closest(selector.split(' ')[0]) !== null;
      return (!visible || el.checkVisibility()) && parts.every(([, attr, operator, value]) => {
        const actual = el.getAttribute(attr), expected = JSON.parse(value);
        return operator === '=' ? actual === expected : actual?.[{'^=': 'startsWith', '$=': 'endsWith', '*=': 'includes'}[operator]](expected);
      });
    });
    const one = () => {
      const elements = find();
      assert.equal(elements.length, 1, css);
      return elements[0];
    };
    const click = async options => {
      const element = one();
      if (!options.trial) await handlers.get(element)(options);
    };
    return {find, click, dblclick: click, count: async () => find().length,
      isVisible: async () => find().some(el => el.checkVisibility()),
      locator: css => locator(css, find), and: other => locator(css, () => [{querySelectorAll: () => find().filter(el => other.find().includes(el))}]),
      evaluate: (fn, arg) => evaluate(fn, one(), arg), evaluateAll: (fn, arg) => evaluate(fn, find(), arg)};
  };
  let mousePoint, mouseSource, replacement;
  const page = {
    evaluate: (fn, arg) => evaluate(fn, arg?.b?.value ? {...arg, b: arg.b.value} : arg),
    async evaluateHandle(code, arg) {
      const value = await evaluate(code, arg);
      return {value, evaluate: async (fn, arg) => structuredClone(await fn(value, arg)), dispose: async () => {}};
    },
    async waitForTimeout(ms) {tick += ms;},
    locator,
    mouse: {
      move: async (x, y) => {mousePoint = {x, y};},
      down: async () => {
        mouseSource = document.elementFromPoint(mousePoint.x, mousePoint.y);
        if (!replacement || mouseSource !== states.get(replacement).shape.node) return;
        graph.isMouseDown = true;
        graph.connectionHandler = {first: {}, previous: {cell: replacement}, marker: {validState: {cell: input}}};
        model.FDiagram.FHandlers = {FConnectionHandler: {FDelegationHandler: {FMouseDown: true}}};
        model.FDiagram.FValidatedConnectionsCache = {FCache: {[replacement.id]: {[input.id]: true}}};
      },
      up: async () => {
        if (mouseSource === treeItem && canvas.contains(document.elementFromPoint(mousePoint.x, mousePoint.y))) {
          replacement = node('new-reference', 'Card 2', icon, 'Output_Connection-0', id(2));
          gestures.push('place reference');
        } else if (replacement && mouseSource === states.get(replacement).shape.node
          && document.elementFromPoint(mousePoint.x, mousePoint.y) === states.get(input).shape.node) {
          connect(replacement, input);
          gestures.push('link reference');
        }
        mouseSource = null;
      },
    },
  };
  const runtime = createActionRuntime({...f.workspaceContext, pinned: {actions: new Map(), selectors: new Map()},
    now: () => tick, execute: code => runInNewContext(code, {Date: globals.Date})(page), onRecord: record => journal.push(record)});
  let call = 0;
  return {cards, nodes, gestures, journal, async run(action, params = {}, expectWorkflow = true) {
    const result = await runtime.runStudioOp(op(), {...request, operation_id: 'pg-manage-' + ++call, action, ...params});
    if (expectWorkflow) assert.equal(controller.Node.data.node, workflow);
    return result;
  }};
}

test('inspection resolves live and orphaned GUIDs in a read-only scenario and reports free inputs', async () => {
  const {run, journal, gestures} = fixture({readOnly: true});
  const result = await run('inspect_references');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output.references, [
    {node_id: 'orphan', canvas_label: 'Old label', connection_id: null, module_label: null,
      orphaned: true, card_active: false, consumer_node_ids: [], output_port: 'Output_Undefined-0'},
    {node_id: 'reference', canvas_label: 'Canvas label', connection_id: id(1), module_label: 'Card 1',
      orphaned: false, card_active: true, consumer_node_ids: ['import'], output_port: 'Output_Connection-0'},
  ]);
  assert.deepEqual(result.output.unconnected_imports, ['free']);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(gestures, []);
  assert.doesNotMatch(JSON.stringify(journal), /Canvas label|Old label|Card 1|pg\.example\.test/);
});

test('force deletion preserves import nodes, and only optionally removes the affected reference', async t => {
  for (const [retainConnectionOutput, cleanup_orphans] of [[false, false], [false, true], [true, false], [true, true]]) {
    const port = retainConnectionOutput ? 'Output_Connection-0' : 'Output_Undefined-0';
    await t.test(port + ' with cleanup_orphans=' + cleanup_orphans, async () => {
      const {run, nodes, cards, gestures} = fixture({retainConnectionOutput});
      const result = await run('force_delete', {connection_id: id(1), confirm_force_delete: true, cleanup_orphans});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.deepEqual(result.output.orphaned_references, cleanup_orphans ? [] : ['reference']);
      assert.deepEqual(result.output.removed_references, cleanup_orphans ? ['reference'] : []);
      assert.deepEqual(result.output.affected_consumers, ['import']);
      assert.equal(cards.length, 2);
      assert.deepEqual(nodes.map(node => node.FGuid), cleanup_orphans ? ['orphan', 'import', 'free'] : ['reference', 'orphan', 'import', 'free']);
      assert.deepEqual(gestures, cleanup_orphans ? ['delete card', 'delete reference'] : ['delete card']);
      const after = await run('inspect_references');
      assert.deepEqual(after.output.unconnected_imports, cleanup_orphans ? ['free', 'import'] : ['free']);
      assert.ok(after.output.references.every(ref => ref.orphaned));
      if (!cleanup_orphans) {
        const orphan = after.output.references.find(ref => ref.node_id === 'reference');
        assert.equal(orphan.output_port, port);
        assert.deepEqual(orphan.consumer_node_ids, ['import']);
      }
    });
  }
});

test('batch generation changes exactly the selected GUIDs and hides generated addresses', async () => {
  const {run, cards, gestures, journal} = fixture();
  const result = await run('batch_reset_labels', {connection_ids: [id(1), id(2)]});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.single_toggle_disabled, true);
  assert.deepEqual(result.output.updated_connections, [
    {connection_id: id(1), generated_title: true, label: 'Card 1'},
    {connection_id: id(2), generated_title: true, label: null},
  ]);
  assert.deepEqual(cards.map(card => card.data.GeneratedTitle), [true, true, false]);
  assert.deepEqual(gestures, ['batch']);
  assert.doesNotMatch(JSON.stringify(journal), /Card 1|pg\.example\.test/);
});

test('replacement refuses a shared reference before dispatching deletion', async t => {
  for (const orphanedTarget of [false, true]) await t.test(String(orphanedTarget), async () => {
    const {run, gestures} = fixture({sharedReference: true, orphanedTarget});
    const result = await run('replace_reference', {target_node_id: 'import', connection_id: id(2)});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.deepEqual(gestures, []);
  });
});


test('batch generation refuses a foreign menu with similar item IDs', async () => {
  const {run, cards, gestures} = fixture({foreignMenu: true});
  const result = await run('batch_reset_labels', {connection_ids: [id(1), id(2)]}, false);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(cards.map(card => card.data.GeneratedTitle), [false, false, false]);
  assert.deepEqual(gestures, []);
});


test('replacement reconnects imports with live and orphaned references to the exact card', async t => {
  for (const orphanedTarget of [false, true]) await t.test(String(orphanedTarget), async () => {
    const {run, gestures} = fixture({orphanedTarget});
    const result = await run('replace_reference', {target_node_id: 'import', connection_id: id(2)});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.old_reference_node_id, 'reference');
    assert.equal(result.output.new_reference_node_id, 'new-reference');
    assert.deepEqual(gestures, ['delete reference', 'place reference', 'link reference']);
    const inspected = await run('inspect_references');
    const replacement = inspected.output.references.find(ref => ref.node_id === 'new-reference');
    assert.equal(replacement.connection_id, id(2));
    assert.deepEqual(replacement.consumer_node_ids, ['import']);
  });
});

test('unconfirmed PostgreSQL deletions dismiss their message box without mutating the package', async t => {
  for (const [action, params] of [
    ['force_delete', {connection_id: id(1), confirm_force_delete: true}],
    ['replace_reference', {target_node_id: 'import', connection_id: id(2)}],
  ]) await t.test(action, async () => {
    const {run, gestures} = fixture({refuseConfirmation: true});
    const result = await run(action, params, false);
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(gestures, ['dismiss']);
    const inspected = await run('inspect_references');
    assert.equal(inspected.status, 'SUCCEEDED', JSON.stringify(inspected));
  });
});

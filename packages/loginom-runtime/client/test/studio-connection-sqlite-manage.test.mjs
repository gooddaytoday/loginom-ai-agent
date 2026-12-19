import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { validateActionParameters } from '../lib/action-catalog.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const request = { operation_id: 'sqlite-test', document_id: 'doc-1', workflow_id: 'wf-1' };
const connectionId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const op = () => findStudioOp('dock_connection_sqlite_manage');

test('only inventory and reference inspection are admitted on read-only packages', () => {
  const { workspaceContext } = createStudioFixture({ readOnly: true });
  assert.ok(op(), 'the SQLite management tool is registered');
  for (const action of ['list_cards', 'inspect_references']) {
    assert.equal(op().prepare({ ...request, action }, workspaceContext).parameters.action, action);
  }
  assert.throws(() => op().prepare({ ...request, action: 'force_delete', connection_id: connectionId,
    confirm_action: 'cancel' }, workspaceContext), /writable/);
});

test('confirmation and exclusive source are validated before opening Studio', () => {
  const { workspaceContext } = createStudioFixture();
  const prepare = args => op().prepare({ ...request, ...args }, workspaceContext);
  assert.throws(() => prepare({ action: 'force_delete', connection_id: connectionId }), /confirmation/);
  assert.throws(() => prepare({ action: 'force_delete', connection_id: connectionId,
    confirm_action: 'cancel', cleanup_orphans: true }), /confirmation/);
  assert.throws(() => prepare({ action: 'link_reference', target_node_id: 'dst',
    source_node_id: 'src', connection_id: connectionId }), /source/);
  assert.throws(() => prepare({ action: 'replace_reference', target_node_id: 'dst' }), /source/);
  const prepared = prepare({ action: 'list_cards', query: 'demo.sqlite', scope: 'path' });
  assert.equal(prepared.browserTask.parameters.query, 'demo.sqlite');
  assert.equal(Object.hasOwn(prepared.parameters, 'query'), false);
});

const copyId = 'aaaaaaaa-bbbb-cccc-dddd-ffffffffffff';
const dataTid = 'MF;TF-1;Graph;import|Output_Data-0|export|Input_Data-0';

function studio(options = {}) {
  const f = createStudioFixture(options);
  const { document, globals, pkg, workflow, controller, components } = f;
  const { workflow_ref: ref } = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const prefix = ref.prefix;
  ref.navigation_path = [{ label: 'Module' }, { label: 'Scenario' }];
  const form = prefix + ';ModelForm';
  const actions = new Map(), gestures = [];
  let tick = Date.now();
  globals.Date = { now: () => tick };
  globals.CSS = { escape: value => value };

  const adapt = el => {
    const query = el.querySelectorAll.bind(el);
    el.querySelectorAll = css => {
      const match = /^\[data-tid([\^$*])="([^"]*)"\]$/.exec(css);
      if (!match) return query(css);
      const [, op, operand] = match;
      const method = { '^': 'startsWith', '$': 'endsWith', '*': 'includes' }[op];
      return query('[data-tid]').filter(el => el.getAttribute('data-tid')[method](operand));
    };
    return el;
  };
  const body = adapt(document.body);
  const el = (parent, tid, options = {}) => adapt(f.addElement(parent, 'div', { tid, ...options }));
  const control = (parent, tid, text, action, native = {}) => {
    const node = el(parent, tid, { text, ext: native });
    actions.set(node, action);
    return node;
  };
  const cmp = element => components.get(element.id);
  const scenario = el(body, form);
  const canvas = el(scenario, form + ';cmpDiagram');
  canvas.rect = { x: 100, y: 200, width: 900, height: 500 };
  const moduleRoot = el(body, 'module');
  const listRoot = el(body, prefix + ';ConnectionsViewWizard');
  const model = controller.FController;
  model.FView.el.dom = scenario;
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} };
  workflow.ParentNode = module;
  const navigate = (node, view) => {
    controller.Node.data.node = node;
    controller.FController = view;
    scenario.style.display = node === workflow ? '' : 'none';
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === module.FConnectionsNode ? '' : 'none';
  };
  class ConnectionsViewWizard {}
  const view = Object.assign(new ConnectionsViewWizard(), { FView: { el: { dom: listRoot } }, FCustomItems: {} });
  const moduleView = { FView: { el: { dom: moduleRoot } } };
  navigate(workflow, model);
  control(body, prefix + ';cnrNaviMode;b.s_0', 'Module', () => navigate(module, moduleView), { _node: { data: { node: module } } });
  control(moduleRoot, prefix + ';ListView;headercontainer;title_1', 'Подключения', () => navigate(module.FConnectionsNode, view));
  control(moduleRoot, prefix + ';ListView;headercontainer;title_2', 'Scenario', () => navigate(workflow, model));

  const sqliteIcon = 'bg-vendor-icon-sqliteunidacdbconnection';
  const makeCard = (Guid, Title, ConnectionPath, IconCls = sqliteIcon) => ({
    data: { Data: { Guid, Visibility: 1 }, Title, ConnectionPath, IconCls, ConnectionStatus: 1, Deletable: true, GeneratedTitle: false },
  });
  const original = makeCard(connectionId.toUpperCase(), 'Shared DB', '/Fixtures/Demo.db');
  const copy = makeCard(copyId, 'Shared DB', original.data.ConnectionPath);
  const redacted = makeCard('bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee', 'token: example', 'MemorySample');
  const records = [original, copy, redacted, makeCard('cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee', 'Other', '', 'other')];
  let selected = [copy];
  const tiles = new Map(records.map((record, index) => [record, control(listRoot, 'row-' + index, record.data.Title, () => { selected = [record]; })]));
  const rebuild = () => { view.Store = f.makeStore(records, options.store); };
  rebuild();
  view.ListView = {
    getNode: record => tiles.get(record),
    getRecord: row => records.find(record => tiles.get(record) === row),
    getSelectionModel: () => ({ deselectAll: () => { selected = []; }, select: rows => { selected = [...rows]; } }),
  };
  globals.bg.ext = { GetStoreSource: store => store, GetSelectedGridRecords: () => selected };

  const graphNodes = [], graphLinks = [];
  let cells = [], removeCount = 0, dragTarget, dragSource;
  const graph = {
    container: canvas,
    connectionHandler: { marker: {} },
    view: { getState: cell => cell ? { shape: { node: cell.drawing } } : null },
    getSelectionCells: () => cells,
    setSelectionCell: cell => { cells = [cell]; },
    setSelectionCells: next => { cells = next; },
  };
  model.FDiagram = { FmxGraph: graph, FNodes: { FCollection: graphNodes }, FLinks: { FCollection: graphLinks } };
  const makeNode = (id, icon, ports, source, x) => {
    const node = { FGuid: id, FIconCls: icon, FLabel: { FRawValue: id },
      FCell: {}, data: { SourceNode: source } };
    node.FPorts = [{ FCollection: ports.map((port, index) => {
      const drawing = el(canvas, prefix + ';Graph;' + id + ';' + port);
      drawing.rect = { x, y: 250 + index * 30, width: 18, height: 18 };
      return { parent: node, FCell: { drawing } };
    }) }];
    graphNodes.push(node);
    return node;
  };
  const addEdge = (id, from, to) => {
    const end = port => port.FCell.drawing.getAttribute('data-tid').split(';').slice(-2).join('|');
    const drawing = el(canvas, prefix + ';Graph;' + end(from) + '|' + end(to));
    drawing.rect = { x: 980, y: 500, width: 12, height: 12 };
    const link = { FGuid: id, FSourcePort: from, FTargetPort: to, FCell: { drawing, source: from.FCell, target: to.FCell } };
    graphLinks.push(link);
    return link;
  };
  const source = makeNode('ref', sqliteIcon, ['Output_Connection-0'], original.data.Data, 130);
  const replacement = makeNode('copy', sqliteIcon, ['Output_Connection-0'], copy.data.Data, 190);
  const input = makeNode('import', 'bg-vendor-icon-dbimport', ['Input_Connection-0', 'Output_Data-0'], null, 290);
  const output = makeNode('export', 'bg-vendor-icon-dbexport', ['Input_Connection-0', 'Input_Data-0'], null, 500);
  const ports = node => node.FPorts[0].FCollection;
  if (!options.unconnected) addEdge('sqlite-import', ports(source)[0], ports(input)[0]);
  if (options.shared) addEdge('sqlite-export', ports(source)[0], ports(output)[0]);
  addEdge('data', ports(input)[1], ports(output)[1]);

  const openDialog = (title, message, caption, yes) => {
    globals.Ext.Msg?.el?.dom.remove();
    const modal = el(body, 'msgbox-1', { className: 'x-window x-message-box', ext: { cfg: { title, message } } });
    globals.Ext.Msg = cmp(modal);
    control(modal, 'msgbox-1;tlb;yes', caption, () => { modal.style.display = 'none'; yes(); });
    control(modal, 'msgbox-1;tlb;no', 'Нет', () => { modal.style.display = 'none'; });
  };
  openDialog('Other', 'Hidden dialog', 'Да', () => assert.fail('hidden message used'));
  globals.Ext.Msg.el.dom.style.display = 'none';
  const del = control(listRoot, prefix + ';ConnectionsViewWizard;tbrActions;btnDeleteConnection', 'Удалить', () => {
    assert.equal(selected.length, 1);
    const [target] = selected;
    openDialog('Удаление подключения', options.unexpectedDialog ? 'Другое сообщение' : 'Действительно удалить подключение ' + target.data.Title + '?',
      'Удалить', () => {
        records.splice(records.indexOf(target), 1);
        rebuild();
        for (const n of graphNodes.filter(n => n.data.SourceNode === target.data.Data)) {
          n.data.SourceNode = null;
          const { drawing } = ports(n)[0].FCell;
          drawing.setAttribute('data-tid', drawing.getAttribute('data-tid').replace('Output_Connection-0', 'Output_Undefined-0'));
          for (const l of graphLinks.filter(l => l.FSourcePort.parent === n)) {
            const edge = l.FCell.drawing;
            edge.setAttribute('data-tid', edge.getAttribute('data-tid').replace('|Output_Connection-0|', '|Output_Undefined-0|'));
          }
        }
      });
  });
  view.FCustomItems.btnDeleteConnection = cmp(del);
  const removeEdge = edge => {
    graphLinks.splice(graphLinks.indexOf(edge), 1);
    edge.FCell.drawing.remove();
  };
  control(scenario, form + ';btnRemoveSelected', 'Удалить выбранное', () => {
    const edge = graphLinks.find(l => l.FCell === cells[0]);
    const node = graphNodes.find(n => n.FCell === cells[0]);
    openDialog('', edge ? 'Удалить выделенную связь?' : 'Удалить выделенный узел?', 'Да', () => {
      removeCount++;
      if (edge) removeEdge(edge);
      if (node) {
        graphLinks.filter(l => l.FSourcePort.parent === node || l.FTargetPort.parent === node).forEach(removeEdge);
        ports(node).forEach(p => p.FCell.drawing.remove());
        graphNodes.splice(graphNodes.indexOf(node), 1);
      }
      cells = [];
    });
  });
  const row = el(scenario, 'property-row');
  const grid = el(scenario, 'property-grid', { className: 'x-property-grid', ext: {
    getView: () => ({ getNode: () => row }),
    getStore: () => ({ getRange: () => (cells[0] === input.FCell
      ? [['Тип запроса', 'Таблица'], ['Пароль', 'example']]
      : [['Локаль', 'Russian (Russia)'], ['Бинарное сравнение строковых уникальных значений', false]])
      .map(([name, value]) => ({ data: { name, value } })) }),
  } });
  grid.style.display = 'none';
  control(scenario, form + ';btnTogglePropInspector', 'Инспектор', () => {
    grid.style.display = grid.style.display ? '' : 'none';
  });

  const page = {
    ...f.page,
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, value) => structuredClone(await fn(dispatch, value)), async dispose() {} };
    },
    locator(selector) {
      const element = () => selector.startsWith('#')
        ? cmpId(selector.slice(1, -8))
        : document.querySelectorAll(selector.slice(0, -8)).find(el => el.checkVisibility());
      const cmpId = id => components.get(id)?.el?.dom;
      const click = async ({ trial }) => {
        if (trial) return;
        const el = element();
        assert.ok(el?.checkVisibility(), 'visible gesture target');
        gestures.push(el.getAttribute('data-tid'));
        await actions.get(el)?.();
      };
      return { click, dblclick: click };
    },
    async waitForTimeout(ms) { tick += ms; },
    mouse: {
      async move(x, y) {
        dragTarget = graphNodes.flatMap(ports).find(p => p.FCell.drawing.contains(document.elementFromPoint(x, y)));
        graph.connectionHandler.marker.validState = { cell: dragTarget?.FCell };
      },
      async down() {
        dragSource = dragTarget;
        graph.isMouseDown = true;
        graph.connectionHandler.first = {};
        graph.connectionHandler.previous = { cell: dragSource.FCell };
      },
      async up() {
        graph.isMouseDown = false;
        graph.connectionHandler.first = null;
        addEdge('replacement-edge', dragSource, dragTarget);
      },
    },
  };
  const run = async args => {
    const prepared = op().prepare({ ...request, ...args }, f.workspaceContext);
    const task = { ...prepared.browserTask, operationId: request.operation_id, deadline: tick + 20_000 };
    const driver = runInNewContext('async page => ' + op().browserCode(task), { Date: globals.Date });
    const result = structuredClone(await driver(page));
    if (result.status === 'SUCCEEDED') validateActionParameters(op().action.output_schema, result.output);
    op().validateReceipt(prepared, result);
    return result;
  };
  return { run, graphNodes, graphLinks, controller, workflow, grid, original, copy, records, gestures,
    get selected() { return selected; }, get removeCount() { return removeCount; } };
}

test('complete read-only inventory filters safe paths and duplicate labels, then restores the scenario', async () => {
  const f = studio({ readOnly: true });
  const list = await f.run({ action: 'list_cards', query: 'demo.DB', scope: 'path' });
  assert.equal(list.status, 'SUCCEEDED', list.error?.message);
  assert.deepEqual(list.output.connections.map(row => row.connection_id), [connectionId, copyId]);
  assert.ok(list.output.connections.every(row => row.mode_hint === 'file' && row.database === '/Fixtures/Demo.db'));
  const all = await f.run({ action: 'list_cards' });
  assert.equal(all.output.connections.length, 3);
  assert.equal(all.output.connections[2].label, null);
  assert.equal(all.output.connections[2].label_redacted, true);
  assert.equal(all.output.package_saved, false);
  assert.equal(f.controller.Node.data.node, f.workflow);
  const partial = studio({ store: { totalCount: 9 } });
  assert.equal((await partial.run({ action: 'list_cards' })).status, 'NOT_APPLIED');
  assert.equal(partial.controller.Node.data.node, partial.workflow);
});

test('inspection reads the SQLite reference and import properties and restores the inspector', async () => {
  const f = studio({ readOnly: true });
  const result = await f.run({ action: 'inspect_references', include_properties: true });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.references.find(r => r.node_id === 'ref').consumers.map(n => n.node_id), ['import']);
  assert.deepEqual(result.output.unconnected_consumers.map(n => n.node_id), ['export']);
  assert.deepEqual(result.output.properties.find(n => n.node_id === 'ref'),
    { node_id: 'ref', locale: 'Russian (Russia)', binary_unique_string_comparison: false });
  assert.deepEqual(result.output.properties.find(n => n.node_id === 'import').values, [{ name: 'Тип запроса', value: 'Таблица' }]);
  assert.equal(f.grid.style.display, 'none');
});

test('cancel restores the prior selection and leaves the original and its links in place', async () => {
  const f = studio();
  const old = [...f.graphLinks];
  const result = await f.run({ action: 'force_delete', connection_id: connectionId, confirm_action: 'cancel' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.cancelled, true);
  assert.ok(f.records.includes(f.original));
  assert.deepEqual(f.selected, [f.copy]);
  assert.deepEqual(f.graphLinks, old);
});

test('force-delete keeps the active copy and preserves unrelated data edges with or without orphan cleanup', async () => {
  for (const cleanup_orphans of [false, true]) {
    const f = studio({ shared: true });
    const data = f.graphLinks.at(-1);
    const result = await f.run({ action: 'force_delete', connection_id: connectionId, confirm_force_delete: true, cleanup_orphans });
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.ok(result.output.remaining_active_sqlite_ids.includes(copyId));
    assert.ok(!result.output.remaining_active_sqlite_ids.includes(connectionId));
    assert.deepEqual(result.output[cleanup_orphans ? 'removed_references' : 'orphaned_references'], ['ref']);
    assert.equal(f.graphLinks.at(-1), data);
    assert.equal(data.FCell.drawing.getAttribute('data-tid'), dataTid);
    assert.ok(f.graphNodes.some(n => n.FGuid === 'export'));
    assert.equal(f.graphLinks.length, cleanup_orphans ? 1 : 3);
  }
  const f = studio({ unexpectedDialog: true });
  const result = await f.run({ action: 'force_delete', connection_id: connectionId, confirm_force_delete: true });
  assert.equal(result.effect_possible, false);
  assert.ok(f.records.includes(f.original));
  assert.ok(!f.gestures.includes('msgbox-1;tlb;yes'));
});

test('linking and replacement preserve the export data input and refuse removing a shared reference', async () => {
  const f = studio();
  const linked = await f.run({ action: 'link_reference', source_node_id: 'ref', target_node_id: 'export' });
  assert.equal(linked.status, 'SUCCEEDED', linked.error?.message);
  const data = f.graphLinks.find(l => l.FGuid === 'data');
  const refused = await f.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'export', remove_old_reference: true });
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(f.removeCount, 0);
  const replaced = await f.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'export' });
  assert.equal(replaced.status, 'SUCCEEDED', replaced.error?.message);
  assert.match(replaced.output.link_tid, /copy\|Output_Connection-0\|export\|Input_Connection-0$/);
  assert.ok(f.graphLinks.includes(data));
  assert.ok(f.graphLinks.some(l => l.FGuid === 'sqlite-import'));
  const orphan = studio();
  await orphan.run({ action: 'force_delete', connection_id: connectionId, confirm_force_delete: true });
  const fixed = await orphan.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'import', remove_old_reference: true });
  assert.equal(fixed.status, 'SUCCEEDED', fixed.error?.message);
  assert.match(fixed.output.previous_link_tid, /Output_Undefined-0/);
  assert.deepEqual(fixed.output.removed_references, ['ref']);
  assert.ok(orphan.graphLinks.some(l => l.FGuid === 'data'));
});

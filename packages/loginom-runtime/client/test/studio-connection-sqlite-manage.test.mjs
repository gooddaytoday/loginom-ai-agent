import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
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
const dataTid = 'MF;TF-1;Graph;import|Output_Data-0|export|Input_Data-1';

function studio(options = {}) {
  const f = createStudioFixture(options);
  const { document, globals, pkg, workflow, controller, components } = f;
  const { workflow_ref: ref } = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  const prefix = ref.prefix;
  ref.navigation_path = [{ label: options.moduleLabel ?? 'Module' }, { label: 'Scenario' }];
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
  const { scale = 1, translate = { x: 0, y: 0 }, scrollLeft = 0, scrollTop = 0 } = options.viewport ?? {};
  Object.assign(canvas, { scrollLeft, scrollTop });
  const originX = canvas.rect.x + translate.x * scale - scrollLeft;
  const originY = canvas.rect.y + translate.y * scale - scrollTop;
  if (options.palette) Object.assign(globals, { innerWidth: 1280, innerHeight: 800 });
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
  control(moduleRoot, prefix + ';ListView;headercontainer;title_2', 'Scenario', () => {
    navigate(workflow, model);
    const hovered = { import: input, ref: source, copy: replacement }[options.hoverAfterNavigation];
    if (hovered) delete ports(hovered)[0].FCell.drawing.attrs['data-tid'];
  });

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
  const rebuild = () => {
    view.Store = f.makeStore(records, options.store);
    view.Store.updating = options.store?.updating ?? 0;
  };
  rebuild();
  view.ListView = {
    getNode: record => tiles.get(record),
    getRecord: row => records.find(record => tiles.get(record) === row),
    getSelectionModel: () => ({ deselectAll: () => { selected = []; }, select: rows => { selected = [...rows]; } }),
  };
  const collection = { getRange: () => [...records], getCount: () => records.length };
  globals.bg.ext = {
    GetStoreSource: store => options.collection ? collection : store,
    GetSelectedGridRecords: () => selected,
  };

  const graphNodes = [], graphLinks = [];
  let cells = [], removeCount = 0, dragTarget, dragSource, mousePoint, pendingValidation;
  let mouseUps = 0, inspectorCell, refreshInspector, pendingMarker;
  const selectionSizes = [];
  const selectCells = next => {
    cells = next;
    selectionSizes.push(next.length);
    if (options.staleInspector || options.selectedPropertyNode) refreshInspector = prepareInspector;
    else prepareInspector();
  };
  const preview = el(canvas, null);
  preview.style.display = 'none';
  const graph = {
    container: canvas,
    connectionHandler: { marker: {} },
    view: { scale, translate, getState: cell => cell ? { shape: { node: cell.drawing } } : null },
    getSelectionCells: () => cells,
    setSelectionCell: cell => selectCells([cell]),
    setSelectionCells: selectCells,
  };
  const validationCache = {};
  model.FDiagram = { FmxGraph: graph, FNodes: { FCollection: graphNodes }, FLinks: { FCollection: graphLinks },
    FValidatedConnectionsCache: { FCache: validationCache } };
  const makeNode = (id, icon, ports, source, x) => {
    const node = { FGuid: id, FIconCls: icon, FLabel: { FRawValue: id },
      FCell: { geometry: { x: (x - originX) / scale, y: (250 - originY) / scale, width: 72, height: 40 } },
      data: { SourceNode: source } };
    node.FPorts = [{ FCollection: ports.map((port, index) => {
      const drawing = el(canvas, prefix + ';Graph;' + (options.graphLabels?.[id] ?? id) + ';' + port);
      drawing.rect = { x, y: 250 + index * 30, width: 18, height: 18 };
      return { parent: node, FCell: { id: id + '-' + index, drawing } };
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
  const source = makeNode('ref', options.foreignReference ? 'bg-vendor-icon-postgresqlunidacdbconnection' : sqliteIcon, ['Output_Connection-0'], original.data.Data, 130);
  const replacement = makeNode('copy', sqliteIcon, ['Output_Connection-0'], copy.data.Data, 190);
  const input = makeNode('import', 'bg-vendor-icon-dbimport', ['Input_Connection-0', 'Output_Data-0'], null, 290);
  const output = makeNode('export', 'bg-vendor-icon-dbexport', ['Input_Connection-0', 'Input_Data-1'], null, 500);
  const ports = node => node.FPorts[0].FCollection;
  if (!options.unconnected) addEdge('sqlite-import', ports(source)[0], ports(input)[0]);
  if (options.shared) addEdge('sqlite-export', ports(source)[0], ports(output)[0]);
  addEdge('data', ports(input)[1], ports(output)[1]);
  while (graphLinks.length < options.linkCount) {
    const count = Math.min(20, options.linkCount - graphLinks.length);
    const inputs = Array.from({ length: count }, (_, i) => 'Input_Data-' + i);
    const sink = makeNode('sink-' + graphNodes.length, 'other', inputs, null, 900);
    for (const port of ports(sink)) addEdge('data-' + graphLinks.length, ports(input)[1], port);
  }

  const locked = options.locked === 'ref' ? source : null;
  if (locked) locked.FLocked = true;
  const second = options.secondOrphan ? makeNode('z-ref', sqliteIcon, ['Output_Connection-0'], original.data.Data, 215) : null;
  if (second && options.locked === 'z-ref') second.FLocked = true;
  const secondImport = options.staleInspector
    ? makeNode('import-2', 'bg-vendor-icon-dbimport', ['Input_Connection-0', 'Output_Data-0'], null, 340)
    : null;
  if (secondImport) addEdge('sqlite-import-2', ports(source)[0], ports(secondImport)[0]);
  const restoreReference = n => {
    n.data.SourceNode = copy.data.Data;
    const { drawing } = ports(n)[0].FCell;
    drawing.setAttribute('data-tid', drawing.getAttribute('data-tid').replace('Output_Undefined-0', 'Output_Connection-0'));
  };

  const palette = { animate: true, moves: 0, opened: 0 };
  if (options.palette) {
    const diagram = model.FDiagram;
    diagram.GenericInputNode = makeNode('boundary-in', 'system', [], null, 1100);
    diagram.GenericOutputNode = makeNode('boundary-out', 'system', [], null, 1200);
    graph.isCellMovable = cell => cell === graphNodes.find(n => n.FGuid === 'new-ref')?.FCell;
    graph.moveCells = ([cell], dx, dy) => {
      assert.ok(graph.isCellMovable(cell));
      cell.geometry.x += dx;
      cell.geometry.y += dy;
      const drawing = ports(graphNodes.find(n => n.FCell === cell))[0].FCell.drawing;
      drawing.rect.x += dx * scale;
      drawing.rect.y += dy * scale;
      palette.moves++;
    };
    globals.bg.IBGReferenceNodeComponent = {};
    globals.safeCast = (component, type) => type === globals.bg.IBGReferenceNodeComponent ? component : null;
    const accordion = { collapsed: 'bottom', getLayout: () => palette,
      expand: () => {
        assert.equal(palette.animate, false);
        accordion.collapsed = false;
        palette.opened++;
      },
      collapse: () => {
        assert.equal(palette.animate, false);
        accordion.collapsed = 'bottom';
      },
    };
    const treeRoot = el(scenario, form + ';pnlConnections');
    const section = { collapsed: 'left', collapse: () => {
      assert.equal(palette.animate, false);
      section.collapsed = 'left';
      treeRoot.style.display = 'none';
    } };
    treeRoot.style.display = 'none';
    const vendors = { collapsed: false };
    const accordionHeader = key => form + ';' + key + ';p.h;p.t';
    control(scenario, accordionHeader('pnlConnectionsContainer'), 'Подключения', () => {
      assert.equal(palette.animate, false);
      section.collapsed = false;
      vendors.collapsed = 'left';
      treeRoot.style.display = '';
    });
    control(scenario, accordionHeader('pnlVendorsContainer'), 'Компоненты', () => {
      vendors.collapsed = false;
      section.collapse();
    });
    const menu = el(body, null, { className: 'x-menu' });
    menu.style.display = 'none';
    control(menu, 'mn;mniAddConnectionReferenceNode', 'Добавить ссылку', () => {
      menu.style.display = 'none';
      for (const boundary of [diagram.GenericInputNode, diagram.GenericOutputNode]) boundary.FCell.geometry.x += 32;
      const x = options.overlap ? 290 : 1275;
      const node = makeNode('new-ref', sqliteIcon, ['Output_Connection-0'], null, x);
      if (options.palettePosition) {
        Object.assign(node.FCell.geometry, options.palettePosition);
        const { x, y } = options.palettePosition;
        Object.assign(ports(node)[0].FCell.drawing.rect, { x: originX + x * scale, y: originY + y * scale });
      }
      const source = options.wrongPaletteSource ? copy : original;
      node.data = { SourceNode: Promise.resolve(null),
        Component: { Engine: { ReferencedNode: Promise.resolve(source.data.Data) } } };
      node.GetData = async () => node.data;
    });
    let picked = [], ensuredAt;
    const group = { data: { text: 'Текущий модуль' }, isExpanded: () => true };
    const record = { data: { node: original.data.Data, text: original.data.Title }, parentNode: group };
    const wrongRow = el(treeRoot, form + ';pnlConnections;wrong');
    const row = control(treeRoot, form + ';pnlConnections;row', '', button => {
      assert.ok(tick - ensuredAt >= 160, 'row settles after ensureVisible before selection');
      if (button !== 'right') {
        picked = [record];
        return;
      }
      assert.deepEqual(picked, [record]);
      if (!options.paletteNoMenu) menu.style.display = '';
    });
    actions.set(el(row, form + ';pnlConnections;row;TreeText'), actions.get(row));
    row.getBoundingClientRect = () => ({ ...row.rect, y: tick - ensuredAt < 80 ? 620 : 630 });
    const root = { data: { loaded: true, expanded: true }, childNodes: [group],
      cascadeBy: fn => [root, group, record].forEach(fn) };
    const tree = { el: { dom: treeRoot }, getStore: () => store, getView: () => render,
      ensureVisible: () => { ensuredAt = tick; },
      getSelectionModel: () => ({ getSelection: () => picked }),
    };
    const store = { getRoot: () => root };
    const render = { getNode: item => item === record ? row : wrongRow, getRecord: item => item === row ? record : group };
    model.Items = { pnlVendorsAccordeon: accordion, pnlConnectionsContainer: section,
      pnlVendorsContainer: vendors, pnlConnections: tree };
    palette.restored = () => accordion.collapsed === 'bottom' && section.collapsed === 'left' && vendors.collapsed === false;
  }

  const openDialog = (title, message, caption, yes) => {
    globals.Ext.Msg?.el?.dom.remove();
    const modal = el(body, null, { className: 'x-window x-message-box', ext: { cfg: { title } } });
    const text = el(modal, null, { text: message });
    const confirm = control(modal, 'msgbox-1;tlb;yes', caption, () => { modal.style.display = 'none'; yes(); }, { disabled: false });
    const cancel = control(modal, 'msgbox-1;tlb;no', 'Нет', () => {
      modal.style.display = 'none';
      if (title === 'Удаление подключения' && options.cancelDrift === 'graph') replacement.data.SourceNode = original.data.Data;
      if (title === 'Удаление подключения' && options.cancelDrift === 'cards') copy.data.ConnectionStatus = 2;
      if (title === 'Удаление подключения' && options.cancelDrift === 'mixed') records.at(-1).data.Title = 'Changed';
    }, { disabled: false });
    const box = globals.Ext.Msg = cmp(modal);
    box.msg = { el: { dom: text } };
    box.msgButtons = { yes: cmp(confirm), no: cmp(cancel) };
    if (options.misboundDialog) box.msgButtons.yes = { ...box.msgButtons.yes };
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
        if (options.unrelatedBindingDrift) replacement.data.SourceNode = redacted.data.Data;
        for (const n of graphNodes.filter(n => n.data.SourceNode === target.data.Data)) {
          if (options.orphanSubtype) {
            ports(n)[0][options.orphanSubtype] = 0;
            continue;
          }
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
    openDialog('', edge ? 'Удалить выделенную связь?' : 'Удалить выделенный узел?', 'Удалить', () => {
      removeCount++;
      if (edge) removeEdge(edge);
      if (node) {
        graphLinks.filter(l => l.FSourcePort.parent === node || l.FTargetPort.parent === node).forEach(removeEdge);
        ports(node).forEach(p => p.FCell.drawing.remove());
        graphNodes.splice(graphNodes.indexOf(node), 1);
      }
      if (node === source && second && options.secondOrphan === 'restored') restoreReference(second);
      selectCells([]);
    });
  });
  while (graphNodes.length < options.nodeCount) makeNode('extra-' + graphNodes.length, 'other', [], null, 900);
  const inspectorTid = form + ';PropertyInspector';
  const inspector = el(scenario, inspectorTid);
  const grid = el(inspector, inspectorTid + ';trpInspector');
  const rows = new Map();
  const property = (name, value) => {
    const record = { data: { text: name, TuneValue: value } };
    const row = el(grid, null, { className: 'x-grid-item' });
    if (!options.propertyModelOnly) {
      el(row, null, { className: 'x-grid-cell-inner', text: name });
      el(row, null, { className: 'x-grid-cell-inner', text: value });
    }
    rows.set(record, row);
    return record;
  };
  let expanded = false, finishExpansion;
  const referenceBranch = () => Object.assign(property('Узел-ссылка', ''), {
    isLeaf: () => false,
    isExpanded: () => expanded,
    isLoading: () => Boolean(finishExpansion),
    expand: () => { finishExpansion = () => { expanded = true; }; },
  });
  const referenceProperties = [source, replacement].map(() => [
    referenceBranch(),
    property('Локаль', 'Russian (Russia)'),
    property('Бинарное сравнение строковых уникальных значений', 'false'),
  ]);
  const importProperties = [
    property('Тип строки запроса', options.queryType ?? 'Таблица'),
    property('Пароль', 'example'),
  ];
  const secondImportProperties = [
    property('Тип строки запроса', 'SQL запрос'),
    property('Тайм-аут импорта (с)', options.importTimeout ?? '30'),
    property('Игнорировать ошибки', 'Нет'),
    property('Строка запроса', 'SELECT hidden_value FROM sample'),
    property('Неизвестное поле', 'private fixture value'),
    property('Имя таблицы', '//example.invalid/share/demo.db'),
    property('Имя пользователя', 'fixture account'),
  ];
  const visibleProperties = () => {
    if (inspectorCell === input.FCell) return importProperties;
    if (secondImport && inspectorCell === secondImport.FCell) return secondImportProperties;
    const records = referenceProperties[inspectorCell === source.FCell ? 0 : inspectorCell === replacement.FCell ? 1 : -1];
    return expanded ? records ?? [] : records?.slice(0, 1) ?? [];
  };
  const store = { getRange: visibleProperties };
  const tree = {
    el: { dom: grid },
    getView: () => ({ getNode: record => visibleProperties().includes(record) ? rows.get(record) : null }),
    getStore: () => store,
  };
  const lockQueue = Symbol('LockQueue');
  const viewQueue = {
    get IsEmpty() {
      return !refreshInspector && !finishExpansion && !(inspectorCell && options.inspectorBlocked === 'view queue');
    },
    get FLast() { return refreshInspector ?? finishExpansion; },
  };
  const trpInspector = tree, cntStubView = {};
  const activeInspectorItem = () => inspectorCell && options.inspectorBlocked !== 'stub'
    ? trpInspector : cntStubView;
  const pi = model.FPropertyInspector = {
    View: {
      [lockQueue]: viewQueue,
      getLayout: () => ({ getActiveItem: activeInspectorItem }),
    },
    Items: { trpInspector, cntStubView },
    [lockQueue]: {
      IsEmpty: true,
      get FLast() { return Boolean(inspectorCell && options.inspectorBlocked === 'pending callback'); },
    },
    FPropBinder: null,
    FModelNode: null,
    FTreeStore: store,
    IsDisposed: () => false,
  };
  globals.bg.ObjectEqualsCached = (left, right) => left === right;
  if (options.inspectorBlocked === 'owner changes during GetData') {
    input.GetData = async () => {
      await Promise.resolve();
      pi.FModelNode = output.data;
      return input.data;
    };
  }
  function prepareInspector() {
    inspectorCell = cells.length === 1 ? cells[0] : undefined;
    const display = activeInspectorItem() === trpInspector ? '' : 'none';
    grid.style.display = header.style.display = display;
    const node = graphNodes.find(n => n.FCell === inspectorCell);
    const owner = node && options.inspectorBlocked === 'owner' ? output : node;
    pi.FModelNode = owner?.data ?? null;
    pi.FPropBinder = node && options.inspectorBlocked !== 'binder' ? {} : null;
  }
  const header = el(grid, inspectorTid + ';trpInspector;headercontainer', { ext: { up: () => tree } });
  grid.style.display = header.style.display = 'none';
  inspector.style.display = options.inspectorOpen ? '' : 'none';
  const inspectorToggle = { pressed: options.inspectorOpen === true };
  model.Items = { ...model.Items, btnTogglePropInspector: inspectorToggle };
  control(scenario, form + ';btnTogglePropInspector', 'Инспектор', () => {
    inspectorToggle.pressed = !inspectorToggle.pressed;
    inspector.style.display = inspectorToggle.pressed ? '' : 'none';
  }, inspectorToggle);
  if (options.selectedPropertyNode) {
    const node = graphNodes.find(n => n.FGuid === options.selectedPropertyNode);
    cells = [node.FCell];
    prepareInspector();
  }

  const page = {
    ...f.page,
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return {
        evaluate: async (fn, value) => structuredClone(await fn(dispatch, value)),
        async dispose() { if (options.disposeFails) throw Error('Handle disposal failed'); },
      };
    },
    locator(selector) {
      const element = () => selector.startsWith('#')
        ? cmpId(selector.slice(1, -8))
        : document.querySelectorAll(selector.slice(0, -8)).find(el => el.checkVisibility());
      const cmpId = id => components.get(id)?.el?.dom;
      const click = async ({ trial, button }) => {
        if (trial) return;
        const el = element();
        assert.ok(el?.checkVisibility(), 'visible gesture target');
        gestures.push(el.getAttribute('data-tid'));
        await actions.get(el)?.(button);
      };
      return { click, dblclick: click };
    },
    async waitForTimeout(ms) {
      tick += ms;
      pendingValidation?.();
      pendingValidation = null;
      finishExpansion?.();
      finishExpansion = null;
      pendingMarker?.();
      pendingMarker = null;
      const restoreBlocked = cells.length === 0 && options.inspectorRestoreBlocked;
      if (restoreBlocked !== 'panel') refreshInspector?.();
      if (restoreBlocked !== 'queue') refreshInspector = null;
    },
    mouse: {
      async move(x, y) {
        if (graph.isMouseDown && options.dragFails === 'move' && x !== dragSource.FCell.drawing.rect.x + 9)
          throw Error('Drag interrupted');
        const samePoint = x === mousePoint?.x && y === mousePoint?.y;
        mousePoint = { x, y };
        preview.style.display = 'none';
        dragTarget = graphNodes.flatMap(ports).find(p => p.FCell.drawing.contains(document.elementFromPoint(x, y)));
        graph.connectionHandler.marker.validState = { cell: dragTarget?.FCell };
        if (options.hoverSource && !graph.isMouseDown && dragTarget) {
          preview.rect = dragTarget.FCell.drawing.rect;
          canvas.appendChild(preview);
          preview.style.display = '';
        }
        if (!graph.isMouseDown || dragTarget === dragSource || !dragTarget) return;
        const row = validationCache[dragSource.FCell.id] ??= {};
        const target = dragTarget.FCell;
        if (options.dragPreview) {
          preview.rect = target.drawing.rect;
          canvas.appendChild(preview);
          preview.style.display = '';
          if (options.pendingMarker ? !samePoint : samePoint) graph.connectionHandler.marker.validState = null;
        }
        if (options.lateMarker && !pendingMarker && !row[target.id]) {
          row[target.id] = true;
          graph.connectionHandler.marker.validState = null;
          pendingMarker = () => { target.drawing.rect.width += 16; };
          return;
        }
        if (options.lateMarker && pendingMarker) graph.connectionHandler.marker.validState = null;
        if (row[target.id] === true || pendingValidation) return;
        if (options.delayedValidation) {
          pendingValidation = () => {
            target.drawing.rect.width += 16;
            row[target.id] = true;
          };
        } else {
          row[target.id] = true;
        }
      },
      async down() {
        dragSource = dragTarget;
        graph.isMouseDown = true;
        graph.connectionHandler.first = {};
        graph.connectionHandler.previous = { cell: dragSource.FCell };
        if (options.dragFails === 'down') throw Error('Mouse down interrupted');
      },
      async up() {
        mouseUps++;
        if (options.dragFails === 'stuck') return;
        if (options.dragFails) {
          graph.isMouseDown = false;
          return;
        }
        assert.equal(graph.connectionHandler.marker.validState?.cell, dragTarget.FCell, 'target marker at release');
        assert.equal(validationCache[dragSource.FCell.id]?.[dragTarget.FCell.id], true, 'native compatibility at release');
        const { x, y, width, height } = dragTarget.FCell.drawing.rect;
        assert.deepEqual(mousePoint, { x: x + width / 2, y: y + height / 2 }, 'current target center at release');
        graph.isMouseDown = false;
        graph.connectionHandler.first = null;
        preview.style.display = 'none';
        addEdge('replacement-edge-' + dragTarget.parent.FGuid, dragSource, dragTarget);
        if (options.sourceDrift) {
          const { data } = dragSource.parent;
          if (data.Component) data.Component.Engine.ReferencedNode = copy.data.Data;
          else data.SourceNode = data.SourceNode === copy.data.Data ? original.data.Data : copy.data.Data;
        }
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
  if (options.unobservedInput) delete ports(input)[0].FCell.drawing.attrs['data-tid'];
  return { run, graphNodes, graphLinks, palette, controller, workflow, inspector, original, copy, records, gestures, selectionSizes,
    graph, inspectorToggle, pi, viewQueue, header, get mouseUps() { return mouseUps; },
    get selected() { return selected; }, get removeCount() { return removeCount; },
    get referencePropertiesVisible() { return expanded; } };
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

test('inventory reads the local Ext collection and rejects incomplete backing stores', async () => {
  const f = studio({ readOnly: true, collection: true, store: { loaded: false } });
  const result = await f.run({ action: 'list_cards' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.connections.length, 3);
  for (const store of [{ loading: true }, { updating: 1 }, { remoteFilter: true }, { totalCount: 9 }]) {
    const partial = studio({ collection: true, store });
    assert.equal((await partial.run({ action: 'list_cards' })).status, 'NOT_APPLIED');
  }
});

test('inventory hides personal and OS directories and searches their safe basenames', async () => {
  const f = studio({ readOnly: true, account: 'analyst' });
  f.original.data.ConnectionPath = '/ANALYST/private-dir/demo.db';
  f.copy.data.ConnectionPath = '/home/user/qa/demo.db';
  for (const scope of ['path', 'everywhere', undefined]) {
    const result = await f.run({ action: 'list_cards', query: 'demo.DB', ...(scope ? { scope } : {}) });
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.deepEqual(result.output.connections.map(row => row.connection_id), [connectionId, copyId]);
    for (const row of result.output.connections) {
      assert.equal(row.label, 'Shared DB');
      assert.equal(row.mode_hint, 'file');
      assert.equal(row.database, null);
      assert.equal(row.database_redacted, true);
      assert.equal(row.database_basename, 'demo.db');
    }
    assert.doesNotMatch(JSON.stringify(result.output), /private-dir|home[/]user/);
  }
  const directory = await f.run({ action: 'list_cards', query: 'private-dir', scope: 'path' });
  assert.deepEqual(directory.output.connections, []);
  f.copy.data.ConnectionPath = '/home/user/qa/token: example';
  const all = await f.run({ action: 'list_cards' });
  const unsafe = all.output.connections.find(row => row.connection_id === copyId);
  assert.equal(unsafe.mode_hint, 'file');
  assert.equal(unsafe.database_basename, null);
  assert.doesNotMatch(JSON.stringify(unsafe), /example/);
});

test('inventory classifies empty and memory addresses and retains safe relative addresses', async () => {
  const f = studio({ readOnly: true });
  f.original.data.ConnectionPath = '  ';
  f.copy.data.ConnectionPath = ':memory:';
  f.records[2].data.ConnectionPath = 'Relative folder/demo.db';
  const result = await f.run({ action: 'list_cards' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.connections.map(row => [row.database, row.mode_hint]),
    [['', 'empty'], [':memory:', 'memory'], ['Relative folder/demo.db', 'unknown']]);
});

test('inventory and reference receipts redact labels that contain hidden SQLite directories', async () => {
  const personalPath = '/analyst/private-dir/demo.db';
  const osPath = ['', 'home', 'example', 'qa-dir', 'copy.db'].join('/');
  const f = studio({ readOnly: true, account: 'analyst', moduleLabel: 'Module ' + osPath.toUpperCase() });
  f.original.data.ConnectionPath = personalPath;
  f.original.data.Title = 'Backup ' + personalPath.toUpperCase();
  f.copy.data.ConnectionPath = osPath;
  f.copy.data.Title = 'Copy ' + osPath.toUpperCase();
  const other = f.records[2].data;
  other.ConnectionPath = '/Fixtures/../example.db';
  other.Title = 'Backup ' + other.ConnectionPath.toUpperCase();
  const source = f.graphNodes.find(node => node.FGuid === 'ref');
  source.FLabel.FRawValue = f.original.data.Title;
  source.data.SourceNode.ParentNode = { ParentNode: { DisplayName: 'Module /ANALYST/private-dir/' } };

  const all = await f.run({ action: 'list_cards' });
  assert.equal(all.status, 'SUCCEEDED', all.error?.message);
  assert.equal(all.output.connections.length, 3);
  for (const row of all.output.connections) {
    assert.equal(row.database, null);
    assert.equal(row.database_redacted, true);
    assert.equal(row.label, null);
    assert.equal(row.label_redacted, true);
  }
  assert.doesNotMatch(JSON.stringify(all), /private-dir|qa-dir|fixtures/i);
  for (const query of ['private-dir', 'qa-dir']) {
    for (const scope of ['label', 'everywhere', undefined]) {
      const result = await f.run({ action: 'list_cards', query, ...(scope ? { scope } : {}) });
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.deepEqual(result.output.connections, []);
      assert.doesNotMatch(JSON.stringify(result), /private-dir|qa-dir/i);
    }
  }

  const inspection = await f.run({ action: 'inspect_references' });
  assert.equal(inspection.status, 'SUCCEEDED', inspection.error?.message);
  assert.equal(inspection.output.references.find(ref => ref.node_id === 'ref').canvas_label, null);
  assert.ok(inspection.output.references.every(ref => ref.module_label === null));
  assert.doesNotMatch(JSON.stringify(inspection), /private-dir|qa-dir/i);
});

test('inspection redacts reference labels containing the linked SQLite path', async () => {
  for (const [path, inInventory] of [
    ['/Fixtures/../example.db', true],
    ['Fixtures/[draft]/example.db', true],
    ['Fixtures/[draft]/example.db', false],
  ]) {
    const label = 'Backup ' + path;
    const f = studio({ readOnly: true, moduleLabel: 'Safe module label' });
    f.original.data.ConnectionPath = path;
    f.original.data.Title = label;
    const source = f.graphNodes.find(node => node.FGuid === 'ref');
    source.FLabel.FRawValue = label;
    source.data.SourceNode.ParentNode = { ParentNode: { DisplayName: label } };
    if (!inInventory) {
      f.original.data.IconCls = 'other';
      source.data.SourceNode.ConnectionPath = Promise.resolve(path);
    }

    const result = await f.run({ action: 'inspect_references' });
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    const ref = result.output.references.find(node => node.node_id === 'ref');
    assert.equal(ref.canvas_label, null);
    assert.equal(ref.module_label, null);
    assert.equal(ref.label_redacted, true);
    assert.equal(JSON.stringify(result).includes(path), false);
    const copy = result.output.references.find(node => node.node_id === 'copy');
    assert.equal(copy.module_label, 'Safe module label');
    assert.equal(Object.hasOwn(copy, 'label_redacted'), false);
  }
});

test('inspection redacts paths in orphan labels and preserves ordinary labels', async t => {
  const f = studio({ account: 'user' });
  const deletion = await f.run({ action: 'force_delete', connection_id: connectionId,
    confirm_force_delete: true });
  assert.equal(deletion.status, 'SUCCEEDED', deletion.error?.message);
  const orphan = f.graphNodes.find(node => node.FGuid === 'ref');
  for (const [label, redacted] of [
    ['Backup /Fixtures/../example.db', true],
    ['Backup ../fixtures/example.db', true],
    ['Backup ..\\fixtures\\example.db', true],
    ['Backup (../fixtures/example.db)', true],
    ['Backup /var/data/example.db', true],
    ['Backup /fixtures/example.db', true],
    ['Backup user/example.db', true],
    ['Backup ' + ['home', 'example', 'archive.db'].join('/'), true],
    ['Backup C:\\data\\example.db', true],
    ['Backup www.example.com', true],
    ['SQLite Manage Shared', false],
    ['SQLite / QA', false],
    ['SQLite (v1..2)', false],
    ['Примечание ...', false],
  ]) {
    await t.test(label, async () => {
      orphan.FLabel.FRawValue = label;
      const result = await f.run({ action: 'inspect_references' });
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      const ref = result.output.references.find(node => node.node_id === 'ref');
      assert.equal(ref.orphaned, true);
      assert.equal(ref.module_label, null);
      assert.equal(ref.canvas_label, redacted ? null : label);
      assert.equal(Object.hasOwn(ref, 'label_redacted'), redacted);
      if (redacted) {
        assert.equal(ref.label_redacted, true);
        assert.equal(JSON.stringify(result).includes(JSON.stringify(label)), false);
      }
    });
  }
});

test('embedded paths in card and module labels are redacted independently of the card path', async () => {
  const cardLabel = 'Backup (www.example.com)';
  const moduleLabel = 'Module:../fixtures/module.db';
  const f = studio({ readOnly: true });
  f.original.data.Title = cardLabel;
  const source = f.graphNodes.find(node => node.FGuid === 'ref');
  source.data.SourceNode.ParentNode = { ParentNode: { DisplayName: moduleLabel } };

  const all = await f.run({ action: 'list_cards' });
  assert.equal(all.status, 'SUCCEEDED', all.error?.message);
  const row = all.output.connections.find(card => card.connection_id === connectionId);
  assert.equal(row.label, null);
  assert.equal(row.label_redacted, true);
  assert.equal(JSON.stringify(all).includes(cardLabel), false);
  const search = await f.run({ action: 'list_cards', query: 'example.com', scope: 'label' });
  assert.equal(search.status, 'SUCCEEDED', search.error?.message);
  assert.deepEqual(search.output.connections, []);
  assert.equal(JSON.stringify(search).includes(cardLabel), false);

  const inspection = await f.run({ action: 'inspect_references' });
  assert.equal(inspection.status, 'SUCCEEDED', inspection.error?.message);
  const ref = inspection.output.references.find(node => node.node_id === 'ref');
  assert.equal(ref.canvas_label, 'ref');
  assert.equal(ref.module_label, null);
  assert.equal(ref.label_redacted, true);
  assert.equal(JSON.stringify(inspection).includes(moduleLabel), false);
});

test('embedded UNC paths are redacted in card and orphan reference receipts', async t => {
  for (const [separator, file] of [['\\', 'example.db'], ['/', 'file.db']]) {
    await t.test(separator === '\\' ? 'backslashes' : 'forward slashes', async () => {
      const label = 'Backup ' + separator.repeat(2) + ['fileserver', 'share', file].join(separator);
      const f = studio();
      f.copy.data.Title = label;
      const inventory = await f.run({ action: 'list_cards' });
      assert.equal(inventory.status, 'SUCCEEDED', inventory.error?.message);
      const card = inventory.output.connections.find(row => row.connection_id === copyId);
      assert.equal(card.label, null);
      assert.equal(card.label_redacted, true);
      assert.equal(JSON.stringify(inventory).includes(JSON.stringify(label)), false);

      const deletion = await f.run({ action: 'force_delete', connection_id: connectionId,
        confirm_force_delete: true });
      assert.equal(deletion.status, 'SUCCEEDED', deletion.error?.message);
      f.graphNodes.find(node => node.FGuid === 'ref').FLabel.FRawValue = label;
      const inspection = await f.run({ action: 'inspect_references' });
      assert.equal(inspection.status, 'SUCCEEDED', inspection.error?.message);
      const orphan = inspection.output.references.find(node => node.node_id === 'ref');
      assert.equal(orphan.orphaned, true);
      assert.equal(orphan.canvas_label, null);
      assert.equal(orphan.label_redacted, true);
      assert.equal(JSON.stringify(inspection).includes(JSON.stringify(label)), false);
    });
  }
});

test('inspection reads properties from empty selection and restores the inspector and selection', async t => {
  for (const inspectorOpen of [false, true]) {
    await t.test(inspectorOpen ? 'already open on stub' : 'initially closed', async () => {
      const f = studio({ readOnly: true, inspectorOpen });
      assert.equal(f.referencePropertiesVisible, false);
      const result = await f.run({ action: 'inspect_references', include_properties: true });
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.equal(f.referencePropertiesVisible, true);
      assert.deepEqual(result.output.references.find(r => r.node_id === 'ref').consumers.map(n => n.node_id), ['import']);
      assert.deepEqual(result.output.unconnected_consumers.map(n => n.node_id), ['export']);
      assert.deepEqual(result.output.properties.find(n => n.node_id === 'ref'),
        { node_id: 'ref', locale: 'Russian (Russia)', binary_unique_string_comparison: false });
      assert.deepEqual(result.output.properties.find(n => n.node_id === 'import').values,
        [{ name: 'Тип строки запроса', value: 'Таблица' }]);
      assert.equal(f.inspector.style.display, inspectorOpen ? '' : 'none');
      assert.equal(f.inspectorToggle.pressed, inspectorOpen);
      assert.deepEqual(f.graph.getSelectionCells(), []);
      assert.equal(f.pi.View.getLayout().getActiveItem(), f.pi.Items.cntStubView);
      assert.equal(f.pi.Items.trpInspector.el.dom.style.display, 'none');
    });
  }
});

test('inspection waits for the open inspector to settle on the empty selection', async () => {
  const f = studio({ inspectorOpen: true, staleInspector: true });
  const result = await f.run({ action: 'inspect_references', include_properties: true });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.graph.getSelectionCells(), []);
  assert.ok(f.pi.View.getLayout().getActiveItem() === f.pi.Items.cntStubView,
    'restoring selection must wait for the inspector stub');
  assert.equal(f.header.style.display, 'none');
  assert.equal(f.viewQueue.IsEmpty, true);
  assert.ok(!f.viewQueue.FLast);
  assert.equal(f.pi.FModelNode, null);
  assert.ok(!f.pi.FPropBinder);
});

test('inspection leaves cleanup unconfirmed if the open inspector cannot settle', async t => {
  for (const inspectorRestoreBlocked of ['queue', 'panel']) {
    await t.test(inspectorRestoreBlocked, async () => {
      const f = studio({ inspectorOpen: true, staleInspector: true, inspectorRestoreBlocked });
      const result = await f.run({ action: 'inspect_references', include_properties: true });
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error.code, 'SQLITE_MANAGE_UNCONFIRMED');
      assert.equal(result.cleanup_complete, false);
      assert.equal(result.effect_possible, false);
      assert.deepEqual(f.graph.getSelectionCells(), []);
      assert.equal(f.viewQueue.IsEmpty, inspectorRestoreBlocked !== 'queue');
      assert.equal(f.pi.View.getLayout().getActiveItem() === f.pi.Items.cntStubView,
        inspectorRestoreBlocked !== 'panel');
    });
  }
});

test('inspection waits for the open inspector to return to the previously selected node', async () => {
  const f = studio({ inspectorOpen: true, selectedPropertyNode: 'copy' });
  const prior = f.graph.getSelectionCells()[0];
  const active = f.pi.View.getLayout().getActiveItem();
  const owner = f.pi.FModelNode;
  const result = await f.run({ action: 'inspect_references', inspect_node_id: 'import' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.graph.getSelectionCells(), [prior]);
  assert.ok(f.pi.View.getLayout().getActiveItem() === active);
  assert.ok(f.pi.FModelNode === owner, 'the inspector must return to the previously selected model node');
  assert.ok(f.pi.FPropBinder);
  assert.equal(f.viewQueue.IsEmpty, true);
  assert.ok(!f.viewQueue.FLast);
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
  for (const options of [{ unexpectedDialog: true }, { misboundDialog: true }]) {
    const f = studio(options);
    const result = await f.run({ action: 'force_delete', connection_id: connectionId, confirm_force_delete: true });
    assert.equal(result.effect_possible, false);
    assert.ok(f.records.includes(f.original));
    assert.ok(!f.gestures.includes('msgbox-1;tlb;yes'));
  }
});

test('link drag waits for compatibility after the marker and releases at the resized target center', async () => {
  const f = studio({ delayedValidation: true });
  const linked = await f.run({ action: 'link_reference', source_node_id: 'ref', target_node_id: 'export' });
  assert.equal(linked.status, 'SUCCEEDED', linked.error?.message);
  const replaced = await f.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'export' });
  assert.equal(replaced.status, 'SUCCEEDED', replaced.error?.message);
});

test('link drag handles source hover and a preview covering the ready target', async t => {
  for (const [name, options] of [
    ['source hover', { hoverSource: true }],
    ['ready target preview', { dragPreview: true }],
    ['target preview awaiting the marker', { dragPreview: true, pendingMarker: true }],
    ['resized target preview', { dragPreview: true, delayedValidation: true }],
  ]) {
    await t.test(name, async () => {
      const f = studio(options);
      const result = await f.run({ action: 'link_reference', source_node_id: 'ref', target_node_id: 'export' });
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    });
  }
});

test('graph read keeps a hovered port and verifies orphan links after deletion', async t => {
  for (const orphanSubtype of [null, 'FSubType', 'SubType']) {
    await t.test(orphanSubtype ?? 'renamed output', async () => {
      const f = studio({ hoverAfterNavigation: orphanSubtype === 'FSubType' ? 'ref' : 'import', orphanSubtype });
      const result = await f.run({ action: 'force_delete', connection_id: connectionId, confirm_force_delete: true });
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.deepEqual(result.output.orphaned_references, ['ref']);
      const output = orphanSubtype ? 'Output_Connection-0' : 'Output_Undefined-0';
      assert.ok(f.graphLinks[0].FCell.drawing.getAttribute('data-tid').includes('|' + output + '|'));
      const edge = f.graphLinks[0];
      const hovered = orphanSubtype === 'FSubType' ? edge.FSourcePort : edge.FTargetPort;
      assert.equal(hovered.FCell.drawing.getAttribute('data-tid'), null);
    });
  }
});

test('force deletion refuses a connected port whose TID has never been observed', async () => {
  const f = studio({ unobservedInput: true });
  const links = [...f.graphLinks];
  const result = await f.run({ action: 'force_delete', connection_id: connectionId, confirm_force_delete: true });
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.ok(f.records.includes(f.original));
  assert.deepEqual(f.graphLinks, links);
});

test('preflight refuses to add nodes or links beyond the graph capacity', async t => {
  for (const [name, options, source] of [
    ['new reference at 400 links', { linkCount: 400, palette: true }, { connection_id: connectionId }],
    ['existing reference at 400 links', { linkCount: 400 }, { source_node_id: 'copy' }],
    ['new reference at 200 nodes', { nodeCount: 200, palette: true }, { connection_id: connectionId }],
  ]) {
    await t.test(name, async () => {
      const f = studio(options);
      const nodes = [...f.graphNodes], links = [...f.graphLinks];
      if (options.linkCount) assert.equal(links.length, options.linkCount);
      if (options.nodeCount) assert.equal(nodes.length, options.nodeCount);
      const result = await f.run({ action: 'link_reference', target_node_id: 'export', ...source });
      assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
      assert.match(result.error.message, /stage=bind_endpoints/);
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.deepEqual(f.graphNodes, nodes);
      assert.deepEqual(f.graphLinks, links);
      assert.equal(f.palette.opened, 0);
      assert.equal(f.mouseUps, 0);
    });
  }
});

test('replacement can reuse the released link slot at 400 links', async () => {
  const f = studio({ linkCount: 400 });
  const [previous, ...otherLinks] = f.graphLinks;
  assert.equal(f.graphLinks.length, 400);
  const result = await f.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'import' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(f.graphLinks.length, 400);
  assert.ok(!f.graphLinks.includes(previous));
  assert.deepEqual(f.graphLinks.slice(0, -1), otherLinks);
  assert.equal(f.graphLinks.at(-1).FSourcePort.parent.FGuid, 'copy');
  assert.equal(f.graphLinks.at(-1).FTargetPort.parent.FGuid, 'import');
});

test('adds and connects a SQLite reference on a reopened scenario', async t => {
  for (const [action, options] of [
    ['link_reference', {}],
    ['replace_reference', { shared: true, overlap: true }],
  ]) {
    await t.test(action, async () => {
      const f = studio({ palette: true, ...options });
      const result = await f.run({ action, connection_id: connectionId, target_node_id: 'export' });
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.equal(result.output.source_node_id, 'new-ref');
      assert.match(result.output.link_tid, /new-ref\|Output_Connection-0\|export\|Input_Connection-0$/);
      assert.equal(result.output.package_saved, false);
      assert.ok(f.gestures.every(tid => !/save/i.test(tid)));
      assert.deepEqual([f.palette.animate, f.palette.restored(), f.palette.opened, f.palette.moves], [true, true, 1, 1]);
      assert.ok(f.graphLinks.some(l => l.FGuid === 'data'));
    });
  }
});

test('places new SQLite references within the model bounds and the visible canvas', async t => {
  for (const [name, options] of [
    ['visible port with model y below 64', { palettePosition: { x: 296, y: 50 } }],
    ['visible port with a clipped node body', { palettePosition: { x: 850, y: 80 } }],
    ['zoomed and scrolled viewport crossing the lower bounds', {
      viewport: { scale: 1.25, translate: { x: 200, y: 80 }, scrollLeft: 30, scrollTop: 30 },
    }],
    ['zoomed and scrolled viewport crossing the upper bounds', {
      viewport: { scale: 0.5, translate: { x: 16, y: 16 }, scrollLeft: 4958, scrollTop: 4968 },
    }],
  ]) {
    await t.test(name, async () => {
      const f = studio({ palette: true, ...options });
      const result = await f.run({ action: 'link_reference', connection_id: connectionId, target_node_id: 'export' });
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      const { x, y } = f.graphNodes.find(node => node.FGuid === 'new-ref').FCell.geometry;
      assert.ok(x >= 64 && x <= 10000, `SQLite reference x = ${x}`);
      assert.ok(y >= 64 && y <= 10000, `SQLite reference y = ${y}`);
      assert.equal(f.palette.moves, 1);
    });
  }
});

test('refuses to move or connect a new SQLite reference when the visible canvas is above the model bounds', async () => {
  const f = studio({ palette: true, palettePosition: { x: 10000, y: 10000 },
    viewport: { scale: 1.25, translate: { x: 16, y: 16 }, scrollLeft: 13000, scrollTop: 13000 } });
  const links = [...f.graphLinks];
  const result = await f.run({ action: 'link_reference', connection_id: connectionId, target_node_id: 'export' });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.error.code, 'SQLITE_MANAGE_UNCONFIRMED');
  assert.match(result.error.message, /\[stage=add_reference\]/);
  assert.equal(f.palette.moves, 0);
  assert.deepEqual(f.graphLinks, links);
  assert.ok(f.palette.restored());
});

test('rejects a wrong SQLite source and restores the palette after the add error', async () => {
  const f = studio({ palette: true, wrongPaletteSource: true, shared: true });
  const result = await f.run({ action: 'replace_reference', connection_id: connectionId, target_node_id: 'export' });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual([f.palette.animate, f.palette.restored(), f.palette.opened, f.palette.moves], [true, true, 1, 0]);
  assert.ok(f.graphLinks.some(l => l.FGuid === 'sqlite-export'));
  assert.equal(f.removeCount, 0);
});

test('restores the palette and reports no graph mutation when the add menu never opens', async () => {
  const f = studio({ palette: true, paletteNoMenu: true });
  const result = await f.run({ action: 'link_reference', connection_id: connectionId, target_node_id: 'export' });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual([f.palette.animate, f.palette.restored(), f.palette.opened], [true, true, 1]);
  assert.ok(!f.graphNodes.some(n => n.FGuid === 'new-ref'));
});

test('linking and replacement preserve the export data input and refuse removing a shared reference', async () => {
  const f = studio();
  const linked = await f.run({ action: 'link_reference', source_node_id: 'ref', target_node_id: 'export' });
  assert.equal(linked.status, 'SUCCEEDED', linked.error?.message);
  const data = f.graphLinks.find(l => l.FGuid === 'data');
  const refused = await f.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'export', remove_old_reference: true });
  assert.equal(refused.status, 'NOT_APPLIED');
  assert.equal(refused.error.code, 'SQLITE_MANAGE_PREFLIGHT');
  assert.match(refused.error.message, /2 links \(1 other link.*remove_old_reference: false.*last remaining consumer/);
  assert.equal(refused.effect_possible, false);
  assert.equal(refused.cleanup_complete, true);
  assert.equal(f.removeCount, 0);
  assert.equal(f.graphLinks.length, 3);
  const replaced = await f.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'export', remove_old_reference: false });
  assert.equal(replaced.status, 'SUCCEEDED', replaced.error?.message);
  assert.match(replaced.output.link_tid, /copy\|Output_Connection-0\|export\|Input_Connection-0$/);
  assert.ok(f.graphLinks.includes(data));
  assert.ok(f.graphLinks.some(l => l.FGuid === 'sqlite-import'));
  const last = await f.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'import', remove_old_reference: true });
  assert.equal(last.status, 'SUCCEEDED', last.error?.message);
  assert.deepEqual(last.output.removed_references, ['ref']);
  assert.ok(!f.graphNodes.some(n => n.FGuid === 'ref'));
  assert.ok(f.graphLinks.includes(data));
  const orphan = studio();
  await orphan.run({ action: 'force_delete', connection_id: connectionId, confirm_force_delete: true });
  const fixed = await orphan.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'import', remove_old_reference: true });
  assert.equal(fixed.status, 'SUCCEEDED', fixed.error?.message);
  assert.match(fixed.output.previous_link_tid, /Output_Undefined-0/);
  assert.deepEqual(fixed.output.removed_references, ['ref']);
  assert.ok(orphan.graphLinks.some(l => l.FGuid === 'data'));
});

test('cycle 8 / 01 refuses to replace a foreign provider reference without mutation', async () => {
  const f = studio({ foreignReference: true });
  const old = f.graphLinks[0];
  const result = await f.run({ action: 'replace_reference', target_node_id: 'import',
    replacement_node_id: 'copy', remove_old_reference: true });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.effect_possible, false);
  assert.equal(f.removeCount, 0);
  assert.equal(f.graphLinks[0], old);
  assert.ok(f.graphNodes.includes(old.FSourcePort.parent));
});

test('cycle 8 / 02 refuses a successful link receipt when the source connection drifts', async t => {
  for (const action of ['link_reference', 'replace_reference']) {
    for (const byCard of [false, true]) {
      await t.test(action + (byCard ? ' by card' : ' by node'), async () => {
        const f = studio({ palette: byCard, sourceDrift: true });
        const source = byCard ? { connection_id: connectionId }
          : action === 'link_reference' ? { source_node_id: 'copy' } : { replacement_node_id: 'copy' };
        const target_node_id = action === 'link_reference' ? 'export' : 'import';
        const result = await f.run({ action, target_node_id, ...source });
        assert.equal(result.status, 'AMBIGUOUS');
      });
    }
  }
});

test('forcing a card deletion verifies the bindings of unrelated SQLite references', async () => {
  const f = studio({ unrelatedBindingDrift: true });
  const result = await f.run({ action: 'force_delete', connection_id: connectionId, confirm_force_delete: true });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
});

test('cycle 8 / 03 cleanup stops before deleting a reference restored by the previous removal', async () => {
  const f = studio({ secondOrphan: 'restored' });
  const result = await f.run({ action: 'force_delete', connection_id: connectionId,
    confirm_force_delete: true, cleanup_orphans: true });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(f.removeCount, 1);
  assert.equal(f.graphNodes.find(n => n.FGuid === 'z-ref')?.data.SourceNode, f.copy.data.Data);
});

test('inspection, linking and replacement accept Studio 7.4.2 graph edge and port TIDs', async () => {
  const f = studio({ graphLabels: {
    ref: '↶SQLite@0', copy: '↶SQLite@1', import: 'Импорт из базы данных', export: 'Экспорт в базу данных (2)',
  } });
  f.original.data.ConnectionPath = 'SQLite';
  const inspection = await f.run({ action: 'inspect_references' });
  assert.equal(inspection.status, 'SUCCEEDED', inspection.error?.message);
  assert.equal(inspection.output.references.find(r => r.node_id === 'ref').consumers[0].link_tid,
    'MF;TF-1;Graph;↶SQLite@0|Output_Connection-0|Импорт из базы данных|Input_Connection-0');

  const linked = await f.run({ action: 'link_reference', source_node_id: 'ref', target_node_id: 'export' });
  assert.equal(linked.status, 'SUCCEEDED', linked.error?.message);
  assert.equal(linked.output.link_tid,
    'MF;TF-1;Graph;↶SQLite@0|Output_Connection-0|Экспорт в базу данных (2)|Input_Connection-0');
  const replaced = await f.run({ action: 'replace_reference', replacement_node_id: 'copy', target_node_id: 'import' });
  assert.equal(replaced.status, 'SUCCEEDED', replaced.error?.message);
  assert.equal(replaced.output.link_tid,
    'MF;TF-1;Graph;↶SQLite@1|Output_Connection-0|Импорт из базы данных|Input_Connection-0');
  for (const result of [inspection, linked, replaced]) assert.equal(result.output.package_saved, false);
});

test('private SQLite path segments may coincide with native connection port names', async t => {
  for (const label of ['SQLite', '↶SQLite']) {
    await t.test(label, async () => {
      const f = studio({ graphLabels: { ref: label }, account: 'user' });
      f.graphNodes.find(node => node.FGuid === 'ref').FLabel.FRawValue = label;
      f.original.data.ConnectionPath = '/user/Connection/sample.db';
      const inspected = await f.run({ action: 'inspect_references' });
      assert.equal(inspected.status, 'SUCCEEDED', inspected.error?.message);
      const reference = inspected.output.references.find(r => r.node_id === 'ref');
      assert.equal(reference.canvas_label, label);
      assert.equal(reference.consumers[0].link_tid,
        `MF;TF-1;Graph;${label}|Output_Connection-0|import|Input_Connection-0`);
      const linked = await f.run({ action: 'link_reference', source_node_id: 'ref', target_node_id: 'export' });
      assert.equal(linked.status, 'SUCCEEDED', linked.error?.message);
      assert.equal(linked.output.package_saved, false);
      assert.doesNotMatch(JSON.stringify([inspected, linked]), /sample\.db/);
    });
  }
});

test('private paths, card path segments and secrets in graph node labels fail closed', async () => {
  for (const [node, privateTid] of [
    ['ref', '/user/Connection/sample.db'],
    ['import', '\\\\example.invalid\\share\\sample.db'],
    ['ref', 'Connection'],
    ['import', 'Connection'],
    ['import', 'token=fixture'],
  ]) {
    const f = studio({ graphLabels: { [node]: privateTid }, account: 'user' });
    f.original.data.ConnectionPath = '/user/Connection/sample.db';
    const inspection = await f.run({ action: 'inspect_references' });
    const mutation = await f.run({ action: 'replace_reference', target_node_id: 'import', replacement_node_id: 'copy' });
    for (const result of [inspection, mutation]) {
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.error.code, 'SQLITE_MANAGE_PREFLIGHT');
      assert.equal(result.effect_possible, false);
      assert.ok(!JSON.stringify(result).includes(JSON.stringify(privateTid).slice(1, -1)));
      assert.ok(!JSON.stringify(op().redactForLog(result)).includes(JSON.stringify(privateTid).slice(1, -1)));
    }
    assert.equal(f.removeCount, 0);
  }
});

test('cycle 8 / 05 locks on scheduled node removals refuse the operation before mutation', async () => {
  const replace = studio({ locked: 'ref' });
  const deletion = studio({ secondOrphan: true, locked: 'z-ref' });
  for (const [f, args] of [[replace, { action: 'replace_reference', target_node_id: 'import',
    replacement_node_id: 'copy', remove_old_reference: true }], [deletion, { action: 'force_delete',
    connection_id: connectionId, confirm_force_delete: true, cleanup_orphans: true }]]) {
    const edges = [...f.graphLinks];
    const result = await f.run(args);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.effect_possible, false);
    assert.equal(f.removeCount, 0);
    assert.deepEqual(f.graphLinks, edges);
    assert.ok(f.records.includes(f.original));
  }
});

test('cycle 8 / 06 cancellation reports graph or inventory drift as ambiguous', async () => {
  for (const cancelDrift of ['graph', 'cards', 'mixed']) {
    const f = studio({ cancelDrift });
    const result = await f.run({ action: 'force_delete', connection_id: connectionId, confirm_action: 'cancel' });
    assert.equal(result.status, 'AMBIGUOUS', cancelDrift);
    assert.equal(result.effect_possible, false);
    assert.ok(f.records.includes(f.original));
  }
});

test('cycle 8 / 07 waits for a late ready marker at the current drop center', async () => {
  const f = studio({ lateMarker: true });
  const result = await f.run({ action: 'link_reference', source_node_id: 'ref', target_node_id: 'export' });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(f.mouseUps, 1);
});

test('cycle 8 / 08 releases interrupted drags, proves cleanup and tolerates disposal errors', async t => {
  const link = { action: 'link_reference', source_node_id: 'ref', target_node_id: 'export' };
  for (const dragFails of ['down', 'move', 'stuck']) {
    await t.test(dragFails, async () => {
      const f = studio({ dragFails });
      const result = await f.run(link);
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(f.mouseUps, 1);
      assert.equal(result.cleanup_complete, dragFails !== 'stuck');
      assert.equal(f.graph.isMouseDown, dragFails === 'stuck');
    });
  }
  await t.test('disposal', async () => {
    const result = await studio({ disposeFails: true }).run(link);
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.cleanup_complete, true);
  });
});

test('cycle 8 / 09 gives an actionable export inspection refusal and restores the inspector', async () => {
  const f = studio({ inspectorOpen: true, shared: true });
  const prior = f.graphNodes.find(n => n.FGuid === 'import').FCell;
  f.graph.setSelectionCell(prior);
  const result = await f.run({ action: 'inspect_references', inspect_node_id: 'export' });
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'SQLITE_MANAGE_PREFLIGHT');
  assert.equal(result.output.stage, 'properties');
  assert.equal(result.output.next_step,
    'Export node properties are unsupported. To inspect its SQLite connection, call inspect_references without inspect_node_id and find the export in references[].consumers or unconnected_consumers. For replacement use its node_id as target_node_id.');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.inspector.style.display, '');
  assert.deepEqual(f.graph.getSelectionCells(), [prior]);
});

test('inspection reuses the already selected SQLite reference and keeps its selection', async () => {
  const f = studio({ inspectorOpen: true, selectedPropertyNode: 'copy' });
  const prior = f.graph.getSelectionCells()[0];
  const result = await f.run({ action: 'inspect_references', include_properties: true });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.properties.find(n => n.node_id === 'copy'),
    { node_id: 'copy', locale: 'Russian (Russia)', binary_unique_string_comparison: false });
  assert.deepEqual(f.graph.getSelectionCells(), [prior]);
  assert.ok(!f.selectionSizes.includes(0));
});

test('inspection fails closed while the native inspector is unsettled or has no matching owner', async t => {
  for (const inspectorBlocked of ['view queue', 'pending callback', 'stub', 'owner', 'binder', 'owner changes during GetData']) {
    await t.test(inspectorBlocked, async () => {
      const f = studio({ inspectorOpen: true, inspectorBlocked });
      const result = await f.run({ action: 'inspect_references', inspect_node_id: 'import' });
      assert.equal(result.status, 'NOT_APPLIED');
      assert.match(result.error.message, /stage=properties/);
      assert.equal(result.output?.properties, undefined);
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
    });
  }
});

test('cycle 8 / 10 waits for the selected import and returns only allowed property values', async () => {
  const f = studio({ staleInspector: true, inspectorOpen: true });
  const result = await f.run({ action: 'inspect_references', include_properties: true });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.properties.find(n => n.node_id === 'import').values,
    [{ name: 'Тип строки запроса', value: 'Таблица' }]);
  assert.deepEqual(result.output.properties.find(n => n.node_id === 'import-2').values, [
    { name: 'Тип строки запроса', value: 'SQL запрос' },
    { name: 'Тайм-аут импорта (с)', value: '30' },
    { name: 'Игнорировать ошибки', value: 'Нет' },
  ]);
});

test('import inspection returns the table query type from Studio 7.4.2', async t => {
  for (const propertyModelOnly of [false, true]) {
    await t.test(propertyModelOnly ? 'text and TuneValue' : 'rendered cells', async () => {
      const queryType = 'Имя таблицы/представления';
      const f = studio({ queryType, propertyModelOnly });
      const result = await f.run({ action: 'inspect_references', inspect_node_id: 'import' });
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.deepEqual(result.output.properties[0].values, [{ name: 'Тип строки запроса', value: queryType }]);
    });
  }
});

test('import property inspection returns the signed default timeout and filters arbitrary text', async t => {
  for (const [importTimeout, value] of [['-1', '-1'], ['secret', null]]) {
    await t.test(importTimeout, async () => {
      const f = studio({ staleInspector: true, importTimeout, propertyModelOnly: importTimeout === 'secret' });
      const result = await f.run({ action: 'inspect_references', inspect_node_id: 'import-2' });
      assert.equal(result.status, 'SUCCEEDED', result.error?.message);
      assert.deepEqual(result.output.properties[0].values.find(p => p.name === 'Тайм-аут импорта (с)'),
        { name: 'Тайм-аут импорта (с)', value });
      assert.equal(result.output.properties[0].values.length, 3);
    });
  }
});

test('cycle 8 / 11 rejects missing, empty or mismatched properties and cancelled deletions with graph effects', async () => {
  const f = studio();
  const inspect = await f.run({ action: 'inspect_references', inspect_node_id: 'ref' });
  for (const properties of [undefined, [], [{ node_id: 'copy', locale: 'Russian (Russia)' }],
    [{ node_id: 'ref' }], [...inspect.output.properties, { node_id: 'copy' }]]) {
    assert.throws(() => op().validateReceipt({ parameters: { ...request, action: 'inspect_references', inspect_node_id: 'ref' } },
      { ...inspect, output: { ...inspect.output, properties } }), /differs/);
  }
  const parameters = { ...request, action: 'force_delete', connection_id: connectionId, confirm_action: 'cancel' };
  const cancel = await f.run({ action: 'force_delete', connection_id: connectionId, confirm_action: 'cancel' });
  for (const field of ['removed_references', 'orphaned_references']) {
    assert.throws(() => op().validateReceipt({ parameters }, { ...cancel, output: { ...cancel.output, [field]: ['ref'] } }), /differs/);
  }
});

test('cycle 8 / 12 routes unfiltered SQLite lists to list_cards within skill budgets', () => {
  const skillDir = new URL('../../../product/skills/loginom-automation/', import.meta.url);
  const skill = readFileSync(new URL('SKILL.md', skillDir));
  const reference = readFileSync(new URL('references/studio/connections-sqlite-manage.md', skillDir));
  assert.ok(op().tool.description.startsWith('For SQLite-only inventory, always use action "list_cards", including unfiltered lists. Use dock_connection_manage(list) for mixed-provider inventory. Inspect import/export links with inspect_references. inspect_node_id supports SQLite references and connected imports only.'));
  assert.ok(skill.toString().includes('Always use dock_connection_sqlite_manage(list_cards) for SQLite-only inventory, including unfiltered lists. Inspect, link, replace or delete'));
  assert.ok(reference.toString().includes('For any SQLite-only list or search, use list_cards even without query or scope. Reserve dock_connection_manage(list) for inventories across providers.'));
  assert.ok(skill.byteLength <= 45_000);
  assert.ok(reference.byteLength <= 6000);
});

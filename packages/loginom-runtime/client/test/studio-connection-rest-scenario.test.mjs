import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionRuntime } from '../lib/executor.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';

const op = () => findStudioOp('dock_connection_rest_scenario');
const scope = { operation_id: 'scenario', document_id: 'doc-1', workflow_id: 'wf-1' };
const connectionId = 'c0ffee00-1000-4000-8000-000000000001';

test('REST scenario is registered and only observation is admitted in read-only packages', () => {
  const { workspaceContext } = createStudioFixture({ readOnly: true });
  assert.equal(op()?.action.action_key, 'connection.rest.scenario');
  const prepared = op().prepare({ ...scope, action: 'inspect_scenario' }, workspaceContext);
  assert.equal(prepared.browserTask.parameters.action, 'inspect_scenario');
  assert.throws(() => op().prepare({ ...scope, action: 'add_derived', connection_id: connectionId }, workspaceContext),
    /writable prepared Studio scenario/);
});

test('rejects ambiguous targets, unsafe authentication and force-delete without explicit consent', () => {
  const { workspaceContext } = createStudioFixture();
  const invalid = [
    { action: 'force_delete', connection_id: connectionId },
    { action: 'force_delete', connection_ids: [connectionId, '{' + connectionId.toUpperCase() + '}'], confirm_force_delete: true },
    { action: 'force_delete', connection_ids: [], confirm_force_delete: true },
    { action: 'link_consumer', target_node_id: 'target', source_node_id: 'source', connection_id: connectionId },
    { action: 'retarget_reference', node_id: 'ref', connection_id: connectionId, clear_source: true },
    { action: 'update_derived', node_id: 'derived', auth: { mode: 'oauth', token: 'direct' } },
    { action: 'update_derived', node_id: 'derived', settings: { base_url: 'https://example.invalid/?access_token=fixture' } },
    { action: 'update_derived', node_id: 'derived', auth: { mode: 'oauth', token_ref: { file: '../fixture' } } },
    { action: 'update_derived', node_id: 'derived', settings: { timeout_ms: 10 },
      variable_bindings: { timeout_ms: { mode: 'variable', variable: 'time' } } },
  ];
  for (const patch of invalid) assert.throws(() => op().prepare({ ...scope, ...patch }, workspaceContext));
  const prepare = op().prepare({ ...scope, action: 'update_derived', node_id: 'derived',
    settings: { base_url: 'https://example.invalid/items' },
    auth: { mode: 'basic', password_ref: { env: 'LOGINOM_REST_SECRET_FIXTURE' } },
    variable_bindings: { timeout_ms: { mode: 'variable', variable: 'time' } },
  }, workspaceContext);
  assert.deepEqual(prepare.parameters, { document_id: 'doc-1', workflow_id: 'wf-1', action: 'update_derived', node_id: 'derived' });
});

const sensitiveQueryNames = ['X-Amz-Signature', 'access_token', 'api_key', 'authKey', 'user_auth', 'auth_key', 'my_key'];

test('rejects credentials in derived base URL queries and fragments before dispatch', () => {
  const { workspaceContext } = createStudioFixture();
  const prepare = base_url => op().prepare({ ...scope, node_id: 'derived', action: 'update_derived',
    settings: { base_url } }, workspaceContext);
  const fragments = ['#access_token=fixture', '#callback?code=fixture', '#%61uthKey=fixture'];
  for (const suffix of [...sensitiveQueryNames.map(name => '?' + name + '=fixture'), ...fragments]) {
    assert.throws(() => prepare('https://example.invalid/items' + suffix), /indirect reference/, suffix);
  }
  const ordinaryUrl = 'https://example.invalid/items?page=1#section';
  assert.equal(prepare(ordinaryUrl).browserTask.parameters.settings.base_url, ordinaryUrl);
});

function scenarioFixture(readOnly = false, twoCards = false, {
  lockOnSwitch = false, derivedUrl = 'https://example.invalid/items', responseType = '*/*', dragTarget,
  referenceTargetUnavailable = false, paletteOutsideModule = false,
} = {}) {
  const f = createStudioFixture({ readOnly });
  const { controller, workflow, pkg, document, globals, addElement, makeStore } = f;
  const model = controller.FController;
  const { workflow_ref: ref } = f.workspaceContext.studioWorkspace.metadata.workspacePreparation.state;
  ref.navigation_path = [{ label: 'Module A' }, { label: 'Scenario' }];
  const prefix = ref.prefix;
  let clock = Date.now(), index = 0, selection = [], selectedCells = [], confirmations = 0;
  const handlers = new Map(), journal = [];
  const add = (tid, text, click, ext, root = document.body) => {
    const element = addElement(root, 'div', { tid, text, ext });
    element.rect = { x: 30 + 140 * (index % 8), y: 80 + 45 * Math.floor(index++ / 8), width: 120, height: 28 };
    handlers.set(element, click);
    return element;
  };
  const exposeSelectors = root => {
    const original = root.querySelectorAll.bind(root);
    root.querySelectorAll = css => {
      const match = /^\[data-tid([\^$*])="([^"]*)"\]$/.exec(css);
      if (!match) return original(css);
      const method = { '^': 'startsWith', '$': 'endsWith', '*': 'includes' }[match[1]];
      return original('[data-tid]').filter(el => el.getAttribute('data-tid')[method](match[2]));
    };
  };
  exposeSelectors(document.body);
  const modelRoot = add(prefix + ';ModelForm');
  model.FView.el.dom = modelRoot;
  const canvas = add(prefix + ';ModelForm;cmpDiagram', '', null, {}, modelRoot);
  const restIcon = 'bg-vendor-icon-restclientconnection';
  const module = { ParentNode: pkg, FWorkflowNode: workflow, FConnectionsNode: {} };
  workflow.ParentNode = module;
  let referenced = connectionId;
  const refInterface = {};
  globals.bg.IBGReferenceNodeComponent = refInterface;
  globals.safeCast = (component, type) => component.type === type ? component : null;
  const makeNode = (node, id, label, icon, pairs) => {
    Object.assign(node, { FGuid: id, FLabel: { FRawValue: label }, FIconCls: icon, FCell: { geometry: { x: index++, y: 10 } } });
    node.FPorts = [{ FCollection: pairs.map(([FType, FSubType]) => ({
      parent: node, FType, FSubType, FPortIndex: 0, FCell: { parent: node.FCell },
    })) }];
    return node;
  };
  class ConnectionReference {}
  class InheritedNode {}
  class InheritancePort {
    FGuid = 'inheritance-port';
    parent = {};
  }
  class InheritanceLink {
    FGuid = 'inheritance';
    FSourcePort = new InheritancePort();
    FTargetPort = new InheritancePort();
  }
  const reference = makeNode(new ConnectionReference(), 'ref', 'Bearer demo-value', restIcon, [[1, 6]]);
  const referenceData = { Component: { type: refInterface, Engine: {
    get ReferencedNode() { return referenced && { Guid: referenced }; },
  } } };
  reference.GetData = () => referenceData;
  const derived = makeNode(new InheritedNode(), 'derived', 'Derived', restIcon, [[0, 3], [1, 6]]);
  derived.GetData = () => ({ VendorModified: Promise.resolve(true) });
  const target = makeNode({}, 'target', 'REST', 'bg-vendor-icon-restclient', [[0, 6]]);
  const free = makeNode({}, 'free', 'REST 2', 'bg-vendor-icon-restclient', [[0, 6]]);
  const [out] = reference.FPorts[0].FCollection, [input] = target.FPorts[0].FCollection;
  const link = { FGuid: 'link', FSourcePort: out, FTargetPort: input, FCell: { source: out.FCell, target: input.FCell } };
  const nodes = [reference, derived, target, free], links = [link, new InheritanceLink()];
  model.FDiagram = {
    FNodes: { FCollection: nodes }, FLinks: { FCollection: links },
    FmxGraph: { container: canvas, getSelectionCells: () => selectedCells },
    SelectItems: (nodes, links) => { selectedCells = [...nodes, ...links].map(item => item.FCell); },
  };

  const records = [{ data: { Data: { Guid: connectionId }, Title: 'REST https://example.invalid/private',
    ConnectionPath: 'https://example.invalid/private', GeneratedTitle: true, ConnectionStatus: 0, Deletable: false, IconCls: restIcon } }];
  const otherId = 'c0ffee00-1000-4000-8000-000000000002';
  if (twoCards) records.push({ data: { Data: { Guid: otherId }, Title: 'Second REST card',
    ConnectionPath: '', GeneratedTitle: false, ConnectionStatus: 0, Deletable: true, IconCls: restIcon } });
  const paletteRecord = { data: { modelNode: { Guid: Promise.resolve(connectionId) } } };
  const paletteGroup = { data: { text: 'Текущий модуль', loaded: false }, childNodes: [], isExpanded: () => true };
  const otherPaletteGroup = { data: { text: 'Другой модуль' }, childNodes: [] };
  const paletteRoot = { data: { loaded: false }, childNodes: [paletteGroup, otherPaletteGroup] };
  const accordion = { collapsed: 'left', expand() { this.collapsed = false; } };
  const section = { collapsed: 'top', expand() {} };
  let paletteTick = 0, paletteRow, paletteSelection = [];
  add(prefix + ';ModelForm;pnlConnectionsContainer;p.h;p.t', 'Подключения', () => {
    assert.equal(accordion.collapsed, false);
    section.collapsed = false;
    paletteElement.style.display = '';
    paletteTick = 1;
  }, {}, modelRoot);
  const paletteElement = add(prefix + ';ModelForm;pnlConnections', '', null, {}, modelRoot);
  paletteElement.style.display = 'none';
  const paletteView = {
    getNode: record => record === paletteRecord ? paletteRow : null,
    getRecord: element => element === paletteRow ? paletteRecord : null,
    refresh() {
      paletteRow = add('palette-rest', '', options => {
        assert.equal(options?.button, 'right');
        paletteSelection = [paletteRecord];
        const menu = add('palette-menu', '', null, { hide: () => menu.remove() });
        menu.classList.add('x-menu');
        add('palette-menu;mniAddConnectionInheritedNode', '', () => {
          const added = makeNode(new InheritedNode(), 'derived-new', 'Derived', restIcon, [[0, 3], [1, 6]]);
          added.GetData = () => ({ SourceNode: paletteRecord.data.modelNode });
          nodes.push(added);
          menu.remove();
        }, {}, menu);
      }, {}, paletteElement);
    },
  };
  const paletteStore = { getRoot: () => paletteRoot, isLoading: () => paletteTick === 2 };
  model.Items = { pnlVendorsAccordeon: accordion, pnlConnectionsContainer: section, pnlConnections: {
    el: { dom: paletteElement }, getStore: () => paletteStore, getView: () => paletteView,
    getSelectionModel: () => ({ getSelection: () => paletteSelection }),
  } };
  globals.bg.ext = { GetStoreSource: store => store, GetSelectedGridRecords: () => selection };
  class ConnectionsViewWizard {}
  const listRoot = add(prefix + ';ConnectionsViewWizard');
  const moduleRoot = add(prefix + ';Module');
  exposeSelectors(moduleRoot);
  const moduleView = { FView: { el: { dom: moduleRoot } } };
  const switchTo = (node, view) => {
    controller.Node.data.node = node;
    controller.FController = view;
    modelRoot.style.display = node === workflow ? '' : 'none';
    moduleRoot.style.display = node === module ? '' : 'none';
    listRoot.style.display = node === module.FConnectionsNode ? '' : 'none';
  };
  const listView = Object.assign(new ConnectionsViewWizard(), {
    FView: { el: { dom: listRoot } },
  });
  Object.defineProperty(listView, 'Store', { get: () => makeStore(records) });
  const row = add(prefix + ';cardRow', '', () => { selection = [...records]; }, null, listRoot);
  listView.ListView = { getNode: () => row, getRecord: () => records[0] };
  add(prefix + ';cnrNaviMode;b.s_module', 'Module A', () => switchTo(module, moduleView), { _node: { data: { node: module } } });
  add(prefix + ';ListView;headercontainer;title_Connections', 'Подключения', () => switchTo(module.FConnectionsNode, listView), null, moduleRoot);
  add(prefix + ';ListView;headercontainer;title_Scenario', 'Scenario', () => switchTo(workflow, model), null, moduleRoot);

  const dialog = (title, message, yesCaption, confirm, masked = null) => {
    masked?.classList.add('bg-mask-message');
    const root = addElement(document.body, 'div', { className: 'x-window' });
    root.rect = { x: 0, y: 0, width: 1280, height: 800 };
    const close = () => {
      root.remove();
      masked?.classList.remove('bg-mask-message');
    };
    globals.Ext.Msg = { el: { dom: root }, cfg: { title, message } };
    add('msgbox;tlb;yes', yesCaption, () => { confirmations++; confirm(); close(); }, {}, root);
    add('msgbox;tlb;no', 'Нет', close, {}, root);
  };
  add(prefix + ';ConnectionsViewWizard;tbrActions;btnDeleteConnection', '', () => {
    dialog('Удаление подключения', 'Действительно удалить подключение ' + records[0].data.Title + '?', 'Удалить', () => {
      records.length = 0;
      referenced = null;
      out.FSubType = 0;
    });
  }, {}, listRoot);
  add(prefix + ';ModelForm;btnRemoveSelected', '', () => {
    dialog('Подтвердить', 'Удалить выделенный узел?', 'Да', () => {
      assert.deepEqual(selectedCells, [reference.FCell]);
      nodes.splice(nodes.indexOf(reference), 1);
      links.splice(links.indexOf(link), 1);
    }, modelRoot);
  }, {});
  let savedBinding = { mode: 'direct', variable: null };
  class TBGWizardItem {}
  function openDerived() {
    const base = prefix + ';WizrdMCF', form = base + ';ConnectionWizard';
    const root = add(base), data = derived.GetData();
    const owner = { FModelNode: data, ParentNode: workflow };
    const wizard = { ParentNode: owner };
    class WizardModelComponentForm {
      FModelNode = data;
      FWizardItems = [new TBGWizardItem()];
      FView = { el: { dom: root } };
    }
    const view = new WizardModelComponentForm();
    const draft = { ...savedBinding };
    const leave = () => { root.remove(); switchTo(workflow, model); };
    add(form, '', null, {}, root);
    const field = (name, value) => add(form + ';' + name + ';ValueControl', '', null, { getValue: () => value }, root);
    for (const [name, value] of Object.entries({ pedURL: derivedUrl, pedVerb: 0, pedFieldType: 0,
      pedRequestContentType: 'application/json', pedResponseContentType: responseType, pedTimeOut: 1, pedIgnoreCertificateErrors: false }))
      field(name, value);
    add(form + ';txtExampleURL', '', null, { getValue: () => derivedUrl }, root);
    add(form + ';grdParams', '', null, { getStore: () => makeStore([]), getColumnManager: () => ({
      getColumns: () => [{ getItemId: () => 'colName', dataIndex: 'n' }, { getItemId: () => 'colDataType', dataIndex: 't' }],
    }) }, root);
    const switchTid = form + ';pedTimeOut;SwitchButton';
    const toggle = add(switchTid, '', () => {
      const component = globals.Ext.getCmp(toggle.id);
      component.pressed = !component.pressed;
      draft.mode = component.pressed ? 'variable' : 'direct';
      if (!component.pressed) draft.variable = null;
      if (lockOnSwitch) view[Symbol('LockQueue')] = { IsEmpty: false };
    }, { pressed: draft.mode === 'variable' }, root);
    const variableTid = form + ';pedTimeOut;VariableControl';
    const record = { get: () => 'RestTimeout' };
    let picker, item;
    const fieldElement = add(variableTid, '', null, { getRawValue: () => draft.variable ?? '', getStore: () => makeStore([record]),
      getPicker: () => ({ el: { dom: picker }, getNode: () => item }), displayField: 'field2',
    }, root);
    add(variableTid + ';trg_picker', '', () => {
      const cmp = globals.Ext.getCmp(fieldElement.id);
      cmp.isExpanded = true;
      picker = add('list-picker', '', null, {}, root);
      item = add('list-option', 'RestTimeout', () => { draft.variable = 'RestTimeout'; picker.remove(); cmp.isExpanded = false; }, {}, picker);
    }, {}, fieldElement);
    const auth = () => {
      const tid = base + ';AuthModalWindow';
      const modal = add(tid, '', null, {}, root);
      modal.classList.add('x-window');
      add(tid + ';AuthenticationForm;pedAuthMode;ValueControl', '', null, { getValue: () => 0 }, modal);
      add(tid + ';btnCancel', 'Отмена', () => modal.remove(), {}, modal);
    };
    add(form + ';txtAuth;trg_triggerAuthSettings', '', auth, {}, root);
    add(base + ';btnClose', 'Закрыть', () => {
      if (JSON.stringify(draft) === JSON.stringify(savedBinding)) leave();
      else dialog('Подтвердить', 'Вы действительно хотите закрыть мастер настройки?', 'Да', leave, root);
    }, {}, root);
    add(base + ';btnDone', 'Готово', () => { savedBinding = draft; leave(); }, {}, root);
    switchTo(wizard, view);
  }
  const clickedReferences = [];
  function openReference() {
    const base = prefix + ';WizrdMCF';
    const root = add(base);
    const data = reference.GetData();
    const owner = { FModelNode: data, ParentNode: workflow };
    const wizard = { ParentNode: owner };
    class WizardModelComponentForm {
      FModelNode = data;
      FWizardItems = [new TBGWizardItem(), new TBGWizardItem()];
      FView = { el: { dom: root } };
    }
    const group = { data: { text: 'Текущий модуль' }, isExpanded: () => true };
    const records = (referenceTargetUnavailable ? [connectionId] : [connectionId, otherId]).map(Guid => ({
      data: { modelNode: { Guid: Promise.resolve(Guid) }, checked: referenced === Guid }, parentNode: group,
    }));
    group.childNodes = records;
    const elements = new Map(), wizardChanges = [];
    const tree = add(base + ';ConnectionReferenceComponentWizard;pnlNodesTree', '', null, {
      isXType: type => type === 'treepanel',
      getView: () => ({ getNode: record => elements.get(record), getRecord: el => [...elements].find(([, row]) => row === el)?.[0] }),
      getStore: () => ({ getRoot: () => ({ childNodes: [group], cascadeBy: callback => records.forEach(callback) }) }),
    }, root);
    for (const record of records) {
      const row = add('reference-row', '', null, {}, tree);
      elements.set(record, row);
      const checkbox = add('checkbox', '', async () => {
        const guid = await record.data.modelNode.Guid;
        const checked = !record.data.checked;
        clickedReferences.push(guid);
        if (checked) records.forEach(row => { row.data.checked = false; });
        record.data.checked = checked;
        wizardChanges.push(guid);
      }, {}, row);
      checkbox.classList.add('x-tree-checkbox');
    }
    const leave = () => { root.remove(); switchTo(workflow, model); };
    const done = add(base + ';btnDone', 'Готово', async () => {
      const target = records.find(record => record.data.checked);
      if (target || wizardChanges.includes(otherId)) referenced = await (target?.data.modelNode.Guid ?? null);
      out.FSubType = referenced ? 6 : 0;
      leave();
    }, {}, root);
    done.style.display = 'none';
    add(base + ';btnClose', 'Закрыть', () => {
      dialog('Подтвердить', 'Вы действительно хотите закрыть мастер настройки?', 'Да', leave, root);
    }, {}, root);
    const next = add(base + ';btnNext', 'Далее', () => {
      if (!records.some(record => record.data.checked) && wizardChanges.includes(otherId) && next.textContent === 'Далее') {
        next.textContent = 'Всё равно далее';
        add(base + ';btnError', '', null, { disabled: true }, root).setAttribute('data-qtip', 'Не выбран целевой узел.');
        return;
      }
      tree.style.display = 'none';
      done.style.display = '';
      next.style.display = 'none';
    }, {}, root);
    switchTo(wizard, new WizardModelComponentForm());
  }

  const derivedData = { VendorModified: Promise.resolve(true) };
  derived.GetData = () => derivedData;
  model.GetOneSelectedNode = () => nodes.find(node => selectedCells.includes(node.FCell));
  model.FNodeContextMenu = { getComponent: name => name === 'mniSetupNode' && { scope: model,
    handler: () => model.GetOneSelectedNode(false) === reference ? openReference() : openDerived(),
  } };
  switchTo(workflow, model);
  Object.assign(globals, { Date: { now: () => clock }, URL, URLSearchParams });
  let finishValidation, targetMoved = false;
  const dragMouse = {};
  if (dragTarget) {
    const diagram = model.FDiagram, graph = diagram.FmxGraph;
    const sourcePort = derived.FPorts[0].FCollection[1];
    const targetPort = (dragTarget === 'free' ? free : target).FPorts[0].FCollection[0];
    const marker = {};
    const handler = { marker, reset() { this.first = this.previous = marker.validState = null; } };
    const rect = (x, width) => ({ x, y: 360, width, height: 20 });
    const sourceEl = add(prefix + ';Graph;derived;Output_Connection-0', '', null, {}, canvas);
    const targetEl = add(prefix + ';Graph;' + dragTarget + ';Input_Connection-0', '', null, {}, canvas);
    modelRoot.rect = canvas.rect = { x: 0, y: 0, width: 900, height: 600 };
    sourceEl.rect = rect(100, 20);
    targetEl.rect = rect(380, 20);
    sourcePort.FCell.id = 'out';
    targetPort.FCell.id = 'in';
    const rendered = new Map([[sourcePort.FCell, sourceEl], [targetPort.FCell, targetEl]]);
    graph.view = { getState: cell => ({ shape: { node: rendered.get(cell) } }) };
    graph.connectionHandler = handler;
    const validation = { out: {} };
    diagram.FValidatedConnectionsCache = { FCache: validation };
    let pointer;
    Object.assign(dragMouse, {
      move(x, y) {
        pointer = document.elementFromPoint(x, y);
        if (!graph.isMouseDown || pointer !== targetEl) return;
        if (validation.out.in !== true) finishValidation = () => {
          targetEl.rect = rect(425, 30);
          validation.out.in = true;
          targetMoved = true;
        };
        else if (x === targetEl.rect.x + targetEl.rect.width / 2) marker.validState = { cell: targetPort.FCell };
      },
      down() {
        assert.equal(pointer, sourceEl);
        graph.isMouseDown = true;
        handler.first = {};
        handler.previous = { cell: sourcePort.FCell };
      },
      up() {
        if (marker.validState?.cell === targetPort.FCell && pointer === targetEl) {
          const previous = links.find(edge => edge.FTargetPort === targetPort);
          if (previous) links.splice(links.indexOf(previous), 1);
          links.push({ FGuid: 'new-link', FSourcePort: sourcePort, FTargetPort: targetPort,
            FCell: { source: sourcePort.FCell, target: targetPort.FCell } });
        }
        graph.isMouseDown = false;
        handler.reset();
      },
    });
  }
  const page = {
    async evaluateHandle(code) {
      const dispatch = runInNewContext(code, globals);
      return { evaluate: async (fn, args) => structuredClone(await fn(dispatch, args)), async dispose() {} };
    },
    waitForTimeout(ms) {
      clock += ms;
      finishValidation?.();
      finishValidation = null;
      if (paletteTick && paletteTick < 5) {
        paletteTick++;
        if (paletteTick === 2) paletteRoot.data.loaded = true;
        if (paletteTick === 3) paletteGroup.data.loaded = true;
        if (paletteTick === 5) {
          const group = paletteOutsideModule ? otherPaletteGroup : paletteGroup;
          group.childNodes.push(paletteRecord);
        }
      }
    },
    mouse: {
      ...dragMouse,
      async click(x, y, options) {
        const element = document.elementFromPoint(x, y);
        const handler = handlers.get(element);
        assert.equal(typeof handler, 'function', element?.getAttribute('data-tid'));
        await handler(options);
      },
    },
  };
  const runtime = createActionRuntime({ ...f.workspaceContext, pinned: { actions: new Map(), selectors: new Map() },
    now: () => clock, execute: code => runInNewContext(code, { Date: globals.Date })(page), onRecord: record => journal.push(record) });
  return { runtime, journal, clickedReferences, otherId, confirmations: () => confirmations,
    onScenario: () => controller.Node.data.node === workflow, targetMoved: () => targetMoved };
}

test('adds a derived node after the Studio connections accordion opens and the palette row renders', async () => {
  const f = scenarioFixture();
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'add_derived', connection_id: connectionId });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.partialDeepStrictEqual(result.output, {
    node_id: 'derived-new', node_kind: 'derived', connection_id: connectionId, has_control_variables_port: true, package_saved: false,
  });
  assert.equal(f.onScenario(), true);
});

test('rejects a matching REST palette GUID outside the current module', async () => {
  const f = scenarioFixture(false, false, { paletteOutsideModule: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'add_derived', connection_id: connectionId });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error?.code, 'REST_CONNECTION_NOT_FOUND');
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.onScenario(), true);
});

test('reads REST consumers alongside a native inheritance line on a read-only scenario', async () => {
  const f = scenarioFixture(true);
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'inspect_scenario' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(f.onScenario(), true);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(result.output.connections, [{ connection_id: connectionId, label: null, label_redacted: true,
    status: 'untested', active: false, deletable: false }]);
  assert.deepEqual(result.output.references, [{ node_id: 'ref', node_kind: 'reference', canvas_label: '[redacted]',
    orphaned: false, connection_id: connectionId, output_port: 'Output_Connection-0',
    consumers: [{ target_node_id: 'target', target_port_id: 'Input_Connection-0', link_id: 'link' }] }]);
  assert.partialDeepStrictEqual(result.output.derived_nodes, [{ node_id: 'derived', has_control_variables_port: true, update_available: true }]);
  assert.deepEqual(result.output.consumers.map(c => [c.node_id, c.status, c.source_node_id]),
    [['free', 'free', null], ['target', 'occupied', 'ref']]);
  assert.doesNotMatch(JSON.stringify(result), /demo-value|example\.invalid\/private/);
  assert.doesNotMatch(JSON.stringify(f.journal), /demo-value|example\.invalid\/private|"canvas_label"|"label"/);
});

test('links REST consumers after asynchronous validation moves the target port', async t => {
  for (const [action, target_node_id] of [['link_consumer', 'free'], ['replace_consumer_link', 'target']]) {
    await t.test(action, async () => {
      const { runtime, targetMoved } = scenarioFixture(false, false, { dragTarget: target_node_id });
      const result = await runtime.runStudioOp(op(), { ...scope, action, target_node_id, source_node_id: 'derived' });
      assert.equal(targetMoved(), true, 'native validation moved the target during the drag');
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.source_node_id, 'derived');
      assert.equal(result.output.link_id, 'new-link');
      assert.equal(result.output.package_saved, false);
    });
  }
});

test('force-delete removes only the newly orphaned reference under the native ModelForm mask', async () => {
  const f = scenarioFixture();
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'force_delete', connection_id: connectionId,
    confirm_force_delete: true, cleanup_orphans: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(f.onScenario(), true);
  assert.equal(f.confirmations(), 2);
  assert.deepEqual(result.output.deleted_connection_ids, [connectionId]);
  assert.deepEqual(result.output.removed_orphans, ['ref']);
  assert.partialDeepStrictEqual(result.output.affected_consumers, [{ node_id: 'target', status: 'free' }]);
  assert.equal(result.output.package_saved, false);
});

test('persists a selected derived variable and verifies the previous binding after cancelling a direct switch', async () => {
  const f = scenarioFixture();
  const result = await f.runtime.runStudioOp(op(), { ...scope, node_id: 'derived', action: 'update_derived',
    variable_bindings: { timeout_ms: { mode: 'variable', variable: 'RestTimeout' } } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.variable_bindings.timeout_ms, { mode: 'variable', variable: 'RestTimeout', switch_available: true });
  assert.deepEqual(result.output.available_variables.timeout_ms, ['RestTimeout']);
  const cancelled = await f.runtime.runStudioOp(op(), { ...scope, operation_id: 'cancel-binding', node_id: 'derived', action: 'cancel_derived',
    variable_bindings: { timeout_ms: { mode: 'direct' } } });
  assert.equal(cancelled.status, 'SUCCEEDED', JSON.stringify(cancelled));
  assert.deepEqual(cancelled.output.variable_bindings.timeout_ms, result.output.variable_bindings.timeout_ms);
  assert.equal(f.onScenario(), true);
  assert.equal(f.confirmations(), 1);
});

test('rolls back a derived draft while the wizard LockQueue is busy', async () => {
  const f = scenarioFixture(false, false, { lockOnSwitch: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, node_id: 'derived', action: 'update_derived',
    variable_bindings: { timeout_ms: { mode: 'variable', variable: 'RestTimeout' } } });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.onScenario(), true);
  assert.equal(f.confirmations(), 1);
});

test('masks credential query values and fragments in derived URL receipts', async () => {
  const query = new URLSearchParams(sensitiveQueryNames.map(name => [name, 'fixture']));
  query.append('page', '1');
  query.append('authKey', 'fixture-duplicate');
  const derivedUrl = 'https://example.invalid/items?' + query + '#callback?code=fixture';
  for (const action of ['read_derived', 'update_derived', 'cancel_derived']) {
    const { runtime } = scenarioFixture(false, false, { derivedUrl });
    const result = await runtime.runStudioOp(op(), { ...scope, node_id: 'derived', action });
    assert.equal(result.status, 'SUCCEEDED', action);
    for (const value of [result.output.settings.base_url, result.output.example_url]) {
      const url = new URL(value);
      for (const name of sensitiveQueryNames)
        assert.deepEqual(url.searchParams.getAll(name), ['[redacted]'], action + ': ' + name);
      assert.equal(url.searchParams.get('page'), '1');
      assert.equal(decodeURIComponent(url.hash), '#[redacted]');
    }
  }
});

test('masks REST matrix parameters, authorization schemes and token values in derived receipts', async () => {
  const origin = 'https://example.invalid';
  const base = origin + '/api/:code';
  const fixtureSuffix = 'fixture'.repeat(3);
  const cases = [
    [origin + '/v1;authKey=fixture-val/items', origin + '/'],
    [origin + '/v1;my_key=fixture-val/items', origin + '/'],
    [origin + '/items?q=Bearer%20fixture-bearer&page=1#Bearer%20abc123',
      origin + '/items?q=[redacted]&page=1#[redacted]'],
    [base + '?q=Bearer%20~synthetic-tilde-token#Bearer%20~synthetic-tilde-token', base + '?q=[redacted]#[redacted]'],
    [base + '?q=Basic%20synthetic~value#Bearer%20~synthetic-fragment', base + '?q=[redacted]#[redacted]'],
    [base + '?q=Basic%20synthetic~value#Basic%20~synthetic-fragment', base + '?q=[redacted]#[redacted]'],
    [base + '?code=fixture-code&authKey=fixture-key&q=Bearer%20fixture-bearer&q=plain'
      + '&basic=Basic%20fixture-basic&client=sk-' + fixtureSuffix + '&git=glpat-' + fixtureSuffix
      + '#ghp_' + fixtureSuffix,
    base + '?code=[redacted]&authKey=[redacted]&q=[redacted]&q=plain'
      + '&basic=[redacted]&client=[redacted]&git=[redacted]#[redacted]'],
    [base + ';code=fixture-matrix', origin + '/'],
  ];
  for (const [derivedUrl, expected] of cases) {
    for (const action of ['read_derived', 'update_derived', 'cancel_derived']) {
      const { runtime } = scenarioFixture(false, false, {
        derivedUrl, responseType: 'application/json; sig=fixture-sig; Basic synthetic~value',
      });
      const result = await runtime.runStudioOp(op(), { ...scope, node_id: 'derived', action });
      assert.equal(result.status, 'SUCCEEDED', action);
      assert.equal(result.output.settings.base_url, expected, action);
      assert.equal(result.output.example_url, expected, action);
      assert.equal(result.output.settings.response_content_type, 'application/json; sig=[redacted]; [redacted]', action);
    }
  }
});

test('resolves bounded UTF-8 secret files privately and rejects symlinks before browser dispatch', t => {
  const directory = mkdtempSync(join(tmpdir(), 'rest-scenario-fixture-'));
  const previous = process.env.LOGINOM_REST_SECRETS_DIR;
  process.env.LOGINOM_REST_SECRETS_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.LOGINOM_REST_SECRETS_DIR;
    else process.env.LOGINOM_REST_SECRETS_DIR = previous;
    rmSync(directory, { recursive: true, force: true });
  });
  const synthetic = 'fixture-auth-value';
  writeFileSync(join(directory, 'fixture.txt'), synthetic + '\n');
  writeFileSync(join(directory, 'large.txt'), 'a'.repeat(4097));
  writeFileSync(join(directory, 'invalid.txt'), Buffer.from([0xc3, 0x28]));
  if (process.platform !== 'win32') symlinkSync(join(directory, 'fixture.txt'), join(directory, 'link.txt'));

  const { workspaceContext } = createStudioFixture();
  const operation = file => ({ id: 'secret-fixture', ...op().prepare({ ...scope, action: 'update_derived', node_id: 'derived',
    auth: { mode: 'oauth', token_ref: { file } },
  }, workspaceContext) });
  const badFiles = ['large.txt', 'invalid.txt'];
  if (process.platform !== 'win32') badFiles.push('link.txt');
  for (const file of badFiles)
    assert.throws(() => op().beforeExecute(operation(file)), { code: 'REST_SECRET_REF_UNAVAILABLE' });

  const admitted = operation('fixture.txt');
  const redacted = [];
  op().beforeExecute(admitted, null, { prime: value => redacted.push(value) });
  assert.deepEqual(redacted, [{ secret: synthetic }]);
  assert.doesNotMatch(JSON.stringify(admitted.parameters), /fixture/);
  const code = op().browserCode({ ...admitted.browserTask, operationId: admitted.id, deadline: Date.now() + 5000 });
  assert.doesNotMatch(code, /fixture\.txt/);
  assert.throws(() => op().browserCode({ ...admitted.browserTask, operationId: admitted.id }), { code: 'REST_SECRET_REF_UNAVAILABLE' });
});

test('clearing an existing reference selects and unchecks a second REST source before confirming', async () => {
  const f = scenarioFixture(false, true);
  const cleared = await f.runtime.runStudioOp(op(), { ...scope, node_id: 'ref', action: 'retarget_reference',
    clear_source: true });
  assert.equal(cleared.status, 'SUCCEEDED', JSON.stringify(cleared));
  assert.deepEqual(f.clickedReferences, [f.otherId, f.otherId]);
  assert.equal(cleared.output.connection_id, null);
  assert.equal(cleared.output.output_port, 'Output_Undefined-0');
  const restored = await f.runtime.runStudioOp(op(), { ...scope, operation_id: 'restore-reference', node_id: 'ref',
    action: 'retarget_reference', connection_id: connectionId });
  assert.equal(restored.status, 'SUCCEEDED', JSON.stringify(restored));
  assert.equal(restored.output.connection_id, connectionId);
});

test('confirms closing the reference wizard when its tree lacks the selected REST card', async () => {
  const f = scenarioFixture(false, true, { referenceTargetUnavailable: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, node_id: 'ref', action: 'retarget_reference',
    connection_id: f.otherId });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.clickedReferences, []);
  assert.equal(f.confirmations(), 1);
  assert.equal(f.onScenario(), true);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { mkdtempSync, symlinkSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createActionRuntime } from '../lib/executor.mjs';
import { wizardSurface } from '../lib/studio-ops/connection-rest-scenario-browser.mjs';
import { findStudioOp } from '../lib/studio-ops/registry.mjs';
import { createStudioFixture } from './support/studio-fixture.mjs';
import { formatRestScenarioError, saveRestScenarioCopy, verifyRestVariableLink } from './support/studio-live-rest-scenario.mjs';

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

test('derived REST edits reject URL parameter renames', () => {
  const { workspaceContext } = createStudioFixture();
  for (const action of ['update_derived', 'cancel_derived']) {
    assert.throws(() => op().prepare({ ...scope, action, node_id: 'derived',
      settings: { url_parameters: [{ name: 'new', rename_from: 'old' }] },
    }, workspaceContext), /Invalid REST scenario arguments/, action);
  }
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
  referenceTargetUnavailable = false, paletteOutsideModule = false, animatedPalette = false, noPaletteRow = false,
  accordionCollapsed = 'left', paletteGroupCollapsed = false, missingPaletteCommand = false, restorePaletteBlocked = false,
  addedSource = connectionId, blockedPlacement = false, palettePosition, placementObstacle, immovablePlacement = false,
  unrelatedOrphan = false, deleteWithoutDialog = false, derivedDependencies = false, deletedInputLink,
  dragFailure, reopenedGraph,
  openDelay = 0, setupPending = false, setupPendingAfterOpen = false, doneDelay = 0, lockAfterDone = 0, resetMode, guidInReferenceTree = false,
  blockNodeIdle, nodeIdleReply, missingDerivedBase = false, initialView, evaluateHandleError,
  updateQueueAfterClose, updateQueueDelay = Infinity,
  foreignClose = false, closeConfirmDelay = 0, retainBindingAfterCancel = false, vendorResetOnClose = false,
  refreshExample = false,
  derivedPassword, passwordAfterReset = derivedPassword, passwordAfterCancel, passwordAfterDone,
  urlParameters = [],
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
  const vendorInterface = globals.bg.IBGVendorInfo = {};
  globals.safeCast = (component, type) => component.type === type ? component : null;
  const makeNode = (node, id, label, icon, pairs) => {
    Object.assign(node, { FGuid: id, FLabel: { FRawValue: label }, FIconCls: icon,
      FCell: { geometry: { x: index++ * 100, y: 10, width: 40, height: 40 } } });
    node.FPorts = [{ FCollection: pairs.map(([FType, FSubType], index) => ({
      FGuid: id + '-port-' + index, parent: node, FType, FSubType, FPortIndex: 0, FCell: { parent: node.FCell },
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
  Object.assign(reference.FCell.geometry, placementObstacle);
  const referenceData = { Locked: false, Component: { type: refInterface, Engine: {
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
  const [variableInput, derivedOutput] = derived.FPorts[0].FCollection;
  if (reopenedGraph) {
    for (const node of nodes) for (const group of node.FPorts) for (const port of group.FCollection) delete port.FPortIndex;
    if (reopenedGraph === 'orphaned') {
      reference.FPorts[0].FCollection.pop();
      derived.FPorts[0].FCollection.pop();
      links.shift();
    }
  }
  model.FDiagram = {
    FNodes: { FCollection: nodes }, FLinks: { FCollection: links },
    FmxGraph: { container: canvas, getSelectionCells: () => selectedCells, isCellMovable: () => !immovablePlacement,
      moveCells([cell], dx, dy) {
        if (blockedPlacement) return;
        cell.geometry.x += dx;
        cell.geometry.y += dy;
      } },
    SelectItems: (nodes, links) => { selectedCells = [...nodes, ...links].map(item => item.FCell); },
  };

  const records = [{ data: { Data: { Guid: connectionId }, Title: 'REST https://example.invalid/private',
    ConnectionPath: 'https://example.invalid/private', GeneratedTitle: true, ConnectionStatus: 0, Deletable: false, IconCls: restIcon } }];
  const otherId = 'c0ffee00-1000-4000-8000-000000000002';
  const otherReference = makeNode(new ConnectionReference(), 'ref-b', 'Other reference', restIcon, [[1, 6]]);
  let otherReferenced = otherId;
  otherReference.GetData = () => ({ Component: { type: refInterface, Engine: {
    get ReferencedNode() { return otherReferenced && { Guid: otherReferenced }; },
  } } });
  if (unrelatedOrphan || derivedDependencies) nodes.push(otherReference);
  const otherDerived = makeNode(new InheritedNode(), 'derived-b', 'Other derived', restIcon, [[0, 3], [1, 6]]);
  otherDerived.GetData = () => ({ Vendor: { type: vendorInterface, Guid: otherId }, VendorModified: false });
  if (derivedDependencies) nodes.push(otherDerived);
  let droppedLink;
  if (deletedInputLink) {
    const source = makeNode({}, 'variables', 'Variables', 'variables', [[1, 3]]);
    const [sourcePort] = source.FPorts[0].FCollection;
    const targetPort = deletedInputLink === 'unrelated' ? otherDerived.FPorts[0].FCollection[0] : variableInput;
    droppedLink = { FGuid: 'variables-link', FSourcePort: sourcePort, FTargetPort: targetPort,
      FCell: { source: sourcePort.FCell, target: targetPort.FCell } };
    nodes.push(source);
    links.push(droppedLink);
  }
  if (twoCards) records.push({ data: { Data: { Guid: otherId }, Title: 'Second REST card',
    ConnectionPath: '', GeneratedTitle: false, ConnectionStatus: 0, Deletable: true, IconCls: restIcon } });
  const paletteRecord = { data: { modelNode: { Guid: Promise.resolve(connectionId) } } };
  const layout = { animate: true };
  let groupExpanded = !paletteGroupCollapsed, paletteMenuOpen = false;
  const paletteGroup = {
    data: { text: 'Текущий модуль', loaded: false }, childNodes: [], isExpanded: () => groupExpanded,
    expand() { groupExpanded = true; },
    collapse() {
      assert.equal(layout.animate, false);
      groupExpanded = false;
    },
  };
  const otherPaletteGroup = { data: { text: 'Другой модуль' }, childNodes: [] };
  const paletteRoot = { data: { loaded: false }, childNodes: [paletteGroup, otherPaletteGroup], isExpanded: () => true };
  const accordion = {
    collapsed: accordionCollapsed, getLayout: () => layout, expand() { this.collapsed = false; },
    collapse() {
      assert.equal(layout.animate, false);
      this.collapsed = 'left';
    },
  };
  const vendors = { collapsed: false };
  const section = { collapsed: 'top', expand() {} };
  const vendorHeaderClicks = [];
  let paletteTick = 0, paletteRow, paletteSelection = [];
  if (!restorePaletteBlocked) add(prefix + ';ModelForm;pnlVendorsContainer;p.h;p.t', 'Компоненты', () => {
    assert.equal(paletteMenuOpen, false);
    vendorHeaderClicks.push(layout.animate);
    vendors.collapsed = false;
    section.collapsed = 'top';
    paletteElement.style.display = 'none';
  }, {}, modelRoot);
  add(prefix + ';ModelForm;pnlConnectionsContainer;p.h;p.t', 'Подключения', () => {
    assert.equal(accordion.collapsed, false);
    if (animatedPalette) assert.equal(layout.animate, false);
    vendors.collapsed = 'top';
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
      if (noPaletteRow) return;
      paletteRow = add('palette-rest', '', options => {
        if (options?.button !== 'right') { paletteSelection = [paletteRecord]; return; }
        assert.equal(options?.button, 'right');
        paletteSelection = [paletteRecord];
        const closeMenu = () => {
          paletteMenuOpen = false;
          menu.remove();
        };
        const menu = add('palette-menu', '', null, { hide: closeMenu });
        paletteMenuOpen = true;
        menu.classList.add('x-menu');
        if (missingPaletteCommand) return;
        add('palette-menu;mniAddConnectionInheritedNode', '', () => {
          const added = makeNode(new InheritedNode(), 'derived-new', 'Derived', restIcon, [[0, 3], [1, 6]]);
          added.GetData = () => ({ Vendor: Promise.resolve({ type: vendorInterface, Guid: Promise.resolve(addedSource) }) });
          added.FCell.geometry.x = reference.FCell.geometry.x;
          Object.assign(added.FCell.geometry, palettePosition);
          nodes.push(added);
          closeMenu();
        }, {}, menu);
      }, {}, paletteElement);
      if (animatedPalette) {
        const getRect = paletteRow.getBoundingClientRect.bind(paletteRow);
        let reads = 0;
        paletteRow.getBoundingClientRect = () => {
          if (reads++ < 3) paletteRow.rect.x += 20;
          return getRect();
        };
      }
    },
  };
  const paletteStore = { getRoot: () => paletteRoot, isLoading: () => paletteTick === 2 };
  model.Items = { pnlVendorsAccordeon: accordion, pnlVendorsContainer: vendors, pnlConnectionsContainer: section, pnlConnections: {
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
  const row = add(prefix + ';cardRow', '', () => { selection = records.slice(0, 1); }, null, listRoot);
  listView.ListView = { getNode: () => row, getRecord: () => records[0] };
  add(prefix + ';cnrNaviMode;b.s_module', 'Module A', () => switchTo(module, moduleView), { _node: { data: { node: module } } });
  add(prefix + ';ListView;headercontainer;title_Connections', 'Подключения', () => switchTo(module.FConnectionsNode, listView), null, moduleRoot);
  add(prefix + ';ListView;headercontainer;title_Scenario', 'Scenario', () => switchTo(workflow, model), null, moduleRoot);

  let finishCloseConfirm;
  const dialog = (title, message, yesCaption, confirm, masked = null, hideDelay = 0) => {
    masked?.classList.add('bg-mask-message');
    const root = addElement(document.body, 'div', { className: 'x-window' });
    root.rect = { x: 0, y: 0, width: 1280, height: 800 };
    const close = () => {
      root.remove();
      masked?.classList.remove('bg-mask-message');
    };
    globals.Ext.Msg = { el: { dom: root }, cfg: { title, message } };
    add('msgbox;tlb;yes', yesCaption, () => {
      confirmations++;
      confirm();
      if (hideDelay) finishCloseConfirm = { at: clock + hideDelay, run: close };
      else close();
    }, {}, root);
    add('msgbox;tlb;no', 'Нет', close, {}, root);
  };
  add(prefix + ';ConnectionsViewWizard;tbrActions;btnDeleteConnection', '', () => {
    const remove = () => {
      records.shift();
      referenced = null;
      out.FSubType = 0;
      if (derivedDependencies) derivedOutput.FSubType = 0;
      if (droppedLink) {
        links.splice(links.indexOf(droppedLink), 1);
        if (deletedInputLink !== 'retained-port') derived.FPorts[0].FCollection.shift();
      }
      if (unrelatedOrphan) {
        otherReferenced = null;
        otherReference.FPorts[0].FCollection[0].FSubType = 0;
      }
    };
    if (deleteWithoutDialog) remove();
    else dialog('Удаление подключения', 'Действительно удалить подключение ' + records[0].data.Title + '?', 'Удалить', remove);
  }, {}, listRoot);
  add(prefix + ';ModelForm;btnRemoveSelected', '', () => {
    dialog('Подтвердить', 'Удалить выделенный узел?', 'Да', () => {
      assert.deepEqual(selectedCells, [reference.FCell]);
      nodes.splice(nodes.indexOf(reference), 1);
      links.splice(links.indexOf(link), 1);
    }, modelRoot);
  }, {});
  let savedBinding = { mode: 'direct', variable: null }, releaseLocks, lateDialog, lateUpdate;
  const nodeCommands = [];
  let savedPassword = derivedPassword;
  let clearOpeningMask, finishDone;
  let refreshAt, exampleURL = derivedUrl;
  const modelQueue = { IsEmpty: true };
  const queues = model.FView[Symbol('LockQueues')] = { [Symbol('ModelFormQueue')]: modelQueue };
  const updateQueue = updateQueueAfterClose && { IsEmpty: true };
  let releaseUpdateQueue = Infinity;
  if (updateQueue) queues[Symbol('UpdateManagerQueue')] = updateQueue;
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
    const leave = () => {
      if (vendorResetOnClose) data.VendorModified = false;
      if (updateQueue) {
        Object.assign(updateQueue, updateQueueAfterClose);
        releaseUpdateQueue = clock + updateQueueDelay;
      }
      root.remove();
      switchTo(workflow, model);
    };
    add(form, '', null, {}, root);
    const field = (name, value) => add(form + ';' + name + ';ValueControl', '', null, { getValue: () => value }, root);
    for (const [name, value] of Object.entries({ pedURL: derivedUrl, pedVerb: 0, pedFieldType: 0,
      pedRequestContentType: 'application/json', pedResponseContentType: responseType, pedTimeOut: 1, pedIgnoreCertificateErrors: false }))
      field(name, value);
    add(form + ';txtExampleURL', '', null, { getValue: () => exampleURL }, root);
    if (refreshExample && exampleURL === derivedUrl) {
      const refresh = add(form + ';btnExampleURLRefresh', '', () => { refreshAt = clock + 250; }, {}, root);
      const tick = handlers.get(refresh);
      handlers.set(refresh, () => { tick(); refreshButton = refresh; });
    }
    const paramRows = urlParameters.map(({ name }) => ({ get: key => ({ n: name, t: 5 })[key] }));
    add(form + ';grdParams', '', null, { getStore: () => makeStore(paramRows), getColumnManager: () => ({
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
      const field = (name, value) =>
        add(tid + ';AuthenticationForm;' + name + ';ValueControl', '', null, { getValue: () => value }, modal);
      field('pedAuthMode', savedPassword === undefined ? 0 : 2);
      if (savedPassword !== undefined) field('pedPassword', savedPassword);
      add(tid + ';btnCancel', 'Отмена', () => modal.remove(), {}, modal);
    };
    add(form + ';txtAuth;trg_triggerAuthSettings', '', auth, {}, root);
    add(base + ';btnClose', 'Закрыть', () => {
      if (foreignClose) {
        dialog('Подтвердить', 'Постороннее сообщение: Вы действительно хотите закрыть мастер настройки?', 'Да', leave, root);
        return;
      }
      if (JSON.stringify(draft) === JSON.stringify(savedBinding)) leave();
      else dialog('Подтвердить', 'Вы действительно хотите закрыть мастер настройки?', 'Да', () => {
        if (retainBindingAfterCancel) savedBinding = draft;
        savedPassword = passwordAfterCancel ?? savedPassword;
        leave();
      }, root, closeConfirmDelay);
    }, {}, root);
    add(base + ';btnDone', 'Готово', () => {
      savedBinding = draft;
      savedPassword = passwordAfterDone ?? savedPassword;
      const finish = () => {
        if (lockAfterDone) {
          data.Locked = derived.FLocked = true;
          modelQueue.IsEmpty = false;
          releaseLocks = clock + lockAfterDone;
        }
        leave();
      };
      if (doneDelay) finishDone = { at: clock + doneDelay, run: finish };
      else finish();
    }, {}, root);
    if (openDelay) {
      const mask = add(base + ';loading', '', null, {}, root);
      mask.classList.add('x-mask-msg');
      clearOpeningMask = { at: clock + openDelay, run: () => mask.remove() };
    }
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
      data: { ...(guidInReferenceTree ? { guid: Guid } : { modelNode: { Guid: Promise.resolve(Guid) } }),
        checked: referenced === Guid }, parentNode: group,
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
        const guid = record.data.guid ?? await record.data.modelNode.Guid;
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
      if (target || wizardChanges.includes(otherId)) referenced = target?.data.guid ?? await (target?.data.modelNode.Guid ?? null);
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

  const derivedData = { VendorModified: Promise.resolve(derivedPassword === undefined), Locked: false,
    ...(derivedDependencies && { Vendor: { type: vendorInterface, Guid: connectionId } }) };
  derived.GetData = () => derivedData;
  model.GetOneSelectedNode = () => nodes.find(node => selectedCells.includes(node.FCell));
  model.FNodeContextMenu = { getComponent: name => ({
    scope: model,
    handler() {
      nodeCommands.push(name);
      if (name === 'mniSetupNode') {
        if (setupPending) return new Promise(() => {});
        if (derivedData.Locked || derived.FLocked || !modelQueue.IsEmpty) return;
        if (missingDerivedBase) {
          const root = addElement(document.body, 'div', { className: 'x-window x-message-box',
            text: 'У узла "Diag A" не задан компонент' });
          root.rect = { x: 0, y: 0, width: 1280, height: 800 };
          globals.bg.ext.errormessage = { ErrorMsg: { FInstance: { FMessageBox: {
            el: { dom: root }, cfg: { message: 'При переходе на &quot;↶Diag A.Настройка&quot; возникла ошибка.' },
          } } } };
          add('msgbox;tlb;ok', 'OK', () => { confirmations++; root.remove(); }, {}, root);
          return;
        }
        if (model.GetOneSelectedNode(false) === reference) openReference();
        else openDerived();
        if (setupPendingAfterOpen) return new Promise(() => {});
      }
      if (name === 'mniResetConfiguration' && ['late', 'foreign'].includes(resetMode)) lateDialog = clock + 250;
      if (name === 'mniUpdateConfiguration' && resetMode === 'pending-update') {
        lateUpdate = clock + 250;
        return new Promise(() => {});
      }
      if (name === 'mniUpdateConfiguration' && resetMode === 'stalled-update') return new Promise(() => {});
    },
  }) };
  switchTo(workflow, model);
  const settleInitialView = clock + 160;
  if (initialView === 'wizard') {
    class WizardModelComponentForm {}
    switchTo({ ParentNode: { ParentNode: workflow } }, new WizardModelComponentForm());
  }
  if (initialView === 'null' || initialView === 'stuck') switchTo(workflow, null);
  if (initialView === 'submodel') model.FDiagram.FIsSubmodel = true;
  if (initialView === 'foreignCanvas') model.FDiagram.FmxGraph.container = modelRoot;
  if (initialView === 'foreignTab') {
    const workspace = globals.bg.app.Application.FInstance.FMainForm.Items.Workspace;
    workspace.getActiveTab = () => ({ Controller: controller, tab: { el: { dom: moduleRoot } } });
  }
  Object.assign(globals, { Date: { now: () => clock }, URL, URLSearchParams });
  let finishValidation, targetMoved = false, releases = 0, refreshButton;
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
        if (dragFailure === 'move' || dragFailure === 'move-changed') {
          if (dragFailure === 'move-changed') links.splice(0, 1);
          throw Error('move failed');
        }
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
        if (dragFailure === 'down') throw Error('down failed');
      },
      up() {
        releases++;
        if (dragFailure === 'up') throw Error('up failed');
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
      if (evaluateHandleError) throw evaluateHandleError;
      const dispatch = runInNewContext(code, globals);
      return {
        async evaluate(fn, args) {
          const value = await fn(dispatch, args);
          if (args[0] === 'wizSubmitted' && value === 'closed') {
            if (blockNodeIdle === 'data' || blockNodeIdle === 'data-then-node') derivedData.Locked = true;
            if (blockNodeIdle === 'data-then-node') derived.FLocked = true;
            if (blockNodeIdle === 'queue') modelQueue.IsEmpty = false;
            if (blockNodeIdle === 'where') switchTo(module, moduleView);
          }
          if (args[0] === 'wizAfterClose' && value === 'closed') {
            const className = { dialog: 'x-window', menu: 'x-menu', mask: 'x-mask-msg' }[blockNodeIdle];
            if (className) addElement(document.body, 'div', { className, text: 'fixture overlay detail' });
          }
          if (args[0] === 'wizNodeIdle' && blockNodeIdle === 'data-then-node') derivedData.Locked = false;
          if (args[0] === 'wizNodeIdle' && nodeIdleReply !== undefined) return nodeIdleReply;
          return structuredClone(value);
        },
        async dispose() {},
      };
    },
    waitForTimeout(ms) {
      clock += ms;
      if (['wizard', 'null'].includes(initialView) && clock >= settleInitialView) {
        switchTo(workflow, model);
        initialView = undefined;
      }
      if (clearOpeningMask && clock >= clearOpeningMask.at) {
        clearOpeningMask.run();
        clearOpeningMask = undefined;
      }
      if (finishDone && clock >= finishDone.at) {
        finishDone.run();
        finishDone = undefined;
      }
      if (finishCloseConfirm && clock >= finishCloseConfirm.at) {
        finishCloseConfirm.run();
        finishCloseConfirm = undefined;
      }
      if (refreshAt && clock >= refreshAt) {
        exampleURL += '?refreshed=true';
        refreshButton.remove();
        refreshAt = undefined;
      }
      if (releaseLocks && clock >= releaseLocks) {
        derivedData.Locked = derived.FLocked = false;
        modelQueue.FLast = true;
        modelQueue.IsEmpty = true;
        releaseLocks = undefined;
      } else if (modelQueue.FLast) modelQueue.FLast = null;
      if (clock >= releaseUpdateQueue) {
        updateQueue.IsEmpty = true;
        updateQueue.FLast = null;
        releaseUpdateQueue = Infinity;
      }
      if (lateDialog && clock >= lateDialog) {
        lateDialog = undefined;
        const text = resetMode === 'foreign' ? 'Постороннее сообщение' : 'Восстановить исходную конфигурацию узла?';
        dialog('Подтвердить', text, 'Да', () => {
          derivedData.VendorModified = false;
          savedPassword = passwordAfterReset;
        });
      }
      if (lateUpdate && clock >= lateUpdate) {
        lateUpdate = undefined;
        derivedData.VendorModified = false;
      }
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
  return { runtime, journal, clickedReferences, otherId, layout, accordion, vendors, section, vendorHeaderClicks,
    paletteGroup, menuOpen: () => paletteMenuOpen,
    confirmations: () => confirmations, nodeCommands, setupCalls: () => nodeCommands.filter(name => name === 'mniSetupNode').length,
    now: () => clock, addedGeometry: () => nodes.find(node => node.FGuid === 'derived-new')?.FCell.geometry,
    onScenario: () => controller.Node.data.node === workflow, targetMoved: () => targetMoved, releases: () => releases };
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

test('restores the Components section before re-enabling animation after add_derived', async () => {
  const f = scenarioFixture(false, false, { accordionCollapsed: false, animatedPalette: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'add_derived', connection_id: connectionId });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(f.vendorHeaderClicks, [false]);
  assert.equal(f.vendors.collapsed, false);
  assert.equal(f.section.collapsed, 'top');
  assert.equal(f.layout.animate, true);
});

test('collapses the accordion and current module again when they started collapsed', async () => {
  const f = scenarioFixture(false, false, { paletteGroupCollapsed: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'add_derived', connection_id: connectionId });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(f.accordion.collapsed, 'left');
  assert.equal(f.paletteGroup.isExpanded(), false);
  assert.equal(f.layout.animate, true);
});

test('dismisses the palette menu and restores Components after a command timeout', async () => {
  const f = scenarioFixture(false, false, { accordionCollapsed: false, missingPaletteCommand: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'add_derived', connection_id: connectionId });
  assert.partialDeepStrictEqual(result, { status: 'NOT_APPLIED', cleanup_complete: true,
    error: { code: 'REST_TIMEOUT_PALETTE_MENU' } });
  assert.equal(f.menuOpen(), false);
  assert.deepEqual(f.vendorHeaderClicks, [false]);
  assert.equal(f.vendors.collapsed, false);
  assert.equal(f.layout.animate, true);
});

test('reports incomplete cleanup when the Components header cannot be restored', async () => {
  for (const missingPaletteCommand of [false, true]) {
    const f = scenarioFixture(false, false, { accordionCollapsed: false, missingPaletteCommand, restorePaletteBlocked: true });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'add_derived', connection_id: connectionId });
    assert.partialDeepStrictEqual(result, { status: 'AMBIGUOUS', cleanup_complete: false,
      error: { code: missingPaletteCommand ? 'REST_TIMEOUT_PALETTE_MENU' : 'REST_PALETTE_RESTORE_UNCONFIRMED' } });
    assert.equal(f.menuOpen(), false);
    assert.equal(f.layout.animate, true);
  }
});

test('stabilizes palette geometry and restores accordion animation on success and timeout', async () => {
  for (const noPaletteRow of [false, true]) {
    const f = scenarioFixture(false, false, { animatedPalette: true, noPaletteRow });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'add_derived', connection_id: connectionId });
    assert.equal(result.status, noPaletteRow ? 'NOT_APPLIED' : 'SUCCEEDED', JSON.stringify(result));
    if (noPaletteRow) assert.equal(result.error.code, 'REST_TIMEOUT_PALETTE_ROW');
    assert.equal(f.layout.animate, true);
  }
});

test('requires the native derived source GUID and verifies that placement took effect', async () => {
  for (const [options, code] of [
    [{}, undefined], [{ addedSource: null }, 'REST_TIMEOUT_ADDED'],
    [{ addedSource: 'c0ffee00-1000-4000-8000-000000000002' }, 'REST_TIMEOUT_ADDED'],
    [{ blockedPlacement: true }, 'REST_NODE_POSITION_UNAVAILABLE'],
  ]) {
    const f = scenarioFixture(false, false, options);
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'add_derived', connection_id: connectionId });
    assert.equal(result.status, code ? 'AMBIGUOUS' : 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.error?.code, code);
  }
});

test('places new REST nodes inside both coordinate bounds and searches past the right edge', async t => {
  for (const [name, palettePosition, placementObstacle, immovablePlacement, expected] of [
    ['low x', { x: 63, y: 256 }, undefined, false, { y: 256 }],
    ['high x', { x: 10001, y: 256 }, undefined, false, { y: 256 }],
    ['low y', { x: 640, y: 63 }, undefined, false, { y: 64 }],
    ['high y', { x: 640, y: 10001 }, undefined, false, { y: 10000 }],
    ['next free row', { x: 9992, y: 96 }, { x: 64, y: 96, width: 9936 }, false, { x: 64, y: 152 }],
    ['covered grid', { x: 9992, y: 96 }, { x: 64, y: 64, width: 10000, height: 10000 }, false, null],
    ['immovable cell', { x: 100, y: 10 }, undefined, true, null],
  ]) await t.test(name, async () => {
    const f = scenarioFixture(false, false, { palettePosition, placementObstacle, immovablePlacement });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'add_derived', connection_id: connectionId });
    assert.equal(result.status, expected ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result));
    if (!expected) {
      assert.equal(result.error.code, 'REST_NODE_POSITION_UNAVAILABLE');
      return;
    }
    const placed = f.addedGeometry();
    assert.partialDeepStrictEqual(placed, expected);
    for (const coordinate of [placed.x, placed.y]) {
      assert.ok(coordinate >= 64 && coordinate <= 10000, String(coordinate));
      assert.equal(coordinate % 8, 0);
    }
  });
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

test('reads persisted REST port and link identities after reopening, including a truly orphaned graph', async t => {
  await t.test('connected ports and links with no native port index', async () => {
    const f = scenarioFixture(true, false, { reopenedGraph: 'connected' });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'inspect_scenario' });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.partialDeepStrictEqual(result.output.references, [{ node_id: 'ref', orphaned: false,
      output_port: 'Output_Connection-0',
      consumers: [{ target_node_id: 'target', target_port_id: 'Input_Connection-0', link_id: 'link' }] }]);
    assert.partialDeepStrictEqual(result.output.derived_nodes, [{ node_id: 'derived', orphaned: false,
      output_port: 'Output_Connection-0', has_control_variables_port: true }]);
    assert.deepEqual(result.output.consumers.map(c => [c.node_id, c.status, c.source_node_id]),
      [['free', 'free', null], ['target', 'occupied', 'ref']]);
  });
  await t.test('absent output ports and link', async () => {
    const f = scenarioFixture(true, false, { reopenedGraph: 'orphaned' });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'inspect_scenario' });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.partialDeepStrictEqual(result.output.references, [{ node_id: 'ref', orphaned: true,
      output_port: null, consumers: [] }]);
    assert.partialDeepStrictEqual(result.output.derived_nodes, [{ node_id: 'derived', orphaned: true,
      output_port: null, has_control_variables_port: true }]);
    assert.deepEqual(result.output.consumers.map(c => [c.node_id, c.status, c.source_node_id]),
      [['free', 'free', null], ['target', 'free', null]]);
  });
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

test('attempts mouse release after drag failures and requires a settled, unchanged cancellation', async () => {
  for (const dragFailure of ['down', 'move', 'move-changed', 'up']) {
    const f = scenarioFixture(false, false, { dragTarget: 'free', dragFailure });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'link_consumer',
      source_node_id: 'derived', target_node_id: 'free' });
    assert.equal(f.releases(), 1, dragFailure);
    const unchanged = ['down', 'move'].includes(dragFailure);
    assert.equal(result.cleanup_complete, unchanged, dragFailure);
    assert.equal(result.status, unchanged ? 'NOT_APPLIED' : 'AMBIGUOUS', dragFailure);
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

test('force-delete detects silent deletion and never cleans up an unrelated orphan', async () => {
  for (const options of [{ unrelatedOrphan: true }, { deleteWithoutDialog: true }]) {
    const f = scenarioFixture(false, false, options);
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'force_delete',
      connection_id: connectionId, confirm_force_delete: true, cleanup_orphans: true });
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.equal(result.error.code, options.unrelatedOrphan ? 'REST_UNEXPECTED_GRAPH_DELTA' : 'REST_DELETE_EFFECT_OBSERVED');
    assert.equal(result.cleanup_complete, false);
    assert.equal(f.confirmations(), Number(Boolean(options.unrelatedOrphan)));
  }
  const f = scenarioFixture(false, true, { derivedDependencies: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'force_delete',
    connection_id: connectionId, confirm_force_delete: true, cleanup_orphans: true });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.orphaned_derived_nodes.map(node => node.node_id), ['derived']);
  assert.deepEqual(result.output.removed_orphans, ['ref']);
  const after = await f.runtime.runStudioOp(op(), { ...scope, operation_id: 'inspect-after', action: 'inspect_scenario' });
  assert.partialDeepStrictEqual(after.output, { references: [{ node_id: 'ref-b', orphaned: false }],
    derived_nodes: [{ node_id: 'derived', orphaned: true }, { node_id: 'derived-b', orphaned: false }] });
});

test('force-delete permits losing an incoming link only when its orphaned derived input disappears', async () => {
  for (const deletedInputLink of ['removed-port', 'retained-port', 'unrelated']) {
    const f = scenarioFixture(false, true, { derivedDependencies: true, deletedInputLink });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'force_delete',
      connection_id: connectionId, confirm_force_delete: true, cleanup_orphans: true });
    if (deletedInputLink === 'removed-port') {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.cleanup_complete, true);
      assert.partialDeepStrictEqual(result.output, {
        deleted_connection_ids: [connectionId], removed_orphans: ['ref'], package_saved: false,
        orphaned_derived_nodes: [{ node_id: 'derived', orphaned: true, has_control_variables_port: false }],
        affected_consumers: [{ node_id: 'target', status: 'free' }],
      });
    } else {
      assert.equal(result.status, 'AMBIGUOUS', deletedInputLink);
      assert.equal(result.error.code, 'REST_UNEXPECTED_GRAPH_DELTA');
      assert.equal(result.cleanup_complete, false);
    }
    assert.equal(f.confirmations(), deletedInputLink === 'removed-port' ? 2 : 1);
  }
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

test('reports an ambiguous effect when a variable binding survives derived cancellation', async () => {
  const f = scenarioFixture(false, false, { retainBindingAfterCancel: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, node_id: 'derived', action: 'cancel_derived',
    variable_bindings: { timeout_ms: { mode: 'variable', variable: 'RestTimeout' } } });
  assert.partialDeepStrictEqual(result, {
    status: 'AMBIGUOUS',
    effect_possible: true,
    cleanup_complete: false,
    error: { code: 'REST_DERIVED_SETTINGS_UNVERIFIED' },
  });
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

test('dismisses the missing REST base error when the detail is only in the dialog DOM', async () => {
  const f = scenarioFixture(false, false, { missingDerivedBase: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, node_id: 'derived', action: 'read_derived' });
  assert.partialDeepStrictEqual(result, {
    status: 'NOT_APPLIED', cleanup_complete: true, error: { code: 'REST_DERIVED_BASE_MISSING' },
  });
  assert.equal(f.confirmations(), 1);
});

test('waits briefly for the prepared root scenario to return before opening a wizard', async t => {
  for (const initialView of ['wizard', 'null', 'stuck', 'submodel', 'foreignCanvas', 'foreignTab'])
    await t.test(initialView, async () => {
      const f = scenarioFixture(false, false, { initialView });
      const started = f.now();
      const result = await f.runtime.runStudioOp(op(), { ...scope, node_id: 'derived', action: 'read_derived' });
      if (initialView === 'wizard' || initialView === 'null') {
        assert.partialDeepStrictEqual(result, { status: 'SUCCEEDED', cleanup_complete: true });
        assert.equal(f.setupCalls(), 1);
        assert.ok(f.now() - started >= 160);
        return;
      }
      assert.partialDeepStrictEqual(result, {
        status: 'NOT_APPLIED', cleanup_complete: true, error: { code: 'REST_ROOT_SCENARIO_REQUIRED' },
      });
      assert.equal(f.setupCalls(), 0);
      assert.ok(f.now() - started <= 1000);
    });
});

test('refuses to open a wizard when Playwright reports a changed workflow or missing session', async t => {
  for (const message of ['The active Studio workflow changed', 'The original Studio session is unavailable']) {
    await t.test(message, async () => {
      const evaluateHandleError = new Error('page.evaluateHandle: Error: ' + message);
      const f = scenarioFixture(false, false, { evaluateHandleError });
      const result = await f.runtime.runStudioOp(op(), { ...scope, node_id: 'derived', action: 'read_derived' });
      assert.partialDeepStrictEqual(result, {
        status: 'NOT_APPLIED', effect_possible: false, cleanup_complete: true,
        error: { code: 'REST_ROOT_SCENARIO_REQUIRED' },
      });
      assert.equal(f.setupCalls(), 0);
    });
  }
});

test('waits for node and ModelFormQueue locks before reopening a submitted wizard', async () => {
  const f = scenarioFixture(false, false, { lockAfterDone: 250 });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived', node_id: 'derived',
    variable_bindings: { timeout_ms: { mode: 'variable', variable: 'RestTimeout' } } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(f.setupCalls(), 2);
});

test('waits for UpdateManagerQueue after closing the derived wizard', async t => {
  const params = { ...scope, node_id: 'derived', action: 'read_derived' };
  for (const [flag, updateQueueAfterClose] of [['IsEmpty', { IsEmpty: false }], ['FLast', { FLast: Promise.resolve() }]]) {
    await t.test(flag + ' stays busy', async () => {
      const f = scenarioFixture(false, false, { updateQueueAfterClose });
      const result = await f.runtime.runStudioOp(op(), params);
      const code = 'REST_TIMEOUT_WIZ_NODE_IDLE_UPDATE_MANAGER_QUEUE';
      assert.partialDeepStrictEqual(result, {
        status: 'NOT_APPLIED', effect_possible: false, cleanup_complete: true, error: { code, message: code },
      });
    });
    await t.test(flag + ' clears', async () => {
      const updateQueueDelay = 250;
      const f = scenarioFixture(false, false, { updateQueueAfterClose, updateQueueDelay });
      const started = f.now();
      const result = await f.runtime.runStudioOp(op(), params);
      assert.partialDeepStrictEqual(result, { status: 'SUCCEEDED', cleanup_complete: true });
      assert.ok(f.now() - started >= updateQueueDelay);
    });
  }
  await t.test('queue symbol absent', async () => {
    const f = scenarioFixture();
    const result = await f.runtime.runStudioOp(op(), params);
    assert.partialDeepStrictEqual(result, { status: 'SUCCEEDED', cleanup_complete: true });
  });
});

test('waits for the owned close dialog to hide before reopening the wizard with setup still pending', async () => {
  const f = scenarioFixture(false, false, { setupPendingAfterOpen: true, closeConfirmDelay: 250 });
  const started = f.now();
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'cancel_derived', node_id: 'derived',
    variable_bindings: { timeout_ms: { mode: 'variable', variable: 'RestTimeout' } } });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.equal(result.output.variable_bindings.timeout_ms.mode, 'direct');
  assert.equal(f.setupCalls(), 2);
  assert.equal(f.confirmations(), 1);
  assert.equal(f.onScenario(), true);
  assert.ok(f.now() - started >= 250);
});

test('allows more than 4.5s for the owned wizard to open and settle after Done', async t => {
  for (const [phase, options] of [
    ['wizard opening mask', { openDelay: 5200 }],
    ['Done transition', { doneDelay: 5200 }],
    ['node and ModelFormQueue locks', { lockAfterDone: 5200 }],
  ]) await t.test(phase, async () => {
    const f = scenarioFixture(false, false, options);
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived', node_id: 'derived',
      variable_bindings: { timeout_ms: { mode: 'variable', variable: 'RestTimeout' } } });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.cleanup_complete, true);
    assert.equal(result.output.variable_bindings.timeout_ms.variable, 'RestTimeout');
    assert.equal(f.setupCalls(), 2);
    assert.equal(f.onScenario(), true);
  });
});

test('reports incomplete cleanup when wizard setup is still pending after the opening timeout', async () => {
  const f = scenarioFixture(false, false, { setupPending: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'read_derived', node_id: 'derived' });
  assert.equal(f.setupCalls(), 1);
  assert.equal(f.onScenario(), true);
  assert.partialDeepStrictEqual(result, {
    status: 'AMBIGUOUS', cleanup_complete: false, error: { code: 'REST_TIMEOUT_WIZARD', message: 'REST_TIMEOUT_WIZARD' },
  });
});

test('dismisses the owned wizard once its mask clears during recovery while setup is still pending', async () => {
  const f = scenarioFixture(false, false, {
    setupPendingAfterOpen: true, openDelay: op().action.timeout_ms - 6500,
  });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'read_derived', node_id: 'derived' });
  assert.equal(f.onScenario(), true);
  assert.equal(f.setupCalls(), 1);
  assert.partialDeepStrictEqual(result, {
    status: 'AMBIGUOUS', cleanup_complete: false, error: { code: 'REST_TIMEOUT_WIZARD' },
  });
});

test('preserves the cleanup reserve when a submitted wizard remains locked', async () => {
  const f = scenarioFixture(false, false, { lockAfterDone: 54_000 });
  const started = f.now();
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived', node_id: 'derived' });
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.equal(f.setupCalls(), 1);
  assert.equal(f.now() - started, op().action.timeout_ms - 7000);
});

test('reports only static wizard node idle blockers after submission', async t => {
  for (const [blocker, code] of [
    ['data', 'REST_TIMEOUT_WIZ_NODE_IDLE_DATA_LOCKED'],
    ['data-then-node', 'REST_TIMEOUT_WIZ_NODE_IDLE_NODE_LOCKED'],
    ['queue', 'REST_TIMEOUT_WIZ_NODE_IDLE_MODEL_FORM_QUEUE'],
    ['where', 'REST_TIMEOUT_WIZ_NODE_IDLE_WHERE'],
  ]) await t.test(blocker, async () => {
    const f = scenarioFixture(false, false, { blockNodeIdle: blocker });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived', node_id: 'derived' });
    assert.partialDeepStrictEqual(result, {
      status: 'AMBIGUOUS', effect_possible: true, cleanup_complete: false, error: { code, message: code },
    });
  });
  for (const reply of [null, 'REST_TIMEOUT_WIZ_NODE_IDLE_DATA_LOCKED fixture detail']) {
    await t.test(reply === null ? 'missing blocker' : 'unrecognized reply', async () => {
      const f = scenarioFixture(false, false, { nodeIdleReply: reply });
      const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived', node_id: 'derived' });
      const code = 'REST_TIMEOUT_WIZ_NODE_IDLE';
      assert.partialDeepStrictEqual(result, {
        status: 'AMBIGUOUS', effect_possible: true, cleanup_complete: false, error: { code, message: code },
      });
      assert.doesNotMatch(JSON.stringify({ result, journal: f.journal }), /fixture detail/);
    });
  }
});

test('reports the blocking overlay type after the wizard closes without exposing its text', async t => {
  for (const kind of ['dialog', 'menu', 'mask']) await t.test(kind, async () => {
    const f = scenarioFixture(false, false, { blockNodeIdle: kind });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'read_derived', node_id: 'derived' });
    assert.doesNotMatch(JSON.stringify({ result, journal: f.journal }), /fixture overlay detail/);
    const code = 'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY_' + kind.toUpperCase();
    assert.match(result.error?.code ?? '', /^REST_[A-Z_]+$/);
    assert.ok(result.error.code.length <= 64);
    assert.partialDeepStrictEqual(result, {
      status: 'AMBIGUOUS', cleanup_complete: false, error: { code, message: code },
    });
  });
  await t.test('generic fallback with no classified elements', async () => {
    const surface = runInNewContext(`(${wizardSurface})`, { bg: {} });
    const blocker = await surface({
      phase: 'wizNodeIdle', where: 'scenario', wizardNode: {},
      ui: { classifyOverlays: () => ({ hasBlockingOverlay: true, foreignDialogs: [], menus: [], blockingMasks: [] }) },
    });
    assert.equal(blocker, 'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY');
  });
});

test('distinguishes a pending wizard command on an idle scenario', async () => {
  const surface = runInNewContext(`(${wizardSurface})`, { bg: {} });
  const where = 'scenario';
  const nodeCommand = { pending: true };
  const env = {
    phase: 'wizNodeIdle', where, nodeCommand,
    wizardNode: { GetData: () => ({ Locked: false }) },
    ui: { classifyOverlays: () => ({ hasBlockingOverlay: false }) },
    guard: () => ({ where }),
    nodeIdleBlocker: async () => null,
  };
  assert.equal(await surface(env), 'REST_TIMEOUT_WIZ_NODE_IDLE_COMMAND_PENDING');
  nodeCommand.wizardObserved = true;
  assert.equal(await surface(env), true);
});

test('requires a verified reset or update and waits for delayed reset confirmation', async () => {
  for (const [action, resetMode, success] of [
    ['restore_derived', 'empty', false], ['update_derived_from_base', 'empty', false], ['restore_derived', 'late', true],
  ]) {
    const f = scenarioFixture(false, false, { resetMode });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action, node_id: 'derived' });
    assert.equal(result.status, success ? 'SUCCEEDED' : 'AMBIGUOUS', JSON.stringify(result));
    if (!success) assert.equal(result.error.code, 'REST_DERIVED_CONFIGURATION_UNVERIFIED');
    assert.equal(f.confirmations(), Number(success));
  }
});

test('reopens the wizard after a base update is confirmed by Studio while its command promise is pending', async () => {
  const f = scenarioFixture(false, false, { setupPendingAfterOpen: true, resetMode: 'pending-update', vendorResetOnClose: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived_from_base', node_id: 'derived' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.nodeCommands, ['mniUpdateConfiguration', 'mniSetupNode']);
  assert.equal(f.onScenario(), true);
});

test('refuses a base update without opening the wizard when there is no update available', async () => {
  const f = scenarioFixture(false, false, { derivedPassword: 'fixture value' });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived_from_base', node_id: 'derived' });
  assert.partialDeepStrictEqual(result, {
    status: 'NOT_APPLIED', effect_possible: false, cleanup_complete: true, error: { code: 'REST_DERIVED_UPDATE_UNAVAILABLE' },
  });
  assert.deepEqual(f.nodeCommands, []);
});

test('a base update must clear VendorModified before the verification wizard closes', async () => {
  const f = scenarioFixture(false, false, { vendorResetOnClose: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived_from_base', node_id: 'derived' });
  assert.partialDeepStrictEqual(result, {
    status: 'AMBIGUOUS', effect_possible: true, cleanup_complete: false, error: { code: 'REST_DERIVED_CONFIGURATION_UNVERIFIED' },
  });
  assert.deepEqual(f.nodeCommands, ['mniUpdateConfiguration', 'mniSetupNode']);
  assert.equal(f.onScenario(), true);
});

test('preserves the command timeout when the pending base update has no effect to verify', async () => {
  const f = scenarioFixture(false, false, { resetMode: 'stalled-update' });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived_from_base', node_id: 'derived' });
  assert.partialDeepStrictEqual(result, {
    status: 'AMBIGUOUS', cleanup_complete: false, error: { code: 'REST_TIMEOUT_COMMAND_SETTLED' },
  });
  assert.deepEqual(f.nodeCommands, ['mniUpdateConfiguration']);
});

test('verifies persisted secret-only changes in derived restore and cancel', async t => {
  const derivedPassword = 'derived fixture value';
  const basePassword = 'base fixture value';
  const assertPrivate = (result, journal) => {
    const observed = JSON.stringify({ result, journal });
    for (const value of [derivedPassword, basePassword, 'secretVersion']) {
      assert.equal(observed.includes(value), false, 'Private wizard data appeared in the receipt or journal');
    }
  };
  await t.test('verifies a password-only restore with no base update pending', async () => {
    const f = scenarioFixture(false, false, { resetMode: 'late', derivedPassword, passwordAfterReset: basePassword });
    const before = await f.runtime.runStudioOp(op(), { ...scope, operation_id: 'before-restore', action: 'inspect_scenario' });
    assert.equal(before.output.derived_nodes.find(node => node.node_id === 'derived').update_available, false);
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'restore_derived', node_id: 'derived' });
    assertPrivate(result, f.journal);
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(f.confirmations(), 1);
  });
  await t.test('requires a persisted delta even after reset confirmation', async () => {
    const f = scenarioFixture(false, false, { resetMode: 'late', derivedPassword });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'restore_derived', node_id: 'derived' });
    assertPrivate(result, f.journal);
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'REST_DERIVED_CONFIGURATION_UNVERIFIED');
    assert.equal(f.confirmations(), 1);
  });
  await t.test('reports unexpected password drift after cancelling a draft', async () => {
    const f = scenarioFixture(false, false, { derivedPassword, passwordAfterCancel: basePassword });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'cancel_derived', node_id: 'derived',
      variable_bindings: { timeout_ms: { mode: 'variable', variable: 'RestTimeout' } } });
    assertPrivate(result, f.journal);
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.error.code, 'REST_DERIVED_SETTINGS_UNVERIFIED');
    assert.equal(f.confirmations(), 1);
  });
  await t.test('verifies a submitted update when Studio masks the password on reopen', async () => {
    const f = scenarioFixture(false, false, { derivedPassword, passwordAfterDone: '********' });
    const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'update_derived', node_id: 'derived',
      variable_bindings: { timeout_ms: { mode: 'variable', variable: 'RestTimeout' } } });
    assertPrivate(result, f.journal);
    assert.equal(result.status, 'SUCCEEDED', result.error?.code);
    assert.equal(result.output.variable_bindings.timeout_ms.variable, 'RestTimeout');
  });
});

test('reads 35 existing URL parameters while limiting updates to 32 rows', async t => {
  const urlParameters = Array.from({ length: 35 }, (_, i) => ({ name: 'param_' + (i + 1), type: 'string' }));
  for (const action of ['read_derived', 'update_derived']) {
    await t.test(action + ' returns every row in the validated receipt', async () => {
      const f = scenarioFixture(false, false, { urlParameters });
      const result = await f.runtime.runStudioOp(op(), { ...scope, action, node_id: 'derived' });
      assert.equal(result.status, 'SUCCEEDED', result.error?.code);
      assert.deepEqual(result.output.settings.url_parameters, urlParameters);
    });
  }
  await t.test('accepts 32 rows but rejects 33 during prepare', () => {
    const { workspaceContext } = createStudioFixture();
    const prepare = count => op().prepare({ ...scope, action: 'update_derived', node_id: 'derived',
      settings: { url_parameters: urlParameters.slice(0, count) } }, workspaceContext);
    assert.doesNotThrow(() => prepare(32));
    assert.throws(() => prepare(33), /Invalid REST scenario arguments/);
  });
});

test('identifies reference records by guid and leaves foreign close messages untouched', async () => {
  const ref = scenarioFixture(false, true, { guidInReferenceTree: true });
  const changed = await ref.runtime.runStudioOp(op(), { ...scope, action: 'retarget_reference',
    node_id: 'ref', connection_id: ref.otherId });
  assert.equal(changed.status, 'SUCCEEDED', JSON.stringify(changed));
  const f = scenarioFixture(false, false, { foreignClose: true });
  const result = await f.runtime.runStudioOp(op(), { ...scope, action: 'read_derived', node_id: 'derived' });
  assert.equal(result.cleanup_complete, false, JSON.stringify(result));
  assert.deepEqual(result.error, { code: 'REST_TIMEOUT_WIZ_AFTER_CLOSE', message: 'REST_TIMEOUT_WIZ_AFTER_CLOSE' });
  assert.equal(f.confirmations(), 0);
  const restore = scenarioFixture(false, false, { resetMode: 'foreign' });
  const ignored = await restore.runtime.runStudioOp(op(), { ...scope, action: 'restore_derived', node_id: 'derived' });
  assert.equal(ignored.status, 'AMBIGUOUS', JSON.stringify(ignored));
  assert.equal(ignored.cleanup_complete, false);
  assert.equal(restore.confirmations(), 0);
});

test('verifies receipt identities, keeps only auth flags in logs and waits for URL refresh', async t => {
  const operation = op();
  const verify = (action, args, output) => operation.validateReceipt({ parameters: { ...scope, action, ...args } },
    { status: 'SUCCEEDED', output: { ...scope, action, package_saved: false, ...output } });
  const secondId = 'c0ffee00-1000-4000-8000-000000000002';
  await t.test('verifies successful mutation identities', () => {
    assert.throws(() => verify('add_derived', { connection_id: connectionId },
      { node_id: 'node', node_kind: 'derived', connection_id: secondId }));
    assert.throws(() => verify('add_derived', { connection_id: connectionId },
      { node_id: 'node', node_kind: 'reference', connection_id: connectionId }));
    assert.throws(() => verify('retarget_reference', { node_id: 'ref', clear_source: true },
      { node_id: 'ref', node_kind: 'reference', connection_id: secondId }));
    assert.throws(() => verify('link_consumer', { source_node_id: 'derived', target_node_id: 'free' },
      { source_node_id: 'ref', target_node_id: 'free', link_id: 'link' }));
    assert.throws(() => verify('force_delete', { connection_ids: [connectionId, secondId] },
      { deleted_connection_ids: [connectionId, connectionId] }));
    assert.doesNotThrow(() => verify('force_delete', { connection_ids: [connectionId, secondId] },
      { deleted_connection_ids: [secondId, connectionId] }));
  });
  await t.test('removes private context and credentials from the log', () => {
    const output = { account: 'private', origin: 'private', pathname: 'private',
      auth: { username: 'private', token: 'private', secret_applied: true, username_set: true } };
    assert.deepEqual(operation.redactForLog({ output }), { output: { auth: { secret_applied: true, username_set: true } } });
  });
  await t.test('reads the refreshed example after the native action settles', async () => {
    const f = scenarioFixture(false, false, { refreshExample: true });
    const result = await f.runtime.runStudioOp(operation, { ...scope, action: 'update_derived', node_id: 'derived',
      settings: { refresh_example: true } });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.example_url, 'https://example.invalid/items?refreshed=true');
  });
});

test('live harness proves variable endpoints and rejects an existing path before any Save As', async t => {
  await t.test('verifies both native node and port GUIDs', () => {
    const endpoints = { source: 'source', target: 'target', source_port_guid: 'out', target_port_guid: 'in', kind: 'variables' };
    const receipt = { status: 'SUCCEEDED' };
    verifyRestVariableLink(receipt, { variable_links: [endpoints] }, endpoints);
    for (const field of ['source', 'target', 'source_port_guid', 'target_port_guid']) {
      assert.throws(() => verifyRestVariableLink(receipt, { variable_links: [{ ...endpoints, [field]: 'other' }] }, endpoints));
    }
  });
  await t.test('keeps the Save As count at zero when the destination exists', async () => {
    const packagePath = '/qa/rest-scenario-disposable.lgp';
    const events = [];
    const runtime = { async run(action, parameters) {
      events.push(action);
      assert.deepEqual(parameters, { path: packagePath, conflict_policy: 'fail' });
      return { status: 'SUCCEEDED', output: { reopened: true, package_ref: { path: packagePath, active_identity: packagePath } } };
    } };
    await assert.rejects(saveRestScenarioCopy(runtime, packagePath, async () => true), /already exists/);
    assert.deepEqual(events, []);
    await saveRestScenarioCopy(runtime, packagePath, async () => false);
    assert.deepEqual(events, ['package.save_as']);
  });
});

test('live harness masks complete paths in Save As diagnostics', async t => {
  const cases = [
    ['unquoted Unix', 'Cannot open /qa-fixture/Studio QA Runs/rest-scenario-fixture.lgp'],
    ['unquoted Windows', String.raw`Cannot open C:\Studio QA Runs\rest-scenario-fixture.lgp`],
    ['unquoted UNC', String.raw`Cannot open \\fixture\share\Studio QA Runs\rest-scenario-fixture.lgp`],
    ['quoted file URL', 'Cannot open "file:///qa-fixture/Studio%20QA%20Runs/rest-scenario-fixture.lgp"'],
    ['HTTP URL', 'https://example.invalid/studio?item=fixture\nAnother diagnostic line'],
    ['plain diagnostic', 'Node target journal acknowledgement differs', 'NODE_TARGET_INCOMPLETE'],
  ];
  for (const [name, message, code = 'PACKAGE_SAVE_FAILED'] of cases) {
    await t.test(name, async () => {
      const error = Object.assign(new Error(message), { code });
      assert.equal(formatRestScenarioError(error), code);
      const runtime = { run: async () => ({ status: 'NOT_APPLIED', error }) };
      await assert.rejects(saveRestScenarioCopy(runtime, '/qa-fixture/result.lgp', async () => false), error => {
        assert.equal(error.generatedMessage, false);
        assert.deepEqual([error.message, formatRestScenarioError(error)],
          [code, code === 'NODE_TARGET_INCOMPLETE' ? code : 'AssertionError']);
        return true;
      });
    });
  }
  await t.test('uses a fixed fallback for absent and unsafe codes', async () => {
    for (const code of [undefined, '/qa-fixture/Studio QA Runs/e.lgp', 'PACKAGE_SAVE_FAILED\nfixture',
      'PACKAGE_SAVE_FAILED\n', 'A'.repeat(65), { value: 'fixture' }]) {
      const error = Object.assign(new Error('Cannot save fixture'), { code });
      const runtime = { run: async () => ({ status: 'NOT_APPLIED', error }) };
      await assert.rejects(saveRestScenarioCopy(runtime, '/qa-fixture/result.lgp', async () => false), error => {
        assert.deepEqual([error.message, formatRestScenarioError(error)], ['UNEXPECTED_ERROR', 'AssertionError']);
        return true;
      });
      assert.equal(formatRestScenarioError(error), 'UNEXPECTED_ERROR');
    }
  });
  await t.test('omits the generated assertion diff', () => {
    const error = new assert.AssertionError({ actual: '/qa-fixture/Personal QA/e.lgp', expected: true, operator: 'strictEqual' });
    assert.equal(error.generatedMessage, true);
    assert.equal(formatRestScenarioError(error), 'AssertionError');
  });
});

test('live harness extracts only the operation code from an assertion diagnostic', () => {
  const code = 'REST_TIMEOUT_WIZ_NODE_IDLE_OVERLAY_DIALOG';
  const message = 'cancel-derived ' + code;
  assert.equal(formatRestScenarioError(new assert.AssertionError({ message })), code);
  assert.equal(formatRestScenarioError(new assert.AssertionError({
    message: 'secret /tmp/path https://x.invalid',
  })), 'AssertionError');
  assert.throws(() => assert.equal('NOT_APPLIED', 'SUCCEEDED', message), error => {
    assert.equal(formatRestScenarioError(error), code);
    return true;
  });
  assert.throws(() => assert.equal(code, 'SUCCEEDED', 'unexpected value'), error => {
    assert.equal(formatRestScenarioError(error), 'AssertionError');
    return true;
  });
  assert.equal(formatRestScenarioError(new assert.AssertionError({
    message: 'cannot open https://example.invalid/' + code,
  })), 'AssertionError');
});

test('save and reopen diagnostics expose only an allowed step code', () => {
  const detail = 'playwright: https://example.invalid/studio?item=fixture /qa-fixture/Studio QA Runs/rest.lgp';
  const error = Object.assign(new Error(detail), { code: 'ARBITRARY_FIXTURE_VALUE' });
  assert.equal(formatRestScenarioError(error, 'derived'), 'SAVE_REOPEN_DERIVED_FAILED');
  assert.equal(formatRestScenarioError(new Error(detail), 'cleanup'), 'SAVE_REOPEN_CLEANUP_FAILED');
  assert.equal(formatRestScenarioError(new assert.AssertionError({ message: detail }), 'inventory'), 'SAVE_REOPEN_INVENTORY_FAILED');
  assert.equal(formatRestScenarioError(error, detail), 'SAVE_REOPEN_SETUP_FAILED');
  assert.equal(formatRestScenarioError(error, 'constructor'), 'SAVE_REOPEN_SETUP_FAILED');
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

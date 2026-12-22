import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema, ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createBridge} from '../lib/bridge.mjs';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function fixture(options) {
  const f = createStudioFixture({readOnly: true, ...options});
  const root = f.workspaceContext.studioWorkspace.metadata.workflowRef.prefix + ';ModelForm;';
  const add = (parent, tid, options) => f.addElement(parent, 'div', {tid, ...options});
  const canvas = add(f.document.body, root + 'cmpDiagram');
  canvas.rect = {x: 0, y: 80, width: 800, height: 600};
  const panel = add(f.document.body, root + 'pnlDown', {className: 'x-collapsed', ext: {collapsed: 'bottom'}});
  const window = add(f.document.body, root + 'PreviewWindow', {className: 'x-window x-hidden-offsets', ext: {hidden: true}});
  window.rect = {x: -10000, y: -10000, width: 300, height: 250};
  const form = add(panel, root + 'PreviewWindow;PreviewForm', {ext: {}});
  const addForm = (suffix, options) => add(form, form.getAttribute('data-tid') + ';' + suffix, options);
  const label = addForm('pnl;label', {text: 'Выберите активный узел, чтобы увидеть его данные'});
  const graph = {container: canvas, getSelectionCells: () => []};
  const model = f.controller.FController;
  model.FDiagram = {FmxGraph: graph, FNodes: {FCollection: []}};
  model.FPreviewManager = {FPreviewVisible: true, FPreviewWindow: {FView: f.components.get(window.id)},
    FPreviewForm: {FView: f.components.get(form.id)}};
  f.globals.bg.app.previewStorage = new Map([['PreviewEnabled', true], ['PreviewPosition_v2', 2]]);
  Object.assign(f.globals, {innerWidth: 1280, innerHeight: 800});
  let elapsed = 0;
  const clock = class extends Date { static now() { return Date.now() + elapsed; } };
  f.globals.Date = clock;
  f.page.waitForTimeout = async ms => { elapsed += ms; };
  f.page.evaluate = async expression => {
    try {
      return structuredClone(await runInNewContext(expression, f.globals));
    } catch (error) {
      throw Error(`page.evaluate: Error: ${error.message}\n    at evaluate`);
    }
  };
  const runtime = createActionRuntime({pinned: {actions: new Map(), selectors: new Map()},
    studioWorkspace: f.workspaceContext.studioWorkspace,
    execute: code => runInNewContext(`(${code})(page)`, {page: f.page, Date: clock})});
  let id = 0, lastRequest;
  const run = (action, params = {}) => {
    const op = findStudioOp('dock_preview_panel');
    assert.ok(op, 'registered preview panel');
    lastRequest = {operation_id: 'preview-' + ++id, document_id: 'doc-1', workflow_id: 'wf-1', action, ...params};
    return runtime.runStudioOp(op, lastRequest);
  };
  const verify = () => {
    const op = findStudioOp('dock_preview_panel');
    const {browserTask} = op.prepare(lastRequest, f.workspaceContext);
    const code = op.verifyCode({...browserTask, operationId: lastRequest.operation_id, deadline: clock.now() + 5000});
    return runInNewContext(`(${code})(page)`, {page: f.page, Date: clock});
  };
  return {...f, run, verify, runtime, clock, add, addForm, root, canvas, window, panel, form, label, model, graph};
}

test('inspect separates an offset-hidden window and a collapsed panel from a visible panel in a read-only nested scenario', async () => {
  const f = fixture();
  f.controller.Node.data.node = {ParentNode: f.workflow};
  f.panel.style.display = 'none';
  assert.equal(f.panel.checkVisibility(), false);
  let result = await f.run('inspect');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.visible, false);
  assert.equal(result.output.state, 'closed');
  assert.equal(result.output.placement, 'closed');
  assert.equal(result.output.panel_collapsed, true);
  assert.equal(result.output.stored_enabled, true);
  assert.equal(result.output.stored_position, 2);

  f.components.get(f.panel.id).collapsed = false;
  f.panel.classList.remove('x-collapsed');
  f.panel.style.display = '';
  result = await f.run('inspect');
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  assert.equal(result.output.state, 'no_selection');
  assert.equal(result.output.placement, 'docked_bottom');
  assert.deepEqual(result.output.tabs, []);
  assert.equal(result.output.package_saved, false);
  assert.equal(result.output.execution_started, false);
});

function interactiveFixture(options) {
  const f = fixture(options);
  const {add, addForm, canvas, document, graph, model, panel, root, form, window, components} = f;
  const actions = [];
  let selection = [], ctrl = false, dockOnOpen = true, previewPort = null, menu = null;
  let pendingPreview, pollsUntilPreview, f3PreviewPort;
  const waitForTimeout = f.page.waitForTimeout;
  f.page.waitForTimeout = async ms => {
    await waitForTimeout(ms);
    if (pendingPreview && --pollsUntilPreview === 0) {
      pendingPreview();
      pendingPreview = null;
    }
  };
  const updatePreview = (apply, delay) => {
    if (!delay) {
      apply();
      return;
    }
    pollsUntilPreview = delay;
    pendingPreview = apply;
  };
  const box = (el, x, y, width = 24, height = 20) => Object.assign(el, {rect: {x, y, width, height}});
  const insideBox = (rect, x, y) => x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
  const tabBar = [];
  const previewForm = model.FPreviewManager.FPreviewForm;
  const panelCmp = components.get(panel.id), winCmp = components.get(window.id);
  const titleTool = add(window, root + 'PreviewWindow;p.h;maximize', {ext: {type: 'maximize'}});
  const down = add(window, root + 'PreviewWindow;p.h;btnDown');
  const windowClose = add(window, root + 'PreviewWindow;p.h;close');
  const restore = addForm('p.h;btnRestore');
  const splitter = box(add(document.body, root + 'pnlWorkarea;bordersplitter-1'), 5, 720, 120, 26);
  const split = box(add(splitter, null, {className: 'x-collapse-el'}), 5, 720);
  const inspector = box(add(document.body, root + 'PropertyInspector', {ext: {hidden: true}}), 815, 80);
  const toggle = box(add(document.body, root + 'btnTogglePropInspector'), 100, 25);
  const dataset = addForm('pnl-1;DataSetForm', {ext: {}});
  const grid = add(dataset, dataset.getAttribute('data-tid') + ';grdDataTable');
  const cell = add(grid, null, {className: 'x-grid-cell x-grid-cell-selected'});
  const field = add(dataset, dataset.getAttribute('data-tid') + ';fldRowNumber');
  const input = f.addElement(field, 'input');
  input.value = '5';
  const inactive = addForm('pnl-2;cnt;label', {text: 'Узел не активирован'});
  const entries = [
    {id: 'node-a', x: 100, labels: ['Amber', 'Indigo'], rows: 0},
    {id: 'node-b', x: 250, labels: ['Inactive'], rows: null},
    {id: 'node-empty', x: 380, labels: []},
  ].map(({id, x, labels, rows}) => {
    const shape = box(add(canvas, f.root + 'Graph;' + id), x, 155, 65, 30);
    const node = {FGuid: id, FCell: {shape}, data: {}};
    const output = labels.map((label, index) => {
      const portEl = box(add(canvas, shape.getAttribute('data-tid') + ';Output_Data-' + index), x + 70, 155 + index * 27);
      return {FGuid: id + '-' + index, FPortIndex: index, FType: 1, FSubType: 1, parent: node, label, rows,
        FCell: {shape: portEl, parent: node.FCell}};
    });
    const inEl = box(add(canvas, shape.getAttribute('data-tid') + ';Input_Data-0'), x - 26, 155);
    const inputPort = {FGuid: id + '-input', FPortIndex: 0, FType: 0, FSubType: 1, parent: node,
      FCell: {shape: inEl, parent: node.FCell}};
    node.FPorts = [{FCollection: output}, {FCollection: [inputPort]}];
    return {node, output, inputPort};
  });
  const allPorts = entries.flatMap(entry => [...entry.output, entry.inputPort]);
  const allCells = [...allPorts.map(port => port.FCell), ...entries.map(entry => entry.node.FCell)];
  model.FDiagram.FNodes.FCollection = entries.map(entry => entry.node);
  Object.assign(graph, {
    getSelectionCells: () => selection,
    getCellAt: (x, y) => allCells.find(c => insideBox(c.shape.rect, x + canvas.rect.x, y + canvas.rect.y)) ?? null,
    view: {getState: cell => ({shape: {node: cell.shape}})},
  });

  function mount(placement) {
    const docked = placement === 'docked_bottom', floating = ['window', 'maximized'].includes(placement);
    model.FPreviewManager.FPreviewVisible = placement !== 'closed';
    panelCmp.collapsed = docked ? false : 'bottom';
    panel.style.display = docked ? '' : 'none';
    if (docked) panel.classList.remove('x-collapsed');
    else panel.classList.add('x-collapsed');
    winCmp.hidden = !floating;
    winCmp.maximized = placement === 'maximized';
    backdrop.style.display = floating ? '' : 'none';
    components.get(titleTool.id).type = winCmp.maximized ? 'restore' : 'maximize';
    if (floating) window.classList.remove('x-hidden-offsets');
    else window.classList.add('x-hidden-offsets');
    const x = floating ? 450 : 0, y = floating ? 125 : 485;
    box(panel, 0, 485, 440, 220);
    box(window, floating ? x : -10000, y, 440, 220);
    (floating ? window : panel).appendChild(form);
    box(form, x, y + (floating ? 30 : 0), 440, 190);
    box(titleTool, x + 300, y + 4);
    box(down, x + 335, y + 4);
    box(windowClose, x + 405, y + 4);
    box(restore, x + 370, y + 4);
    box(dataset, x + 10, y + 50, 375, 155);
    box(grid, x + 10, y + 90, 375, 100);
    box(cell, x + 20, y + 100);
    box(field, x + 100, y + 55, 55, 20);
    box(input, x + 100, y + 55, 55, 20);
    cell.focus = input.focus = canvas.focus = function () { document.activeElement = this; };
    for (const [index, tab] of tabBar.entries()) box(tab, x + 25 + 100 * index, y + (floating ? 35 : 5), 90, 20);
  }

  function show(port, emptyNode = false) {
    previewPort = port;
    previewForm.FCurrentPreviewNode = port?.parent;
    previewForm.FCurrentPreviewPort = port;
    const inactivePort = port && port.rows === null;
    f.label.style.display = port ? 'none' : '';
    f.label.textContent = emptyNode ? 'У этого узла нет выходных портов'
      : 'Выберите активный узел, чтобы увидеть его данные';
    inactive.style.display = inactivePort ? '' : 'none';
    dataset.style.display = port && !inactivePort ? '' : 'none';
    grid.style.display = dataset.style.display;
    components.get(dataset.id).Controller = {
      FModelNode: port?.parent.data,
      FDataTable: {FTotalRowCount: port?.rows},
      FColumnInfosStore: f.makeStore([{}]),
    };
    for (const tab of tabBar.splice(0)) tab.remove();
    const outputs = port?.parent.FPorts[0].FCollection ?? [];
    for (const [index, output] of outputs.entries()) {
      const tid = index ? 'p.h;t.br;tb-7' : 'p.h;t.br;tb';
      const tab = addForm(tid, {text: output.label, className: output === port ? 'x-tab-active' : ''});
      tab.click = () => show(output);
      tabBar.push(tab);
    }
    const placement = !winCmp.hidden ? (winCmp.maximized ? 'maximized' : 'window')
      : panelCmp.collapsed ? (dockOnOpen ? 'docked_bottom' : 'window') : 'docked_bottom';
    mount(placement);
  }

  titleTool.click = () => mount(winCmp.maximized ? 'window' : 'maximized');
  restore.click = () => mount('window');
  down.click = () => mount('docked_bottom');
  windowClose.click = () => {
    actions.push('close');
    mount('closed');
  };
  split.click = () => panelCmp.collapsed ? show(previewPort) : mount('closed');
  toggle.click = () => { const cmp = components.get(inspector.id); cmp.hidden = !cmp.hidden; };
  const backdrop = box(add(document.body, null, {className: 'x-mask x-border-box'}), 20, 100, 430, 350);
  f.WindowManager.mask = {dom: backdrop};
  backdrop.click = () => mount('closed');
  const dismiss = () => {
    menu?.remove();
    menu = null;
    model.FCurrentPortMenu = null;
  };
  const findPort = point => allPorts.find(port => port.FCell === point);
  f.page.mouse = {
    async move() {},
    async click(x, y, clickOptions) {
      const hit = document.elementFromPoint(x, y);
      if (!canvas.contains(hit)) {
        if (hit.click) hit.click();
        else hit.focus?.();
        return;
      }
      const cell = graph.getCellAt(x, y - canvas.rect.y);
      const port = findPort(cell);
      if (clickOptions?.button === 'right') {
        menu = box(add(document.body, 'mn', {className: 'x-menu', ext: {}}), 820, 130, 170, 140);
        model.FPortContextMenu = components.get(menu.id);
        model.FCurrentPortMenu = port;
        const item = (tid, label) => add(menu, 'mn;' + tid, {className: 'x-menu-item', text: label, ext: {}});
        if (port.FType === 1) {
          item('mniShowDataPreview', 'Быстрый просмотр F3').click = () => {
            dismiss();
            if (options?.selectPortOnMenu) selection = [port.parent.FCell, port.FCell];
            show(port);
          };
        } else {
          item('mniConfigurePort', 'Настроить');
          item('mniEditPortDisplayName', 'Переименовать');
          components.get(item('mniDeletePort', 'Удалить').id).disabled = true;
        }
        actions.push('menu:' + port.FGuid);
        return;
      }
      if (panelCmp.collapsed && winCmp.hidden && port && selection.length === 2
          && selection.includes(port.parent.FCell) && selection.includes(port.FCell)) return;
      selection = cell ? (ctrl ? [...selection, cell] : [cell]) : [];
      canvas.focus();
      if (!panelCmp.collapsed) {
        const node = entries.find(entry => entry.node.FCell === cell);
        const selectedPort = selection.length === 1 ? port ?? node?.output[0] : null;
        const emptyNode = selection.length === 1 && node?.output.length === 0;
        updatePreview(() => show(selectedPort, emptyNode), options?.canvasPreviewDelayPolls);
      }
    },
    async dblclick(x, y) { show(findPort(graph.getCellAt(x, y - canvas.rect.y))); },
  };
  f.page.keyboard = {
    async down(code) { assert.equal(code, 'Control'); ctrl = true; },
    async up(code) { assert.equal(code, 'Control'); ctrl = false; },
    async press(key) {
      actions.push(key);
      if (key === 'F3') {
        if (form.contains(document.activeElement)) return;
        const cell = panelCmp.collapsed ? selection.at(-1) : selection[0];
        const port = findPort(cell) ?? entries.find(entry => entry.node.FCell === cell)?.output[0] ?? previewPort;
        updatePreview(() => {
          if (selection.length > 1) selection = [cell];
          show(f3PreviewPort ?? port);
        }, options?.f3DelayPolls);
      } else if (menu) dismiss();
      else if (panelCmp.collapsed || document.activeElement === cell) mount('closed');
    },
  };
  mount('closed');
  return {...f, entries, actions, input,
    set dockOnOpen(value) { dockOnOpen = value; },
    set f3PreviewPort(value) { f3PreviewPort = value; }};
}

async function success(f, action, params) {
  const result = await f.run(action, params);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
  return result.output;
}

test('opening Quick Preview after a confirmed Save keeps require_clean on bridge shutdown', async t => {
  const path = '/test/packages/preview.lgp';
  const f = interactiveFixture({packagePath: path, readOnly: false});
  const {metadata, loginomUrl} = f.workspaceContext.studioWorkspace;
  const {state} = metadata.workspacePreparation;
  metadata.workspacePreparation.attempted = true;
  Object.assign(metadata, {client: 'test', clientRevision: 'd'.repeat(64), skillRevision: 'a'.repeat(64),
    targetIdentity: state.target, storageBinding: {document_id: state.document_id, loginom_account: state.loginom_account,
      directories: {packages: '/test/packages', inputs: '/test/inputs', exports: '/test/exports'}}});
  const directory = await mkdtemp(join(tmpdir(), 'studio-preview-cleanup-'));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const resources = await createBundledSkillFixture(t);
  const release = JSON.parse(await readFile(new URL('../../../product/loginom-release.json', import.meta.url), 'utf8'));
  const browser = new Server({name: 'studio-fixture', version: '1'}, {capabilities: {tools: {}}});
  browser.setRequestHandler(ListToolsRequestSchema, async () => ({tools: [
    {name: 'browser_run_code_unsafe', inputSchema: {type: 'object'}},
  ]}));
  let discardPolicy;
  browser.setRequestHandler(CallToolRequestSchema, async ({params}) => {
    const {code} = params.arguments;
    let value;
    if (code.includes('function closeOwnedPackage')) {
      const options = JSON.parse(code.match(/\)\(page,(\{[^\n]+\}),\d+\)$/)[1]);
      discardPolicy = options.cliDiscard;
      value = {version: 1, session_id: options.sessionId, document_id: options.documentId,
        account: options.account, package_path: options.packagePath, status: 'BLOCKED', reason: 'UNSAVED_CHANGES',
        package_closed: false, logged_out: false, unsaved_changes_discarded: false,
        unsaved_mutations_discarded: false, packages_before: 1, packages_after: 1};
    } else if (code.includes('"operation_id":"own-save"')) {
      const preparing = code.includes('"mode":"prepare"');
      value = {action_key: 'package.save_checkpoint', action_revision: '2', operation_id: 'own-save',
        status: preparing ? 'NOT_APPLIED' : 'SUCCEEDED', phase: preparing ? 'prepared' : 'verified',
        effect_possible: !preparing, cleanup_complete: true, error: null, trace: [],
        ...(preparing ? {checkpoint: {workflow_ref: state.workflow_ref}, output: {}} : {output: {
          package_ref: {kind: 'package', path, active_identity: path}, reopened: false,
          workflow_preserved: true, save_completed: true, persisted_content_verified: false,
        }})};
    } else {
      value = await runInNewContext(code, {Date: f.clock})(f.page);
    }
    return {content: [{type: 'text', text: JSON.stringify(value)}]};
  });
  const [browserTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({name: 'preview-agent', version: '1'});
  let bridge;
  try {
    await browser.connect(serverTransport);
    bridge = await createBridge({mode: 'executor-replay', resultProfile: 'user-v1', bundledCatalog: true,
      loginomUrl, stateDir: directory, resources: resources.resources, closeSavedPackageOnShutdown: true,
      actionManifestUri: release.actionManifestUri, actionManifestSha256: release.actionManifestSha256},
    {directory, metadata, artifactStore: await createArtifactStore({directory: join(directory, 'input')}),
      save: async () => {}}, {browserTransport});
    const [agentTransport, bridgeTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([bridge.server.connect(bridgeTransport), client.connect(agentTransport)]);
    const save = await client.callTool({name: 'dock_action_run', arguments: {operation_id: 'own-save',
      action_key: 'package.save_checkpoint', parameters: {path, conflict_policy: 'replace'}}});
    assert.equal(JSON.parse(save.content[0].text).status, 'SUCCEEDED', JSON.stringify(save));
    const {structuredContent: preview} = await client.callTool({name: 'dock_preview_panel', arguments: {
      operation_id: 'after-save', document_id: 'doc-1', workflow_id: 'wf-1', action: 'open', node_id: 'node-a',
    }});
    assert.equal(preview?.status, 'SUCCEEDED', JSON.stringify(preview));
    assert.equal(bridge.hasUnsettledWork(), false);
    const {package_cleanup: cleanup} = await bridge.close();
    assert.equal(cleanup.save_operation_id, 'own-save');
    assert.equal(discardPolicy, 'require_clean');
    assert.equal(cleanup.reason, 'UNSAVED_CHANGES');
    assert.equal(preview.effect_possible, false);
  } finally {
    await client.close();
    await bridge?.close();
    await browser.close();
  }
});

test('opens directly in the panel, switches tabs with nonconsecutive TIDs and reads the new state', async () => {
  const f = interactiveFixture();
  const empty = await success(f, 'open', {node_id: 'node-a'});
  const proof = await f.verify();
  assert.equal(proof.status, 'SUCCEEDED');
  assert.equal(proof.effect_possible, false);
  assert.equal(empty.state, 'empty_table');
  assert.equal(empty.placement, 'docked_bottom');
  assert.deepEqual(empty.summary, {row_count: 0, column_count: 1, variable_count: null, visible_tree_rows: null});
  const second = await success(f, 'select_tab', {tab_title: 'Indigo'});
  assert.equal(second.active_port_guid, 'node-a-1');
  assert.deepEqual(second.tabs.map(tab => tab.active), [false, true]);
  const inactive = await success(f, 'open', {trigger: 'double_click', node_id: 'node-b', port_kind: 'table'});
  assert.equal(inactive.state, 'inactive');
  assert.equal(inactive.status_message, 'Узел не активирован');
  assert.equal(inactive.view_kind, null);
});

test('inspects an input port menu and dismisses it without choosing an item', async () => {
  const f = interactiveFixture();
  const output = await success(f, 'inspect_port_menu', {node_id: 'node-a', port_kind: 'table', port_direction: 'input'});
  assert.equal(output.menu.has_preview, false);
  assert.equal(output.menu.has_configure, true);
  assert.equal(output.menu.has_rename, true);
  assert.equal(output.menu.has_delete, true);
  assert.equal(output.menu.items.find(item => item.tid === 'mn;mniDeletePort').disabled, true);
  const proof = await f.verify();
  assert.equal(proof.status, 'SUCCEEDED');
  assert.deepEqual(proof.output.menu, output.menu);
  assert.deepEqual(f.actions, ['menu:node-a-input', 'Escape']);
  assert.equal(f.document.querySelectorAll('[data-tid="mn"]').length, 0);
});

test('opening with an unconfirmed gesture retains pending work', async t => {
  const f = interactiveFixture();
  const click = t.mock.method(f.page.mouse, 'dblclick', async () => { throw Error('Gesture reply lost'); });
  const result = await f.run('open', {trigger: 'double_click', node_id: 'node-a'});
  assert.equal(click.mock.callCount(), 1);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.equal(f.runtime.hasUnsettledWork(), true);
});

test('keeps focus and draft row number after Escape in the panel, then collapses from a cell', async () => {
  const f = interactiveFixture();
  await success(f, 'open', {node_id: 'node-a'});
  const input = await success(f, 'set_placement', {placement: 'escape', focus_target: 'row_number'});
  assert.equal(input.placement, 'docked_bottom');
  assert.equal(input.focused_control, 'row_number');
  assert.equal(f.input.value, '5');
  const closed = await success(f, 'set_placement', {placement: 'escape', focus_target: 'cell'});
  assert.equal(closed.placement, 'closed');
  assert.equal(closed.panel_collapsed, true);
});

test('restores a maximized window with the same tool and verifies closure after clicking its backdrop', async () => {
  const f = interactiveFixture();
  f.dockOnOpen = false;
  await success(f, 'select_canvas', {node_ids: ['node-a']});
  await success(f, 'open', {node_id: 'node-a'});
  assert.equal((await success(f, 'set_placement', {placement: 'maximize'})).placement, 'maximized');
  assert.equal((await success(f, 'set_placement', {placement: 'restore'})).placement, 'window');
  const closed = await success(f, 'set_placement', {placement: 'backdrop_click'});
  assert.equal(closed.state, 'closed');
  assert.deepEqual(closed.selected_canvas_nodes, ['node-a']);
  assert.equal(f.window.checkVisibility(), true);
});

test('uses Ctrl selection for F3 and separates the inspector toggle from preview placement', async () => {
  const f = interactiveFixture();
  const selected = await success(f, 'select_canvas', {node_ids: ['node-a', 'node-b'], toggle_inspector: true});
  assert.deepEqual(selected.selected_canvas_nodes, ['node-a', 'node-b']);
  assert.equal(selected.inspector_visible, true);
  assert.equal(selected.state, 'closed');
  const opened = await success(f, 'open', {trigger: 'f3', keep_selection: true});
  assert.equal(opened.state, 'inactive');
  assert.equal(opened.active_node_id, 'node-b');
  const cleared = await success(f, 'select_canvas', {node_ids: []});
  assert.equal(cleared.state, 'no_selection');
  assert.equal(cleared.placement, 'docked_bottom');
});

for (const {name, nodeIds, activeNode, state} of [
  {name: 'single node', nodeIds: ['node-b'], activeNode: 'node-b', state: 'inactive'},
  {name: 'cleared selection', nodeIds: [], activeNode: null, state: 'no_selection'},
  {name: 'multiple nodes', nodeIds: ['node-a', 'node-b'], activeNode: null, state: 'no_selection'},
]) {
  test('select_canvas waits for the docked preview after selecting ' + name, async () => {
    // One interval confirms canvas selection, then two polls can still see the old preview.
    const f = interactiveFixture({canvasPreviewDelayPolls: 3});
    const before = await success(f, 'open', {node_id: 'node-a'});
    assert.equal(before.placement, 'docked_bottom');
    assert.equal(before.active_node_id, 'node-a');

    const after = await success(f, 'select_canvas', {node_ids: nodeIds});
    assert.equal(after.placement, 'docked_bottom');
    assert.deepEqual(after.selected_canvas_nodes, nodeIds);
    assert.equal(after.active_node_id, activeNode);
    assert.equal(after.state, state);
  });
}

test('select_canvas reads a submodel without outputs and can return to a working port', async () => {
  const f = interactiveFixture({canvasPreviewDelayPolls: 3});
  await success(f, 'open', {node_id: 'node-a'});

  const empty = await success(f, 'select_canvas', {node_ids: ['node-empty']});
  assert.equal(empty.placement, 'docked_bottom');
  assert.deepEqual(empty.selected_canvas_nodes, ['node-empty']);
  assert.equal(empty.state, 'no_selection');
  assert.equal(empty.status_message, 'У этого узла нет выходных портов');
  assert.equal(empty.active_node_id, null);
  assert.equal(empty.active_port_guid, null);
  assert.deepEqual(empty.tabs, []);

  const restored = await success(f, 'select_canvas', {node_id: 'node-a', port_kind: 'table', port_index: 1});
  assert.equal(restored.placement, 'docked_bottom');
  assert.equal(restored.active_node_id, 'node-a');
  assert.equal(restored.active_port_guid, 'node-a-1');
});

for (const target of [{node_id: 'node-b'}, {node_ids: ['node-b', 'node-a']}]) {
  test('F3 waits for the selected preview node (' + Object.keys(target)[0] + ')', async () => {
    const f = interactiveFixture({f3DelayPolls: 2});
    f.dockOnOpen = Boolean(target.node_ids);
    const before = await success(f, 'open', {node_id: 'node-a'});
    assert.equal(before.active_node_id, 'node-a');
    const after = await success(f, 'open', {trigger: 'f3', ...target});
    assert.equal(after.active_node_id, 'node-b');
  });
}

for (const placement of ['window', 'maximized']) {
  test('F3 replaces the ' + placement + ' preview and confirms a single selected canvas node', async () => {
    const f = interactiveFixture({f3DelayPolls: 2});
    f.dockOnOpen = false;
    const before = await success(f, 'open', {node_id: 'node-a'});
    assert.equal(before.placement, 'window');
    assert.equal(before.active_node_id, 'node-a');
    if (placement === 'maximized') {
      assert.equal((await success(f, 'set_placement', {placement: 'maximize'})).placement, placement);
    }

    const after = await success(f, 'open', {trigger: 'f3', node_ids: ['node-a', 'node-b']});
    assert.deepEqual(f.actions.slice(-2), ['close', 'F3']);
    assert.equal(after.active_node_id, 'node-b');
    assert.deepEqual(after.selected_canvas_nodes, ['node-b']);
  });
}

for (const placement of ['window', 'maximized']) {
  test('F3 preserves the ' + placement + ' preview when the requested port is missing', async t => {
    const f = interactiveFixture();
    f.dockOnOpen = false;
    await success(f, 'open', {node_id: 'node-a', port_kind: 'table', port_index: 1});
    if (placement === 'maximized') await success(f, 'set_placement', {placement: 'maximize'});
    const before = await success(f, 'inspect');
    assert.equal(before.placement, placement);
    assert.equal(before.active_port_guid, 'node-a-1');
    const gestures = [f.page.mouse, f.page.keyboard].flatMap(device =>
      Object.keys(device).map(method => t.mock.method(device, method)));

    const result = await f.run('open', {trigger: 'f3', node_id: 'node-a', port_kind: 'table', port_index: 2});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result.error));
    assert.equal(result.error.code, 'PREVIEW_PANEL_PORT_MISSING');
    assert.equal(result.effect_possible, false);
    assert.ok(gestures.every(gesture => gesture.mock.callCount() === 0));
    const after = await success(f, 'inspect');
    assert.equal(after.placement, placement);
    assert.equal(after.active_port_guid, before.active_port_guid);
    assert.deepEqual(after.selected_canvas_nodes, before.selected_canvas_nodes);
  });
}

test('F3 reopens the port selected by the preview menu with one key press and no mouse gestures', async t => {
  const f = interactiveFixture({selectPortOnMenu: true});
  f.dockOnOpen = false;
  const {node, output: [, port]} = f.entries[0];
  const target = {node_id: node.FGuid, port_kind: 'table', port_index: 1};
  const opened = await success(f, 'open', {trigger: 'port_menu', ...target});
  assert.equal(opened.active_port_guid, port.FGuid);
  assert.deepEqual(f.graph.getSelectionCells(), [node.FCell, port.FCell]);
  const closed = await success(f, 'set_placement', {placement: 'close'});
  assert.equal(closed.visible, false);
  assert.deepEqual(f.graph.getSelectionCells(), [node.FCell, port.FCell]);

  f.input.focus();
  const focus = t.mock.method(f.canvas, 'focus');
  const move = t.mock.method(f.page.mouse, 'move');
  const click = t.mock.method(f.page.mouse, 'click');
  const press = t.mock.method(f.page.keyboard, 'press');
  const after = await success(f, 'open', {trigger: 'f3', ...target});
  assert.equal(after.visible, true);
  assert.equal(after.active_node_id, node.FGuid);
  assert.equal(after.active_port_guid, port.FGuid);
  assert.equal(after.package_saved, false);
  assert.equal(after.execution_started, false);
  assert.equal(focus.mock.callCount(), 1);
  assert.equal(f.document.activeElement, f.canvas);
  assert.equal(move.mock.callCount(), 0);
  assert.equal(click.mock.callCount(), 0);
  assert.deepEqual(press.mock.calls.map(call => call.arguments[0]), ['F3']);
});

test('F3 closes a floating preview and reuses the port still selected on the canvas', async t => {
  const f = interactiveFixture({selectPortOnMenu: true});
  f.dockOnOpen = false;
  const target = {node_id: 'node-a', port_kind: 'table', port_index: 1};
  const opened = await success(f, 'open', {trigger: 'port_menu', ...target});
  assert.equal(opened.placement, 'window');
  const move = t.mock.method(f.page.mouse, 'move');
  const click = t.mock.method(f.page.mouse, 'click');
  const after = await success(f, 'open', {trigger: 'f3', ...target});
  assert.equal(after.visible, true);
  assert.equal(after.active_node_id, target.node_id);
  assert.equal(after.active_port_guid, opened.active_port_guid);
  assert.equal(move.mock.callCount(), 0);
  assert.equal(click.mock.callCount(), 1);
  assert.deepEqual(f.actions.slice(-2), ['close', 'F3']);
});

for (const wrongNode of [false, true]) {
  test(wrongNode ? 'F3 rejects a preview of the wrong node with the same port GUID'
    : 'F3 selects the requested node even when the previous node has the same port GUID', async t => {
    const f = interactiveFixture({selectPortOnMenu: true});
    f.dockOnOpen = false;
    const {node: initialNode, output: [, initialPort]} = f.entries[0];
    const {node: targetNode, output: [targetPort]} = f.entries[1];
    targetPort.FGuid = initialPort.FGuid;
    targetPort.FPortIndex = 1;
    if (wrongNode) f.f3PreviewPort = initialPort;
    await success(f, 'open', {trigger: 'port_menu', node_id: initialNode.FGuid, port_kind: 'table', port_index: 1});
    await success(f, 'set_placement', {placement: 'close'});
    assert.deepEqual(f.graph.getSelectionCells(), [initialNode.FCell, initialPort.FCell]);
    const click = t.mock.method(f.page.mouse, 'click');
    const press = t.mock.method(f.page.keyboard, 'press');

    const result = await f.run('open', {trigger: 'f3', node_id: targetNode.FGuid, port_kind: 'table', port_index: 1});
    assert.equal(click.mock.callCount(), 1);
    assert.deepEqual(f.graph.getSelectionCells(), [targetPort.FCell]);
    assert.deepEqual(press.mock.calls.map(call => call.arguments[0]), ['F3']);
    if (wrongNode) {
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.error.code, 'PREVIEW_PANEL_UNCONFIRMED');
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
    } else {
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result.error));
      assert.equal(result.output.visible, true);
      assert.equal(result.output.active_node_id, targetNode.FGuid);
      assert.equal(result.output.active_port_guid, targetPort.FGuid);
    }
  });
}

test('F3 reports a focus refusal on the selected port without retrying or sending gestures', async t => {
  const f = interactiveFixture({selectPortOnMenu: true});
  f.dockOnOpen = false;
  const target = {node_id: 'node-a', port_kind: 'table', port_index: 1};
  await success(f, 'open', {trigger: 'port_menu', ...target});
  await success(f, 'set_placement', {placement: 'close'});
  f.input.focus();
  const focus = t.mock.method(f.canvas, 'focus', () => {});
  const gestures = [f.page.mouse, f.page.keyboard].flatMap(device =>
    Object.keys(device).map(method => t.mock.method(device, method)));

  const result = await f.run('open', {trigger: 'f3', ...target});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'PREVIEW_PANEL_FOCUS_UNAVAILABLE');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.equal(focus.mock.callCount(), 1);
  assert.ok(gestures.every(gesture => gesture.mock.callCount() === 0));
});

test('F3 with keep_focus preserves placement and active port', async () => {
  const f = interactiveFixture();
  f.dockOnOpen = false;
  const before = await success(f, 'open', {node_id: 'node-a', port_index: 1});
  f.input.focus();
  const after = await success(f, 'open', {trigger: 'f3', keep_focus: true});
  assert.equal(after.placement, before.placement);
  assert.equal(after.active_port_guid, before.active_port_guid);
  assert.equal(after.focused_inside, true);
});

for (const [target, code] of [
  ['node-b', 'SCENARIO_EXPORT_PREVIEW_FORBIDDEN'],
  ['node-missing', 'PREVIEW_PANEL_NODE_MISSING'],
]) {
  test('F3 preserves an open window when a target is rejected with ' + code, async () => {
    const f = interactiveFixture();
    f.dockOnOpen = false;
    f.entries[1].node.FIconCls = 'bg-vendor-icon-exportexcelfile';
    const before = await success(f, 'open', {node_id: 'node-a'});

    const result = await f.run('open', {trigger: 'f3', node_ids: ['node-a', target]});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, code);
    assert.equal(result.effect_possible, false);
    assert.deepEqual(f.actions, ['menu:node-a-0']);
    const after = await success(f, 'inspect');
    assert.equal(after.placement, 'window');
    assert.equal(after.active_port_guid, before.active_port_guid);
    assert.deepEqual(after.selected_canvas_nodes, before.selected_canvas_nodes);
  });
}

test('blocks explicit export targets before opening a port menu or pressing F3', async () => {
  const f = interactiveFixture();
  f.entries[0].node.FIconCls = 'bg-vendor-icon-exportexcelfile';
  for (const options of [{node_id: 'node-a'}, {trigger: 'f3', node_ids: ['node-a']}]) {
    const result = await f.run('open', options);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'SCENARIO_EXPORT_PREVIEW_FORBIDDEN');
  }
  assert.deepEqual(f.actions, []);
});

async function assertExportRefused(t, f, action, params) {
  const gestures = [f.page.mouse, f.page.keyboard].flatMap(device =>
    Object.keys(device).map(method => t.mock.method(device, method)));
  const result = await f.run(action, params);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'SCENARIO_EXPORT_PREVIEW_FORBIDDEN');
  assert.equal(result.effect_possible, false);
  assert.equal(result.cleanup_complete, true);
  assert.ok(gestures.every(gesture => gesture.mock.callCount() === 0));
}

for (const params of [{node_ids: ['node-b', 'node-a']}, {node_id: 'node-a', port_kind: 'table'}]) {
  test('refuses selecting an export target with Quick Preview docked (' + Object.keys(params)[0] + ')', async t => {
    const f = interactiveFixture();
    f.entries[0].node.FIconCls = 'bg-vendor-icon-exportexcelfile';
    await success(f, 'open', {node_id: 'node-b'});
    await assertExportRefused(t, f, 'select_canvas', params);
  });
}

for (const params of [{trigger: 'splitter'}, {trigger: 'f3', keep_selection: true},
  {trigger: 'f3', node_ids: ['node-b']}]) {
  test('refuses opening Quick Preview with an export node already selected (' + JSON.stringify(params) + ')', async t => {
    const f = interactiveFixture();
    f.entries[0].node.FIconCls = 'bg-vendor-icon-exportnative';
    const selected = await success(f, 'select_canvas', {node_ids: ['node-a']});
    assert.deepEqual(selected.selected_canvas_nodes, ['node-a']);
    assert.equal(selected.visible, false);
    await assertExportRefused(t, f, 'open', params);
  });
}

for (const [action, params] of [['select_tab', {tab_index: 1}], ['set_placement', {placement: 'dock_bottom'}]]) {
  test('refuses ' + action + ' on a collapsed Quick Preview retaining an export node', async t => {
    const f = interactiveFixture();
    await success(f, 'open', {node_id: 'node-a'});
    await success(f, 'set_placement', {placement: 'collapse_splitter'});
    f.entries[0].node.FIconCls = 'bg-vendor-icon-exporttextfile';
    await assertExportRefused(t, f, action, params);
  });
}

test('opens the splitter on a fresh session and uses F3 for an explicitly selected port', async () => {
  const f = interactiveFixture();
  const panel = await success(f, 'open', {trigger: 'splitter'});
  assert.equal(panel.state, 'no_selection');
  assert.equal(panel.placement, 'docked_bottom');
  const port = await success(f, 'open', {trigger: 'f3', node_id: 'node-a', port_kind: 'table', port_index: 1});
  assert.equal(port.active_port_guid, 'node-a-1');
  const collapsed = await success(f, 'set_placement', {placement: 'collapse_splitter'});
  assert.equal(f.panel.checkVisibility(), false);
  assert.equal(collapsed.panel_collapsed, true);
  assert.equal(collapsed.state, 'closed');
});

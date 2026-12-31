import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const file = '/Samples/methods.lgp';
const globalId = '874f0000-0000-4000-8000-000000000001';
const form = 'MF;TF-7;PublishedPackagesListForm';
const commands = ['btnAdd', 'btnRefresh', 'btnEdit', 'btnUpdatePublication', 'btnFinish'];
const selectionOfRoot = [{file_name: file, leaf: false, global_node_id: null}];
const identity = {document_id: 'doc-1', workflow_id: 'wf-1'};
const clearAfterClose = mask => setImmediate(() => mask.remove());

function useFixtureClock(fixture) {
  let now = Date.now();
  fixture.globals.Date = {now: () => now};
  fixture.globals.setTimeout = (callback, ms) => {
    now += ms;
    queueMicrotask(callback);
  };
}

function animatePublication(f, {afterExpand, collapseDuration = 160} = {}) {
  const {root, events, treeView} = f;
  const {expand, collapse} = root;
  let transition;
  let endsAt;
  let signaled = false;
  function transitioning() {
    if (!transition) return false;
    if (f.globals.Date.now() < endsAt) return true;
    events.push(transition + '_finished');
    transition = null;
    signaled = false;
    return false;
  }
  Object.defineProperty(root, 'isExpandingOrCollapsing', {get: () => transitioning() && signaled});
  root.expand = () => {
    events.push('expand');
    expand.call(root);
    transition = 'expand';
    endsAt = f.globals.Date.now() + 160;
    afterExpand?.();
  };
  root.collapse = () => {
    if (transitioning()) {
      events.push('ignored_collapse');
      return;
    }
    events.push('collapse');
    collapse.call(root);
    transition = 'collapse';
    endsAt = f.globals.Date.now() + collapseDuration;
  };
  // The view signals a transition before dispatching it to the record.
  for (const action of ['expand', 'collapse']) {
    const dispatch = treeView[action];
    treeView[action] = record => {
      if (record.isExpandingOrCollapsing) return;
      signaled = true;
      dispatch(record);
    };
  }
}

function registryFixture({selectMethod = false, expanded = true, existingTab = false,
  changeRegistry = false, selectWrongRoot = false, onMaskedReturn, materializeRow,
  clearMethodSelection = false, onMethodClick} = {}) {
  const f = createStudioFixture({readOnly: true});
  f.globals.setTimeout = setTimeout;
  f.page.evaluate = async expression => structuredClone(await runInNewContext(expression, f.globals));
  const events = [];
  const method = {data: {leaf: true, GlobalNodeID: globalId, Name: 'Method'}};
  const sibling = {data: {leaf: true, GlobalNodeID: 'other-method', Name: 'Method'}};
  const root = {
    data: {leaf: false, FileName: file, Name: 'methods'},
    childNodes: [sibling, method],
    expanded,
    isExpanded() { return this.expanded; },
    expand() { this.expanded = true; leafRow.style.display = ''; },
    collapse() { this.expanded = false; leafRow.style.display = 'none'; },
  };
  const other = {
    data: {leaf: false, FileName: '/Other/methods.lgp', Name: 'methods'},
    childNodes: [{data: {...method.data}}],
    isExpanded: () => false,
  };
  const roots = [other, root];
  const view = f.addElement(f.document.body, 'div', {tid: form});
  const registry = {Controller: {FController: {FView: {el: {dom: view}}}}};
  let active = f.card;
  let selected = [root];
  let returnMask;
  view.style.display = 'none';
  const workspace = {
    items: {items: existingTab ? [f.card, registry] : [f.card]},
    getActiveTab: () => active,
    setActiveTab(tab) {
      if (onMaskedReturn && !returnMask && active === registry && tab === f.card) {
        returnMask = f.addElement(f.document.body, 'div', {className: 'x-mask'});
      }
      active = tab;
      view.style.display = tab === registry ? '' : 'none';
      f.tab.classList[tab === f.card ? 'add' : 'remove']('x-tab-active');
    },
  };
  f.main.Items.Workspace = workspace;
  registry.Controller.Close = () => {
    events.push('close_registry');
    workspace.items.items.splice(workspace.items.items.indexOf(registry), 1);
    view.remove();
    if (returnMask?.isConnected) onMaskedReturn(returnMask);
  };
  const toolbar = f.addElement(f.document.body, 'button', {tid: 'MF;cntMain;tlbMainToolbar;btnWebService'});
  toolbar.rect = {x: 400, y: 20, width: 100, height: 24};
  toolbar.click = () => {
    if (!workspace.items.items.includes(registry)) workspace.items.items.push(registry);
    if (!view.isConnected) f.document.body.appendChild(view);
    workspace.setActiveTab(registry);
  };

  const buttons = Object.fromEntries(commands.map(name => {
    const element = f.addElement(view, 'button', {tid: form + ';' + name, ext: {}});
    element.click = () => events.push(name);
    return [name, element];
  }));
  const save = f.addElement(f.document.body, 'button', {tid: 'MF;btnSave'});
  save.click = () => events.push('Save');
  const saveAs = f.addElement(f.document.body, 'button', {tid: 'MF;btnSaveAs'});
  saveAs.click = () => events.push('Save As');

  const rows = new Map();
  const grid = f.addElement(view, 'div', {tid: form + ';trpPublishedPackagesList', ext: {
    ensureVisible(record, options) {
      assert.deepEqual(structuredClone(options), {animate: false, select: false, focus: false});
      assert.ok(record === method || record === root);
      events.push(record === method ? 'scroll_method' : 'scroll_root');
      queueMicrotask(() => {
        if (materializeRow(record, roots) !== false) tree.appendChild(rows.get(record));
      });
    },
  }});
  const tree = f.addElement(grid, 'div', {tid: form + ';trpPublishedPackagesList;tree', ext: {
    expand(record) {
      assert.equal(record, root);
      record.expand();
    },
    collapse(record) {
      assert.equal(record, root);
      record.collapse();
    },
    getStore: () => store,
    getSelectionModel: () => ({getSelection: () => selected}),
    getNode: record => rows.get(record)?.isConnected ? rows.get(record) : null,
  }});
  const treeView = f.components.get(tree.id);
  const store = {isLoading: () => false, getRoot: () => ({childNodes: roots})};
  tree.rect = {x: 250, y: 100, width: 220, height: 160};
  function row(record, tid, y, onClick) {
    const item = f.addElement(tree, 'div');
    const cell = f.addElement(item, 'td', {tid});
    cell.rect = {x: 270, y, width: 120, height: 24};
    cell.click = onClick;
    rows.set(record, item);
    return item;
  }
  row(other, 'colLabel_Root>0', 110, () => events.push('wrong_root'));
  row(root, 'colLabel_Root>1', 140, () => {
    events.push('root');
    selected = [selectWrongRoot ? other : root];
    f.components.get(buttons.btnEdit.id).disabled = true;
  });
  row(sibling, 'colLabel_Root>1>0', 170, () => events.push('wrong_method'));
  const leafRow = row(method, 'colLabel_Root>1>1', 200, () => {
    events.push('method');
    if (selectMethod) selected = [method];
    if (clearMethodSelection) selected = [];
    if (changeRegistry) other.data.Comment = 'Changed externally';
    onMethodClick?.(store);
  });
  if (!expanded) leafRow.style.display = 'none';
  if (materializeRow) {
    leafRow.remove();
    rows.get(root).remove();
  }
  return {...f, registry, workspace, treeView, root, method, roots, buttons, events};
}

async function run(fixture, verifyOnly = false, operationId = 'ws-88') {
  const op = findStudioOp('dock_web_method_selection');
  assert.ok(op, 'WS-88 requires a registered method-selection operation');
  const request = {operation_id: operationId, ...identity,
    file_name: file, global_node_id: globalId};
  validateActionParameters(op.tool.inputSchema, request);
  const prepared = op.prepare(request, fixture.workspaceContext);
  const task = {...prepared.browserTask, operationId: request.operation_id,
    deadline: (fixture.globals.Date ?? Date).now() + 5000};
  const code = verifyOnly ? op.verifyCode(task) : 'async page => ' + op.browserCode(task);
  const result = structuredClone(await runInNewContext(code)(fixture.page));
  if (result.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, result.output, 'output');
  op.validateReceipt(prepared, result);
  return result;
}

test('reads actual selection and five command states after each click, then restores the workflow', async () => {
  const f = registryFixture({onMaskedReturn: clearAfterClose});
  f.buttons.btnFinish.style.display = 'none';
  const result = await run(f);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  const output = result.output;
  assert.equal(output.file_name, file);
  assert.equal(output.global_node_id, globalId);
  assert.deepEqual(output.after_method.selection, selectionOfRoot);
  assert.deepEqual(output.after_root.selection, selectionOfRoot);
  assert.deepEqual(output.after_method.buttons, {
    btnAdd: {visible: true, disabled: false},
    btnRefresh: {visible: true, disabled: false},
    btnEdit: {visible: true, disabled: false},
    btnUpdatePublication: {visible: true, disabled: false},
    btnFinish: {visible: false, disabled: true},
  });
  assert.deepEqual(output.after_root.buttons, {...output.after_method.buttons, btnEdit: {visible: true, disabled: true}});
  assert.equal(output.registry_unchanged, true);
  assert.equal(output.workflow_restored, true);
  assert.equal(output.package_saved, false);
  assert.equal(result.effect_possible, false);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.deepEqual(f.workspace.items.items, [f.card]);
  assert.deepEqual(await run(f, true), result);
  assert.deepEqual(f.events, ['method', 'root', 'close_registry']);
});

test('reports the leaf when Studio selects it and restores a temporarily expanded publication', async () => {
  const f = registryFixture({selectMethod: true, expanded: false, existingTab: true});
  const result = await run(f);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.after_method.selection, [{file_name: file, leaf: true, global_node_id: globalId}]);
  assert.deepEqual(result.output.after_root.selection, selectionOfRoot);
  assert.equal(f.root.isExpanded(), false);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.deepEqual(f.workspace.items.items, [f.card, f.registry]);
  assert.deepEqual(f.events, ['method', 'root']);
});

test('materializes the offscreen method and root before clicking each target', async () => {
  const f = registryFixture({materializeRow: () => true});
  useFixtureClock(f);
  const result = await run(f);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.after_root.selection, selectionOfRoot);
  assert.deepEqual(f.events, ['scroll_method', 'method', 'scroll_root', 'root', 'close_registry']);
});

test('waits for expand before either click and collapse before returning, with empty method selection', async () => {
  const f = registryFixture({expanded: false, clearMethodSelection: true});
  useFixtureClock(f);
  animatePublication(f);
  const result = await run(f);
  assert.deepEqual(f.events, [
    'expand', 'expand_finished', 'method', 'root', 'collapse', 'collapse_finished', 'close_registry',
  ]);
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.deepEqual(result.output.after_method.selection, []);
  assert.deepEqual(result.output.after_root.selection, selectionOfRoot);
  assert.equal(f.root.isExpanded(), false);
  assert.equal(f.workspace.getActiveTab(), f.card);
});

test('refuses to open a collapsed publication when the tree view cannot restore it', async () => {
  const f = registryFixture({expanded: false});
  delete f.treeView.collapse;
  const result = await run(f);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'WEB_METHOD_SELECTION_NOT_CONFIRMED');
  assert.match(result.error.message, /\bwait_root\b/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.root.isExpanded(), false);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.deepEqual(f.events, ['close_registry']);
});

test('refuses a method replaced during expansion and waits to restore the original publication', async () => {
  const f = registryFixture({expanded: false});
  useFixtureClock(f);
  animatePublication(f, {afterExpand() {
    f.root.childNodes[1] = {...f.method};
  }});
  const result = await run(f);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'WEB_PUBLICATION_REGISTRY_CHANGED');
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.root.isExpanded(), false);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.deepEqual(f.events, ['expand', 'expand_finished', 'collapse', 'collapse_finished', 'close_registry']);
});

test('reports incomplete cleanup when restoring the publication gets stuck in collapse', async () => {
  const f = registryFixture({expanded: false, selectWrongRoot: true});
  useFixtureClock(f);
  animatePublication(f, {collapseDuration: Infinity});
  const result = await run(f);
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.cleanup_complete, false);
  assert.equal(result.error.code, 'WEB_METHOD_SCENARIO_RETURN_UNCONFIRMED');
  assert.match(result.error.message, /\bwait_collapse\b/);
  assert.equal(f.root.isExpanded(), false);
  assert.equal(f.workspace.getActiveTab(), f.registry);
  assert.equal((await run(f, true)).status, 'AMBIGUOUS');
  assert.deepEqual(f.events, ['expand', 'expand_finished', 'method', 'root', 'collapse']);
});

test('reports wait_collapse when collapse settles only in the cleanup window', async () => {
  const f = registryFixture({expanded: false});
  useFixtureClock(f);
  animatePublication(f, {collapseDuration: 3600});
  const result = await run(f);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'WEB_METHOD_SELECTION_NOT_CONFIRMED');
  assert.match(result.error.message, /\bwait_collapse\b/);
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.deepEqual(f.events, [
    'expand', 'expand_finished', 'method', 'root', 'collapse', 'collapse_finished', 'close_registry',
  ]);
});

test('reports observe_root if the tree stops being observable after the method click', async () => {
  const f = registryFixture({onMethodClick(store) { store.isLoading = () => true; }});
  useFixtureClock(f);
  const result = await run(f);
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'WEB_METHOD_SELECTION_NOT_CONFIRMED');
  assert.match(result.error.message, /\bobserve_root\b/);
  assert.equal(result.cleanup_complete, true);
  assert.deepEqual(f.events, ['method', 'close_registry']);
});

test('refuses to click an offscreen row after the tree changes or the row stays unavailable', async () => {
  const changed = registryFixture({materializeRow: (_record, roots) => {
    roots[0].data.Comment = 'Changed while scrolling';
  }});
  useFixtureClock(changed);
  const refusal = await run(changed);
  assert.equal(refusal.status, 'NOT_APPLIED');
  assert.equal(refusal.error.code, 'WEB_PUBLICATION_REGISTRY_CHANGED');
  assert.deepEqual(changed.events, ['scroll_method', 'close_registry']);

  const unavailable = registryFixture({materializeRow: record => record.data.leaf});
  useFixtureClock(unavailable);
  const timeout = await run(unavailable);
  assert.equal(timeout.status, 'NOT_APPLIED');
  assert.equal(timeout.error.code, 'WEB_METHOD_SELECTION_NOT_CONFIRMED');
  assert.match(timeout.error.message, /\bwait_root\b/);
  assert.deepEqual(unavailable.events, ['scroll_method', 'method', 'scroll_root', 'close_registry']);
});

test('preserves the missing-publication refusal after the return mask clears and admits the next list', async () => {
  const f = registryFixture({onMaskedReturn: clearAfterClose});
  const runtime = createActionRuntime({
    pinned: {actions: new Map(), selectors: new Map()},
    studioWorkspace: f.workspaceContext.studioWorkspace,
    execute: code => runInNewContext(code)(f.page),
  });
  const result = await runtime.runStudioOp(findStudioOp('dock_web_method_selection'), {
    ...identity, operation_id: 'ws-88', file_name: '/Samples/missing.lgp', global_node_id: globalId,
  });
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'WEB_PUBLICATION_TARGET_NOT_UNIQUE');
  assert.equal(result.cleanup_complete, true);
  assert.equal(f.workspace.getActiveTab(), f.card);
  assert.deepEqual(f.workspace.items.items, [f.card]);
  assert.deepEqual(f.events, ['close_registry']);

  const next = await runtime.runStudioOp(findStudioOp('dock_web_services'), {
    ...identity, operation_id: 'next-list', command: 'list',
  });
  assert.equal(next.status, 'SUCCEEDED', JSON.stringify(next));
  assert.equal(next.output.publication_count, 2);
  assert.deepEqual(f.events, ['close_registry', 'close_registry']);
});

test('verifies the original result without repeating events after the return mask times out', async () => {
  let mask;
  const f = registryFixture({onMaskedReturn: shownMask => { mask = shownMask; }});
  useFixtureClock(f);
  const deadline = f.globals.Date.now() + 5000;
  const result = await run(f);
  assert.equal(f.globals.Date.now(), deadline);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WEB_METHOD_SCENARIO_RETURN_UNCONFIRMED');
  assert.equal(result.cleanup_complete, false);
  assert.equal((await run(f, true)).status, 'AMBIGUOUS');

  mask.remove();
  assert.equal((await run(f, true, 'another-op')).status, 'AMBIGUOUS');

  f.workspace.items.items.push(f.registry);
  assert.equal((await run(f, true)).status, 'AMBIGUOUS');
  f.workspace.items.items.pop();

  const replacement = {...f.card};
  f.workspace.items.items.push(replacement);
  f.workspace.setActiveTab(replacement);
  f.tab.classList.add('x-tab-active');
  assert.equal((await run(f, true)).status, 'AMBIGUOUS');
  f.workspace.setActiveTab(f.card);
  f.workspace.items.items.pop();

  const proof = await run(f, true);
  assert.equal(proof.status, 'SUCCEEDED', JSON.stringify(proof));
  assert.equal(proof.cleanup_complete, true);
  assert.deepEqual(proof.output.after_root.selection, selectionOfRoot);
  assert.equal(proof.output.after_method.buttons.btnEdit.disabled, false);
  assert.equal(proof.output.after_root.buttons.btnEdit.disabled, true);

  const connection = f.main.FMapTree.FServerConnection;
  f.prepReceipt.stepSession.nativeSession = connection.Session = {id: 'replacement-session'};
  assert.equal((await run(f, true)).status, 'AMBIGUOUS');
  assert.deepEqual(f.events, ['method', 'root', 'close_registry']);
});

test('verification refuses when the native registry close never completed', async () => {
  const f = registryFixture();
  useFixtureClock(f);
  f.registry.Controller.Close = () => f.events.push('close_registry');
  const result = await run(f);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WEB_METHOD_SCENARIO_RETURN_UNCONFIRMED');
  assert.deepEqual(f.workspace.items.items, [f.card, f.registry]);
  assert.equal((await run(f, true)).status, 'AMBIGUOUS');
  assert.deepEqual(f.events, ['method', 'root', 'close_registry']);
});

test('leaves return unconfirmed if the workflow changes while the mask clears', async () => {
  const f = registryFixture({onMaskedReturn: mask => setImmediate(() => {
    f.controller.Node.data.node = {...f.workflow};
    mask.remove();
  })});
  const result = await run(f);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.error.code, 'WEB_METHOD_SCENARIO_RETURN_UNCONFIRMED');
  assert.equal(result.cleanup_complete, false);
  assert.deepEqual(f.events, ['method', 'root', 'close_registry']);
});

test('refuses duplicate publication paths and duplicate method IDs before either row click', async t => {
  for (const [label, duplicate, error] of [
    ['publication path', f => f.roots.push({...f.root, data: {...f.root.data}}), 'WEB_PUBLICATION_TARGET_NOT_UNIQUE'],
    ['method ID', f => f.root.childNodes.push({data: {...f.method.data}}), 'WEB_METHOD_TARGET_NOT_UNIQUE'],
  ]) {
    await t.test(label, async () => {
      const f = registryFixture();
      duplicate(f);
      const result = await run(f);
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, error);
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.equal(f.workspace.getActiveTab(), f.card);
      assert.deepEqual(f.events, ['close_registry']);
    });
  }
});

test('refuses a changed registry and a different selected publication root', async t => {
  for (const [options, error, clicks] of [
    [{changeRegistry: true}, 'WEB_PUBLICATION_REGISTRY_CHANGED', ['method']],
    [{selectWrongRoot: true}, 'WEB_PUBLICATION_ROOT_NOT_SELECTED', ['method', 'root']],
  ]) {
    await t.test(error, async () => {
      const f = registryFixture(options);
      const result = await run(f);
      assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
      assert.equal(result.error.code, error);
      assert.equal(result.cleanup_complete, true);
      assert.equal(f.workspace.getActiveTab(), f.card);
      assert.deepEqual(f.events, [...clicks, 'close_registry']);
    });
  }
});

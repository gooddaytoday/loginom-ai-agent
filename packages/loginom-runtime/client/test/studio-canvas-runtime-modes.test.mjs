import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {assertActionOutcome, validateActionParameters} from '../lib/action-catalog.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {redactCanvasDiagnostic} from '../lib/studio-ops/canvas-runtime-browser.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

for (const [area, modes] of Object.entries({
  submodel: ['inspect_command', 'safe_collapse', 'inspect_ports', 'reorder_port', 'delete_port', 'insert_port'],
  targets: ['read_target_config', 'set_save_own_configuration', 'configure_target', 'loop_threads', 'palette_navigate'],
  activation: ['inspect_nodes_state', 'read_batch_mode', 'configure_batch_mode', 'teach_node'],
  processes: ['panel', 'list', 'toggle_group', 'set_show_completed', 'delete_process', 'clear_terminated',
    'cancel_all', 'show_node', 'read_error_details'],
  preview: ['inspect', 'open', 'select_tab', 'set_view_mode', 'set_layout', 'select_canvas_target'],
})) {
  test(`Dock registers canvas runtime ${area} with all requested modes`, () => {
    const op = findStudioOp('dock_canvas_runtime_' + area);
    assert.ok(op);
    assert.deepEqual(op.tool.inputSchema.properties.mode.enum, modes);
    assert.equal(typeof op.validateReceipt, 'function');
    assert.match(op.tool.description, new RegExp(`references/studio/canvas-runtime-${area}\\.md`));
  });
}

function fixture(readOnly = false, {requireRightPress = false} = {}) {
  const f = createStudioFixture({readOnly});
  const screen = 'MF;TF-1;ModelForm';
  let y = 55;
  function dom(root, tid, options = {}) {
    const {click, event, tag = 'div', ...config} = options;
    const element = f.addElement(root, tag, {tid, ext: {}, ...config});
    element.rect = {x: 400, y: y++, width: 145, height: 1};
    const matches = element.matches.bind(element);
    element.matches = selector => selector.split(',').some(part => {
      const suffix = /^\[data-tid\$="([^"]*)"\]$/.exec(part.trim());
      return suffix ? element.getAttribute('data-tid')?.endsWith(suffix[1]) : matches(part);
    });
    element.querySelector = query => element.querySelectorAll(query)[0] ?? null;
    const visible = element.checkVisibility.bind(element);
    element.checkVisibility = () => visible() && (!element.parentElement || element.parentElement.checkVisibility());
    element.click = click ?? (() => {});
    element.focus = () => { f.document.activeElement = element; };
    element.dispatchEvent = e => { event?.(e); return true; };
    return element;
  }
  const mainRoot = dom(f.document.body, screen);
  const model = f.controller.FController;
  const canvas = dom(mainRoot, screen + ';cmpDiagram');
  canvas.scrollLeft = canvas.scrollTop = 0;
  let cells = [];
  const node = {
    FGuid: 'own', FStatus: 4, FIconCls: 'bg-vendor-icon-neuralnet', FRunning: false,
    FCell: {}, FPorts: [], FLabel: {FRawValue: 'Learning'},
    data: {Status: 4, BatchProcOverrideMode: 0, BatchProcModes: 3},
  };
  const rightPress = [];
  const rect = dom(canvas, screen + ';Graph;Learning', {event: e => {
    rightPress.push([e.type, e.button, e.buttons]);
    if (requireRightPress ? e.type === 'mouseup' && rightPress.some(event => event[0] === 'mousedown')
      : e.type === 'contextmenu') {
      cells = [node.FCell];
      model.FNodeContextMenu.el.dom.style.display = 'block';
    }
  }});
  const graph = {
    container: canvas, model: {},
    view: {getState: () => ({shape: {node: rect}})},
    getCellAt: () => node.FCell, getSelectionCells: () => cells,
    setSelectionCells: next => { cells = next; },
  };
  const diagram = {
    FmxGraph: graph, FNodes: {FCollection: [node]}, FLinks: {FCollection: []},
    GetSelectedNodes: () => cells.includes(node.FCell) ? [node] : [],
    SelectItems: list => { cells = list.map(node => node.FCell); },
  };
  model.FDiagram = diagram;
  model.FView = {el: {dom: mainRoot}};
  const native = el => f.components.get(el.id);
  const hide = el => { el.style.display = 'none'; };
  const show = el => { el.style.display = 'block'; };
  const event = class { constructor(type, data) { Object.assign(this, {type}, data); } };
  const page = {
    evaluate: async expression => structuredClone(await runInNewContext(expression, {
      ...f.globals, setTimeout, structuredClone, MouseEvent: event, KeyboardEvent: event,
    })),
  };
  let operation = 0;
  async function call(area, mode, props = {}, budget = 650, verifyOnly = false) {
    const op = findStudioOp('dock_canvas_runtime_' + area);
    const request = {operation_id: 'test-' + ++operation, document_id: 'doc-1', workflow_id: 'wf-1', mode, ...props};
    validateActionParameters(op.tool.inputSchema, request);
    const {browserTask} = op.prepare(request, f.workspaceContext);
    const task = {...browserTask, deadline: Date.now() + budget, operationId: request.operation_id};
    const result = verifyOnly ? await new Function('return ' + op.verifyCode(task))()(page)
      : await new Function('page', 'return ' + op.browserCode(task))(page);
    if (result.status === 'SUCCEEDED') validateActionParameters(op.action.output_schema, result.output, 'output');
    op.validateReceipt({parameters: request}, result);
    assert.equal(result.output.package_saved, false);
    return result;
  }
  function dialog(message, {yes, no, ok} = {}) {
    const root = dom(f.document.body, 'dialog', {className: 'x-message-box'});
    dom(root, 'msgbox;cnt;cnt', {text: message});
    for (const [name, handler] of Object.entries({yes, no, ok})) {
      if (handler) dom(root, 'msgbox;tlb;' + name, {click() { handler(); hide(root); }});
    }
    return root;
  }
  function field(root, tid, value, options = {}) {
    const element = dom(root, tid, options);
    const cmp = native(element);
    cmp.getValue = () => value;
    cmp.setValue = next => { value = next; options.change?.(next); };
    return cmp;
  }
  return {...f, screen, mainRoot, rightPress, model, canvas, node, diagram, graph, dom, native, hide, show, page, call, dialog, field,
    verify: (area, mode, props) => call(area, mode, props, 650, true)};
}

function processFixture({showCompleted = true, removeHiddenHistory = false, onCancel, closeOnUnpin = false} = {}) {
  const f = fixture();
  f.globals.bg.ObjectEqualsCached = (left, right) => left === right;
  const items = [];
  const panel = f.dom(f.document.body, 'ConsoleForm');
  const panelCmp = f.native(panel);
  const tree = f.dom(panel, 'ConsoleForm;ProgressForm;trpProgress');
  const grid = f.native(tree);
  const root = {childNodes: items, data: {}};
  const store = {getRoot: () => root, isLoading: () => false};
  const actions = {menus: 0, confirmed: 0, click: 0};
  const menu = f.dom(f.document.body, 'mnContextMenu', {className: 'x-menu'});
  const nativeMenu = f.native(menu);
  f.hide(menu);
  nativeMenu.hide = () => f.hide(menu);
  const showMenu = () => { actions.menus++; f.show(menu); };
  const panelMenuEvents = [];
  tree.dispatchEvent = e => {
    panelMenuEvents.push([e.type, e.button]);
    if (e.type === 'contextmenu') showMenu();
  };
  let selected, completed = showCompleted;
  const nodes = new Map();
  grid.getStore = () => store;
  grid.getView = () => ({
    el: {dom: tree}, getNode: row => nodes.get(row), getRecord: el => [...nodes].find(([, v]) => v === el)?.[0],
  });
  grid.getSelection = () => selected ? [selected] : [];
  grid.getSelectionModel = () => ({
    select: ([row]) => { selected = row; },
    deselectAll: () => { selected = undefined; },
  });
  function process(id, data, parent = root) {
    const row = {data: {id, ...data}, parentNode: parent, childNodes: []};
    parent.childNodes.push(row);
    let expanded = true;
    row.isExpanded = () => expanded;
    row.expand = () => { expanded = true; row.childNodes.forEach(child => sync(child)); };
    row.collapse = () => { expanded = false; row.childNodes.forEach(child => sync(child)); };
    const element = f.dom(tree, 'row-' + id, {event(e) {
      if (e.type === 'contextmenu') showMenu();
      if (e.type === 'mousedown') selected = row;
    }, click: () => { selected = row; }});
    nodes.set(row, element);
    return row;
  }
  function sync(row) {
    const group = row.parentNode === root ? row : row.parentNode;
    const element = nodes.get(row);
    if ((completed || group.data.Status === 1) && (group === row || group.isExpanded())) f.show(element);
    else f.hide(element);
  }
  const progress = {Items: {trpProgress: grid, mnContextMenu: nativeMenu}, FTreeStore: store};
  panelCmp.Controller = {View: panelCmp, FProgressForm: progress};
  f.main.FConsolePanel = panelCmp;
  const controls = new Map();
  nativeMenu.getComponent = name => controls.get(name);
  function command(name, handler) {
    const el = f.dom(menu, 'mnContextMenu;' + name, {click() {
      actions.click++;
      nativeMenu.hide();
      handler();
    }});
    const cmp = f.native(el);
    controls.set(name, cmp);
    return cmp;
  }
  const cancel = command('mniCancelAllProcesses', () => f.dialog('Отменить все процессы?', {
    yes() {
      actions.confirmed++;
      for (const row of items.flatMap(row => [row, ...row.childNodes])) {
        if (row.data.CanCancelProcess) Object.assign(row.data, {Status: 4, CanCancelProcess: false});
      }
      onCancel?.();
    },
    no() { actions.confirmed++; },
  }));
  function erase(row) {
    const list = row.parentNode.childNodes;
    list.splice(list.indexOf(row), 1);
    nodes.get(row).remove();
  }
  command('mniDelete', () => erase(selected));
  command('mniClearTerminatedProcesses', () => f.dialog('Очистить завершённые процессы?', {
    yes: () => items.filter(row => row.data.CanDeleteProcess).forEach(erase),
    no() {},
  }));
  const toggle = command('mniShowCompletedProcesses', () => {
    toggle.checked = completed = !completed;
    if (!completed && removeHiddenHistory) items.filter(row => row.data.CanDeleteProcess).forEach(erase);
    for (const row of items.flatMap(row => [row, ...row.childNodes])) sync(row);
  });
  toggle.checked = completed;
  command('mniShowNodeToProcess', () => f.diagram.SelectItems([f.node], []));
  command('mniShowErrorDetails', () => {
    const dialog = f.dialog('Ошибка', {ok() {}});
    f.dom(dialog, 'msgbox;cnt;cnt;MessagesView', {text: 'authorization: Bearer fake-value\nошибка /tmp/fixture.txt'});
  });
  let pinGestures = 0;
  const btnUnpin = f.dom(panel, 'ConsoleForm;btnUnpin', {click() {
    pinGestures++;
    f.hide(btnUnpin);
    f.show(btnPin);
  }});
  const btnPin = f.dom(panel, 'ConsoleForm;btnPin', {click() {
    pinGestures++;
    f.show(btnUnpin);
    f.hide(btnPin);
    if (closeOnUnpin) f.hide(panel);
  }});
  f.hide(btnPin);
  const pin = f.native(btnPin), unpin = f.native(btnUnpin);
  Object.defineProperty(pin, 'hidden', {get: () => btnPin.style.display === 'none'});
  Object.defineProperty(unpin, 'hidden', {get: () => btnUnpin.style.display === 'none'});
  panelCmp.Controller.Items = {btnPin: pin, btnUnpin: unpin};
  f.dom(panel, 'ConsoleForm;btnClose', {click: () => f.hide(panel)});
  f.dom(f.document.body, 'MF;MainForm;btnProgress', {click: () => f.show(panel)});
  function group(proxy = f.node.data) {
    const parent = process('1', {HasParentProcess: false, loaded: true, CanCancelProcess: true, Status: 1});
    process('1.1', {ModelNode: proxy, HasParentProcess: true, CanCancelProcess: true, Status: 1}, parent);
    f.node.FRunning = true;
    return parent;
  }
  return {...f, actions, process, group, menu, cancel, btnPin, btnUnpin, panelMenuEvents, pinGestures: () => pinGestures};
}

test('SCNC-222 refuses foreign, unloaded and unexpected root/child IDs before opening a menu', async () => {
  for (const mode of ['foreign', 'unloaded', 'foreign_finished_child', 'no_running_owner', 'unlisted_root', 'unlisted_child']) {
    const f = processFixture();
    const parent = f.group(mode === 'foreign' ? {} : f.node.data);
    if (mode === 'unloaded') parent.data.loaded = false;
    if (mode === 'foreign_finished_child') f.process('1.2', {ModelNode: {}, CanCancelProcess: false, Status: 3}, parent);
    if (mode === 'no_running_owner') f.node.FRunning = false;
    const ids = ['1', '1.1'].filter((_, i) => mode !== ['unlisted_root', 'unlisted_child'][i]);
    const result = await f.call('processes', 'cancel_all', {confirm: 'yes', allowed_process_ids: ids});
    assert.equal(result.status, 'NOT_APPLIED', mode);
    assert.equal(result.output.reason, 'FOREIGN_OR_UNEXPECTED_ACTIVE_PROCESS');
    assert.equal(result.effect_possible, false);
    assert.equal(f.actions.menus, 0);
  }
});

test('SCNC-222 declines an empty panel without a menu and distinguishes No and Yes', async () => {
  const empty = processFixture();
  empty.cancel.disabled = true;
  const refusal = await empty.call('processes', 'cancel_all', {confirm: 'yes', allowed_process_ids: ['1']});
  assert.equal(refusal.status, 'NOT_APPLIED');
  assert.equal(refusal.output.reason, 'NO_CANCELLABLE_PROCESS');
  assert.equal(empty.actions.menus, 0);
  for (const confirm of ['no', 'yes']) {
    const f = processFixture();
    const parent = f.group();
    const result = await f.call('processes', 'cancel_all', {confirm, allowed_process_ids: ['1', '1.1']});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.confirmed, confirm === 'yes');
    assert.equal(parent.data.Status, confirm === 'yes' ? 4 : 1);
    assert.deepEqual(f.actions, {menus: 1, confirmed: 1, click: 1});
  }
});

test('cancel_all accepts a child canceled by its parent after records are refreshed', async () => {
  const f = processFixture({onCancel() {
    const [child] = parent.childNodes.splice(0, 1);
    f.process('1.1', {...child.data, Status: 6}, parent);
  }});
  const parent = f.group();

  const result = await f.call('processes', 'cancel_all', {confirm: 'yes', allowed_process_ids: ['1', '1.1']}, 250);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.confirmed, true);
  assert.deepEqual(result.output.affected_process_ids, ['1', '1.1']);
});

for (const [label, {showCompleted = false, stopNode = true, remaining, status}] of [
  ['waits for the owner to stop after cancellation is filtered out', {status: 'SUCCEEDED'}],
  ['stays ambiguous if the filtered owner never stops', {stopNode: false, status: 'AMBIGUOUS'}],
  ['stays ambiguous if the rows disappear with history visible', {showCompleted: true, status: 'AMBIGUOUS'}],
  ['stays ambiguous if a refreshed row for the same model is still active', {remaining: 'cached', status: 'AMBIGUOUS'}],
  ['stays ambiguous if RPC identifies an uncached active row as the same model', {remaining: 'rpc', status: 'AMBIGUOUS'}],
  ['stays ambiguous if an uncached active row cannot be identified', {remaining: 'unverified', status: 'AMBIGUOUS'}],
  ['confirms cancellation when RPC identifies the remaining active row as foreign', {remaining: 'foreign', status: 'SUCCEEDED'}],
]) {
  test(`cancel_all ${label}`, async () => {
    const f = processFixture({showCompleted, onCancel() {
      parent.parentNode.childNodes.length = 0;
      if (remaining) {
        const proxy = {};
        const sameModel = (left, right) => [left, right].includes(proxy) && [left, right].includes(f.node.data);
        f.globals.bg.ObjectEqualsCached = (left, right) => {
          if (remaining !== 'cached') throw Error('Значение ObjectId не закэшировано');
          return sameModel(left, right);
        };
        if (remaining === 'rpc' || remaining === 'foreign') {
          f.globals.bg.ObjectEquals = async (left, right) => remaining === 'rpc' && sameModel(left, right);
        }
        f.process('2', {Status: 2, ModelNode: proxy});
      }
      if (stopNode) {
        let observations = 0;
        store.isLoading = () => {
          if (++observations === 2) f.node.FRunning = false;
          return false;
        };
      }
    }});
    const parent = f.group();
    const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;

    const result = await f.call('processes', 'cancel_all', {confirm: 'yes', allowed_process_ids: ['1', '1.1']}, 300);
    assert.equal(result.status, status);
    assert.deepEqual(f.actions, {menus: 1, confirmed: 1, click: 1});
    assert.equal(f.node.FRunning, !stopNode);
    if (status === 'SUCCEEDED') assert.deepEqual(result.output.affected_process_ids, ['1', '1.1']);
  });
}

test('SCNC-215 uses Studio ConsoleForm pin state and skips redundant pin gestures', async () => {
  const f = processFixture();
  for (const [action, pinned, gestures] of [
    ['inspect', false, 0], ['pin', true, 1], ['inspect', true, 1], ['pin', true, 1],
    ['unpin', false, 2], ['unpin', false, 2],
  ]) {
    const result = await f.call('processes', 'panel', {action});
    assert.equal(result.status, 'SUCCEEDED', action);
    assert.equal(result.output.pinned, pinned, action);
    assert.equal(f.pinGestures(), gestures, action);
  }
  f.native(f.btnUnpin).disabled = true;
  const disabled = await f.call('processes', 'panel', {action: 'pin'});
  assert.equal(disabled.status, 'NOT_APPLIED');
  assert.equal(disabled.effect_possible, false);
  assert.equal(f.pinGestures(), 2);
});

test('L4 unpin confirms Studio closed the panel and switched its pin controls', async () => {
  const f = processFixture({closeOnUnpin: true});
  assert.equal((await f.call('processes', 'panel', {action: 'pin'})).status, 'SUCCEEDED');
  const result = await f.call('processes', 'panel', {action: 'unpin'}, 200);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.open, false);
  assert.equal(result.output.pinned, false);
  assert.equal(f.main.FConsolePanel.Controller.Items.btnPin.hidden, true);
});

test('SCNC-215–227 observes process history, menus, groups, timestamps and redacted diagnostics', async () => {
  const f = processFixture();
  const row = f.process('9', {HasParentProcess: false, loaded: true, CanDeleteProcess: true, Status: 5});
  f.process('9.1', {ModelNode: f.node.data, Status: 5, FinishTime: '1899-12-30T00:00:00Z'}, row);
  for (const [action, expected] of [['inspect', true], ['close', false], ['open', true]]) {
    const result = await f.call('processes', 'panel', {action});
    assert.equal(result.status, 'SUCCEEDED', action);
    assert.equal(result.output.open, expected);
  }
  for (const expanded of [false, true]) {
    const toggle = await f.call('processes', 'toggle_group', {process_id: '9', expanded});
    assert.equal(toggle.status, 'SUCCEEDED');
    const list = await f.call('processes', 'list');
    assert.equal(list.status, 'SUCCEEDED');
    assert.equal(list.output.rows[1].visible_in_tree, expanded);
    assert.equal(list.output.rows[1].has_actual_finish_time, false);
  }
  for (const show_completed of [false, true]) {
    const result = await f.call('processes', 'set_show_completed', {show_completed});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.show_completed, show_completed);
  }
  const jump = await f.call('processes', 'show_node', {process_id: '9.1'});
  assert.equal(jump.output.node_id, 'own');
  const error = await f.call('processes', 'read_error_details', {process_id: '9.1'});
  assert.equal(error.status, 'SUCCEEDED');
  assert.doesNotMatch(error.output.message + error.output.stack, /fake-value|fixture\.txt/);
  const removed = await f.call('processes', 'delete_process', {process_id: '9'});
  assert.equal(removed.status, 'SUCCEEDED');
  f.process('10', {HasParentProcess: false, loaded: true, CanDeleteProcess: true, Status: 3});
  for (const confirm of ['no', 'yes']) {
    const result = await f.call('processes', 'clear_terminated', {confirm});
    assert.equal(result.status, 'SUCCEEDED');
    const history = await f.call('processes', 'list');
    assert.equal(history.output.rows.length, confirm === 'no' ? 1 : 0);
  }
});

test('set_show_completed keeps active groups when statuses 6 and 7 leave the store', async () => {
  const f = processFixture({removeHiddenHistory: true});
  f.group();
  for (const status of [6, 7]) f.process(String(status), {CanDeleteProcess: true, Status: status});

  const result = await f.call('processes', 'set_show_completed', {show_completed: false});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.show_completed, false);
  assert.deepEqual(result.output.rows.map(row => row.process_id), ['1', '1.1']);
});

test('process history uses ErrorDetails first and falls back to ErrorMessage', async () => {
  const f = processFixture();
  f.process('1', {Status: 5, ErrorDetails: 'Ошибка процесса', ErrorMessage: 'Общее сообщение'});
  f.process('2', {Status: 5, ErrorMessage: 'Прежний формат'});

  const result = await f.call('processes', 'list');
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.output.rows.map(row => row.error_message), ['Ошибка процесса', 'Прежний формат']);
});

for (const [label, raw, expected] of [
  ['an unquoted ODBC password before the final semicolon', 'Pwd=example&private-suffix;', 'Pwd= [redacted];'],
  ['an unquoted ODBC password before another field', 'Password=a,b)c; User=u', 'Password= [redacted]; User=u'],
  ['a braced ODBC password before another field', 'Pwd={example password}; Server=db', 'Pwd= [redacted]; Server=db'],
  ['a braced ODBC password', 'Pwd={example password};', 'Pwd= [redacted];'],
  ['an escaped ODBC closing brace', 'Pwd={a}}b c};', 'Pwd= [redacted];'],
  ['a forward-slash UNC path', '//host/share/dir/secret.lgp', '[redacted-path]'],
  ['an escaped drive path', 'C:\\\\example\\\\summary.lgp', '[redacted-path]'],
  ['a comma in a UNC directory', '//host/share/Reports, 2026/summary.lgp', '[redacted-path]'],
  ['a field-like UNC directory', '//host/share/Reports, FY=2026/summary.lgp', '[redacted-path]'],
  ['a field-like UNC directory before a diagnostic field',
    '//host/share/Reports, FY=2026/summary.lgp; Код=2', '[redacted-path]; Код=2'],
  ['a credential-like UNC directory', '//host/share/Reports, token=example 2026/summary.lgp', '[redacted-path]'],
  ['a diagnostic field after a UNC path', '//host/share/file.lgp; Код=2', '[redacted-path]; Код=2'],
  ['UNC paths in semicolon-separated fields',
    'source=//host/share/Reports, 2026/summary.lgp; target=//host/share/Archive/summary.lgp; status=failed',
    'source=[redacted-path]; target=[redacted-path]; status=failed'],
  ['quoted values after a UNC path',
    'source=//host/share/Reports, 2026/summary.lgp, "status", "failed"',
    'source=[redacted-path]"status", "failed"'],
]) {
  test(`process history redacts ${label} in a diagnostic`, async () => {
    const f = processFixture();
    f.process('1', {Status: 5, ErrorDetails: raw});

    const result = await f.call('processes', 'list');
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.rows[0].error_message, expected);
  });
}

test('canvas diagnostics redact a braced Password before the shared redactor can split it', () => {
  const redact = text => text.replace(/Password=[ \t]*[^\s;}]+/, 'Password= [redacted]');
  assert.equal(redactCanvasDiagnostic('Password={a b c};', redact), 'Password= [redacted];');
});

test('toggle_group refuses a filtered completed group without changing its expansion', async t => {
  for (const panelOpen of [true, false]) {
    const f = processFixture();
    const group = f.process('9', {HasParentProcess: false, loaded: true, Status: 4});
    group.collapse();
    const filtered = await f.call('processes', 'set_show_completed', {show_completed: false});
    assert.equal(filtered.status, 'SUCCEEDED');
    assert.equal(filtered.output.rows[0].visible_in_tree, false);
    if (!panelOpen) assert.equal((await f.call('processes', 'panel', {action: 'close'})).output.open, false);
    const expand = t.mock.method(group, 'expand');
    const collapse = t.mock.method(group, 'collapse');

    const result = await f.call('processes', 'toggle_group', {process_id: '9', expanded: true});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.output.reason, 'PROCESS_GROUP_FILTERED_OUT');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(expand.mock.callCount(), 0);
    assert.equal(collapse.mock.callCount(), 0);
    assert.equal(group.isExpanded(), false);
    assert.equal((await f.call('processes', 'panel', {action: 'inspect'})).output.open, panelOpen);
  }
});

for (const [mode, process_id] of [['delete_process', '9'], ['show_node', '9.1'], ['read_error_details', '9.1']]) {
  for (const [panelOpen, indexed] of [[true, true], [true, false], [false, true], [false, false]]) {
    test(`${mode} refuses a filtered row with the panel initially ${panelOpen ? 'open' : 'closed'} (${indexed ? 'store index' : 'DOM'})`, async () => {
      const f = processFixture();
      const group = f.process('9', {HasParentProcess: false, loaded: true, CanDeleteProcess: true, Status: 5});
      f.process('9.1', {ModelNode: f.node.data, Status: 5}, group);
      const filtered = await f.call('processes', 'set_show_completed', {show_completed: false});
      assert.equal(filtered.status, 'SUCCEEDED');
      assert.equal(filtered.output.show_completed, false);
      assert.ok(filtered.output.rows.every(row => !row.visible_in_tree));
      f.actions.menus = 0;
      if (!panelOpen) assert.equal((await f.call('processes', 'panel', {action: 'close'})).output.open, false);

      const panel = f.main.FConsolePanel;
      const store = panel.Controller.FProgressForm.FTreeStore;
      if (indexed) store.indexOf = () => -1;
      let opened = false;
      store.isLoading = () => {
        const visible = panel.el.dom.checkVisibility();
        opened ||= visible;
        return !indexed && !visible;
      };
      const result = await f.call('processes', mode, {process_id});
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.output.reason, 'PROCESS_ROW_NOT_VISIBLE');
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.equal(f.actions.menus, 0);
      assert.equal(opened, panelOpen || !indexed);
      assert.equal(panel.el.dom.checkVisibility(), panelOpen);
    });
  }
}

for (const [mode, command] of [['show_node', 'mniShowNodeToProcess'], ['read_error_details', 'mniShowErrorDetails']]) {
  for (const panelOpen of [true, false]) {
    for (const outcome of ['visible', 'still hidden', 'command disabled']) {
      test(`${mode} handles a collapsed visible group (${panelOpen ? 'open' : 'closed'} panel, ${outcome})`, async t => {
        const f = processFixture();
        const group = f.process('9', {HasParentProcess: false, loaded: true, Status: 5});
        const child = f.process('9.1', {ModelNode: f.node.data, Status: 5}, group);
        group.collapse();
        const panel = f.main.FConsolePanel;
        const {FTreeStore: store, Items: {trpProgress: grid, mnContextMenu: menu}} = panel.Controller.FProgressForm;
        const view = grid.getView();
        const childVisible = () => group.isExpanded() && !store.updating && outcome !== 'still hidden';
        store.indexOf = row => row === group ? 0 : row === child && childVisible() ? 1 : -1;
        grid.getView = () => ({...view, getNode: row => row === child && !childVisible() ? null : view.getNode(row)});
        grid.ensureVisible = (row, {select, focus}) => {
          assert.equal(row, child);
          assert.equal(select, false);
          assert.equal(focus, false);
          store.updating = 1;
          group.isExpandingOrCollapsing = true;
          setTimeout(() => {
            group.expand();
            group.isExpandingOrCollapsing = false;
            store.updating = 0;
          }, 10);
        };
        const ensureVisible = t.mock.method(grid, 'ensureVisible');
        if (outcome === 'command disabled') menu.getComponent(command).disabled = true;
        if (!panelOpen) assert.equal((await f.call('processes', 'panel', {action: 'close'})).output.open, false);

        const result = await f.call('processes', mode, {process_id: '9.1'});
        assert.equal(ensureVisible.mock.callCount(), 1);
        assert.equal(f.menu.checkVisibility(), false);
        if (outcome === 'visible') {
          assert.equal(result.status, 'SUCCEEDED');
          assert.equal(result.output.process_id, '9.1');
          assert.equal(mode === 'show_node' ? result.output.node_id : result.output.process.status,
            mode === 'show_node' ? 'own' : 5);
          assert.equal(f.actions.click, 1);
        } else {
          assert.equal(result.status, 'NOT_APPLIED');
          assert.equal(result.output.reason, outcome === 'still hidden' ? 'PROCESS_ROW_NOT_VISIBLE' : 'PROCESS_COMMAND_UNAVAILABLE');
          assert.equal(result.effect_possible, false);
          assert.equal(result.cleanup_complete, true);
          assert.equal(f.actions.menus, outcome === 'still hidden' ? 0 : 1);
          assert.equal(f.actions.click, 0);
          assert.equal(group.isExpanded(), false);
          assert.equal(panel.el.dom.checkVisibility(), panelOpen);
          assert.deepEqual(grid.getSelection(), []);
        }
      });
    }
  }
}

for (const [mode, props] of [
  ['toggle_group', {process_id: '9', expanded: true}],
  ['delete_process', {process_id: '1'}],
  ['show_node', {process_id: '1.1'}],
  ['read_error_details', {process_id: '1.1'}],
]) {
  test(`${mode} restores an initially closed panel when its loaded tree disallows the command`, async () => {
    const f = processFixture();
    const group = f.process('1', {HasParentProcess: false, loaded: true, Status: 3, CanDeleteProcess: false});
    f.process('1.1', {ModelNode: {}, Status: 3}, group);
    assert.equal((await f.call('processes', 'panel', {action: 'close'})).output.open, false);
    const panel = f.main.FConsolePanel;
    panel.Controller.FProgressForm.FTreeStore.isLoading = () => !panel.el.dom.checkVisibility();

    const result = await f.call('processes', mode, props);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.output.reason, 'PROCESS_COMMAND_UNAVAILABLE');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(f.actions.menus, 0);
    assert.equal(panel.el.dom.checkVisibility(), false);
  });
}

function wizardFixture(f, makePage) {
  const close = root => {
    f.hide(root);
    f.controller.FController = f.model;
    f.controller.Node.data.node = f.workflow;
  };
  const button = f.dom(f.mainRoot, f.screen + ';btnSetup', {click() {
    const {app} = f.globals.bg;
    const owner = {FModelNode: f.node.data, ParentNode: f.workflow};
    f.controller.Node.data.node = Object.assign(new app.WizardTreeNode(), {ParentNode: owner});
    const root = f.dom(f.document.body, f.screen.replace(';ModelForm', ';WizrdMCF'));
    const controller = {
      FModelNode: f.node.data, FView: {el: {dom: root}}, FWizardItems: {FItems: []},
    };
    f.controller.FController = controller;
    const {pages, apply, changed, hideDone} = makePage(root, controller);
    controller.FWizardItems.FItems = pages.map(FWizard => ({FWizard}));
    f.dom(root, 'btnClose', {click() {
      if (changed?.()) f.dialog('Вы действительно хотите закрыть мастер настройки?', {yes: () => close(root)});
      else close(root);
    }});
    const done = f.dom(root, 'btnDone', {click: () => apply(() => close(root))});
    if (hideDone) f.hide(done);
  }});
  return button;
}

function loopPages(f, root, controller, validateTarget, showParams = () => {}, {
  intermediate, sharedCard, blocked, unmarkedKind, extraSteps = 0,
} = {}) {
  const names = ['LoopNodeWizard', 'LoopParamsWizard', 'LoopMappingWizard', 'DoneWizard'];
  if (intermediate) names.splice(1, 0, 'LoopKindWizard');
  names.splice(-1, 0, ...Array.from({length: extraSteps}, (_, i) => 'ExtraWizard-' + i));
  const pages = names.map(name => f.dom(root, name));
  if (unmarkedKind) {
    // The active Ext card may be reused while the controls within it change.
    pages[0].setAttribute('data-tid', 'target-page');
    const kind = pages[names.indexOf('LoopKindWizard')];
    kind.setAttribute('data-tid', 'kind-page');
    f.dom(pages[0], 'LoopNodeWizard;pnlNodesTree');
    f.dom(kind, 'LoopParamsWizard;pedLoopKind;ValueControl');
  }
  pages.slice(1).forEach(f.hide);
  let current = 0;
  controller.FCardLayout = {getActiveItem: () => sharedCard ? root : pages[current]};
  const next = f.dom(root, 'btnNext', {text: 'Далее', click() {
    if (current === 0 && !validateTarget(next)) return;
    f.hide(pages[current]);
    f.show(pages[++current]);
    if (blocked && names[current] === 'LoopKindWizard') f.native(next).disabled = true;
    if (names[current] === 'LoopParamsWizard') showParams();
    if (current === pages.length - 1) {
      f.hide(next);
      f.show(root.querySelector('[data-tid="btnDone"]'));
    }
  }});
}

function targetsFixture(reference = false, lazy = false, {
  loop = false, empty = false, forceWarning = false, warningInDom = false, navigation, submodelTarget = false,
  nativeBaseMatch, validationDialog = false,
} = {}) {
  const f = fixture();
  const first = {}, second = {};
  const submodel = {Component: {}};
  if (submodelTarget) second.BaseComponent = submodel.Component;
  if (nativeBaseMatch !== undefined) {
    second.BaseComponent = {};
    f.globals.bg.ObjectEquals = async (left, right) =>
      nativeBaseMatch && left === second.BaseComponent && right === submodel.Component;
    f.globals.bg.ObjectEqualsCached = (left, right) => {
      if (left === second.BaseComponent && right === submodel.Component) {
        throw Error('Значение ObjectId не закэшировано');
      }
      return false;
    };
  }
  f.node.FLabel.FRawValue = empty ? 'No target' : 'A';
  f.node.data.Status = 1;
  const native = {ReferencedVendor: empty ? null : first, ReferencedNode: first, SaveOwnConfiguration: false};
  let warningAcknowledgments = 0;
  const setup = wizardFixture(f, (root, controller) => {
    const page = loop ? new (class LoopNodeWizard {})() : reference
      ? new (class ReferenceNodeComponentWizard {})() : new (class ExecNodeComponentWizard {})();
    page.FComponent = native;
    const pane = f.dom(root, 'pnlNodesTree');
    const data = (name, proxy) => ({DisplayName: name, modelNode: proxy, vendor: proxy,
      checked: native[reference ? 'ReferencedNode' : 'ReferencedVendor'] === proxy});
    const rows = ['A', 'B'].map((name, i) => ({data: data(name, [first, second][i]), childNodes: []}));
    const initialSelection = rows.find(row => row.data.checked);
    if (submodelTarget) {
      rows[1].data.DisplayName = 'Подмодель';
      rows[1].data.target = submodel;
      delete rows[1].data.vendor;
    }
    const elements = new Map(rows.map(row => {
      const el = f.dom(pane, 'tree-' + row.data.DisplayName);
      f.dom(el, 'pnlNodesTree;TreeCheckbox', {click: () => {
        const checked = row.data.checked;
        for (const candidate of rows) candidate.data.checked = candidate === row && !checked;
      }});
      return [row, el];
    }));
    const fieldRoot = f.dom(root, 'group');
    if (reference) f.hide(fieldRoot);
    const check = f.field(fieldRoot, 'chkSaveOwnConfguration', native.SaveOwnConfiguration);
    f.field(root, 'txtTextFilter', '', {change: term => { rows.forEach(row => row.data.visible = row.data.DisplayName.includes(term)); }});
    f.field(root, 'txtDescriptionFilter', '', {change: term => {
      rows.forEach(row => row.data.visible = term === '' || term === 'descr' && row.data.DisplayName === 'B');
    }});
    const tree = f.native(pane);
    const branch = {data: {text: 'Folder'}, childNodes: []};
    const rootRows = nativeBaseMatch === undefined ? rows : [rows[0],
      {data: {text: 'Узлы в текущем модуле'}, childNodes: [rows[1]]}];
    const store = {getRoot: () => ({childNodes: lazy ? [branch] : rootRows}), updating: 0};
    Object.assign(branch, {
      isLeaf: () => false,
      isExpanded: () => branch.isLoaded(),
      isLoaded: () => branch.childNodes.length > 0,
      isLoading: () => store.updating > 0,
      expand() {
        store.updating++;
        branch.isExpandingOrCollapsing = true;
        setTimeout(() => { branch.childNodes = rows; }, 25);
        setTimeout(() => { branch.isExpandingOrCollapsing = false; store.updating--; }, 75);
      },
    });
    tree.getStore = () => store;
    tree.getView = () => ({getNode: row => elements.get(row), getRecord: el => [...elements].find(([, v]) => v === el)?.[0]});
    page.Items = {pnlNodesTree: tree};
    const validateTarget = button => {
      if (validationDialog) {
        const dialog = f.dialog('Выполнение компонента Подмодель не разрешено.', {ok() {}});
        f.dom(dialog, 'msgbox;p.h;p.t', {text: 'Переход запрещен'});
        return false;
      }
      if (!forceWarning && rows.some(row => row.data.checked)) return true;
      if (controller.IgnoreAbortExceptions) {
        warningAcknowledgments++;
        controller.IgnoreAbortExceptions = false;
        f.hide(root.querySelector('[data-tid="btnError"]'));
        return true;
      }
      controller.IgnoreAbortExceptions = true;
      const error = f.dom(root, 'btnError');
      const warning = reference ? 'Не выбран целевой узел.' : 'Не выбран целевой компонент.';
      if (warningInDom) error.setAttribute('data-qtip', warning);
      else f.native(error).tooltip = warning;
      button.textContent = loop ? 'Всё равно далее' : 'Всё равно продолжить';
      return false;
    };
    if (loop) loopPages(f, root, controller, validateTarget, undefined, navigation);
    return {
      pages: [page], hideDone: loop,
      changed: () => rows.find(row => row.data.checked) !== initialSelection
        || check.getValue() !== native.SaveOwnConfiguration,
      apply(close) {
        if (!loop && !validateTarget(root.querySelector('[data-tid="btnDone"]'))) return;
        const selected = rows.find(row => row.data.checked)?.data;
        native[reference ? 'ReferencedNode' : 'ReferencedVendor'] =
          selected?.vendor ?? (selected?.target === submodel ? second : null);
        native.SaveOwnConfiguration = check.getValue();
        f.node.FLabel.FRawValue = selected?.DisplayName ?? 'No target';
        close();
      },
    };
  });
  return {...f, native, first, second, setup, warningAcknowledgments: () => warningAcknowledgments};
}

test('C15 SCNC-178 closes Setup after a native transition refusal', async () => {
  const f = targetsFixture(false, false, {submodelTarget: true, validationDialog: true});
  const result = await f.call('targets', 'configure_target', {
    node_id: 'own', action: 'apply', target_path: ['Подмодель'],
  });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.ok(f.controller.FController === f.model);
  assert.equal(f.native.ReferencedVendor, f.first);
  assert.ok(f.document.body.querySelectorAll('.x-message-box').every(dialog => !dialog.checkVisibility()));
});

test('SCNC-179, 185–189, 249 reads filters, refuses hidden flags, and verifies target and configuration apply/cancel', async () => {
  const observer = targetsFixture(true);
  const hidden = await observer.call('targets', 'set_save_own_configuration', {
    node_id: 'own', action: 'apply', save_own_configuration: true,
  });
  assert.equal(hidden.status, 'NOT_APPLIED');
  assert.equal(hidden.output.reason, 'SAVE_OWN_CONFIGURATION_HIDDEN');
  assert.equal(hidden.effect_possible, false);
  assert.equal(observer.native.SaveOwnConfiguration, false);
  const f = targetsFixture();
  const listed = await f.call('targets', 'read_target_config', {node_id: 'own', text_filter: 'B', description_filter: 'descr'});
  assert.equal(listed.status, 'SUCCEEDED');
  assert.deepEqual(listed.output.targets, [{path: ['B'], selected: false}]);
  assert.equal(listed.output.load_limit, 4096);
  assert.deepEqual(listed.output.target_path, ['A']);
  for (const action of ['cancel', 'apply']) {
    const flag = await f.call('targets', 'set_save_own_configuration', {node_id: 'own', action, save_own_configuration: true});
    assert.equal(flag.status, 'SUCCEEDED', action);
    assert.equal(f.native.SaveOwnConfiguration, action === 'apply');
    assert.equal(f.native.ReferencedVendor, f.first);
    const target = await f.call('targets', 'configure_target', {node_id: 'own', action, target_path: ['B']});
    assert.equal(target.status, 'SUCCEEDED', action);
    assert.equal(f.native.ReferencedVendor, action === 'apply' ? f.second : f.first);
    assert.equal(target.output.label, action === 'apply' ? 'B' : 'A');
  }
});

test('SCNC-181 uses the visible wizard warning and reads an empty target back', async () => {
  for (const reference of [false, true]) {
    const f = targetsFixture(reference);
    const result = await f.call('targets', 'configure_target', {node_id: 'own', action: 'apply', allow_empty: true});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.target_path, null);
    assert.match(result.output.warning, /Не выбран целевой/);
    const read = await f.call('targets', 'read_target_config', {node_id: 'own'});
    assert.equal(read.status, 'SUCCEEDED');
    assert.equal(read.output.target_path, null);
  }
});

test('target wizard loads collapsed branches before reading or choosing a nested target', async () => {
  const f = targetsFixture(false, true);
  const read = await f.call('targets', 'read_target_config', {node_id: 'own'});
  assert.equal(read.status, 'SUCCEEDED');
  assert.deepEqual(read.output.target_path, ['Folder', 'A']);
  assert.deepEqual(read.output.targets, [
    {path: ['Folder', 'A'], selected: true}, {path: ['Folder', 'B'], selected: false},
  ]);
  const changed = await f.call('targets', 'configure_target', {
    node_id: 'own', action: 'apply', target_path: ['Folder', 'B'],
  });
  assert.equal(changed.status, 'SUCCEEDED');
  assert.deepEqual(changed.output.target_path, ['Folder', 'B']);
  assert.equal(f.native.ReferencedVendor, f.second);
});

for (const [label, nativeMessage] of [
  ['ODBC', 'ODBC connection failed: Pwd={example password};'],
  ['quoted URL query', 'Lookup failed for "?token=\'example-token\'"'],
  ['network path', 'Cannot open //host/share/example.lgp'],
  ['text matching a canvas diagnostic', 'Canvas node unavailable'],
]) {
  for (const effect of [false, true]) {
    const status = effect ? 'AMBIGUOUS' : 'NOT_APPLIED';
    test(`canvas ${status} receipt uses a generic diagnostic for a native error with ${label}`, async () => {
      const f = targetsFixture();
      const fail = () => { throw Error(nativeMessage); };
      if (effect) f.setup.click = fail;
      else Object.defineProperty(f.node.data, 'Status', {get: fail});
      const result = assertActionOutcome(await f.call('targets', 'read_target_config', {node_id: 'own'}));
      assert.equal(result.status, status);
      assert.equal(result.effect_possible, effect);
      assert.equal(result.cleanup_complete, !effect);
      assert.equal(result.error.code, effect ? 'CANVAS_RUNTIME_TARGETS_UNCONFIRMED' : 'CANVAS_RUNTIME_REFUSED');
      assert.equal(result.error.message, 'Canvas runtime error');
    });
  }
}

test('canvas receipts preserve static diagnostics from canvas checks', async () => {
  const f = targetsFixture();
  const result = assertActionOutcome(await f.call('targets', 'read_target_config', {node_id: 'missing'}));
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.message, 'Canvas node unavailable');
});

test('target and Loop reads refuse unsafe native node states before opening Setup', async () => {
  for (const [status, locked] of [[4, false], [1, true], [9, false], [undefined, false]]) {
    const f = targetsFixture();
    f.node.data.Status = Promise.resolve(status);
    f.node.data.Locked = Promise.resolve(locked);
    f.globals.bg.TBGModelNodeStatus = {mnsVendorMalfunction: 9};
    let opens = 0;
    const open = f.setup.click;
    f.setup.click = () => { opens++; open(); };
    for (const [mode, extra] of [['read_target_config', {}], ['loop_threads', {action: 'read'}]]) {
      const result = await f.call('targets', mode, {node_id: 'own', ...extra});
      assert.equal(result.status, 'NOT_APPLIED');
      assert.equal(result.output.reason, 'CANVAS_RUNTIME_ACTIVE_NODE_READ_BLOCKED');
      assert.equal(result.effect_possible, false);
      assert.equal(result.cleanup_complete, true);
      assert.equal(opens, 0);
    }
  }
});

function loopFixture({validateAfterEdit = false, empty = false, navigation, disableSerialThreads = false} = {}) {
  const f = fixture();
  f.node.data.Status = 1;
  const native = {parallel: false, threads: -1};
  const component = {
    get_ParallelProcessing: async () => native.parallel,
    get_MaxThreadCount: async () => native.threads,
  };
  f.node.data.get_Component = async () => component;
  const loopType = {};
  f.globals.bg.IBGLoopComponent = loopType;
  f.globals.safeCast = async (value, type) => value === component && type === loopType ? value : null;
  const setup = wizardFixture(f, (root, controller) => {
    const nodePage = new (class LoopNodeWizard {})();
    const params = new (class LoopParamsWizard {})();
    const parallel = f.field(root, 'LoopParamsWizard;pedParallelProcessing;ValueControl', native.parallel, {
      change(value) { if (disableSerialThreads) threads.disabled = !value; },
    });
    const threads = f.field(root, 'LoopParamsWizard;pedMaxThreadCount;ValueControl', native.threads);
    if (disableSerialThreads) threads.disabled = !native.parallel;
    threads.minValue = 1;
    const getErrors = n => n === -1 || n === '' || n >= 1 && n <= 16 ? [] : ['Threads out of range'];
    if (validateAfterEdit) threads.isValid = () => getErrors(threads.getValue()).length === 0;
    else threads.getErrors = getErrors;
    for (const field of [parallel, threads]) f.hide(field.el.dom);
    loopPages(f, root, controller, next => {
      if (!empty) return true;
      assert.equal(controller.IgnoreAbortExceptions, undefined, 'Must never acknowledge a missing Loop target');
      controller.IgnoreAbortExceptions = true;
      const error = f.dom(root, 'btnError');
      f.native(error).tooltip = 'Не выбран целевой компонент.';
      next.textContent = 'Всё равно далее';
      return false;
    }, () => { for (const field of [parallel, threads]) f.show(field.el.dom); }, navigation);
    return {
      pages: [nodePage, params],
      hideDone: true,
      changed: () => parallel.getValue() !== native.parallel || threads.getValue() !== native.threads,
      apply(close) {
        native.parallel = parallel.getValue();
        native.threads = threads.getValue();
        close();
      },
    };
  });
  return {...f, setup, settings: native, component};
}

test('L6 applies target and configuration changes across all Loop pages', async () => {
  const f = targetsFixture(false, false, {loop: true});
  const changed = await f.call('targets', 'configure_target', {node_id: 'own', action: 'apply', target_path: ['B']}, 250);
  assert.equal(changed.status, 'SUCCEEDED');
  assert.equal(f.native.ReferencedVendor, f.second);

  for (const empty of [false, true]) {
    const f = targetsFixture(false, false, {loop: true, empty});
    const result = await f.call('targets', 'set_save_own_configuration', {node_id: 'own',
      action: 'apply', save_own_configuration: true}, 250);
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(f.native.SaveOwnConfiguration, true);
    assert.equal(f.native.ReferencedVendor, empty ? null : f.first);
    assert.equal(f.warningAcknowledgments(), Number(empty));
  }

  const cleared = await f.call('targets', 'configure_target', {node_id: 'own', action: 'apply', allow_empty: true}, 250);
  assert.equal(cleared.status, 'SUCCEEDED');
  assert.equal(f.native.ReferencedVendor, null);
  assert.match(cleared.output.warning, /Не выбран целевой/);
});

test('SCNC-178 applies the submodel target across steps within the same active card', async () => {
  const f = targetsFixture(false, false, {
    loop: true, submodelTarget: true, navigation: {intermediate: true, sharedCard: true},
  });
  const result = await f.call('targets', 'configure_target', {
    node_id: 'own', action: 'apply', target_path: ['Подмодель'],
  }, 300);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.target_path, ['Подмодель']);
  assert.equal(f.native.ReferencedVendor, f.second);
  assert.equal(f.controller.FController, f.model);
});

for (const loop of [false, true]) {
  for (const nativeBaseMatch of [true, false]) {
    const outcome = nativeBaseMatch ? 'confirms the saved base' : 'rejects a different saved base';
    test(`SCNC-178/179 ${loop ? 'Loop' : 'Execute'} ${outcome} with uncached submodel proxies`, async () => {
      const f = targetsFixture(false, false, {
        loop, submodelTarget: true, nativeBaseMatch,
        navigation: {intermediate: true, sharedCard: true, unmarkedKind: true},
      });
      const target_path = ['Узлы в текущем модуле', 'Подмодель'];
      const result = await f.call('targets', 'configure_target', {node_id: 'own', action: 'apply', target_path});
      assert.equal(result.status, nativeBaseMatch ? 'SUCCEEDED' : 'AMBIGUOUS', result.error?.message);
      if (nativeBaseMatch) assert.deepEqual(result.output.target_path, target_path);
      else assert.equal(result.error.message, 'Saved target differs from the requested state');
      assert.equal(f.native.ReferencedVendor, f.second);
      assert.ok(f.controller.FController === f.model);
    });
  }
}

for (const [label, options, reason] of [
  ['an unexpected warning', {forceWarning: true}, 'Unexpected wizard warning'],
  ['a disabled Next', {navigation: {intermediate: true, blocked: true}}, 'Studio control unavailable'],
  ['the step limit', {navigation: {extraSteps: 4}}, 'Wizard did not close'],
]) {
  test(`configure_target apply closes the wizard after ${label}`, async () => {
    const f = targetsFixture(false, false, {loop: true, ...options});
    const open = f.setup.click;
    let wizard;
    f.setup.click = () => {
      open();
      wizard = f.controller.FController.FView.el.dom;
    };
    const result = await f.call('targets', 'configure_target', {node_id: 'own', action: 'apply', target_path: ['B']});
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.effect_possible, true);
    assert.equal(result.cleanup_complete, false);
    assert.equal(result.error.message, reason);
    assert.equal(f.warningAcknowledgments(), 0);
    assert.equal(f.native.ReferencedVendor, f.first);
    const wizardClosed = !wizard.checkVisibility() && f.controller.FController === f.model;
    assert.equal(wizardClosed, true);
    const dialogs = f.document.body.querySelectorAll('.x-message-box');
    assert.equal(dialogs.length, 1, 'Closing a changed target prompts for confirmation');
    assert.equal(dialogs[0].checkVisibility(), false);
  });
}

test('L6 refuses unconfigured Loop threads after cleanup and rechecks native status', async () => {
  for (const deactivated of [false, true]) {
    const f = loopFixture({empty: true});
    const open = f.setup.click;
    if (deactivated) {
      f.node.data.Status = 4;
      f.setup.click = () => { open(); f.node.data.Status = 1; };
    }
    const result = await f.call('targets', 'loop_threads', {node_id: 'own', action: 'apply', max_threads: 4}, 250);
    assert.equal(result.status, deactivated ? 'AMBIGUOUS' : 'NOT_APPLIED');
    assert.equal(result.effect_possible, deactivated);
    assert.equal(result.cleanup_complete, !deactivated);
    if (!deactivated) assert.equal(result.output.reason, 'LOOP_TARGET_UNCONFIGURED');
    assert.deepEqual(f.settings, {parallel: false, threads: -1});
    assert.equal(f.controller.FController, f.model);
    assert.deepEqual(f.graph.getSelectionCells(), []);
  }
});

test('SCNC-198 reads Loop parameters and reopens them after apply or cancel', async () => {
  const f = loopFixture({navigation: {intermediate: true}});
  const native = f.settings;
  const props = {operation_id: 'loop-autodetect', node_id: 'own', action: 'read'};
  const result = await f.call('targets', 'loop_threads', props);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.max_threads, 'autodetect');
  assert.deepEqual(await f.verify('targets', 'loop_threads', props), result);
  for (const action of ['cancel', 'apply']) {
    const result = await f.call('targets', 'loop_threads', {node_id: 'own', action, parallel_processing: true, max_threads: 4});
    assert.equal(result.status, 'SUCCEEDED', action);
    assert.deepEqual(native, action === 'cancel' ? {parallel: false, threads: -1} : {parallel: true, threads: 4});
  }
  const automatic = await f.call('targets', 'loop_threads', {node_id: 'own', action: 'apply', max_threads: 'autodetect'});
  assert.equal(automatic.status, 'SUCCEEDED');
  assert.equal(automatic.output.max_threads, 'autodetect');
  assert.equal(native.threads, -1);

  const invalid = await f.call('targets', 'loop_threads', {node_id: 'own', action: 'apply', max_threads: 0});
  assert.equal(invalid.status, 'NOT_APPLIED');
  assert.equal(invalid.effect_possible, false);
  assert.equal(native.threads, -1);

});

test('SCNC-198 closes the Loop wizard when Next is unavailable on an intermediate step', async () => {
  const f = loopFixture({navigation: {intermediate: true, blocked: true}});
  const result = await f.call('targets', 'loop_threads', {
    node_id: 'own', action: 'apply', max_threads: 'autodetect',
  }, 300);
  assert.equal(result.status, 'NOT_APPLIED', result.error?.message);
  assert.equal(result.output.reason, 'LOOP_PARAMS_UNAVAILABLE');
  assert.equal(f.controller.FController, f.model);
  assert.equal(result.cleanup_complete, true);
});

test('SCNC-198 confirms existing autodetect when the serial Loop disables the thread control', async () => {
  const f = loopFixture({disableSerialThreads: true});
  const result = await f.call('targets', 'loop_threads', {
    node_id: 'own', action: 'apply', max_threads: 'autodetect',
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.max_threads, 'autodetect');
  assert.equal(result.output.parallel_processing, false);
  assert.equal(f.controller.FController, f.model);
});

test('C15 SCNC-198 cancels a maximum change on a serial Loop with a disabled field', async () => {
  const f = loopFixture({disableSerialThreads: true});
  const result = await f.call('targets', 'loop_threads', {
    node_id: 'own', action: 'cancel', max_threads: 4,
  });
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.applied, false);
  assert.equal(result.output.max_threads, 'autodetect');
  assert.deepEqual(f.settings, {parallel: false, threads: -1});
  assert.equal(f.controller.FController, f.model);
});

for (const {area = 'targets', mode, label, createFixture, parameters, reason} of [
  {
    mode: 'loop_threads', label: 'native validation before editing',
    createFixture: loopFixture, parameters: {parallel_processing: true, max_threads: 17},
    reason: 'INVALID_LOOP_THREAD_COUNT',
  },
  {
    mode: 'loop_threads', label: 'native validation after editing',
    createFixture: () => loopFixture({validateAfterEdit: true}), parameters: {parallel_processing: true, max_threads: 17},
    reason: 'INVALID_LOOP_THREAD_COUNT',
  },
  {
    mode: 'configure_target', label: 'target outside the visible tree',
    createFixture: targetsFixture, parameters: {target_path: ['Missing']},
    reason: 'CANVAS_TARGET_NOT_VISIBLE',
  },
  {
    mode: 'set_save_own_configuration', label: 'hidden configuration flag',
    createFixture: () => targetsFixture(true), parameters: {save_own_configuration: true},
    reason: 'SAVE_OWN_CONFIGURATION_HIDDEN',
  },
  {
    area: 'submodel', mode: 'delete_port', label: 'inherited port',
    createFixture: portsFixture, parameters: {port_direction: 'input', port_name: 'inherited'},
    reason: 'SUBMODEL_PORT_PROTECTED',
  },
  {
    area: 'submodel', mode: 'reorder_port', label: 'inherited destination',
    createFixture: portsFixture, parameters: {port_direction: 'input', port_name: 'a', direction: 'up'},
    reason: 'SUBMODEL_PORT_POSITION_UNAVAILABLE',
  },
]) {
  for (const action of ['apply', 'cancel']) {
    for (const state of ['status unchanged', 'node deactivated', 'node deactivated and status read fails']) {
      test(`Setup refusal: ${mode} ${action}, ${label}, ${state}`, async () => {
        const f = createFixture();
        const deactivated = state !== 'status unchanged';
        const readFails = state === 'node deactivated and status read fails';
        let status = 4;
        let failedReads = 0;
        const open = f.setup.click;
        let wizard;
        Object.defineProperty(f.node.data, 'Status', {get() {
          if (readFails && wizard && !wizard.checkVisibility() && !f.graph.getSelectionCells().length) {
            failedReads++;
            return Promise.reject(Error('Status read failed after restoring selection'));
          }
          return Promise.resolve(status);
        }});
        f.setup.click = () => {
          open();
          wizard = f.controller.FController.FView.el.dom;
          if (deactivated) status = 1;
        };
        const result = await f.call(area, mode, {node_id: 'own', action, ...parameters});

        assert.equal(status, deactivated ? 1 : 4);
        assert.equal(wizard.checkVisibility(), false);
        assert.equal(f.controller.FController, f.model);
        assert.deepEqual(f.graph.getSelectionCells(), []);
        if (mode === 'loop_threads') assert.deepEqual(f.settings, {parallel: false, threads: -1});
        if (mode === 'configure_target') assert.equal(f.native.ReferencedVendor, f.first);
        if (mode === 'set_save_own_configuration') assert.equal(f.native.SaveOwnConfiguration, false);
        if (area === 'submodel') assert.equal(f.entries(), 0);
        assert.equal(result.status, deactivated ? 'AMBIGUOUS' : 'NOT_APPLIED');
        assert.equal(result.effect_possible, deactivated);
        if (readFails) assert.equal(failedReads, 1);
        if (!deactivated) {
          assert.equal(result.output.reason, reason);
          assert.equal(result.cleanup_complete, true);
        }
      });
    }
  }
}

function paletteFixture(navigate, stuck = false, duplicate = undefined) {
  const f = fixture();
  const tree = f.dom(f.mainRoot, 'ModelForm;pnlDerivedVendors');
  tree.rect.height = 100;
  const native = f.native(tree);
  f.model.Items = {pnlDerivedVendors: native};
  const vendor = {BaseComponent: {ParentNode: {Guid: f.node.FGuid}}};
  const current = {data: {text: 'Текущий модуль'}};
  const linked = {data: {text: 'Package1'}};
  const row = {data: {vendorGuid: 'vendor-1', vendor}, parentNode: current};
  const rows = duplicate === undefined ? [row] : [
    {data: {vendorGuid: 'VENDOR-1', vendor: {...vendor}}, parentNode: linked}, row,
  ];
  if (duplicate !== undefined) f.globals.bg.ObjectEquals = async () => duplicate;
  f.model.IsDerivedVendorTreeNode = r => rows.includes(r);
  const menu = f.dom(f.document.body, 'mn', {className: 'x-menu'});
  f.hide(menu);
  f.native(menu).hide = stuck ? () => {} : () => f.hide(menu);
  let selected;
  const openedFrom = [];
  const rowDoms = new Map(rows.map(record => [record, f.dom(tree, record.data.vendorGuid, {
    event(e) {
      if (e.type !== 'contextmenu') return;
      openedFrom.push(record.parentNode.data.text);
      f.show(menu);
    },
    click: () => { selected = record; },
  })]));
  const root = {cascadeBy: fn => rows.forEach(fn)};
  const store = {getRoot: () => root};
  native.getStore = () => store;
  native.getSelection = () => [selected];
  native.getView = () => ({
    getNode: record => rowDoms.get(record),
    getRecord: el => [...rowDoms].find(([, dom]) => dom === el)?.[0],
  });
  for (const command of ['mniGoToDerivedVendor', 'mniGoToBaseNodeOfDerived']) {
    f.dom(menu, 'mn;' + command, {click: () => { f.hide(menu); navigate(f); }});
  }
  return {...f, tree, store, root, openedFrom};
}

for (const action of ['inspect', 'go_to_base']) {
  test(`C15 SCNC-164 ${action} waits for a 30 px collapsed palette and its rebuilt row`, async () => {
    const f = paletteFixture(f => f.diagram.SelectItems([f.node]));
    const section = f.model.Items.pnlDerivedVendorsContainer = {
      collapsed: 'top',
      expand() {
        section.collapsed = false;
        setTimeout(() => { f.tree.rect.height = 100; }, 25);
        setTimeout(() => { loading = false; }, 75);
        setTimeout(() => f.hide(cover), 130);
      },
    };
    let loading = true;
    f.tree.rect.height = 30;
    const cover = f.dom(f.mainRoot, 'collapsed-palette-cover');
    cover.rect = {...f.tree.querySelector('[data-tid="vendor-1"]').rect};
    f.store.isLoading = () => loading;
    const result = await f.call('targets', 'palette_navigate', {action, vendor_id: 'vendor-1'});
    assert.equal(result.status, 'SUCCEEDED', result.error?.message);
    assert.equal(section.collapsed, false);
    assert.equal(result.output.commands[0].enabled, true);
    if (action === 'go_to_base') assert.equal(result.output.base_node_id, f.node.FGuid);
  });
}

test('SCNC-164 inspects palette commands, navigates to the native base and reports a stuck menu', async () => {
  for (const action of ['inspect', 'go_to_base', 'stuck']) {
    const f = paletteFixture(f => f.diagram.SelectItems([f.node]), action === 'stuck');
    const result = await f.call('targets', 'palette_navigate', {
      action: action === 'stuck' ? 'inspect' : action, vendor_id: 'vendor-1',
    }, action === 'stuck' ? 160 : 650);
    assert.equal(result.status, action === 'stuck' ? 'AMBIGUOUS' : 'SUCCEEDED');
    if (action === 'inspect') assert.equal(result.output.commands[0].enabled, true);
    if (action === 'go_to_base') assert.equal(result.output.base_node_id, f.node.FGuid);
    if (action === 'stuck') assert.equal(result.cleanup_complete, false);
  }
});

test('SCNC-164 inspects a duplicated vendor through the current module palette menu', async () => {
  const f = paletteFixture(() => {}, false, true);
  const result = await f.call('targets', 'palette_navigate', {action: 'inspect', vendor_id: 'vendor-1'}, 250);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.equal(result.output.commands[0].enabled, true);
  assert.deepEqual(f.openedFrom, ['Текущий модуль']);
});

test('SCNC-164 rejects different vendors sharing a GUID before opening a palette menu', async () => {
  const f = paletteFixture(() => {}, false, false);
  const result = await f.call('targets', 'palette_navigate', {action: 'inspect', vendor_id: 'vendor-1'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.message, 'Ambiguous derived definition');
  assert.deepEqual(f.openedFrom, []);
});

test('SCNC-164 confirms a base on another workflow and rejects the wrong destination', async () => {
  for (const hasBase of [true, false]) {
    const f = paletteFixture(f => {
      const {app} = f.globals.bg;
      const main = app.Application.FInstance.FMainForm;
      const destination = f.dom(f.document.body, 'MF;TF-2;ModelForm');
      const tab = f.dom(f.document.body, 'MF;TF-2;Tab', {className: 'x-tab x-tab-active'});
      const container = f.dom(destination, 'MF;TF-2;ModelForm;cmpDiagram');
      const node = {...f.node, FGuid: hasBase ? f.node.FGuid : 'other'};
      const model = Object.assign(new app.ModelForm(), {
        FView: {el: {dom: destination}}, FSynchronizeCount: 1,
        FDiagram: {
          FmxGraph: {container, model: {updateLevel: 0}},
          FNodes: {FCollection: [node]}, GetSelectedNodes: () => [node],
        },
      });
      main.Items.Workspace.getActiveTab = () => ({
        Controller: {FController: model}, tab: {el: {dom: tab}},
      });
      setTimeout(() => { model.FSynchronizeCount = 0; }, 25);
    });
    const props = {operation_id: 'palette', action: 'go_to_base', vendor_id: 'vendor-1'};
    const result = await f.call('targets', 'palette_navigate', props, 270);
    assert.equal(result.status, hasBase ? 'SUCCEEDED' : 'AMBIGUOUS');
    if (hasBase) {
      assert.equal(result.output.node_id, f.node.FGuid);
      assert.equal(result.output.target_tab_tid, 'MF;TF-2;Tab');
      assert.deepEqual(await f.verify('targets', 'palette_navigate', props), result);
      f.dialog('Unrelated');
      assert.equal((await f.verify('targets', 'palette_navigate', props)).status, 'AMBIGUOUS');
    } else assert.equal(result.cleanup_complete, false);
  }
});

function batchFixture(withError, {f = fixture(), onTeach, delayed = false} = {}) {
  Object.assign(f.globals.bg, {
    TBGProcessingModes: {pmExecute: 1, pmTeach: 2, pmAll: 3},
    TBGProcessingOverrideMode: {omDefault: 0, omAlwaysExecute: 1, omAlwaysTeach: 2},
  });
  const menu = f.dom(f.document.body, 'mn', {className: 'x-menu'});
  f.hide(menu);
  f.model.FNodeContextMenu = f.native(menu);
  const names = ['rbDefinesByCommandLine', 'rbAlwaysRun', 'rbAlwaysTeach'];
  f.dom(menu, 'mn;mniNodeBatchMode', {click() {
    f.hide(menu);
    const dialog = f.dom(f.document.body, 'ConfigureBatchProcModesForm', {className: 'x-window'});
    let override = delayed ? undefined : f.node.data.BatchProcOverrideMode;
    for (const [i, name] of names.entries()) {
      const field = f.field(dialog, 'ConfigureBatchProcModesForm;' + name, false, {text: name});
      field.getValue = () => override === i;
      field.setValue = value => { if (value) override = i; };
    }
    const run = f.field(dialog, 'chbRunBatchMode', delayed ? null : Boolean(f.node.data.BatchProcModes & 1));
    const teach = f.field(dialog, 'chbTeachBatchMode', delayed ? null : Boolean(f.node.data.BatchProcModes & 2));
    if (delayed) {
      setTimeout(() => { override = f.node.data.BatchProcOverrideMode; }, 25);
      setTimeout(() => {
        run.setValue(Boolean(f.node.data.BatchProcModes & 1));
        teach.setValue(Boolean(f.node.data.BatchProcModes & 2));
      }, 85);
    }
    f.dom(dialog, 'btnCancel', {click: () => f.hide(dialog)});
    f.dom(dialog, 'btnApply', {click() {
      f.node.data.BatchProcOverrideMode = override;
      f.node.data.BatchProcModes = Number(run.getValue()) + 2 * Number(teach.getValue());
      f.hide(dialog);
    }});
  }});
  f.dom(menu, 'mn;mniTeachNode', {click() {
    f.hide(menu);
    if (onTeach) onTeach(f);
    else if (withError) f.dialog('Ошибка обучения: password=fixture-value /tmp/fixture.txt', {ok() {}});
    else {
      f.node.FRunning = true;
      setTimeout(() => {
        f.node.FRunning = false;
        f.node.data.Status = 4;
        f.node.FPorts[0].FCollection[0].FStatus = 1;
      }, 10);
    }
  }});
  f.node.data.Status = 1;
  f.node.FPorts = [{FCollection: [{FGuid: 'output-model', FType: 1, FSubType: 2, FStatus: 0}]}];
  return f;
}

test('L1 canvas menus need a right-button press and release; grid menus need contextmenu alone', async () => {
  const f = batchFixture(false, {f: fixture(false, {requireRightPress: true})});
  const result = await f.call('activation', 'read_batch_mode', {node_id: 'own'}, 200);
  assert.deepEqual(f.rightPress, [
    ['pointerdown', 2, 2], ['mousedown', 2, 2], ['pointerup', 2, 0],
    ['mouseup', 2, 0], ['contextmenu', 2, 0],
  ]);
  assert.equal(result.status, 'SUCCEEDED');

  const panel = processFixture();
  const process = panel.group();
  const canceled = await panel.call('processes', 'cancel_all', {confirm: 'no',
    allowed_process_ids: [process.data.id, process.childNodes[0].data.id]});
  assert.equal(canceled.status, 'SUCCEEDED');
  assert.equal(canceled.output.confirmed, false);
  assert.deepEqual(panel.panelMenuEvents, [['contextmenu', 2]]);
});

test('L3 waits for async batch radios and checkbox values including native zero bits', async () => {
  for (const modes of [0, false]) {
    const f = batchFixture(false, {delayed: true});
    f.node.data.BatchProcModes = modes;
    const result = await f.call('activation', 'read_batch_mode', {node_id: 'own'});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.override_mode, 'default');
    assert.equal(result.output.run_batch_mode, false);
    assert.equal(result.output.teach_batch_mode, false);
  }
});

test('SCNC-207–212 reads native batch bits, restores Cancel, applies independent flags and observes teaching', async () => {
  const f = batchFixture(false);
  const original = await f.call('activation', 'read_batch_mode', {node_id: 'own'});
  assert.equal(original.status, 'SUCCEEDED');
  assert.equal(original.output.override_mode, 'default');
  for (const action of ['cancel', 'apply']) {
    const result = await f.call('activation', 'configure_batch_mode', {node_id: 'own', action,
      override_mode: 'always_teach', run_batch_mode: false, teach_batch_mode: true});
    assert.equal(result.status, 'SUCCEEDED', action);
    assert.equal(f.node.data.BatchProcModes, action === 'cancel' ? 3 : 2);
    assert.equal(result.output.run_batch_mode, action === 'cancel');
  }
  const teach = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 500});
  assert.equal(teach.status, 'SUCCEEDED');
  assert.equal(teach.output.node.active, true);
  assert.equal(teach.output.node.ports[0].active, true);
  const nodes = await f.call('activation', 'inspect_nodes_state');
  assert.equal(nodes.output.nodes[0].ports[0].port_kind, 'model');
  const error = batchFixture(true);
  const failed = await error.call('activation', 'teach_node', {node_id: 'own', confirm_external_effects: true, wait_ms: 500});
  assert.equal(failed.status, 'SUCCEEDED');
  assert.match(failed.output.error_message, /Ошибка обучения/);
  assert.doesNotMatch(failed.output.error_message, /fixture-value|fixture\.txt/);
});

test('teach_node waits past deactivation for a new terminal process and reads ErrorDetails', async () => {
  let start, finish;
  const f = batchFixture(false, {f: processFixture(), onTeach(f) {
    f.node.data.Status = 2;
    start = setTimeout(() => {
      f.node.FRunning = true;
      const process = f.process('3', {Status: 1, ModelNode: f.node.data});
      finish = setTimeout(() => {
        f.node.FRunning = false;
        f.node.data.Status = 3;
        Object.assign(process.data, {Status: 5, ErrorDetails: 'Ошибка процесса обучения'});
      }, 110);
    }, 75);
  }});
  f.node.data.Status = 4;
  f.process('1', {Status: 3, ModelNode: f.node.data});
  f.process('2', {Status: 3, ModelNode: {}});
  try {
    const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 500});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.process_status, 5);
    assert.equal(result.output.node.status, 3);
    assert.equal(result.output.error_message, 'Ошибка процесса обучения');
  } finally {
    clearTimeout(start);
    clearTimeout(finish);
  }
});

test('teach_node confirms a completed run with an open panel and an unloaded child', async () => {
  let group, finishNode, finishGroup, expansions = 0;
  const f = batchFixture(false, {f: processFixture(), onTeach(f) {
    group = f.process('new-group', {Status: 1, loaded: false});
    group.collapse();
    group.expand = () => { expansions++; };
    f.node.FRunning = true;
    finishNode = setTimeout(() => {
      f.node.FRunning = false;
      f.node.data.Status = 4;
    }, 25);
    finishGroup = setTimeout(() => { group.data.Status = 3; }, 135);
  }});
  try {
    const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 500});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.node.status, 4);
    assert.equal(result.output.process_status, null);
    assert.equal(expansions, 1);
    assert.equal(group.data.Status, 3);
  } finally {
    clearTimeout(finishNode);
    clearTimeout(finishGroup);
  }
});

test('teach_node times out when a deactivated node never reaches a terminal state', async () => {
  for (const runs of [false, true]) {
    let finish;
    const f = batchFixture(false, {f: processFixture(), onTeach(f) {
      f.node.data.Status = 2;
      if (runs) {
        f.node.FRunning = true;
        finish = setTimeout(() => { f.node.FRunning = false; }, 25);
      }
    }});
    f.node.data.Status = 4;
    try {
      const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 180});
      assert.equal(result.status, 'AMBIGUOUS', runs ? 'run ended at status 2' : 'run never started');
      assert.equal(result.effect_possible, true);
      assert.equal(result.cleanup_complete, false);
    } finally {
      clearTimeout(finish);
    }
  }
});

test('teach_node verification does not accept a pre-existing active state after timing out before the run', async () => {
  let clicks = 0;
  const f = batchFixture(false, {f: processFixture(), onTeach() { clicks++; }});
  f.node.data.Status = 4;
  const request = {
    operation_id: 'teach-before-run-timeout', document_id: 'doc-1', workflow_id: 'wf-1',
    mode: 'teach_node', node_id: 'own', wait_ms: 10,
  };
  const op = findStudioOp('dock_canvas_runtime_activation');
  const {browserTask} = op.prepare(request, f.workspaceContext);
  const task = () => ({...browserTask, deadline: Date.now() + 650, operationId: request.operation_id});
  const result = await new Function('page', 'return ' + op.browserCode(task()))(f.page);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(clicks, 1);
  const verified = await new Function('return ' + op.verifyCode(task()))()(f.page);
  assert.equal(verified.status, 'AMBIGUOUS');
  assert.equal(clicks, 1);
});

test('teach_node ignores history loaded after a click without a baseline', async () => {
  const f = batchFixture(false, {f: processFixture(), onTeach(f) {
    f.node.data.Status = 2;
    store.isLoading = () => false;
  }});
  const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
  store.isLoading = () => true;
  const group = f.process('1', {Status: 5, loaded: true});
  f.process('1.1', {Status: 5, ModelNode: f.node.data, ErrorDetails: 'Прежняя ошибка'}, group);

  const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 180});
  assert.equal(f.node.data.Status, 2);
  assert.equal(result.status, 'AMBIGUOUS');
});

test('teach_node waits for fresh target activity when a group already contains target history', async () => {
  let observations = 0, fresh;
  const f = batchFixture(false, {f: processFixture(), onTeach() {
    store.isLoading = () => {
      switch (++observations) {
        case 2:
          neighbor.data.Status = group.data.Status = 3;
          break;
        case 3:
          group.data.Status = 1;
          f.node.FRunning = true;
          fresh = f.process('1.3', {Status: 1, ModelNode: f.node.data}, group);
          break;
        case 4:
          fresh.data.Status = group.data.Status = 3;
          f.node.FRunning = false;
          break;
      }
      return false;
    };
  }});
  const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
  store.isLoading = () => true;
  const group = f.process('1', {Status: 1, loaded: true});
  f.process('1.1', {Status: 5, ModelNode: f.node.data, ErrorDetails: 'Прежняя ошибка'}, group);
  const neighbor = f.process('1.2', {Status: 1, ModelNode: {}}, group);

  const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 500});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.process_status, 3);
  assert.equal(result.output.error_message, '');
  assert.equal(result.cleanup_complete, true);
  assert.equal(fresh.data.Status, 3);
});

test('teach_node waits for the open process tree to settle and its active group to finish', async () => {
  let group, finishNode, settleTree, finishGroup;
  const f = batchFixture(false, {f: processFixture(), onTeach(f) {
    f.node.FRunning = true;
    group = f.process('1', {Status: 1, loaded: true});
    store.updating = 1;
    finishNode = setTimeout(() => {
      f.node.FRunning = false;
      f.node.data.Status = 4;
    }, 10);
    settleTree = setTimeout(() => { store.updating = 0; }, 135);
    finishGroup = setTimeout(() => { group.data.Status = 3; }, 245);
  }});
  const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
  try {
    const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 500});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(store.updating, 0);
    assert.equal(group.data.Status, 3);
    assert.equal(result.output.node.status, 4);
  } finally {
    clearTimeout(finishNode);
    clearTimeout(settleTree);
    clearTimeout(finishGroup);
  }
});

test('teach_node waits for an active group even when the baseline is loading', async () => {
  let group, finishNode, finishGroup;
  const f = batchFixture(false, {f: processFixture(), onTeach(f) {
    store.updating = 0;
    f.node.FRunning = true;
    group = f.process('1', {Status: 1, loaded: true});
    finishNode = setTimeout(() => {
      f.node.FRunning = false;
      f.node.data.Status = 4;
    }, 10);
    finishGroup = setTimeout(() => { group.data.Status = 3; }, 180);
  }});
  const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
  store.updating = 1;
  try {
    const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 500});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(group.data.Status, 3);
    assert.equal(result.output.node.status, 4);
  } finally {
    clearTimeout(finishNode);
    clearTimeout(finishGroup);
  }
});

test('teach_node waits for its group after the child has finished without a baseline', async () => {
  let group, observations = 0;
  const f = batchFixture(false, {f: processFixture(), onTeach(f) {
    group = f.process('1', {Status: 1, loaded: true});
    const child = f.process('1.1', {Status: 1, ModelNode: f.node.data}, group);
    store.isLoading = () => {
      if (++observations === 2) child.data.Status = 3;
      if (observations === 3) group.data.Status = 3;
      return false;
    };
  }});
  const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
  store.isLoading = () => true;

  const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 500});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.process_status, 3);
  assert.equal(group.data.Status, 3);
});

for (const status of [0, 2]) {
  for (const baseline of [true, false]) {
    const snapshot = baseline ? 'with a baseline' : 'without a baseline';
    test(`teach_node polls through group status ${status} ${snapshot} after its child completes`, async () => {
      let group, child, observations = 0;
      const f = batchFixture(false, {f: processFixture(), onTeach(f) {
        group = f.process('1', {Status: status, loaded: true});
        child = f.process('1.1', {Status: baseline ? 3 : 1, ModelNode: f.node.data}, group);
        f.node.data.Status = 4;
      }});
      const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
      store.isLoading = () => {
        if (!group) return !baseline;
        if (++observations === 2) child.data.Status = 3;
        if (observations === 3) group.data.Status = 3;
        return false;
      };

      const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 500});
      assert.equal(result.status, 'SUCCEEDED');
      assert.equal(group.data.Status, 3);
      assert.equal(result.output.process_status, 3);
    });

    test(`teach_node verification waits through group status ${status} ${snapshot} after its child completes`, async () => {
      const f = batchFixture(false, {f: processFixture(), onTeach(f) { f.node.FRunning = true; }});
      const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
      store.isLoading = () => !baseline;
      const request = {
        operation_id: 'teach-verify-pending-group', document_id: 'doc-1', workflow_id: 'wf-1',
        mode: 'teach_node', node_id: 'own', wait_ms: 10,
      };
      const op = findStudioOp('dock_canvas_runtime_activation');
      const {browserTask} = op.prepare(request, f.workspaceContext);
      const task = () => ({...browserTask, deadline: Date.now() + 650, operationId: request.operation_id});
      const result = await new Function('page', 'return ' + op.browserCode(task()))(f.page);
      assert.equal(result.status, 'AMBIGUOUS');

      store.isLoading = () => false;
      const group = f.process('1', {Status: status, loaded: true});
      const child = f.process('1.1', {Status: baseline ? 3 : 1, ModelNode: f.node.data}, group);
      f.node.FRunning = false;
      f.node.data.Status = 4;
      const verify = () => new Function('return ' + op.verifyCode(task()))()(f.page);
      assert.equal((await verify()).status, 'AMBIGUOUS');

      child.data.Status = 3;
      assert.equal((await verify()).status, 'AMBIGUOUS');
      group.data.Status = 3;
      const verified = await verify();
      assert.equal(verified.status, 'SUCCEEDED');
      assert.equal(verified.output.process_status, 3);
    });
  }
}

for (const status of [6, 7]) {
  test(`teach_node recognizes a child with terminal status ${status}`, async () => {
    const f = batchFixture(false, {f: processFixture(), onTeach(f) {
      const group = f.process('1', {Status: status, loaded: true});
      f.process('1.1', {Status: status, ModelNode: f.node.data, ErrorDetails: 'Ошибка родительской группы'}, group);
      f.node.data.Status = 3;
    }});

    const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 180});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.process_status, status);
    assert.equal(result.output.error_message, 'Ошибка родительской группы');
  });
}

test('teach_node leaves a collapsed foreign group alone while waiting for its own process', async t => {
  let finishNode, expand;
  const f = batchFixture(false, {f: processFixture(), onTeach(f) {
    store.isLoading = () => false;
    const foreign = f.process('2', {Status: 1, loaded: true});
    f.process('2.1', {Status: 1, ModelNode: {}}, foreign);
    foreign.collapse();
    expand = t.mock.method(foreign, 'expand');
    const own = f.process('1', {Status: 1, loaded: true});
    const child = f.process('1.1', {Status: 1, ModelNode: f.node.data}, own);
    f.node.FRunning = true;
    finishNode = setTimeout(() => {
      child.data.Status = own.data.Status = 3;
      f.node.FRunning = false;
      f.node.data.Status = 4;
    }, 120);
  }});
  const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
  store.isLoading = () => true;
  try {
    const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 500});
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.process_status, 3);
    assert.equal(expand.mock.callCount(), 0);
  } finally {
    clearTimeout(finishNode);
  }
});

for (const [label, {modelOnRoot = false, uncached}] of [
  ['ignores a foreign active group without a baseline', {}],
  ['waits for a group with the target on its root', {modelOnRoot: true}],
  ['waits for an active group identified through RPC', {uncached: 'rpc'}],
  ['waits for an active group whose model identity is unverified', {uncached: 'unverified'}],
]) {
  test(`teach_node verification ${label}`, async () => {
    const f = batchFixture(false, {f: processFixture(), onTeach(f) { f.node.FRunning = true; }});
    const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
    store.isLoading = () => true;
    const request = {
      operation_id: 'teach-verify-group', document_id: 'doc-1', workflow_id: 'wf-1',
      mode: 'teach_node', node_id: 'own', wait_ms: 10,
    };
    const op = findStudioOp('dock_canvas_runtime_activation');
    const {browserTask} = op.prepare(request, f.workspaceContext);
    const task = () => ({...browserTask, deadline: Date.now() + 650, operationId: request.operation_id});
    const result = await new Function('page', 'return ' + op.browserCode(task()))(f.page);
    assert.equal(result.status, 'AMBIGUOUS');

    store.isLoading = () => false;
    const model = uncached ? {} : f.node.data;
    const sameModel = (left, right) => left === right || (left === model && right === f.node.data);
    if (uncached) {
      f.globals.bg.ObjectEqualsCached = (left, right) => {
        if (left === model) throw Error('Значение ObjectId не закэшировано');
        return left === right;
      };
      if (uncached === 'rpc') f.globals.bg.ObjectEquals = async (left, right) => sameModel(left, right);
    }
    const group = f.process('1', {Status: 1, loaded: true, ...(modelOnRoot && {ModelNode: model})});
    const child = modelOnRoot ? group : f.process('1.1', {Status: 1, ModelNode: model}, group);
    const foreign = f.process('2', {Status: 1, ModelNode: {}});
    f.node.FRunning = false;
    f.node.data.Status = 4;
    const verify = () => new Function('return ' + op.verifyCode(task()))()(f.page);
    assert.equal((await verify()).status, 'AMBIGUOUS');
    child.data.Status = group.data.Status = 3;
    if (uncached === 'unverified') f.globals.bg.ObjectEqualsCached = sameModel;

    const verified = await verify();
    assert.equal(verified.status, 'SUCCEEDED');
    assert.equal(verified.output.process_status, 3);
    assert.equal(foreign.data.Status, 1);
  });
}

test('teach_node expands a live group without a baseline and reads its failed child', async t => {
  const f = batchFixture(false, {f: processFixture(), onTeach(f) {
    store.isLoading = () => false;
    const group = f.process('1', {Status: 1, loaded: false});
    group.collapse();
    const expand = group.expand;
    group.expand = () => {
      const child = f.process('1.1', {Status: 1, ModelNode: f.node.data}, group);
      group.data.loaded = true;
      let observations = 0;
      store.isLoading = () => {
        if (++observations === 2) {
          Object.assign(child.data, {Status: 5, ErrorDetails: 'Ошибка обучения'});
          group.data.Status = 5;
          f.node.data.Status = 3;
        }
        return false;
      };
      expand();
    };
    t.mock.method(group, 'expand');
  }});
  const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
  store.isLoading = () => true;
  const result = await f.call('activation', 'teach_node', {node_id: 'own', wait_ms: 350});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.process_status, 5);
  assert.equal(result.output.error_message, 'Ошибка обучения');
  assert.equal(store.getRoot().childNodes[0].expand.mock.callCount(), 1);
});

test('teach_node verifies completion after a timeout without repeating any gestures', async () => {
  let clicks = 0, expansions = 0;
  const f = batchFixture(false, {f: processFixture(), onTeach(f) {
    clicks++;
    f.node.FRunning = true;
  }});
  const request = {
    operation_id: 'teach-timeout', document_id: 'doc-1', workflow_id: 'wf-1',
    mode: 'teach_node', node_id: 'own', wait_ms: 10,
  };
  const op = findStudioOp('dock_canvas_runtime_activation');
  const {browserTask} = op.prepare(request, f.workspaceContext);
  const task = () => ({...browserTask, deadline: Date.now() + 650, operationId: request.operation_id});
  const result = await new Function('page', 'return ' + op.browserCode(task()))(f.page);
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  const verify = () => new Function('return ' + op.verifyCode(task()))()(f.page);
  assert.equal((await verify()).status, 'AMBIGUOUS', 'still running');

  f.node.FRunning = false;
  f.node.data.Status = 2;
  assert.equal((await verify()).status, 'AMBIGUOUS', 'intermediate deactivation');
  f.node.data.Status = 4;
  const group = f.process('new-group', {Status: 1, loaded: false});
  group.collapse();
  group.expand = () => { expansions++; };
  assert.equal((await verify()).status, 'AMBIGUOUS', 'group still running');
  group.data.Status = 3;
  const dialog = f.dialog('Ошибка обучения', {ok: () => assert.fail('verifyOnly closed the dialog')});
  assert.equal((await verify()).status, 'AMBIGUOUS', 'open dialog');
  f.hide(dialog);

  const verified = await verify();
  assert.equal(verified.status, 'SUCCEEDED');
  assert.equal(verified.effect_possible, true);
  assert.equal(verified.cleanup_complete, true);
  assert.equal(verified.output.node.status, 4);
  validateActionParameters(op.action.output_schema, verified.output, 'output');
  op.validateReceipt({parameters: request}, verified);
  assert.deepEqual(await verify(), verified);
  assert.equal(clicks, 1);
  assert.equal(expansions, 0);
});

test('teach_node verification waits for an active group without a baseline', async () => {
  const f = batchFixture(false, {f: processFixture(), onTeach(f) { f.node.FRunning = true; }});
  const store = f.main.FConsolePanel.Controller.FProgressForm.FTreeStore;
  store.isLoading = () => true;
  const request = {
    operation_id: 'teach-timeout-loading-baseline', document_id: 'doc-1', workflow_id: 'wf-1',
    mode: 'teach_node', node_id: 'own', wait_ms: 10,
  };
  const op = findStudioOp('dock_canvas_runtime_activation');
  const {browserTask} = op.prepare(request, f.workspaceContext);
  const task = () => ({...browserTask, deadline: Date.now() + 650, operationId: request.operation_id});
  const result = await new Function('page', 'return ' + op.browserCode(task()))(f.page);
  assert.equal(result.status, 'AMBIGUOUS');
  const verify = () => new Function('return ' + op.verifyCode(task()))()(f.page);
  store.isLoading = () => false;
  f.node.FRunning = false;
  f.node.data.Status = 4;
  const group = f.process('1', {Status: 1, loaded: true});

  assert.equal((await verify()).status, 'AMBIGUOUS');
  group.data.Status = 3;
  assert.equal((await verify()).status, 'SUCCEEDED');
});

function portsFixture(readOnly = false, {
  editOutcome = 'commit', misleadingDeleteTid = false, checkOnMouseDown = false, autoEditAppend = false,
  delayEditor = false, grouped = false,
} = {}) {
  const f = fixture(readOnly);
  f.node.data.Status = 1;
  f.globals.bg.ext = {fakegrouping: {IsFakeRecord: record => record.fake === true}};
  const row = (Name, SocketType, IsDerived = false, Optional = false) => ({
    Name, SocketType, IsDerived, Optional, Caption: 'Таблица', DisplayName: Name,
  });
  const persisted = [row('inherited', 0, true), row('a', 0), row('b', 0), row('out', 1)];
  const end = {FGuid: 'consumer'};
  f.diagram.FNodes.FCollection.push(end);
  const external = {
    FGuid: 'link-out', FSourcePort: {FGuid: 'socket-out', parent: f.node, FType: 1, FSubType: 1, FPortIndex: 0},
    FTargetPort: {FGuid: 'socket-in', parent: end, FType: 0, FSubType: 1},
  };
  f.node.FPorts = [{FCollection: [external.FSourcePort]}];
  f.diagram.FLinks.FCollection.push(external);
  let entries = 0;
  const gestures = [];
  const setup = wizardFixture(f, (root) => {
    const page = new (class GenericModelComponentWizard {})();
    const gridHost = f.dom(root, 'GenericModelComponentWizard;grdModelPorts');
    const active = persisted.map(data => ({data: {...data}}));
    if (!active.some(row => row.data.SocketType === 0)) active.unshift({fake: true, data: {SocketType: 0}});
    if (!active.some(row => row.data.SocketType === 1)) active.push({fake: true, data: {SocketType: 1}});
    const grid = f.native(gridHost);
    let selected;
    const elements = new Map();
    const store = {getData: () => ({items: active}), getCount: () => active.length};
    page.FSocketStore = store;
    grid.getStore = () => store;
    grid.getView = () => ({
      getNode: record => elements.get(record),
      getRecord: el => [...elements].find(([, v]) => v === el)?.[0],
    });
    grid.getSelection = () => [selected];
    const menu = f.dom(root, 'mnContextMenu', {className: 'x-menu'});
    f.native(menu).hide = () => f.hide(menu);
    f.hide(menu);
    function render(record) {
      const rowEvents = {event(e) { if (e.type === 'contextmenu') f.show(menu); },
        click: () => { selected = record; }};
      const element = grouped ? f.dom(gridHost, 'port-row', {tag: 'table'}) : f.dom(gridHost, 'port-row', rowEvents);
      let dataRow = element;
      if (grouped) {
        const header = f.dom(element, 'group-row', {tag: 'tr'});
        f.dom(header, 'group-title', {tag: 'td', className: 'x-group-hd-container', text: 'Входы'});
        dataRow = f.dom(element, 'data-row', {tag: 'tr', className: 'x-grid-row'});
        f.dom(dataRow, 'colName', {tag: 'td', className: 'x-grid-cell', ...rowEvents});
        const query = element.querySelector;
        element.querySelector = selector => selector === 'tr.x-grid-row td.x-grid-cell'
          ? query('tr.x-grid-row')?.querySelector('td.x-grid-cell') : query(selector);
      }
      const cell = f.dom(dataRow, 'colOptional');
      const toggle = () => {
        record.data.Optional = !record.data.Optional;
        gestures.push('checkbox');
      };
      f.dom(cell, 'check', {className: 'x-grid-checkcolumn',
        click: checkOnMouseDown ? () => gestures.push('unexpected checkbox click') : toggle,
        event(e) {
          if (checkOnMouseDown && e.type === 'mousedown' && e.button === 0 && e.buttons === 1) toggle();
        },
      });
      elements.set(record, element);
    }
    active.forEach(render);
    for (const [direction, rows] of [[0, active.filter(row => row.data.SocketType === 0)],
      [1, active.filter(row => row.data.SocketType === 1)]]) {
      if (!rows[0]?.fake) continue;
      f.dom(gridHost, 'grdModelPorts;tbl;GroupHeader;' + direction, {event(e) {
        if (e.type !== 'contextmenu') return;
        gestures.push('group header');
        selected = rows[0];
        f.show(menu);
      }});
    }
    function command(name, text, action) {
      return f.dom(menu, 'mnContextMenu;' + name, {className: 'x-menu-item', text, click() {
        f.hide(menu);
        gestures.push(name);
        entries++;
        action();
      }});
    }
    command('btnMoveUp', 'Вверх', () => {
      const i = active.indexOf(selected);
      active.splice(i - 1, 0, ...active.splice(i, 1));
    });
    command('btnMoveDown', 'Вниз', () => {
      const i = active.indexOf(selected);
      active.splice(i + 1, 0, ...active.splice(i, 1));
    });
    command(misleadingDeleteTid ? 'mniDelete' : 'mn.i-1', 'Удалить все...', () => active.splice(0));
    command('mn.i', 'Удалить', () => active.splice(active.indexOf(selected), 1));
    for (const name of ['mniAdd', 'mniInsert']) {
      const item = f.dom(menu, 'mnContextMenu;' + name, {className: 'x-menu-item'});
      const cmp = f.native(item);
      cmp.menu = {};
      cmp.expandMenu = () => {
        gestures.push(name);
        const submenu = f.dom(root, name + '-submenu', {className: 'x-menu'});
        cmp.menu.el = {dom: submenu};
        const hidden = f.dom(submenu, name + '-other-group', {className: 'x-menu-item', text: 'Таблица'});
        f.hide(hidden);
        f.dom(submenu, name + '-table', {className: 'x-menu-item', text: 'Таблица', click() {
          f.hide(menu);
          f.hide(submenu);
          entries++;
          const group = active.filter(row => row.data.SocketType === selected.data.SocketType);
          const index = name === 'mniInsert' ? active.indexOf(selected) : active.indexOf(group.at(-1)) + 1;
          const record = {data: row('', selected.data.SocketType)};
          if (selected.fake) active.splice(active.indexOf(selected), 1, record);
          else active.splice(index, 0, record);
          render(record);
          if (autoEditAppend && name === 'mniAdd' && selected.data.Optional) {
            if (delayEditor) {
              f.native(next).disabled = true;
              setTimeout(() => grid.findPlugin('rowediting').startEdit(record), 75);
            } else grid.findPlugin('rowediting').startEdit(record);
          }
        }});
      };
    }
    grid.findPlugin = name => name === 'rowediting' ? {startEdit(record) {
      gestures.push('start edit');
      const editor = f.dom(root, 'grdModelPorts;roweditor');
      const name = f.field(editor, 'colName_cbx', record.data.Name);
      const label = f.field(editor, 'colDisplayName_txt', record.data.DisplayName);
      f.dom(editor, 'roweditorbuttons;update', {click() {
        if (editOutcome === 'stuck') return;
        if (editOutcome === 'commit') {
          record.data.Name = name.getValue();
          record.data.DisplayName = label.getValue();
        }
        f.hide(editor);
        if (next) f.native(next).disabled = false;
      }});
      if (next) f.native(next).disabled = true;
    }} : null;
    const next = autoEditAppend && f.dom(root, 'btnNext', {click() {
      gestures.push('next');
      f.hide(next);
      f.show(root.querySelector('[data-tid="btnDone"]'));
    }});
    return {pages: [page], hideDone: autoEditAppend, changed: () => entries > 0, apply(close) {
      persisted.splice(0, persisted.length, ...active.filter(row => !row.fake).map(({data}) =>
        ({...data, Name: data.Name || 'Unique'})));
      if (!persisted.some(row => row.Name === 'out')) f.diagram.FLinks.FCollection.splice(0, 1);
      close();
    }};
  });
  return {...f, setup, persisted, gestures, entries: () => entries};
}

test('inspect_ports refuses unsafe native submodel states before opening Setup', async () => {
  for (const [status, locked] of [[4, false], [1, true], [9, false], [undefined, false]]) {
    const f = portsFixture(true);
    f.node.data.Status = Promise.resolve(status);
    f.node.data.Locked = Promise.resolve(locked);
    f.globals.bg.TBGModelNodeStatus = {mnsVendorMalfunction: 9};
    let opens = 0;
    const open = f.setup.click;
    f.setup.click = () => { opens++; open(); };
    const result = await f.call('submodel', 'inspect_ports', {node_id: 'own'});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.output.reason, 'CANVAS_RUNTIME_ACTIVE_NODE_READ_BLOCKED');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, true);
    assert.equal(opens, 0);
  }
});

test('SCNC-154, 157, 171 reads read-only ports, protects inherited rows and permits only optional table inputs', async () => {
  const ro = portsFixture(true);
  const read = await ro.call('submodel', 'inspect_ports', {node_id: 'own'});
  assert.equal(read.status, 'SUCCEEDED');
  assert.equal(read.output.input[0].inherited, true);
  assert.equal(read.output.input[1].optional_editable, true);
  assert.equal(read.output.output[0].optional_editable, false);
  for (const mode of ['reorder_port', 'delete_port', 'insert_port']) {
    const f = portsFixture();
    const result = await f.call('submodel', mode, {node_id: 'own', action: 'apply',
      ...(mode === 'insert_port' ? {port_direction: 'output', port_kind: 'table', optional: true}
        : {port_direction: 'input', port_name: 'inherited', ...(mode === 'reorder_port' && {direction: 'down'})}),
    });
    assert.equal(result.status, 'NOT_APPLIED', mode);
    assert.equal(result.effect_possible, false);
    assert.equal(f.entries(), 0);
  }
});

test('SCNC-148–153 applies and cancels reorder, deletion and insertion with native and graph readback', async () => {
  for (const action of ['cancel', 'apply']) {
    const f = portsFixture();
    const move = await f.call('submodel', 'reorder_port', {node_id: 'own', action,
      port_direction: 'input', port_name: 'b', direction: 'up'});
    assert.equal(move.status, 'SUCCEEDED', action);
    assert.deepEqual(move.output.input.map(row => row.name), action === 'cancel'
      ? ['inherited', 'a', 'b'] : ['inherited', 'b', 'a']);
    assert.equal(move.output.output[0].name, 'out');
    const deletion = await f.call('submodel', 'delete_port', {node_id: 'own', action, port_direction: 'output', port_name: 'out'});
    assert.equal(deletion.status, 'SUCCEEDED', action);
    assert.equal(deletion.output.boundary_paths.length, action === 'apply' ? 0 : 1);
    const insert = await f.call('submodel', 'insert_port', {node_id: 'own', action, port_direction: 'input',
      port_kind: 'table', before_port_name: 'a', name: '', display_name: 'Caption', optional: true});
    assert.equal(insert.status, 'SUCCEEDED', action);
    assert.equal(insert.output.input.some(port => port.name === 'Unique' && port.optional && port.display_name === 'Caption'),
      action === 'apply');
  }
});

test('L2 inserts into an empty group, appends, or inserts before the named port', async () => {
  for (const [port_direction, before_port_name, index, gestures] of [
    ['output', undefined, 0, ['group header', 'mniAdd']],
    ['input', undefined, 3, ['mniAdd']],
    ['input', 'a', 1, ['mniInsert']],
  ]) {
    const f = portsFixture();
    if (port_direction === 'output') {
      f.persisted.pop();
      f.node.FPorts = [];
      f.diagram.FLinks.FCollection.length = 0;
    }
    const result = await f.call('submodel', 'insert_port', {node_id: 'own', action: 'apply',
      port_direction, port_kind: 'table', ...(before_port_name && {before_port_name})}, 250);
    assert.equal(result.status, 'SUCCEEDED', port_direction);
    assert.equal(result.output[port_direction][index].name, 'Unique');
    assert.deepEqual(f.gestures, gestures);
  }
});

test('SCNC-148/151 appends a required table input after an optional input in a grouped grid', async () => {
  const f = portsFixture(false, {autoEditAppend: true, grouped: true});
  f.persisted.splice(0, 3, {...f.persisted[1], Optional: true});
  const result = await f.call('submodel', 'insert_port', {
    node_id: 'own', action: 'apply', port_direction: 'input', port_kind: 'table',
  }, 300);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.input.map(({name, optional, index}) => [name, optional, index]), [
    ['a', true, 0], ['Unique', false, 1],
  ]);
  assert.deepEqual(f.gestures, ['mniAdd', 'start edit', 'next']);
  assert.equal(f.controller.FController, f.model);
});

test('SCNC-152 deletes an optional table input in a grouped grid', async () => {
  const f = portsFixture(false, {grouped: true});
  f.persisted.splice(0, 3, {...f.persisted[1], Optional: true}, f.persisted[2]);
  f.node.FPorts.push({FCollection: ['a', 'b'].map((name, index) => ({
    FGuid: 'socket-' + name, FType: 0, FSubType: 1, FPortIndex: index,
  }))});
  const result = await f.call('submodel', 'delete_port', {
    node_id: 'own', action: 'apply', port_direction: 'input', port_name: 'a',
  }, 300);
  assert.equal(result.status, 'SUCCEEDED', result.error?.message);
  assert.deepEqual(result.output.input.map(port => port.name), ['b']);
  assert.equal(f.controller.FController, f.model);
});

for (const [editOutcome, name] of [['commit'], ['commit', 'required'], ['stuck', 'required']]) {
  test(`C15 SCNC-148/151 handles a delayed second port editor on ${editOutcome} for ${name ?? 'an automatic name'}`, async () => {
    const f = portsFixture(false, {autoEditAppend: true, delayEditor: true, editOutcome});
    f.persisted.splice(0, 3);
    const props = {node_id: 'own', action: 'apply', port_direction: 'input', port_kind: 'table'};
    const first = await f.call('submodel', 'insert_port', {...props, optional: true});
    assert.equal(first.status, 'SUCCEEDED', first.error?.message);
    const second = await f.call('submodel', 'insert_port', {...props, ...(name && {name})}, 450);
    assert.ok(f.controller.FController === f.model, second.error?.message);
    assert.equal(second.status, editOutcome === 'commit' ? 'SUCCEEDED' : 'AMBIGUOUS', second.error?.message);
    assert.deepEqual(f.persisted.filter(port => port.SocketType === 0).map(port => [port.Name, port.Optional]),
      editOutcome === 'commit' ? [['Unique', true], [name ?? 'Unique', false]] : [['Unique', true]]);
  });
}

test('L2 edits and checks the inserted port and refuses to finish an unconfirmed edit', async () => {
  for (const editOutcome of ['commit', 'stuck', 'discard']) {
    const f = portsFixture(false, {editOutcome});
    const result = await f.call('submodel', 'insert_port', {node_id: 'own', action: 'apply',
      port_direction: 'input', port_kind: 'table', before_port_name: 'b',
      name: 'new_port', display_name: 'New caption', optional: true}, 250);
    assert.ok(f.gestures.includes('start edit'));
    if (editOutcome === 'commit') {
      assert.equal(result.status, 'SUCCEEDED');
      assert.deepEqual(result.output.input[2], {
        name: 'new_port', display_name: 'New caption', port_kind: 'table',
        optional: true, inherited: false, optional_editable: true, index: 2,
      });
      assert.deepEqual(f.gestures, ['mniInsert', 'start edit', 'checkbox']);
    } else {
      assert.equal(result.status, 'AMBIGUOUS');
      assert.equal(result.effect_possible, true);
      assert.equal(f.persisted.length, 4);
      assert.deepEqual(f.gestures, ['mniInsert', 'start edit']);
    }
  }
});

test('L2 reorders with Studio button TIDs and deletes only the exact single-port item', async () => {
  const f = portsFixture(false, {misleadingDeleteTid: true});
  const moved = await f.call('submodel', 'reorder_port', {node_id: 'own', action: 'apply',
    port_direction: 'input', port_name: 'a', direction: 'down'});
  assert.equal(moved.status, 'SUCCEEDED');
  assert.deepEqual(moved.output.input.map(port => port.name), ['inherited', 'b', 'a']);
  const deleted = await f.call('submodel', 'delete_port', {node_id: 'own', action: 'apply',
    port_direction: 'output', port_name: 'out'});
  assert.equal(deleted.status, 'SUCCEEDED');
  assert.deepEqual(deleted.output.output, []);
  assert.deepEqual(deleted.output.input.map(port => port.name), ['inherited', 'b', 'a']);
  assert.deepEqual(f.gestures, ['btnMoveDown', 'mn.i']);
});

function previewFixture(useStorageFacade, {delayedTab = null, totalRows = 999999, selectedRowIndex = 6, inactiveMessage = 'Узел не активирован'} = {}) {
  const f = fixture(true);
  let storedEnabled = false, storedPosition = 0, selectedTab = 0;
  let facadeReads = 0, activeTab = 0, loading = false;
  f.globals.bg.UserStorage = {getItem: key => key === 'PreviewEnabled' ? String(storedEnabled) : String(storedPosition)};
  if (useStorageFacade) f.globals.bg.app.previewStorage = {
    GetPreviewEnabled: () => { facadeReads++; return storedEnabled; },
    GetStoredPreviewPosition: () => { facadeReads++; return storedPosition; },
  };
  const window = f.dom(f.mainRoot, 'ModelForm;PreviewWindow', {className: 'x-window'});
  const mf = f.dom(f.document.body, 'MF');
  const backdrop = f.dom(mf, 'preview-mask', {className: 'x-mask x-border-box'});
  const close = () => {
    f.hide(backdrop);
    manager.FPreviewVisible = storedEnabled = false;
    f.hide(window);
    f.hide(root);
  };
  const root = f.dom(window, 'PreviewForm', {event: e => { if (e.key === 'Escape') close(); }});
  const message = f.dom(root, 'status', {className: 'x-component'});
  const manager = {
    FPreviewForm: {FView: f.native(root), FCurrentPreviewNode: null},
    FPreviewWindow: {FView: f.native(window)}, FPreviewPosition: 0, FPreviewVisible: false,
  };
  f.model.FPreviewManager = manager;
  const panels = [0, 1].map(i => f.dom(root, 'PreviewForm;pnl-' + i));
  const ports = ['out-0', 'out-1'].map(FGuid => ({FGuid}));
  const previewForm = manager.FPreviewForm;
  previewForm.FView.getActiveTab = () => f.native(panels[activeTab]);
  previewForm.FTabIdToPort = Object.fromEntries(panels.map((panel, i) => [panel.id, ports[i]]));
  previewForm.FCurrentPreviewPort = ports[0];
  const tabs = [0, 1].map(i => {
    const suffix = i ? '-' + i : '';
    const button = f.dom(root, 'PreviewForm;p.h;t.br;tb' + suffix, {text: 'Output ' + i,
      click: () => {
        activeTab = i;
        tabs.forEach((tab, j) => { f.native(tab).active = i === j; });
        const bind = () => { previewForm.FCurrentPreviewPort = ports[i]; };
        const mount = () => { dataset.remove(); panels[i].appendChild(dataset); };
        const finish = () => { selectedTab = i; loading = false; };
        if (delayedTab) {
          loading = true;
          setTimeout(bind, delayedTab === 'port' ? 200 : 20);
          setTimeout(mount, 70);
          setTimeout(finish, 140);
        } else {
          bind();
          mount();
          finish();
        }
      }});
    f.native(button).card = f.native(panels[i]);
    f.native(button).card.getId = () => panels[i].id;
    f.native(button).active = i === 0;
    return button;
  });
  const dataset = f.dom(panels[0], 'DataSetForm');
  const grid = f.dom(dataset, 'DataSetForm;grdDataTable');
  const form = f.dom(dataset, 'grdDataForm');
  const attr = {data: {Name: 'Column', DisplayValue: 'Value'}};
  f.hide(form);
  const selectedRecord = {};
  Object.assign(f.native(grid), {
    getStore: () => ({indexOf: () => selectedRowIndex, getTotalCount: () => totalRows - selectedTab,
      isLoading: () => loading && dataset.parentElement === panels[activeTab]}),
    getSelection: () => [selectedRecord],
  });
  f.native(form).getStore = () => ({getRange: () => [attr]});
  f.native(dataset).Controller = {Items: {grdDataTable: f.native(grid)}, FColumnInfosStore: {getCount: () => 53}};
  f.dom(dataset, 'DataSetForm;btnTable', {click() { f.hide(form); f.show(grid); }});
  f.dom(dataset, 'DataSetForm;btnForm', {click() { f.hide(grid); f.show(form); }});
  const refresh = entry => {
    manager.FPreviewForm.FCurrentPreviewNode = entry?.FStatus === 4 ? entry : null;
    message.textContent = !entry ? 'Выберите активный узел' : entry.FStatus === 4 ? '' : inactiveMessage;
    if (message.textContent) f.hide(dataset);
    else f.show(dataset);
  };
  f.dom(window, 'PreviewWindow;p.h;close', {click: close});
  const dockedClose = f.dom(root, 'PreviewForm;p.h;btnClose', {click: close});
  f.hide(dockedClose);
  f.dom(window, 'PreviewWindow;p.h;btnDown', {click() {
    manager.FPreviewPosition = storedPosition = 2;
    root.remove();
    f.mainRoot.appendChild(root);
    f.hide(window);
    f.hide(backdrop);
    f.show(dockedClose);
  }});
  for (const [command, pos] of [['btnMaximize', 1], ['btnRestore', 0]]) {
    f.dom(root, 'PreviewForm;p.h;' + command, {click() {
      manager.FPreviewPosition = storedPosition = pos;
      root.remove();
      window.appendChild(root);
      f.show(window);
      f.show(backdrop);
      f.hide(dockedClose);
    }});
  }
  f.dom(window, 'p.h;maximize', {click: () => { manager.FPreviewPosition = storedPosition = 1; }});
  f.dom(window, 'p.h;restore', {click: () => { manager.FPreviewPosition = storedPosition = 0; }});
  const menu = f.dom(f.document.body, 'mn', {className: 'x-menu'});
  f.hide(menu);
  f.model.FNodeContextMenu = f.native(menu);
  f.dom(menu, 'mn;mniShowDataPreview', {click() {
    f.hide(menu);
    f.show(root);
    if (manager.FPreviewPosition !== 2) {
      f.show(window);
      f.show(backdrop);
    }
    manager.FPreviewVisible = storedEnabled = true;
    refresh(f.node);
  }});
  const select = f.diagram.SelectItems;
  f.diagram.SelectItems = nodes => { select(nodes); refresh(nodes[0]); };
  close();
  return {...f, previewForm, ports, tabs, facadeReads: () => facadeReads};
}

test('L5 operates the modal preview and uses the close and placement controls for its position', async () => {
  const f = previewFixture(false);
  const opened = await f.call('preview', 'open', {node_id: 'own'}, 225);
  assert.equal(opened.status, 'SUCCEEDED');
  assert.equal(opened.output.window_controls.can_close, true);
  for (const [layout, position] of [
    ['dock_bottom', 2], ['maximize', 1], ['dock_bottom', 2], ['restore', 0],
  ]) {
    const placed = await f.call('preview', 'set_layout', {layout}, 225);
    assert.equal(placed.status, 'SUCCEEDED', layout);
    assert.equal(placed.output.position_code, position);
    assert.equal(placed.output.window_controls.can_close, true);
  }
  const closed = await f.call('preview', 'set_layout', {layout: 'close_button'}, 225);
  assert.equal(closed.status, 'SUCCEEDED');
  assert.equal(closed.output.visible, false);
});

test('SCNC-232 waits for the selected preview port, mounted data and settled store', async () => {
  for (const delayedTab of ['port', 'store']) {
    const f = previewFixture(false, {delayedTab, totalRows: 2});
    const opened = await f.call('preview', 'open', {node_id: 'own'});
    assert.equal(opened.output.total_rows, 2);
    const tab = await f.call('preview', 'select_tab', {tab_index: 1});
    assert.equal(tab.status, 'SUCCEEDED');
    assert.equal(tab.output.tabs[1].active, true);
    assert.equal(tab.output.total_rows, 1);
    assert.equal(f.previewForm.FCurrentPreviewPort, f.ports[1]);
  }
});

test('SCNC-236 validates Quick Preview receipts with a selected row index above one million', async () => {
  const f = previewFixture(false, {totalRows: 2_000_000, selectedRowIndex: 1_000_001});
  const runtime = createActionRuntime({
    ...f.workspaceContext,
    pinned: {actions: new Map(), selectors: new Map()},
    execute: code => runInNewContext(code)(f.page),
  });
  const result = await runtime.runStudioOp(findStudioOp('dock_canvas_runtime_preview'), {
    operation_id: 'preview-rows', document_id: 'doc-1', workflow_id: 'wf-1', mode: 'open', node_id: 'own',
  });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.total_rows, 2_000_000);
  assert.equal(result.output.selected_row_index, 1_000_001);
});

test('SCNC-228–236, 238 reads preview tabs, grid and form, placement, persisted settings and Escape focus', async () => {
  for (const facade of [true, false]) {
    const f = previewFixture(facade);
    const initial = await f.call('preview', 'inspect');
    assert.equal(initial.output.visible, false);
    assert.equal(initial.output.stored_enabled, false);
    assert.equal(f.facadeReads() > 0, facade);
    const opened = await f.call('preview', 'open', {node_id: 'own'});
    assert.equal(opened.status, 'SUCCEEDED');
    assert.equal(opened.output.column_count, 53);
    assert.equal(opened.output.total_rows, 999999);
    const tab = await f.call('preview', 'select_tab', {tab_title: 'Output 1'});
    assert.equal(tab.output.tabs[1].active, true);
    assert.equal(tab.output.total_rows, 999998);
    for (const view_mode of ['form', 'table']) {
      const result = await f.call('preview', 'set_view_mode', {view_mode});
      assert.equal(result.status, 'SUCCEEDED');
      assert.equal(result.output.selected_row_index, 6);
      if (view_mode === 'form') assert.deepEqual(result.output.form_fields, [{name: 'Column', value: 'Value'}]);
    }
    const selected = await f.call('preview', 'select_canvas_target', {node_id: null});
    assert.match(selected.output.status_message, /Выберите активный узел/);
    const repeat = await f.call('preview', 'select_canvas_target', {node_id: 'own'});
    assert.equal(repeat.output.active_node_id, 'own');
    for (const [layout, position] of [['maximize', 1], ['restore', 0], ['dock_bottom', 2]]) {
      const result = await f.call('preview', 'set_layout', {layout});
      assert.equal(result.status, 'SUCCEEDED', layout);
      assert.equal(result.output.stored_position, position);
      assert.equal(result.output.window_controls.has_dock_right, false);
    }
    const outside = await f.call('preview', 'set_layout', {layout: 'escape', focus_inside: false});
    assert.equal(outside.output.visible, true);
    const inside = await f.call('preview', 'set_layout', {layout: 'escape', focus_inside: true});
    assert.equal(inside.output.visible, false);
    assert.equal(inside.output.stored_enabled, false);
    await f.call('preview', 'open', {node_id: 'own'});
    const maximized = await f.call('preview', 'set_layout', {layout: 'maximize'});
    assert.equal(maximized.status, 'SUCCEEDED');
    assert.equal(maximized.output.stored_position, 1);
    assert.equal(maximized.output.stored_enabled, true);
  }
  const f = previewFixture(false);
  f.node.FStatus = 0;
  f.node.data.Status = 1;
  const inactive = await f.call('preview', 'open', {node_id: 'own'});
  assert.equal(inactive.status, 'SUCCEEDED');
  assert.match(inactive.output.status_message, /Узел не активирован/);
  const closed = await f.call('preview', 'set_layout', {layout: 'close_button'});
  assert.equal(closed.output.visible, false);
});

test('SCNC-222 rechecks process ownership immediately before confirming the shared cancellation', async () => {
  const f = processFixture();
  const parent = f.group();
  const original = f.menu.querySelector('[data-tid="mnContextMenu;mniCancelAllProcesses"]');
  const open = original.click;
  original.click = () => {
    open();
    f.process('1.2', {ModelNode: {}, CanCancelProcess: true, Status: 1}, parent);
  };
  const result = await f.call('processes', 'cancel_all', {confirm: 'yes', allowed_process_ids: ['1', '1.1']});
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.cleanup_complete, false);
  assert.equal(parent.data.Status, 1);
});


for (const [area, mode, create, options] of [
  ['targets', 'configure_target', targetsFixture, {target_path: ['B']}],
  ['targets', 'loop_threads', loopFixture, {parallel_processing: true, max_threads: 4}],
  ['submodel', 'reorder_port', portsFixture, {port_direction: 'input', port_name: 'b', direction: 'up'}],
]) {
  for (const deactivated of [false, true]) {
    test(`C11 P2: ${mode} cancel reports the effect of Setup (deactivated: ${deactivated})`, async () => {
      const f = create();
      f.node.data.Status = 4;
      const open = f.setup.click;
      f.setup.click = () => {
        open();
        if (deactivated) f.node.FStatus = f.node.data.Status = 1;
      };
      const result = await f.call(area, mode, {node_id: 'own', action: 'cancel', ...options});
      assert.equal(result.status, 'SUCCEEDED');
      assert.equal(result.output.applied, false);
      assert.equal(result.cleanup_complete, true);
      assert.equal(result.effect_possible, deactivated);
    });
  }
}

for (const change of ['unchanged', 'unpin', 'foreign dialog']) {
  test(`C11 P2: verify process pin with ${change}`, async () => {
    const f = processFixture();
    const props = {operation_id: 'pin', action: 'pin'};
    const receipt = await f.call('processes', 'panel', props);
    assert.equal(receipt.status, 'SUCCEEDED');
    assert.equal(receipt.output.pinned, true);
    if (change === 'unpin') f.btnPin.click();
    if (change === 'foreign dialog') f.dialog('Unrelated');
    const before = f.pinGestures();
    const verified = await f.verify('processes', 'panel', props);
    assert.equal(verified.status, change === 'unchanged' ? 'SUCCEEDED' : 'AMBIGUOUS');
    if (change === 'unchanged') assert.deepEqual(verified, receipt);
    assert.equal(f.pinGestures(), before);
  });
}

test('C11 P2: verify rechecks preview position', async () => {
  const preview = previewFixture(false);
  const target = {operation_id: 'preview', node_id: 'own'};
  const opened = await preview.call('preview', 'open', target);
  assert.equal(opened.status, 'SUCCEEDED');
  assert.deepEqual(await preview.verify('preview', 'open', target), opened);
  preview.model.FPreviewManager.FPreviewPosition = 1;
  assert.equal((await preview.verify('preview', 'open', target)).status, 'AMBIGUOUS');
});

for (const [label, change] of [
  ['different tab', f => f.tabs[0].click()],
  ['different bound port', f => {
    f.previewForm.FTabIdToPort[f.native(f.tabs[1]).card.getId()] = f.ports[0];
    f.previewForm.FCurrentPreviewPort = f.ports[0];
  }],
  ['unreadable port', f => { delete f.previewForm.FCurrentPreviewPort; }],
]) {
  test(`R12: verify rejects a preview tab receipt after ${label}`, async () => {
    const f = previewFixture(false);
    const props = {operation_id: 'preview-tab', tab_index: 1};
    assert.equal((await f.call('preview', 'open', {node_id: 'own'})).status, 'SUCCEEDED');
    const selected = await f.call('preview', 'select_tab', props);
    assert.equal(selected.status, 'SUCCEEDED');
    assert.deepEqual(await f.verify('preview', 'select_tab', props), selected);
    change(f);
    const currentPort = f.previewForm.FCurrentPreviewPort;
    assert.equal((await f.verify('preview', 'select_tab', props)).status, 'AMBIGUOUS');
    assert.equal(f.previewForm.FCurrentPreviewPort, currentPort);
  });
}

test('C11 P2: verify rechecks native batch bits', async () => {
  const activation = batchFixture(false);
  const batch = {operation_id: 'batch', node_id: 'own', action: 'apply', run_batch_mode: false};
  const applied = await activation.call('activation', 'configure_batch_mode', batch);
  assert.equal(applied.status, 'SUCCEEDED');
  assert.deepEqual(await activation.verify('activation', 'configure_batch_mode', batch), applied);
  activation.node.data.BatchProcModes = 3;
  assert.equal((await activation.verify('activation', 'configure_batch_mode', batch)).status, 'AMBIGUOUS');
});

test('C11 P2: verify rechecks the submodel graph', async () => {
  const submodel = portsFixture();
  const ports = {operation_id: 'ports', node_id: 'own'};
  const inspected = await submodel.call('submodel', 'inspect_ports', ports);
  assert.equal(inspected.status, 'SUCCEEDED');
  assert.deepEqual(await submodel.verify('submodel', 'inspect_ports', ports), inspected);
  submodel.diagram.FLinks.FCollection.pop();
  assert.equal((await submodel.verify('submodel', 'inspect_ports', ports)).status, 'AMBIGUOUS');
});

test('C11 P2: verify rechecks configured target label', async () => {
  const targets = targetsFixture();
  const target = {operation_id: 'target', node_id: 'own', action: 'apply', target_path: ['B']};
  const configured = await targets.call('targets', 'configure_target', target);
  assert.equal(configured.status, 'SUCCEEDED');
  assert.deepEqual(await targets.verify('targets', 'configure_target', target), configured);
  targets.node.FLabel.FRawValue = 'A';
  assert.equal((await targets.verify('targets', 'configure_target', target)).status, 'AMBIGUOUS');
});

for (const [label, change] of [
  ['maximum changes from 4 to 8', f => { f.settings.threads = 8; }],
  ['parallel processing is disabled', f => { f.settings.parallel = false; }],
  ['native maximum becomes unreadable', f => { delete f.component.get_MaxThreadCount; }],
]) {
  test(`C15 SCNC-198 verifies Loop settings with a missing link endpoint and rejects when ${label}`, async t => {
    const f = loopFixture();
    f.diagram.FLinks.FCollection.push({FGuid: 'unrelated-link'});
    const props = {operation_id: 'loop-threads', node_id: 'own', action: 'apply', parallel_processing: true, max_threads: 4};
    const applied = await f.call('targets', 'loop_threads', props);
    assert.equal(applied.status, 'SUCCEEDED');
    assert.equal(applied.output.max_threads, 4);
    const setup = t.mock.method(f.setup, 'click');
    assert.deepEqual(await f.verify('targets', 'loop_threads', props), applied);
    change(f);
    assert.equal((await f.verify('targets', 'loop_threads', props)).status, 'AMBIGUOUS');
    assert.equal(setup.mock.callCount(), 0);
  });
}

test('C11 P2: verify refuses to reuse NOT_APPLIED with a foreign dialog', async () => {
  const f = targetsFixture();
  const props = {operation_id: 'refusal', action: 'apply', node_id: 'own', max_threads: 0};
  const result = await f.call('targets', 'loop_threads', props);
  assert.equal(result.status, 'NOT_APPLIED');
  assert.deepEqual(await f.verify('targets', 'loop_threads', props), result);
  f.dialog('Unrelated');
  assert.equal((await f.verify('targets', 'loop_threads', props)).status, 'AMBIGUOUS');
});

test('C11 L7: optional CheckColumn handles mousedown with no follow-up click', async () => {
  const f = portsFixture(false, {checkOnMouseDown: true});
  const result = await f.call('submodel', 'insert_port', {
    node_id: 'own', action: 'apply', port_direction: 'input', port_kind: 'table', optional: true,
  }, 250);
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.input.at(-1).optional, true);
  assert.deepEqual(f.gestures.filter(gesture => gesture.includes('checkbox')), ['checkbox']);
});

for (const inactiveMessage of ['У этого узла нет выходных портов', 'Порт не активирован',
  'Для порта не существует Быстрого просмотра']) {
  test(`C11 L8: preview confirms «${inactiveMessage}»`, async () => {
    const f = previewFixture(false, {inactiveMessage});
    assert.equal((await f.call('preview', 'open', {node_id: 'own'})).status, 'SUCCEEDED');
    f.node.FStatus = f.node.data.Status = 1;
    f.diagram.SelectItems([]);
    const result = await f.call('preview', 'select_canvas_target', {node_id: 'own'}, 250);
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.output.status_message, inactiveMessage);
  });
}

test('C11 L9: finishWizard acknowledges an allowed warning in data-qtip', async () => {
  const f = targetsFixture(false, false, {warningInDom: true});
  const result = await f.call('targets', 'configure_target', {
    node_id: 'own', action: 'apply', allow_empty: true,
  });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.warning, 'Не выбран целевой компонент.');
  assert.equal(f.warningAcknowledgments(), 1);
});

for (const [kind, className, body] of [
  ['disabled header', 'x-mask x-border-box', ''],
  ['wizard root', 'x-mask', ''],
  ['mask message', 'x-mask-msg', ''],
  ['mask with text', 'x-mask', 'Loading'],
]) {
  test(`C11 L10: wizard classifies ${kind} mask`, async () => {
    const f = targetsFixture();
    const open = f.setup.click;
    f.setup.click = () => {
      open();
      const wizard = f.controller.FController.FView.el.dom;
      const header = f.dom(wizard, 'colTargetDelete', {className: 'x-column-header'});
      f.dom(kind === 'wizard root' ? wizard : header, 'mask', {className, text: body});
    };
    const result = await f.call('targets', 'read_target_config', {node_id: 'own'}, 200);
    assert.equal(result.status, kind === 'disabled header' ? 'SUCCEEDED' : 'AMBIGUOUS');
  });
}

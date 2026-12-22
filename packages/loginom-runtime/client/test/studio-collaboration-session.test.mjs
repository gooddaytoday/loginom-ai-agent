import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {validateActionParameters} from '../lib/action-catalog.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

async function run(fixture, tool, parameters) {
  const operation = findStudioOp(tool);
  assert.ok(operation, tool);
  const request = {document_id: 'doc-1', workflow_id: 'wf-1', operation_id: 'attempt', ...parameters};
  validateActionParameters(operation.tool.inputSchema, request);
  const prepared = operation.prepare(request, fixture.workspaceContext);
  const task = {...prepared.browserTask, operationId: request.operation_id, deadline: Date.now() + 1800};
  const page = {...fixture.page, evaluate: async code =>
    structuredClone(await runInNewContext(code, {...fixture.globals, setTimeout, KeyboardEvent: TestKeyEvent}))};
  const result = structuredClone(await runInNewContext('async page => ' + operation.browserCode(task))(page));
  if (result.status === 'SUCCEEDED') validateActionParameters(operation.action.output_schema, result.output);
  operation.validateReceipt(prepared, result);
  const verify = async () => {
    const code = operation.verifyCode({...task, deadline: Date.now() + 1800});
    return structuredClone(await runInNewContext(code)(page));
  };
  return {result, verify};
}

test('recovery files rejects an unsaved draft before consulting storage', async () => {
  const fixture = createStudioFixture({readOnly: true});
  fixture.prepReceipt.stepSession.nativeSession.get_FileStorage = () => assert.fail('storage call');
  const {result} = await run(fixture, 'dock_collaboration_autosave', {command: 'recovery_files'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'AUTOSAVE_UNSAVED_DRAFT');
  assert.equal(result.effect_possible, false);
});

test('save all requires explicit confirmation in prepare', () => {
  const operation = findStudioOp('dock_collaboration_workspace');
  assert.ok(operation);
  assert.throws(() => operation.prepare({
    operation_id: 'save', document_id: 'doc-1', workflow_id: 'wf-1', command: 'save_all',
  }, createStudioFixture().workspaceContext), /confirm_save/);
});

const autosave = 'dock_collaboration_autosave';
const workspace = 'dock_collaboration_workspace';
const toolTid = name => 'MF;cntMain;tlbMainToolbar;' + name;
const ownFile = '/analyst/copy.lgp';
class TestKeyEvent {
  constructor(type, options) { Object.assign(this, {type, ...options}); }
}
function control(f, root, tid, click, ext = {}, text = '') {
  const button = f.addElement(root, 'button', {tid, ext, text});
  button.click = click ?? (() => assert.fail('Unexpected click on ' + tid));
  return button;
}
function route(f, node, view) {
  const original = f.controller.FController;
  f.controller.FMapStore = {GetNodeByRef: target => ({data: {node: target}})};
  f.controller.DoShowNode = record => {
    f.controller.Node = record;
    f.controller.FController = record.data.node === node ? {FView: {el: {dom: view}}} : original;
    view.style.display = record.data.node === node ? '' : 'none';
  };
  view.style.display = 'none';
}
function menu(f, button, name, setup) {
  return control(f, f.document.body, toolTid(button), () => {
    const mask = f.addElement(f.document.body, 'div', {
      className: 'x-mask x-border-box', attrs: {'data-sticky': 'true'},
    });
    const root = f.addElement(f.document.body, 'div', {tid: 'MF;' + name, className: 'x-menu', ext: {}});
    const manager = f.globals.Ext.WindowManager;
    manager.front = f.components.get(root.id);
    manager.mask = {dom: mask};
    const close = () => {
      root.remove();
      manager.front = null;
      setTimeout(() => mask.remove(), 50);
    };
    root.dispatchEvent = event => {
      assert.equal(event.key, 'Escape');
      close();
    };
    setup(root, close);
  });
}
function timerFixture({viewer = false, hiddenRetry = false} = {}) {
  const f = createStudioFixture({readOnly: viewer});
  const parent = {};
  f.pkg.ParentNode = parent;
  const root = f.addElement(f.document.body, 'div', {tid: 'MF;TF-1;PackagesListForm'});
  route(f, parent, root);
  f.state = {enabled: true, period: 5, opens: 0, applies: 0};
  if (viewer) return f;
  const button = control(f, root, 'MF;TF-1;PackagesListForm;btnAutoSave', () => {
    if (++f.state.opens === 1 && hiddenRetry) return;
    let {enabled, period} = f.state;
    const tid = 'MF;TF-1;PackagesListForm;PackagesAutoSavePanel';
    const panel = f.addElement(root, 'div', {tid, className: 'x-menu'});
    const checkbox = f.addElement(panel, 'div', {tid: tid + ';chbEnableAutoSave', ext: {getValue: () => enabled}});
    f.addElement(checkbox, 'input', {tid: tid + ';chbEnableAutoSave;InputEl'}).click = () => { enabled = !enabled; };
    f.addElement(panel, 'input', {tid: tid + ';edtAutoSavePeriod', ext: {
      getValue: () => period, isDisabled: () => !enabled, isValid: () => Number.isInteger(period),
      setValue: value => { assert.equal(enabled, true); period = value; },
    }});
    control(f, panel, tid + ';btnCancel', () => panel.remove());
    control(f, panel, tid + ';btnApply', () => {
      f.state.applies++;
      f.state.enabled = enabled;
      f.state.period = enabled ? period : 5;
      if (enabled) button.classList.add('x-btn-pressed');
      else button.classList.remove('x-btn-pressed');
      panel.remove();
    });
  });
  button.classList.add('x-btn-pressed');
  return f;
}

test('Viewer gets a timer availability receipt and returns to the workflow', async () => {
  const f = timerFixture({viewer: true});
  const {result} = await run(f, autosave, {command: 'read'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.button_available, false);
  assert.equal(result.output.enabled, null);
  assert.equal(f.controller.Node.data.node, f.workflow);
  const configure = await run(f, autosave, {command: 'configure', enabled: true});
  assert.equal(configure.result.error.code, 'AUTOSAVE_UNAVAILABLE');
});

test('timer retry, apply and panel readback confirm period at the upper boundary', async () => {
  const f = timerFixture({hiddenRetry: true});
  const {result, verify} = await run(f, autosave, {command: 'configure', enabled: true, period_minutes: 35000});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.period_minutes, 35000);
  assert.equal(result.output.button_pressed, true);
  assert.equal(result.output.package_saved, false);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.deepEqual(f.state, {enabled: true, period: 35000, opens: 3, applies: 1});
  assert.deepEqual(await verify(), result);
  assert.equal(f.state.applies, 1);
});

test('timer cancel restores initial settings and invalid periods produce no gesture', async () => {
  const f = timerFixture();
  for (const period_minutes of [0, 35001, 1.5, '2', null]) {
    const {result} = await run(f, autosave, {command: 'configure', enabled: true, period_minutes});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.error.code, 'AUTOSAVE_INVALID_PERIOD');
  }
  assert.equal(f.state.opens, 0);
  const {result} = await run(f, autosave, {command: 'configure', enabled: false, period_minutes: 1, apply: false});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.enabled, true);
  assert.equal(result.output.period_minutes, 5);
  assert.equal(result.effect_possible, false);
  assert.equal(f.state.applies, 0);
});

function setPackages(f, others = []) {
  const session = f.prepReceipt.stepSession.nativeSession;
  Object.assign(f.pkg, {Package: {dirty: true}, PackageName: 'copy', HasRunningNodes: () => false});
  const nodes = [f.pkg, ...others];
  const files = new Map(nodes.filter(node => node.PackageFileName)
    .map(node => [node.PackageFileName, {Size: 64, Time: new Date(0)}]));
  f.main.FMapTree.PackageNodes = {Count: nodes.length, Items: index => nodes[index]};
  session.IsPackageModified = object => object.dirty;
  session.get_FileStorage = () => ({
    FileExists: path => files.has(path), GetFileInfo: path => files.get(path),
    DirectoryExists: path => ['/analyst', '/Common'].includes(path),
  });
  return files;
}
function savedReader() {
  return {PackageFileName: '/Common/library.lgp', PackageName: 'library', ReadOnly: true,
    HasRunningNodes: () => false, Package: {dirty: false}};
}
function toast(f, tid, severity, title, text) {
  const root = f.addElement(f.document.body, 'div', {tid, className: 'x-window bg-notify-msg-color-' + severity,
    ext: {$className: 'Ext.window.Toast'}});
  f.addElement(root, 'span', {tid: tid + ';p.h;p.t', text: title});
  f.addElement(root, 'span', {tid: tid + ';cnt;cnt;cmp', text});
  control(f, root, tid + ';p.h;close', () => root.remove());
  return root;
}

test('recovery files observes only the original and its exact companions', async () => {
  const f = createStudioFixture({packagePath: ownFile, readOnly: true});
  const files = setPackages(f);
  files.set(ownFile + '.autosave', {Size: 8, Time: new Date(1)});
  files.set('/analyst/copy.~lgp', {Size: 16, Time: new Date(2)});
  files.set('/analyst/copy.~autosave', {Size: 32, Time: new Date(3)});
  files.set('/analyst/other.lgp', {Size: 4, Time: new Date(4)});
  const {result} = await run(f, autosave, {command: 'recovery_files'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.files.map(file => file.size_bytes), [64, 8, 16, 32]);
  assert.equal(result.output.files[0].modified_at, new Date(0).toISOString());
});

test('save all refuses both running packages and unsaved drafts with no click', async () => {
  for (const [path, running, reason] of [[ownFile, true, 'SAVE_ALL_PACKAGE_RUNNING'],
    [null, false, 'SAVE_ALL_UNSAVED_DRAFT_PRESENT']]) {
    const f = createStudioFixture({packagePath: path});
    setPackages(f);
    f.pkg.HasRunningNodes = () => running;
    control(f, f.document.body, toolTid('btnPackagesMenu'));
    const {result} = await run(f, workspace, {command: 'save_all', confirm_save: true});
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.effect_possible, false);
    assert.equal(result.error.code, reason);
  }
});

test('save all confirms the changed writable package, skips the reader and consumes only new info', async () => {
  const f = createStudioFixture({packagePath: ownFile});
  const reader = savedReader();
  const files = setPackages(f, [reader]);
  const old = toast(f, 'toast', 'info', 'Информация', 'Earlier notification');
  let saves = 0;
  let notice;
  menu(f, 'btnPackagesMenu', 'MainMenuForm', (root, close) => {
    control(f, root, 'MF;MainMenuForm;btnSaveAllPackages', () => {
      close();
      saves++;
      f.pkg.Package.dirty = false;
      files.set(ownFile, {Size: 68, Time: new Date(1)});
      notice = toast(f, 'toast-1', 'info', 'Информация',
        'Нельзя сохранить пакет "library", открытый только на чтение, без изменения имени');
    });
  });
  const {result, verify} = await run(f, workspace, {command: 'save_all', confirm_save: true});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(f.document.querySelectorAll('.x-mask,.x-menu').length, 0);
  assert.deepEqual(result.output.saved_packages, [{path: ownFile, name: 'copy'}]);
  assert.deepEqual(result.output.skipped_read_only_packages, [{path: reader.PackageFileName, name: 'library'}]);
  assert.equal(result.output.package_saved, true);
  assert.equal(result.output.notices.length, 1);
  assert.equal(notice.isConnected, false);
  assert.equal(old.isConnected, true);
  assert.deepEqual(await verify(), result);
  assert.equal(saves, 1);
});

test('save all leaves the menu untouched if a foreign or message mask appears', async () => {
  for (const className of ['x-mask', 'x-mask x-mask-msg']) {
    const f = createStudioFixture({packagePath: ownFile});
    setPackages(f);
    menu(f, 'btnPackagesMenu', 'MainMenuForm', root => {
      const owner = className === 'x-mask' ? f.document.body : root;
      f.addElement(owner, 'div', {className});
      control(f, root, 'MF;MainMenuForm;btnSaveAllPackages');
    });
    const {result} = await run(f, workspace, {command: 'save_all', confirm_save: true});
    assert.equal(result.error.code, 'COLLABORATION_MENU_BLOCKED');
    assert.equal(result.effect_possible, false);
    assert.equal(result.cleanup_complete, false);
  }
});

test('workspace snapshot classifies controls and dismisses only a matching read-only warning', async () => {
  const f = createStudioFixture({packagePath: ownFile});
  setPackages(f, [savedReader()]);
  menu(f, 'btnPackagesMenu', 'MainMenuForm', root => {
    control(f, root, 'MF;MainMenuForm;btnSaveAsPackage');
    control(f, root, 'MF;MainMenuForm;btnSavePackage', null, {isDisabled: () => true});
  });
  menu(f, 'btnAvatar', 'AppMenuForm', root => control(f, root, 'MF;AppMenuForm;btnLock'));
  const innocent = toast(f, 'toast', 'warning', 'Предупреждение', 'Другой пакет открыт только на чтение');
  const readOnly = toast(f, 'toast-2', 'warning', 'Предупреждение',
    'Пакет "library" открыт только на чтение, потому что он уже открыт другим пользователем, либо к файлу есть доступ только на чтение. Сохранение возможно только под другим именем.');
  const {result} = await run(f, workspace, {command: 'inspect_state', dismiss_read_only_toast: true});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(f.document.querySelectorAll('.x-mask,.x-menu').length, 0);
  assert.equal(result.output.packages[0].is_active, true);
  assert.equal(result.output.packages[1].read_only, true);
  assert.deepEqual(result.output.package_menu.btnSavePackage, {visible: true, disabled: true});
  assert.deepEqual(result.output.app_menu.btnLock, {visible: true, disabled: false});
  assert.deepEqual(result.output.storage_roots, ['/analyst', '/Common']);
  assert.equal(result.output.toasts.length, 2);
  assert.equal(readOnly.isConnected, false);
  assert.equal(innocent.isConnected, true);
});

test('workspace snapshot reports a non-modal error toast and still refuses a modal MessageBox', async () => {
  const f = createStudioFixture({packagePath: ownFile});
  setPackages(f);
  menu(f, 'btnPackagesMenu', 'MainMenuForm', root => control(f, root, 'MF;MainMenuForm;btnOpenPackage'));
  const text = 'Текущий пакет не сохранён';
  const errorToast = toast(f, 'toast-1', 'error', 'Ошибка', text);
  const {result, verify} = await run(f, workspace, {command: 'inspect_state'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.toasts, [{title: 'Ошибка', text, severity: 'error'}]);
  assert.equal(errorToast.isConnected, true);
  assert.deepEqual(await verify(), result);

  const save = await run(f, workspace, {command: 'save_all', confirm_save: true, operation_id: 'error-open'});
  assert.equal(save.result.status, 'NOT_APPLIED');
  assert.equal(save.result.error.code, 'COLLABORATION_BLOCKED');
  f.addElement(f.document.body, 'div', {tid: 'msgbox', className: 'x-window x-message-box',
    ext: {$className: 'Ext.window.MessageBox', modal: true}});
  const blocked = await run(f, workspace, {command: 'inspect_state', operation_id: 'modal-open'});
  assert.equal(blocked.result.status, 'NOT_APPLIED');
  assert.equal(blocked.result.error.code, 'COLLABORATION_BLOCKED');
});

test('password metadata probe focuses the new field and always cancels', async () => {
  const f = createStudioFixture();
  let dialog;
  menu(f, 'btnAvatar', 'AppMenuForm', (root, close) => {
    control(f, root, 'MF;AppMenuForm;btnChangePassword', () => {
      close();
      dialog = f.addElement(f.document.body, 'div', {tid: 'ChangePasswordForm', className: 'x-window'});
      for (const [name, readOnly] of [['edtOldPassword', false], ['edtNewPassword1', true], ['edtNewPassword2', true]]) {
        const field = f.addElement(dialog, 'div', {tid: 'ChangePasswordForm;' + name, ext: {
          readOnly: false, isValid: () => true,
        }});
        const input = Object.assign(f.addElement(field, 'input'), {readOnly, maxLength: 1024});
        Object.defineProperty(input, 'value', {get: () => assert.fail('Password values are private')});
        input.focus = () => { f.document.activeElement = input; input.readOnly = false; };
        f.components.get(field.id).inputEl = {dom: input};
      }
      control(f, dialog, 'ChangePasswordForm;btnApply', null, {disabled: true});
      control(f, dialog, 'ChangePasswordForm;btnCancel', () => dialog.remove());
    });
  });
  const {result} = await run(f, workspace, {command: 'inspect_password_dialog', probe_focus: true});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(f.document.querySelectorAll('.x-mask,.x-menu').length, 0);
  assert.equal(result.output.fields.edtNewPassword1.html_readonly, true);
  assert.equal(result.output.fields.edtNewPassword2.max_length, 1024);
  assert.equal(result.output.focus_probe.html_readonly, false);
  assert.equal(result.output.apply_disabled, true);
  assert.equal(dialog.isConnected, false);
});

test('library candidate inspection uses the full local store without selecting a package', async () => {
  const f = createStudioFixture({packagePath: ownFile});
  const tid = 'MF;TF-1;ReferencesListForm';
  const root = f.addElement(f.document.body, 'div', {tid});
  const references = new (class ReferencesTreeNode {})();
  f.pkg.FSubNodes = {FItems: [references]};
  route(f, references, root);
  const store = f.makeStore([{data: {Title: 'Existing', HintPath: 'existing.lgp'}}], {loaded: false, loadCount: 0});
  f.addElement(root, 'div', {tid: tid + ';ListView', ext: {getStore: () => store}});
  let dialog;
  control(f, root, tid + ';btnAdd', () => {
    dialog = f.addElement(f.document.body, 'div', {tid: 'AddPackageLinkForm', className: 'x-window'});
    const candidates = f.makeStore([
      {data: {text: 'Open library', package: 'available', filename: '/Common/available.lgp'}},
      {data: {text: 'Busy library', package: 'occupied', filename: ''}},
    ], {loaded: false, loadCount: 0});
    f.addElement(dialog, 'div', {tid: 'AddPackageLinkForm;grdOpenPackages', ext: {getStore: () => candidates}});
    control(f, dialog, 'AddPackageLinkForm;btnApply');
    control(f, dialog, 'AddPackageLinkForm;btnCancel', () => dialog.remove());
  });
  const {result} = await run(f, workspace, {command: 'inspect_library_candidates'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(result.output.candidates.map(item => item.selectable_path), [true, false]);
  assert.equal(result.output.package_saved, false);
  assert.equal(dialog.isConnected, false);
  assert.equal(f.controller.Node.data.node, f.workflow);
});

test('publish inspection counts root packages with a method expanded and returns to the workflow tab', async () => {
  const f = createStudioFixture();
  const store = {
    getCount: () => 2,
    getRoot: () => ({childNodes: [{childNodes: [{leaf: true}]}]}),
  };
  f.main.Items.Workspace.getActiveTab = () => f.activeCard ?? f.card;
  control(f, f.document.body, toolTid('btnWebService'), () => {
    const tid = 'MF;TF-2;PublishedPackagesListForm';
    const root = f.addElement(f.document.body, 'div', {tid});
    f.activeCard = {Controller: {FController: {FView: {el: {dom: root}}}}};
    f.tab.classList.remove('x-tab-active');
    f.tab.click = () => { f.activeCard = f.card; f.tab.classList.add('x-tab-active'); root.remove(); };
    control(f, root, tid + ';tbrActions;btnAdd', null, {isDisabled: () => true});
    f.addElement(root, 'div', {tid: tid + ';trpPublishedPackagesList', ext: {getStore: () => store}});
  });
  const {result} = await run(f, workspace, {command: 'inspect_publish'});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.equal(result.output.publication_count, 1);
  assert.equal(result.output.can_publish, false);
  assert.equal(f.activeCard, f.card);
  delete store.getRoot;
  const fallback = await run(f, workspace, {command: 'inspect_publish', operation_id: 'simplified-store'});
  assert.equal(fallback.result.status, 'SUCCEEDED', fallback.result.error?.code);
  assert.equal(fallback.result.output.publication_count, 2);
});

test('collaboration tools fit the budgets and workspace rejects credentials as inputs', () => {
  for (const name of [autosave, workspace]) {
    const op = findStudioOp(name);
    assert.ok(op.enabled({userProfile: true}));
    assert.equal(op.mutates_package, false);
    assert.equal(op.connectionGuard, 'in-receipt');
    assert.ok(Buffer.byteLength(op.tool.description) <= 500);
    for (const schema of [op.tool.inputSchema, op.action.output_schema]) {
      assert.ok(Buffer.byteLength(JSON.stringify(schema)) <= 20_000);
    }
  }
  assert.throws(() => validateActionParameters(findStudioOp(workspace).tool.inputSchema, {
    operation_id: 'inspect', document_id: 'doc-1', workflow_id: 'wf-1',
    command: 'inspect_password_dialog', old_password: 'synthetic input',
  }), /unknown field/);
});

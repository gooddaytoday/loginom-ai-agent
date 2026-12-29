import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const request = {
  operation_id: 'check-mask', document_id: 'doc-1', workflow_id: 'wf-1', name: 'Provider', version_mask: '*',
};
const original = {Title: 'Provider', HintPath: 'deps/provider.lgp', VersionMask: '^2.3.4'};

function fixture({
  nativeError = '', nativeValid = nativeError === '', readOnly = false, fieldReadOnly = false,
  preselected = false, extraRows = [], onOpen, onInput, onCancel,
} = {}) {
  const f = createStudioFixture({readOnly});
  const scope = runInNewContext('globalThis', {...f.globals, setTimeout});
  f.page.evaluate = async code => structuredClone(await scope.eval(code));
  const {prefix} = f.workspaceContext.studioWorkspace.metadata.workflowRef;
  const model = f.controller.FController;
  const canvas = f.addElement(f.document.body, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  model.FDiagram = {FmxGraph: {container: canvas}};
  const links = new (class ReferencesTreeNode {})();
  f.pkg.FSubNodes = {FItems: [links]};
  const root = f.addElement(f.document.body, 'div', {tid: prefix + ';ReferencesListForm'});
  root.style.display = 'none';
  f.controller.FMapStore = {GetNodeByRef: node => ({data: {node}})};
  f.controller.DoShowNode = async record => {
    f.controller.Node = record;
    const scenario = record.data.node === f.workflow;
    f.controller.FController = scenario ? model : {FView: {el: {dom: root}}};
    canvas.style.display = scenario ? '' : 'none';
    root.style.display = scenario ? 'none' : '';
  };
  const events = [];
  const records = [original, ...extraRows].map(data => ({data: {...data}}));
  let selected = preselected ? [records[0]] : [];
  const rowNodes = new Map();
  const list = f.addElement(root, 'div', {tid: root.getAttribute('data-tid') + ';cntTile;ListView', ext: {
    getStore: () => f.makeStore(records, {loaded: false, totalCount: 0}),
    getSelectionModel: () => ({getSelection: () => selected}),
    getNode: record => rowNodes.get(record),
  }});
  const button = (parent, tid, click) => {
    const el = f.addElement(parent, 'button', {tid});
    el.click = click;
    return el;
  };
  records.forEach((record, index) => {
    const row = f.addElement(list, 'div');
    rowNodes.set(record, row);
    button(row, 'title_' + index, () => {
      events.push('select name');
      selected = selected[0] === record ? [] : [record];
    }).textContent = record.data.Title;
    button(row, 'hintpath_' + index, () => events.push('open provider'));
  });
  button(root, 'btnAdd', () => events.push('add'));
  button(root, 'btnDelete', () => events.push('delete'));
  button(f.document.body, 'btnSave', () => events.push('save'));
  button(f.document.body, 'btnSaveAs', () => events.push('save as'));
  button(root, 'btnSetup', () => {
    events.push('open editor');
    const row = selected[0].data;
    const modal = f.addElement(f.document.body, 'div', {tid: 'PackageLinkForm', className: 'x-window'});
    const shown = onOpen?.(row) ?? row;
    f.addElement(modal, 'div', {tid: 'PackageLinkForm;edtName', ext: {getValue: () => shown.Title}});
    f.addElement(modal, 'div', {tid: 'PackageLinkForm;edtPath', ext: {getValue: () => shown.HintPath}});
    const inputEl = {};
    const field = f.addElement(modal, 'div', {tid: 'PackageLinkForm;edtVersion', ext: {
      inputEl, vtype: 'versionmask',
      setValue: value => {
        events.push(['input', value]);
        inputEl.dom.value = onInput?.(value) ?? value;
      },
      getValue: () => inputEl.dom.value,
      validate: () => {
        events.push('validate');
        field.setAttribute('data-errorqtip', nativeError);
        return nativeValid;
      },
    }});
    const input = inputEl.dom = f.addElement(field, 'input');
    input.value = shown.VersionMask;
    input.readOnly = fieldReadOnly;
    input.focus = () => { f.document.activeElement = input; events.push('focus'); };
    input.blur = () => { f.document.activeElement = f.document.body; events.push('blur'); };
    button(modal, 'PackageLinkForm;btnApply', () => { events.push('apply'); row.VersionMask = input.value; });
    button(modal, 'PackageLinkForm;btnCancel', () => {
      events.push('cancel');
      onCancel?.(row);
      modal.remove();
    });
  });
  const execute = code => runInNewContext(code)(f.page);
  const runtime = createActionRuntime({pinned: {actions: new Map(), selectors: new Map()}, execute, ...f.workspaceContext});
  const run = (input = request) => runtime.runStudioOp(findStudioOp('dock_reference_mask_check'), input);
  return {...f, run, events, records, canvas};
}

test('PKGM-200 checks the wildcard in the Studio editor and cancels without changing the reference', async () => {
  assert.ok(findStudioOp('dock_reference_mask_check'), 'Dock reference mask check is registered');
  const f = fixture();
  const result = await f.run();
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.validation, 'valid');
  assert.equal(result.output.applied, false);
  assert.equal(result.output.package_saved, false);
  assert.deepEqual(result.output.reference, {
    name: original.Title, hint_path: original.HintPath, version_mask: original.VersionMask,
  });
  assert.deepEqual(f.events, ['select name', 'open editor', 'focus', ['input', '*'], 'blur', 'validate', 'cancel']);
  assert.deepEqual(f.records, [{data: original}]);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.equal(f.canvas.checkVisibility(), true);
  assert.equal(f.document.querySelectorAll('.x-window').length, 0);
});

test('PKGM-223 reports a native format error even with Apply enabled', async () => {
  const f = fixture({nativeError: 'Неверный формат маски версии'});
  const result = await f.run({...request, version_mask: '^^1.2.3'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.validation, 'invalid_format');
  assert.equal(result.output.version_mask, '^^1.2.3');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(f.events.slice(-4), [['input', '^^1.2.3'], 'blur', 'validate', 'cancel']);
  assert.deepEqual(f.records, [{data: original}]);
});

test('PKGM-223 submits an empty string to the field and reports Studio requiring a value', async () => {
  const f = fixture({nativeError: 'Обязательное поле'});
  const {name, ...byPath} = request;
  const result = await f.run({...byPath, hint_path: original.HintPath, version_mask: ''});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.validation, 'required');
  assert.deepEqual(f.events.slice(-4), [['input', ''], 'blur', 'validate', 'cancel']);
  assert.deepEqual(f.records, [{data: original}]);
});

test('cancellation must be followed by verified readback of the original reference', async () => {
  const f = fixture({onCancel: row => { row.VersionMask = '*'; }});
  const result = await f.run();
  assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_REFERENCE_CHANGED_AFTER_CANCEL');
  assert.equal(result.effect_possible, true);
  assert.equal(f.controller.Node.data.node, f.workflow);
  assert.deepEqual(f.events.slice(-2), ['validate', 'cancel']);
});

for (const [id, masks] of [
  ['PKGM-210', ['1.2.3', '1.0.0-beta.1']],
  ['PKGM-212', ['^1.2.3']],
  ['PKGM-214', ['^0.2.5', '^0.0.4']],
  ['PKGM-215', ['^0.0', '^0']],
  ['PKGM-216', ['~1.2.3', '~1.2', '~0.2']],
  ['PKGM-218', ['~1', '~0']],
  ['PKGM-219', ['^1.2.3-beta.2', '~1.2.3-beta.1', '^1.0.0']],
  ['PKGM-221', ['*', '1.*', '1.2.*']],
]) {
  for (const mask of masks) {
    test(`${id} forwards ${mask} unchanged and reports Studio accepting it`, async () => {
      const f = fixture({preselected: true});
      const result = await f.run({...request, version_mask: mask});
      assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
      assert.equal(result.output.validation, 'valid');
      assert.equal(result.output.version_mask, mask);
      assert.deepEqual(f.events, ['open editor', 'focus', ['input', mask], 'blur', 'validate', 'cancel']);
      assert.deepEqual(f.records, [{data: original}]);
    });
  }
}

for (const mask of ['~1.2.3+1', '1.x.?']) {
  test(`PKGM-223 conveys Studio's format rejection of ${mask}`, async () => {
    const f = fixture({nativeError: 'Неверный формат маски версии'});
    const result = await f.run({...request, version_mask: mask});
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(result.output.validation, 'invalid_format');
    assert.deepEqual(f.events.slice(-4), [['input', mask], 'blur', 'validate', 'cancel']);
    assert.deepEqual(f.records, [{data: original}]);
  });
}

test('requires a string candidate, exact selector and writable prepared scenario', async () => {
  const f = fixture();
  const {name, version_mask, ...ids} = request;
  await assert.rejects(() => f.run({...ids, name}), /version_mask/);
  await assert.rejects(() => f.run({...request, version_mask: 123}), /version_mask/);
  await assert.rejects(() => f.run({...ids, version_mask}), /exactly one/);
  await assert.rejects(() => f.run({...request, hint_path: original.HintPath}), /exactly one/);
  const readOnly = fixture({readOnly: true});
  await assert.rejects(() => readOnly.run(), /writable prepared Studio scenario/);
  assert.deepEqual(f.events, []);
  assert.deepEqual(readOnly.events, []);
});

test('matches name and path exactly and refuses duplicate names before opening the editor', async () => {
  const f = fixture({extraRows: [{...original, HintPath: 'deps/other.lgp'}]});
  for (const [index, name] of ['provider', 'Provider'].entries()) {
    const result = await f.run({...request, name, operation_id: 'check-target-' + index});
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, 'ACCESS_REFERENCE_NOT_UNIQUE');
    assert.equal(f.controller.Node.data.node, f.workflow);
  }
  assert.deepEqual(f.events, []);
  const {name, ...byPath} = request;
  const result = await f.run({...byPath, hint_path: 'deps/other.lgp'});
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.output.reference.hint_path, 'deps/other.lgp');
  assert.equal(f.events.includes('open provider'), false);
});

for (const [scenario, options, code, events] of [
  ['read-only field', {fieldReadOnly: true}, 'ACCESS_REFERENCE_MASK_FIELD_UNAVAILABLE',
    ['select name', 'open editor', 'cancel']],
  ['different reference editor', {onOpen: row => ({...row, HintPath: 'deps/other.lgp'})},
    'ACCESS_REFERENCE_EDITOR_TARGET_UNVERIFIED', ['select name', 'open editor', 'cancel']],
  ['candidate not retained', {onInput: () => '^2.3.4'}, 'ACCESS_REFERENCE_MASK_INPUT_UNVERIFIED',
    ['select name', 'open editor', 'focus', ['input', '*'], 'blur', 'cancel']],
  ['no native validation message', {nativeValid: false}, 'ACCESS_REFERENCE_MASK_VALIDATION_UNVERIFIED',
    ['select name', 'open editor', 'focus', ['input', '*'], 'blur', 'validate', 'cancel']],
]) {
  test(`refuses an unverified check with ${scenario} and restores the scenario`, async () => {
    const f = fixture(options);
    const result = await f.run();
    assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
    assert.equal(result.error.code, code);
    assert.equal(result.cleanup_complete, true);
    assert.deepEqual(f.events, events);
    assert.deepEqual(f.records, [{data: original}]);
    assert.equal(f.controller.Node.data.node, f.workflow);
  });
}

test('leaves a pre-existing properties window untouched', async () => {
  const f = fixture();
  const foreign = f.addElement(f.document.body, 'div', {tid: 'PackageLinkForm', className: 'x-window'});
  const cancel = f.addElement(foreign, 'button', {tid: 'PackageLinkForm;btnCancel'});
  cancel.click = () => { f.events.push('cancel foreign'); foreign.remove(); };
  const result = await f.run();
  assert.equal(result.status, 'NOT_APPLIED', JSON.stringify(result));
  assert.equal(result.error.code, 'ACCESS_WORKSPACE_BUSY');
  assert.deepEqual(f.events, []);
  assert.equal(foreign.isConnected, true);
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function fixture(options) {
  const ui = createStudioFixture(options);
  const model = ui.controller.FController;
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const canvas = ui.addElement(ui.document.body, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
  const graph = {container: canvas, view: {getState: () => null}};
  const annotations = [];
  const nodes = [];
  ui.pkg.MarkdownEnabled = true;
  model.GetMarkdownEnabled = () => ui.pkg.MarkdownEnabled;
  model.FDiagram = {FmxGraph: graph, FAnnotation: {FCollection: annotations}, FNodes: {FCollection: nodes}};
  const evaluate = ui.page.evaluate.bind(ui.page);
  ui.globals.setTimeout = setTimeout;
  ui.page.evaluate = async expression => {
    await evaluate('globalThis.notesTestResult = (' + expression + '); null');
    return structuredClone(await ui.globals.notesTestResult);
  };
  return {...ui, model, graph, annotations, nodes, prefix};
}

async function run(ui, action, args = {}) {
  const op = findStudioOp('dock_scenario_notes');
  assert.ok(op, 'Dock must expose the notes operation');
  const input = {operation_id: 'notes', document_id: 'doc-1', workflow_id: 'wf-1', action, ...args};
  const runtime = createActionRuntime({
    ...ui.workspaceContext, pinned: {actions: new Map(), selectors: new Map()},
    execute: code => Function('return (' + code + ')')()(ui.page),
  });
  return runtime.runStudioOp(op, input);
}

test('reads the prepared canvas in a read-only package without reporting a mutation', async () => {
  const result = await run(fixture({readOnly: true}), 'read');
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, false);
  assert.deepEqual(result.output, {
    document_id: 'doc-1', workflow_id: 'wf-1', action: 'read', markdown_enabled: true,
    annotations: [], comments: [], clipboard_has_annotations: false, package_saved: false,
  });
});

function addNote(ui, id, text = '', style = 6) {
  const shape = ui.addElement(ui.graph.container, 'g', {tid: ui.prefix + ';Graph;Annotation-' + id});
  const item = {FGuid: id, FRawValue: text, FStyleNum: style,
    FCell: {shape, geometry: {x: 80, y: 120, width: 144, height: 64}}};
  ui.annotations.push(item);
  return item;
}

function drawingFixture(options) {
  const ui = fixture(options);
  let selectedNodes = [], selectedNotes = [];
  ui.graph.view.getState = cell => cell.shape && {shape: {node: cell.shape}};
  ui.graph.getSelectionCells = () => [...selectedNodes, ...selectedNotes].map(item => item.FCell);
  ui.model.FWorkFlow = {};
  ui.model.Items = {};
  Object.assign(ui.model.FDiagram, {
    SelectItems(nodes, annotations) {selectedNodes = nodes; selectedNotes = annotations;},
    GetSelectedNodes: () => selectedNodes,
    GetSelectedAnnotations: () => selectedNotes,
  });
  return ui;
}

test('reads nested notes, retains UTF-16 lengths and bounds the wire receipt', async () => {
  const ui = drawingFixture();
  ui.controller.Node.data.node = {ParentNode: ui.workflow};
  const text = 'я🎈\n\"'.repeat(20_000);
  addNote(ui, 'note-1', text, 3);
  addNote(ui, 'note-2', 'short', 20);
  const result = await run(ui, 'read');
  assert.equal(result.status, 'SUCCEEDED');
  const [big, small] = result.output.annotations;
  assert.equal(big.text_length, 100_000);
  assert.equal(big.fill, '#e1f0e1');
  assert.equal(big.text_truncated, true);
  assert.ok(text.startsWith(big.text));
  assert.doesNotMatch(big.text, /[\uD800-\uDBFF]$/u);
  assert.equal(small.text_truncated, false);
  assert.equal(small.stroke, '#ecedf2');
  assert.equal(small.dashed, true);
  const body = JSON.stringify(result);
  assert.ok(Buffer.byteLength(JSON.stringify({structuredContent: result, content: [{type: 'text', text: body}]})) < 46_000);
});

test('applying a palette style to two annotations preserves a neighboring annotation', async () => {
  const ui = drawingFixture();
  const first = addNote(ui, 'note-1', 'first');
  const second = addNote(ui, 'note-2', 'second');
  const neighbor = addNote(ui, 'note-3', 'neighbor');
  ui.model.Items.btnStyle3 = {handler() {
    for (const ann of ui.model.FDiagram.GetSelectedAnnotations()) {
      ann.FStyleNum = 3;
      ann.FCell.style = {fillColor: '#e1f0e1'};
    }
  }};
  ui.graph.getCellStyle = cell => cell.style;
  const result = await run(ui, 'annotation_update', {annotation_ids: [first.FGuid, second.FGuid], style: 3});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.effect_possible, true);
  assert.deepEqual(result.output.annotations.map(ann => ann.style_num), [3, 3]);
  assert.equal(neighbor.FStyleNum, 6);
});

test('expected text mismatch refuses an edit before selection or mutation', async () => {
  const ui = drawingFixture();
  addNote(ui, 'note-1', 'changed');
  const result = await run(ui, 'annotation_update', {annotation_id: 'note-1', expected_text: 'old', text: 'new'});
  assert.equal(result.status, 'NOT_APPLIED');
  assert.equal(result.error.code, 'NOTES_TEXT_MISMATCH');
  assert.equal(result.effect_possible, false);
  assert.equal(ui.annotations[0].FRawValue, 'changed');
});

for (const mixed of [false, true]) {
  test('annotation delete ' + (mixed ? 'cancels a request involving nodes' : 'checks the note-only confirmation'), async () => {
    const ui = drawingFixture();
    addNote(ui, 'note-1', 'selected');
    addNote(ui, 'note-2', 'neighbor');
    let confirmed = 0;
    ui.model.Items.btnRemoveSelected = {handler() {
      const shown = ui.showCloseConfirm(null, {message: mixed
        ? 'Удалить выделенные объекты? Узлы: 1 Заметки: 1' : 'Удалить выделенную заметку?'});
      const close = () => { shown.dialog.remove(); shown.mask.remove(); };
      shown.yesButton.textContent = 'Удалить';
      shown.yesButton.click = () => {
        confirmed++;
        ui.annotations.shift();
        close();
      };
      ui.addElement(shown.dialog, 'button', {tid: 'msgbox;tlb;no', ext: {}}).click = close;
    }};
    const result = await run(ui, 'annotation_delete', {annotation_ids: ['note-1']});
    assert.equal(result.status, mixed ? 'NOT_APPLIED' : 'SUCCEEDED');
    assert.equal(result.error?.code, mixed ? 'NOTES_DELETE_SAFETY_REFUSED' : undefined);
    assert.equal(confirmed, mixed ? 0 : 1);
    assert.deepEqual(ui.annotations.map(ann => ann.FGuid), mixed ? ['note-1', 'note-2'] : ['note-2']);
    assert.equal(result.cleanup_complete, true);
  });
}

test('paste refuses an empty clipboard before touching a toolbar item', async () => {
  const ui = drawingFixture();
  const result = await run(ui, 'annotation_clipboard', {clipboard_action: 'paste'});
  assert.equal(result.error?.code, 'NOTES_CLIPBOARD_EMPTY');
  assert.equal(result.effect_possible, false);
});

for (const [attrs, error] of [
  [{FIconCls: 'bg-vendor-icon-modelvariables'}, 'NOTES_SYSTEM_NODE'],
  [{FLocked: true}, 'NOTES_NODE_LOCKED'],
  [{IsRunning: () => true}, 'NOTES_NODE_RUNNING'],
  [{}, 'NOTES_COMMENT_NOT_FOUND'],
]) {
  test('comment delete refuses ' + error, async () => {
    const ui = drawingFixture();
    ui.nodes.push({FGuid: 'node-1', ...attrs});
    const result = await run(ui, 'comment_delete', {node_id: 'node-1'});
    assert.equal(result.error?.code, error);
    assert.equal(result.status, 'NOT_APPLIED');
    assert.equal(result.effect_possible, false);
  });
}

test('blank comment is refused and Markdown no-op leaves the package clean', async () => {
  const ui = drawingFixture();
  const blank = await run(ui, 'comment_set', {node_id: 'node-1', text: ' \n '});
  assert.equal(blank.error?.code, 'NOTES_EMPTY_COMMENT');
  const same = await run(ui, 'set_markdown', {markdown_enabled: true});
  assert.equal(same.status, 'SUCCEEDED');
  assert.equal(same.effect_possible, false);
  assert.equal(same.output.changed, false);
});

test('a sent mutation with no confirmed result is ambiguous', async () => {
  const ui = drawingFixture();
  ui.model.Items.btnAddAnnotation = {handler() { throw Error('native dispatch failed'); }};
  const result = await run(ui, 'annotation_create');
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.effect_possible, true);
  assert.equal(result.error.code, 'NOTES_RESULT_UNCONFIRMED');
});

test('Markdown Apply uses the native checkbox value and returns to the original submodel', async () => {
  const ui = drawingFixture();
  const submodel = {ParentNode: ui.workflow};
  const listNode = {};
  ui.pkg.ParentNode = listNode;
  ui.controller.Node.data.node = submodel;
  const events = [];
  let selected, checkboxValue = true;
  const row = {data: {PackageNode: ui.pkg}};
  const grid = {
    getStore: () => ({getRange: () => [{data: {PackageNode: {}}}, row]}),
    getSelectionModel: () => ({
      select(record) { selected = record; },
      getSelection: () => [selected],
    }),
  };
  const form = ui.addElement(ui.document.body, 'div');
  const list = {Items: {grdPackagesList: grid}, FView: {el: {dom: form}}};
  ui.controller.FMapStore = {GetNodeByRef: node => ({data: {node}})};
  ui.controller.DoShowNode = record => {
    ui.controller.Node = record;
    events.push(record.data.node === submodel ? 'return' : 'list');
    ui.controller.FController = record.data.node === submodel ? ui.model : list;
  };
  const edit = ui.addElement(form, 'button', {tid: ui.prefix + ';PackagesListForm;btnEdit', ext: {}});
  edit.click = () => {
    assert.equal(selected, row);
    const dialog = ui.addElement(ui.document.body, 'div', {tid: 'PackageForm', className: 'x-window', ext: {}});
    const checkbox = ui.addElement(dialog, 'div', {tid: 'PackageForm;chbMarkdownEnabled',
      ext: {getValue: () => checkboxValue}});
    const input = ui.addElement(checkbox, 'input', {tid: 'PackageForm;chbMarkdownEnabled;InputEl'});
    input.checked = false;
    input.click = () => { checkboxValue = !checkboxValue; events.push('checkbox'); };
    ui.addElement(dialog, 'button', {tid: 'PackageForm;btnApply', ext: {}}).click = () => {
      events.push('apply');
      ui.pkg.MarkdownEnabled = checkboxValue;
      dialog.remove();
    };
  };
  const result = await run(ui, 'set_markdown', {markdown_enabled: false});
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.markdown_enabled, false);
  assert.equal(result.effect_possible, true);
  assert.equal(ui.controller.Node.data.node, submodel);
  assert.deepEqual(events, ['list', 'checkbox', 'apply', 'return']);
});

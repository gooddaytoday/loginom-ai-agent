import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {budgetNotesOutput, notesBudget} from '../lib/studio-ops/scenario-notes-helpers.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

function fixture(options) {
  const ui = createStudioFixture(options);
  const model = ui.controller.FController;
  const prefix = ui.workspaceContext.studioWorkspace.metadata.workflowRef.prefix;
  const form = ui.addElement(ui.document.body, 'div', {tid: prefix + ';ModelForm'});
  model.FView.el.dom = form;
  const canvas = ui.addElement(form, 'div', {tid: prefix + ';ModelForm;cmpDiagram'});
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
    execute: code => runInNewContext(code)(ui.page),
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

test('diagnostic records omit source text and preview without changing the tool reply', () => {
  const op = findStudioOp('dock_scenario_notes');
  const note = {text: 'private note', text_length: 12, text_truncated: false};
  const comment = {...note, text: 'private callout'};
  const preview = {...note, text: 'private preview'};
  const record = {
    parameters: {action: 'annotation_update', text: 'private edit', expected_text: 'private previous'},
    output: {annotation: note, annotations: [note], comment, comments: [comment], preview},
  };
  const safe = op.redactForLog(record);
  assert.doesNotMatch(JSON.stringify(safe), /private/);
  assert.equal(safe.parameters.action, 'annotation_update');
  assert.equal(safe.output.annotations[0].text_length, 12);
  assert.equal(record.output.annotations[0].text, 'private note');
  assert.equal(record.parameters.expected_text, 'private previous');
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
  ui.graph.getCellStyle = cell => cell.style ?? {fillColor: '#ecedf2'};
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

function addNoteLabel(ui, item) {
  const tid = item.FCell.shape.getAttribute('data-tid') + ';Label';
  return ui.addElement(ui.graph.container, 'div', {tid});
}

function markdownEditor(ui, {preview, apply} = {}) {
  const tid = ui.prefix + ';ModelForm;ModalWindow_MarkdownEditor';
  const dialog = ui.addElement(ui.document.body, 'div', {tid, className: 'x-window'});
  const control = (name, options) => ui.addElement(dialog, 'div', {tid: tid + name, ...options});
  let value;
  control(';MarkdownEditor;txtEdit', {ext: {getValue: () => value, setValue: text => { value = text; }}});
  control(';btnApply', {ext: {}}).click = () => { apply(value); dialog.remove(); };
  control(';btnCancel', {ext: {}}).click = () => dialog.remove();
  control(';MarkdownEditor;tabPreview', {ext: {}}).click = () => {
    const panel = control(';MarkdownEditor;pnlPreview');
    const body = ui.addElement(panel, 'div', {className: 'x-panel-body'});
    const content = ui.addElement(body, 'div', {attrs: {'data-ref': 'innerCt'}, text: preview});
    content.querySelector = selector => content.querySelectorAll(selector)[0] ?? null;
    const query = panel.querySelectorAll.bind(panel);
    panel.querySelectorAll = selector => selector === '.x-panel-body [data-ref="innerCt"]'
      ? [content] : query(selector);
  };
}

test('Markdown create waits for the label and preview closes without changing the note', async () => {
  const ui = drawingFixture();
  let item, label, clicks = 0;
  ui.model.Items.btnAddAnnotation = {handler() {
    item = addNote(ui, 'note-1');
    label = addNoteLabel(ui, item);
    label.rect.width = 0;
    ui.addElement(label, 'div', {className: 'mxScrolling'});
    setTimeout(() => { label.rect.width = 120; }, 10);
  }};
  ui.page.mouse = {dblclick(x, y) {
    assert.ok(label.contains(ui.document.elementFromPoint(x, y)));
    clicks++;
    markdownEditor(ui, {preview: 'rendered\n\n', apply: value => { item.FRawValue = value; }});
  }};

  const created = await run(ui, 'annotation_create', {text: '**rendered**'});
  assert.equal(created.status, 'SUCCEEDED');
  const read = await run(ui, 'read', {annotation_id: 'note-1', include_preview: true});
  assert.equal(read.status, 'SUCCEEDED');
  assert.equal(read.output.preview.text, 'rendered');
  assert.equal(read.effect_possible, false);
  assert.equal(item.FRawValue, '**rendered**');
  assert.equal(clicks, 2);
});

test('plain text create and update normalize CRLF and CR before editing', async () => {
  const ui = drawingFixture();
  ui.pkg.MarkdownEnabled = false;
  ui.globals.Event = Event;
  ui.document.elementFromPoint = () => ui.document.body;
  ui.model.Items.btnAddAnnotation = {handler() {
    const item = addNote(ui, 'note-1');
    addNoteLabel(ui, item);
    item.StartEdit = () => {
      const textarea = ui.addElement(ui.graph.container, 'textarea', {
        className: 'mxCellEditor', attrs: {maxlength: '100000'},
      });
      let value = item.FRawValue, focused = false;
      const events = [];
      Object.defineProperty(textarea, 'value', {
        get: () => value,
        set: text => { value = text.replace(/\r\n?/g, '\n'); },
      });
      textarea.focus = () => { focused = true; };
      textarea.dispatchEvent = event => {
        assert.ok(focused && event.bubbles);
        events.push(event.type);
      };
      textarea.blur = () => {
        assert.deepEqual(events, ['input', 'change']);
        item.FRawValue = value;
        textarea.remove();
      };
    };
  }};
  const created = await run(ui, 'annotation_create', {text: 'line1\r\nline2'});
  assert.equal(created.status, 'SUCCEEDED');
  assert.equal(created.output.annotation.text, 'line1\nline2');
  const updated = await run(ui, 'annotation_update', {
    annotation_id: 'note-1', expected_text: 'line1\r\nline2', text: 'line3\rline4',
  });
  assert.equal(updated.status, 'SUCCEEDED');
  assert.equal(updated.output.annotations[0].text, 'line3\nline4');
});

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

test('read keeps a bounded prefix and the requested preview on a crowded canvas', async () => {
  const ui = drawingFixture();
  for (let i = 0; i < 80; i++) {
    addNote(ui, 'a2345678-90ab-cdef-0123-' + String(i).padStart(12, '0'));
  }
  const last = ui.annotations.at(-1);
  last.FRawValue = '**preview**';
  addNoteLabel(ui, last);
  ui.page.mouse = {dblclick() { markdownEditor(ui, {preview: 'preview'}); }};
  for (const args of [{}, {annotation_id: last.FGuid, include_preview: true}]) {
    const result = await run(ui, 'read', args);
    assert.equal(result.status, 'SUCCEEDED');
    assert.equal(result.effect_possible, false);
    const {annotations, annotations_total, annotations_truncated, preview} = result.output;
    assert.ok(annotations.length > 0 && annotations.length < 80);
    assert.equal(annotations[0].annotation_id, ui.annotations[0].FGuid);
    assert.equal(annotations_total, 80);
    assert.equal(annotations_truncated, true);
    assert.equal(preview?.text, args.include_preview ? 'preview' : undefined);
    const body = JSON.stringify(result);
    assert.ok(Buffer.byteLength(JSON.stringify({structuredContent: result, content: [{type: 'text', text: body}]})) < 46_000);
  }
});

for (const text of ['Квартальные продажи', 'я'.repeat(50_000)]) {
  const long = text.length > 19;
  test('read budgets ' + (long ? 'a long preview prefix' : 'the full requested preview') + ' before the lists', () => {
    const budget = notesBudget - 2048;
    const measure = output => {
      const json = JSON.stringify(output);
      return Buffer.byteLength(json) + Buffer.byteLength(JSON.stringify(json));
    };
    const geometry = {position: {x: 80, y: 120}, size: {width: 240, height: 120}};
    const annotations = Array.from({length: 80}, (_, i) => ({
      annotation_id: 'a2345678-90ab-cdef-0123-' + String(i).padStart(12, '0'),
      tid: 'Scenario;Graph;Annotation-' + i, style_num: 3, fill: '#e1f0e1', stroke: '#ecedf2',
      dashed: false, text: 'Annotation ' + i, ...geometry,
    }));
    const comments = Array.from({length: 80}, (_, i) => ({
      node_id: 'b2345678-90ab-cdef-0123-' + String(i).padStart(12, '0'),
      node_label: 'Calculator ' + i, visible: true, expanded: true, text: 'Callout ' + i, ...geometry,
    }));
    const result = budgetNotesOutput({
      action: 'read', annotations, comments, preview: {text, link_enabled: false, image_enabled: false},
    }, budget);
    assert.ok(measure(result) <= budget);
    assert.equal(result.preview.text_length, long ? 50_000 : 19);
    assert.equal(result.preview.text_truncated, long);
    for (const key of ['annotations', 'comments']) {
      assert.equal(result[key + '_total'], 80);
      assert.equal(result[key + '_truncated'], true);
      assert.ok(result[key].length < 80);
    }
    if (long) {
      assert.ok(result.preview.text.length > 0);
      assert.ok(text.startsWith(result.preview.text));
      result.preview.text += text[result.preview.text.length];
      assert.ok(measure({...result, annotations: [], comments: []}) > budget);
    } else {
      assert.equal(result.preview.text, text);
    }
  });
}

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
    const form = ui.model.FView.el.dom;
    let confirmed = 0;
    ui.model.Items.btnRemoveSelected = {handler() {
      form.classList.add('bg-mask-message');
      const shown = ui.showCloseConfirm(null, {message: mixed
        ? 'Удалить выделенные объекты? Узлы: 1 Заметки: 1' : 'Удалить выделенную заметку?'});
      const close = () => {
        shown.dialog.remove();
        shown.mask.remove();
        form.classList.remove('bg-mask-message');
      };
      shown.yesButton.textContent = 'Удалить';
      shown.yesButton.click = () => {
        confirmed++;
        ui.annotations.shift();
        close();
      };
      ui.addElement(shown.dialog, 'button', {tid: 'msgbox;tlb;no', ext: {}}).click = close;
    }};
    ui.globals.setTimeout = () => { throw Error('Deletion dialog did not close'); };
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

function clipboardFixture() {
  const ui = drawingFixture();
  const note = addNote(ui, 'note-1', 'clipboard source');
  const proxy = {note};
  let buffer;
  const clipboard = ui.globals.bg.app.ModelNodesClipboard = {
    IsPastable: () => Boolean(buffer),
    GetWorkflow: () => buffer?.WorkFlow,
    GetBuffer() {
      const current = buffer && {...buffer};
      if (current?.Cut) this.Clear();
      return current;
    },
    SetBuffer({WorkFlow, Nodes, Annotations, Cut}) {
      buffer = {WorkFlow, Nodes, Annotations, Cut};
    },
    Clear() { buffer = null; },
  };
  const prepare = Cut => clipboard.SetBuffer({Cut, WorkFlow: ui.model.FWorkFlow, Nodes: [], Annotations: [proxy]});
  ui.model.Items.btnCopy = {handler: () => prepare(false)};
  ui.model.Items.btnCut = {handler: () => prepare(true)};
  let pasteCalls = 0;
  ui.model.Items.btnPaste = {get disabled() {return !clipboard.IsPastable();}, handler() {
    pasteCalls++;
    const {Annotations, Cut} = clipboard.GetBuffer();
    const original = Annotations[0].note;
    if (Cut) ui.annotations.splice(ui.annotations.indexOf(original), 1);
    const pasted = addNote(ui, 'pasted-note', original.FRawValue);
    ui.model.FDiagram.SelectItems([], [pasted]);
  }};
  ui.globals.setTimeout = () => { throw Error('Clipboard did not settle'); };
  return {ui, clipboard, pasteCalls: () => pasteCalls};
}

test('reading after cut leaves the native clipboard available for exactly one paste', async () => {
  const {ui, clipboard, pasteCalls} = clipboardFixture();
  const cut = await run(ui, 'annotation_clipboard', {clipboard_action: 'cut', annotation_ids: ['note-1']});
  assert.equal(cut.status, 'SUCCEEDED');
  assert.equal(cut.output.clipboard_has_annotations, true);
  for (let i = 0; i < 2; i++) {
    const read = await run(ui, 'read');
    assert.equal(read.output.clipboard_has_annotations, true);
    assert.equal(read.output.annotations[0].annotation_id, 'note-1');
    assert.equal(clipboard.IsPastable(), true);
  }

  const paste = await run(ui, 'annotation_clipboard', {clipboard_action: 'paste'});
  assert.equal(paste.status, 'SUCCEEDED');
  assert.deepEqual(paste.output.pasted_annotation_ids, ['pasted-note']);
  assert.equal(paste.output.clipboard_has_annotations, false);
  assert.equal(clipboard.IsPastable(), false);

  const again = await run(ui, 'annotation_clipboard', {clipboard_action: 'paste'});
  assert.equal(again.error.code, 'NOTES_CLIPBOARD_EMPTY');
  assert.equal(pasteCalls(), 1);
});

for (const replacement of ['node', 'different annotation']) {
  test('read and paste reject the native clipboard overwritten with a ' + replacement, async () => {
    const {ui, clipboard, pasteCalls} = clipboardFixture();
    const other = addNote(ui, 'note-2');
    for (const actions of [['read', 'paste'], ['paste', 'read']]) {
      const copy = await run(ui, 'annotation_clipboard', {clipboard_action: 'copy', annotation_ids: ['note-1']});
      assert.equal(copy.status, 'SUCCEEDED');
      assert.equal(copy.output.clipboard_has_annotations, true);

      clipboard.SetBuffer({
        WorkFlow: ui.model.FWorkFlow, Cut: false,
        Nodes: replacement === 'node' ? [{}] : [],
        Annotations: replacement === 'node' ? [] : [{note: other}],
      });
      for (const action of actions) {
        if (action === 'read') {
          const read = await run(ui, 'read');
          assert.equal(read.status, 'SUCCEEDED');
          assert.equal(read.output.clipboard_has_annotations, false);
        } else {
          const paste = await run(ui, 'annotation_clipboard', {clipboard_action: 'paste'});
          assert.equal(paste.status, 'NOT_APPLIED');
          assert.equal(paste.error.code, 'NOTES_CLIPBOARD_EMPTY');
        }
      }
    }
    assert.equal(pasteCalls(), 0);
  });
}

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

test('reads and moves a relative callout without moving its selected owner', async () => {
  const ui = drawingFixture();
  const nodeTid = ui.prefix + ';Graph;Calculator';
  const shape = ui.addElement(ui.graph.container, 'g', {tid: nodeTid});
  const drawing = ui.addElement(ui.graph.container, 'g', {tid: nodeTid + ';Note'});
  const geometry = {x: 0, y: 0, relative: true, offset: {x: 80, y: -80}, width: 100, height: 64};
  const callout = {FRawValue: 'callout', FIsExpanded: true, FCell: {geometry}};
  const ownerGeometry = {x: 720, y: 480, width: 56, height: 76};
  const node = {
    FGuid: 'node-1', FCell: {shape, geometry: ownerGeometry}, Comment: {GetNote: () => callout},
  };
  ui.nodes.push(node);
  ui.graph.container.rect = {x: 0, y: 0, width: 1200, height: 800};
  drawing.rect = {x: 800, y: 400, width: 100, height: 64};
  ui.graph.view.scale = 1;
  let selected = [node.FCell, callout.FCell];
  const gestures = [];
  ui.graph.getSelectionCells = () => selected;
  ui.graph.setSelectionCell = cell => {
    selected = [cell];
    gestures.push(['select', cell]);
  };
  let start;
  ui.page.mouse = {
    move(x, y, options) {
      if (!options) {
        start = {x, y};
        return;
      }
      const dx = x - start.x, dy = y - start.y;
      for (const cell of selected) {
        const point = cell.geometry.relative ? cell.geometry.offset : cell.geometry;
        point.x += dx;
        point.y += dy;
      }
      drawing.rect.x += dx;
      drawing.rect.y += dy;
    },
    down() { gestures.push(['drag', ...selected]); },
    up() {},
  };
  ui.globals.setTimeout = () => { throw Error('Callout position did not settle'); };

  const node_id = node.FGuid;
  const position = {x: 800, y: 400};
  const read = await run(ui, 'read');
  assert.equal(read.status, 'SUCCEEDED', read.error?.code);
  assert.deepEqual(read.output.comments[0].position, position);

  const moved = await run(ui, 'comment_set', {node_id, offset: {dx: 32, dy: 24}});
  assert.deepEqual(ownerGeometry, {x: 720, y: 480, width: 56, height: 76});
  assert.deepEqual(gestures, [['select', callout.FCell], ['drag', callout.FCell]]);
  assert.deepEqual(geometry.offset, {x: 112, y: -56});
  assert.equal(moved.status, 'SUCCEEDED', moved.error?.code);
  assert.deepEqual(moved.output.comment.position, {x: 832, y: 424});

  const restored = await run(ui, 'comment_set', {node_id, position});
  assert.equal(restored.status, 'SUCCEEDED', restored.error?.code);
  assert.deepEqual(restored.output.comment.position, position);
  assert.deepEqual(geometry.offset, {x: 80, y: -80});
  assert.deepEqual(ownerGeometry, {x: 720, y: 480, width: 56, height: 76});
});

test('callout move corrects auto-scroll and keeps the drag inside the canvas', async () => {
  const ui = drawingFixture();
  const canvas = ui.graph.container;
  canvas.rect = {x: 0, y: 0, left: 0, top: 0, right: 950, bottom: 614, width: 950, height: 614};
  canvas.scrollLeft = 0;
  const nodeTid = ui.prefix + ';Graph;Calculator';
  const shape = ui.addElement(canvas, 'g', {tid: nodeTid});
  const drawing = ui.addElement(canvas, 'g', {tid: nodeTid + ';Note'});
  const ownerPosition = {x: 720, y: 368};
  const owner = {geometry: {...ownerPosition}, shape};
  const geometry = {relative: true, offset: {x: 80, y: -80}, width: 100, height: 64};
  const callout = {FRawValue: 'callout', FIsExpanded: true, FCell: {geometry}};
  const node_id = 'node-1';
  ui.nodes.push({FGuid: node_id, FCell: owner, Comment: {GetNote: () => callout}});
  drawing.getBoundingClientRect = () => ({
    x: owner.geometry.x + geometry.offset.x - canvas.scrollLeft,
    y: owner.geometry.y + geometry.offset.y, width: geometry.width, height: geometry.height,
  });
  ui.graph.view.scale = 1;
  let selected = [owner, callout.FCell];
  ui.graph.getSelectionCells = () => selected;
  ui.graph.setSelectionCell = cell => { selected = [cell]; };

  const drags = [];
  let start;
  ui.page.mouse = {
    move(x, y, options) {
      if (!options) {
        start = {x, y};
        return;
      }
      const dx = x - start.x, dy = y - start.y;
      drags.push({x, dx, dy, scrollLeft: canvas.scrollLeft});
      if (drags.length === 1) canvas.scrollLeft = 27;
      if (drags.length === 3) canvas.scrollLeft = 430;
      for (const cell of selected) {
        const point = cell.geometry.relative ? cell.geometry.offset : cell.geometry;
        const overshoot = drags.length === 1 ? 16 : drags.length === 3 ? 568 - dx : 0;
        point.x += dx + overshoot;
        point.y += dy;
      }
    },
    down() {},
    up() {},
  };
  ui.globals.setTimeout = () => { throw Error('Callout position did not settle'); };

  const position = {x: 840, y: 240};
  const moved = await run(ui, 'comment_set', {node_id, position});
  assert.equal(moved.status, 'SUCCEEDED', moved.error?.code);
  assert.deepEqual(moved.output.comment.position, position);
  assert.deepEqual(drags, [
    {x: 848, dx: 40, dy: -48, scrollLeft: 0},
    {x: 821, dx: -16, dy: 0, scrollLeft: 27},
  ]);
  assert.deepEqual(owner.geometry, ownerPosition);

  const farther = {x: 1048, y: 240};
  const movedFarther = await run(ui, 'comment_set', {node_id, position: farther});
  assert.equal(movedFarther.status, 'SUCCEEDED', movedFarther.error?.code);
  assert.deepEqual(movedFarther.output.comment.position, farther);
  assert.equal(drags.length, 4);
  assert.equal(drags[2].x, 934);
  assert.equal(drags[3].dx, -360);
  assert.ok(drags[3].scrollLeft > 430, 'the second grab needs to scroll into view');
  assert.deepEqual(owner.geometry, ownerPosition);

  // A callout on the top edge needs a deeper grab to keep a horizontal drag horizontal.
  canvas.scrollLeft = 0;
  Object.assign(geometry.offset, {x: 112 - ownerPosition.x, y: -ownerPosition.y});
  const top = {x: 152, y: 0};
  const movedAtTop = await run(ui, 'comment_set', {node_id, position: top});
  assert.equal(movedAtTop.status, 'SUCCEEDED', movedAtTop.error?.code);
  assert.deepEqual(movedAtTop.output.comment.position, top);
  assert.equal(drags[4].dy, 0);
});

test('an unselected callout resizes to 100 by 40 and stays expanded', async () => {
  const ui = drawingFixture();
  const nodeTid = ui.prefix + ';Graph;Calculator';
  const shape = ui.addElement(ui.graph.container, 'g', {tid: nodeTid});
  const drawing = ui.addElement(ui.graph.container, 'g', {tid: nodeTid + ';Note'});
  const callout = {
    FRawValue: 'callout', FIsExpanded: true,
    FCell: {geometry: {x: 80, y: 120, width: 240, height: 120}},
  };
  ui.nodes.push({FGuid: 'node-1', FCell: {shape}, Comment: {GetNote: () => callout}});
  const bounds = {x: 80, y: 120, width: 240, height: 120, right: 320, bottom: 240};
  ui.graph.container.rect = {x: 0, y: 0, width: 800, height: 600};
  drawing.rect = bounds;
  ui.addElement(drawing, 'rect', {attrs: {fill: '#fcf7ae'}}).rect = bounds;
  ui.graph.view.scale = 1;
  ui.graph.setSelectionCell = cell => {
    assert.equal(cell, callout.FCell);
    ui.graph.getSelectionCells = () => [cell];
    const handle = ui.addElement(ui.graph.container, 'image', {attrs: {href: 'sizer.svg'}});
    handle.rect = {x: bounds.right - 16, y: bounds.bottom - 20, width: 10, height: 10};
  };
  assert.deepEqual(ui.graph.getSelectionCells(), []);
  assert.equal(ui.graph.container.querySelectorAll('image').length, 0);

  const snap8 = value => Math.round(value / 8) * 8;
  const geometry = callout.FCell.geometry;
  const resizeWidth = dx => Math.max(100, snap8(geometry.width + dx));
  assert.equal(resizeWidth(-140), 104);
  let start, drag;
  ui.page.mouse = {
    move(x, y, options) {
      if (!options) {
        start = {x, y};
        return;
      }
      drag = {dx: x - start.x, dy: y - start.y};
      geometry.width = resizeWidth(drag.dx);
      geometry.height = Math.max(40, snap8(geometry.height + drag.dy));
    },
    down() {},
    up() {},
  };
  ui.globals.setTimeout = () => { throw Error('Callout size did not settle'); };

  const size = {width: 100, height: 40};
  const resized = await run(ui, 'comment_set', {node_id: 'node-1', size});
  assert.equal(resized.status, 'SUCCEEDED', resized.error?.code);
  assert.deepEqual(drag, {dx: -144, dy: -80});
  assert.deepEqual(resized.output.comment.size, size);
  assert.equal(resized.output.comment.expanded, true);

  const read = await run(ui, 'read');
  assert.equal(read.output.comments[0].expanded, true);

  const update = await run(ui, 'comment_set', {node_id: 'node-1', expanded: true});
  assert.equal(update.status, 'SUCCEEDED');
  assert.equal(update.output.comment.expanded, true);
  assert.deepEqual(update.output.comment.size, size);
});

test('callout resize corrects a size overshoot after auto-scroll', async () => {
  const ui = drawingFixture();
  const canvas = ui.graph.container;
  canvas.rect = {x: 0, y: 0, left: 0, top: 0, right: 950, bottom: 614, width: 950, height: 614};
  canvas.scrollLeft = 0;
  const nodeTid = ui.prefix + ';Graph;Calculator';
  const shape = ui.addElement(canvas, 'g', {tid: nodeTid});
  const drawing = ui.addElement(canvas, 'g', {tid: nodeTid + ';Note'});
  const body = ui.addElement(drawing, 'rect', {attrs: {fill: '#fcf7ae'}});
  const geometry = {x: 800, y: 288, width: 100, height: 88};
  const callout = {FRawValue: 'callout', FIsExpanded: true, FCell: {geometry}};
  ui.nodes.push({FGuid: 'node-1', FCell: {shape}, Comment: {GetNote: () => callout}});
  body.getBoundingClientRect = () => {
    const x = geometry.x - canvas.scrollLeft;
    return {...geometry, x, right: x + geometry.width, bottom: geometry.y + geometry.height};
  };
  drawing.getBoundingClientRect = body.getBoundingClientRect;
  const handle = ui.addElement(canvas, 'image', {attrs: {href: 'sizer.svg'}});
  handle.getBoundingClientRect = () => {
    const {right, bottom} = body.getBoundingClientRect();
    return {x: right - 16, y: bottom - 20, width: 10, height: 10};
  };
  ui.graph.view.scale = 1;
  ui.graph.setSelectionCell = cell => { assert.equal(cell, callout.FCell); };

  const drags = [];
  let start;
  ui.page.mouse = {
    move(x, y, options) {
      if (!options) {
        start = {x, y};
        return;
      }
      const dx = x - start.x, dy = y - start.y;
      drags.push({dx, dy});
      if (drags.length === 1) canvas.scrollLeft = 27;
      geometry.width += dx + (drags.length === 1 ? 16 : 0);
      geometry.height += dy;
    },
    down() {},
    up() {},
  };
  ui.globals.setTimeout = () => { throw Error('Callout size did not settle'); };

  const size = {width: 144, height: 40};
  const result = await run(ui, 'comment_set', {node_id: 'node-1', size});
  assert.equal(result.status, 'SUCCEEDED', result.error?.code);
  assert.deepEqual(drags, [{dx: 44, dy: -48}, {dx: -16, dy: 0}]);
  assert.deepEqual(result.output.comment.size, size);
  assert.deepEqual(result.output.comment.position, {x: 800, y: 288});
});

function pinnedCalloutFixture({left, scale = 1, resizing = false}) {
  const ui = drawingFixture();
  const canvas = ui.graph.container;
  canvas.rect = {x: 0, y: 0, left: 0, top: 0, right: 950, bottom: 614, width: 950, height: 614};
  const nodeTid = ui.prefix + ';Graph;Calculator';
  const shape = ui.addElement(canvas, 'g', {tid: nodeTid});
  const drawing = ui.addElement(canvas, 'g', {tid: nodeTid + ';Note'});
  const ownerPosition = {x: 720, y: 368};
  const owner = {geometry: {...ownerPosition}, shape};
  const position = {x: 1344, y: 288};
  const geometry = {
    relative: true, offset: {x: position.x - ownerPosition.x, y: position.y - ownerPosition.y},
    width: 100, height: 88,
  };
  const callout = {FRawValue: 'callout', FIsExpanded: true, FCell: {geometry}};
  const node_id = 'node-1';
  ui.nodes.push({FGuid: node_id, FCell: owner, Comment: {GetNote: () => callout}});
  const maxScrollLeft = position.x * scale - left, maxScrollTop = 120;
  let scrollLeft = maxScrollLeft, scrollTop = maxScrollTop;
  Object.defineProperties(canvas, {
    scrollLeft: {get: () => scrollLeft, set: value => { scrollLeft = Math.min(maxScrollLeft, Math.max(0, value)); }},
    scrollTop: {get: () => scrollTop, set: value => { scrollTop = Math.min(maxScrollTop, Math.max(0, value)); }},
  });
  drawing.getBoundingClientRect = () => {
    const x = (owner.geometry.x + geometry.offset.x) * scale - canvas.scrollLeft;
    const y = (owner.geometry.y + geometry.offset.y) * scale - canvas.scrollTop;
    const width = geometry.width * scale, height = geometry.height * scale;
    return {x, y, width, height, right: x + width, bottom: y + height};
  };
  if (resizing) {
    const body = ui.addElement(drawing, 'rect', {attrs: {fill: '#fcf7ae'}});
    body.getBoundingClientRect = drawing.getBoundingClientRect;
    const handle = ui.addElement(canvas, 'image', {attrs: {href: 'sizer.svg'}});
    handle.getBoundingClientRect = () => {
      const {right, bottom} = body.getBoundingClientRect();
      return {x: right - 16, y: bottom - 20, width: 10, height: 10};
    };
  }
  ui.graph.view.scale = scale;
  let selected = owner;
  ui.graph.getSelectionCells = () => [selected];
  ui.graph.setSelectionCell = cell => { selected = cell; };

  const drags = [];
  const snap8 = value => Math.round(value / 8) * 8;
  let start;
  ui.page.mouse = {
    move(x, y, options) {
      if (!options) {
        start = {x, y};
        return;
      }
      const dx = x - start.x, dy = y - start.y;
      drags.push({x: start.x, dx, dy});
      if (resizing) {
        geometry.width = Math.max(100, snap8(geometry.width + dx / scale));
        geometry.height = Math.max(40, snap8(geometry.height + dy / scale));
      } else {
        selected.geometry.offset.x += snap8(dx / scale);
        selected.geometry.offset.y += snap8(dy / scale);
      }
    },
    down() { assert.equal(selected, callout.FCell); },
    up() {},
  };
  ui.globals.setTimeout = () => { throw Error('Callout geometry did not settle'); };
  return {ui, node_id, position, drags, owner, ownerPosition};
}

for (const {left, scale, dx, dy, grabX} of [
  {left: 932, scale: 1, dx: 40, dy: 0, grabX: 940},
  {left: 940, scale: 1, dx: 40, dy: 0, grabX: 948},
  {left: 940, scale: 1, dx: 0, dy: 40, grabX: 948},
  {left: 922, scale: 2, dx: 40, dy: 0, grabX: 930},
]) {
  test(`callout move (${dx}, ${dy}) from x=${grabX} at scale ${scale} with scroll pinned`, async () => {
    const {ui, node_id, position, drags, owner, ownerPosition} = pinnedCalloutFixture({left, scale});
    const target = {x: position.x + dx, y: position.y + dy};
    const moved = await run(ui, 'comment_set', {node_id, position: target});
    assert.deepEqual(drags, [{x: grabX, dx: dx * scale, dy: dy * scale}]);
    assert.equal(moved.status, 'SUCCEEDED', moved.error?.code);
    assert.deepEqual(moved.output.comment.position, target);
    assert.deepEqual(owner.geometry, ownerPosition);
  });
}

test('callout resizes from a handle in the right inset with scroll pinned', async () => {
  const {ui, node_id, position, drags, owner, ownerPosition} = pinnedCalloutFixture({left: 850, resizing: true});
  const size = {width: 144, height: 88};
  const resized = await run(ui, 'comment_set', {node_id, size});
  assert.deepEqual(drags, [{x: 939, dx: 44, dy: 0}]);
  assert.equal(resized.status, 'SUCCEEDED', resized.error?.code);
  assert.deepEqual(resized.output.comment.size, size);
  assert.deepEqual(resized.output.comment.position, position);
  assert.deepEqual(owner.geometry, ownerPosition);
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

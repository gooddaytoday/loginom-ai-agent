import assert from 'node:assert/strict';
import {noteStyles, snapNoteGrid} from '../../lib/studio-ops/scenario-notes-helpers.mjs';
import {runLive} from './studio-live.mjs';

// A clean draft under the existing live runner's Save and Save As counters.
export async function scenarioNotesCases({page, run}) {
  const passed = [];
  const step = (id, action, args = {}, expected = {}, code) => ({
    id: 'notes-' + id, tool: 'dock_scenario_notes', args: {action, ...args},
    expected: code ? {} : {package_saved: false, action, ...expected},
    ...(code ? {status: 'NOT_APPLIED', code} : {}),
  });
  const cases = async (...steps) => { passed.push(...await run(steps)); };
  const ids = () => page.evaluate(() => {
    const app = globalThis.bg.app;
    const controller = app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller;
    const diagram = controller.FController.FDiagram;
    const calculator = diagram.FNodes.FCollection.find(node => node.FIconCls === 'bg-vendor-icon-calcdata');
    const owner = calculator?.FCell?.geometry;
    const offset = calculator?.Comment?.GetNote?.()?.FCell?.geometry?.offset;
    return {
      annotations: diagram.FAnnotation.FCollection.map(note => note.FGuid),
      calculator: calculator?.FGuid,
      calculatorPosition: owner && {x: owner.x, y: owner.y},
      calloutPosition: owner && offset && {x: owner.x + offset.x, y: owner.y + offset.y},
    };
  });

  await cases(
    step('initial', 'read', {}, {annotations: [], comments: []}),
    step('empty-paste', 'annotation_clipboard', {clipboard_action: 'paste'}, {}, 'NOTES_CLIPBOARD_EMPTY'),
    step('markdown-on', 'set_markdown', {markdown_enabled: true}, {markdown_enabled: true}),
    step('markdown-noop', 'set_markdown', {markdown_enabled: true}, {changed: false}),
    step('create', 'annotation_create', {text: '**Заметка**', style: 3, position: {x: 112, y: 112}},
      {annotation: {text: '**Заметка**', style_num: 3, fill: '#e1f0e1', position: {x: 112, y: 112}}}),
    step('create-empty', 'annotation_create', {position: {x: 392, y: 248}}, {annotation: {text: '', style_num: 6}}),
  );

  const {annotations: [first, second]} = await ids();
  assert.ok(first && second && first !== second);
  await cases(
    step('preview', 'read', {annotation_id: first, include_preview: true}, {preview: {text: 'Заметка'}}),
    step('stale', 'annotation_update', {annotation_id: first, text: 'new', expected_text: 'old'}, {}, 'NOTES_TEXT_MISMATCH'),
    ...noteStyles.map(({fill, stroke, dashed}, style) => step('style-' + style, 'annotation_update',
      {annotation_id: first, style}, {annotations: [{annotation_id: first, style_num: style, fill, stroke, dashed}]})),
    step('group', 'annotation_update', {annotation_ids: [first, second], style: 3, delta: {dx: 16, dy: 24}},
      {annotations: [{style_num: 3, position: {x: 128, y: 136}}, {style_num: 3, position: {x: 408, y: 272}}]}),
    step('resize', 'annotation_update', {annotation_id: first, size: {width: 240, height: 128}},
      {annotations: [{size: {width: 240, height: 128}}]}),
    step('copy', 'annotation_clipboard', {clipboard_action: 'copy', annotation_ids: [first]},
      {clipboard_has_annotations: true}),
    step('paste', 'annotation_clipboard', {clipboard_action: 'paste', position: {x: 672, y: 104}}),
  );
  const copy = (await ids()).annotations.find(id => id !== first && id !== second);
  assert.ok(copy);
  await cases(
    step('cut', 'annotation_clipboard', {clipboard_action: 'cut', annotation_ids: [copy]}, {clipboard_has_annotations: true}),
    step('cut-deferred', 'read', {}, {annotations: [{annotation_id: copy, text: '**Заметка**'}]}),
    step('cut-paste', 'annotation_clipboard', {clipboard_action: 'paste', position: {x: 672, y: 296}}),
    step('cut-consumed', 'annotation_clipboard', {clipboard_action: 'paste'}, {}, 'NOTES_CLIPBOARD_EMPTY'),
    step('plain-mode', 'set_markdown', {markdown_enabled: false}, {changed: true, markdown_enabled: false}),
    step('plain-edit', 'annotation_update', {annotation_id: first, text: 'Первая\nстрока', expected_text: '**Заметка**'},
      {annotations: [{text: 'Первая\nстрока'}]}),
    step('blank-edit', 'annotation_update', {annotation_id: second, text: '  '}, {annotations: [{text: '  '}]}),
    {id: 'notes-calculator', tool: 'dock_scenario_insert_autolink',
      args: {mode: 'add', node_type: 'transform.calculator', autolink: false, position: {x: 720, y: 480}},
      expected: {package_saved: false, requested_state_verified: true}},
  );
  const {calculator: node_id} = await ids();
  assert.ok(node_id);
  await cases(
    step('comment-blank', 'comment_set', {node_id, text: '   '}, {}, 'NOTES_EMPTY_COMMENT'),
    step('comment-add', 'comment_set', {node_id, text: 'Текст\nвыноски'},
      {comment: {node_id, text: 'Текст\nвыноски', visible: true}}),
    step('comment-hide', 'comment_set', {node_id, visible: false}, {comment: {visible: false}}),
    step('markdown-back', 'set_markdown', {markdown_enabled: true}, {changed: true, markdown_enabled: true}),
    step('comment-edit-hidden', 'comment_set', {node_id, text: '**Выноска**'},
      {comment: {text: '**Выноска**', visible: false}}),
    step('comment-show', 'comment_set', {node_id, visible: true}, {comment: {visible: true}}),
    step('comment-preview', 'read', {node_id, include_preview: true}, {preview: {text: 'Выноска'}}),
    step('comment-resize', 'comment_set', {node_id, size: {width: 240, height: 120}},
      {comment: {size: {width: 240, height: 120}}}),
  );
  const {calculatorPosition, calloutPosition} = await ids();
  assert.ok(calculatorPosition && calloutPosition);
  const size = {width: 240, height: 120};
  const offset = {dx: 32, dy: 24};
  await cases(
    step('comment-offset', 'comment_set', {node_id, offset},
      {comment: {node_id, size, position: {
        x: snapNoteGrid(calloutPosition.x + offset.dx), y: snapNoteGrid(calloutPosition.y + offset.dy),
      }}}),
  );
  assert.deepEqual((await ids()).calculatorPosition, calculatorPosition);
  const position = {x: 800, y: 288};
  await cases(
    step('comment-position', 'comment_set', {node_id, position},
      {comment: {node_id, size, position}}),
  );
  assert.deepEqual((await ids()).calculatorPosition, calculatorPosition);
  const viewport = page.viewportSize();
  assert.ok(viewport);
  try {
    await page.setViewportSize({width: 1280, height: 720});
    const edge = {x: 840, y: 240};
    await cases(step('comment-position-cli-edge', 'comment_set', {node_id, position: edge},
      {comment: {node_id, size, position: edge}}));
    const atEdge = await ids();
    assert.deepEqual(atEdge.calloutPosition, edge);
    assert.deepEqual(atEdge.calculatorPosition, calculatorPosition);
    await cases(step('comment-position-cli-return', 'comment_set', {node_id, position},
      {comment: {node_id, size, position}}));
    const restored = await ids();
    assert.deepEqual(restored.calloutPosition, position);
    assert.deepEqual(restored.calculatorPosition, calculatorPosition);
  } finally {
    await page.setViewportSize(viewport);
  }
  await cases(
    step('comment-collapse', 'comment_set', {node_id, expanded: false}, {comment: {expanded: false}}),
    step('comment-expand', 'comment_set', {node_id, expanded: true}, {comment: {expanded: true}}),
    step('comment-min-size', 'comment_set', {node_id, size: {width: 100, height: 40}},
      {comment: {expanded: true, size: {width: 100, height: 40}}}),
    step('comment-read-min-size', 'read', {}, {comments: [{node_id, expanded: true, size: {width: 100, height: 40}}]}),
    step('comment-keep-expanded', 'comment_set', {node_id, expanded: true},
      {comment: {expanded: true, size: {width: 100, height: 40}}}),
    step('comment-delete', 'comment_delete', {node_id}, {node_id}),
    step('comment-absent', 'comment_delete', {node_id}, {}, 'NOTES_COMMENT_NOT_FOUND'),
  );
  const pasted = (await ids()).annotations.find(id => id !== first && id !== second);
  assert.ok(pasted);
  await cases(
    step('single-delete', 'annotation_delete', {annotation_ids: [pasted]}, {deleted_ids: [pasted]}),
    step('group-delete', 'annotation_delete', {annotation_ids: [first, second]}, {deleted_ids: [first, second]}),
    step('final', 'read', {}, {annotations: [], comments: []}),
  );
  assert.equal((await ids()).calculator, node_id);
  return passed;
}

if (import.meta.main) {
  runLive(scenarioNotesCases).then(report => console.log(JSON.stringify(report))).catch(error => {
    console.error('Studio notes smoke failed', error instanceof assert.AssertionError ? error.message : error.name);
    process.exitCode = 1;
  });
}

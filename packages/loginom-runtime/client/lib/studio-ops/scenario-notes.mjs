import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario, makeStudioBrowserCode, makeStudioVerifyCode, makeStudioReceipt,
} from './shared-browser.mjs';
import {budgetNotesOutput, notesActions, notesBudget, notesPreflight, noteStyles, snapNoteGrid, createNotesGeometry} from './scenario-notes-helpers.mjs';
import {notesSurface, runScenarioNotes} from './scenario-notes-browser.mjs';

const id = STUDIO_ID_SCHEMA;
const bool = {type: 'boolean'};
const string = {type: 'string'};
const number = {type: 'number'};
const integer = {type: 'integer'};
const ids = {type: 'array', items: id, minItems: 1, maxItems: 50, uniqueItems: true};
const action = {type: 'string', enum: notesActions};
const clipboardAction = {type: 'string', enum: ['copy', 'cut', 'paste']};
const position = studioObjectSchema({x: number, y: number});
const size = studioObjectSchema({width: number, height: number});
const offset = studioObjectSchema({dx: number, dy: number});
const identity = {document_id: id, workflow_id: id, action};
const inputSchema = studioObjectSchema({
  operation_id: id, ...identity, annotation_id: id, annotation_ids: ids, node_id: id,
  include_preview: bool, text: string, expected_text: string, style: number, position, size, delta: offset,
  clipboard_action: clipboardAction, visible: bool, expanded: bool, offset, markdown_enabled: bool,
}, ['operation_id', ...Object.keys(identity)]);
const textInfo = {text: string, text_length: integer, text_truncated: bool};
const geometry = {position, size};
const annotation = studioObjectSchema({
  annotation_id: id, tid: {type: 'string'}, ...textInfo, style_num: integer, fill: string, stroke: string, dashed: bool, ...geometry,
});
const comment = studioObjectSchema({node_id: id, node_label: string, ...textInfo, visible: bool, expanded: bool, ...geometry});
const output_schema = studioObjectSchema({
  ...identity, markdown_enabled: bool, package_saved: {type: 'boolean', const: false},
  annotations: {type: 'array', items: annotation}, comments: {type: 'array', items: comment}, annotation, comment,
  annotations_total: integer, annotations_truncated: bool, comments_total: integer, comments_truncated: bool,
  node_id: id, deleted_ids: ids, clipboard_has_annotations: bool, clipboard_action: clipboardAction,
  pasted_annotation_ids: ids, changed: bool,
  preview: studioObjectSchema({...textInfo, has_link: bool, has_image: bool, link_enabled: bool, image_enabled: bool}),
}, [...Object.keys(identity), 'markdown_enabled', 'package_saved']);
const browserArgs = [notesSurface, budgetNotesOutput, noteStyles, notesBudget, makeStudioReceipt,
  snapNoteGrid, createNotesEditor, createNotesGeometry, createMarkdownRoute];
const normalizeId = id => id.replace(/[{}]/g, '').toLowerCase();

export const scenarioNotesOp = {
  tool: {
    name: 'dock_scenario_notes',
    description: 'Read or edit standalone notes and node comment callouts on the active Studio canvas, or change package Markdown mode. Use prepared document and workflow IDs and exact observed targets. Changes stay in memory pending an explicit Save.',
    inputSchema,
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {action_key: 'scenario.notes', revision: '1', capability: 'scenario.notes', timeout_ms: 60_000, output_schema},
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const normalized = {...request};
    for (const key of ['text', 'expected_text']) {
      if (typeof normalized[key] === 'string') normalized[key] = normalized[key].replace(/\r\n?/g, '\n');
    }
    try {
      return prepareStudioScenario(normalized, context, {
        writable: normalized.action !== 'read', extraTask: {refusal: notesPreflight(normalized)},
      });
    } catch {
      throw Error('NOTES_SCENARIO_REQUIRED');
    }
  },
  browserCode: task => makeStudioBrowserCode(runScenarioNotes, task, ...browserArgs),
  verifyCode: task => makeStudioVerifyCode(runScenarioNotes, task, ...browserArgs),
  redactForLog(record) {
    const safe = {...record};
    if (record.parameters) {
      const {text, expected_text, ...parameters} = record.parameters;
      safe.parameters = parameters;
    }
    if (record.output) {
      const {annotation, comment, preview, annotations, comments, ...output} = record.output;
      const omitText = ({text, ...metadata}) => metadata;
      safe.output = {...output,
        ...(annotation && {annotation: omitText(annotation)}),
        ...(comment && {comment: omitText(comment)}),
        ...(preview && {preview: omitText(preview)}),
        ...(annotations && {annotations: annotations.map(omitText)}),
        ...(comments && {comments: comments.map(omitText)}),
      };
    }
    return safe;
  },
  validateReceipt({parameters: p}, {output: o, status, effect_possible: effect}) {
    if (status !== 'SUCCEEDED') return;
    const require = condition => {
      if (!condition) throw Error('Notes receipt does not match the admitted request');
    };
    const matched = (actual, expected) => actual?.length === expected.length &&
      new Set(actual.map(normalizeId)).size === expected.length &&
      expected.every(id => actual.map(normalizeId).includes(normalizeId(id)));
    const sameText = (row, text) => text === undefined ||
      (row.text_length === text.length && row.text === text.slice(0, row.text.length));
    require(Object.keys(identity).every(key => o[key] === p[key]) && o.package_saved === false);
    require(effect === (p.action !== 'read' && !(p.action === 'set_markdown' && o.changed === false)));
    switch (p.action) {
      case 'read':
        require(Array.isArray(o.annotations) && Array.isArray(o.comments) && typeof o.clipboard_has_annotations === 'boolean');
        if (p.include_preview && o.markdown_enabled) require(o.preview);
        break;
      case 'annotation_create':
        require(o.annotation && o.annotation.style_num === (p.style ?? 6) && sameText(o.annotation, p.text ?? ''));
        break;
      case 'annotation_update':
        require(matched(o.annotations?.map(row => row.annotation_id), p.annotation_ids ?? [p.annotation_id]) &&
          o.annotations.every(row => (p.style === undefined || row.style_num === p.style) && sameText(row, p.text)));
        break;
      case 'annotation_delete':
        require(matched(o.deleted_ids, p.annotation_ids));
        break;
      case 'annotation_clipboard':
        require(o.clipboard_action === p.clipboard_action && (p.clipboard_action === 'paste'
          ? o.pasted_annotation_ids?.length > 0 : o.clipboard_has_annotations === true));
        break;
      case 'comment_set':
        require(o.comment?.node_id === p.node_id && sameText(o.comment, p.text) &&
          (p.visible === undefined || o.comment.visible === p.visible) &&
          (p.expanded === undefined || o.comment.expanded === p.expanded));
        break;
      case 'comment_delete':
        require(o.node_id === p.node_id);
        break;
      case 'set_markdown':
        require(o.markdown_enabled === p.markdown_enabled && typeof o.changed === 'boolean');
        break;
    }
  },
  uncertainCode: 'NOTES_RESULT_UNCONFIRMED',
  inspectInstruction: 'Inspect the original notes operation and read the active canvas before trying another mutation.',
};

function createNotesEditor({rt, pkg, graph, guard, drawing, rendered, windowTid, editorTid, dialog, plain,
  wait, blockers, sameCanvas, clickControl, mutate, quiet, setCleanup}) {
  return async function* (item, target, {alreadyOpen = false, preview = false} = {}) {
    const markdown = pkg.MarkdownEnabled;
    if (!alreadyOpen) {
      const label = rendered(item, ';Label');
      const shape = drawing(item);
      const target = label || shape;
      const rect = target?.getBoundingClientRect();
      const x = rect?.x + rect?.width / 2;
      const y = rect?.y + rect?.height / 2;
      const hit = rt.visible(target) && document.elementFromPoint(x, y);
      if (hit && (label?.contains(hit) || shape?.contains(hit))) yield {kind: 'click', x, y, clickCount: 2};
      else {
        guard(typeof item?.StartEdit === 'function');
        item.StartEdit();
      }
    }
    const root = await wait(() => {
      const editor = markdown ? dialog() : plain();
      return editor && !blockers(markdown ? editor : null) && editor;
    });
    if (!markdown) {
      setCleanup(async () => {
        sameCanvas();
        if (plain() === root) graph.cellEditor.stopEditing(true);
        await wait(() => !plain() && quiet(), {cleanup: true});
      });
      root.focus();
      root.value = target;
      guard(root.value === target);
      mutate();
      root.dispatchEvent(new Event('input', {bubbles: true}));
      root.dispatchEvent(new Event('change', {bubbles: true}));
      root.blur();
      if (plain() === root) graph.cellEditor.stopEditing(false);
      await wait(() => !plain());
      setCleanup(null);
      return;
    }

    const cancel = async () => {
      sameCanvas();
      if (dialog() === root && !blockers(root)) clickControl(root, windowTid + ';btnCancel');
      await wait(() => !dialog() && quiet(), {cleanup: true});
    };
    setCleanup(cancel);
    if (preview) {
      const enabled = name => {
        const el = rt.inside(root, editorTid + name);
        return Boolean(el && !rt.native(el)?.disabled && !el.closest('.x-btn-disabled,[aria-disabled="true"]'));
      };
      const link_enabled = enabled('btnLink'), image_enabled = enabled('btnImage');
      clickControl(root, editorTid + 'tabPreview');
      const panel = await wait(() => rt.inside(root, editorTid + 'pnlPreview'));
      const body = await wait(() => rt.one(rt.all('.x-panel-body [data-ref="innerCt"]', panel)));
      const result = {text: (body.innerText ?? body.textContent ?? '').trim(), has_link: Boolean(body.querySelector('a')),
        has_image: Boolean(body.querySelector('img')), link_enabled, image_enabled};
      await cancel();
      setCleanup(null);
      return result;
    }

    const field = rt.native(rt.inside(root, editorTid + 'txtEdit'));
    guard(typeof field?.setValue === 'function');
    field.setValue(target);
    guard(field.getValue() === target);
    const apply = rt.control(root, windowTid + ';btnApply');
    mutate();
    apply.click();
    await wait(() => !dialog());
    setCleanup(null);
  };
}

function createMarkdownRoute({rt, prep, main, ownerReceipt, owner, sourceOperation, active, controller, pkg,
  card, conn, guard, blockers, wait, clickControl, prefix, mutate, setCleanup}) {
  // The scenario check is intentionally suspended only while this tab shows
  // the package's parent list. Keep the original account, package and tab bound.
  const parent = pkg.ParentNode;
  const navigationGuard = () => {
    const current = controller.Node?.data?.node;
    guard(main.Items.Workspace.getActiveTab() === card && prep.document === document &&
      prep.receipts.get(sourceOperation) === ownerReceipt &&
      (current === active || current === parent) && pkg.ParentNode === parent && pkg.ReadOnly === false &&
      main.FMapTree.FServerConnection === conn && conn.Connected === true &&
      conn.UserName === owner.account && conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote &&
      conn.FSession === owner.local && !main.FReconnecting);
  };
  return async value => {
    if (pkg.MarkdownEnabled === value) return false;
    const show = node => {
      navigationGuard();
      const record = controller.FMapStore?.GetNodeByRef?.(node);
      guard(record?.data?.node === node);
      return controller.DoShowNode(record);
    };
    let packageForm;
    const ready = () => {
      navigationGuard();
      const current = controller.FController;
      const el = current?.FDiagram?.FmxGraph?.container;
      return controller.Node?.data?.node === active && rt.visible(el) && !blockers() && current;
    };
    setCleanup(async () => {
      navigationGuard();
      if (packageForm && rt.visible(packageForm) && !blockers(packageForm))
        clickControl(packageForm, 'PackageForm;btnCancel');
      if (controller.Node?.data?.node !== active) {
        guard(!blockers());
        await show(active);
      }
      await wait(ready, {navigation: true, cleanup: true});
    });
    await show(parent);
    const list = await wait(() => {
      navigationGuard();
      return !blockers() && controller.FController?.Items?.grdPackagesList;
    }, {navigation: true});
    const view = list.getStore();
    const records = view.getRange().filter(record => record.data?.PackageNode === pkg);
    guard(records.length === 1);
    const selection = list.getSelectionModel();
    selection.select(records[0]);
    const selected = selection.getSelection();
    guard(selected.length === 1 && selected[0] === records[0]);
    clickControl(controller.FController.FView.el.dom, prefix + ';PackagesListForm;btnEdit');
    packageForm = await wait(() => rt.one(rt.exact('PackageForm')), {navigation: true});
    navigationGuard();
    guard(!blockers(packageForm));
    const checkbox = rt.inside(packageForm, 'PackageForm;chbMarkdownEnabled');
    const cmp = rt.native(checkbox);
    guard(typeof cmp?.getValue === 'function');
    if (cmp.getValue() !== value) {
      const input = cmp.inputEl?.dom ?? rt.inside(checkbox, 'PackageForm;chbMarkdownEnabled;InputEl') ?? checkbox;
      guard(!cmp.disabled && rt.visible(input) && checkbox.contains(input));
      input.click();
    }
    guard(cmp.getValue() === value);
    const apply = rt.control(packageForm, 'PackageForm;btnApply');
    mutate();
    apply.click();
    await wait(() => !rt.visible(packageForm) && !blockers() && pkg.MarkdownEnabled === value, {navigation: true});
    await show(active);
    await wait(() => ready()?.GetMarkdownEnabled?.() === value, {navigation: true});
    setCleanup(null);
    return true;
  };
}

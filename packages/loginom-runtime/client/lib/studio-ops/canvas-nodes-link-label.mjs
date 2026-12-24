import {canvasOperation} from './canvas-nodes-browser.mjs';
import {layoutInventory} from './canvas-nodes-layout.mjs';
const linkTid = {type:'string', minLength:1, maxLength:2048};

export const canvasNodesLinkLabelOp = canvasOperation({
  name:'link_label', actions:['apply', 'cancel'], writable:true,
  description:'Edit or cancel only the label on one visible link identified by its observed link TID. See references/studio/canvas-nodes-commands.md.',
  inputs:{link_tid:linkTid, text:{type:'string', maxLength:200, pattern:'^[^\\x00-\\x1f\\x7f]*$'}},
  prepare({action, link_tid, text}) {
    if (!/^MF;TF(?:-\d+)?;Graph;[^\x00-\x1f\x7f|]+(?:\|[^\x00-\x1f\x7f|]+){3}$/.test(link_tid ?? '') ||
      (action === 'apply') !== (text !== undefined))
      throw Error('Supply one observed link TID and text only for apply (empty text clears the label)');
  },
  output:{
    link_tid:linkTid, editor_value:{type:'string'}, label:{type:'string'}, links_preserved:{const:true},
  },
  runner:runLinkLabel, extras:[linkLabelSurface, layoutInventory],
});

async function runLinkLabel(page, task, runtime, poll, _evaluate, surface, receipt, readLabel, inventory) {
  const {action, text, ...ids} = task.parameters;
  const read = step => page.evaluate(
    ' (' + readLabel + ')((' + runtime + ')(' + JSON.stringify(task) + '),' +
      JSON.stringify({task, step}) + ',' + surface + ',' + inventory + ')',
  );
  let clicked = false;
  try {
    const before = await read('start');
    if (!before?.point) throw Error('The rendered connection is not reachable');
    const withSameGraph = async step => {
      const current = await read(step);
      if (current && current.stamp !== before.stamp) throw Error('The graph changed while editing the link label');
      return current;
    };
    clicked = true;
    await page.mouse.click(before.point.x, before.point.y);
    const selected = await poll(page, Math.min(task.deadline, Date.now() + 2000),
      () => withSameGraph('selected'), {label:'selected connection'});
    if (selected.label !== before.label) throw Error('The exact connection was not selected');
    await page.keyboard.press('F2');
    const opened = await poll(page, task.deadline, () => withSameGraph('editing'), {label:'owned link label editor'});
    const value = action === 'cancel' ? before.label : text;
    // Studio can keep the port name suggested by F2 even when the editor closes with Escape.
    const commit = action === 'apply' || opened.value !== value;
    if (commit) {
      await page.keyboard.press('ControlOrMeta+A');
      if ((await withSameGraph('editing'))?.value !== opened.value) throw Error('The link label editor lost focus');
      if (value) await page.keyboard.insertText(value);
      else await page.keyboard.press('Backspace');
      if ((await withSameGraph('editing'))?.value !== value) throw Error('Studio did not accept the requested link label');
    }
    await page.keyboard.press(commit ? 'Enter' : 'Escape');
    const expected = action === 'cancel' || value.trim() ? value : '';
    const after = await poll(page, task.deadline, async () => {
      const current = await withSameGraph('settled');
      if (action === 'cancel' && current && current.label !== before.label)
        throw Error('Studio did not preserve the original link label');
      return current?.label === expected ? current : null;
    }, {label:'closed editor and verified rendered link label'});
    return receipt(task, {actionKey:task.key, status:'SUCCEEDED', effectPossible:clicked,
      output:{...ids, editor_value:opened.value, label:after.label, links_preserved:true}});
  } catch (error) {
    return receipt(task, {
      actionKey:task.key, status:clicked ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible:clicked, cleanupComplete:!clicked,
      code:clicked ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function linkLabelSurface(rt, {task, step}, surface, inventory) {
  const editing = step === 'editing';
  const state = surface(rt, task, {allowEditor:editing});
  if (!state || state.view !== 'graph' || state.readOnly) return null;
  const {model, graph, canvas} = state;
  const diagram = model.FDiagram;
  const drawing = rt.inside(canvas, task.parameters.link_tid);
  if (!drawing) return null;
  const shape = cell => graph.view?.getState(cell)?.shape?.node;
  const link = rt.one(diagram.FLinks.FCollection.filter(link => shape(link.FCell) === drawing), 'link label owner');
  const cell = link?.FCell;
  const endpoints = [link?.FSourcePort, link?.FTargetPort];
  rt.need(cell?.edge === true && cell.source === endpoints[0]?.FCell && cell.target === endpoints[1]?.FCell &&
    endpoints.every(port => port?.FCell && port.parent && !port.parent.FLocked && !port.parent.FRunning),
    'The original connection or its unlocked endpoints are unavailable');
  const stamp = JSON.stringify(inventory(rt, diagram, null));
  const cells = graph.getSelectionCells();
  const exactSelection = cells.length === 1 && cells[0] === cell && graph.getSelectionCell() === cell;
  if (step !== 'start' && !exactSelection && !(step === 'settled' && cells.length === 0)) {
    if (step === 'selected') return null;
    rt.need(false, 'The selected link changed');
  }
  if (editing) {
    const editor = document.activeElement;
    if (!graph.isEditing()) return null;
    rt.need(rt.visible(editor) && canvas.contains(editor) && editor.matches('textarea.mxCellEditor') &&
      graph.cellEditor?.textarea === editor && graph.cellEditor.editingCell?.parent === cell,
      'The active label editor belongs to another object');
    return {value:editor.value, stamp};
  }
  if (graph.isEditing()) return null;
  if (step === 'selected' && document.activeElement?.matches('input,textarea,[contenteditable="true"]')) return null;
  const labels = new Set([cell, ...(cell.children ?? [])].flatMap(part => {
    const el = graph.view.getState(part)?.text?.node;
    if (!rt.visible(el) || !canvas.contains(el)) return [];
    const texts = el.matches('text') ? [el] : rt.all('text', el);
    if (texts.length) return texts;
    return rt.all('foreignObject, foreignObject div', el).length ? [el] : [];
  }));
  const modelLabel = link.FLabel;
  if (modelLabel) {
    rt.need(modelLabel.FCell?.parent === cell && typeof modelLabel.FRawValue === 'string',
      'The model label does not belong to the requested link');
  }
  rt.need(labels.size === (modelLabel ? 1 : 0), 'The rendered text does not match the model label');
  const label = modelLabel?.FRawValue ?? '';
  if (step !== 'start') return {label, stamp};

  for (const curve of [drawing, ...drawing.querySelectorAll('path')]) {
    const length = curve.getTotalLength?.();
    const matrix = curve.getScreenCTM?.();
    if (!(length > 0) || !matrix) continue;
    for (const fraction of [0.5, 0.25, 0.75, 0.125, 0.875]) {
      const point = curve.getPointAtLength(length * fraction);
      const x = matrix.a * point.x + matrix.c * point.y + matrix.e;
      const y = matrix.b * point.x + matrix.d * point.y + matrix.f;
      if (drawing.contains(document.elementFromPoint(x, y))) return {point:{x, y}, label, stamp};
    }
  }
  return null;
}

import {canvasOperation} from './canvas-nodes-browser.mjs';
import {layoutInventory} from './canvas-nodes-layout.mjs';
import {STUDIO_ID_SCHEMA} from './shared-browser.mjs';

export const canvasNodesLabelEditOp = canvasOperation({
  name:'label_edit', actions:['apply', 'cancel'], writable:true,
  description:'Use the node’s inline title editor for blank input, extended titles, or cancellation. For an ordinary nonblank rename up to 200 characters use dock_scenario_rename. See references/studio/canvas-nodes.md.',
  inputs:{node_id:STUDIO_ID_SCHEMA, text:{type:'string', maxLength:5002}},
  output:{node_id:STUDIO_ID_SCHEMA, label:{type:'string', maxLength:5000}, changed:{type:'boolean'}, cancelled:{type:'boolean'}},
  prepare({action, node_id, text}) {
    if (!node_id || text === undefined || /[;|<>"'\\\x00-\x1f\x7f]/.test(text))
      throw Error('Supply one node ID and text without control characters or Loginom TID delimiters');
    if (action === 'apply' && text.trim() && text.length <= 200)
      throw Error('Use dock_scenario_rename for an ordinary nonblank title');
  },
  runner:runEdit, extras:[editSurface, layoutInventory],
});

async function runEdit(page, task, runtime, poll, _evaluate, surface, receipt, readEdit, inventory) {
  const {action, text, ...ids} = task.parameters;
  let value = text.slice(0, 5000);
  if (/[\uD800-\uDBFF]$/.test(value)) value = value.slice(0, -1);
  const read = editing => page.evaluate(
    `(${readEdit})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, editing, value})},${surface},${inventory})`,
  );
  const finish = (status, rest) => receipt(task, {actionKey:task.key, status, ...rest});
  let effect = false;
  try {
    const before = await read(false);
    if (!before?.point) throw Error('The active node title is not reachable');
    const changed = action === 'apply' && Boolean(value.trim()) && value !== before.label;
    const expected = changed ? value : before.label;
    effect = true;
    await page.mouse.dblclick(before.point.x, before.point.y);
    const opened = await poll(page, task.deadline, () => read(true), {label:'owned inline title editor'});
    if (opened.value !== before.label || opened.stamp !== before.stamp) throw Error('The original title editor changed');
    await page.keyboard.press('ControlOrMeta+A');
    const active = await read(true);
    if (active?.value !== before.label || active.stamp !== before.stamp)
      throw Error('Inline title focus or ownership was lost');
    if (value) await page.keyboard.insertText(value);
    else await page.keyboard.press('Backspace');
    const typed = await read(true);
    if (typed?.value !== value || typed.stamp !== before.stamp) throw Error('Studio did not receive the exact title text');
    await page.keyboard.press(action === 'cancel' ? 'Escape' : 'Enter');
    await poll(page, task.deadline, async () => {
      const after = await read(false);
      if (after && after.stamp !== before.stamp) throw Error('The graph changed beyond the requested title');
      return after?.label === expected ? after : null;
    }, {label:'closed title editor and confirmed node label'});
    return finish('SUCCEEDED', {effectPossible:effect,
      output:{...ids, label:expected, changed, cancelled:action === 'cancel'}});
  } catch (error) {
    return finish(effect ? 'AMBIGUOUS' : 'NOT_APPLIED', {
      effectPossible:effect, cleanupComplete:!effect,
      code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function editSurface(rt, {task, editing, value}, surface, inventory) {
  const state = surface(rt, task, {allowEditor:editing});
  if (!state || state.view !== 'graph' || state.readOnly) return null;
  const {model, graph, canvas} = state;
  const diagram = model.FDiagram;
  const {node_id, action} = task.parameters;
  const node = rt.one(diagram.FNodes.FCollection.filter(node => node.FGuid === node_id), 'inline label owner');
  const label = node?.FLabel;
  rt.need(node && !node.FLocked && !node.FRunning && node !== diagram.GenericInputNode &&
    node !== diagram.GenericOutputNode && node.FIconCls !== 'bg-vendor-icon-modelvariables' &&
    label?.parent === node && label.FCell?.parent === node.FCell && typeof label.FRawValue === 'string',
    'The original unlocked node label is unavailable');
  if (action === 'apply' && value.trim() && diagram.FNodes.FCollection.some(
    other => other !== node && other.FLabel?.FRawValue === value,
  )) throw Error('The requested title is already in use');
  const stamp = JSON.stringify(inventory(rt, diagram, null, node_id));
  const editors = rt.all('textarea.mxCellEditor[maxlength="5000"]', canvas);
  if (editing) {
    const editor = rt.one(editors, 'inline label editor');
    if (!editor) return null;
    rt.need(editor === graph.cellEditor?.textarea && graph.cellEditor.getEditingCell?.() === label.FCell &&
      editor === document.activeElement, 'A different inline editor is active');
    return {value:editor.value, stamp};
  }
  if (editors.length) return null;
  const drawing = graph.view?.getState(label.FCell)?.text?.node;
  return {point:drawing && canvas.contains(drawing) ? rt.hitPoint(drawing) : null, label:label.FRawValue, stamp};
}

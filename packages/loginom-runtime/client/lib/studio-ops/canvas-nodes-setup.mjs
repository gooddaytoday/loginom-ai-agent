import {canvasNodeIds, canvasOperation} from './canvas-nodes-browser.mjs';
import {layoutInventory} from './canvas-nodes-layout.mjs';
import {STUDIO_ID_SCHEMA} from './shared-browser.mjs';

export const canvasNodesSetupOp = canvasOperation({
  name:'setup', actions:['inspect_cancel'], writable:true,
  description:'Open the setup wizard of one selected node, verify its owner and navigation path, then close it with the native Cancel flow. Reports the graph selection after returning. See references/studio/canvas-nodes.md.',
  inputs:{node_id:STUDIO_ID_SCHEMA},
  output:{node_id:STUDIO_ID_SCHEMA, cancelled:{const:true}, viewport_preserved:{const:true}, selected_node_ids:canvasNodeIds},
  prepare({node_id}) {
    if (!node_id) throw Error('Supply the ID of the selected node');
  },
  runner:runSetup, extras:[setupSurface, layoutInventory],
});

async function runSetup(page, task, runtime, poll, _evaluate, surface, receipt, readSetup, inventory) {
  const {action, ...ids} = task.parameters;
  const read = step => page.evaluate(
    `(${readSetup})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, step})},${surface},${inventory})`,
  );
  const settle = (step, label) => poll(page, task.deadline, () => read(step), {label});
  const finish = (status, rest) => receipt(task, {actionKey:task.key, status, ...rest});
  let effect = false;
  try {
    const before = await read('setup');
    if (!before?.point) throw Error('Select one unlocked setup-capable node in the active graph');
    effect = true;
    await page.mouse.click(before.point.x, before.point.y);
    const close = await settle('close', 'the original node’s setup wizard');
    await page.mouse.click(close.x, close.y);
    let after = await settle('closed_or_confirm', 'the setup wizard close result');
    if (after.confirm) {
      await page.mouse.click(after.confirm.x, after.confirm.y);
      after = await settle('closed', 'the original scenario after confirming Close');
    }
    if (before.stamp !== after.stamp || JSON.stringify(after.viewport) !== JSON.stringify(before.viewport))
      throw Error('The original graph or viewport did not survive wizard cancellation');
    return finish('SUCCEEDED', {effectPossible:true,
      output:{...ids, cancelled:true, viewport_preserved:true, selected_node_ids:after.selected}});
  } catch (error) {
    return finish(effect ? 'AMBIGUOUS' : 'NOT_APPLIED', {
      effectPossible:effect, cleanupComplete:!effect,
      code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function setupSurface(rt, {task, step}, surface, inventory) {
  const {prep, active, workflow, model, app, prefix} = rt.requireSession({writable:true, allowNested:true});
  const setup = step === 'setup';
  if (active === workflow) {
    const state = surface(rt, task);
    if (!state || state.view !== 'graph' || state.readOnly || step === 'close') return null;
    const {graph, canvas} = state;
    const diagram = model.FDiagram;
    const [target] = diagram.FNodes.FCollection.filter(node => node.FGuid === task.parameters.node_id);
    const cells = graph.getSelectionCells();
    const viewport = [graph.view?.scale, graph.view?.translate?.x, graph.view?.translate?.y, canvas.scrollLeft, canvas.scrollTop];
    rt.need(viewport.every(Number.isFinite), 'The viewport is unavailable');
    const stamp = JSON.stringify(inventory(rt, diagram));
    if (setup) {
      if (!target?.data || !target.FCell || target.FLocked || target.FRunning ||
        cells.length !== 1 || cells[0] !== target.FCell) return null;
      return {viewport, stamp, point:state.point('btnSetup')};
    }
    const byCell = new Map(diagram.FNodes.FCollection.map(node => [node.FCell, node.FGuid]));
    return {viewport, stamp, selected:cells.map(cell => byCell.get(cell)).filter(Boolean).sort()};
  }
  if (setup || step === 'closed') return null;
  if (active?.FGuid === task.parameters.node_id && active.ParentNode === workflow) return null;
  const tree = active?.ParentNode;
  const root = model?.FView?.el?.dom;
  const tid = prefix + ';WizrdMCF';
  const wizardOwned = active instanceof app.WizardTreeNode && tree?.FGuid === task.parameters.node_id &&
    tree.ParentNode === workflow && tree.FModelNode && tree.FModelNode === model?.FModelNode;
  rt.need(wizardOwned, 'The opened wizard does not belong to the requested graph node');
  const rendered = rt.one(rt.exact(tid), 'active setup wizard');
  if (!rendered) return null;
  rt.need(root === rendered, 'The rendered wizard does not belong to the active card');

  const isDisabledDeleteHeaderMask = mask => {
    const parent = mask.parentElement;
    const parentTid = parent?.getAttribute('data-tid');
    if (!parentTid?.startsWith(tid + ';') || !/;col(?:Target)?Delete$/.test(parentTid) || !root.contains(parent))
      return false;
    const column = rt.native(parent);
    const classes = mask.getAttribute('class')?.trim().split(/\s+/) ?? [];
    return column?.disabled === true && parent._extData?.maskEl?.dom === mask &&
      mask.classList.contains('x-mask') && classes.every(cls => cls === 'x-mask' || cls === 'x-border-box') &&
      !rt.text(mask) && !globalThis.Ext?.getCmp?.(mask.id) && !mask.matches('[role="dialog"],.x-message-box') &&
      !rt.all('.x-mask-msg,.bg-mask-message,[role="dialog"],.x-message-box', mask).length;
  };
  const hasForeignOverlay = overlays => overlays.foreignDialogs.length > 0 || overlays.menus.length > 0 ||
    overlays.blockingMasks.some(mask => !isDisabledDeleteHeaderMask(mask));
  const overlays = rt.classifyOverlays({prep, ownedWizard:root});
  if (step === 'closed_or_confirm') {
    if (overlays.dialogs.length !== 1) return null;
    const [dialog] = overlays.dialogs;
    const message = rt.inside(dialog, 'msgbox;cnt;cnt') ?? rt.inside(dialog, 'msgbox;cnt;cnt;cmp');
    const yesButton = rt.inside(dialog, 'msgbox;tlb;yes');
    if (rt.text(yesButton) !== 'Да' ||
      !rt.text(message ?? dialog).includes('Вы действительно хотите закрыть мастер настройки?') ||
      hasForeignOverlay(rt.classifyOverlays({prep, ownedWizard:root, expectedModal:dialog}))) return null;
    const confirm = rt.hitPoint(yesButton);
    return confirm ? {confirm} : null;
  }
  if (hasForeignOverlay(overlays)) return null;
  const button = rt.inside(root, tid + ';btnClose');
  return rt.native(button) ? rt.hitPoint(button) : null;
}

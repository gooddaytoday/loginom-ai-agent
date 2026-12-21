import {canvasOperation} from './canvas-nodes-browser.mjs';

const actions = ['inspect', 'show_outline', 'hide_outline', 'zoom_in', 'zoom_out', 'pan'];
const number = {type:'number'};
const delta = {type:'integer', minimum:-4000, maximum:4000};

export const canvasNodesViewportOp = canvasOperation({
  name:'viewport', actions, writable:false,
  description:'Inspect or scroll the prepared graph, show or hide its outline, or take one zoom step with the visible outline. Pan by delta_x and delta_y viewport pixels. See references/studio/canvas-nodes.md.',
  inputs:{delta_x:delta, delta_y:delta},
  output:{outline_visible:{type:'boolean'}, slider:{oneOf:[{type:'integer', minimum:0, maximum:100}, {const:null}]}, scale:number, scroll_x:number, scroll_y:number},
  prepare({action, delta_x, delta_y}) {
    if (action === 'pan' ? delta_x === undefined || delta_y === undefined : delta_x !== undefined || delta_y !== undefined)
      throw Error('Supply both viewport deltas only when panning');
  },
  runner:runViewport, extras:[viewportSurface],
});

async function runViewport(page, task, runtime, poll, _evaluate, surface, receipt, readViewport) {
  const {action, document_id, workflow_id} = task.parameters;
  const read = (panFrom = null) => page.evaluate(
    `(${readViewport})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, panFrom})},${surface})`,
  );
  const finish = (status, rest) => receipt(task, {actionKey:task.key, status, ...rest});
  let effect = false;
  try {
    let state = await read();
    if (!state) throw Error('The active graph viewport is unavailable');
    if (action === 'pan') {
      if (!state.atDestination) {
        effect = true;
        state = await read([state.scroll_x, state.scroll_y]);
        if (!state?.panVerified) throw Error('The requested graph scroll could not be verified');
      }
    } else if (action !== 'inspect') {
      const prepared = state;
      const zoom = action === 'zoom_in' || action === 'zoom_out';
      const target = action === 'show_outline';
      if (zoom || target !== state.outline_visible) {
        if (state.slider !== null && (action === 'zoom_in' && state.slider >= state.max ||
          action === 'zoom_out' && state.slider <= state.min))
          throw Error('The outline zoom slider is already at its limit');
        if (!state.point) throw Error('The requested visible outline control is unavailable');
        effect = true;
        await page.mouse.click(state.point.x, state.point.y);
        state = await poll(page, task.deadline, async () => {
          const after = await read();
          if (!after) return null;
          if (!zoom) return after.outline_visible === target ? after : null;
          if (after.slider === null) return null;
          // The first step from the minimum can resynchronize the graph to a smaller scale.
          const changed = action === 'zoom_in'
            ? after.slider > prepared.slider && (prepared.slider === prepared.min
              ? after.scale !== prepared.scale : after.scale > prepared.scale)
            : after.slider < prepared.slider && after.scale < prepared.scale;
          return changed ? after : null;
        }, {label:'requested outline or zoom state'});
      }
    }
    const {point, min, max, atDestination, panVerified, ...output} = state;
    return finish('SUCCEEDED', {effectPossible:effect, output:{document_id, workflow_id, ...output}});
  } catch (error) {
    return finish(effect ? 'AMBIGUOUS' : 'NOT_APPLIED', {
      effectPossible:effect, cleanupComplete:!effect,
      code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function viewportSurface(rt, {task, panFrom}, surface) {
  const state = surface(rt, task);
  if (!state || state.view !== 'graph') return null;
  const {form, graph, canvas, point} = state;
  const {action, delta_x, delta_y} = task.parameters;
  const owner = rt.inside(form, task.workflowRef.prefix + ';ModelForm;cntDiagram');
  const outline = owner && rt.one(rt.all('.bg-workflow-outline-toolbar', owner), 'outline toolbar');
  const sliderElement = outline && rt.one(rt.all('[data-tid]', outline).filter(
    el => el.getAttribute('data-tid').endsWith(';tlb;slider'),
  ), 'outline slider');
  const sliderCmp = rt.native(sliderElement);
  const slider = sliderCmp?.getValue?.() ?? null;
  const min = Number.isInteger(sliderCmp?.minValue) ? sliderCmp.minValue : 0;
  const max = Number.isInteger(sliderCmp?.maxValue) ? sliderCmp.maxValue : 100;
  rt.need(slider === null || Number.isInteger(slider) && slider >= 0 && slider <= 100,
    'The outline slider value is unavailable');
  const scale = graph.view?.scale;
  rt.need(Number.isFinite(scale) && scale > 0 && Number.isFinite(canvas.scrollLeft) && Number.isFinite(canvas.scrollTop),
    'The native viewport is unavailable');
  let atDestination = false, panVerified = false, button = null;
  if (action === 'pan') {
    const clamp = (value, limit) => Math.min(Math.max(0, limit), Math.max(0, value));
    const x = clamp(canvas.scrollLeft + delta_x, canvas.scrollWidth - canvas.clientWidth);
    const y = clamp(canvas.scrollTop + delta_y, canvas.scrollHeight - canvas.clientHeight);
    rt.need(Number.isFinite(x) && Number.isFinite(y), 'The native scroll range is unavailable');
    atDestination = canvas.scrollLeft === x && canvas.scrollTop === y;
    if (panFrom) {
      rt.need(canvas.scrollLeft === panFrom[0] && canvas.scrollTop === panFrom[1], 'The graph scrolled before the requested pan');
      canvas.scrollLeft = x;
      canvas.scrollTop = y;
      panVerified = canvas.scrollLeft === x && canvas.scrollTop === y;
    }
  } else if (action === 'show_outline' || action === 'hide_outline') {
    button = owner && point('btnShowOutline');
  } else if ((action === 'zoom_in' || action === 'zoom_out') && slider !== null) {
    const up = action === 'zoom_in';
    const suffix = up ? ';tlb;b-1' : ';tlb;b';
    const tip = up ? 'Увеличить масштаб' : 'Уменьшить масштаб';
    const control = rt.one(rt.all('[data-tid]', outline).filter(el => el.getAttribute('data-tid').endsWith(suffix) &&
      el.getAttribute('data-qtip') === tip), 'outline zoom step');
    button = rt.native(control) && rt.hitPoint(control);
  }
  return {
    outline_visible:Boolean(outline), slider, scale, scroll_x:canvas.scrollLeft, scroll_y:canvas.scrollTop,
    min, max, atDestination, panVerified, point:button,
  };
}

import {canvasOperation} from './canvas-nodes-browser.mjs';

export const canvasNodesPaletteOp = canvasOperation({
  name:'palette', actions:['inspect', 'filter', 'clear'], writable:false,
  description:'Inspect the visible standard component rows or filter the active graph palette by a name fragment. Clear returns to the unfiltered palette. See references/studio/canvas-nodes.md.',
  inputs:{query:{type:'string', maxLength:100, pattern:'^[^\\x00-\\x1f\\x7f]*$'}},
  output:{query:{type:'string', maxLength:100}, visible_components:{type:'array', maxItems:300, items:{type:'string'}}},
  prepare({action, query}) {
    if (action === 'filter' ? !query?.trim() : query !== undefined)
      throw Error('Supply a nonblank query only when filtering the palette');
  },
  runner:runPalette, extras:[paletteSurface],
});

async function runPalette(page, task, runtime, poll, _evaluate, surface, receipt, readPalette) {
  const {action, query, ...ids} = task.parameters;
  const target = action === 'clear' ? '' : query;
  const read = (apply = false) => page.evaluate(
    `(${readPalette})((${runtime})(${JSON.stringify(task)}),${JSON.stringify({task, target, apply})},${surface})`,
  );
  const finish = (status, rest) => receipt(task, {actionKey:task.key, status, ...rest});
  let effect = false;
  try {
    let state = await read();
    if (!state) throw Error('The active standard component palette is unavailable');
    if (action !== 'inspect') {
      if (state.query !== target) {
        effect = true;
        await read(true);
      }
      let last = null;
      state = await poll(page, task.deadline, async () => {
        const next = await read();
        const matches = next?.query === target && (target
          ? next.visible_components.every(label => label.toLocaleLowerCase().includes(target.toLocaleLowerCase()))
          : next.visible_components.length > 0);
        const stamp = matches ? JSON.stringify(next) : null;
        const stable = stamp !== null && stamp === last;
        last = stamp;
        return stable ? next : null;
      }, {label:'filtered standard component rows'});
    }
    return finish('SUCCEEDED', {effectPossible:effect, output:{...ids, ...state}});
  } catch (error) {
    return finish(effect ? 'AMBIGUOUS' : 'NOT_APPLIED', {
      effectPossible:effect, cleanupComplete:!effect,
      code:effect ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT',
      message:String(error.message).slice(0, 240),
    });
  }
}

function paletteSurface(rt, {task, target, apply}, surface) {
  const state = surface(rt, task);
  if (!state || state.view !== 'graph') return null;
  const element = state.control('txtVendorFilterField');
  const field = rt.native(element);
  if (!field || field.disabled || field.readOnly || typeof field.getValue !== 'function' ||
    typeof field.setValue !== 'function') return null;
  if (apply) {
    field.setValue(target);
    return null;
  }
  const query = field.getValue();
  const base = task.workflowRef.prefix + ';ModelForm;colVendors_Компоненты>';
  const labels = rt.all('[data-tid]', state.form).flatMap(el => {
    const tid = el.getAttribute('data-tid');
    if (!tid.startsWith(base) || !tid.endsWith(';TreeText') || !tid.slice(base.length).includes('>')) return [];
    const label = rt.text(el);
    return label ? [label] : [];
  });
  rt.need(typeof query === 'string' && query.length <= 100 && labels.length <= 300, 'The component palette is unavailable');
  return {query, visible_components:labels};
}

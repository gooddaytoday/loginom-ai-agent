import {
  STUDIO_ID_SCHEMA, makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario, studioObjectSchema,
} from './shared-browser.mjs';

export const canvasIdentity = {document_id:STUDIO_ID_SCHEMA, workflow_id:STUDIO_ID_SCHEMA};
export const canvasNodeIds = {
  type:'array', maxItems:200, uniqueItems:true, items:STUDIO_ID_SCHEMA,
};

export function canvasOperation({name, description, actions, inputs = {}, output, runner, extras, writable, prepare, destructive = false}) {
  const identity = {operation_id:STUDIO_ID_SCHEMA, ...canvasIdentity, action:{enum:actions}};
  const key = 'canvas.nodes.' + name;
  return {
    tool:{
      name:'dock_canvas_nodes_' + name,
      description,
      inputSchema:studioObjectSchema({...identity, ...inputs}, Object.keys(identity)),
      annotations:{readOnlyHint:false, destructiveHint:destructive, idempotentHint:false, openWorldHint:false},
    },
    action:{
      action_key:key, revision:'1', capability:key, timeout_ms:15_000,
      output_schema:studioObjectSchema({...canvasIdentity, ...output, package_saved:{const:false}}),
    },
    enabled:({userProfile}) => Boolean(userProfile),
    connectionGuard:'in-receipt',
    mutates_package:Boolean(writable),
    prepare(request, context) {
      prepare?.(request);
      return prepareStudioScenario(request, context, {writable, extraTask:{key, writable}});
    },
    browserCode:task => makeStudioBrowserCode(runner, task, canvasSurface, makeStudioReceipt, ...extras),
    validateReceipt({parameters}, {status, output}) {
      if (status === 'SUCCEEDED' && Object.keys(canvasIdentity).some(key => output[key] !== parameters[key]))
        throw Error('The confirmed canvas receipt belongs to a different scenario');
    },
    uncertainCode:'CANVAS_NODES_UNCONFIRMED',
    inspectInstruction:'Observe the active scenario and inspect the original operation before another gesture.',
  };
}

export function canvasSurface(runtime, task, {
  allowMenus = false, allowEditor = false, expectedModal = null, allowFormLockMask = false,
} = {}) {
  const {need, requireSession, classifyOverlays, inside, native, visible, hitPoint} = runtime;
  const {prep, pkg, model, app, prefix} = requireSession({writable:task.writable});
  const form = model?.FView?.el?.dom;
  const base = prefix + ';ModelForm';
  need(model instanceof app.ModelForm && visible(form), 'The active ModelForm is unavailable');
  const graph = model.FDiagram?.FmxGraph;
  const canvas = graph?.container;
  need(canvas?.isConnected && form.contains(canvas) && canvas.getAttribute('data-tid') === base + ';cmpDiagram',
    'The prepared diagram is unavailable');
  const list = inside(form, base + ';cntTile;ListView');
  const flow = inside(form, base + ';btnWorkFlow');
  const table = inside(form, base + ';btnTable');
  const view = visible(canvas) && !list && native(flow)?.pressed === true ? 'graph' :
    !visible(canvas) && list && native(table)?.pressed === true ? 'table' : null;
  const overlays = classifyOverlays({prep, expectedModal});
  const blockingMasks = expectedModal && allowFormLockMask
    ? overlays.blockingMasks.filter(mask => mask !== form || !mask.matches?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
    : overlays.blockingMasks;
  const editing = graph.isEditing?.() || graph.cellEditor?.getEditingCell?.() ||
    runtime.all('textarea.mxCellEditor', canvas).length > 0;
  const blocked = overlays.foreignDialogs.length > 0 || blockingMasks.length > 0 ||
    (!allowMenus && overlays.menus.length > 0) || (!allowEditor && editing) ||
    graph.isMouseDown || graph.model?.updateLevel > 0 || graph.connectionHandler?.first ||
    model.FCreateDraggedNodeStarted || model.FDraggingOverGraph || model.FDraggedNode ||
    model.FSynchronizeCount > 0 || (!expectedModal && canvas.closest('.x-masked'));
  if (blocked || !view) return null;
  const control = name => inside(form, base + ';' + name);
  const point = name => {
    const element = control(name);
    return native(element) && hitPoint(element);
  };
  return {model, form, graph, canvas, list, view, readOnly:pkg.ReadOnly !== false, control, point, overlays};
}

export function canvasNodeBody(rt, {graph, canvas}, node, shape) {
  const cell = node?.FCell;
  const tid = shape?.getAttribute('data-tid');
  if (!cell || !tid?.includes(';Graph;') || !rt.visible(shape) || !canvas.contains(shape) ||
    typeof graph.getCellAt !== 'function') return null;
  const frame = canvas.getBoundingClientRect();
  const body = shape.getBoundingClientRect();
  const samples = [0.5, 0.1, 0.9, 0.25, 0.75];
  const points = samples.flatMap(dx => samples.map(dy => ({
    x:body.x + body.width * dx, y:body.y + body.height * dy,
  })));
  const elementAt = ({x, y}) => document.elementFromPoint(x, y);
  const cellAt = ({x, y}) => graph.getCellAt(x - frame.x + canvas.scrollLeft, y - frame.y + canvas.scrollTop);
  const hitTid = hit => hit?.closest('[data-tid]')?.getAttribute('data-tid');
  const hits = point => {
    const hit = elementAt(point);
    return cellAt(point) === cell && shape.contains(hit) && hitTid(hit) === tid;
  };
  const overlayTids = ['NodesControls', 'Vertex', 'Launch', 'Setting', 'Visualizers', 'Actions']
    .map(name => tid + ';' + name);
  const overlayVisible = () => rt.all('[data-tid]', canvas)
    .some(element => overlayTids.slice(0, 2).includes(element.getAttribute('data-tid')));
  const emptyPoint = () => {
    if (!points.every(point => {
      const hit = elementAt(point);
      const native = cellAt(point);
      return canvas.contains(hit) && overlayTids.includes(hitTid(hit)) &&
        (native === cell || native?.parent === cell || native?.parent?.parent === cell);
    })) return null;

    const left = Math.max(0, frame.x) + 8;
    const top = Math.max(0, frame.y) + 8;
    const right = Math.min(globalThis.innerWidth ?? Infinity, frame.x + frame.width) - 8;
    const bottom = Math.min(globalThis.innerHeight ?? Infinity, frame.y + frame.height) - 8;
    if (right <= left || bottom <= top) return null;
    return samples.flatMap(dx => samples.map(dy => ({
      x:left + (right - left) * dx, y:top + (bottom - top) * dy,
    }))).find(point => {
      const hit = elementAt(point);
      if (!canvas.contains(hit) || cellAt(point) != null) return false;
      for (let ancestor = hit; ancestor !== canvas; ancestor = ancestor.parentElement) {
        if (ancestor.getAttribute('data-tid')?.includes(';Graph;')) return false;
      }
      return true;
    }) ?? null;
  };
  return {points, hits, overlayVisible, emptyPoint};
}

export function canvasCommandState(element, cmp) {
  if (!element) return 'unavailable';
  const disabled = element.disabled || cmp?.isDisabled?.() || cmp?.disabled || element.closest(
    '.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]',
  );
  return disabled ? 'disabled' : 'available';
}

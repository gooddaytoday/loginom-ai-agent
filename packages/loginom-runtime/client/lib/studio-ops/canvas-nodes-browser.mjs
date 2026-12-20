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

export function canvasSurface(runtime, task, {allowMenus = false, allowEditor = false, expectedModal = null} = {}) {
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
  const editing = graph.isEditing?.() || graph.cellEditor?.getEditingCell?.() ||
    runtime.all('textarea.mxCellEditor', canvas).length > 0;
  const blocked = overlays.foreignDialogs.length > 0 || overlays.blockingMasks.length > 0 ||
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
  if (!node.FCell || !rt.visible(shape) || !canvas.contains(shape)) return null;
  const tid = shape.getAttribute('data-tid');
  const vertex = tid?.includes(';Graph;') ? rt.inside(canvas, tid + ';Vertex') : null;
  const cell = node.FCell;
  const frame = canvas.getBoundingClientRect();
  const body = shape.getBoundingClientRect();
  const samples = [0.5, 0.1, 0.9, 0.25, 0.75];
  const points = samples.flatMap(dx => samples.map(dy => ({
    x:body.x + body.width * dx, y:body.y + body.height * dy,
  })));
  const hits = ({x, y}) => {
    const hit = document.elementFromPoint(x, y);
    if (!hit || !canvas.contains(hit)) return false;
    const native = graph.getCellAt?.(x - frame.x + canvas.scrollLeft, y - frame.y + canvas.scrollTop);
    if (native === cell && shape.contains(hit) && hit.closest('[data-tid]')?.getAttribute('data-tid') ===
      shape.closest('[data-tid]')?.getAttribute('data-tid')) return true;
    // Studio renders the Vertex overlay beside the shape, with its own native child cell.
    return Boolean(hit === vertex && vertex.matches('rect') && native?.parent === cell &&
      native !== node.FLabel?.FCell && native !== node.FOrderInputPort?.FCell && native !== node.FOrderOutputPort?.FCell &&
      !node.FPorts?.some(group => group.FCollection.some(port => port.FCell === native)));
  };
  return {points, hits};
}

export function canvasCommandState(element, cmp) {
  if (!element) return 'unavailable';
  const disabled = element.disabled || cmp?.isDisabled?.() || cmp?.disabled || element.closest(
    '.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]',
  );
  return disabled ? 'disabled' : 'available';
}

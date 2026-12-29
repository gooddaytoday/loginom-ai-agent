import {makeAccessCode} from './access-manage.mjs';
import {prepareStudioScenario, STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

const key = 'canvas.nodes.palette_source';
const ids = {document_id: STUDIO_ID_SCHEMA, workflow_id: STUDIO_ID_SCHEMA, node_id: STUDIO_ID_SCHEMA};
const action = {const: 'inspect'};

export const nodesPaletteSourceOp = {
  tool: {
    name: 'dock_canvas_nodes_palette_source',
    description: 'Check whether the selected graph node or annotation offers Create derived component, then restore the original selection.',
    inputSchema: studioObjectSchema({operation_id: STUDIO_ID_SCHEMA, ...ids, action}),
    annotations: {readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false},
  },
  action: {
    action_key: key, capability: key, revision: '1', timeout_ms: 15_000,
    output_schema: studioObjectSchema({
      ...ids, action, create_definition: {enum: ['available', 'disabled', 'unavailable']},
      applied: {const: false}, package_saved: {const: false},
    }),
  },
  enabled: ({userProfile}) => Boolean(userProfile),
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    return prepareStudioScenario(request, context, {writable: false, extraTask: {writable: false, actionKey: key}});
  },
  browserCode: task => makeAccessCode(task, inspectSource),
  verifyCode: task => makeAccessCode(task, inspectSource, true),
  validateReceipt({parameters}, {status, output}) {
    if (status === 'SUCCEEDED' && Object.keys(ids).some(id => output[id] !== parameters[id]))
      throw Error('The confirmed command state belongs to a different source');
  },
  uncertainCode: 'ACCESS_UNCONFIRMED',
  inspectInstruction: 'Inspect the original menu before clicking the graph again.',
};

async function inspectSource({task, context, entry, ui, matching, unavailable, ready, wait, guard, contextMenu, refuse}) {
  const {node_id} = task.parameters;
  const {model} = context;
  const diagram = model.FDiagram, graph = diagram.FmxGraph;
  const nodes = diagram.FNodes?.FCollection ?? [], annotations = diagram.FAnnotation?.FCollection ?? [];
  const item = ui.one([...nodes, ...annotations].filter(candidate => candidate.FGuid === node_id), 'source object');
  const cell = item?.FCell;
  const drawing = cell && graph.view?.getState(cell)?.shape?.node;
  if (!drawing || !graph.container.contains(drawing)) refuse('DERIVED_SOURCE_UNAVAILABLE');
  const note = annotations.includes(item);
  const before = graph.getSelectionCells().slice();
  const selected = () => {
    const cells = graph.getSelectionCells();
    return cells.length === 1 && cells[0] === cell;
  };
  entry.restoreView = () => graph.setSelectionCells(before.filter(candidate => graph.model.contains(candidate)));
  guard();
  diagram.SelectItems(note ? [] : [item], note ? [item] : []);
  if (!selected()) refuse('DERIVED_NODE_SELECTION_CHANGED');
  const target = await wait(() => {
    const state = graph.view?.getState(cell);
    const shape = state?.shape?.node;
    if (!selected() || !shape || !graph.container.contains(shape) || !ready()) return null;
    const box = shape.getBoundingClientRect();
    if (box.width > 0 && box.height > 0 && ui.hitPoint(shape)) return shape;

    const frame = graph.container.getBoundingClientRect();
    const parts = [...shape.querySelectorAll('path,rect,image,ellipse,circle,polygon,text,use'), state.text?.node];
    return parts.find(part => {
      if (!part || !graph.container.contains(part)) return false;
      const bounds = part.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return false;
      const point = ui.hitPoint(part);
      return point && graph.getCellAt?.(point.x - frame.x + graph.container.scrollLeft,
        point.y - frame.y + graph.container.scrollTop) === cell;
    }) ?? null;
  }, 'ACCESS_CONTEXT_TARGET_UNAVAILABLE');
  const {menu} = await contextMenu(target, 'mn');
  const cmp = ui.native(menu), owner = cmp?.ownerCmp?.el?.dom;
  if (!cmp || !selected() || !note && menu !== model.FNodeContextMenu?.el?.dom
    || owner && !graph.container.contains(owner) && !owner.contains(graph.container)) {
    delete entry.menu;
    refuse('DERIVED_SOURCE_MENU_UNVERIFIED');
  }
  await wait(() => selected() && ready(null, menu), 'DERIVED_SOURCE_MENU_UNVERIFIED');
  const command = matching('mn;mniDeriveNode', menu);
  return {node_id, create_definition: !command ? 'unavailable' : unavailable(command) ? 'disabled' : 'available'};
}

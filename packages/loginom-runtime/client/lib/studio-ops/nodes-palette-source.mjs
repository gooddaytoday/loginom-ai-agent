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
  mutates_package: false,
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
  const canvas = graph.container;
  const hitsCell = ({x, y}, frame = canvas.getBoundingClientRect()) =>
    graph.getCellAt?.(x - frame.x + canvas.scrollLeft, y - frame.y + canvas.scrollTop) === cell;
  const {part, point} = await wait(() => {
    const state = graph.view?.getState(cell);
    const shape = state?.shape?.node;
    if (!selected() || !shape || !canvas.contains(shape) || !ready()) return null;
    const frame = canvas.getBoundingClientRect();
    const parts = [shape, ...shape.querySelectorAll('path,rect,image,ellipse,circle,polygon,text,use'), state.text?.node];
    for (const part of parts) {
      if (!part || !canvas.contains(part) || unavailable(part)) continue;
      const bounds = part.getBoundingClientRect();
      const left = Math.max(bounds.x, frame.x, 0), top = Math.max(bounds.y, frame.y, 0);
      const right = Math.min(bounds.x + bounds.width, frame.x + frame.width, globalThis.innerWidth ?? Infinity);
      const bottom = Math.min(bounds.y + bounds.height, frame.y + frame.height, globalThis.innerHeight ?? Infinity);
      if (left >= right || top >= bottom) continue;
      const center = ui.hitPoint(part);
      if (center && center.x >= left && center.x < right && center.y >= top && center.y < bottom &&
        hitsCell(center, frame)) return {part, point:center};
      const dx = Math.min(2, (right - left) / 4), dy = Math.min(2, (bottom - top) / 4);
      for (const x of [left + dx, (left + right) / 2, right - dx]) {
        for (const y of [top + dy, (top + bottom) / 2, bottom - dy]) {
          if (part.contains(document.elementFromPoint(x, y)) && hitsCell({x, y}, frame))
            return {part, point:{x, y}};
        }
      }
    }
    return null;
  }, 'ACCESS_CONTEXT_TARGET_UNAVAILABLE');
  // Give the shared click helper a point-sized target while validating against the real DOM and graph.
  const target = {
    get isConnected() { return canvas.contains(part); },
    checkVisibility: () => selected() && !unavailable(part),
    getBoundingClientRect: () => ({...point, width:0, height:0}),
    contains: hit => part.contains(hit) && hitsCell(point),
  };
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

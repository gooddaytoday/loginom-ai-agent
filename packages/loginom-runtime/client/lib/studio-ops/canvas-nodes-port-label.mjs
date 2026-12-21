import {canvasOperation} from './canvas-nodes-browser.mjs';
import {layoutInventory} from './canvas-nodes-layout.mjs';
import {STUDIO_ID_SCHEMA, studioObjectSchema} from './shared-browser.mjs';

export const canvasNodesPortLabelOp = canvasOperation({
  name:'port_label', actions:['inspect', 'cancel'], writable:false,
  description:'Read the exact model label of a visible port and the names of its connected peers, or open and cancel that port’s label editor. See references/studio/canvas-nodes-commands.md.',
  inputs:{node_id:STUDIO_ID_SCHEMA, port:{type:'string', pattern:'^(Input|Output)_[A-Za-z]+(-[0-9]+)?$'}},
  prepare({node_id, port}) {
    if (!node_id || !port) throw Error('Supply a node ID and the exact observed port suffix');
  },
  output:{
    node_id:STUDIO_ID_SCHEMA, port:{type:'string'}, port_id:STUDIO_ID_SCHEMA, label:{type:'string'},
    editor_value:{type:['string', 'null']},
    connected:{type:'array', maxItems:400, items:studioObjectSchema({
      link_id:STUDIO_ID_SCHEMA, node_id:STUDIO_ID_SCHEMA, port_id:STUDIO_ID_SCHEMA, label:{type:'string'},
    })},
  },
  runner:runPortLabel, extras:[inspectPort, layoutInventory],
});

async function runPortLabel(page, task, runtime, poll, _evaluate, surface, receipt, inspectPort, inventory) {
  const {action, ...ids} = task.parameters;
  const read = phase => page.evaluate(
    '(' + inspectPort + ')((' + runtime + ')(' + JSON.stringify(task) + '),' +
      JSON.stringify({task, phase}) + ',' + surface + ',' + inventory + ')',
  );
  let clicked = false;
  let editor_value = null;
  try {
    const before = await read('start');
    if (!before) throw Error('The active graph is unavailable');
    if (action === 'cancel') {
      if (!before.point) throw Error('The port is not reachable');
      const unchanged = async phase => {
        const current = await read(phase);
        if (current && (current.stamp !== before.stamp || JSON.stringify(current.output) !== JSON.stringify(before.output)))
          throw Error('The original graph or port label changed');
        return current;
      };
      clicked = true;
      await page.mouse.click(before.point.x, before.point.y);
      if (!await unchanged('selected')) throw Error('The exact port was not selected');
      await page.keyboard.press('F2');
      const prompt = await poll(page, task.deadline, () => unchanged('dialog'), {label:'the exact port label dialog'});
      editor_value = prompt.value;
      await page.mouse.click(prompt.point.x, prompt.point.y);
      await poll(page, task.deadline, () => unchanged('settled'), {label:'closed port label dialog'});
    }
    return receipt(task, {actionKey:task.key, status:'SUCCEEDED', effectPossible:clicked,
      output:{...ids, ...before.output, editor_value}});
  } catch (error) {
    return receipt(task, {
      actionKey:task.key, status:clicked ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible:clicked, cleanupComplete:!clicked,
      code:clicked ? 'CANVAS_NODES_UNCONFIRMED' : 'CANVAS_NODES_PREFLIGHT', message:String(error.message).slice(0, 240),
    });
  }
}

function inspectPort(rt, {task, phase}, surface, inventory) {
  const editing = task.parameters.action === 'cancel';
  let dialog = null;
  if (phase === 'dialog') {
    const {dialogs} = rt.classifyOverlays();
    if (!dialogs.length) return null;
    dialog = rt.one(dialogs, 'port label dialog');
    rt.need(rt.native(dialog)?.getTitle?.() === 'Редактирование метки порта', 'A different modal is open');
  }
  const state = surface(rt, task, {expectedModal:dialog});
  if (!state || state.view !== 'graph' || (editing && state.readOnly)) return null;
  const {model, graph, canvas} = state;
  const {node_id, port} = task.parameters;
  const {FNodes, FLinks} = model.FDiagram;
  const nodes = FNodes?.FCollection;
  const links = FLinks?.FCollection;
  rt.need(Array.isArray(nodes) && Array.isArray(links) && links.length <= 400, 'The native diagram inventory is incomplete');
  const node = rt.one(nodes.filter(node => node.FGuid === node_id), 'port owner');
  const shape = cell => graph.view?.getState(cell)?.shape?.node;
  const owner = shape(node?.FCell);
  const tid = owner?.getAttribute('data-tid');
  rt.need(rt.visible(owner) && canvas.contains(owner) && tid?.includes(';Graph;'), 'The port owner is not visible');
  const portTid = tid + ';' + port;
  const drawing = rt.inside(canvas, portTid);
  const direction = port.startsWith('Output_') ? 1 : 0;
  const peers = node.FPorts?.flatMap(group => group.FCollection) ?? [];
  const owned = native => native.FType === direction && native.FSubType !== 10 &&
    native.parent === node && native.FCell?.parent === node.FCell;
  let bound = drawing && rt.one(peers.filter(native => owned(native) && shape(native.FCell) === drawing), 'observed port');
  const {prepare} = rt.requireSession({writable:editing});
  const identities = prepare.nodeTargetPortIdentities;
  const recorded = rt.one(peers.filter(native => identities?.get(native)?.tid === portTid), 'prepared port');
  const original = editing && phase !== 'start' ? prepare.canvasNodePortLabel : null;
  if (editing && phase !== 'start') {
    rt.need(original?.operationId === task.operationId && original.nodeData === node.data &&
      original.tid === portTid && peers.includes(original.port), 'The original port binding changed');
  }
  const matches = (saved, native) => owned(native) && saved.graph === graph && saved.node === node &&
    saved.cell === native.FCell && saved.guid === native.FGuid && saved.data === native.data &&
    saved.nodeTid === tid && saved.type === native.FType && saved.subtype === native.FSubType;
  // Studio can retain the tagged SVG element after replacing the native drawing.
  if (recorded) {
    rt.need(matches(identities.get(recorded), recorded) && (!bound || bound === recorded),
      'The prepared port identity changed');
  }
  if (original) {
    rt.need(matches(original, original.port) && (!bound || bound === original.port) &&
      (!recorded || recorded === original.port), 'The original port binding changed');
  }
  bound = original?.port ?? recorded ?? bound;
  rt.need(bound?.data && bound.FGuid && typeof bound.FDisplayName === 'string', 'The port label is unavailable');
  const current = shape(bound.FCell);
  rt.need(rt.visible(current) && canvas.contains(current) &&
    (drawing === current || current.getAttribute('data-tid') === null),
    'The exact port drawing is unavailable');
  let startPoint = null;
  if (editing || drawing !== current) {
    rt.need(peers.filter(port => port.FCell === bound.FCell || port.FGuid === bound.FGuid ||
      shape(port.FCell) === current).length === 1, 'The port drawing is ambiguous');
    const box = canvas.getBoundingClientRect();
    const rect = current.getBoundingClientRect();
    const center = {x:rect.x + rect.width / 2, y:rect.y + rect.height / 2};
    rt.need(graph.getCellAt?.(center.x - box.x + canvas.scrollLeft,
      center.y - box.y + canvas.scrollTop) === bound.FCell, 'The exact port is not reachable');
    if (editing && phase === 'start') startPoint = portHitPoint(center, box);
  }
  const connected = links.flatMap(link => {
    const from = link.FSourcePort;
    const to = link.FTargetPort;
    if (from !== bound && to !== bound) return [];
    const other = direction === 1 ? to : from;
    rt.need((direction === 1 ? from : to) === bound && link.FGuid && nodes.includes(other?.parent) &&
      other.FGuid && other.FCell?.parent === other.parent.FCell && typeof other.FDisplayName === 'string',
      'A connected port label is unavailable');
    return [{link_id:link.FGuid, node_id:other.parent.FGuid, port_id:other.FGuid, label:other.FDisplayName}];
  });
  const output = {port_id:bound.FGuid, label:bound.FDisplayName, connected};
  if (!editing) return {output};
  rt.need(!node.FRunning && !node.FLocked, 'The port owner is locked');
  const stamp = JSON.stringify(inventory(rt, model.FDiagram, null));
  if (phase === 'start') {
    if (startPoint) prepare.canvasNodePortLabel = {
      operationId:task.operationId, graph, node, nodeData:node.data, nodeTid:tid, port:bound, tid:portTid,
      cell:bound.FCell, guid:bound.FGuid, data:bound.data, type:bound.FType, subtype:bound.FSubType,
    };
    return {output, stamp, point:startPoint};
  }
  if (phase === 'settled') {
    delete prepare.canvasNodePortLabel;
    return {output, stamp};
  }
  const cells = graph.getSelectionCells();
  rt.need(cells.length === 1 && cells[0] === bound.FCell, 'The selected port changed');
  if (phase === 'selected') return {output, stamp};
  const field = rt.inside(dialog, 'msgbox;cnt;cnt;txt');
  const input = document.activeElement;
  rt.need(field?.contains(input) && input.matches('input') && typeof input.value === 'string',
    'The port label field is not active');
  rt.control(dialog, 'msgbox;tlb;ok');
  const point = rt.hitPoint(rt.control(dialog, 'msgbox;tlb;cancel'));
  return point && {output, stamp, point, value:input.value};

  function portHitPoint(center, box) {
    const {x, y} = center;
    const vw = globalThis.innerWidth ?? Infinity;
    const vh = globalThis.innerHeight ?? Infinity;
    if (!(Number.isFinite(x) && Number.isFinite(y) &&
      x >= Math.max(0, box.left) && x < Math.min(vw, box.right) &&
      y >= Math.max(0, box.top) && y < Math.min(vh, box.bottom))) return null;
    if (typeof document.elementFromPoint === 'function') {
      const hit = document.elementFromPoint(x, y);
      if (!hit || !canvas.contains(hit)) return null;
      // The confirmed port cell can be hit through another drawing in the same SVG.
      const svg = graph.view?.getDrawPane?.()?.ownerSVGElement ?? current.ownerSVGElement;
      if (!(current.contains(hit) || hit === canvas || (svg && (hit === svg || hit.ownerSVGElement === svg))))
        return null;
    }
    return center;
  }
}

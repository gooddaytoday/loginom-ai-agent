import {canvasCommandState, canvasSurface} from './canvas-nodes-browser.mjs';
import {
  makeStudioBrowserCode, makeStudioReceipt, prepareStudioScenario, STUDIO_ID_SCHEMA, studioObjectSchema,
} from './shared-browser.mjs';

const key = 'interactive_mode.inspect';
const id = STUDIO_ID_SCHEMA;
const tooltips = {
  btnToggleActivateCurrent:['Выполнить узел', 'Деактивировать узел'],
  btnRetrain:['Обучить узел'],
  btnBatchMode:['Настроить режим активации узла'],
  btnActivateAll:['Выполнить все'],
};
const command = studioObjectSchema({
  visible:{type:'boolean'},
  availability:{enum:['available', 'disabled', 'unavailable']},
  tooltip:{type:'string'},
});
const targetSchema = studioObjectSchema({
  node_id:id,
  execution:{enum:['active', 'inactive', 'running', 'error', 'unknown']},
  border:{enum:['active', 'inactive', 'selected', 'error', 'unknown']},
  stop_visible:{type:'boolean'},
  status_icon_visible:{type:'boolean'},
  outputs:{type:'array', items:studioObjectSchema({
    port:{type:'string', pattern:'^Output_[A-Za-z][A-Za-z0-9_]*(?:-[0-9]+)?$'},
    state:{enum:['active', 'inactive', 'warning', 'error', 'unknown']},
  })},
});
const identity = {document_id:id, workflow_id:id};

export const interactiveModeInspectOp = {
  tool:{
    name:'dock_interactive_mode_inspect',
    description:'Read the interactive execution toolbar for the current selection on the prepared Studio 7.4.2 canvas. '
      + 'Optionally read an exact graph node’s execution signals and outputs without changing selection. See references/studio/interactive-mode-inspect.md.',
    inputSchema:studioObjectSchema({
      operation_id:{...id, description:'Unique Dock operation ID. Use a fresh ID for each snapshot.'},
      document_id:{...id, description:'Document ID from the Ready receipt of dock_prepare.'},
      workflow_id:{...id, description:'Workflow ID from the same Ready receipt.'},
      node_id:{...id, description:'Exact node_id from the active graph. Omit for toolbar-only inspection. Reading preserves selection.'},
    }, ['operation_id', ...Object.keys(identity)]),
    annotations:{readOnlyHint:true, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action:{action_key:key, revision:'1', capability:key, timeout_ms:15_000, output_schema:studioObjectSchema({
    ...identity,
    package_saved:{const:false},
    selection:studioObjectSchema({cell_count:{oneOf:[{type:'integer', minimum:0}, {const:null}]}, node_ids:{oneOf:[{type:'array', items:id}, {const:null}]}}),
    commands:studioObjectSchema(Object.fromEntries(Object.keys(tooltips).map(name => [name, command]))),
    target:{oneOf:[targetSchema, {const:null}]},
  })},
  enabled:({userProfile}) => Boolean(userProfile),
  mutates_package:false,
  connectionGuard:'in-receipt',
  uncertainCode:'INTERACTIVE_MODE_UNCONFIRMED',
  inspectInstruction:'Check the original inspection receipt. To refresh after reopening the prepared graph, use a fresh operation ID.',
  prepare(request, context) {
    try {
      return prepareStudioScenario(request, context, {writable:false});
    } catch (cause) {
      throw Error('A matching prepared Studio 7.4.2 scenario is required. Run dock_prepare and use the document_id and workflow_id from its Ready receipt.', {cause});
    }
  },
  browserCode:task => makeStudioBrowserCode(runInspect, task, makeStudioReceipt,
    inspectSurface, canvasSurface, canvasCommandState, inspectNode, tooltips, key),
  validateReceipt({parameters}, receipt) {
    if (receipt.status === 'SUCCEEDED' && (receipt.effect_possible ||
        (receipt.output.target?.node_id ?? undefined) !== parameters.node_id ||
        Object.keys(identity).some(name => receipt.output[name] !== parameters[name]))) {
      throw Error('Interactive mode receipt must describe an observation of the requested scenario');
    }
  },
};

async function runInspect(page, task, runtime, _poll, _evaluate, receipt, read, surface, commandState, readNode, tooltips, actionKey) {
  const finish = result => receipt(task, {actionKey, ...result});
  try {
    const output = await page.evaluate(`(${read})((${runtime})(${JSON.stringify(task)}),${JSON.stringify(task)},`
      + `${surface},${commandState},${readNode},${JSON.stringify(tooltips)})`);
    if (output.error) return finish({status:'NOT_APPLIED', ...output.error});
    const {document_id, workflow_id} = task.parameters;
    return finish({status:'SUCCEEDED', output:{document_id, workflow_id, ...output}});
  } catch (error) {
    const message = error?.message;
    const reason = typeof message === 'string' && message.startsWith('page.evaluate: ')
      ? message.replace(/^page\.evaluate: (?:Error: )?/, '').split('\n    at ', 1)[0]
      : message;
    if (reason === 'The active Studio workflow changed') {
      return finish({status:'NOT_APPLIED', code:'INTERACTIVE_MODE_WORKFLOW_CHANGED',
        message:'The active Studio workflow changed. Return to the prepared workflow graph and retry with a fresh operation ID.'});
    }
    if (reason === 'The original Studio session is unavailable') {
      return finish({status:'NOT_APPLIED', code:'INTERACTIVE_MODE_SESSION_UNAVAILABLE',
        message:'The original Studio session is unavailable. Run dock_prepare again and retry with the document_id and workflow_id from its Ready receipt and a fresh operation ID.'});
    }
    return finish({status:'NOT_APPLIED', code:'INTERACTIVE_MODE_SURFACE_UNCONFIRMED',
      message:'The prepared Studio graph could not be verified. Check that the graph is available and retry with a fresh operation ID.'});
  }
}

function inspectSurface(rt, task, surface, commandState, readNode, tooltips) {
  const state = surface(rt, {writable:false});
  if (state?.view !== 'graph' || !canvasExposed(state.canvas)) return {error:{code:'INTERACTIVE_MODE_GRAPH_UNAVAILABLE',
    message:'The active graph is unavailable or blocked. Show and uncover the graph, dismiss any dialog or menu, and wait for masks to clear.'}};

  const {graph, model} = state;
  const nodes = model.FDiagram.FNodes?.FCollection;
  const cells = graph.getSelectionCells?.();
  const selectedCells = new Set(Array.isArray(cells) ? cells : []);
  const selection = {
    cell_count:Array.isArray(cells) ? cells.length : null,
    node_ids:Array.isArray(cells) && Array.isArray(nodes)
      ? nodes.filter(node => node.FCell && selectedCells.has(node.FCell)).map(node => node.FGuid).sort()
      : null,
  };
  const commands = Object.fromEntries(Object.entries(tooltips).map(([name, labels]) => {
    const element = state.control(name);
    const cmp = rt.native(element);
    const visible = Boolean(element && cmp?.hidden !== true &&
      !element.closest('.x-hidden-offsets'));
    const tips = visible
      ? [element, ...rt.all('[data-qtip]', element)]
        .map(el => el.getAttribute('data-qtip')?.replace(/\s+/gu, ' ').trim())
        .filter(tip => (name === 'btnBatchMode' && tip === 'Настроить режим активации узла...')
          || labels.some(label => tip === label || tip === label + ' (F9)'))
      : [];
    const distinctTips = new Set(tips);
    return [name, {visible, availability:commandState(visible ? element : null, cmp),
      tooltip:distinctTips.size === 1 ? tips[0] : 'unknown'}];
  }));
  const target = task.parameters.node_id ? readNode(rt, task, state, nodes) : null;
  if (target?.error) return target;
  return {selection, commands, target};

  function canvasExposed(canvas) {
    const rect = canvas.getBoundingClientRect();
    const left = Math.max(0, rect.x);
    const top = Math.max(0, rect.y);
    const right = Math.min(globalThis.innerWidth ?? Infinity, rect.x + rect.width);
    const bottom = Math.min(globalThis.innerHeight ?? Infinity, rect.y + rect.height);
    if (right <= left || bottom <= top) return false;
    const samples = [0.5, 0.1, 0.9];
    return samples.some(dx => samples.some(dy => canvas.contains(
      document.elementFromPoint(left + (right - left) * dx, top + (bottom - top) * dy),
    )));
  }
}

function inspectNode(rt, task, state, nodes) {
  const {graph, canvas, model} = state;
  const {node_id} = task.parameters;
  const graphPrefix = task.workflowRef.prefix + ';Graph;';
  const matches = Array.isArray(nodes) ? nodes.filter(node => node.FGuid === node_id) : [];
  if (matches.length !== 1) return {error:{code:'INTERACTIVE_MODE_NODE_NOT_FOUND',
    message:'The node ID does not identify one node on the active graph. Observe this graph and supply its exact node_id.'}};
  const [node] = matches;
  const nodeCell = node.FCell;
  const drawingOf = cell => cell && graph.view?.getState(cell)?.shape?.node;
  const nativeTag = cell => cell && model.FDiagram.TestIdentifier?.GetId?.(cell);
  const drawing = drawingOf(nodeCell);
  const bodyTag = drawing?.getAttribute('data-tid');
  const bodyNativeTag = nativeTag(nodeCell);
  const tid = bodyTag || bodyNativeTag;
  const isGraphTag = tag => tag?.startsWith(graphPrefix) && tag.length > graphPrefix.length;
  const otherBodies = new Set();
  const otherTags = new Set();
  for (const other of nodes) {
    if (other === node) continue;
    const body = drawingOf(other.FCell);
    if (body) otherBodies.add(body);
    otherTags.add(body?.getAttribute('data-tid'));
    otherTags.add(nativeTag(other.FCell));
  }
  // Only infer a simple label when neither source can identify the body.
  const ownsTag = tag => tid ? tag === tid : isGraphTag(tag) &&
    !tag.slice(graphPrefix.length).includes(';') && !otherTags.has(tag);
  const frame = canvas.getBoundingClientRect();
  const confirmedTags = new Set(tid ? [tid] : []);
  if ((bodyTag && bodyNativeTag && bodyTag !== bodyNativeTag) ||
      (tid && (!isGraphTag(tid) || otherTags.has(tid) || rt.exact(tid, canvas).some(element => element !== drawing))) ||
      otherBodies.has(drawing) || !rt.visible(drawing) || !canvas.contains(drawing) || !nodeExposed()) {
    return {error:{code:'INTERACTIVE_MODE_NODE_UNAVAILABLE',
      message:'The requested node is not uniquely visible on the active graph. Reveal that node and uncover its drawing before retrying.'}};
  }

  const iconName = elements => {
    const images = elements.flatMap(element => rt.all('image', element));
    if (images.length !== 1) return '';
    const [image] = images;
    const href = image.getAttribute('href');
    const xlinkHref = image.getAttribute('xlink:href');
    if (href && xlinkHref && href !== xlinkHref) return '';
    return (href ?? xlinkHref ?? '').split(/[?#]/u, 1)[0].split('/').at(-1);
  };
  const outputs = new Map();
  const nativeOutputs = (node.FPorts ?? []).flatMap(group => group?.FCollection ?? []).filter(port => port.FType === 1);
  if (node.FOrderOutputPort && !nativeOutputs.includes(node.FOrderOutputPort)) nativeOutputs.push(node.FOrderOutputPort);
  for (const socket of nativeOutputs) {
    const cell = socket.FCell;
    if (socket.FType !== 1 || socket.parent !== node || cell?.parent !== nodeCell) continue;
    const element = drawingOf(cell);
    if (!rt.visible(element) || !canvas.contains(element)) continue;

    const domTid = element.getAttribute('data-tid');
    const nativeTid = nativeTag(cell);
    if (domTid && nativeTid && domTid !== nativeTid) continue;
    const marker = domTid || nativeTid;
    const tag = marker && /^(.*);(Output_[A-Za-z][A-Za-z0-9_]*)(?:-(\d+))?$/u.exec(marker);
    if (marker && (!tag || !ownsTag(tag[1]))) continue;
    if (socket.FSubType === 10 && (!tag ||
        (socket.FGuid == null && tag[2] === 'Output_Add' && tag[3] === undefined))) continue;
    const icon = iconName([element]);
    const signal = /^output_(table|variable|datatree|model|connection)_(active|inactive|warning|error)(?:_no_automapping)?\.svg$/u.exec(icon);
    const kind = {1:'Data', 3:'Var', 6:'Connection', 9:'Order'}[socket.FSubType] ??
      {datatree:'DataTree', model:'Model'}[signal?.[1]];
    if (tag && ((kind && (tag[2] !== 'Output_' + kind || (kind === 'Order') !== (tag[3] === undefined))) ||
        (tag[3] !== undefined && socket.FPortIndex !== undefined && Number(tag[3]) !== socket.FPortIndex))) continue;
    const index = socket.FPortIndex;
    const port = tag ? marker.slice(tag[1].length + 1)
      : kind === 'Order' ? 'Output_Order'
      : kind && Number.isInteger(index) && index >= 0 ? 'Output_' + kind + '-' + index : null;
    const fullTag = marker || (tid && tid + ';' + port);
    if (!port || otherBodies.has(element) || (!domTid && !portExposed(socket, element)) || outputs.has(port) ||
        (fullTag && rt.exact(fullTag, canvas).some(match => match !== element))) {
      return {error:{code:'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED',
        message:'A visible output could not be matched to a unique port and index. Uncover the node and its outputs on the active graph, then retry with a fresh operation ID.'}};
    }
    if (tag) confirmedTags.add(tag[1]);
    const status = signal?.[2];
    outputs.set(port, status ?? (icon === 'orderport_inactive.svg' ? 'inactive' : 'unknown'));
  }

  const [controlTag] = confirmedTags;
  const byName = name => controlTag ? rt.exact(controlTag + ';' + name, canvas)
    .filter(element => !otherBodies.has(element)) : [];
  const stop = byName('ControlStop');
  const status = byName('Status');
  if (confirmedTags.size !== 1 || stop.length > 1 || status.length > 1) {
    return {error:{code:'INTERACTIVE_MODE_CONTROLS_UNCONFIRMED',
      message:'The execution controls could not be matched to the requested node. Reveal the node body or a tagged output on the active graph, then retry with a fresh operation ID.'}};
  }
  const colors = {'#71b1e4':'selected', '#39b54a':'active', '#9a9faf':'inactive', '#ff0000':'error'};
  const borders = rt.all('rect[stroke]', drawing);
  const border = borders.length === 1 ? colors[borders[0].getAttribute('stroke').toLowerCase()] ?? 'unknown' : 'unknown';
  const result = Array.from(outputs.keys()).sort().map(port => ({port, state:outputs.get(port)}));
  const statuses = result.filter(({port}) => port !== 'Output_Order').map(({state}) => state);
  const activeOutput = statuses.includes('active');
  const inactiveOutputs = statuses.length > 0 && statuses.every(status => status === 'inactive');
  const conflicting = border === 'active' && inactiveOutputs || border === 'inactive' && activeOutput;
  const execution = stop.length > 0 ? (iconName(stop) === 'stop.svg' ? 'running' : 'unknown')
    : border === 'error' || statuses.includes('error') ? 'error'
    : conflicting ? 'unknown'
    : border === 'active' || activeOutput ? 'active'
    : border === 'inactive' || inactiveOutputs ? 'inactive'
    : 'unknown';
  return {node_id, border, execution, stop_visible:stop.length > 0,
    status_icon_visible:iconName(status) === 'status.svg', outputs:result};

  function hitAt(x, y) {
    if (x < frame.x || x >= frame.x + frame.width || y < frame.y || y >= frame.y + frame.height) return {};
    const hit = document.elementFromPoint(x, y);
    if (!canvas.contains(hit)) return {};
    return {hit, cell:graph.getCellAt(x - frame.x + (canvas.scrollLeft ?? 0), y - frame.y + (canvas.scrollTop ?? 0))};
  }

  function portExposed(socket, element) {
    if (!socket.FGuid || !socket.data || !Number.isInteger(socket.FSubType) ||
        nativeOutputs.some(other => other !== socket && (other.FGuid === socket.FGuid ||
          other.FCell === socket.FCell || drawingOf(other.FCell) === element))) return false;
    const {x, y, width, height} = element.getBoundingClientRect();
    if (width <= 0 || height <= 0) return false;
    const {hit, cell} = hitAt(x + width / 2, y + height / 2);
    return cell === socket.FCell && element.contains(hit);
  }

  function nodeExposed() {
    if (typeof graph.getCellAt !== 'function') return false;
    const body = drawing.getBoundingClientRect();
    if (body.width <= 0 || body.height <= 0) return false;
    const samples = [0.5, 0.1, 0.9, 0.25, 0.75];
    return samples.some(dx => samples.some(dy => {
      const x = body.x + body.width * dx;
      const y = body.y + body.height * dy;
      const {hit, cell} = hitAt(x, y);
      if (!hit) return false;
      const tagged = hit.closest('[data-tid]');
      const hitTag = tagged?.getAttribute('data-tid');
      if (cell === nodeCell && drawing.contains(hit) &&
          (hitTag === tid || !drawing.contains(tagged))) return true;
      const control = /^(.*);(?:Vertex|NodesControls|Launch|Setting|Visualizers|Actions|ControlStop)$/u.exec(hitTag);
      if (control && !otherBodies.has(tagged) && ownsTag(control[1]) &&
        (cell === nodeCell || cell?.parent === nodeCell || cell?.parent?.parent === nodeCell) &&
        (tid || drawingOf(cell)?.contains(hit))) {
        confirmedTags.add(control[1]);
        return true;
      }
      return false;
    }));
  }
}

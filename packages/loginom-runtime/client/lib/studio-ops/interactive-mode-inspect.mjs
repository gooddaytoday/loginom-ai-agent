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
  const iconName = elements => {
    const images = elements.flatMap(element => rt.all('image', element));
    return images.length === 1 ? imageName(images[0]) : '';
  };
  const imageName = image => {
    const href = image.getAttribute('href');
    const xlinkHref = image.getAttribute('xlink:href');
    if (href && xlinkHref && href !== xlinkHref) return '';
    return (href ?? xlinkHref ?? '').split(/[?#]/u, 1)[0].split('/').at(-1);
  };
  const parseOutputTag = tag => /^(.*);(Output_[A-Za-z][A-Za-z0-9_]*)(?:-(\d+))?$/u.exec(tag);
  const outputSignal = icon => /^output_(table|variable|datatree|model|connection)_(active|inactive|warning|error)(?:_no_automapping)?\.svg$/u.exec(icon);
  const outputKind = (socket, signal) => ({1:'Data', 3:'Var', 6:'Connection', 9:'Order'})[socket.FSubType] ??
    {datatree:'DataTree', model:'Model'}[signal?.[1]];

  if ((bodyTag && bodyNativeTag && bodyTag !== bodyNativeTag) ||
      otherBodies.has(drawing) || !rt.visible(drawing) || !canvas.contains(drawing) || !nodeExposed() ||
      (tid && (!isGraphTag(tid) || otherTags.has(tid) ||
        hasDuplicate(tid, drawing, port => isBodyPortCollision(tid, drawing, port))))) {
    return {error:{code:'INTERACTIVE_MODE_NODE_UNAVAILABLE',
      message:'The requested node is not uniquely visible on the active graph. Reveal that node and uncover its drawing before retrying.'}};
  }

  const outputs = new Map();
  let outputTagConflict = false;
  const nativeOutputs = nodeOutputs(node);
  for (const socket of nativeOutputs) {
    const cell = socket.FCell;
    if (socket.FType !== 1 || socket.parent !== node || cell?.parent !== nodeCell) continue;
    const element = drawingOf(cell);
    if (!rt.visible(element) || !canvas.contains(element)) continue;

    const domTid = element.getAttribute('data-tid');
    const nativeTid = nativeTag(cell);
    const marker = domTid || nativeTid;
    const tag = marker && parseOutputTag(marker);
    const conflictingTags = domTid && nativeTid && domTid !== nativeTid;
    if ((!marker && socket.FSubType === 10) || isAddPort(socket, tag) ||
        (conflictingTags && isAddPort(socket, parseOutputTag(nativeTid)))) continue;
    if (conflictingTags || (marker && (!tag || !ownsTag(tag[1])))) {
      outputTagConflict = true;
      continue;
    }
    const icon = iconName([element]);
    const signal = outputSignal(icon);
    const kind = outputKind(socket, signal);
    if (!matchesPortTag(socket, tag, kind)) {
      outputTagConflict = true;
      continue;
    }
    const index = socket.FPortIndex;
    const port = tag ? marker.slice(tag[1].length + 1)
      : kind === 'Order' ? 'Output_Order'
      : kind && Number.isInteger(index) && index >= 0 ? 'Output_' + kind + '-' + index : null;
    const fullTag = marker || (tid && tid + ';' + port);
    const hit = domTid ? null : portHit(socket, element, nativeOutputs);
    const exposed = element.contains(hit);
    const preview = exposed ? null : confirmedOutputImage(hit, socket, element, nativeTid);
    if (!port || otherBodies.has(element) || (!domTid && !exposed && !preview) || outputs.has(port) ||
        (fullTag && hasDuplicate(fullTag, element, body => isBodyPortCollision(fullTag, body, element),
          preview?.tagCarrier))) {
      return {error:{code:'INTERACTIVE_MODE_OUTPUT_UNCONFIRMED',
        message:'A visible output could not be matched to a unique port and index. Uncover the node and its outputs on the active graph, then retry with a fresh operation ID.'}};
    }
    if (tag) confirmedTags.add(tag[1]);
    const observedIcon = preview ? imageName(hit) : icon;
    const status = preview ? outputSignal(observedIcon)?.[2] : signal?.[2];
    outputs.set(port, status ?? (observedIcon === 'orderport_inactive.svg' ? 'inactive' : 'unknown'));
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
    : !outputTagConflict && (border === 'inactive' || inactiveOutputs) ? 'inactive'
    : 'unknown';
  return {node_id, border, execution, stop_visible:stop.length > 0,
    status_icon_visible:iconName(status) === 'status.svg', outputs:result};

  function nodeOutputs(owner) {
    const ports = (owner.FPorts ?? []).flatMap(group => group?.FCollection ?? []).filter(port => port.FType === 1);
    if (owner.FOrderOutputPort && !ports.includes(owner.FOrderOutputPort)) ports.push(owner.FOrderOutputPort);
    return ports;
  }

  function isAddPort(socket, tag) {
    return socket.FSubType === 10 && socket.FGuid == null &&
      tag?.[2] === 'Output_Add' && tag[3] === undefined;
  }

  function matchesPortTag(socket, tag, kind) {
    if (isAddPort(socket, tag)) return false;
    return !tag || ((!kind || (tag[2] === 'Output_' + kind && (kind === 'Order') === (tag[3] === undefined))) &&
      (tag[3] === undefined || socket.FPortIndex === undefined || Number(tag[3]) === socket.FPortIndex));
  }

  function hasDuplicate(tag, element, isOtherRole, tagCarrier = null) {
    const matches = rt.exact(tag, canvas).filter(match => match !== element && match !== tagCarrier);
    return matches.length > 1 || (matches.length === 1 && !isOtherRole(matches[0]));
  }

  function confirmedBody(tag) {
    const claims = nodes.filter(other => drawingOf(other.FCell)?.getAttribute('data-tid') === tag ||
      nativeTag(other.FCell) === tag);
    if (claims.length !== 1) return null;
    const [owner] = claims;
    const cell = owner.FCell;
    const element = drawingOf(cell);
    const dom = element?.getAttribute('data-tid');
    const native = nativeTag(cell);
    if (!owner.FGuid || (dom && native && dom !== native) || !rt.visible(element) || !canvas.contains(element) ||
        nodes.some(other => other !== owner && (other.FGuid === owner.FGuid ||
          other.FCell === cell || drawingOf(other.FCell) === element))) return null;
    return nodeExposed(cell, element, tag, value => value === tag) ? owner : null;
  }

  function isBodyPortCollision(tag, body, port) {
    const parsed = parseOutputTag(tag);
    if (!parsed || !isGraphTag(parsed[1])) return false;
    const bodyNode = confirmedBody(tag);
    const owner = confirmedBody(parsed[1]);
    if (!bodyNode || drawingOf(bodyNode.FCell) !== body || !owner || bodyNode === owner ||
        nodes.some(other => drawingOf(other.FCell) === port)) return false;

    // Both roles must resolve to separate graph cells, even when their SVG tags coincide.
    const ownerPorts = nodeOutputs(owner);
    const claims = nodes.flatMap(other => other === owner ? ownerPorts : nodeOutputs(other))
      .filter(socket => drawingOf(socket.FCell) === port || nativeTag(socket.FCell) === tag);
    if (claims.length !== 1) return false;
    const [socket] = claims;
    const cell = socket.FCell;
    const dom = port.getAttribute('data-tid');
    const native = nativeTag(cell);
    if (!ownerPorts.includes(socket) || socket.FType !== 1 || socket.parent !== owner || cell?.parent !== owner.FCell ||
        drawingOf(cell) !== port || (dom || native) !== tag || (dom && native && dom !== native)) return false;
    return matchesPortTag(socket, parsed, outputKind(socket, outputSignal(iconName([port])))) &&
      port.contains(portHit(socket, port, ownerPorts));
  }

  function hitAt(x, y) {
    if (x < frame.x || x >= frame.x + frame.width || y < frame.y || y >= frame.y + frame.height) return {};
    const hit = document.elementFromPoint(x, y);
    if (!canvas.contains(hit)) return {};
    return {hit, cell:graph.getCellAt(x - frame.x + (canvas.scrollLeft ?? 0), y - frame.y + (canvas.scrollTop ?? 0))};
  }

  function portHit(socket, element, ports) {
    if (!socket.FGuid || !socket.data || !Number.isInteger(socket.FSubType) ||
        ports.some(other => other !== socket && (other.FGuid === socket.FGuid ||
          other.FCell === socket.FCell || drawingOf(other.FCell) === element))) return null;
    const {x, y, width, height} = element.getBoundingClientRect();
    if (width <= 0 || height <= 0) return null;
    const {hit, cell} = hitAt(x + width / 2, y + height / 2);
    return cell === socket.FCell ? hit : null;
  }

  function confirmedOutputImage(hit, socket, element, tag) {
    if (!tid || !tag || hit?.namespaceURI !== 'http://www.w3.org/2000/svg' || !hit.matches('image') ||
        !rt.visible(hit) || otherTags.has(tag)) return null;
    const hitTag = hit.getAttribute('data-tid');
    if (hitTag !== null && hitTag !== tag) return null;
    let wrapper = null;
    const overlapsPreview = drawing => drawing && (drawing.contains(hit) || wrapper?.contains(drawing));
    if (hitTag === null) {
      const svg = element.ownerSVGElement;
      if (!svg || hit.ownerSVGElement !== svg) return null;
      const portTag = parseOutputTag(tag);
      const kind = portTag[2].slice('Output_'.length);
      const hoverIcon = {
        Data:'output_table_hover.svg', Var:'output_variable_hover.svg', DataTree:'output_datatree_hover.svg',
        Model:'output_model_hover.svg', Connection:'output_connection_hover.svg', Order:'orderport_hover.svg',
      }[kind];
      if (!hoverIcon || imageName(hit) !== hoverIcon || !matchesPortTag(socket, portTag, kind)) return null;
      for (let ancestor = hit.parentElement; ancestor && ancestor !== svg; ancestor = ancestor.parentElement) {
        const ancestorTag = ancestor.getAttribute('data-tid');
        if (ancestorTag === null) continue;
        if (ancestorTag !== tag || wrapper) return null;
        wrapper = ancestor;
      }
      if (wrapper?.contains(element) || nodes.some(owner => overlapsPreview(drawingOf(owner.FOrderInputPort?.FCell)) ||
          owner.FPorts?.some(group => group?.FCollection?.some(port =>
            port.FType === 0 && overlapsPreview(drawingOf(port.FCell)))))) return null;
    }
    // The preview layer can share the native port tag, but no other graph drawing can claim it.
    if (nodes.some(owner => owner.FCell === socket.FCell || overlapsPreview(drawingOf(owner.FCell)) ||
      nodeOutputs(owner).some(other => {
        if (owner === node && other === socket) return false;
        const otherDrawing = drawingOf(other.FCell);
        return other.FCell === socket.FCell || (owner === node && other.FGuid === socket.FGuid) ||
          otherDrawing === element || overlapsPreview(otherDrawing) || otherDrawing?.getAttribute('data-tid') === tag ||
          nativeTag(other.FCell) === tag;
      }))) return null;
    return {tagCarrier:hitTag === tag ? hit : wrapper};
  }

  function nodeExposed(bodyCell = nodeCell, element = drawing, tag = tid, matchesTag = ownsTag) {
    if (typeof graph.getCellAt !== 'function') return false;
    const body = element.getBoundingClientRect();
    if (body.width <= 0 || body.height <= 0) return false;
    const samples = [0.5, 0.1, 0.9, 0.25, 0.75];
    return samples.some(dx => samples.some(dy => {
      const x = body.x + body.width * dx;
      const y = body.y + body.height * dy;
      const {hit, cell} = hitAt(x, y);
      if (!hit) return false;
      const tagged = hit.closest('[data-tid]');
      const hitTag = tagged?.getAttribute('data-tid');
      if (cell === bodyCell && element.contains(hit) &&
          (hitTag === tag || !element.contains(tagged))) return true;
      const control = /^(.*);(?:Vertex|NodesControls|Launch|Setting|Visualizers|Actions|ControlStop)$/u.exec(hitTag);
      if (control && tagged !== drawing && !otherBodies.has(tagged) && matchesTag(control[1]) &&
        (cell === bodyCell || cell?.parent === bodyCell || cell?.parent?.parent === bodyCell) &&
        (tag || drawingOf(cell)?.contains(hit))) {
        if (bodyCell === nodeCell) confirmedTags.add(control[1]);
        return true;
      }
      return false;
    }));
  }
}

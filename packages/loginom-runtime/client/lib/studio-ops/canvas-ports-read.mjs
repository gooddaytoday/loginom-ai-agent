import {
  STUDIO_ID_SCHEMA,
  studioObjectSchema,
  prepareStudioScenario,
  makeStudioBrowserCode,
  makeStudioReceipt,
} from './shared-browser.mjs';

const actionKey = 'studio.canvas.ports.read';
const id = STUDIO_ID_SCHEMA;
const identity = { document_id: id, workflow_id: id };
const nullable = schema => ({ oneOf: [schema, { const: null }] });
const integer = { type: 'integer', minimum: 0 };
const port = studioObjectSchema({
  node_id: id,
  port_id: nullable(id),
  direction: { enum: ['input', 'output'] },
  subtype: integer,
  suffix: nullable({ type: 'string', maxLength: 80 }),
  visible: { type: 'boolean' },
  count: nullable(integer),
  autosync_off_marker: { enum: [true, false, null] },
});
const edge = studioObjectSchema({
  link_id: id,
  source_node_id: id,
  source_port_id: id,
  target_node_id: id,
  target_port_id: id,
});

export const canvasPortsReadOp = {
  tool: {
    name: 'dock_canvas_ports_read',
    description: 'Read the active scenario’s sockets, directed links and displayed output counts. A null count means no number is currently displayed. Use prepared document and workflow IDs. See references/studio/canvas-ports.md.',
    inputSchema: studioObjectSchema({ operation_id: id, ...identity }),
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  action: {
    action_key: actionKey, revision: '1', capability: actionKey, timeout_ms: 15_000,
    output_schema: studioObjectSchema({
      ...identity,
      count_preference: { enum: [true, false, null] },
      ports: { type: 'array', maxItems: 800, items: port },
      links: { type: 'array', maxItems: 400, items: edge },
      package_saved: { const: false },
    }),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare: (request, context) => prepareStudioScenario(request, context, { writable: false }),
  browserCode: task => makeStudioBrowserCode(runCanvasPortsRead, task, canvasPortsSurface, makeStudioReceipt, actionKey),
  validateReceipt({ parameters }, outcome) {
    if (outcome.status === 'SUCCEEDED' && Object.keys(identity).some(key => outcome.output[key] !== parameters[key]))
      throw Error('The port inventory belongs to a different scenario');
  },
  uncertainCode: 'CANVAS_PORTS_READ_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id.',
};

const layerAction = 'studio.canvas.ports.service_visibility';
const layerInput = { ...identity, layer: { enum: ['parents', 'references'] }, enabled: { type: 'boolean' } };

export const canvasPortsServiceVisibilityOp = {
  tool: {
    name: 'dock_canvas_ports_service_visibility',
    description: 'Set the Studio toolbar toggle for derived parents or reference sources. Reports the verified toggle and preserves the port/link inventory. See references/studio/canvas-ports.md.',
    inputSchema: studioObjectSchema({ operation_id: id, ...layerInput }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  },
  action: {
    action_key: layerAction, revision: '1', capability: layerAction, timeout_ms: 15_000,
    output_schema: studioObjectSchema({ ...layerInput, package_saved: { const: false } }),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare: prepareStudioScenario,
  browserCode: task => makeStudioBrowserCode(runServiceVisibility, task, canvasPortsSurface, makeStudioReceipt, layerAction),
  validateReceipt({ parameters }, outcome) {
    if (outcome.status === 'SUCCEEDED' && Object.keys(layerInput).some(key => outcome.output[key] !== parameters[key]))
      throw Error('The service layer confirmation differs from the request');
  },
  uncertainCode: 'CANVAS_SERVICE_VISIBILITY_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and the current scenario before another toggle.',
};

const addAction = 'studio.canvas.ports.add_output';
const addInput = { ...identity, node_id: id, expected_output_count: { ...integer, maximum: 800 } };

export const canvasPortsAddOutputOp = {
  tool: {
    name: 'dock_canvas_ports_add_output',
    description: 'Click Output_Add once to add one table output to the named node, given its current table output count. Returns the new port ID and native suffix without saving. See references/studio/canvas-ports-actions.md.',
    inputSchema: studioObjectSchema({ operation_id: id, ...addInput }),
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: addAction, revision: '1', capability: addAction, timeout_ms: 15_000,
    output_schema: studioObjectSchema({
      ...identity, node_id: id, port_id: id,
      suffix: { type: 'string', pattern: '^Output_Data-[0-9]+$', maxLength: 80 }, package_saved: { const: false },
    }),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare: prepareStudioScenario,
  browserCode: task => makeStudioBrowserCode(runAddOutput, task, canvasPortsSurface, makeStudioReceipt, addAction),
  validateReceipt({ parameters }, outcome) {
    if (outcome.status === 'SUCCEEDED' && (!outcome.effect_possible
      || ['document_id', 'workflow_id', 'node_id'].some(key => outcome.output[key] !== parameters[key])))
      throw Error('The added output belongs to a different node');
  },
  uncertainCode: 'CANVAS_ADD_OUTPUT_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and current outputs before issuing another command.',
};

async function runAddOutput(page, task, runtime, poll, evaluate, surface, receipt, actionKey) {
  const { node_id, expected_output_count, ...scope } = task.parameters;
  const observe = phase => evaluate(page, task, runtime, surface,
    { addOutput: { operationId: task.operationId, nodeId: node_id, phase } });
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  let attempted = false;
  try {
    const before = await poll(page, task.deadline, () => observe('bind'), { label: 'owned Output_Add' });
    if (!before.point || before.outputs.length !== expected_output_count)
      throw Error('Output_Add is unreachable or the output count changed');
    if (before.ports.length >= 800) throw Error('The new output would exceed the 800-port inventory limit');
    attempted = true;
    await page.mouse.click(before.point.x, before.point.y);
    const added = await poll(page, task.deadline, async () => {
      const after = await observe('verify');
      if (!after) return null;
      if (!same(after.links, before.links) || !same(after.nodes, before.nodes))
        throw Error('Unexpected canvas change after Output_Add');
      const newPorts = after.ports.filter(port => !before.ports.some(previous => same(port, previous)));
      if (!newPorts.length) return null;
      const [port] = newPorts;
      if (newPorts.length !== 1 || !after.outputs.some(candidate => same(candidate, port))
        || !same(after.ports.filter(candidate => !same(candidate, port)), before.ports))
        throw Error('Unexpected canvas change after Output_Add');
      return port;
    }, { label: 'exactly one new table output' });
    return receipt(task, { actionKey, status: 'SUCCEEDED', effectPossible: true,
      output: { ...scope, node_id, port_id: added.port_id, suffix: added.suffix } });
  } catch {
    return receipt(task, { actionKey, status: attempted ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: attempted,
      code: attempted ? 'CANVAS_ADD_OUTPUT_UNCONFIRMED' : 'CANVAS_ADD_OUTPUT_UNAVAILABLE',
      message: 'Studio did not verify the requested addition.' });
  } finally {
    await observe('release').catch(() => undefined);
  }
}

async function runServiceVisibility(page, task, runtime, poll, evaluate, surface, receipt, actionKey) {
  const { parameters } = task;
  const observe = phase => evaluate(page, task, runtime, surface,
    { layer: { name: parameters.layer, operationId: task.operationId, phase } });
  const confirmed = state => {
    if (state.pressed !== parameters.enabled || state.layerLinkDrawings.length !== state.layerLinkCount) return false;
    if (state.layerLinkCount === 0) return state.layerDrawings.length === 0;
    const matches = ({ visible }) => visible === parameters.enabled;
    return state.layerDrawings.length > 0 && state.layerDrawings.every(matches) && state.layerLinkDrawings.every(matches);
  };
  let attempted = false;
  try {
    const before = await poll(page, task.deadline, () => observe('bind'), { label: 'service layer toggle' });
    if (before.pressed !== parameters.enabled) {
      if (!before.point) throw Error('The service layer toggle is out of reach');
      const current = await observe('verify');
      if (JSON.stringify(current) !== JSON.stringify(before)) throw Error('The canvas changed before the click');
      attempted = true;
      await page.mouse.click(current.point.x, current.point.y);
      await poll(page, task.deadline, async () => {
        const after = await observe('verify');
        if (!after) return null;
        if (after.layerLinkCount !== before.layerLinkCount || JSON.stringify(after.links) !== JSON.stringify(before.links)
          || JSON.stringify(after.ports) !== JSON.stringify(before.ports))
          throw Error('The graph changed while switching the service layer');
        return confirmed(after);
      }, { label: 'confirmed service layer toggle' });
    } else if (!confirmed(before)) {
      throw Error('The rendered layer differs from the toolbar state');
    }
    return receipt(task, { actionKey, status: 'SUCCEEDED', effectPossible: attempted, output: parameters });
  } catch {
    return receipt(task, {
      actionKey, status: attempted ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: attempted,
      code: attempted ? 'CANVAS_SERVICE_VISIBILITY_UNCONFIRMED' : 'CANVAS_SERVICE_VISIBILITY_UNAVAILABLE',
      message: 'Studio did not verify the requested service layer state.',
    });
  } finally {
    await observe('release').catch(() => undefined);
  }
}

async function runCanvasPortsRead(page, task, runtime, poll, evaluate, surface, receipt, actionKey) {
  try {
    const inventory = await poll(page, task.deadline, () => evaluate(page, task, runtime, surface),
      { label: 'active scenario port inventory' });
    return receipt(task, { actionKey, status: 'SUCCEEDED', output: { ...task.parameters, ...inventory } });
  } catch {
    return receipt(task, {
      actionKey, status: 'NOT_APPLIED', code: 'CANVAS_PORTS_UNAVAILABLE',
      message: 'A complete port and link inventory of the active scenario could not be verified.',
    });
  }
}

async function canvasPortsSurface(rt, { layer, addOutput } = {}) {
  const { need, requireSession, exact, one, visible, classifyOverlays } = rt;
  const { prefix, model, app, prep } = requireSession({ writable: Boolean(layer || addOutput) });
  const mutation = addOutput ?? layer;
  const bindings = mutation && (prep.canvasPortBindings ??= new Map());
  if (mutation?.phase === 'release') return bindings.delete(mutation.operationId);
  const diagram = model?.FDiagram;
  const graph = diagram?.FmxGraph;
  const root = one(exact(prefix + ';ModelForm;cmpDiagram'), 'active scenario canvas');
  need(model instanceof app.ModelForm && root && graph?.container === root, 'The prepared canvas is unavailable');
  const overlay = classifyOverlays({ prep });
  need(!overlay.foreignDialogs.length && !overlay.menus.length, 'The canvas is covered');
  if (overlay.blockingMasks.length) return null;
  need(!graph.isMouseDown && !graph.isEditing?.() && !graph.connectionHandler?.first
    && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph && !model.FDraggedNode, 'The canvas is busy');

  const nodes = diagram.FNodes?.FCollection;
  const links = diagram.FLinks?.FCollection;
  need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(links) && links.length <= 400,
    'The native graph inventory is unavailable');
  if (addOutput?.phase === 'bind') {
    const owner = one(nodes.filter(node => node.FGuid === addOutput.nodeId), 'output owner');
    const data = owner?.data;
    need(data && owner.FLocked === false, 'An editable output owner is required');
    const status = await data.Status;
    const current = requireSession();
    need(Number.isInteger(status) && status >= 0 && status < 4 && current.model === model
      && model.FDiagram === diagram && diagram.FmxGraph === graph && graph.container === root
      && diagram.FNodes.FCollection === nodes && diagram.FLinks.FCollection === links
      && nodes.includes(owner) && owner.data === data && owner.FLocked === false && model.ReadOnly !== true
      && !graph.isMouseDown && !graph.isEditing?.() && !graph.connectionHandler?.first
      && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph && !model.FDraggedNode
      && !classifyOverlays({ prep }).hasBlockingOverlay, 'The output owner is active, busy or has changed');
  }
  const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.:{}-]{1,128}$/.test(value);
  const knownNodes = new Set();
  const knownPorts = new Map();
  const portIdsByNode = new Map();
  const portCells = new Set();
  const ports = [];
  const registerPort = (node, port, type, subtype) => {
    const cell = port.FCell;
    const portIds = portIdsByNode.get(node);
    const portId = subtype === 10 && !port.FGuid ? null : port.FGuid;
    need((portId === null || validId(portId) && !portIds.has(portId)) && [0, 1].includes(type)
      && Number.isInteger(subtype) && subtype >= 0 && !knownPorts.has(port)
      && cell && cell.parent === node.FCell && !portCells.has(cell), 'Invalid socket identity');
    if (portId !== null) portIds.add(portId);
    portCells.add(cell);
    const drawing = graph.view.getState(cell)?.shape?.node;
    const drawn = root.contains(drawing ?? null) && visible(drawing);
    const token = drawn ? drawing.getAttribute('data-tid')?.split(';').at(-1) : null;
    const suffix = token?.startsWith(type === 1 ? 'Output_' : 'Input_') && token.length <= 80 ? token : null;
    const labelCell = port.Label?.FCell;
    const label = labelCell && graph.view.getState(labelCell)?.text?.node;
    const countText = type === 1 && [1, 3].includes(subtype) && drawn
      && root.contains(label ?? null) && visible(label) ? label.textContent.trim() : '';
    const count = /^(?:[0-9]+|[0-9]{1,3}(?:[ \u00a0\u202f][0-9]{3})+)$/.test(countText)
      ? Number(countText.replace(/\s/g, '')) : null;
    const images = drawn ? [drawing, ...drawing.querySelectorAll('image')]
      .filter(el => el.tagName?.toLowerCase() === 'image' && visible(el)) : [];
    const imageHref = images.length === 1
      ? images[0].getAttribute('href') ?? images[0].getAttribute('xlink:href') : null;
    const marker = imageHref ? /_no_automapping\.svg(?:[?#]|$)/.test(imageHref) : null;
    const entry = {
      node_id: node.FGuid, port_id: portId, direction: type === 1 ? 'output' : 'input',
      subtype, suffix, visible: drawn, count: Number.isSafeInteger(count) ? count : null,
      autosync_off_marker: marker,
    };
    knownPorts.set(port, entry);
    ports.push(entry);
    need(ports.length <= 800, 'The port inventory exceeds the operation limit');
    return entry;
  };
  for (const node of nodes) {
    need(validId(node.FGuid) && !knownNodes.has(node.FGuid) && Array.isArray(node.FPorts), 'Invalid node identity');
    knownNodes.add(node.FGuid);
    portIdsByNode.set(node, new Set());
    for (const group of node.FPorts) {
      for (const port of group.FCollection) {
        need(port.parent === node, 'Invalid socket identity');
        registerPort(node, port, port.FType, port.FSubType);
      }
    }
  }
  const nodeCells = new Map(nodes.map(node => [node.FCell, node]));
  const InheritanceLink = globalThis.mx?.link?.InheritanceLink;
  const linkPort = (port, type, kind) => {
    if (kind === 'inheritance') {
      const ownerCell = port?.FCell?.parent;
      const owner = nodeCells.get(ownerCell);
      need(port?.constructor?.name === 'InheritancePort' && ownerCell && owner
        && nodeCells.size === nodes.length, 'Invalid inheritance endpoint');
      // Inheritance ports have no socket subtype. Keep the numeric inventory field.
      return knownPorts.get(port) ?? registerPort(owner, port, type, 0);
    }
    if (kind === 'regular') {
      need(port?.constructor?.name !== 'InheritancePort', 'Invalid link identity');
      return knownPorts.get(port);
    }
    const owner = port?.parent;
    need(portIdsByNode.has(owner) && port.FType === type && port.FSubType === 9 && port.data
      && (type === 1 ? owner.FOrderOutputPort === port && port.IsSource
        : owner.FOrderInputPort === port && port.IsTarget), 'Invalid order endpoint');
    return knownPorts.get(port) ?? registerPort(owner, port, type, 9);
  };
  const linkIds = new Set();
  const portLayers = new Map();
  let layerLinkCount = 0;
  const layerLinkDrawings = [];
  const isNodeType = (node, name) => {
    const type = globalThis.mx?.node?.[name];
    return typeof type === 'function' ? node instanceof type : node.constructor?.name === name;
  };
  const edges = links.map(link => {
    const { FCell: cell, FSourcePort: source, FTargetPort: target, FGuid: linkId } = link;
    const inheritance = typeof InheritanceLink === 'function'
      ? link instanceof InheritanceLink : link.constructor?.name === 'InheritanceLink';
    const kind = inheritance ? 'inheritance'
      : source?.FSubType === 9 || target?.FSubType === 9 ? 'order' : 'regular';
    const from = linkPort(source, 1, kind);
    const to = linkPort(target, 0, kind);
    need(validId(linkId) && !linkIds.has(linkId) && from?.port_id && to?.port_id
      && from.direction === 'output' && to.direction === 'input'
      && cell && cell.source === source.FCell && cell.target === target.FCell
      && source.FCell.edges?.includes(cell) && target.FCell.edges?.includes(cell), 'Invalid link identity');
    linkIds.add(linkId);
    if (layer && inheritance) {
      // Both layers use InheritanceLink. The dependent endpoint identifies the layer.
      const owner = nodeCells.get(target.FCell.parent);
      const references = isNodeType(owner, 'ReferenceNode');
      const parents = isNodeType(owner, 'GenericInheritedNode') || isNodeType(owner, 'InheritedNode');
      need(references || parents, 'The inheritance link layer could not be verified');
      const ownerLayer = references ? 'references' : 'parents';
      if (ownerLayer === layer.name) {
        layerLinkCount++;
        const drawing = graph.view.getState(cell)?.shape?.node;
        layerLinkDrawings.push({ link_id: linkId, visible: root.contains(drawing ?? null) && visible(drawing) });
      }
      for (const port of [from, to]) {
        need(!portLayers.has(port) || portLayers.get(port) === ownerLayer, 'The port belongs to multiple layers');
        portLayers.set(port, ownerLayer);
      }
    }
    return {
      link_id: linkId,
      source_node_id: from.node_id, source_port_id: from.port_id,
      target_node_id: to.node_id, target_port_id: to.port_id,
    };
  });
  const nativeGraph = mutation && new Map([
    [model, [diagram, graph]],
    ...nodes.map(node => [node, [node.FGuid, node.FCell, node.data]]),
    ...[...knownPorts].map(([port, info]) => [port, [
      port.parent, port.FCell, port.FCell.parent, port.data, info.port_id, port.FType, port.FSubType, port.constructor,
    ]]),
    ...links.map(link => [link, [link.FGuid, link.FCell, link.FSourcePort, link.FTargetPort, link.constructor]]),
  ]);
  const bound = mutation && bindings.get(mutation.operationId);
  if (mutation?.phase === 'verify') {
    need(bound && [...bound.nativeGraph].every(([object, fields]) => {
      const current = nativeGraph.get(object);
      return current && fields.every((value, i) => value === current[i]);
    }), 'A previous graph binding changed');
  }
  if (addOutput) {
    const { phase, operationId, nodeId } = addOutput;
    const owner = nodes.find(node => node.FGuid === nodeId);
    need(owner?.data && owner.FLocked === false && model.ReadOnly !== true, 'An editable output owner is required');
    const slots = [...knownPorts].filter(([port, info]) => port.parent === owner && info.direction === 'output'
      && info.subtype === 10 && info.port_id === null && !port.data
      && (info.suffix === 'Output_Add' || phase === 'verify' && port.FCell === bound.cell && info.visible
        && graph.view.getState(port.FCell)?.shape?.node?.getAttribute('data-tid') === null));
    if (!slots.length && phase === 'verify') return null;
    const slot = one(slots, 'Output_Add');
    need(slot, 'Output_Add is unavailable');
    const element = graph.view.getState(slot[0].FCell)?.shape?.node;
    const hitsPort = (drawing, cell) => {
      const box = root.getBoundingClientRect();
      const rect = drawing.getBoundingClientRect();
      return graph.getCellAt?.(rect.x - box.x + root.scrollLeft + rect.width / 2,
        rect.y - box.y + root.scrollTop + rect.height / 2) === cell;
    };
    let slotTid = element?.getAttribute('data-tid');
    if (phase === 'verify' && slotTid === null) {
      const tagged = one(exact(bound.slotTid, root), 'Output_Add identifier');
      if (!bound.slotTid.endsWith(';Output_Add') || !hitsPort(element, bound.cell)
        || !tagged || !hitsPort(tagged, bound.cell)) return null;
      slot[1].suffix = 'Output_Add';
      slotTid = bound.slotTid;
    }
    need(slotTid?.startsWith(prefix + ';Graph;'), 'Output_Add is not on the active canvas');
    const outputs = [...knownPorts].filter(([port, info]) => port.parent === owner && info.direction === 'output'
      && info.subtype === 1 && validId(info.port_id));
    const candidate = { model, graph, owner, data: owner.data, cell: slot[0].FCell, slotTid };
    if (phase === 'verify')
      need(Object.keys(candidate).every(key => candidate[key] === bound[key]), 'The output owner changed');

    const outputSuffix = /^Output_Data-\d+$/;
    for (const [port, info] of outputs) {
      if (port.data && outputSuffix.test(info.suffix ?? '')) continue;
      if (phase !== 'verify') throw Error('The native table outputs are unavailable');
      const alternate = graph.view.getState(port.FCell)?.shape?.node;
      if (!port.data || !info.visible || alternate?.getAttribute('data-tid')) return null;
      const ownerTid = slotTid.slice(0, -'Output_Add'.length);
      if (!hitsPort(alternate, port.FCell)) return null;
      // The first SVG retains the test identifier when the current shape has none.
      const drawing = one(rt.all('[data-tid]', root).filter(element => {
        const tid = element.getAttribute('data-tid');
        return tid.startsWith(ownerTid) && outputSuffix.test(tid.slice(ownerTid.length)) && hitsPort(element, port.FCell);
      }), 'drawing for the native table output');
      if (!drawing) return null;
      const tid = drawing.getAttribute('data-tid');
      one(exact(tid, root), 'table output identifier');
      info.suffix = tid.slice(ownerTid.length);
    }
    if (phase === 'bind') bindings.set(operationId, { ...candidate, nativeGraph });
    const identity = ({ node_id, port_id, direction, subtype, suffix }) => ({ node_id, port_id, direction, subtype, suffix });
    return { point: phase === 'bind' ? rt.hitPoint(element) : null, ports: ports.map(identity),
      links: edges, nodes: [...knownNodes], outputs: outputs.map(([, port]) => identity(port)) };
  }
  if (layer) {
    const name = layer.name === 'parents' ? 'btnShowDerivedNodes' : 'btnShowReferenceNodes';
    const toolbar = one(exact(prefix + ';ModelForm;tlbModel'));
    const control = toolbar && rt.inside(toolbar, prefix + ';ModelForm;' + name);
    const component = rt.native(control);
    need(component && component === model.Items?.[name] && typeof component.pressed === 'boolean'
      && model.ReadOnly !== true, 'The service layer control is unavailable');
    if (layer.phase === 'bind') bindings.set(layer.operationId, { component, nativeGraph });
    else need(component === bound.component && nativeGraph.size === bound.nativeGraph.size,
      'The service layer control or graph changed');
    const layerDrawings = [];
    const stablePorts = ports.map(port => {
      if (portLayers.get(port) !== layer.name) return port;
      const { visible, suffix, autosync_off_marker, ...identity } = port;
      layerDrawings.push({ visible, suffix, autosync_off_marker });
      return { ...identity, autosync_off_marker: autosync_off_marker === true };
    });
    return { ports: stablePorts, links: edges, layerDrawings, layerLinkCount,
      layerLinkDrawings, pressed: component.pressed, point: rt.hitPoint(control) };
  }
  const setting = globalThis.bg?.UserStorage?.getItem?.('ShowItemCount');
  return { ports, links: edges, count_preference: setting === 'true' ? true : setting === 'false' ? false : null };
}

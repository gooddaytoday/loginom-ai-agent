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
  mutates_package: false,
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

function canvasPortsSurface(rt) {
  const { need, requireSession, exact, one, visible, classifyOverlays } = rt;
  const { prefix, model, app, prep } = requireSession({ writable: false });
  const diagram = model?.FDiagram;
  const graph = diagram?.FmxGraph;
  const root = one(exact(prefix + ';ModelForm;cmpDiagram'), 'active scenario canvas');
  need(model instanceof app.ModelForm && root && graph?.container === root, 'The prepared canvas is unavailable');
  const overlay = classifyOverlays({ prep });
  need(!overlay.foreignDialogs.length && !overlay.menus.length, 'The canvas is covered');
  if (overlay.blockingMasks.length) return null;
  need(!graph.isMouseDown && !graph.isEditing?.() && !graph.connectionHandler?.first
    && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph, 'The canvas is busy');

  const nodes = diagram.FNodes?.FCollection;
  const links = diagram.FLinks?.FCollection;
  need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(links) && links.length <= 400,
    'The native graph inventory is unavailable');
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
    for (const [port, type] of [[node.FOrderOutputPort, 1], [node.FOrderInputPort, 0]]) {
      if (port == null || knownPorts.has(port)) continue;
      need(port.parent === node && port.FType === type && port.FSubType === 9 && port.data
        && (type === 1 ? port.IsSource : port.IsTarget), 'Invalid order endpoint');
      registerPort(node, port, type, 9);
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
    return {
      link_id: linkId,
      source_node_id: from.node_id, source_port_id: from.port_id,
      target_node_id: to.node_id, target_port_id: to.port_id,
    };
  });
  const setting = globalThis.bg?.UserStorage?.getItem?.('ShowItemCount');
  return { ports, links: edges, count_preference: setting === 'true' ? true : setting === 'false' ? false : null };
}

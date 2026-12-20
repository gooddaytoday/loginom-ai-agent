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

async function runServiceVisibility(page, task, runtime, poll, evaluate, surface, receipt, actionKey) {
  const { parameters } = task;
  const observe = () => evaluate(page, task, runtime, surface, { layer: parameters.layer });
  let attempted = false;
  try {
    const before = await poll(page, task.deadline, observe, { label: 'service layer toggle' });
    if (before.pressed !== parameters.enabled) {
      if (!before.point) throw Error('The service layer toggle is out of reach');
      const current = await observe();
      if (JSON.stringify(current) !== JSON.stringify(before)) throw Error('The canvas changed before the click');
      attempted = true;
      await page.mouse.click(current.point.x, current.point.y);
      await poll(page, task.deadline, async () => {
        const after = await observe();
        if (!after) return null;
        if (JSON.stringify(after.links) !== JSON.stringify(before.links)
          || JSON.stringify(after.ports) !== JSON.stringify(before.ports))
          throw Error('The graph changed while switching the service layer');
        return after.pressed === parameters.enabled;
      }, { label: 'confirmed service layer toggle' });
    }
    return receipt(task, { actionKey, status: 'SUCCEEDED', effectPossible: attempted, output: parameters });
  } catch {
    return receipt(task, {
      actionKey, status: attempted ? 'AMBIGUOUS' : 'NOT_APPLIED', effectPossible: attempted,
      code: attempted ? 'CANVAS_SERVICE_VISIBILITY_UNCONFIRMED' : 'CANVAS_SERVICE_VISIBILITY_UNAVAILABLE',
      message: 'Studio did not verify the requested service layer state.',
    });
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

function canvasPortsSurface(rt, { layer } = {}) {
  const { need, requireSession, exact, one, visible, classifyOverlays } = rt;
  const { prefix, model, app, prep } = requireSession({ writable: Boolean(layer) });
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
  const validId = value => typeof value === 'string' && /^[A-Za-z0-9_.:{}-]{1,128}$/.test(value);
  const knownNodes = new Set();
  const knownPorts = new Map();
  const ports = nodes.flatMap(node => {
    need(validId(node.FGuid) && !knownNodes.has(node.FGuid) && Array.isArray(node.FPorts), 'Invalid node identity');
    knownNodes.add(node.FGuid);
    const portIds = new Set();
    return node.FPorts.flatMap(group => group.FCollection.map(port => {
      const { FType: type, FSubType: subtype, FCell: cell } = port;
      const portId = subtype === 10 && !port.FGuid ? null : port.FGuid;
      need((portId === null || validId(portId) && !portIds.has(portId)) && [0, 1].includes(type)
        && Number.isInteger(subtype) && subtype >= 0 && !knownPorts.has(port)
        && cell && port.parent === node && cell.parent === node.FCell, 'Invalid socket identity');
      if (portId !== null) portIds.add(portId);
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
      return entry;
    }));
  });
  need(ports.length <= 800, 'The port inventory exceeds the operation limit');
  const linkIds = new Set();
  const edges = links.map(link => {
    const { FCell: cell, FSourcePort: source, FTargetPort: target, FGuid: linkId } = link;
    const from = knownPorts.get(source);
    const to = knownPorts.get(target);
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
  if (layer) {
    const name = layer === 'parents' ? 'btnShowDerivedNodes' : 'btnShowReferenceNodes';
    const toolbar = one(exact(prefix + ';ModelForm;tlbModel'));
    const control = toolbar && rt.inside(toolbar, prefix + ';ModelForm;' + name);
    const component = rt.native(control);
    need(component && component === model.Items?.[name] && typeof component.pressed === 'boolean'
      && model.ReadOnly !== true, 'The service layer control is unavailable');
    return { ports, links: edges, pressed: component.pressed, point: rt.hitPoint(control) };
  }
  const setting = globalThis.bg?.UserStorage?.getItem?.('ShowItemCount');
  return { ports, links: edges, count_preference: setting === 'true' ? true : setting === 'false' ? false : null };
}

export async function runRestScenario(page, task, runtime, poll, _evaluate, surface, receipt, actionKey) {
  const { action, document_id, workflow_id, source_node_id, target_node_id } = task.parameters;
  let browser, rootReady = false, effect = false, output, error, clean = false;
  const require = (condition, code) => { if (!condition) throw Error(code); };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const deadline = () => Math.min(Date.now() + 4500, task.deadline - 7000);
  const read = phase => browser.evaluate((dispatch, phase) => dispatch(phase), phase);
  const wait = phase => poll(page, deadline(), () => read(phase), { label: phase });

  async function editLinks() {
    const before = await wait('graph');
    const { consumer, available } = await wait('inspectGraph');
    require(consumer, 'REST_CONSUMER_NOT_FOUND');
    require(before.links.length < 400, 'REST_SCENARIO_CAPACITY');
    require(!consumer.link_id, 'REST_CONSUMER_INPUT_OCCUPIED');
    require(available, 'REST_SOURCE_UNAVAILABLE');
    require(source_node_id !== consumer.source_node_id, 'REST_SOURCE_UNCHANGED');

    const { from, to, sourcePort, targetPort } = await wait('linkPoints');
    const beforeDrag = await wait('graph');
    require(same(before, beforeDrag), 'REST_LINK_DRAG_CHANGED');
    await page.mouse.move(from.x, from.y);
    let ready = false;
    try {
      await page.mouse.down();
      await page.mouse.move(to.x, to.y, { steps: 16 });
      let cursor = to;
      await poll(page, deadline(), async () => {
        const target = await read('linkDropState');
        if (!target) return false;
        const moved = target.x !== cursor.x || target.y !== cursor.y;
        if (!moved && target.ready) return true;
        if (moved || target.validated) {
          await page.mouse.move(target.x, target.y);
          cursor = target;
        }
        return false;
      }, { label: 'REST link target' });
      ready = effect = true;
    } finally {
      try {
        try {
          if (!ready) await read('cancelDrag');
        } finally {
          await page.mouse.up();
        }
        const settled = await poll(page, Math.min(Date.now() + 4500, task.deadline), () => read('dragSettled'));
        require(ready || same(beforeDrag, settled), 'REST_LINK_DRAG_UNCONFIRMED');
      } catch {
        effect = true;
        throw Error('REST_LINK_DRAG_UNCONFIRMED');
      }
    }

    const result = await poll(page, deadline(), async () => {
      const current = await read('consumer');
      return current?.source_node_id === source_node_id && current.link_id && current;
    });
    const after = await wait('graph');
    const added = after.links.find(([id]) => id === result.link_id);
    require(added?.[1] === source_node_id && added[2] === sourcePort &&
      added[3] === target_node_id && added[4] === targetPort &&
      same(before.nodes, after.nodes) &&
      same(before.links, after.links.filter(([id]) => id !== result.link_id)), 'REST_UNEXPECTED_GRAPH_DELTA');
    return { document_id, workflow_id, action, source_node_id, target_node_id, link_id: result.link_id };
  }

  try {
    browser = await page.evaluateHandle(`(${surface})(${JSON.stringify(task)},${runtime})`);
    await poll(page, Math.min(Date.now() + 750, deadline()), () => read('rootScenario'), { label: 'rootScenario' });
    rootReady = true;
    await wait('quiet');
    output = await editLinks();
    clean = true;
  } catch (failure) {
    const known = String(failure?.message).match(/\bREST_[A-Z_]+\b/)?.[0];
    error = known ?? (rootReady ? 'REST_SCENARIO_UNCONFIRMED' : 'REST_ROOT_SCENARIO_REQUIRED');
    clean = !rootReady || Boolean(await poll(page, Math.min(Date.now() + 2000, task.deadline),
      () => read('quiet')).catch(() => false));
  } finally {
    await browser?.dispose();
  }
  return receipt(task, {
    actionKey, status: output ? 'SUCCEEDED' : effect || !clean ? 'AMBIGUOUS' : 'NOT_APPLIED',
    output: output ?? {}, cleanupComplete: clean && (Boolean(output) || !effect), effectPossible: effect, code: error,
  });
}

export function openRestScenario(task, runtime) {
  const ui = runtime(task);
  const { source_node_id, target_node_id } = task.parameters;
  const original = ui.requireSession({ allowNested: true });
  const { app, workflow, pkg, prefix } = original;
  const module = workflow?.ParentNode;
  ui.need(module?.FWorkflowNode === workflow && module.ParentNode === pkg, 'REST_ROOT_SCENARIO_REQUIRED');
  let diagram, graph, canvas, drag;
  const inputTid = ';Input_Connection-0';

  function guard() {
    const state = ui.requireSession({ allowNested: true });
    const { active, model } = state;
    ui.need(state.prepare === original.prepare && state.card === original.card && state.workflow === workflow &&
      state.owner === original.owner && state.app === app, 'REST_SCENARIO_SESSION_CHANGED');
    if (active !== workflow || !(model instanceof app.ModelForm)) return false;
    const current = model.FDiagram;
    const element = ui.one(ui.exact(prefix + ';ModelForm;cmpDiagram'));
    ui.need(current?.FIsSubmodel !== true && element && current?.FmxGraph?.container === element &&
      (!graph || (graph === current.FmxGraph && diagram === current && canvas === element)), 'REST_ROOT_SCENARIO_REQUIRED');
    diagram = current;
    graph = current.FmxGraph;
    canvas = element;
    return true;
  }

  const tid = element => element?.getAttribute('data-tid');
  const draw = cell => graph.view.getState(cell)?.shape?.node;
  function at(element, cell) {
    if (!element || !canvas.contains(element)) return null;
    const point = ui.hitPoint(element);
    if (point) return point;
    graph.scrollCellToVisible?.(cell);
    return ui.hitPoint(element);
  }

  const nodeKind = node => node?.FIconCls === 'bg-vendor-icon-restclientconnection' &&
    ({ ConnectionReference: 'reference', InheritedNode: 'derived' })[node.constructor.name];
  const isConsumer = node => node?.FIconCls === 'bg-vendor-icon-restclient';
  function port(node, direction) {
    if (!node) return null;
    const matches = node.FPorts.flatMap(group => group.FCollection).filter(port =>
      port.FType === direction && port.FSubType === 6 && port.parent === node && port.FCell?.parent === node.FCell);
    // Persisted ports can omit FPortIndex.
    return ui.one(matches.some(port => port.FPortIndex !== undefined)
      ? matches.filter(port => port.FPortIndex === 0) : matches, 'REST port');
  }

  const inheritance = globalThis.mx?.link?.InheritanceLink;
  const nativeType = value => value?.constructor?.name;
  const isInheritanceLink = link => typeof inheritance === 'function' ? link instanceof inheritance
    : nativeType(link) === 'InheritanceLink' && nativeType(link.FSourcePort) === 'InheritancePort' &&
      nativeType(link.FTargetPort) === 'InheritancePort';
  function graphState() {
    const nodes = diagram.FNodes?.FCollection, allLinks = diagram.FLinks?.FCollection;
    ui.need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(allLinks) && allLinks.length <= 400 &&
      new Set(nodes.map(node => node.FGuid)).size === nodes.length &&
      new Set(allLinks.map(link => link.FGuid)).size === allLinks.length, 'REST_GRAPH_UNAVAILABLE');
    const links = allLinks.filter(link => !isInheritanceLink(link));
    for (const link of links) {
      ui.need(nodes.includes(link.FSourcePort?.parent) && nodes.includes(link.FTargetPort?.parent) &&
        link.FCell?.source === link.FSourcePort.FCell && link.FCell?.target === link.FTargetPort.FCell,
      'REST_GRAPH_UNAVAILABLE');
    }
    return { nodes, links, allLinks };
  }

  const portId = port => port.FGuid ?? [port.FType, port.FSubType, port.FPortIndex].join(':');
  function snapshot() {
    const { nodes, allLinks } = graphState();
    const sort = (left, right) => left[0].localeCompare(right[0]);
    return {
      nodes: nodes.map(node => [node.FGuid, node.FCell.geometry.x, node.FCell.geometry.y]).sort(sort),
      links: allLinks.map(link => isInheritanceLink(link) ? [link.FGuid] : [link.FGuid,
        link.FSourcePort.parent.FGuid, portId(link.FSourcePort),
        link.FTargetPort.parent.FGuid, portId(link.FTargetPort)]).sort(sort),
    };
  }

  async function sourceId(node) {
    const data = await node.GetData();
    const component = await data?.Component;
    const type = globalThis.bg.IBGReferenceNodeComponent;
    ui.need(component && type && typeof globalThis.safeCast === 'function', 'REST_BINDING_UNAVAILABLE');
    const ref = await globalThis.safeCast(component, type);
    ui.need(ref, 'REST_BINDING_UNAVAILABLE');
    const binding = await (await ref.Engine)?.ReferencedNode;
    const guid = typeof binding === 'string' ? binding : await binding?.Guid ?? await binding?.FConnectionNode?.Guid;
    const match = typeof guid === 'string' &&
      /^(\{?)[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(\}?)$/i.exec(guid);
    return match && Boolean(match[1]) === Boolean(match[2]) ? guid : null;
  }

  const incoming = (links, input) => ui.one(links.filter(link => link.FTargetPort === input), 'REST input link');
  function endpoints(nodes) {
    const source = nodes.find(node => node.FGuid === source_node_id && nodeKind(node));
    const target = nodes.find(node => node.FGuid === target_node_id && isConsumer(node));
    return { source, from: port(source, 1), to: port(target, 0) };
  }

  function consumerAt(to, links) {
    if (!to) return null;
    const link = incoming(links, to);
    return { source_node_id: link?.FSourcePort.parent.FGuid ?? null, link_id: link?.FGuid ?? null };
  }

  async function inspectGraph() {
    const { nodes, links } = graphState();
    const { source, from, to } = endpoints(nodes);
    const consumer = consumerAt(to, links);
    if (!consumer || consumer.link_id || !from) return { consumer, available: false };
    const available = nodeKind(source) === 'derived' || Boolean(await sourceId(source));
    if (!guard() || ui.classifyOverlays().hasBlockingOverlay) return null;
    return { consumer, available };
  }

  function linkPoints() {
    const { nodes, links } = graphState();
    const { from, to } = endpoints(nodes);
    if (!from || !to) return null;
    ui.need(!incoming(links, to), 'REST_LINK_DRAG_CHANGED');
    const fromEl = draw(from.FCell), toEl = draw(to.FCell);
    if (!tid(fromEl)?.endsWith(';Output_Connection-0') || !tid(toEl)?.endsWith(inputTid)) return null;
    if (!at(fromEl, from.FCell)) return null;
    const target = at(toEl, to.FCell), source = ui.hitPoint(fromEl);
    if (!target || !source || graph.isMouseDown || graph.connectionHandler?.first) return null;
    drag = { from, to };
    return { from: source, to: target, sourcePort: portId(from), targetPort: portId(to) };
  }

  function linkDropState(overlays) {
    const { from, to } = drag, handler = graph.connectionHandler;
    ui.need(!incoming(graphState().links, to) && handler?.previous?.cell === from.FCell &&
      handler.first && graph.isMouseDown && !overlays.hasBlockingOverlay, 'REST_LINK_DRAG_CHANGED');
    const valid = diagram.FValidatedConnectionsCache?.FCache?.[from.FCell.id]?.[to.FCell.id];
    ui.need(valid !== false, 'REST_LINK_REJECTED');
    const target = draw(to.FCell);
    if (!canvas.contains(target) || !ui.visible(target) || !tid(target)?.endsWith(inputTid)) return null;
    const { x, y, width, height } = target.getBoundingClientRect();
    return { x: x + width / 2, y: y + height / 2, validated: valid === true,
      ready: valid === true && handler.error == null && handler.marker?.validState?.cell === to.FCell };
  }

  return async phase => {
    const atRoot = guard();
    if (phase === 'rootScenario') return atRoot;
    if (!atRoot) return null;
    const overlays = ui.classifyOverlays();
    if (phase === 'quiet') return !overlays.hasBlockingOverlay;
    if (phase === 'cancelDrag') {
      const handler = graph.connectionHandler;
      if (handler?.previous?.cell === drag.from.FCell) handler.reset();
      return true;
    }
    if (phase === 'linkDropState') return linkDropState(overlays);
    if (overlays.hasBlockingOverlay) return null;
    if (phase === 'dragSettled') return !graph.isMouseDown && !graph.connectionHandler?.first && snapshot();
    if (phase === 'graph') return snapshot();
    if (phase === 'inspectGraph') return inspectGraph();
    if (phase === 'consumer') {
      const { nodes, links } = graphState();
      return consumerAt(endpoints(nodes).to, links);
    }
    if (phase === 'linkPoints') return linkPoints();
  };
}

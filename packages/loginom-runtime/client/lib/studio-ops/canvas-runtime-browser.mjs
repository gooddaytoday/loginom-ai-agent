export function requireCanvas(rt, writable) {
  const session = rt.requireSession({writable});
  const {model, prefix, app} = session;
  const form = model?.FView?.el?.dom;
  const diagram = model?.FDiagram;
  const graph = diagram?.FmxGraph;
  rt.need(model instanceof app.ModelForm && rt.visible(form) && rt.visible(graph?.container)
    && rt.inside(form, prefix + ';ModelForm;cmpDiagram') === graph?.container,
  'The prepared diagram is unavailable');
  return {...session, diagram, graph, form};
}

export function readCanvasGraph(rt, diagram) {
  const nodes = diagram.FNodes?.FCollection;
  const links = diagram.FLinks?.FCollection;
  rt.need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(links) && links.length <= 400,
    'The diagram is unavailable or exceeds its inventory limits');
  const byId = new Map(nodes.map(node => [node.FGuid, node]));
  rt.need(byId.size === nodes.length && nodes.every(node => typeof node.FGuid === 'string' && node.FGuid),
    'The diagram contains ambiguous node identities');

  function endpoint(port, direction) {
    const node = port?.parent;
    rt.need(node && byId.get(node.FGuid) === node && port.FType === direction
      && typeof port.FGuid === 'string' && port.FGuid && Number.isInteger(port.FSubType),
    'A diagram link lacks a native endpoint');
    return {node: node.FGuid, port: port.FGuid, kind: port.FSubType};
  }

  // The graph also draws definition ancestry, which is not an execution edge.
  const InheritanceLink = globalThis.mx?.link?.InheritanceLink;
  const edges = links.filter(link => typeof InheritanceLink !== 'function' || !(link instanceof InheritanceLink))
    .map(link => ({
      id: link.FGuid,
      from: endpoint(link.FSourcePort, 1),
      to: endpoint(link.FTargetPort, 0),
    }));
  rt.need(edges.every(edge => typeof edge.id === 'string' && edge.id)
    && new Set(edges.map(edge => edge.id)).size === edges.length, 'The diagram contains ambiguous link identities');

  const stamp = JSON.stringify([[...byId.keys()].sort(), edges.map(edge => JSON.stringify(edge)).sort()]);
  return {byId, edges, stamp};
}

export function wouldCollapseCycle(ids, edges) {
  const selected = new Set(ids);
  const successors = new Map();
  const outside = [];
  for (const {from, to} of edges) {
    if (selected.has(from.node)) {
      if (!selected.has(to.node)) outside.push(to.node);
    } else {
      const next = successors.get(from.node) ?? [];
      next.push(to.node);
      successors.set(from.node, next);
    }
  }

  const visited = new Set();
  while (outside.length) {
    const node = outside.pop();
    if (selected.has(node)) return true;
    if (visited.has(node)) continue;
    visited.add(node);
    outside.push(...(successors.get(node) ?? []));
  }
  return false;
}

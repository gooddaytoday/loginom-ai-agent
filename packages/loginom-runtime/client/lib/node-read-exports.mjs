export function nodeReadExports(graph, target, { diagnostic = false } = {}) {
  const unavailable = () => Error("LOGINOM_EXPORT_PLAN_UNAVAILABLE");
  if (!graph?.nodes || !graph.links) throw unavailable();
  const nodes = new Map(graph.nodes.map(node => [node.guid, node]));
  if (nodes.size !== graph.nodes.length) throw unavailable();

  const predecessors = new Map();
  for (const { source, target } of graph.links) {
    if (!nodes.has(source) || !nodes.has(target)) throw unavailable();
    const incoming = predecessors.get(target) ?? [];
    incoming.push(source);
    predecessors.set(target, incoming);
  }

  const pending = [target];
  const visited = new Set();
  const exports = [];
  while (pending.length) {
    const guid = pending.pop();
    if (visited.has(guid)) continue;
    visited.add(guid);

    const node = nodes.get(guid);
    if (!node?.type || node.boundary_role === "input") throw unavailable();
    if (diagnostic && /^(programming[.]|integration[.]|imports[.]database$)/.test(node.type))
      throw Error("PACKAGE_CHECK_TRIAL_EXTERNAL_OPERATION");
    if (node.type.startsWith("exports.")) exports.push(node);
    else if (/^bg-vendor-icon-.*export/.test(node.type)) exports.push({ ...node, type: "exports.native" });
    else if (!node.type.includes(".") || ["control.loop", "control.supernode", "control.execute_node", "control.reference_node"].includes(node.type))
      throw unavailable(); // The current workflow does not describe the nodes these components could run.

    for (const source of predecessors.get(guid) ?? []) pending.push(source);
  }
  return exports.sort((a, b) => a.guid.localeCompare(b.guid));
}

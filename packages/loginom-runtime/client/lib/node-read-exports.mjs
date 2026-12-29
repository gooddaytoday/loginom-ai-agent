import { NODE_TYPES } from "./node-contracts.mjs";

const icon = "bg-vendor-icon-";
const types = new Map(Object.values(NODE_TYPES).map(({ type, icon_class }) => [icon_class, type]));
const bodies = new Set(["control.supernode", "control.loop"]);
// Node kinds this runtime does not set up arrive as their icon. These compute and touch nothing outside the scenario.
export const quiet = new Set(["1cv8queryimport", "calctree", "classifierneuralnet", "clope", "datatoxml", "ddwimport", "em", "extractxml",
  "forecast", "importxml", "jointree", "regressionneuralnet", "sonn", "uniontree"].map(name => icon + name));
// A program and an SQL script act outside the scenario too, so they count as exports.
export const exportType = type => type.startsWith("exports.") ? type
  : /^bg-vendor-icon-(.*export|execcmd$|sqlscript$)/.test(type) ? "exports.native" : null;
export const isConnection = type => /^bg-vendor-icon-.*connection(reference)?$/.test(type);
const hides = type => bodies.has(type) || !type.includes(".") && !quiet.has(type) && !isConnection(type);
// Running these sends data or runs user code, so finish "done" never starts them unasked. An unknown type counts too.
// A submodel or a loop may hold any of them inside.
export const sideEffects = type => !quiet.has(type)
  && (!NODE_TYPES[type] || /^(integration|programming|exports)\.|^imports\.database$|^control\.(supernode|loop)$/.test(type));
/** The type of a node read from the live package, where it says its kind by its vendor name. */
export const typeOfVendor = vendor => {
  const kind = icon + vendor.replace(/^IBG|ComponentVendor$/g, "").toLowerCase();
  return types.get(kind) ?? kind;
};

/** What running the `targets` also runs: the exports the open workflow shows, and the nodes whose own work it cannot show. */
export function nodeReadExports(graph, targets) {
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

  const pending = [...targets];
  const visited = new Set();
  const exports = [], hidden = [];
  while (pending.length) {
    const guid = pending.pop();
    if (visited.has(guid)) continue;
    visited.add(guid);

    const node = nodes.get(guid);
    if (!node?.type) throw unavailable();
    const type = exportType(node.type);
    if (type) exports.push({ ...node, type });
    // A submodel's input goes on in the workflow around it.
    else if (node.boundary_role === "input" || hides(node.type)) hidden.push(node);

    for (const source of predecessors.get(guid) ?? []) pending.push(source);
  }
  const order = (a, b) => a.guid.localeCompare(b.guid);
  return { exports: exports.sort(order), hidden: hidden.sort(order) };
}

/**
 * The exports behind the hidden nodes, found by following the whole package from them. Loginom runs only what the asked
 * output needs: the nodes its links lead back to, execution-order links included. An export on a side branch stays idle, so
 * nobody is asked about it. A node that still cannot be told is named itself, and the person decides about it.
 * `approved` is what the person has agreed to: a node named itself then covers whatever turns out to be inside.
 */
export function hiddenExports({ exports, hidden }, targets, { nodes, links } = { nodes: [], links: [] }, approved = []) {
  const agreed = ({ guid }, type) => approved.some(item => item.guid === guid && item.type === type);
  const named = new Map(exports.filter(node => !agreed(node, node.type)).map(node => [node.guid, node]));
  const name = ({ guid, label, boundary_role }, type) => named.has(guid) || agreed({ guid }, type)
    || named.set(guid, { guid, label, type, ...(boundary_role === "input" && { once: true }) });
  const pending = [];
  const follow = (found, node) => found.length ? pending.push(...found) : name(node, "exports.hidden");
  // Every submodel has the same ids for its own input and output, so the scenario of the targets tells them apart.
  const scenarios = new Set(nodes.filter(({ guid }) => targets.includes(guid)).map(({ flow }) => flow));
  for (const node of hidden) if (!agreed(node, "exports.hidden")) follow(nodes.filter(({ guid, flow }) => guid === node.guid && scenarios.has(flow)), node);

  const before = node => links.filter(([, target]) => nodes[target] === node).map(([source]) => nodes[source]);
  const visited = new Set();
  while (pending.length) {
    const node = pending.pop();
    if (visited.has(node)) continue;
    visited.add(node);

    const kind = node.vendor.replace(/^IBG|ComponentVendor$/g, "").toLowerCase();
    const type = typeOfVendor(node.vendor);
    if (exportType(type)) name(node, exportType(type));
    else if (agreed(node, "exports.hidden")) { /* its own work is agreed to; what stands before it is not */ }
    else if (node.body !== undefined) {
      const inside = nodes.filter(({ flow }) => flow === node.body);
      const outputs = inside.filter(({ vendor }) => vendor === "IBGModelOutputComponentVendor");
      // A loop, and a submodel without an output, run for what is inside.
      follow(type === "control.loop" || !outputs.length ? inside : outputs, node);
    } else if (kind === "modelinput") pending.push(...nodes.filter(({ body }) => body === node.flow).flatMap(before));
    else if (kind !== "modeloutput" && hides(type)) follow(nodes.filter(({ guid }) => guid === node.refers), node);
    pending.push(...before(node));
  }
  return [...named.values()].sort((a, b) => a.guid.localeCompare(b.guid));
}

/**
 * Runs in the Loginom window: every node of the open package with its links, submodel and loop bodies included, read from
 * the live model. Reads only; `failed` when anything is out of reach, because a partial package must not pass for a whole one.
 * A node says its kind by its vendor name: Loginom throws when asked about an interface its server does not know.
 */
export async function readPackageGraph({ documentId, workflowId, budgetMs }) {
  const bg = globalThis.bg, app = bg?.app, form = app?.Application?.FInstance?.FMainForm;
  const card = form?.Items?.Workspace?.getActiveTab(), connection = form?.FMapTree?.FServerConnection, session = connection?.Session;
  const isPackage = node => !!app?.PackageTreeNode && node instanceof app.PackageTreeNode;
  let pack = card?.Controller?.Node?.data?.node;
  for (let depth = 0; pack && !isPackage(pack) && depth < 32; depth++) pack = pack.ParentNode;
  // An upload leaves Files in front. The prepared package stays open behind it, and the step itself brings it back.
  if (!isPackage(pack)) pack = [...globalThis.__loginomDockPreparationV1?.receipts?.values() ?? []]
    .find(receipt => receipt.phase === 'verified' && receipt.workflowId === workflowId && receipt.tab?.isConnected)?.packageNode;
  const model = isPackage(pack) ? pack.Package : undefined;
  const deadline = Date.now() + budgetMs;
  const rpc = async read => {
    if (Date.now() >= deadline || !model?.$S || !session || globalThis.__loginomDockPreparationV1?.id !== documentId
      || form.Items.Workspace.getActiveTab() !== card || pack.Package !== model || form.FReconnecting === true
      || connection.Connected !== true || connection.Session !== session) throw Error('Package read lost its owner');
    return read();
  };
  if (!["IBGClassVendorInfo", "IBGModelGenericComponentEngine", "IBGLoopComponent", "IBGReferenceNodeComponentEngine"].every(name => bg?.[name]))
    return { failed: 'Loginom interfaces are not the expected ones' };
  const ask = (object, method, ...args) => rpc(() => object[method](...args));
  const nodes = [], links = [];
  let left = 4000, flows = 0;
  const each = async (collection, visit) => {
    const count = await ask(collection, 'get_Count');
    if (!Number.isSafeInteger(count) || count < 0 || (left -= count) < 0) throw Error('Package inventory outside bound');
    for (let start = 0; start < count; start += 16)
      await Promise.all(Array.from({ length: Math.min(count - start, 16) }, async (_, index) => visit(await ask(collection, 'getItem', start + index))));
  };
  const walk = async (workflow, depth) => {
    if (depth > 32) throw Error('Package depth outside bound');
    const flow = flows++, at = new Map();
    const visit = async native => {
      const [guid, label, name, vendor, component] = await Promise.all(['get_Guid', 'get_DisplayName', 'get_Name', 'get_Vendor', 'get_Component']
        .map(method => ask(native, method)));
      const node = { flow, guid, label: label || name || '', vendor: '' };
      at.set(guid, nodes.push(node) - 1);
      const [known, engine] = await Promise.all([vendor && ask(vendor, 'QueryInterface', bg.IBGClassVendorInfo), component && ask(component, 'get_Engine')]);
      const [title, generic, loop, reference] = await Promise.all([known && ask(known, 'get_Name'),
        ...['IBGModelGenericComponentEngine', 'IBGLoopComponent', 'IBGReferenceNodeComponentEngine'].map(kind => engine && ask(engine, 'QueryInterface', bg[kind]))]);
      node.vendor = title || '';
      const referred = reference && await ask(reference, 'get_ReferencedNode');
      if (referred) node.refers = await ask(referred, 'get_Guid');
      const body = generic || loop, inside = body && await ask(body, 'get_Model');
      if (generic && !inside) throw Error('Package submodel unavailable');
      if (inside) node.body = await walk(await ask(inside, 'get_WorkFlow'), depth + 1);
    };
    await each(await ask(workflow, 'get_Nodes'), visit);
    await each(await ask(workflow, 'get_ServiceNodes'), visit);
    const connect = async link => {
      const [source, target] = await Promise.all(['get_SourcePort', 'get_TargetPort'].map(async method =>
        ask(await ask(await ask(await ask(link, method), 'get_Parent'), 'get_ParentNode'), 'get_Guid')));
      // A reference is also linked to the node it stands for, in another scenario.
      if (!at.has(source) && nodes[at.get(target)]?.refers === source) return;
      if (!at.has(source) || !at.has(target)) throw Error('Package link leads outside its scenario');
      links.push([at.get(source), at.get(target)]);
    };
    await each(await ask(workflow, 'get_Links'), connect);
    await each(await ask(workflow, 'get_ServiceLinks'), connect);
    return flow;
  };
  let timer;
  try {
    const expired = new Promise(resolve => { timer = setTimeout(() => resolve({ failed: 'Package read timed out' }), budgetMs); });
    return await Promise.race([(async () => {
      await each(await ask(model, 'get_ModelUnits'), async item => walk(await ask(await ask(item, 'get_ModelUnit'), 'get_WorkFlow'), 0));
      return { nodes, links };
    })(), expired]);
  } catch (error) { return { failed: String(error?.message ?? error).slice(0, 200) }; } finally { clearTimeout(timer); }
}

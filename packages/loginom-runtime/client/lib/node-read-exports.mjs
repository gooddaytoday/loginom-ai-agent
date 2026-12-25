const bodies = new Set(["control.supernode", "control.loop"]);
// Node kinds this runtime does not set up arrive as their icon. These compute and touch nothing outside the scenario.
const quiet = new Set(["1cv8queryimport", "calctree", "classifierneuralnet", "clope", "datatoxml", "ddwimport", "em", "extractxml",
  "forecast", "importxml", "jointree", "regressionneuralnet", "sonn", "uniontree"].map(name => "bg-vendor-icon-" + name));

/**
 * What running `target` also runs: the exports the open workflow shows, and the nodes whose exports it cannot show.
 * `scope` says where those may be: inside the node, or anywhere in the package. A program or an SQL script acts outside
 * the scenario too, so it counts as an export.
 */
export function nodeReadExports(graph, target) {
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
  const exports = [], hidden = [];
  while (pending.length) {
    const guid = pending.pop();
    if (visited.has(guid)) continue;
    visited.add(guid);

    const node = nodes.get(guid);
    if (!node?.type) throw unavailable();
    if (node.type.startsWith("exports.")) exports.push(node);
    else if (/^bg-vendor-icon-(.*export|execcmd$|sqlscript$)/.test(node.type)) exports.push({ ...node, type: "exports.native" });
    else if (bodies.has(node.type)) hidden.push({ ...node, scope: "node" });
    // A submodel's input goes on in the workflow around it; a reference and «Выполнение узла» run a node somewhere else.
    else if (node.boundary_role === "input" ||
      !node.type.includes(".") && !quiet.has(node.type) && !/connection(reference)?$/.test(node.type)) hidden.push({ ...node, scope: "package" });

    for (const source of predecessors.get(guid) ?? []) pending.push(source);
  }
  const order = (a, b) => a.guid.localeCompare(b.guid);
  return { exports: exports.sort(order), hidden: hidden.sort(order) };
}

/**
 * The exports behind the hidden nodes. `found` holds every export of the open package and every node that runs another one
 * by reference, each with the nodes around it. Null means it could not be read: then the hidden node itself is named, so
 * that the person decides instead of the check failing.
 */
export function hiddenExports({ exports, hidden }, found) {
  const named = new Map(exports.map(node => [node.guid, node]));
  for (const { guid, label, scope } of hidden) {
    if (!found) named.set(guid, { guid, label, type: "exports.hidden" });
    else {
      const whole = scope === "package" || found.references.some(item => item.within.includes(guid));
      for (const item of found.exports)
        if ((whole || item.within.includes(guid)) && !named.has(item.guid))
          named.set(item.guid, { guid: item.guid, label: item.label, type: "exports.native" });
    }
  }
  return [...named.values()].sort((a, b) => a.guid.localeCompare(b.guid));
}

/**
 * Runs in the Loginom window: every export of the open package, submodel and loop bodies included, read from the live
 * model. Reads only; `failed` when anything is out of reach, because a partial list must not pass for a whole one.
 */
export async function readPackageExports({ documentId, budgetMs }) {
  const bg = globalThis.bg, app = bg?.app, form = app?.Application?.FInstance?.FMainForm;
  const card = form?.Items?.Workspace?.getActiveTab(), connection = form?.FMapTree?.FServerConnection, session = connection?.Session;
  let pack = card?.Controller?.Node?.data?.node;
  for (let depth = 0; pack && !(app?.PackageTreeNode && pack instanceof app.PackageTreeNode) && depth < 32; depth++) pack = pack.ParentNode;
  const model = app?.PackageTreeNode && pack instanceof app.PackageTreeNode ? pack.Package : undefined;
  const deadline = Date.now() + budgetMs;
  const rpc = async read => {
    if (Date.now() >= deadline || !model?.$S || !session || globalThis.__loginomDockPreparationV1?.id !== documentId
      || form.Items.Workspace.getActiveTab() !== card || pack.Package !== model || form.FReconnecting === true
      || connection.Connected !== true || connection.Session !== session) throw Error('Package export read lost its owner');
    return read();
  };
  // The export kinds of package-inspect.mjs: Loginom refuses to be asked about some others (IBGExportTableau).
  const kinds = ["IBGExportTextFile", "IBGExportExcelFile", "IBGDBExport", "IBGKafkaExport", "IBGExportXML", "IBGExportNative",
    "IBGExportFileModelComponentEngine", "IBGExportModelComponentEngine",
    "IBGExecCmdEngine", "IBGSQLScriptEngine"].map(name => bg?.[name]).filter(Boolean);
  if (!kinds.length || !["IBGModelGenericComponentEngine", "IBGLoopComponent", "IBGReferenceNodeComponentEngine", "IBGExecNodeComponent"]
    .every(name => bg[name])) return { failed: 'Loginom interfaces are not the expected ones' };
  const exports = [], references = [];
  let left = 1000;
  const each = async (collection, visit) => {
    const count = await rpc(() => collection.get_Count());
    if (!Number.isSafeInteger(count) || count < 0 || (left -= count) < 0) throw Error('Package export inventory outside bound');
    for (let start = 0; start < count; start += 8)
      await Promise.all(Array.from({ length: Math.min(count - start, 8) }, async (_, index) =>
        visit(await rpc(() => collection.getItem(start + index)))));
  };
  const walk = async (workflow, within) => {
    if (within.length > 32) throw Error('Package export depth outside bound');
    const visit = service => async node => {
      const component = await rpc(() => node.get_Component?.());
      const engine = component && await rpc(() => component.get_Engine());
      if (!engine) { if (service) return; throw Error('Package export engine unavailable'); }
      const guid = await rpc(() => node.get_Guid());
      if ((await Promise.all(kinds.map(kind => rpc(() => engine.QueryInterface(kind))))).some(Boolean))
        exports.push({ guid, within, label: await rpc(() => node.get_DisplayName()) || await rpc(() => node.get_Name()) || '' });
      if (await rpc(() => engine.QueryInterface(bg.IBGReferenceNodeComponentEngine)) || await rpc(() => component.QueryInterface(bg.IBGExecNodeComponent)))
        references.push({ guid, within });
      const generic = await rpc(() => engine.QueryInterface(bg.IBGModelGenericComponentEngine));
      const loop = !generic && await rpc(() => engine.QueryInterface(bg.IBGLoopComponent));
      const body = generic ? await rpc(() => generic.get_Model()) : loop ? await rpc(() => loop.get_Model?.()) : null;
      if (generic && !body) throw Error('Package export submodel unavailable');
      if (body) await walk(await rpc(() => body.get_WorkFlow()), [...within, guid]);
    };
    await each(await rpc(() => workflow.get_Nodes()), visit(false));
    await each(await rpc(() => workflow.get_ServiceNodes()), visit(true));
  };
  let timer;
  try {
    const expired = new Promise(resolve => { timer = setTimeout(() => resolve({ failed: 'Package export read timed out' }), budgetMs); });
    return await Promise.race([(async () => {
      await each(await rpc(() => model.get_ModelUnits()), async item =>
        walk(await rpc(async () => (await item.get_ModelUnit()).get_WorkFlow()), []));
      return { exports, references };
    })(), expired]);
  } catch (error) { return { failed: String(error?.message ?? error).slice(0, 200) }; } finally { clearTimeout(timer); }
}

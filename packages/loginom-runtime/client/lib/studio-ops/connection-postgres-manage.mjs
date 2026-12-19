import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import {
  makePostgresDatabaseConnectionCode, normalizePostgresGuid, POSTGRES_CONNECTION_ICON,
} from '../imports-database-postgres-connection.mjs';
import {readGraph} from '../node-target-browser.mjs';
import {NODE_TYPES} from '../node-contracts.mjs';
import {samePlacementGraph} from '../node-placement.mjs';
import {restLinkCapability} from '../rest-request.mjs';
import {readNodeTargetLinkValidation} from '../executor.mjs';

const key = 'connection.postgres.manage';
const args = {
  inspect_references: [],
  force_delete: ['connection_id', 'confirm_force_delete', 'cleanup_orphans'],
  replace_reference: ['connection_id', 'target_node_id'],
  batch_reset_labels: ['connection_ids'],
};
const id = STUDIO_ID_SCHEMA, guid = STUDIO_GUID_SCHEMA, bool = {type: 'boolean'};
const scope = {document_id: id, workflow_id: id, action: {enum: Object.keys(args)}};
const ids = {type: 'array', uniqueItems: true, items: id};
const label = {oneOf: [{type: 'string'}, {const: null}]};
const reference = studioObjectSchema({
  node_id: id, canvas_label: label, connection_id: {oneOf: [guid, {const: null}]}, orphaned: bool,
  module_label: label, card_active: bool, consumer_node_ids: ids,
  output_port: {enum: ['Output_Connection-0', 'Output_Undefined-0']},
});
const updated = studioObjectSchema({connection_id: guid, generated_title: {const: true}, label});
const resultFields = {
  inspect_references: ['references', 'unconnected_imports'],
  force_delete: ['deleted', 'connection_id', 'orphaned_references', 'removed_references', 'affected_consumers'],
  replace_reference: ['connection_id', 'target_node_id', 'old_reference_node_id', 'new_reference_node_id'],
  batch_reset_labels: ['single_toggle_disabled', 'updated_connections'],
};

export const connectionPostgresManageOp = {
  tool: {
    name: 'dock_connection_postgres_manage',
    description: 'Inspect PostgreSQL references, force-delete a module card, replace an import reference, or reset automatic labels for 2–200 cards. Use GUIDs and an explicitly prepared root scenario. Force deletion requires confirm_force_delete: true. No package save or secrets.',
    inputSchema: studioObjectSchema({
      operation_id: id, ...scope, connection_id: guid, target_node_id: id, cleanup_orphans: bool,
      confirm_force_delete: {const: true},
      connection_ids: {type: 'array', minItems: 2, maxItems: 200, uniqueItems: true, items: guid},
    }, ['operation_id', ...Object.keys(scope)]),
    annotations: {readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false},
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 75_000,
    output_schema: studioObjectSchema({
      ...scope, package_saved: {const: false}, references: {type: 'array', items: reference},
      unconnected_imports: ids, deleted: {const: true}, connection_id: guid,
      orphaned_references: ids, removed_references: ids, affected_consumers: ids,
      target_node_id: id, old_reference_node_id: id, new_reference_node_id: id,
      single_toggle_disabled: {const: true}, updated_connections: {type: 'array', items: updated},
    }, [...Object.keys(scope), 'package_saved']),
  },
  enabled: ({userProfile}) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const {operation_id, document_id, workflow_id, action, ...params} = request;
    if (!Object.hasOwn(args, action) || Object.keys(params).some(k => !args[action].includes(k)))
      throw Error('Unexpected PostgreSQL management arguments');
    if (args[action].filter(k => k !== 'cleanup_orphans').some(k => !Object.hasOwn(params, k))
      || action === 'force_delete' && (params.confirm_force_delete !== true
        || Object.hasOwn(params, 'cleanup_orphans') && typeof params.cleanup_orphans !== 'boolean'))
      throw Error('Required PostgreSQL arguments are missing or invalid (force_delete requires confirm_force_delete: true)');
    if (params.connection_id !== undefined) {
      params.connection_id = normalizePostgresGuid(params.connection_id);
      if (!params.connection_id) throw Error('Invalid PostgreSQL connection GUID');
    }
    if (action === 'replace_reference' && !new RegExp(id.pattern).test(params.target_node_id ?? ''))
      throw Error('Invalid import node ID');
    if (action === 'batch_reset_labels') {
      const list = Array.isArray(params.connection_ids) ? params.connection_ids.map(normalizePostgresGuid) : [];
      if (list.length < 2 || list.length > 200 || list.includes(null) || new Set(list).size !== list.length)
        throw Error('Expected 2–200 unique PostgreSQL connection GUIDs');
      params.connection_ids = list;
    }
    return prepareStudioScenario({operation_id, document_id, workflow_id, action, ...params}, context,
      {writable: action !== 'inspect_references', extraTask: {key}});
  },
  browserCode(task) {
    const code = makeStudioBrowserCode(runManage, task, openSurface, makeStudioReceipt, normalizePostgresGuid,
      POSTGRES_CONNECTION_ICON, readGraph, NODE_TYPES, compareGraph, samePlacementGraph,
      restLinkCapability, readNodeTargetLinkValidation, safeLabel);
    if (task.parameters.action !== 'replace_reference') return code;
    const place = makePostgresDatabaseConnectionCode({
      document_id: task.documentId, workflow_ref: task.workflowRef, origin: task.origin, build: task.build,
      deadline: task.deadline, connection: {connection_id: task.parameters.connection_id}, require_palette_guid: true,
    });
    return `((placeReference) => ${code})(${place})`;
  },
  validateReceipt({parameters: p}, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    const fields = [...Object.keys(scope), 'package_saved', ...resultFields[p.action]];
    if (fields.length !== Object.keys(o).length || fields.some(name => !Object.hasOwn(o, name))
      || o.action !== p.action || o.document_id !== p.document_id || o.workflow_id !== p.workflow_id
      || o.connection_id !== p.connection_id || o.target_node_id !== p.target_node_id
      || outcome.effect_possible !== (p.action !== 'inspect_references')
      || p.action === 'batch_reset_labels' && (o.updated_connections.length !== p.connection_ids.length
        || new Set(o.updated_connections.map(row => row.connection_id)).size !== p.connection_ids.length
        || o.updated_connections.some(row => !p.connection_ids.includes(row.connection_id))))
      throw Error('PostgreSQL management receipt differs from the admitted request');
  },
  redactForLog(outcome) {
    const {references, updated_connections, ...output} = outcome.output ?? {};
    if (references) output.references = references.map(({canvas_label, module_label, ...row}) => row);
    if (updated_connections) output.updated_connections = updated_connections.map(({label, ...row}) => row);
    return {...outcome, output};
  },
  uncertainCode: 'POSTGRES_MANAGE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation_id and the scenario before retrying a change.',
};

async function runManage(page, task, runtime, poll, _evaluate, surface, receipt, guid, icon, readGraph, types,
  compare, sameGraph, link, validateLink, safeLabel) {
  const {action, document_id, workflow_id, connection_id, target_node_id, cleanup_orphans} = task.parameters;
  const flow = task.workflowRef, graphTask = {request: {document_id, workflow_ref: flow}, origin: task.origin, build: task.build, types};
  const graphPrefix = flow.prefix + ';Graph;';
  const need = (condition, message) => {if (!condition) throw Error(message);};
  const equal = (before, after) => compare(before, after, sameGraph);
  let handle, changed = false, clean = false, cleanupUncertain = false, output, failure, ownedOverlay, restoring = false;
  const read = (phase, data) => handle.evaluate((dispatch, [phase, data]) => dispatch(phase, data), [phase, data]);
  const end = () => Math.min(Date.now() + 5000, task.deadline - (restoring ? 0 : 5000));
  const until = (label, fn) => poll(page, end(), fn, {label});
  const ready = where => until(where, () => read('ready', where));
  const graph = (accept = () => true) => until('ready graph', async () => {
    if (!await read('ready', 'workflow')) return null;
    const g = await readGraph(page, graphTask);
    return g.complete && g.interaction_ready && accept(g) ? g : null;
  });
  const click = async (phase, data, {method = 'click', effect = false, ...options} = {}) => {
    const deadline = end();
    const selector = await poll(page, deadline, () => read(phase, data), {label: phase});
    const control = page.locator(selector);
    await control[method]({...options, trial: true, timeout: Math.max(1, deadline - Date.now())});
    need(Date.now() < deadline && await read(phase, data) === selector, 'Studio control changed');
    if (effect) changed = true;
    await control[method]({...options, timeout: Math.max(1, deadline - Date.now())});
  };
  const tile = caption => click('tile', caption, {method: 'dblclick'});
  const restore = async () => {
    if (await read('where') === 'connections') {await click('crumb'); await ready('module');}
    if (await read('where') === 'module') await tile(flow.navigation_path.at(-1).label);
    await ready('workflow');
  };
  const rows = () => until('complete connection inventory', () => read('rows'));
  const byId = (cards, id) => cards.find(row => row.id === id);
  const liveEdges = g => (g.rest_connection_links ?? []).filter(e => e.input === 'connection:0' && e.output === 'connection:0');
  const connectionEdges = async g => {
    const edges = liveEdges(g);
    const orphanLinks = g.foreign_links.filter(tid => tid.startsWith(graphPrefix) && tid.includes('|Output_Undefined-0|'));
    if (!orphanLinks.length) return edges;
    const tids = await read('nodeTids', g.nodes.map(n => n.ref.node_id));
    const nodesByTid = new Map(g.nodes.map((node, i) => [tids[i], node]));
    for (const tid of orphanLinks) {
      const endpoints = /^([^|]+)\|Output_Undefined-0\|([^|]+)\|Input_Connection-0$/.exec(tid.slice(graphPrefix.length));
      if (!endpoints) continue;
      const source = nodesByTid.get(graphPrefix + endpoints[1]), target = nodesByTid.get(graphPrefix + endpoints[2]);
      if (source?.type === icon && target)
        edges.push({tid, source: source.ref.node_id, target: target.ref.node_id});
    }
    return edges;
  };
  const consumers = (edges, id) => [...new Set(edges.filter(e => e.source === id).map(e => e.target))];
  const incident = (edges, id) => edges.filter(e => e.source === id || e.target === id);
  const deletionTarget = (g, edges, node_id) => ({node_id,
    known: incident([...g.links, ...g.variable_links ?? [], ...edges], node_id).length});
  const references = (g, edges, cards, bindings) => g.nodes.filter(n => n.type === icon).map(n => {
    const node_id = n.ref.node_id, card = byId(cards, bindings[node_id]);
    need(!card || card.postgres, 'PostgreSQL reference points to an unexpected card type');
    return {node_id, canvas_label: cards.some(row => row.hiddenCanvas.includes(node_id)) ? null : safeLabel(n.label),
      module_label: card?.label ?? null,
      connection_id: card?.id ?? null, orphaned: !card, card_active: card?.status === 1,
      consumer_node_ids: consumers(edges, node_id),
      output_port: n.other_ports.includes('Output_Undefined-0') ? 'Output_Undefined-0' : 'Output_Connection-0'};
  });
  const remove = async (before, node_id) => {
    const edges = await connectionEdges(before);
    const target = deletionTarget(before, edges, node_id);
    if (!await read('selectedNode', target)) await click('graphNode', target);
    await until('single selected reference', () => read('selectedNode', target));
    need(equal(before, await graph()), 'Graph changed before reference deletion');
    ownedOverlay = 'node';
    const command = await until('single node delete control', () => read('deleteNode', target));
    if (command === 'keyboard') {
      need(await read('deleteNode', target) === command, 'Reference selection changed before Delete');
      await page.locator('[data-tid=' + JSON.stringify(flow.prefix + ';ModelForm;cmpDiagram') + ']').press('Delete',
        {timeout: Math.max(1, end() - Date.now())});
    } else await click('deleteNode', target);
    await click('dialog', {kind: 'node', target}, {effect: true});
    const after = await graph(g => g.nodes.every(n => n.ref.node_id !== node_id));
    const removeEdges = incident(edges, node_id).map(e => e.tid);
    need(compare(before, after, sameGraph, {remove: node_id, removeEdges}), 'Reference deletion changed an unexpected part of the graph');
    ownedOverlay = null;
    return after;
  };

  try {
    handle = await page.evaluateHandle(`(${surface})(${JSON.stringify(task)},${runtime},${guid},${JSON.stringify(icon)},${safeLabel})`);
    const before = await graph();
    const edges = action === 'batch_reset_labels' ? [] : await connectionEdges(before);
    const targets = before.nodes.filter(n => n.type === 'imports.database');
    const target = targets.find(n => n.ref.node_id === target_node_id);
    const occupied = async node => {
      const tid = await read('nodeTid', node.ref.node_id);
      need(tid?.startsWith(graphPrefix), 'Import input drawing unavailable');
      const suffix = '|' + tid.slice(graphPrefix.length) + '|Input_Connection-0';
      return before.foreign_links.filter(tid => tid.endsWith(suffix));
    };
    let old, free, bindings;
    if (action === 'inspect_references') {
      free = [];
      for (const node of targets)
        if (node.other_ports.includes('Input_Connection-0') && !(await occupied(node)).length) free.push(node.ref.node_id);
    }
    if (action === 'replace_reference') {
      need(target?.other_ports.includes('Input_Connection-0'), 'Target is not an import with a connection input');
      const incoming = edges.filter(e => e.target === target_node_id);
      const drawings = await occupied(target);
      need(incoming.length === 1 && drawings.length === 1 && drawings[0] === incoming[0].tid,
        'Expected one recognized PostgreSQL link on the import input');
      old = before.nodes.find(n => n.ref.node_id === incoming[0].source);
      need(old?.type === icon && !old.locked && consumers(edges, old.ref.node_id).length === 1,
        'Expected an unlocked PostgreSQL reference used only by the requested import');
    }
    const referenceNodes = before.nodes.filter(n => n.type === icon);
    const ids = referenceNodes.map(n => n.ref.node_id);
    if (action === 'inspect_references' || action === 'force_delete') bindings = await read('bindings', ids);
    if (action === 'inspect_references')
      await read('canvasLabels', referenceNodes.map(n => [n.ref.node_id, n.label]));
    if (cleanup_orphans)
      for (const id of ids.filter(id => bindings[id] === connection_id))
        need(await read('canRemove', deletionTarget(before, edges, id)), 'An affected reference is locked or has an unrecognized edge');

    await click('crumb'); await ready('module');
    await tile('Подключения'); await ready('connections');
    const cards = await rows(), card = byId(cards, connection_id);
    if (connection_id) need(card?.postgres, 'PostgreSQL card not found in the current module');
    if (action === 'inspect_references') output = {references: references(before, edges, cards, bindings), unconnected_imports: free};
    if (action === 'force_delete') {
      need(card.deletable, 'PostgreSQL card cannot be deleted');
      const affected = references(before, edges, cards, bindings).filter(ref => ref.connection_id === connection_id);
      const orphaned = affected.map(ref => ref.node_id);
      const orphanedLinks = new Set(liveEdges(before).filter(e => orphaned.includes(e.source)).map(e => e.tid));
      const expected = {...before,
        nodes: before.nodes.map(node => orphaned.includes(node.ref.node_id)
          ? {...node, other_ports: node.other_ports.map(port => port === 'Output_Connection-0' ? 'Output_Undefined-0' : port).sort()}
          : node),
        rest_connection_links: (before.rest_connection_links ?? []).filter(e => !orphanedLinks.has(e.tid)),
        foreign_links: before.foreign_links.map(tid => orphanedLinks.has(tid)
          ? tid.replace('|Output_Connection-0|', '|Output_Undefined-0|') : tid).sort()};
      await click('row', connection_id);
      ownedOverlay = 'card';
      await click('deleteCard', connection_id);
      await click('dialog', {kind: 'card', connection_id, title: card.title}, {effect: true});
      const after = await until('card removed and inventory ready', async () => {
        const current = await read('rows');
        return current && !byId(current, connection_id) ? current : null;
      });
      need(after.length === cards.length - 1 && after.every(row => byId(cards, row.id)), 'Unexpected module card removal');
      ownedOverlay = null;
      await restore();
      let current = await graph(g => equal(before, g) || equal(expected, g));
      const orphanBindings = await read('bindings', ids);
      need(orphaned.every(id => !orphanBindings[id] || orphanBindings[id] === connection_id), 'Affected reference identity changed');
      if (cleanup_orphans) for (const id of orphaned) current = await remove(current, id);
      output = {deleted: true, connection_id, orphaned_references: cleanup_orphans ? [] : orphaned,
        removed_references: cleanup_orphans ? orphaned : [],
        affected_consumers: [...new Set(affected.flatMap(ref => ref.consumer_node_ids))]};
    }
    if (action === 'replace_reference') {
      need(card.hasPath, 'PostgreSQL card address is empty or invalid');
      await restore();
      const current = await graph();
      need(equal(before, current), 'Scenario graph changed during card lookup');
      const old_reference_node_id = old.ref.node_id;
      const removed = await remove(current, old_reference_node_id);
      const added = await placeReference(page);
      cleanupUncertain = added.cleanup_complete !== true;
      need(added.verified && added.cleanup_complete, 'Replacement reference could not be placed');
      const new_reference_node_id = added.connection.reference_node_id, placed = await graph();
      need(new_reference_node_id !== old_reference_node_id && added.connection.connection_id === connection_id
        && placed.nodes.some(n => n.ref.node_id === new_reference_node_id && n.type === icon)
        && compare(placed, removed, sameGraph, {remove: new_reference_node_id, ignorePositions: true}),
      'Unexpected graph change during reference placement');
      const linked = await link(page, {document_id, workflow_ref: flow, deadline: end(), dom_epoch: placed.dom_epoch,
        connection: {reference_node_id: new_reference_node_id}, node: {node_id: target_node_id}}, validateLink);
      cleanupUncertain = linked.cleanup_complete !== true;
      need(linked.verified && linked.cleanup_complete, 'Replacement connection edge could not be verified');
      const final = await graph();
      const newEdge = liveEdges(final).find(e => e.source === new_reference_node_id && e.target === target_node_id);
      need(newEdge && compare(final, placed, sameGraph, {removeEdges: [newEdge.tid]}), 'Unexpected graph change when linking the replacement');
      output = {connection_id, target_node_id, old_reference_node_id, new_reference_node_id};
    }
    if (action === 'batch_reset_labels') {
      const {connection_ids} = task.parameters, selected = new Set(connection_ids);
      need(connection_ids.every(id => byId(cards, id)?.postgres), 'A requested PostgreSQL card was not found');
      for (const [i, id] of connection_ids.entries()) await click('row', id, {modifiers: i ? ['Control'] : []});
      await until('exact card selection', () => read('selection', connection_ids));
      ownedOverlay = 'menu';
      await click('row', connection_ids.at(-1), {button: 'right'});
      await click('batchMenu', connection_ids, {effect: true});
      const after = await until('generated labels for all selected cards', async () => {
        const current = await read('rows');
        return current && connection_ids.every(id => byId(current, id)?.generated === true) ? current : null;
      });
      ownedOverlay = null;
      need(after.length === cards.length && cards.every(old => {
        const current = byId(after, old.id);
        return current && (selected.has(old.id) || JSON.stringify(current) === JSON.stringify(old));
      }) && await read('unchangedNeighbors', connection_ids), 'A non-selected module card changed');
      output = {single_toggle_disabled: true, updated_connections: connection_ids.map(id => {
        const row = byId(after, id);
        return {connection_id: id, generated_title: true, label: row.label};
      })};
    }
    await restore();
    if (action === 'inspect_references') need(equal(before, await graph()), 'Graph changed during inspection');
    clean = true;
  } catch {
    failure = 'POSTGRES_MANAGE_UNCONFIRMED';
    if (handle) try {
      restoring = true;
      if (ownedOverlay && await read('dismiss', ownedOverlay)) await click('dismiss', ownedOverlay);
      await restore();
      clean = !cleanupUncertain;
    } catch {}
  } finally {await handle?.dispose().catch(() => {});}
  return receipt(task, {actionKey: task.key,
    status: !clean || failure && changed ? 'AMBIGUOUS' : failure ? 'NOT_APPLIED' : 'SUCCEEDED',
    output: failure ? {} : {document_id, workflow_id, action, ...output},
    effectPossible: changed, cleanupComplete: clean, code: failure});
}

function compareGraph(before, after, sameGraph, {remove, removeEdges = [], ignorePositions} = {}) {
  const keep = e => e.source !== remove && e.target !== remove && !removeEdges.includes(e.tid);
  const project = (g, filter) => {
    const connections = g.rest_connection_links ?? [];
    const nodes = filter && remove ? g.nodes.filter(n => n.ref.node_id !== remove) : g.nodes;
    return {...g, dom_epoch: null, nodes: ignorePositions ? nodes.map(({position, ...n}) => n) : nodes,
      links: filter ? g.links.filter(keep) : g.links,
      variable_links: (g.variable_links ?? []).filter(e => !filter || keep(e)),
      rest_connection_links: connections.filter(e => !filter || keep(e))
        .map(e => JSON.stringify([e.source, e.output, e.target, e.input])).sort(),
      foreign_links: g.foreign_links.filter(tid => (!filter || !removeEdges.includes(tid)) && !connections.some(e => e.tid === tid))};
  };
  return sameGraph(project(before, true), project(after, false));
}

function safeLabel(label) {
  if (typeof label !== 'string' || label.length > 5000
    || /:\/\/|[^\s:@]+:[^\s:@]+@|^\s*(?:[/\\]|[a-z]:[/\\]|www\.)|[\p{Cc}]/iu.test(label)
    || /(?:[\w.-]+:\d+|(?:\d{1,3}\.){3}\d{1,3}|(?:[\w-]+\.)+[a-z]{2,}\b)/iu.test(label)
    || /(?:password|passwd|pwd|token|secret|(?:api|access|private)[_-]?key|authorization|пароль|токен|секрет|ключ)\s*[:=]|bearer\s+\S/iu.test(label)) return null;
  return label;
}

function openSurface(task, runtime, guid, icon, safeLabel) {
  const ui = runtime(task), ext = bg.ext;
  const writable = task.parameters.action !== 'inspect_references';
  const session = ui.requireSession({writable});
  const {workflow, pkg, prep, prepare, main, conn, card, prefix, app, owner, tab} = session;
  const module = workflow?.ParentNode, connections = module?.FConnectionsNode, packageFile = pkg.PackageFileName;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg
    && session.model?.FDiagram && session.model.FDiagram.FIsSubmodel !== true, 'A prepared root scenario is required');
  const tid = el => el?.getAttribute('data-tid');
  const selector = el => {
    if (!ui.visible(el) || el.disabled || ui.native(el)?.disabled
      || el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return null;
    if (el.id) return '[id=' + JSON.stringify(el.id) + ']:visible';
    return tid(el) && ui.exact(tid(el)).length === 1 ? '[data-tid=' + JSON.stringify(tid(el)) + ']:visible' : null;
  };
  const msgbox = /^msgbox(?:-\d+)?$/;
  const menuPattern = /^mn(?:-\d+)?$/;
  const child = (root, suffix) => root && ui.one(ui.all('[data-tid]', root).filter(el => tid(el).endsWith(';' + suffix)));
  const cardId = async data => guid(await data?.Guid) ?? guid(await data?.FConnectionNode?.Guid);
  const guard = () => {
    const controller = card.Controller, active = controller?.Node?.data?.node;
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname
      && bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep
      && prep.document === document && prep.receipts.get(task.sourceOperation) === prepare && prepare.packageNode === pkg
      && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
      && main.Items.Workspace.getActiveTab() === card && card.tab?.el?.dom === tab && ui.visible(tab)
      && tab.classList.contains('x-tab-active') && [workflow, module, connections].includes(active)
      && pkg.PackageFileName === packageFile && (!writable || pkg.ReadOnly === false) && main.FReconnecting !== true
      && main.FMapTree.FServerConnection === conn && conn.Connected === true && conn.UserName === task.account
      && conn.Session === owner.nativeSession && conn.FRemoteSession === owner.remote && conn.FSession === owner.local,
    'The original Studio session is unavailable');
    return [active === workflow ? 'workflow' : active === module ? 'module' : 'connections', controller.FController];
  };
  let canvasLabels = [], initialCards;
  const fullInventory = async view => {
    const store = view.Store, source = ext.GetStoreSource(store);
    const complete = () => {
      const range = source?.getRange?.();
      return Array.isArray(range) && range.length === source.getCount?.() && !(source.getTotalCount?.() > range.length)
        && !source.isLoading?.() && !source.isBufferedStore && !source.getRemoteFilter?.() && !source.getProxy?.()?.enablePaging
        && !store.isLoading?.() && !store.isBufferedStore && !store.getRemoteFilter?.() && !store.getProxy?.()?.enablePaging ? range : null;
    };
    const range = complete();
    if (!range) return null;
    const records = [...range];
    const rows = await Promise.all(records.map(async record => {
      const {Data, Guid, Group, IconCls, Title, GeneratedTitle, ConnectionPath, ConnectionStatus, Deletable} = record.data;
      const id = await cardId(Data) ?? guid(await Guid);
      ui.need(id && typeof Title === 'string' && typeof ConnectionPath === 'string', 'Module card data unavailable');
      const postgres = Group === 'PostgreSQL' && IconCls === icon;
      ui.need(!postgres || [0, 1, 2, 3].includes(ConnectionStatus), 'PostgreSQL card status unavailable');
      const path = ConnectionPath.trim();
      const addressLike = path !== '' && (GeneratedTitle === true || Title.toLowerCase().includes(path.toLowerCase()));
      const hiddenCanvas = path ? canvasLabels.filter(([, label]) => label.toLowerCase().includes(path.toLowerCase())
        || addressLike && label === Title).map(([id]) => id) : [];
      return {id, record, path, title: Title, label: addressLike ? null : safeLabel(Title), hiddenCanvas,
        hasPath: path !== '' && ConnectionPath.length <= 2048 && !/[@;=\/\\\p{Cc}]/u.test(ConnectionPath),
        postgres, status: ConnectionStatus, generated: GeneratedTitle, deletable: Deletable};
    }));
    const current = complete();
    return guard()[1] === view && ext.GetStoreSource(view.Store) === source && current?.length === records.length
      && records.every((record, i) => record === current[i]) && new Set(rows.map(row => row.id)).size === rows.length ? rows : null;
  };
  const nodeBinding = async node => {
    const direct = guid(await node.FReferenceGuid) ?? guid(await node.FConnectionNode?.Guid);
    if (direct) return direct;
    const data = await node.GetData?.() ?? node.data;
    const stored = guid(await data?.FReferenceGuid) ?? guid(await data?.FConnectionNode?.Guid);
    if (stored) return stored;
    if (node.FConnectionNode === null || data?.FConnectionNode === null) return null;
    const source = await (data?.SourceNode ?? node.SourceNode);
    const id = guid(source) ?? await cardId(source);
    if (id) return id;
    const component = await data?.Component;
    if (component && bg.IBGReferenceNodeComponent && typeof globalThis.safeCast === 'function') {
      const reference = await globalThis.safeCast(component, bg.IBGReferenceNodeComponent);
      const engine = await reference?.Engine;
      if (engine && 'ReferencedNode' in engine) {
        const referenced = await engine.ReferencedNode;
        if (referenced == null) return null;
        const id = guid(referenced) ?? await cardId(referenced);
        if (id) return id;
      }
    }
    throw Error('PostgreSQL reference identity unavailable');
  };

  return async (phase, value) => {
    const [where, view] = guard();
    const root = view?.FView?.el?.dom, overlay = ui.classifyOverlays();
    if (phase === 'where') return where;
    const diagram = where === 'workflow' ? view?.FDiagram : null;
    const graph = diagram?.FmxGraph;
    const findNode = id => ui.one(diagram?.FNodes?.FCollection?.filter(n => n.FGuid === id) ?? []);
    const drawing = node => node && graph?.view.getState(node.FCell)?.shape?.node;
    const canRemove = ({node_id, known}) => {
      const node = findNode(node_id);
      if (node?.FIconCls !== icon || node.FLocked) return null;
      const ports = (node.FPorts ?? []).flatMap(list => list.FCollection ?? []);
      const edges = new Set([...(node.FCell.edges ?? []), ...ports.flatMap(port => port.FCell?.edges ?? [])]);
      return edges.size === known ? node : null;
    };
    const selectedNode = target => {
      const node = canRemove(target), cells = graph?.getSelectionCells();
      return node && cells?.length === 1 && cells[0] === node.FCell && cells[0].edge !== true;
    };
    const selection = rows => {
      const selected = ext.GetSelectedGridRecords(view.ListView);
      return selected?.length === rows.length && rows.every(row => selected.includes(row.record));
    };
    const dialog = ui.one(overlay.dialogs);
    const menu = ui.one(overlay.menus);
    const maskedRoot = root?.closest('.bg-mask-message:not(.x-mask):not(.x-mask-msg)') ?? root;
    const hasMsgbox = dialog && (msgbox.test(tid(dialog) ?? '')
      || ui.all('[data-tid]', dialog).some(el => /^msgbox(?:-\d+)?;tlb(?:;|$)/.test(tid(el))));
    const box = hasMsgbox && !ui.classifyOverlays({ownedWizard: maskedRoot, expectedModal: dialog}).hasBlockingOverlay
      ? ui.native(dialog) : null;
    const menuReady = menu && menuPattern.test(tid(menu)) && !overlay.dialogs.length && !overlay.blockingMasks.length;
    const boxButton = name => dialog && selector(ui.one(ui.all('[data-tid]', dialog)
      .filter(el => new RegExp('^msgbox(?:-\\d+)?;tlb;' + name + '$').test(tid(el)))));
    const text = box ? ui.text(child(dialog, 'cnt;cnt;cmp') ?? child(dialog, 'cnt;cnt')) : '';
    const boxTitle = box?.cfg?.title ?? box?.title ?? box?.getTitle?.();
    if (phase === 'dismiss') {
      if ((value === 'card' && where === 'connections' && boxTitle === 'Удаление подключения')
        || (value === 'node' && where === 'workflow' && text === 'Удалить выделенный узел?'))
        return boxButton('no') ?? boxButton('cancel');
      if (value === 'menu' && where === 'connections' && menuReady && child(menu, 'mniAutogenerateSelectedTitles')) ui.native(menu)?.hide?.();
      return null;
    }
    if (phase === 'dialog') {
      if (!box) return null;
      if (value.kind === 'node' && text === 'Удалить выделенный узел?' && selectedNode(value.target)) return boxButton('yes');
      if (value.kind !== 'card' || where !== 'connections' || boxTitle !== 'Удаление подключения') return null;
      const records = ext.GetSelectedGridRecords(view.ListView), row = records?.[0]?.data;
      const id = row && (await cardId(row.Data) ?? guid(await row.Guid));
      const message = box?.cfg?.message ?? box?.cfg?.msg ?? text;
      const yes = ui.one(ui.all('[data-tid]', dialog).filter(el => /^msgbox(?:-\d+)?;tlb;yes$/.test(tid(el))));
      return records?.length === 1 && id === value.connection_id && row.Deletable === true && row.Title === value.title
        && row.Group === 'PostgreSQL' && row.IconCls === icon && message === 'Действительно удалить подключение ' + row.Title + '?'
        && ui.text(yes) === 'Удалить' ? selector(yes) : null;
    }
    const listReady = where === 'connections' && view?.constructor?.name === 'ConnectionsViewWizard' && ui.visible(root);
    if (phase === 'batchMenu') {
      if (!menuReady || !listReady) return null;
      const rows = await fullInventory(view);
      const wanted = value.map(id => rows?.find(row => row.id === id && row.postgres));
      const toggle = child(menu, 'btnToggleGenerateTitleMode'), batch = child(menu, 'mniAutogenerateSelectedTitles');
      return wanted.every(Boolean) && selection(wanted) && toggle?.closest('.x-menu-item-disabled')
        && ui.text(batch) === 'Сгенерировать автоматические метки' ? selector(batch) : null;
    }
    if (overlay.hasBlockingOverlay) return null;
    if (phase === 'ready') return where === value && ui.visible(root) && (where !== 'connections' || listReady);
    if (phase === 'crumb') return selector(ui.one(ui.exact(task.workflowRef.navigation_path.at(-2)?.tid)));
    if (phase === 'tile') return where === 'module' && root && selector(ui.one(ui.all('[data-tid]', root)
      .filter(el => tid(el).includes(';ListView;headercontainer;title_') && ui.text(el) === value)));
    if (phase === 'nodeTid') return tid(drawing(findNode(value)));
    if (phase === 'nodeTids') return value.map(id => tid(drawing(findNode(id))));
    if (phase === 'canvasLabels') {canvasLabels = value; return true;}
    if (phase === 'bindings') {
      const nodes = value.map(findNode);
      ui.need(nodes.every(node => node?.FIconCls === icon), 'PostgreSQL reference nodes changed');
      const bindings = await Promise.all(nodes.map(nodeBinding));
      ui.need(guard()[1] === view && value.every((id, i) => findNode(id) === nodes[i]), 'Reference inventory changed');
      return Object.fromEntries(value.map((id, i) => [id, bindings[i]]));
    }
    if (phase === 'canRemove') return Boolean(canRemove(value));
    if (phase === 'selectedNode') return selectedNode(value);
    if (phase === 'graphNode') {
      const element = drawing(canRemove(value));
      return graph?.container.contains(element) ? selector(element) : null;
    }
    if (phase === 'deleteNode') {
      if (!selectedNode(value)) return null;
      const button = ui.one(ui.exact(prefix + ';ModelForm;btnRemoveSelected'));
      const visible = selector(button);
      if (visible) return visible;
      const canvas = graph?.container;
      const controls = document.querySelectorAll('[data-tid=' + JSON.stringify(prefix + ';ModelForm;btnRemoveSelected') + ']');
      const [hidden] = controls;
      return controls.length === 1 && hidden.matches('a.x-btn.x-toolbar-item')
        && !hidden.matches('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]')
        && hidden.getAttribute('data-qtip') === 'Удалить выбранное... (Delete)'
        && hidden.parentElement?.closest('[data-tid]')?.getAttribute('data-tid') === prefix + ';ModelForm;tlbModel'
        && document.activeElement === canvas ? 'keyboard' : null;
    }
    if (!listReady) return null;
    const rows = await fullInventory(view);
    if (!rows) return null;
    if (phase === 'rows') {
      initialCards ??= rows;
      return rows.map(({record, path, ...row}) => row);
    }
    if (phase === 'unchangedNeighbors') {
      const byId = new Map(rows.map(row => [row.id, row]));
      return initialCards.every(old => value.includes(old.id) || byId.get(old.id)?.path === old.path);
    }
    if (phase === 'selection') {
      const wanted = value.map(id => rows.find(row => row.id === id && row.postgres));
      return wanted.every(Boolean) && selection(wanted);
    }
    const target = rows.find(row => row.id === value && row.postgres);
    if (!target) return null;
    if (phase === 'deleteCard') return target.deletable && selection([target])
      && selector(ui.one(ui.exact(prefix + ';ConnectionsViewWizard;tbrActions;btnDeleteConnection', root)));
    const render = view.ListView.getView?.() ?? view.ListView;
    const element = render.getNode(target.record);
    return phase === 'row' && element && root.contains(element) ? selector(element) : null;
  };
}

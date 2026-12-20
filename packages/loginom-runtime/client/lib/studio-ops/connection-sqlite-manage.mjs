import {
  STUDIO_ID_SCHEMA, STUDIO_GUID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode,
} from './shared-browser.mjs';
import { openSqliteManagement } from './connection-sqlite-manage-browser.mjs';

const key = 'connection.sqlite.manage';
const id = STUDIO_ID_SCHEMA;
const guid = STUDIO_GUID_SCHEMA;
const bool = { type: 'boolean' };
const text = { type: 'string' };
const nullable = { oneOf: [text, { const: null }] };
const array = items => ({ type: 'array', items });
const modes = ['file', 'memory', 'empty', 'unknown'];
const access = ['private', 'protected', 'internal', 'public'];
const out = { enum: ['Output_Connection-0', 'Output_Undefined-0'] };
const consumer = { node_id: id, node_type: { enum: ['imports.database', 'exports.database'] }, label: nullable };
const card = { connection_id: guid, label: nullable, label_redacted: { const: true }, database: nullable,
  database_redacted: { const: true }, database_basename: nullable,
  mode_hint: { enum: modes }, generated_title: bool, active: bool, deletable: bool, access_modifier: { enum: access },
  status: { enum: ['untested', 'active', 'inactive', 'error', 'unknown'] } };
const reference = studioObjectSchema({
  node_id: id, canvas_label: nullable, connection_id: nullable, orphaned: bool, module_label: nullable,
  label_redacted: { const: true },
  card_active: bool, output_port: out, consumers: array(studioObjectSchema({
    ...consumer, input_port: { const: 'Input_Connection-0' }, link_tid: text,
    other_input_links_count: { type: 'integer', minimum: 0 },
  })),
}, ['node_id', 'canvas_label', 'connection_id', 'orphaned', 'module_label', 'card_active', 'output_port', 'consumers']);
const args = {
  list_cards: { query: { type: 'string', minLength: 1, maxLength: 512 }, scope: { enum: ['everywhere', 'label', 'path'] } },
  inspect_references: { inspect_node_id: id, include_properties: bool },
  force_delete: { connection_id: guid, confirm_action: { enum: ['delete', 'cancel'] },
    confirm_force_delete: bool, cleanup_orphans: bool },
  link_reference: { target_node_id: id, connection_id: guid, source_node_id: id },
  replace_reference: { target_node_id: id, connection_id: guid, replacement_node_id: id, remove_old_reference: bool },
};
const scope = { document_id: id, workflow_id: id, action: { enum: Object.keys(args) } };
const outputs = {
  list_cards: ['connections'],
  inspect_references: ['references', 'unconnected_consumers', 'properties'],
  force_delete: ['connection_id', 'deleted', 'cancelled', 'remaining_active_sqlite_ids', 'orphaned_references', 'removed_references'],
  link_reference: ['source_node_id', 'target_node_id', 'link_tid'],
  replace_reference: ['source_node_id', 'target_node_id', 'link_tid', 'previous_link_tid', 'removed_references'],
};
function normalizeGuid(value) {
  const match = typeof value === 'string' && /^(\{?)([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(\}?)$/i.exec(value);
  return match && Boolean(match[1]) === Boolean(match[3]) ? match[2].toLowerCase() : null;
}
function sensitive(value) {
  return /:\/\/|[^\s:@]+:[^\s:@]+@|[\p{Cc}<>]|(?:^|\W)(?:password|passwd|pwd|token|secret|(?:api|access|private)[_-]?key|auth(?:orization)?|login|user(?:name)?|пароль|логин|токен|секрет|ключ)\s*[:=]|(?:^|\s)bearer\s+\S/iu.test(value);
}
export const connectionSqliteManageOp = {
  tool: {
    name: 'dock_connection_sqlite_manage',
    description: 'For SQLite-only inventory, always use action "list_cards", including unfiltered lists. Use dock_connection_manage(list) for mixed-provider inventory. Inspect import/export links with inspect_references. inspect_node_id supports SQLite references and connected imports only. Cancel or confirm force_delete of one SQLite GUID, or link/replace a database consumer connection. Use only a safe search fragment. Mutations require a writable package and never save. For delete pass confirm_force_delete: true.',
    inputSchema: studioObjectSchema({ operation_id: id, ...scope, ...Object.assign({}, ...Object.values(args)) },
      ['operation_id', ...Object.keys(scope)]),
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
  },
  action: {
    action_key: key, revision: '1', capability: key, timeout_ms: 55_000,
    output_schema: studioObjectSchema({
      ...scope, package_saved: { const: false },
      connections: { type: 'array', maxItems: 200, items: studioObjectSchema(card,
        Object.keys(card).filter(k => !['label_redacted', 'database_redacted', 'database_basename'].includes(k))) },
      references: array(reference), unconnected_consumers: array(studioObjectSchema(consumer)),
      properties: array(studioObjectSchema({ node_id: id, locale: nullable, binary_unique_string_comparison: { oneOf: [bool, { const: null }] },
        values: array(studioObjectSchema({ name: text, value: nullable })) }, ['node_id'])),
      connection_id: guid, deleted: bool, cancelled: bool, remaining_active_sqlite_ids: array(guid),
      orphaned_references: array(id), removed_references: array(id),
      source_node_id: id, target_node_id: id, link_tid: text, previous_link_tid: text,
    }, [...Object.keys(scope), 'package_saved']),
  },
  enabled: ({ userProfile }) => userProfile,
  connectionGuard: 'in-receipt',
  prepare(request, context) {
    const { document_id, workflow_id, operation_id, action, ...params } = request;
    if (!Object.hasOwn(args, action) || Object.entries(params).some(([field, value]) => {
      const schema = args[action][field];
      return !Object.hasOwn(args[action], field) || schema.enum && !schema.enum.includes(value)
        || schema.type && typeof value !== schema.type || schema.pattern && !new RegExp(schema.pattern).test(value);
    })) throw Error('Supply only valid arguments for the selected SQLite action');
    const connection_id = normalizeGuid(params.connection_id);
    if (params.connection_id !== undefined && !connection_id) throw Error('Invalid SQLite connection GUID');
    if (action === 'force_delete' && (!connection_id || (params.confirm_action === 'cancel'
      ? params.cleanup_orphans !== undefined || params.confirm_force_delete !== undefined
      : params.confirm_force_delete !== true))) throw Error('SQLite force-delete requires a GUID and explicit confirmation');
    if (action === 'link_reference' || action === 'replace_reference') {
      const source = params.source_node_id ?? params.replacement_node_id;
      if (!params.target_node_id || Number(Boolean(source)) + Number(Boolean(connection_id)) !== 1)
        throw Error('Supply a database target and exactly one SQLite source');
    }
    if (params.query !== undefined && (!params.query.trim() || sensitive(params.query) || params.query.length > 512))
      throw Error('Use a safe nonblank SQLite search fragment');
    const writable = !['list_cards', 'inspect_references'].includes(action);
    const readOnly = context.studioWorkspace.metadata.workspacePreparation?.state?.package_ref?.read_only;
    if (typeof readOnly !== 'boolean') throw Error('Studio package access could not be verified');
    const prepared = prepareStudioScenario(request, context, { writable, extraTask: { writable, readOnly } });
    if (connection_id) prepared.browserTask.parameters.connection_id = connection_id;
    const { query, ...parameters } = prepared.parameters;
    return { ...prepared, parameters };
  },
  browserCode(task) {
    return makeStudioBrowserCode(runSqliteManagement, task, openSqliteManagement, makeStudioReceipt, normalizeGuid, sensitive, access);
  },
  validateReceipt({ parameters: p }, outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const o = outcome.output;
    const required = outputs[p.action].filter(field => field !== 'properties');
    const mutates = p.action === 'force_delete' ? p.confirm_action !== 'cancel' : Boolean(p.target_node_id);
    if (o.document_id !== p.document_id || o.workflow_id !== p.workflow_id || o.action !== p.action || o.package_saved !== false
      || outcome.effect_possible !== mutates || outcome.cleanup_complete !== true
      || required.some(field => !Object.hasOwn(o, field))
      || Object.keys(o).some(field => !Object.hasOwn(scope, field) && field !== 'package_saved' && !outputs[p.action].includes(field))
      || (p.action === 'force_delete' && (o.connection_id !== normalizeGuid(p.connection_id) || o.deleted !== mutates || o.cancelled === mutates))
      || (o.cancelled === true && (o.removed_references.length !== 0 || o.orphaned_references.length !== 0))
      || (p.action === 'inspect_references' && p.inspect_node_id && (
        o.properties?.length !== 1 || o.properties[0].node_id !== p.inspect_node_id
        || !(o.properties[0].values?.length || (Object.hasOwn(o.properties[0], 'locale')
          && typeof o.properties[0].binary_unique_string_comparison === 'boolean'))))
      || (p.target_node_id && o.target_node_id !== p.target_node_id)
      || ((p.source_node_id ?? p.replacement_node_id) && o.source_node_id !== (p.source_node_id ?? p.replacement_node_id)))
      throw Error('SQLite management result differs from the admitted request');
  },
  redactForLog(record) {
    if (!record.output) return record;
    const { connections, references, unconnected_consumers, properties, link_tid, previous_link_tid, ...output } = record.output;
    return { ...record, output };
  },
  uncertainCode: 'SQLITE_MANAGE_UNCONFIRMED',
  inspectInstruction: 'Inspect the original operation and prepared scenario before retrying or saving.',
};
async function runSqliteManagement(page, task, runtime, poll, _evaluate, open, receipt, guid, sensitive, access) {
  const p = task.parameters;
  let handle, changed = false, clean = true, inspectorPending = false, stage = 'prepare';
  let referenceCleanupComplete = true, dragCleanupComplete = true, cancellationPending = false;
  const need = condition => { if (!condition) throw Error('SQLite management state changed'); };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const read = (phase, value) => handle.evaluate((dispatch, [phase, value]) => dispatch(phase, value), [phase, value]);
  const wait = fn => poll(page, Math.min(task.deadline, Date.now() + 4600), fn);
  const ready = phase => wait(() => read(phase));
  const click = async (phase, value, method = 'click', effect = false, options = {}, deadline = task.deadline) => {
    const selector = await poll(page, Math.min(deadline, Date.now() + 4600), () => read(phase, value));
    const control = page.locator(selector);
    await control[method]({ ...options, trial: true, timeout: Math.max(1, Math.min(3500, deadline - Date.now())) });
    need(await read(phase, value) === selector && Date.now() < deadline);
    if (effect) changed = true;
    await control[method]({ ...options, timeout: Math.min(3500, deadline - Date.now()) });
  };
  const restorePalette = async () => {
    const deadline = Math.min(Date.now() + 2500, task.deadline + 2500);
    try {
      if (await read('paletteMenuOpen')) await page.keyboard.press('Escape');
      const restored = await poll(page, deadline, () => read('paletteRestore'));
      if (restored !== true) {
        await click('paletteRestore', undefined, 'click', false, {}, deadline);
        await poll(page, deadline, async () => await read('paletteRestore') === true);
      }
    } finally {
      await read('paletteRelease');
    }
    referenceCleanupComplete = true;
  };
  const restoreInspector = async () => {
    if (!inspectorPending) return;
    if (await read('inspectorNeedsToggle')) await click('inspectorToggle');
    await ready('restoreGraphSelection');
    inspectorPending = false;
  };
  const restore = async () => {
    if (await read('where') === 'list') {
      if (await read('cardConfirm', 'no')) await click('cardConfirm', 'no');
      await click('module');
      await wait(async () => await read('where') === 'module');
    }
    if (await read('where') === 'module') await click('tile', 'scenario', 'dblclick');
    await ready('scenario');
    clean = !inspectorPending;
  };
  const inventory = async () => {
    clean = false;
    await click('module');
    await click('tile', 'list', 'dblclick');
    return ready('inventory');
  };
  const remove = async (kind, id, expected) => {
    stage = 'remove_' + kind;
    need(await read('selectRemoval', { kind, id, expected }));
    await click('remove', { kind, id });
    await click('graphConfirm', { kind, id, answer: 'yes' }, 'click', true);
  };
  const graphAfter = (before, after, nodes, links, orphanedIds = []) => {
    const byId = new Map(before.nodes.map(n => [n.node_id, n]));
    return same(after.nodes.map(n => n.node_id), nodes) && same(after.links, links) && after.nodes.every(n => {
      const old = byId.get(n.node_id);
      if (!old) return true;
      if (n.icon !== old.icon) return false;
      if (!old.sqlite) return true;
      if (orphanedIds.includes(n.node_id)) {
        return n.orphaned === true && ['Output_Connection-0', 'Output_Undefined-0'].includes(n.port)
          && (n.connection_id === null || n.connection_id === old.connection_id);
      }
      return n.connection_id === old.connection_id && n.orphaned === old.orphaned && n.port === old.port;
    });
  };
  const outcome = (status, data, code, message = code ? `SQLite management could not be verified [stage=${stage}]` : null) => receipt(task, { actionKey: 'connection.sqlite.manage', status,
    output: data ? { document_id: p.document_id, workflow_id: p.workflow_id, action: p.action, ...data } : undefined,
    effectPossible: changed, cleanupComplete: clean, code, message });
  try {
    handle = await page.evaluateHandle(`(${open})(${JSON.stringify(task)},${runtime},${guid},${sensitive},${JSON.stringify(access)})`);
    await ready('scenario');
    stage = 'inventory';
    const before = p.action === 'list_cards' ? null : await ready('graph');
    if (p.action === 'inspect_references') inspectorPending = await ready('captureInspector');
    const cards = await inventory();
    const card = cards.find(c => c.connection_id === p.connection_id);
    if (p.action === 'list_cards') {
      await restore();
      const query = p.query?.trim().toLowerCase();
      const connections = cards.filter(c => !query || (p.scope !== 'path' && c.label?.toLowerCase().includes(query))
        || (p.scope !== 'label' && (c.database ?? c.database_basename)?.toLowerCase().includes(query)));
      return outcome('SUCCEEDED', { connections });
    }
    const refs = graph => graph.nodes.filter(n => n.sqlite).map(n => {
      const card = cards.find(c => c.connection_id === n.connection_id);
      const consumerLinks = graph.links.filter(l => l.source === n.node_id && l.input === 'Input_Connection-0');
      return { node_id: n.node_id, canvas_label: n.label, connection_id: n.connection_id, orphaned: n.orphaned,
        module_label: n.module_label, ...(n.label_redacted ? { label_redacted: true } : {}),
        card_active: card?.active ?? n.card_active, output_port: n.port,
        consumers: consumerLinks.flatMap(l => {
          const consumer = graph.nodes.find(n => n.node_id === l.target)?.consumer;
          return consumer ? [{ ...consumer, input_port: l.input, link_tid: l.tid,
            other_input_links_count: graph.links.filter(e => e.target === l.target && e.id !== l.id).length }] : [];
        }) };
    });
    if (p.action === 'force_delete') {
      stage = 'delete_card';
      need(card?.deletable === true);
      const targets = before.nodes.filter(n => n.sqlite && n.connection_id === card.connection_id && !n.orphaned)
        .map(n => n.node_id);
      if (p.cleanup_orphans) need(before.nodes.every(n => !targets.includes(n.node_id) || !n.locked));
      await ready('captureCard');
      await click('cardRow');
      await click('deleteCard');
      const cancel = p.confirm_action === 'cancel';
      cancellationPending = cancel;
      await click('cardConfirm', cancel ? 'no' : 'yes', 'click', !cancel);
      if (cancel) await ready('restoreCardSelection');
      const expected = cancel ? cards : cards.filter(c => c.connection_id !== card.connection_id);
      const after = await wait(async () => {
        const observed = await read('inventory', cancel ? 'cancel' : undefined);
        if (cancel && observed) need(same(observed, expected));
        return same(observed, expected) && observed;
      });
      await restore();
      const graph = await wait(async () => {
        const observed = await read('graph');
        if (!observed || !targets.every(id => cancel || observed.nodes.some(n => n.node_id === id && n.orphaned))) return null;
        return observed;
      });
      const links = before.links.map(link => {
        if (cancel || !targets.includes(link.source)) return link;
        const output = graph.nodes.find(n => n.node_id === link.source)?.port;
        return { ...link, output, tid: link.tid.replace('|Output_Connection-0|', '|' + output + '|') };
      });
      need(graphAfter(before, graph, before.nodes.map(n => n.node_id), links, cancel ? [] : targets));
      need(!cancel || same(graph, before));
      cancellationPending = false;
      if (p.cleanup_orphans) {
        let current = graph;
        for (const id of targets) {
          const observed = await ready('graph');
          const orphan = observed.nodes.find(n => n.node_id === id);
          need(same(observed, current) && orphan?.sqlite === true && orphan.orphaned === true && !orphan.locked);
          await remove('node', id, observed);
          const nodes = current.nodes.filter(n => n.node_id !== id).map(n => n.node_id);
          const links = current.links.filter(l => l.source !== id && l.target !== id);
          current = await wait(async () => {
            const next = await read('graph');
            return next && graphAfter(current, next, nodes, links) && next;
          });
        }
      }
      return outcome('SUCCEEDED', { connection_id: card.connection_id, deleted: !cancel, cancelled: cancel,
        remaining_active_sqlite_ids: after.filter(c => c.active).map(c => c.connection_id),
        orphaned_references: cancel || p.cleanup_orphans ? [] : targets, removed_references: p.cleanup_orphans ? targets : [] });
    }
    await restore();
    need(same(await ready('graph'), before));
    if (p.action === 'inspect_references') {
      const graph = await ready('inspectionGraph');
      stage = 'properties';
      const references = refs(graph);
      const unconnected_consumers = graph.nodes.filter(n => n.consumer && !graph.links.some(l =>
        l.target === n.node_id && l.input === 'Input_Connection-0')).map(n => n.consumer);
      const eligible = [...references.map(n => n.node_id), ...new Set(references.flatMap(r =>
        r.consumers.filter(c => c.node_type === 'imports.database').map(c => c.node_id)))];
      const properties = [];
      const ids = p.inspect_node_id ? [p.inspect_node_id] : p.include_properties ? eligible : [];
      if (p.inspect_node_id && !eligible.includes(p.inspect_node_id)) {
        const node = graph.nodes.find(n => n.node_id === p.inspect_node_id);
        const exporting = node?.icon === 'bg-vendor-icon-dbexport';
        await restoreInspector();
        need(same(await ready('graph'), before));
        clean = true;
        const next_step = exporting
          ? 'Export node properties are unsupported. To inspect its SQLite connection, call inspect_references without inspect_node_id and find the export in references[].consumers or unconnected_consumers. For replacement use its node_id as target_node_id.'
          : 'Call inspect_references without inspect_node_id to find SQLite references and connected imports eligible for property inspection.';
        return outcome('NOT_APPLIED', { stage, next_step, package_saved: false }, 'SQLITE_MANAGE_PREFLIGHT');
      }
      for (const id of ids) {
        if (!await read('inspectorOpen')) await click('inspectorToggle');
        await wait(() => read('selectPropertyNode', id));
        properties.push(await wait(() => read('properties', id)));
      }
      await restoreInspector();
      need(same(await ready('graph'), before));
      clean = true;
      return outcome('SUCCEEDED', { references, unconnected_consumers, ...(ids.length ? { properties } : {}) });
    }
    stage = 'bind_endpoints';
    const replacing = p.action === 'replace_reference';
    const target = before.nodes.find(n => n.node_id === p.target_node_id);
    const old = before.links.filter(l => l.target === p.target_node_id && l.input === 'Input_Connection-0');
    const [previous] = old;
    const oldNode = before.nodes.find(n => n.node_id === previous?.source);
    need(target?.consumer && old.length === Number(replacing)
      && (!replacing || oldNode?.sqlite === true && oldNode.port === previous.output
        && ['Output_Connection-0', 'Output_Undefined-0'].includes(previous.output)));
    if (p.remove_old_reference) {
      need(!oldNode.locked);
      const oldLinks = before.links.filter(l => l.source === oldNode.node_id || l.target === oldNode.node_id);
      if (oldLinks.length > 1) {
        return outcome('NOT_APPLIED', null, 'SQLITE_MANAGE_PREFLIGHT',
          `Old SQLite reference still has ${oldLinks.length} links (${oldLinks.length - 1} other link(s) remain). `
          + 'Retry replace_reference with remove_old_reference: false and use true only for the last remaining consumer.');
      }
    }
    const sourceId = p.source_node_id ?? p.replacement_node_id;
    need(before.links.length + (replacing ? 0 : 1) <= 400
      && before.nodes.length + (sourceId ? 0 : 1) <= 200);
    let current = before;
    let source = before.nodes.find(n => n.node_id === sourceId && n.sqlite && !n.orphaned);
    need(sourceId ? source?.connection_id && source.node_id !== previous?.source : card);
    const expectedConnectionId = sourceId ? source.connection_id : card.connection_id;
    const sourceConfirmed = graph => graph.nodes.some(n => n.node_id === source.node_id && n.sqlite === true
      && n.orphaned === false && n.port === 'Output_Connection-0' && n.connection_id === expectedConnectionId);
    await wait(() => read('points', { target: target.node_id, source: source?.node_id, expected: current }));
    if (!sourceId) {
      stage = 'add_reference';
      referenceCleanupComplete = false;
      try {
        await ready('paletteCapture');
        const { needsHeader } = await ready('paletteExpand');
        if (needsHeader) await click('paletteHeader');
        await click('paletteRow');
        await click('paletteRow', undefined, 'click', false, { button: 'right' });
        await click('paletteMenu', undefined, 'click', true);
      } finally {
        await restorePalette();
      }
      const args = { target: target.node_id };
      let reference = await wait(() => read('addedReference', { ...args, place: true }));
      if (reference.placed) reference = await wait(() => read('addedReference', args));
      const newId = reference.node_id;
      current = await ready('graph');
      source = current.nodes.find(n => n.node_id === newId && n.sqlite && n.connection_id === card.connection_id && !n.orphaned);
      need(source && graphAfter(before, current, [...before.nodes.map(n => n.node_id), newId].sort(), before.links));
    }
    const endpoints = () => read('points', { source: source.node_id, target: target.node_id, expected: current });
    await wait(endpoints);
    if (previous) {
      await remove('edge', previous.id, current);
      const links = current.links.filter(l => l.id !== previous.id);
      current = await wait(async () => {
        const next = await read('graph');
        return next && graphAfter(current, next, current.nodes.map(n => n.node_id), links) && next;
      });
    }
    stage = 'connect';
    const points = await wait(endpoints);
    await page.mouse.move(points.from.x, points.from.y);
    changed = true;
    dragCleanupComplete = false;
    try {
      await page.mouse.down();
      let point = points.to;
      await page.mouse.move(point.x, point.y, { steps: 16 });
      await wait(async () => {
        const drop = await read('dropReady');
        if (!drop) return null;
        if (drop.ready === true && same(point, drop.point)) return true;
        point = drop.point;
        await page.mouse.move(point.x, point.y);
        return null;
      });
    } catch (error) {
      await page.mouse.move(points.from.x, points.from.y).catch(() => {});
      throw error;
    } finally {
      await page.mouse.up();
      dragCleanupComplete = await ready('dragIdle');
    }
    const linked = await wait(async () => {
      const next = await read('graph');
      const edge = next?.links.find(l => l.source === source.node_id && l.target === target.node_id
        && l.output === 'Output_Connection-0' && l.input === 'Input_Connection-0');
      return edge && sourceConfirmed(next) && graphAfter(current, next, current.nodes.map(n => n.node_id), [...current.links, edge].sort((a, b) => a.id.localeCompare(b.id)))
        && { next, edge };
    });
    if (p.remove_old_reference) {
      await remove('node', oldNode.node_id, linked.next);
      await wait(async () => {
        const next = await read('graph');
        return next && sourceConfirmed(next) && graphAfter(linked.next, next, linked.next.nodes.filter(n => n.node_id !== oldNode.node_id)
          .map(n => n.node_id), linked.next.links);
      });
    }
    return outcome('SUCCEEDED', { source_node_id: source.node_id, target_node_id: target.node_id, link_tid: linked.edge.tid,
      ...(previous ? { previous_link_tid: previous.tid, removed_references: p.remove_old_reference ? [oldNode.node_id] : [] } : {}) });
  } catch {
    if (handle) {
      try {
        if (await read('pendingGraphRemoval')) await click('graphConfirm', { answer: 'no' });
        await restore();
        await restoreInspector();
        clean = referenceCleanupComplete && dragCleanupComplete;
      } catch { clean = false; }
    }
    const uncertain = changed || !clean || cancellationPending;
    return outcome(uncertain ? 'AMBIGUOUS' : 'NOT_APPLIED', null,
      uncertain ? 'SQLITE_MANAGE_UNCONFIRMED' : 'SQLITE_MANAGE_PREFLIGHT');
  } finally {
    await handle?.dispose().catch(() => {});
  }
}

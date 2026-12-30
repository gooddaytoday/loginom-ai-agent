export async function runBigQueryLink(page, task, runtime, poll, _evaluate, bind, receipt, canvasSurface, guid, bindingId) {
  const { action, document_id, workflow_id, connection_id, node_id, source_node_id, replace_link_id,
    previous_source_node_id } = task.parameters;
  const handle = await page.evaluateHandle(`(${bind})(${JSON.stringify(task)},${runtime},${canvasSurface},${guid},${bindingId})`);
  const read = phase => handle.evaluate((dispatch, phase) => dispatch(phase), phase);
  const until = (phase, deadline = task.deadline - 7000) => poll(page, deadline, () => read(phase), { label: phase });
  let started = false, dispatched = false, clean = true, output, code;
  const click = async (phase, before) => {
    const target = await until(phase);
    const locator = page.locator(target);
    const timeout = Math.min(3000, task.deadline - Date.now());
    await locator.click({ timeout, trial: true });
    if (await read(phase) !== target) throw Error('BIGQUERY_GRAPH_CHANGED');
    before();
    await locator.click({ timeout });
  };
  const link = async () => {
    const points = await until('prepareLink');
    await page.mouse.move(points.from.x, points.from.y);
    if (JSON.stringify(await read('prepareLink')) !== JSON.stringify(points)) throw Error('BIGQUERY_LINK_CHANGED');
    started = true;
    try {
      await page.mouse.down();
      await page.mouse.move(points.to.x, points.to.y, { steps: 16 });
      await poll(page, task.deadline - 7000, async () => {
        const target = await read('drop');
        return target?.x === points.to.x && target?.y === points.to.y;
      }, { label: 'BigQuery connection input' });
      dispatched = true;
    } finally {
      try {
        if (!dispatched) await read('cancel');
      } finally {
        await page.mouse.up();
      }
    }
    const link_id = await until('verifyLink');
    await until('restore', task.deadline);
    return { source_node_id, link_id, ...(replace_link_id ? { replaced_link_id: replace_link_id } : {}),
      ...(previous_source_node_id ? { previous_source_node_id } : {}) };
  };
  try {
    if (action === 'delete_reference') {
      await click('prepareDelete', () => { started = true; });
      await click('confirmDelete', () => { dispatched = true; });
      output = { removed_link_ids: await until('verifyDelete') };
    } else output = await link();
  } catch (error) {
    code = /^BIGQUERY_[A-Z_]+$/.test(error.message) ? error.message : 'BIGQUERY_LINK_UNCONFIRMED';
    if (started) {
      const cleanup = action === 'delete_reference' ? (dispatched ? 'deleteQuiet' : 'verifyDeleteCancelled')
        : dispatched ? 'restore' : 'verifyCancelled';
      clean = Boolean(await until(cleanup, task.deadline).catch(() => false));
    }
  } finally {
    await handle.dispose().catch(() => {});
  }
  const effect = dispatched || !clean;
  return receipt(task, {
    actionKey: task.key, status: !code ? 'SUCCEEDED' : effect ? 'AMBIGUOUS' : 'NOT_APPLIED',
    code, effectPossible: effect, cleanupComplete: clean,
    output: !code ? { action, document_id, workflow_id, connection_id, node_id, ...output } : {},
  });
}

export function bindBigQueryLink(task, runtime, canvasSurface, guid, bindingId) {
  const ui = runtime(task);
  const original = ui.requireSession();
  const { node_id, connection_id, source_node_id, replace_link_id, previous_source_node_id, sqlite_connection_id } = task.parameters;
  const bigQueryIcon = 'bg-vendor-icon-bigqueryodbcunidacdbconnection';
  const sqliteIcon = 'bg-vendor-icon-sqliteunidacdbconnection';
  const diagram = original.model.FDiagram;
  const graph = diagram?.FmxGraph;
  const canvas = graph?.container;
  let plan;
  const need = (condition, code) => ui.need(condition, code);
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);
  const sort = (left, right) => left[0].localeCompare(right[0]);
  const readGraph = () => {
    const nodes = diagram.FNodes?.FCollection, edges = diagram.FLinks?.FCollection;
    need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(edges) && edges.length <= 400, 'BIGQUERY_GRAPH_UNAVAILABLE');
    const ids = nodes.map(node => guid(node.FGuid)).sort();
    const links = edges.map(edge => {
      const { FSourcePort: from, FTargetPort: to, FCell: cell } = edge;
      return [edge.FGuid, guid(from?.parent?.FGuid), from?.FGuid, guid(to?.parent?.FGuid), to?.FGuid,
        cell?.source === from?.FCell && cell?.target === to?.FCell];
    }).sort(sort);
    need(ids.every(Boolean) && new Set(ids).size === ids.length && links.every(([id]) => typeof id === 'string') &&
      new Set(links.map(([id]) => id)).size === links.length, 'BIGQUERY_GRAPH_UNAVAILABLE');
    return { nodes, edges, stamp: { ids, links } };
  };
  const port = (node, kind) => ui.one((node.FPorts ?? []).flatMap(group => group.FCollection ?? [])
    .filter(port => port.parent === node && port.FCell?.parent === node.FCell && port.FType === kind &&
      port.FSubType === 6 && (port.FPortIndex === undefined || port.FPortIndex === 0) && typeof port.FGuid === 'string'),
  'BigQuery connection port');
  const center = (port, name) => {
    const element = graph.view.getState(port.FCell)?.shape?.node;
    return canvas.contains(element) && element?.getAttribute('data-tid')?.endsWith(';' + name) && ui.hitPoint(element);
  };
  const clicked = el => ui.visible(el) && ui.native(el) && !ui.native(el).disabled &&
    !el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]') &&
    '#' + CSS.escape(el.id) + ':visible';

  return async phase => {
    const session = ui.requireSession();
    need(session.model === original.model && session.model.FDiagram === diagram && diagram?.FmxGraph === graph &&
      graph?.container === canvas, 'BIGQUERY_GRAPH_CHANGED');
    const handler = graph?.connectionHandler;
    if (phase === 'confirmDelete') {
      const { dialogs } = ui.classifyOverlays();
      const dialog = ui.one(dialogs.filter(el => /^msgbox(?:-\d+)?$/.test(el.getAttribute('data-tid') ?? '') &&
        ui.all('[data-tid]', el).some(body => /;cnt;(?:cnt;)?cmp$/.test(body.getAttribute('data-tid') ?? '') &&
          ui.text(body) === 'Удалить выделенный узел?')));
      if (!plan || !dialog || !canvasSurface(ui, task, { expectedModal: dialog, allowFormLockMask: true }) ||
          !same(readGraph().stamp, plan.stamp)) return null;
      const cells = graph.getSelectionCells();
      if (cells.length !== 1 || cells[0] !== plan.target.FCell) return null;
      const yes = ui.inside(dialog, dialog.getAttribute('data-tid') + ';tlb;yes');
      return ui.text(yes) === 'Удалить' && clicked(yes);
    }
    if (phase === 'cancel') {
      if (plan && handler?.previous?.cell === plan.from.FCell) handler.reset?.();
      return true;
    }
    if (phase === 'drop') {
      if (!plan || ui.classifyOverlays().hasBlockingOverlay || !same(readGraph().stamp, plan.stamp) ||
          handler?.previous?.cell !== plan.from.FCell || !handler.first || !graph.isMouseDown) return null;
      const valid = diagram.FValidatedConnectionsCache?.FCache?.[plan.from.FCell.id]?.[plan.to.FCell.id];
      if (valid === false) throw Error('BIGQUERY_LINK_REJECTED');
      return valid === true && handler.error == null && handler.marker?.validState?.cell === plan.to.FCell &&
        center(plan.to, 'Input_Connection-0');
    }
    const surface = canvasSurface(ui, task);
    if (surface?.view !== 'graph' || surface.graph !== graph || globalThis.Ext?.Ajax?.isLoading?.() !== false) return null;
    const { nodes, edges, stamp } = readGraph();
    if (phase === 'prepareDelete') {
      const target = nodes.find(node => guid(node.FGuid) === node_id);
      const selection = graph.getSelectionCells();
      const ports = (target?.FPorts ?? []).flatMap(group => group.FCollection ?? []);
      need(target?.FIconCls === bigQueryIcon && !target.FLocked && !target.FRunning &&
        selection.length === 1 && selection[0] === target.FCell && ports.length === 1 && port(target, 1) === ports[0],
      'BIGQUERY_REFERENCE_NOT_SELECTED');
      need(await bindingId(target, guid, connection_id, 'reference') === connection_id, 'BIGQUERY_LINK_SOURCE_MISMATCH');
      if (!canvasSurface(ui, task) || !same(stamp, readGraph().stamp) ||
          graph.getSelectionCells().length !== 1 || graph.getSelectionCells()[0] !== target.FCell) return null;
      if (plan && (!same(plan.stamp, stamp) || plan.target !== target)) throw Error('BIGQUERY_GRAPH_CHANGED');
      plan ??= { target, stamp };
      return clicked(surface.control('btnRemoveSelected'));
    }
    if (phase === 'deleteQuiet') return true;
    if (phase === 'verifyDeleteCancelled') return plan && same(plan.stamp, stamp);
    if (phase === 'verifyDelete') {
      if (stamp.ids.includes(node_id)) return null;
      const incident = ([, from, , to]) => from === node_id || to === node_id;
      need(same(plan.stamp.ids.filter(id => id !== node_id), stamp.ids) &&
        same(plan.stamp.links.filter(link => !incident(link)), stamp.links), 'BIGQUERY_UNEXPECTED_GRAPH_DELTA');
      return plan.stamp.links.filter(incident).map(([id]) => id);
    }
    if (phase === 'restore' || phase === 'verifyCancelled') {
      if (phase === 'verifyCancelled' && !same(stamp, plan?.stamp)) return null;
      const expected = phase === 'restore' && plan.replaced && !edges.includes(plan.replaced)
        ? plan.selection.filter(cell => cell !== plan.replaced.FCell) : plan.selection;
      const restored = selected => selected.length === expected.length && selected.every((cell, i) => cell === expected[i]);
      if (!restored(graph.getSelectionCells())) graph.setSelectionCells?.(expected);
      return restored(graph.getSelectionCells());
    }
    if (phase === 'verifyLink') {
      const link = ui.one(edges.filter(edge => edge.FTargetPort === plan.to), 'BigQuery consumer link');
      if (!link || link.FSourcePort !== plan.from || link.FCell?.source !== plan.from.FCell ||
          link.FCell?.target !== plan.to.FCell) return null;
      need(same(plan.stamp.ids, stamp.ids) && same(plan.stamp.links.filter(([id]) => id !== replace_link_id),
        stamp.links.filter(([id]) => id !== link.FGuid)), 'BIGQUERY_UNEXPECTED_GRAPH_DELTA');
      if (sqlite_connection_id) {
        const source = plan.from.parent;
        const id = source.FIconCls === sqliteIcon ? sqlite_connection_id : connection_id;
        need(await bindingId(source, guid, id) === id && same(stamp, readGraph().stamp), 'BIGQUERY_LINK_SOURCE_MISMATCH');
      }
      return link.FGuid;
    }

    const source = nodes.find(node => guid(node.FGuid) === source_node_id);
    const target = nodes.find(node => guid(node.FGuid) === node_id);
    const toSqlite = Boolean(sqlite_connection_id && source?.FIconCls === sqliteIcon);
    need((toSqlite || source?.FIconCls === bigQueryIcon) && target &&
      (!sqlite_connection_id || target.FIconCls === 'bg-vendor-icon-dbexport') &&
      ![source, target].some(node => node.FLocked || node.FRunning), 'BIGQUERY_LINK_ENDPOINT_UNAVAILABLE');
    const from = port(source, 1), to = port(target, 0);
    if (!from || !to) return null;
    const existing = ui.one(edges.filter(edge => edge.FTargetPort === to), 'occupied connection input');
    if (existing && !replace_link_id) throw Error('BIGQUERY_CONSUMER_INPUT_OCCUPIED');
    need(existing?.FGuid === replace_link_id && (!existing || existing.FSourcePort !== from),
      'BIGQUERY_LINK_REPLACEMENT_MISMATCH');
    if (sqlite_connection_id) {
      const previous = existing?.FSourcePort?.parent;
      need(previous && nodes.includes(previous) && guid(previous.FGuid) === previous_source_node_id &&
        previous.FIconCls === (toSqlite ? bigQueryIcon : sqliteIcon) &&
        existing.FSourcePort === port(previous, 1) && existing.FCell?.source === existing.FSourcePort.FCell &&
        existing.FCell?.target === to.FCell, 'BIGQUERY_LINK_REPLACEMENT_MISMATCH');
      const previousConnectionId = toSqlite ? connection_id : sqlite_connection_id;
      need(await bindingId(previous, guid, previousConnectionId) === previousConnectionId, 'BIGQUERY_LINK_SOURCE_MISMATCH');
    }
    const sourceConnectionId = toSqlite ? sqlite_connection_id : connection_id;
    need(await bindingId(source, guid, sourceConnectionId) === sourceConnectionId, 'BIGQUERY_LINK_SOURCE_MISMATCH');
    if (!canvasSurface(ui, task) || !same(stamp, readGraph().stamp)) return null;
    const points = { from: center(from, 'Output_Connection-0'), to: center(to, 'Input_Connection-0') };
    if (!points.from || !points.to || (points.from.x === points.to.x && points.from.y === points.to.y)) return null;
    if (plan && (!same(plan.stamp, stamp) || plan.from !== from || plan.to !== to)) throw Error('BIGQUERY_LINK_CHANGED');
    plan ??= { from, to, stamp, replaced: existing, selection: graph.getSelectionCells().slice() };
    return points;
  };
}

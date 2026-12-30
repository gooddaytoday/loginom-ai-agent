export function bindMsSqlLinks(task, runtime) {
  const ui = runtime(task);
  const { model, prefix } = ui.requireSession();
  const { action, kind, node_id, source_node_id, link_id } = task.parameters;
  const form = prefix + ';ModelForm';
  const graphPrefix = prefix + ';Graph;';
  const diagram = model.FDiagram, graph = diagram?.FmxGraph;
  const canvas = ui.inside(document, form + ';cmpDiagram');
  const input = 'Input_Connection-0', output = 'Output_Connection-0';
  const drawing = cell => cell && graph?.view.getState(cell)?.shape?.node;
  const tid = cell => {
    const el = drawing(cell);
    return el && canvas?.contains(el) ? el.getAttribute('data-tid') : null;
  };
  const ports = node => (node.FPorts ?? []).flatMap(group => group.FCollection ?? []);
  const port = (node, name) => ui.one(ports(node).filter(p => p.parent === node && tid(p.FCell)?.endsWith(';' + name)));
  const nodeKey = (p, name) => {
    const value = tid(p.FCell);
    return value?.startsWith(graphPrefix) && value.slice(graphPrefix.length, -name.length - 1);
  };
  const snapshot = () => {
    const nodes = diagram?.FNodes?.FCollection;
    const links = diagram?.FLinks?.FCollection;
    ui.need(Array.isArray(nodes) && nodes.length <= 200 && Array.isArray(links) && links.length <= 400,
      'Scenario graph unavailable');
    ui.need(new Set(nodes.map(n => n.FGuid)).size === nodes.length
      && new Set(links.map(l => l.FGuid)).size === links.length, 'Ambiguous graph IDs');
    return { nodes: nodes.slice(), links: links.map(link => [link, link.FSourcePort, link.FTargetPort]) };
  };
  const sameNodes = (a, b) => a.nodes.length === b.nodes.length && a.nodes.every(node => b.nodes.includes(node));
  const sameLinks = (a, b) => a.length === b.length && a.every(before =>
    b.some(after => before.every((value, i) => value === after[i])));
  const before = snapshot();
  const source = ui.one(before.nodes.filter(n => n.FGuid === source_node_id));
  const target = ui.one(before.nodes.filter(n => n.FGuid === node_id));
  ui.need(canvas && graph?.container === canvas && source && target
    && source.FIconCls === 'bg-vendor-icon-mssqloledbunidacdbconnection', 'Connection endpoints unavailable');
  const vendor = { import: 'bg-vendor-icon-dbimport', export: 'bg-vendor-icon-dbexport' }[kind];
  ui.need(vendor ? target.FIconCls === vendor : ['Input_Data-1', 'Output_Data-0', 'Input_Var-2'].every(name => port(target, name)),
    'Consumer kind differs');
  const from = port(source, output), to = port(target, input);
  const sourceKey = from && nodeKey(from, output), targetKey = to && nodeKey(to, input);
  ui.need(sourceKey && targetKey && sourceKey !== targetKey
    && ui.inside(canvas, graphPrefix + sourceKey + ';ReferenceInfo'), 'MS SQL reference drawing unavailable');
  const edgeTid = graphPrefix + [sourceKey, output, targetKey, input].join('|');
  const existing = before.links.find(([link, a, b]) => link.FGuid === link_id && a === from && b === to);
  const old = existing?.[0], cell = old?.FCell;
  if (link_id) ui.need(cell?.edge === true && cell.source === from.FCell && cell.target === to.FCell
    && tid(cell) === edgeTid, 'Connection edge changed');
  const selected = () => {
    const cells = graph.getSelectionCells();
    return cells.length === 1 && cells[0] === cell;
  };
  const button = el => {
    const fullTid = el?.getAttribute('data-tid');
    return fullTid && ui.visible(el) && !el.disabled && !ui.native(el)?.disabled
      && !el.closest('.x-btn-disabled,[aria-disabled="true"]') && ui.exact(fullTid).length === 1
      ? '[data-tid=' + JSON.stringify(fullTid) + ']:visible' : null;
  };
  const edgePoint = () => {
    const edge = drawing(cell);
    for (const curve of [edge, ...edge.querySelectorAll('path')]) {
      const matrix = curve.getScreenCTM?.();
      if (!matrix || typeof curve.getTotalLength !== 'function') continue;
      for (const fraction of [0.5, 0.25, 0.75]) {
        const p = curve.getPointAtLength(curve.getTotalLength() * fraction);
        const point = new DOMPoint(p.x, p.y).matrixTransform(matrix);
        if (edge.contains(document.elementFromPoint(point.x, point.y))) return { x: point.x, y: point.y };
      }
    }
    return ui.hitPoint(edge);
  };
  let armed = false;
  return command => {
    if (ui.requireSession().model !== model || ui.inside(document, form + ';cmpDiagram') !== canvas) return null;
    const overlay = ui.classifyOverlays();
    if (command === 'canvas') return !graph.isMouseDown && !overlay.hasBlockingOverlay;
    const now = snapshot();
    if (!sameNodes(before, now)) return null;
    const unchanged = sameLinks(before.links, now.links);
    if (command === 'confirmRemoval' || command === 'cancelRemoval') {
      const [dialog] = overlay.dialogs;
      if (!armed || !selected() || !dialog || overlay.dialogs.length !== 1
        || ui.classifyOverlays({ expectedModal: dialog, ownedWizard: model.FView?.el?.dom }).hasBlockingOverlay) return null;
      const body = ui.one(ui.all('[data-tid]', dialog).filter(el => /^msgbox(?:-\d+)?;cnt;cnt;cmp$/.test(el.getAttribute('data-tid'))))
        ?? ui.one(ui.all('[data-tid]', dialog).filter(el => /^msgbox(?:-\d+)?;cnt;cnt$/.test(el.getAttribute('data-tid'))));
      if (ui.text(body) !== 'Удалить выделенную связь?') return null;
      const confirm = command === 'confirmRemoval';
      if (confirm && (action !== 'unlink' || !unchanged || tid(cell) !== edgeTid)) return null;
      const answer = confirm ? 'yes' : 'no';
      const control = ui.one(ui.all('[data-tid]', dialog)
        .filter(el => new RegExp('^msgbox(?:-\\d+)?;tlb;' + answer + '$').test(el.getAttribute('data-tid'))));
      return ui.text(control) === (confirm ? 'Удалить' : 'Нет') ? button(control) : null;
    }
    if (overlay.hasBlockingOverlay) return null;
    if (command === 'bound') {
      return unchanged && now.links.filter(([, , b]) => b === to).length === 1
        && now.links.some(([link, a, b]) => a === from && b === to && tid(link.FCell) === edgeTid)
        && !target.FRunning && !source.FRunning;
    }
    if (command === 'unchanged') return unchanged && tid(cell) === edgeTid;
    if (command === 'unlinked') return sameLinks(before.links.filter(edge => edge !== existing), now.links);
    if (command === 'edgePoint' || command === 'openRemoval') {
      if (!unchanged || tid(cell) !== edgeTid || source.FRunning || target.FRunning) return null;
      if (command === 'edgePoint') return edgePoint();
      if (!selected() || !['SourceBend', 'TargetBend'].every(name => ui.inside(canvas, edgeTid + ';' + name))) return null;
      armed = true;
      return button(ui.inside(document, form + ';btnRemoveSelected'));
    }
    if (command === 'linked') {
      if (graph.isMouseDown || now.links.length !== before.links.length + 1) return null;
      const [added] = now.links.filter(([link]) => !before.links.some(([old]) => old === link));
      const [link, a, b] = added ?? [];
      if (a !== from || b !== to || typeof link?.FGuid !== 'string'
        || link.FCell?.source !== a.FCell || link.FCell?.target !== b.FCell || tid(link.FCell) !== edgeTid) return null;
      return sameLinks(before.links, now.links.filter(edge => edge !== added)) ? link.FGuid : null;
    }
    if (!unchanged || now.links.some(([, , p]) => p === to)
      || source.FRunning || target.FRunning) return null;
    if (command === 'points') {
      const a = ui.hitPoint(drawing(from.FCell)), b = ui.hitPoint(drawing(to.FCell));
      return !graph.isMouseDown && a && b ? { from: a, to: b } : null;
    }
    if (command === 'dropReady') {
      const handler = graph.connectionHandler;
      return graph.isMouseDown && handler?.first && handler.previous?.cell === from.FCell
        && handler.marker?.validState?.cell === to.FCell && handler.error == null;
    }
    return null;
  };
}

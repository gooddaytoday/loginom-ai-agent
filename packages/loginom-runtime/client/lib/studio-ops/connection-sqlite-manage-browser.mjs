export function openSqliteManagement(task, runtime, guid, sensitive, access) {
  const ui = runtime(task);
  const session = ui.requireSession({ writable: task.writable });
  const { workflow, pkg, prep, prepare, main, conn, card, prefix, app } = session;
  const module = workflow?.ParentNode;
  const connections = module?.FConnectionsNode;
  ui.need(connections && module.FWorkflowNode === workflow && module.ParentNode === pkg, 'Root scenario required');
  const ext = globalThis.bg.ext;
  const statusCodes = globalThis.bg.wizards?.connection?.ConnectionStatus;
  const sqliteIcon = 'bg-vendor-icon-sqliteunidacdbconnection';
  const form = prefix + ';ModelForm';
  const packageFile = pkg.PackageFileName;
  const tid = el => el?.getAttribute('data-tid');
  const privateRoots = new Set([task.account.toLowerCase(), 'home', 'users', 'root', 'var', 'etc', 'tmp', 'mnt', 'opt']);
  const normalizePathText = value => value.toLowerCase().replace(/\\/g, '/');
  const safeLabel = (value, path = '') => {
    if (typeof value !== 'string' || value.length > 512 || sensitive(value)) return null;
    const text = normalizePathText(value);
    if (text.startsWith('/')
      || /(?:^|[\s([{"'=:,;/])\.\.(?:\/|[\s)\]}"'=:,;]|$)/.test(text)
      || /(?:^|[\s([{"'=:,;])(?:\/[^\s/]|[a-z]:\/|www\.)/.test(text)
      || text.split('/').slice(0, -1).some(part => privateRoots.has(part.split(/[\s([{"'=:,;]+/).at(-1)))
      || (typeof path === 'string' && path.trim() && text.includes(normalizePathText(path.trim())))) return null;
    return value;
  };
  const safeSegment = part => part.length <= 512 && part.trim() === part && part !== '.' && part !== '..'
    && /^[\p{L}\p{N}_.! -]+$/u.test(part) && !sensitive(part);
  const databaseFields = path => {
    if (!path.trim()) return { database: '', mode_hint: 'empty' };
    const parts = path.replace(/^\//, '').split('/');
    const safePath = path.length <= 512 && !sensitive(path) && parts.every(safeSegment);
    if (!path.startsWith('/')) {
      const memory = path === ':memory:' || (safePath && (parts.length === 1 || /^[A-Za-z0-9/_.]+$/.test(path)));
      return { database: memory || safePath ? path : null, mode_hint: memory ? 'memory' : 'unknown' };
    }
    const privateRoot = privateRoots.has(parts[0].toLowerCase());
    const basename = parts.at(-1);
    const database_basename = (!privateRoot || parts.length > 1) && safeSegment(basename) ? basename : null;
    const database = !privateRoot && safePath ? path : null;
    return { database, mode_hint: 'file', database_basename, ...(database === null ? { database_redacted: true } : {}) };
  };
  const idOf = async value => guid(value) ?? guid(await value?.Guid) ?? guid(await value?.FConnectionNode?.Guid);
  const enabled = el => el && ui.visible(el) && !el.disabled && !ui.native(el)?.disabled
    && !el.closest('.x-item-disabled,.x-btn-disabled,[aria-disabled="true"]');
  const selector = el => {
    if (!enabled(el)) return null;
    if (el.id) return '#' + CSS.escape(el.id) + ':visible';
    return tid(el) && ui.exact(tid(el)).length === 1 ? '[data-tid=' + JSON.stringify(tid(el)) + ']:visible' : null;
  };
  const exact = (name, root) => ui.one(ui.exact(name, root));
  const guard = () => {
    const controller = card.Controller;
    const active = controller?.Node?.data?.node;
    ui.need(Date.now() < task.deadline && location.origin === task.origin && location.pathname === task.pathname
      && globalThis.bg.app === app && app.Version === task.build && globalThis.__loginomDockPreparationV1 === prep
      && prep.receipts.get(task.sourceOperation) === prepare && !prep.stepActivation
      && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry => entry.restore?.pending || entry.restore?.replaced)
      && pkg.PackageFileName === packageFile && pkg.ReadOnly === task.readOnly
      && main.Items.Workspace.getActiveTab() === card && ui.visible(session.tab)
      && session.tab.classList.contains('x-tab-active') && [workflow, module, connections].includes(active)
      && main.FReconnecting !== true && main.FMapTree.FServerConnection === conn && conn.Connected === true
      && conn.UserName === task.account && conn.Session === session.owner.nativeSession
      && conn.FRemoteSession === session.owner.remote && conn.FSession === session.owner.local, 'Studio session changed');
    return [active === workflow ? 'scenario' : active === module ? 'module' : 'list', controller.FController];
  };
  const shape = (graph, cell) => graph.view.getState(cell)?.shape?.node;
  const portName = (graph, port) => tid(shape(graph, port.FCell))?.split(';').at(-1);
  const portObjects = node => (node.FPorts ?? []).flatMap(group => group.FCollection ?? []);
  const selection = list => ext.GetSelectedGridRecords(list);
  let rows, target, cardOpening, graphOpening, inspectorOpening, drag;

  const readCards = async view => {
    const store = view.Store;
    const source = ext.GetStoreSource(store);
    const read = () => {
      if (store?.isLoading?.() || store?.isLoaded?.() === false || store?.getRemoteFilter?.()
        || store?.isBufferedStore || store?.getProxy?.()?.enablePaging) return null;
      const result = ui.readCompleteStoreRows(source);
      let items = result.items;
      if (!result.complete) {
        if (result.reason !== 'store_not_loaded' || source.isLoaded !== undefined
          || source.complete !== undefined || source.loadCount !== undefined || source.isFiltered?.()) return null;
        const range = source.getRange?.();
        if (!Array.isArray(range) || range.length !== source.getCount?.() || range.length > 200
          || source.getTotalCount?.() > range.length) return null;
        items = [...range];
      }
      return (store?.getTotalCount?.() ?? store?.totalCount) > items.length ? null : items;
    };
    const records = read();
    if (!records) return null;
    const sqlite = records.filter(record => record.data?.IconCls === sqliteIcon);
    const inventory = await Promise.all(sqlite.map(async record => {
      const row = record.data;
      const connection_id = await idOf(row.Data);
      const access_modifier = access[await row.Data?.Visibility];
      ui.need(connection_id && access_modifier && typeof row.GeneratedTitle === 'boolean'
        && typeof row.Deletable === 'boolean' && typeof row.Title === 'string'
        && typeof row.ConnectionPath === 'string', 'SQLite card fields unavailable');
      const status = row.ConnectionStatus === 1 ? 'active' : row.ConnectionStatus === (statusCodes?.Tested ?? 2) ? 'inactive'
        : row.ConnectionStatus === (statusCodes?.Untested ?? 0) ? 'untested'
          : row.ConnectionStatus === (statusCodes?.Error ?? 3) ? 'error' : 'unknown';
      const database = databaseFields(row.ConnectionPath);
      const path = row.ConnectionPath.trim();
      const label = safeLabel(row.Title, database.database === null || /[/\\]/.test(path) ? path : '');
      return { record, title: row.Title, path: row.ConnectionPath, output: { connection_id, label, ...(label === null ? { label_redacted: true } : {}),
        generated_title: row.GeneratedTitle, ...database,
        status, active: status === 'active', access_modifier, deletable: row.Deletable } };
    }));
    const current = read();
    if (guard()[1] !== view || view.Store !== store || ext.GetStoreSource(store) !== source
      || current?.length !== records.length || !current.every((record, i) => record === records[i])) return null;
    ui.need(new Set(inventory.map(r => r.output.connection_id)).size === inventory.length, 'Ambiguous SQLite cards');
    rows = inventory;
    return inventory.map(r => r.output).sort((a, b) => a.connection_id.localeCompare(b.connection_id));
  };

  const readGraph = async (view, graph, canvas, inventory) => {
    const diagram = view.FDiagram;
    const nativeNodes = diagram.FNodes?.FCollection;
    const nativeLinks = diagram.FLinks?.FCollection;
    ui.need(Array.isArray(nativeNodes) && nativeNodes.length <= 200 && Array.isArray(nativeLinks)
      && nativeLinks.length <= 400 && !graph.isMouseDown && !view.FCreateDraggedNodeStarted, 'Graph unavailable');
    const nodes = [...nativeNodes];
    const links = [...nativeLinks];
    const byId = new Map(nodes.map(node => [node.FGuid, node]));
    ui.need(byId.size === nodes.length && nodes.every(n => typeof n.FGuid === 'string' && n.FCell), 'Graph node identity unavailable');
    const nodeState = await Promise.all(nodes.map(async n => {
      const icon = n.FIconCls;
      const ports = portObjects(n);
      const consumerType = icon === 'bg-vendor-icon-dbimport' ? 'imports.database'
        : icon === 'bg-vendor-icon-dbexport' ? 'exports.database' : null;
      const consumer = consumerType && ports.some(p => portName(graph, p) === 'Input_Connection-0');
      const canvasLabel = n.FLabel?.FRawValue;
      const sqlite = icon === sqliteIcon;
      const port = ports.length === 1 && portName(graph, ports[0]);
      const reference = ['Output_Connection-0', 'Output_Undefined-0'].includes(port);
      if (!sqlite) return { node_id: n.FGuid, icon, reference,
        ...(consumer ? { consumer: { node_id: n.FGuid, node_type: consumerType, label: safeLabel(canvasLabel) } } : {}) };
      ui.need(reference, 'SQLite reference output unavailable');
      const data = port === 'Output_Undefined-0' ? n.data : await n.GetData?.() ?? n.data;
      const direct = await (data?.SourceNode ?? n.SourceNode);
      const component = !direct && port === 'Output_Connection-0' && await data?.Component;
      const ref = component && globalThis.bg.IBGReferenceNodeComponent && typeof globalThis.safeCast === 'function'
        ? await globalThis.safeCast(component, globalThis.bg.IBGReferenceNodeComponent) : null;
      const source = direct ?? await (await ref?.Engine)?.ReferencedNode;
      const connection_id = await idOf(source);
      const originalSource = connection_id ?? await idOf(data?.SourceNodeId);
      const cardRow = inventory?.find(row => row.output.connection_id === originalSource);
      const cardPath = cardRow?.path ?? await source?.ConnectionPath ?? '';
      const orphaned = port === 'Output_Undefined-0' || !connection_id;
      const moduleLabel = await source?.ParentNode?.ParentNode?.DisplayName
        ?? (cardRow && !orphaned ? task.workflowRef.navigation_path?.at(-2)?.label : null);
      const label = safeLabel(canvasLabel, cardPath);
      const module_label = safeLabel(moduleLabel, cardPath);
      return { node_id: n.FGuid, icon, sqlite, reference, label, port, connection_id: originalSource,
        orphaned, module_label,
        ...((canvasLabel && label === null) || (moduleLabel && module_label === null) ? { label_redacted: true } : {}),
        card_active: await source?.Active === true };
    }));
    const linkState = links.map(link => {
      const from = link.FSourcePort, to = link.FTargetPort, cell = link.FCell;
      const drawing = shape(graph, cell);
      const linkTid = tid(drawing);
      const fromTid = tid(shape(graph, from?.FCell)), toTid = tid(shape(graph, to?.FCell));
      const body = linkTid?.split(';Graph;')[1];
      const [src, output, dst, input] = body?.split('|') ?? [];
      const graphPrefix = linkTid?.slice(0, linkTid.indexOf(';Graph;') + 7);
      ui.need(typeof linkTid === 'string' && !sensitive(linkTid) && typeof link.FGuid === 'string' && byId.get(from?.parent?.FGuid) === from?.parent
        && byId.get(to?.parent?.FGuid) === to?.parent && cell?.source === from?.FCell && cell?.target === to?.FCell
        && canvas.contains(drawing) && fromTid === graphPrefix + src + ';' + output && toTid === graphPrefix + dst + ';' + input,
      'Graph link endpoints unavailable');
      return { id: link.FGuid, source: from.parent.FGuid, output, target: to.parent.FGuid, input, tid: linkTid };
    }).sort((a, b) => a.id.localeCompare(b.id));
    ui.need(new Set(linkState.map(l => l.id)).size === links.length, 'Ambiguous graph links');
    if (guard()[1] !== view || diagram.FmxGraph !== graph || !ui.visible(canvas) || ui.classifyOverlays().hasBlockingOverlay
      || nativeNodes.length !== nodes.length || !nativeNodes.every((n, i) => n === nodes[i])
      || nativeLinks.length !== links.length || !nativeLinks.every((l, i) => l === links[i])) return null;
    return { nodes: nodeState.sort((a, b) => a.node_id < b.node_id ? -1 : Number(a.node_id > b.node_id)), links: linkState };
  };

  const dialogControl = (root, opening, answer, captions, message, title) => {
    const box = globalThis.Ext.Msg;
    const dialog = box?.el?.dom;
    if (!opening || !dialog || ui.native(dialog) !== box || box.cfg === opening.prior
      || !ui.classifyOverlays().dialogs.includes(dialog) || ui.classifyOverlays({ ownedWizard: root, expectedModal: dialog }).hasBlockingOverlay
      || (title && box.cfg?.title !== title)) return null;
    const msg = box.cfg?.message ?? box.cfg?.msg ?? ui.text(box.msg?.el?.dom);
    if (msg !== message) return null;
    const buttons = Object.fromEntries(Object.entries(captions).map(([name, label]) => {
      const element = ui.one(ui.all('[data-tid]', dialog).filter(el => new RegExp('^msgbox(?:-\\d+)?;tlb;' + name + '$').test(tid(el))));
      return [name, ui.native(element) && ui.text(element) === label ? selector(element) : null];
    }));
    return Object.values(buttons).every(Boolean) ? buttons[answer] : null;
  };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  return async (phase, value) => {
    const [where, view] = guard();
    const root = view?.FView?.el?.dom;
    const overlay = ui.classifyOverlays();
    if (phase === 'where') return where;
    const list = view?.ListView, render = list?.getView?.() ?? list;
    const selected = () => selection(list)?.length === 1 && selection(list)[0] === target?.record;
    const rowMatches = () => target?.record.data.IconCls === sqliteIcon && target.record.data.Deletable === true
      && target.record.data.Title === target.title;
    if (phase === 'cardConfirm') {
      if (where !== 'list' || cardOpening?.view !== view || !selected() || !rowMatches()
        || await idOf(target.record.data.Data) !== target.output.connection_id || guard()[1] !== view) return null;
      return dialogControl(root, cardOpening, value, { yes: 'Удалить', no: 'Нет' },
        'Действительно удалить подключение ' + target.title + '?', 'Удаление подключения');
    }
    const graph = view?.FDiagram?.FmxGraph;
    const canvas = exact(form + ';cmpDiagram');
    const scenario = where === 'scenario' && canvas && graph?.container === canvas && view.FDiagram.FIsSubmodel !== true;
    const graphSelection = () => graph.getSelectionCells();
    const singleton = cell => graphSelection().length === 1 && graphSelection()[0] === cell;
    if (phase === 'pendingGraphRemoval') return !!graphOpening && !!overlay.dialogs.length;
    if (phase === 'graphConfirm') {
      if (!scenario || graphOpening?.graph !== graph || !singleton(graphOpening.cell)
        || (value.id && (value.id !== graphOpening.id || value.kind !== graphOpening.kind))) return null;
      return dialogControl(root, graphOpening, value.answer, { yes: 'Да', no: 'Нет' },
        graphOpening.kind === 'edge' ? 'Удалить выделенную связь?' : 'Удалить выделенный узел?');
    }
    if (overlay.hasBlockingOverlay) return null;
    if (phase === 'scenario') return Boolean(scenario);
    if (phase === 'module') {
      if (where === 'module') return null;
      return selector(ui.one(ui.all('[data-tid^=' + JSON.stringify(prefix + ';cnrNaviMode;b.s_') + ']')
        .filter(el => ui.native(el)?._node?.data?.node === module)));
    }
    if (phase === 'tile') {
      if (where !== 'module' || !ui.visible(root)) return null;
      const label = value === 'list' ? 'Подключения' : task.workflowRef.navigation_path?.at(-1)?.label;
      return selector(ui.one(ui.all('[data-tid*=";ListView;headercontainer;title_"]', root).filter(el => ui.text(el) === label)));
    }
    if (where === 'list') {
      if (!ui.visible(root) || !list || view.constructor?.name !== 'ConnectionsViewWizard') return null;
      if (phase === 'inventory') return readCards(view);
      if (phase === 'captureCard') {
        if (!await readCards(view)) return null;
        target = rows.find(row => row.output.connection_id === task.parameters.connection_id);
        ui.need(rowMatches(), 'SQLite deletion unavailable');
        const priorSelection = selection(list);
        ui.need(Array.isArray(priorSelection), 'Connection selection unavailable');
        cardOpening = { view, prior: globalThis.Ext.Msg?.cfg, selection: [...priorSelection] };
        return true;
      }
      if (!target || cardOpening?.view !== view) return null;
      if (phase === 'cardRow') {
        const row = render.getNode(target.record);
        return root.contains(row) && render.getRecord?.(row) === target.record ? selector(row) : null;
      }
      if (phase === 'deleteCard') {
        if (!selected() || !rowMatches() || await idOf(target.record.data.Data) !== target.output.connection_id
          || guard()[1] !== view) return null;
        cardOpening.prior = globalThis.Ext.Msg?.cfg;
        const button = exact(prefix + ';ConnectionsViewWizard;tbrActions;btnDeleteConnection', root);
        const component = ui.native(button);
        return component && Object.values(view.FCustomItems ?? {}).includes(component) ? selector(button) : null;
      }
      if (phase === 'restoreCardSelection') {
        const selected = selection(list);
        if (selected?.length === cardOpening.selection.length
          && selected.every((r, i) => r === cardOpening.selection[i])) return true;
        const model = list.getSelectionModel?.() ?? render.getSelectionModel?.();
        if (!model?.deselectAll || !model.select) return null;
        model.deselectAll();
        if (cardOpening.selection.length) model.select(cardOpening.selection);
        return selection(list)?.length === cardOpening.selection.length
          && selection(list).every((record, i) => record === cardOpening.selection[i]);
      }
      return null;
    }
    if (!scenario) return null;
    const readyGraph = () => readGraph(view, graph, canvas);
    if (phase === 'graph') return readyGraph();
    if (phase === 'inspectionGraph') return readGraph(view, graph, canvas, rows);
    const node = id => view.FDiagram.FNodes.FCollection.find(n => n.FGuid === id);
    if (phase === 'points' || phase === 'selectRemoval') {
      ui.need(same(await readyGraph(), value.expected), 'Graph changed before gesture');
      if (phase === 'points') {
        const endpoint = (id, name) => portObjects(node(id)).find(p => portName(graph, p) === name);
        const input = endpoint(value.target, 'Input_Connection-0');
        const output = value.source ? endpoint(value.source, 'Output_Connection-0') : null;
        const to = input && ui.hitPoint(shape(graph, input.FCell));
        const from = output && ui.hitPoint(shape(graph, output.FCell));
        if (!to || (value.source && !from)) return null;
        drag = { graph, sourceCell: output?.FCell, targetCell: input.FCell };
        return { to, from };
      }
      if (value.kind === 'node') ui.need(node(value.id)?.FLocked !== true, 'Graph node is locked');
      const cell = value.kind === 'node' ? node(value.id)?.FCell
        : view.FDiagram.FLinks.FCollection.find(l => l.FGuid === value.id)?.FCell;
      ui.need(cell, 'Graph removal target changed');
      graph.setSelectionCell(cell);
      ui.need(singleton(cell), 'Graph selection changed');
      graphOpening = { graph, cell, expected: value.expected, kind: value.kind, id: value.id, prior: globalThis.Ext.Msg?.cfg };
      return true;
    }
    if (phase === 'dropReady') {
      const handler = graph.connectionHandler;
      if (drag?.graph !== graph || graph.isMouseDown !== true || !handler?.first
        || handler.previous?.cell !== drag.sourceCell) return null;
      const { sourceCell, targetCell } = drag;
      const compatible = view.FDiagram.FValidatedConnectionsCache?.FCache?.[sourceCell.id]?.[targetCell.id];
      ui.need(compatible !== false, 'SQLite link is incompatible');
      if (compatible !== true) return null;
      const drawing = shape(graph, targetCell);
      let point = ui.hitPoint(drawing);
      const icon = handler.currentState?.cell === targetCell && handler.selectedIcon?.node;
      if (!point && enabled(drawing) && icon) {
        const { x, y, width, height } = drawing.getBoundingClientRect();
        const center = { x: x + width / 2, y: y + height / 2 };
        const top = document.elementFromPoint(center.x, center.y);
        const hit = top && icon.contains(top)
          && document.elementsFromPoint(center.x, center.y).find(el => !icon.contains(el));
        if (hit && drawing.contains(hit)) point = center;
      }
      return point && { point, ready: handler.error == null && handler.marker?.validState?.cell === targetCell };
    }
    if (phase === 'remove') {
      if (graphOpening?.graph !== graph || graphOpening.id !== value.id
        || !singleton(graphOpening.cell) || !same(await readyGraph(), graphOpening.expected)) return null;
      return selector(exact(form + ';btnRemoveSelected'));
    }
    const toggle = exact(form + ';btnTogglePropInspector');
    const inspectorRoot = root && root !== canvas ? root : canvas.parentElement;
    const inspectorTid = form + ';PropertyInspector';
    const treeTid = inspectorTid + ';trpInspector';
    const inspector = () => exact(inspectorTid, inspectorRoot);
    const isOpen = () => {
      const panel = inspector();
      return Boolean(panel && exact(treeTid + ';headercontainer', panel));
    };
    const graphObjects = () => [...view.FDiagram.FNodes.FCollection, ...view.FDiagram.FLinks.FCollection];
    if (phase === 'captureInspector') {
      const byCell = new Map(graphObjects().map(object => [object.FCell, object.FGuid]));
      const cells = graphSelection();
      inspectorOpening = { open: isOpen(), selection: cells.map(cell => [cell, byCell.get(cell)]) };
      return true;
    }
    if (phase === 'inspectorOpen') return isOpen();
    if (phase === 'inspectorNeedsToggle') return Boolean(inspectorOpening && inspectorOpening.open !== isOpen());
    if (phase === 'restoreGraphSelection') {
      if (!inspectorOpening) return true;
      if (isOpen() !== inspectorOpening.open) return null;
      const byId = new Map(graphObjects().map(object => [object.FGuid, object.FCell]));
      const cells = inspectorOpening.selection.map(([cell, id]) => id ? byId.get(id) : cell);
      if (cells.some(cell => !cell)) return null;
      graph.setSelectionCells(cells);
      return graphSelection().length === cells.length && graphSelection().every((cell, i) => cell === cells[i]);
    }
    if (phase === 'inspectorToggle') return selector(toggle);
    if (phase === 'selectPropertyNode') {
      const cell = node(value)?.FCell;
      ui.need(cell, 'Property node unavailable');
      graph.setSelectionCell(cell);
      return singleton(cell);
    }
    if (phase === 'properties') {
      if (!singleton(node(value)?.FCell)) return null;
      const panel = inspector();
      if (!panel) return null;
      const header = ui.native(exact(treeTid + ';headercontainer', panel));
      const tree = ui.native(exact(treeTid, panel)) ?? header?.up?.('treepanel');
      if (!ui.visible(tree?.el?.dom) || !panel.contains(tree.el.dom)) return null;
      const grid = tree.getView?.();
      const records = tree.getStore?.()?.getRange?.() ?? [];
      const collapsed = records.filter(record => record.isLeaf?.() === false
        && record.isExpanded?.() === false && ui.visible(grid?.getNode?.(record)));
      if (collapsed.length) {
        for (const record of collapsed) if (!record.isLoading?.()) record.expand(false);
        return null;
      }
      if (records.some(record => record.isLoading?.())) return null;
      const names = /(?:password|passwd|token|secret|login|user name|пароль|токен|секрет|логин|учётн|пользовател)/iu;
      const values = records.flatMap(record => {
        const row = grid?.getNode?.(record);
        if (!ui.visible(row)) return [];
        const cells = ui.all('.x-grid-cell-inner', row);
        const name = ui.text(cells[0]) || (record.get?.('name') ?? record.data?.name);
        if (typeof name !== 'string' || !safeLabel(name) || names.test(name)) return [];
        const raw = record.get?.('value') ?? record.data?.value;
        const rendered = ui.text(cells[1]) || (['string', 'number', 'boolean'].includes(typeof raw) ? String(raw) : null);
        return [{ name, value: safeLabel(rendered) }];
      });
      if (!values.length) return null;
      if (node(value).FIconCls !== sqliteIcon) return values.some(row => row.name === 'Тип запроса') ? { node_id: value, values } : null;
      const locale = values.find(row => row.name === 'Локаль');
      const binary = values.find(row => row.name === 'Бинарное сравнение строковых уникальных значений');
      const normalized = binary?.value?.toLowerCase();
      if (!locale || !['true', 'false', 'да', 'нет'].includes(normalized)) return null;
      return { node_id: value, locale: locale.value, binary_unique_string_comparison: ['true', 'да'].includes(normalized) };
    }
    return null;
  };
}

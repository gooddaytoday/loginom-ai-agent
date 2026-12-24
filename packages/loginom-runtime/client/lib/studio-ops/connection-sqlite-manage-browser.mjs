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
      || /(?:^|[\s([{"'=:,;])(?:\/+[^\s/]|[a-z]:\/|www\.)/.test(text)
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
  const safeLinkTid = (value, path = '') => {
    if (typeof value !== 'string') return false;
    const marker = ';Graph;';
    const index = value.indexOf(marker);
    if (index < 0) return false;
    const prefixEnd = index + marker.length;
    const graphPrefix = value.slice(0, prefixEnd);
    if (!/^[A-Za-z0-9_.:;-]+;Graph;$/.test(graphPrefix) || sensitive(graphPrefix)) return false;

    const normalized = normalizePathText(path);
    const privateParts = normalized.includes('/') && databaseFields(path).database === null
      ? normalized.split('/').filter(Boolean) : [];
    const safeNode = label => label.trim() !== '' && /^[\p{L}\p{N} ↶@_.()-]+$/u.test(label)
      && !label.includes('..') && safeLabel(label) !== null
      && !privateParts.some(part => label.toLowerCase().includes(part));
    const nativePort = /^(?:Output|Input)_[A-Za-z0-9_-]+$/;
    const body = value.slice(prefixEnd);
    const parts = body.split('|');
    if (parts.length === 4) {
      const [src, output, dst, input] = parts;
      return nativePort.test(output) && nativePort.test(input) && safeNode(src) && safeNode(dst);
    }
    const separator = body.lastIndexOf(';');
    return parts.length === 1 && separator > 0 && nativePort.test(body.slice(separator + 1))
      && safeNode(body.slice(0, separator));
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
  const guard = (deadline = task.deadline) => {
    const controller = card.Controller;
    const active = controller?.Node?.data?.node;
    ui.need(Date.now() < deadline && location.origin === task.origin && location.pathname === task.pathname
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
  const portObjects = node => (node?.FPorts ?? []).flatMap(group => group.FCollection ?? []);
  const portCache = new WeakMap();
  const portTid = (graph, canvas, port) => {
    const parent = port?.parent, cell = port?.FCell;
    const drawing = cell && shape(graph, cell);
    if (!drawing || !canvas.contains(drawing) || !portObjects(parent).includes(port)) return undefined;
    const observed = tid(drawing);
    if (observed) {
      portCache.set(port, { graph, parent, cell, tid: observed });
      return observed;
    }
    const retained = portCache.get(port);
    if (retained?.graph === graph && retained.parent === parent && retained.cell === cell) return retained.tid;
  };
  const portName = (graph, canvas, port) => portTid(graph, canvas, port)?.split(';').at(-1);
  const selection = list => ext.GetSelectedGridRecords(list);
  let rows, cardState, target, cardOpening, graphOpening, inspectorOpening, propertySelection, drag, palette;

  const referenceSource = async (node, data) => {
    const rawSource = await Promise.resolve(data?.SourceNode ?? node.data?.SourceNode ?? node.SourceNode);
    if (rawSource != null) return rawSource;
    const type = globalThis.bg.IBGReferenceNodeComponent;
    const component = await (data ?? node.data)?.Component;
    if (!component || !type || typeof globalThis.safeCast !== 'function') return null;
    const reference = await globalThis.safeCast(component, type);
    return await (await reference?.Engine)?.ReferencedNode;
  };

  const geometry = node => {
    const { x, y, width, height } = node.FCell.geometry;
    ui.need([x, y, width, height].every(Number.isFinite), 'Graph position unavailable');
    return { x, y, width, height };
  };
  const graphNodes = diagram => diagram.FNodes.FCollection
    .filter(node => node !== diagram.GenericInputNode && node !== diagram.GenericOutputNode);
  const positionSnapshot = nodes => nodes.map(node => [node.FGuid, geometry(node)])
    .sort(([a], [b]) => a.localeCompare(b));
  const graphDelta = diagram => {
    const nodes = graphNodes(diagram);
    const added = nodes.filter(node => !palette.nodes.includes(node));
    const links = diagram.FLinks.FCollection;
    ui.need(palette.diagram === diagram && added.length <= 1
      && same(positionSnapshot(nodes.filter(node => palette.nodes.includes(node))), palette.positions)
      && links.length === palette.links.length && links.every((link, index) => link === palette.links[index]),
      'Pre-existing graph changed during SQLite reference creation');
    return added[0];
  };

  const collapsed = value => value === true || typeof value === 'string' && value.length > 0;
  const paletteSections = ['pnlVendorsContainer', 'pnlDerivedVendorsContainer', 'pnlConnectionsContainer'];
  const header = (name, root) => selector(exact(form + ';' + name + ';p.h;p.t', root));
  const menuItem = () => exact('mn;mniAddConnectionReferenceNode');
  const ownsMenu = overlay => {
    const item = menuItem();
    return palette?.row && item && overlay.menus.length === 1 && overlay.menus[0].contains(item);
  };

  const runPalette = async (phase, view, root, overlay) => {
    if (phase === 'paletteCapture') {
      if (overlay.hasBlockingOverlay || !ui.visible(root)) return null;
      const items = view.Items;
      const tree = items?.pnlConnections, accordion = items?.pnlVendorsAccordeon, section = items?.pnlConnectionsContainer;
      const layout = accordion?.getLayout?.();
      const card = rows?.find(row => row.output.connection_id === task.parameters.connection_id);
      if (!tree?.getStore || !layout || !section || !card) return null;
      if ([accordion, section].some(panel => panel.collapsed !== false && !collapsed(panel.collapsed))) return null;
      const diagram = view.FDiagram;
      if (diagram.FNodes.FCollection.length >= 200) return null;
      const nodes = graphNodes(diagram);
      palette = { view, tree, accordion, section, layout, animate: layout.animate, card, diagram, nodes,
        positions: positionSnapshot(nodes), links: [...diagram.FLinks.FCollection],
        accordionCollapsed: collapsed(accordion.collapsed), sectionCollapsed: collapsed(section.collapsed),
        activeSection: paletteSections.find(name => items[name]?.collapsed === false), parents: [] };
      return true;
    }
    if (phase === 'paletteMenuOpen') return Boolean(ownsMenu(overlay));
    if (phase === 'paletteRestore' && !palette) return true;
    if (palette?.view !== view) return null;
    const { tree, accordion, section, layout } = palette;
    if (phase === 'paletteMenu') {
      if (!ownsMenu(overlay) || overlay.dialogs.length || overlay.blockingMasks.length) return null;
      const item = menuItem(), button = ui.native(item);
      const selected = tree.getSelectionModel?.().getSelection?.() ?? tree.getView?.().getSelectionModel?.().getSelection?.();
      ui.need(!graphDelta(view.FDiagram), 'Unexpected SQLite reference before the add gesture');
      return selected?.length === 1 && selected[0] === palette.record && button?.el?.dom === item ? selector(item) : null;
    }
    if (overlay.hasBlockingOverlay) return null;
    if (phase === 'paletteExpand') {
      layout.animate = false;
      if (collapsed(accordion.collapsed)) accordion.expand(false);
      return accordion.collapsed === false ? { needsHeader: collapsed(section.collapsed) } : null;
    }
    if (phase === 'paletteHeader') return collapsed(section.collapsed) && header('pnlConnectionsContainer', root);
    if (phase === 'paletteRestore') {
      for (const parent of palette.parents.toReversed()) {
        if (parent.isExpanded()) parent.collapse(false);
      }
      const active = palette.activeSection;
      if (active && collapsed(view.Items[active]?.collapsed)) return header(active, root);
      if (palette.sectionCollapsed && section.collapsed === false) section.collapse(null, false);
      if (palette.accordionCollapsed && accordion.collapsed === false) accordion.collapse(null, false);
      return collapsed(accordion.collapsed) === palette.accordionCollapsed
        && collapsed(section.collapsed) === palette.sectionCollapsed && palette.parents.every(parent => !parent.isExpanded());
    }
    if (phase !== 'paletteRow' || section.collapsed !== false || !ui.visible(tree.el?.dom)) return null;
    const store = tree.getStore(), treeRoot = store?.getRoot?.(), render = tree.getView?.();
    if (!treeRoot?.data?.loaded || !treeRoot.data.expanded || !treeRoot.childNodes || !render || store.isLoading?.()) return null;
    const rowFor = record => {
      const row = render.getNode(record);
      return row && tree.el.dom.contains(row) && render.getRecord(row) === record ? row : null;
    };
    const groupTid = form + ';pnlConnections;headercontainer;text_Root>Текущий_модуль;TreeText';
    const groups = treeRoot.childNodes.filter(record => record.data?.text === 'Текущий модуль'
      || record.data?.Title === 'Текущий модуль' || rowFor(record)?.contains(exact(groupTid, tree.el.dom)));
    if (groups.length !== 1) return null;
    const [group] = groups;
    const expand = record => {
      if (record.isExpanded()) return true;
      if (!palette.parents.includes(record)) {
        palette.parents.push(record);
        record.expand(false);
      }
      return record.isExpanded();
    };
    if (!expand(group)) return null;
    const candidates = [];
    treeRoot.cascadeBy(record => {
      if (record === group || record === treeRoot) return;
      for (let parent = record.parentNode; parent; parent = parent.parentNode) {
        if (parent !== group) continue;
        candidates.push(record);
        break;
      }
    });
    const ids = await Promise.all(candidates.map(async ({ data }) =>
      await idOf(data?.node) ?? await idOf(data?.Data) ?? await idOf(data)
      ?? [data?.guid, data?.FGuid, data?.connectionGuid, data?.ConnectionGuid, data?.objectGuid, data?.nodeGuid, data?.id]
        .map(guid).find(Boolean)));
    if (guard()[1] !== view || tree.getStore()?.getRoot?.() !== treeRoot || store.isLoading?.()) return null;
    const treeText = '[data-tid$=";TreeText"]';
    const matches = candidates.filter((_, index) => ids[index] === palette.card.output.connection_id);
    const title = palette.card.title;
    const sameTitles = matches.length ? [] : candidates.filter(record => record.parentNode === group
      && (record.data?.text === title || record.data?.Title === title
        || rowFor(record)?.querySelector(treeText)?.textContent.trim() === title));
    const record = matches.length === 1 ? matches[0]
      : !matches.length && sameTitles.length === 1 && !ids[candidates.indexOf(sameTitles[0])] ? sameTitles[0] : null;
    if (!record || (palette.record && (palette.record !== record || palette.treeRoot !== treeRoot))) return null;
    const parents = [];
    for (let parent = record.parentNode; parent && parent !== group; parent = parent.parentNode) parents.unshift(parent);
    if (!parents.every(expand)) return null;
    if (!palette.record) {
      palette.record = record;
      palette.treeRoot = treeRoot;
      tree.ensureVisible?.(record, { animate: false });
    }
    const row = rowFor(record);
    if (!row && !palette.refreshed && render.refresh) {
      palette.refreshed = true;
      render.refresh();
    }
    const visibleRow = row && ui.hitPoint(row);
    const rect = visibleRow && row.getBoundingClientRect();
    const bounds = rect && [rect.x, rect.y, rect.width, rect.height];
    const stable = row === palette.row && bounds && same(bounds, palette.rowBounds);
    palette.row = row;
    palette.rowBounds = bounds;
    if (!stable) return null;
    const text = ui.one(ui.all(treeText, row));
    return selector(text) ?? selector(row);
  };

  const addedReference = async (view, graph, canvas, { target, place }) => {
    const diagram = view.FDiagram;
    const added = graphDelta(diagram);
    if (!added) return null;
    const data = await added.GetData?.();
    const source = await referenceSource(added, data);
    const id = await idOf(source);
    if (guard()[1] !== view || ui.classifyOverlays().hasBlockingOverlay) return null;
    ui.need(graphDelta(diagram) === added, 'New SQLite reference changed');
    if (!source) return null;
    ui.need(id === palette.card.output.connection_id && added.FIconCls === sqliteIcon, 'SQLite reference source changed');
    const ports = portObjects(added);
    const drawing = ports.length === 1 && shape(graph, ports[0].FCell);
    if (!drawing || !canvas.contains(drawing) || !tid(drawing)?.endsWith(';Output_Connection-0')) return null;
    const position = geometry(added);
    const occupied = diagram.FNodes.FCollection.filter(node => node !== added && node.FCell?.geometry).map(geometry);
    const free = ({ x, y }) => occupied.every(r => x + position.width + 16 <= r.x || r.x + r.width + 16 <= x
      || y + position.height + 16 <= r.y || r.y + r.height + 16 <= y);
    const box = canvas.getBoundingClientRect(), port = drawing.getBoundingClientRect();
    const left = Math.max(0, box.x), top = Math.max(0, box.y);
    const right = Math.min(globalThis.innerWidth, box.x + (canvas.clientWidth || box.width));
    const bottom = Math.min(globalThis.innerHeight, box.y + (canvas.clientHeight || box.height));
    const px = port.x + port.width / 2, py = port.y + port.height / 2;
    const { scale, translate } = graph.view;
    const originX = box.x - (canvas.scrollLeft ?? 0) + translate.x * scale;
    const originY = box.y - (canvas.scrollTop ?? 0) + translate.y * scale;
    const bodyX = originX + position.x * scale, bodyY = originY + position.y * scale;
    const minCoord = 64, maxCoord = 10000;
    const inBounds = ({ x, y }) => x >= minCoord && x <= maxCoord && y >= minCoord && y <= maxCoord;
    if (inBounds(position) && bodyX >= left && bodyY >= top
      && bodyX + position.width * scale <= right && bodyY + position.height * scale <= bottom
      && px >= left && px < right && py >= top && py < bottom && free(position) && ui.hitPoint(drawing))
      return { node_id: added.FGuid };
    if (!place) return null;
    ui.need(scale > 0 && graph.isCellMovable(added.FCell), 'SQLite reference cannot be moved');
    const offsetX = px - bodyX, offsetY = py - bodyY;
    const minX = (left + 8 - originX - Math.min(0, offsetX)) / scale;
    const minY = (top + 8 - originY - Math.min(0, offsetY)) / scale;
    const maxX = (right - 8 - originX - Math.max(position.width * scale, offsetX)) / scale;
    const maxY = (bottom - 8 - originY - Math.max(position.height * scale, offsetY)) / scale;
    const boundMinX = Math.max(minCoord, minX), boundMaxX = Math.min(maxCoord, maxX);
    const boundMinY = Math.max(minCoord, minY), boundMaxY = Math.min(maxCoord, maxY);
    const consumer = geometry(graphNodes(diagram).find(node => node.FGuid === target));
    const preferredX = consumer.x - position.width - 32;
    // A free position closest to the consumer can be found at the viewport or obstacle boundaries.
    const axes = (min, max, preferred, edges) => [...new Set([min, max, preferred, ...edges])]
      .filter(value => value >= min && value <= max);
    const xs = axes(boundMinX, boundMaxX, preferredX, occupied.flatMap(r => [r.x - position.width - 16, r.x + r.width + 16]));
    const ys = axes(boundMinY, boundMaxY, consumer.y, occupied.flatMap(r => [r.y - position.height - 16, r.y + r.height + 16]));
    let best, distance = Infinity;
    for (const x of xs) for (const y of ys) {
      const cost = Math.abs(x - preferredX) + Math.abs(y - consumer.y);
      if (cost < distance && free({ x, y })) {
        best = { x, y };
        distance = cost;
      }
    }
    ui.need(best, 'No free SQLite reference position in the visible scenario');
    graph.moveCells([added.FCell], best.x - position.x, best.y - position.y);
    return { placed: true };
  };

  const readCards = async (view, verifyCancellation) => {
    const store = view.Store;
    const source = ext.GetStoreSource(store);
    const read = () => {
      if (store?.isLoading?.() || store?.updating > 0 || store?.getRemoteFilter?.()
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
    if (task.parameters.confirm_action === 'cancel') {
      cardState = records.map(({ data }) => [
        data.IconCls, data.Title, data.ConnectionPath, data.ConnectionStatus, data.Deletable, data.GeneratedTitle,
      ]);
      if (verifyCancellation) ui.need(same(cardState, cardOpening.inventory), 'Connection inventory changed during cancellation');
    }
    rows = inventory;
    return inventory.map(r => r.output).sort((a, b) => a.connection_id.localeCompare(b.connection_id));
  };

  const readGraph = async (view, graph, canvas, inventory, expectedModal) => {
    const diagram = view.FDiagram;
    const nativeNodes = diagram.FNodes?.FCollection;
    const nativeLinks = diagram.FLinks?.FCollection;
    ui.need(Array.isArray(nativeNodes) && nativeNodes.length <= 200 && Array.isArray(nativeLinks)
      && nativeLinks.length <= 400 && !graph.isMouseDown && !view.FCreateDraggedNodeStarted, 'Graph unavailable');
    const nodes = [...nativeNodes];
    const links = [...nativeLinks];
    const byId = new Map(nodes.map(node => [node.FGuid, node]));
    ui.need(byId.size === nodes.length && nodes.every(n => typeof n.FGuid === 'string' && n.FCell), 'Graph node identity unavailable');
    const paths = new Map();
    const nodeState = await Promise.all(nodes.map(async n => {
      const icon = n.FIconCls;
      const ports = portObjects(n);
      const consumerType = icon === 'bg-vendor-icon-dbimport' ? 'imports.database'
        : icon === 'bg-vendor-icon-dbexport' ? 'exports.database' : null;
      const consumer = consumerType && ports.some(p => portName(graph, canvas, p) === 'Input_Connection-0');
      const canvasLabel = n.FLabel?.FRawValue;
      const sqlite = icon === sqliteIcon;
      const port = ports.length === 1 && portName(graph, canvas, ports[0]);
      const reference = ['Output_Connection-0', 'Output_Undefined-0'].includes(port);
      if (!sqlite) return { node_id: n.FGuid, icon, reference,
        ...(consumer ? { consumer: { node_id: n.FGuid, node_type: consumerType, label: safeLabel(canvasLabel) } } : {}) };
      ui.need(reference, 'SQLite reference output unavailable');
      const data = port === 'Output_Undefined-0' ? n.data : await n.GetData?.() ?? n.data;
      const source = port === 'Output_Connection-0' ? await referenceSource(n, data) : await (data?.SourceNode ?? n.SourceNode);
      const connection_id = await idOf(source);
      const originalSource = connection_id ?? await idOf(data?.SourceNodeId);
      const cardRow = inventory?.find(row => row.output.connection_id === originalSource);
      const cardPath = cardRow?.path ?? await source?.ConnectionPath ?? '';
      paths.set(n.FGuid, rows?.find(row => row.output.connection_id === originalSource)?.path ?? cardPath);
      const orphaned = port === 'Output_Undefined-0' || ports[0]?.FSubType === 0 || ports[0]?.SubType === 0 || !connection_id;
      const moduleLabel = await source?.ParentNode?.ParentNode?.DisplayName
        ?? (cardRow && !orphaned ? task.workflowRef.navigation_path?.at(-2)?.label : null);
      const label = safeLabel(canvasLabel, cardPath);
      const module_label = safeLabel(moduleLabel, cardPath);
      return { node_id: n.FGuid, icon, sqlite, reference, label, port, connection_id: originalSource,
        orphaned, locked: n.FLocked === true, module_label,
        ...((canvasLabel && label === null) || (moduleLabel && module_label === null) ? { label_redacted: true } : {}),
        card_active: await source?.Active === true };
    }));
    const linkState = links.map(link => {
      const from = link.FSourcePort, to = link.FTargetPort, cell = link.FCell;
      const drawing = shape(graph, cell);
      const linkTid = tid(drawing);
      const fromTid = portTid(graph, canvas, from), toTid = portTid(graph, canvas, to);
      const body = linkTid?.split(';Graph;')[1];
      const [src, output, dst, input] = body?.split('|') ?? [];
      const graphPrefix = linkTid?.slice(0, linkTid.indexOf(';Graph;') + 7);
      ui.need(typeof linkTid === 'string' && !sensitive(linkTid) && typeof link.FGuid === 'string'
        && src && dst && body === [src, output, dst, input].join('|') && byId.get(from?.parent?.FGuid) === from?.parent
        && byId.get(to?.parent?.FGuid) === to?.parent && cell?.source === from?.FCell && cell?.target === to?.FCell
        && canvas.contains(drawing) && fromTid === graphPrefix + src + ';' + output && toTid === graphPrefix + dst + ';' + input,
      'Graph link endpoints unavailable');
      if (input === 'Input_Connection-0') ui.need(safeLinkTid(linkTid, paths.get(from.parent.FGuid)), 'Public link ID unavailable');
      return { id: link.FGuid, source: from.parent.FGuid, output, target: to.parent.FGuid, input, tid: linkTid };
    }).sort((a, b) => a.id.localeCompare(b.id));
    ui.need(new Set(linkState.map(l => l.id)).size === links.length, 'Ambiguous graph links');
    if (guard()[1] !== view || diagram.FmxGraph !== graph || !ui.visible(canvas)
      || ui.classifyOverlays({ expectedModal, ownedWizard: expectedModal ? view.FView.el.dom : undefined }).hasBlockingOverlay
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
      const button = box.msgButtons?.[name];
      const element = button?.el?.dom;
      const buttonName = /^msgbox(?:-\d+)?;tlb;(yes|no)$/.exec(tid(element))?.[1];
      const matches = element && dialog.contains(element) && ui.native(element) === button
        && button.disabled === false && ui.text(element) === label && buttonName === name;
      return [name, matches ? selector(element) : null];
    }));
    return Object.values(buttons).every(Boolean) ? buttons[answer] : null;
  };
  const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

  return async (phase, value) => {
    if (phase === 'paletteRelease') {
      if (palette) palette.layout.animate = palette.animate;
      return true;
    }
    const restoringPalette = phase === 'paletteRestore' || phase === 'paletteMenuOpen';
    const [where, view] = guard(restoringPalette ? task.deadline + 2500 : task.deadline);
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
      const control = dialogControl(root, graphOpening, value.answer, { yes: 'Удалить', no: 'Нет' },
        graphOpening.kind === 'edge' ? 'Удалить выделенную связь?' : 'Удалить выделенный узел?');
      if (!control || value.answer !== 'yes') return control;
      return same(await readGraph(view, graph, canvas, undefined, globalThis.Ext.Msg.el.dom), graphOpening.expected)
        ? control : null;
    }
    if (phase.startsWith('palette')) return scenario ? runPalette(phase, view, root, overlay) : null;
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
      if (phase === 'inventory') return readCards(view, value === 'cancel');
      if (phase === 'captureCard') {
        if (!await readCards(view)) return null;
        target = rows.find(row => row.output.connection_id === task.parameters.connection_id);
        ui.need(rowMatches(), 'SQLite deletion unavailable');
        const priorSelection = selection(list);
        ui.need(Array.isArray(priorSelection), 'Connection selection unavailable');
        cardOpening = { view, prior: globalThis.Ext.Msg?.cfg, selection: [...priorSelection], inventory: cardState };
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
    if (phase === 'dragIdle') return drag?.graph === graph && !graph.isMouseDown;
    if (phase === 'addedReference') return addedReference(view, graph, canvas, value);
    if (phase === 'inspectionGraph') return readGraph(view, graph, canvas, rows);
    const node = id => view.FDiagram.FNodes.FCollection.find(n => n.FGuid === id);
    if (phase === 'points' || phase === 'selectRemoval') {
      ui.need(same(await readyGraph(), value.expected), 'Graph changed before gesture');
      if (phase === 'points') {
        const endpoint = (id, name) => portObjects(node(id)).find(p => portName(graph, canvas, p) === name);
        const input = endpoint(value.target, 'Input_Connection-0');
        const output = value.source ? endpoint(value.source, 'Output_Connection-0') : null;
        const to = input && ui.hitPoint(shape(graph, input.FCell));
        const from = output && ui.hitPoint(shape(graph, output.FCell));
        if (!to || (value.source && !from)) return null;
        const inputTid = portTid(graph, canvas, input);
        const outputTid = portTid(graph, canvas, output);
        const sourceState = value.expected.nodes.find(n => n.node_id === value.source);
        const cardPath = rows?.find(row => row.output.connection_id
          === (sourceState?.connection_id ?? task.parameters.connection_id))?.path;
        ui.need(safeLinkTid(inputTid, cardPath) && (!output || safeLinkTid(outputTid, cardPath)),
          'Public link endpoints unavailable');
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
      if (!enabled(drawing)) return null;
      const { x, y, width, height } = drawing.getBoundingClientRect();
      if (!(width > 0 && height > 0)) return null;
      const point = { x: x + width / 2, y: y + height / 2 };
      return { point, ready: handler.error == null && handler.marker?.validState?.cell === targetCell };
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
    const headerTid = treeTid + ';headercontainer';
    const inspector = () => exact(inspectorTid, inspectorRoot);
    const activeInspectorItem = pi => pi.View?.getLayout?.()?.getActiveItem?.();
    const queueIdle = scope => !scope || Object.getOwnPropertySymbols(scope)
      .filter(sym => sym.description === 'LockQueue')
      .every(sym => scope[sym]?.IsEmpty === true && !scope[sym]?.FLast);
    const isOpen = () => {
      const panel = inspector();
      const pi = view.FPropertyInspector;
      if (!panel || !pi || pi.IsDisposed?.() || view.Items?.btnTogglePropInspector?.pressed !== true) return false;
      const stub = pi.Items?.cntStubView;
      return Boolean((stub && activeInspectorItem(pi) === stub) || exact(headerTid, panel));
    };
    const propertyTree = panel => {
      const header = ui.native(exact(headerTid, panel));
      return ui.native(exact(treeTid, panel)) ?? header?.up?.('treepanel');
    };
    const graphObjects = () => [...view.FDiagram.FNodes.FCollection, ...view.FDiagram.FLinks.FCollection];
    if (phase === 'captureInspector') {
      const byCell = new Map(graphObjects().map(object => [object.FCell, object.FGuid]));
      const cells = graphSelection();
      inspectorOpening = { open: isOpen(), selection: cells.map(cell => [cell, byCell.get(cell)]) };
      if (inspectorOpening.open) {
        const pi = view.FPropertyInspector;
        const activeItem = activeInspectorItem(pi);
        const stub = Boolean(pi.Items?.cntStubView && activeItem === pi.Items.cntStubView);
        Object.assign(inspectorOpening, {
          stub, activeItem, modelNode: stub ? null : pi.FModelNode, binder: !stub && Boolean(pi.FPropBinder),
        });
      }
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
      const matchesSelection = selected => selected.length === cells.length && selected.every((cell, i) => cell === cells[i]);
      if (!matchesSelection(graphSelection())) graph.setSelectionCells(cells);
      if (!matchesSelection(graphSelection())) return null;
      if (!inspectorOpening.open) return true;

      const pi = view.FPropertyInspector;
      if (!pi || !queueIdle(pi.View) || !queueIdle(pi)) return null;
      const activeItem = activeInspectorItem(pi);
      if (inspectorOpening.stub) {
        const stub = pi.Items?.cntStubView;
        const panel = inspector();
        return stub && activeItem === stub && pi.FModelNode == null && !pi.FPropBinder
          && panel && !exact(headerTid, panel) ? true : null;
      }
      const modelNode = inspectorOpening.modelNode;
      const modelMatches = pi.FModelNode == null || modelNode == null
        ? pi.FModelNode == null && modelNode == null
        : globalThis.bg?.ObjectEqualsCached?.(pi.FModelNode, modelNode) === true;
      return activeItem === inspectorOpening.activeItem && modelMatches
        && Boolean(pi.FPropBinder) === inspectorOpening.binder ? true : null;
    }
    if (phase === 'inspectorToggle') return selector(toggle);
    if (phase === 'selectPropertyNode') {
      const cell = node(value)?.FCell;
      ui.need(cell, 'Property node unavailable');
      const panel = inspector();
      if (!panel || !isOpen()) return null;
      if (!singleton(cell)) graph.setSelectionCell(cell);
      if (!singleton(cell)) return null;
      propertySelection = { id: value, cell };
      return true;
    }
    if (phase === 'properties') {
      const targetNode = node(value);
      const selection = propertySelection;
      const selected = () => selection?.id === value && node(value)?.FCell === selection.cell
        && singleton(selection.cell);
      if (!selected()) return null;
      const pi = view.FPropertyInspector;
      const inspectorReady = () => pi && view.FPropertyInspector === pi && !pi.IsDisposed?.()
        && view.Items?.btnTogglePropInspector?.pressed === true
        && queueIdle(pi.View) && queueIdle(pi)
        && pi.Items?.trpInspector && activeInspectorItem(pi) === pi.Items.trpInspector
        && pi.FPropBinder && pi.FModelNode != null;
      if (!inspectorReady()) return null;
      const targetData = await targetNode?.GetData?.() ?? targetNode?.data;
      if (guard()[1] !== view || view.FDiagram.FmxGraph !== graph || propertySelection !== selection
        || !selected() || !inspectorReady() || !targetData
        || globalThis.bg?.ObjectEqualsCached?.(pi.FModelNode, targetData) !== true) return null;
      const panel = inspector();
      if (!panel) return null;
      const tree = propertyTree(panel);
      const store = pi.FTreeStore ?? tree?.getStore?.();
      if (!ui.visible(tree?.el?.dom) || !panel.contains(tree.el.dom)
        || !store || store.updating || store.isLoading?.()) return null;
      const grid = tree.getView?.();
      const records = store.getRange?.() ?? [];
      const collapsed = records.filter(record => record.isLeaf?.() === false
        && record.isExpanded?.() === false && ui.visible(grid?.getNode?.(record)));
      if (collapsed.length) {
        for (const record of collapsed) if (!record.isLoading?.()) record.expand(false);
        return null;
      }
      if (records.some(record => record.isLoading?.())) return null;
      const sqlite = targetNode.FIconCls === sqliteIcon;
      const booleans = /^(?:true|false|да|нет)$/i;
      const allowed = sqlite ? {
        'Локаль': /^[\p{L}\p{M} ()_.-]+$/u,
        'Бинарное сравнение строковых уникальных значений': booleans,
      } : {
        'Тип строки запроса': /^(?:Имя таблицы\/представления|Таблица|Таблица\/представление|Выбор таблицы|Запрос|SQL(?:[ -]запрос)?)$/i,
        'Тайм-аут импорта (с)': /^-?\d+$/,
        'Игнорировать ошибки': booleans,
        'Извлекать всё': booleans,
        'Формировать метки полей из описаний': booleans,
      };
      const values = records.flatMap(record => {
        const row = grid?.getNode?.(record);
        if (!ui.visible(row) || (grid.getRecord && grid.getRecord(row) !== record)) return [];
        const cells = ui.all('.x-grid-cell-inner', row);
        const name = ui.text(cells[0])
          || (record.get?.('text') ?? record.data?.text ?? record.get?.('name') ?? record.data?.name);
        if (!Object.hasOwn(allowed, name)) return [];
        const raw = record.get?.('TuneValue') ?? record.data?.TuneValue ?? record.get?.('value') ?? record.data?.value;
        const rendered = ui.text(cells[1]) || (['string', 'number', 'boolean'].includes(typeof raw) ? String(raw) : null);
        return [{ name, value: safeLabel(rendered) && allowed[name].test(rendered) ? rendered : null }];
      });
      if (!values.length) return null;
      if (!sqlite) {
        return values.some(row => row.name === 'Тип строки запроса') ? { node_id: value, values } : null;
      }
      const locale = values.find(row => row.name === 'Локаль');
      const binary = values.find(row => row.name === 'Бинарное сравнение строковых уникальных значений');
      const normalized = binary?.value?.toLowerCase();
      if (!locale || !['true', 'false', 'да', 'нет'].includes(normalized)) return null;
      return { node_id: value, locale: locale.value, binary_unique_string_comparison: ['true', 'да'].includes(normalized) };
    }
    return null;
  };
}

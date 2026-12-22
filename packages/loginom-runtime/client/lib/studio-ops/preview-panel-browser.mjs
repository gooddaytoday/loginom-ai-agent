export async function panelSurface(rt, {command, operationId, p, arg}) {
  const {app, prep, model, active, prefix, prepare} = rt.requireSession({writable: false, allowNested: true});
  const {need, native, one, all, exact, visible, text, hitPoint} = rt;
  const root = prefix + ';ModelForm;';
  const control = suffix => one(exact(root + suffix), suffix);
  const tid = el => el?.getAttribute('data-tid') ?? '';
  const matching = (scope, pattern) => scope ? all('[data-tid]', scope).filter(el => pattern.test(tid(el))) : [];
  const suffix = (scope, name) => one(matching(scope, new RegExp('(?:^|;)' + name + '$')), name);
  const diagram = model?.FDiagram, graph = diagram?.FmxGraph;
  const canvas = control('cmpDiagram'), nodes = diagram?.FNodes?.FCollection;
  need(canvas && graph?.container === canvas && Array.isArray(nodes), 'PREVIEW_PANEL_SCENARIO_REQUIRED');

  const manager = model.FPreviewManager, form = manager?.FPreviewForm;
  const formEl = form?.FView?.el?.dom;
  const window = control('PreviewWindow'), win = native(window);
  const panels = document.querySelectorAll(`[data-tid=${JSON.stringify(root + 'pnlDown')}]`);
  const panel = one([...panels].filter(el => el.isConnected), 'pnlDown'), panelCmp = native(panel);
  const inViewport = el => {
    const {x, y, width, height} = el.getBoundingClientRect();
    return width > 0 && height > 0 && x < innerWidth && y < innerHeight && x + width > 0 && y + height > 0;
  };
  const windowOpen = Boolean(window && win && win.hidden !== true && !window.classList.contains('x-hidden-offsets')
    && inViewport(window) && manager?.FPreviewVisible === true && visible(formEl) && window.contains(formEl));
  const collapsed = Boolean(panelCmp?.collapsed || panel?.classList.contains('x-collapsed'));
  const panelOpen = Boolean(panel && !collapsed && panelCmp?.hidden !== true && visible(formEl) && panel.contains(formEl));
  const previewOpen = windowOpen || panelOpen;
  const maxTool = windowOpen ? control('PreviewWindow;p.h;maximize') : null;
  const maximized = windowOpen && (win.maximized === true || window.classList.contains('x-window-maximized')
    || native(maxTool)?.type === 'restore' || maxTool?.classList.contains('x-tool-restore')
    || Boolean(maxTool?.querySelectorAll('.x-tool-restore').length));
  const placement = windowOpen ? (maximized ? 'maximized' : 'window') : panelOpen ? 'docked_bottom' : 'closed';
  const overlays = rt.classifyOverlays({prep, expectedModal: windowOpen ? window : null});
  const portMenu = one(exact('mn'), 'port menu');
  const menuItemDisabled = el => Boolean(el.disabled || native(el)?.disabled === true
    || el.closest('.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"]'));
  const menuShown = portMenu && model.FPortContextMenu?.el?.dom === portMenu && native(portMenu) === model.FPortContextMenu;
  const foreignDialog = overlays.foreignDialogs.some(el => el !== window || (win?.hidden !== true
    && !el.classList.contains('x-hidden-offsets') && inViewport(el)));
  const foreignMenu = overlays.menus.some(el => !menuShown || el !== portMenu);
  const blocked = overlays.blockingMasks.length > 0;

  const ports = node => (node?.FPorts ?? []).flatMap(group => group.FCollection ?? []);
  const drawing = cell => graph.view.getState(cell)?.shape?.node;
  const portTag = port => tid(drawing(port.FCell)) || diagram.TestIdentifier?.GetId?.(port.FCell) || '';
  const kindOf = port => {
    const tag = /;(?:Input|Output)_(DataTree|Data|Var|Order)(?:-\d+)?$/.exec(portTag(port))?.[1];
    if (tag) return {DataTree: 'tree', Data: 'table', Var: 'variables', Order: 'order'}[tag];
    if (port.FSubType === 1) return 'table';
    if (port.FSubType === 3) return 'variables';
    if (port.FSubType === 9) return 'order';
    if ([4, 10].includes(port.FSubType)) return null;
    return Number.isInteger(port.FSubType) && port.FGuid ? 'tree' : null;
  };
  const selection = graph.getSelectionCells();
  const selectedNodes = selection.map(cell => nodes.find(node => node.FCell === cell
    || (node.FCell === cell.parent && ports(node).some(port => port.FCell === cell)))).filter(Boolean);
  const selectedIds = [...new Set(selectedNodes.map(node => node.FGuid))];
  const soleNode = selectedIds.length === 1 ? selectedNodes[0] : null;
  const selectedPorts = ports(soleNode).filter(port => selection.includes(port.FCell));
  const selectedPort = selectedPorts.length === 1
    && selection.every(cell => cell === soleNode.FCell || cell === selectedPorts[0].FCell)
    ? selectedPorts[0] : null;
  const inspector = control('PropertyInspector');
  const inspectorVisible = Boolean(inspector && native(inspector)?.hidden !== true && inViewport(inspector));
  const focus = document.activeElement;
  const previewRoot = windowOpen ? window : panelOpen ? formEl : null;
  const inside = Boolean(previewRoot?.contains(focus));
  const cellSelector = '.x-grid-cell,.x-grid-item-focused,.x-grid-cell-selected';
  const field = inside ? [focus, ...ancestors(focus)].find(el => /;fld(?:RowNumber|DisplayNameSearch|NameSearch)$/.test(tid(el))) : null;
  function* ancestors(element) {
    for (let parent = element?.parentElement; parent && parent !== previewRoot; parent = parent.parentElement) yield parent;
  }
  const fieldName = tid(field).split(';').at(-1);
  const focusKind = !inside ? 'none' : fieldName === 'fldRowNumber' ? 'row_number'
    : ['fldDisplayNameSearch', 'fldNameSearch'].includes(fieldName) ? 'search'
      : focus.closest(cellSelector) || focus.closest('.x-grid-view,.x-grid-item') ? 'cell'
        : focus.closest('.x-toolbar,.x-tab-bar,.x-panel-header,.x-window-header') ? 'toolbar' : 'window';
  const statusLabels = previewOpen ? matching(formEl, /;PreviewForm;pnl(?:-\d+)?;(?:cnt;)?label$/) : [];
  const message = statusLabels.map(text).find(value =>
    /Выберите активный узел|У этого узла нет выходных портов|Узел не активирован/i.test(value)) ?? '';
  const tabEls = previewOpen ? matching(formEl, /;PreviewForm;p\.h;t\.br;tb(?:-\d+)?$/) : [];
  const tabs = tabEls.map((el, index) => {
    const tab = native(el);
    return {index, title: tab?.getText?.() ?? text(el), active: el.classList.contains('x-tab-active')};
  });
  const canvasCell = (x, y) => {
    const box = canvas.getBoundingClientRect();
    return graph.getCellAt(x - box.x + (canvas.scrollLeft ?? 0), y - box.y + (canvas.scrollTop ?? 0));
  };
  const findPoint = (el, accepts) => {
    if (!el || !inViewport(el)) return null;
    const {x, y, width, height} = el.getBoundingClientRect();
    for (const fraction of [0.5, 0.1, 0.9, 0.25, 0.75]) {
      for (const vertical of [0.5, 0.1, 0.9, 0.25, 0.75]) {
        const px = x + width * fraction, py = y + height * vertical;
        if (px >= 0 && py >= 0 && px < innerWidth && py < innerHeight && accepts(px, py, document.elementFromPoint(px, py))) {
          return {x: px, y: py};
        }
      }
    }
    return null;
  };
  const checkExport = node => need(!['bg-vendor-icon-exporttextfile', 'bg-vendor-icon-exportexcelfile',
    'bg-vendor-icon-exportnative'].includes(node?.FIconCls), 'SCENARIO_EXPORT_PREVIEW_FORBIDDEN');
  const lastPreviewNode = form?.FCurrentPreviewNode ?? manager?.FShowDataLastCall?.Node;
  const portTarget = (node, input) => {
    const order = p.port_kind === 'order';
    const orderPort = order && (input ? node.GetOrderInputPort?.() : node.GetOrderOutputPort?.());
    const matches = (orderPort ? [orderPort] : ports(node)).filter(port =>
      port.parent === node && port.FCell?.parent === node.FCell && port.FType === (input ? 0 : 1)
      && (p.port_kind ? kindOf(port) === p.port_kind : ['table', 'variables', 'tree'].includes(kindOf(port))));
    if (!p.port_kind || order || p.port_index === undefined) return matches[p.port_index ?? 0];
    const indexed = matches.filter(port => port.FPortIndex === p.port_index);
    return matches.some(port => Number.isInteger(port.FPortIndex)) ? one(indexed, 'port index') : matches[p.port_index];
  };
  const menuOwner = arg => menuShown && !foreignMenu && model.FCurrentPortMenu?.FGuid === arg;
  if (command === 'menu_open') return Boolean(menuShown);
  need(!foreignDialog && !foreignMenu, 'PREVIEW_PANEL_OVERLAY');
  if (command === 'read_menu' || command === 'invoke_menu' || command === 'dismiss_menu') {
    if (command === 'dismiss_menu' && !menuShown) return false;
    if (!menuShown) return null;
    need(menuOwner(arg) && !blocked, 'PREVIEW_PANEL_MENU_OWNER');
    const items = matching(portMenu, /^mn;/).filter(el => native(el)?.isXType?.('menuitem')
      || el.matches('.x-menu-item,[role="menuitem"]') || /^mn;mni[^;]+$/.test(tid(el)));
    if (command === 'dismiss_menu') return true;
    const item = name => one(items.filter(el => tid(el) === 'mn;' + name), name);
    if (command === 'invoke_menu') {
      const show = item('mniShowDataPreview');
      need(show && !menuItemDisabled(show), 'PREVIEW_PANEL_MENU_UNAVAILABLE');
      show.click();
      return true;
    }
    return {
      items: items.map(el => ({tid: tid(el), label: native(el)?.text ?? text(el), disabled: menuItemDisabled(el)})),
      has_preview: Boolean(item('mniShowDataPreview')), has_configure: Boolean(item('mniConfigurePort')),
      has_rename: Boolean(item('mniEditPortDisplayName')), has_delete: Boolean(item('mniDeletePort')),
    };
  }
  if (command === 'snapshot' || command === 'record' || command === 'verify') {
    if (blocked || menuShown) return null;
    const activeNode = previewOpen ? form?.FCurrentPreviewNode : null;
    const activePort = previewOpen ? form?.FCurrentPreviewPort : null;
    const activeKind = activePort && kindOf(activePort);
    const dataset = previewOpen ? suffix(formEl, 'DataSetForm') : null;
    const data = native(dataset)?.Controller;
    const grid = suffix(dataset, 'grdDataTable'), record = suffix(dataset, 'grdDataForm');
    const variables = previewOpen ? suffix(formEl, 'grdValuePreview') : null;
    const tree = previewOpen ? suffix(formEl, 'trpTreePreview') : null;
    const varStore = native(variables)?.getStore?.(), treeStore = native(tree)?.getStore?.();
    const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
    const summary = {
      row_count: count(data?.FDataTable?.FTotalRowCount),
      column_count: count(data?.FColumnInfosStore?.getCount?.()),
      variable_count: count(varStore?.getTotalCount?.() ?? varStore?.getCount?.()),
      visible_tree_rows: count(treeStore?.getCount?.() ?? (tree ? all('.x-grid-row', tree).length : null)),
    };
    const inactive = /Узел не активирован/i.test(message);
    const noSelection = /Выберите активный узел|У этого узла нет выходных портов/i.test(message) && !tabs.length;
    const view = record ? 'form' : grid ? 'grid' : variables ? 'variables' : tree ? 'tree' : null;
    const expectedKind = view === 'grid' || view === 'form' ? 'table' : view;
    if (previewOpen && !noSelection && (!activeNode || !activePort || tabs.filter(tab => tab.active).length !== 1)) return null;
    if (previewOpen && !inactive && !noSelection && (!view || activeKind !== expectedKind
        || data && (data.FModelNode !== activeNode.data || summary.row_count === null || !summary.column_count
          || data.FColumnInfosStore?.isLoading?.())
        || varStore?.isLoading?.() || treeStore?.isLoading?.())) return null;
    if (inactive && view) return null;
    const state = !previewOpen ? 'closed' : noSelection ? 'no_selection' : inactive ? 'inactive'
      : summary.row_count === 0 && summary.column_count > 0 ? 'empty_table' : 'ready';
    const setting = async key => {
      for (const storage of [app.previewStorage, globalThis.bg?.UserStorage]) {
        const read = storage?.get ?? storage?.getItem ?? storage?.Get;
        const value = await (storage?.[key] ?? read?.call(storage, key));
        if (value !== undefined && value !== null) return value;
      }
    };
    const enabled = await setting('PreviewEnabled'), position = await setting('PreviewPosition_v2');
    const storedPosition = position === '0' || position === '1' || position === '2' ? Number(position) : position;
    const title = windowOpen ? win.getTitle?.() ?? win.title : text(suffix(previewRoot, 'PreviewForm;p.h;p.t'));
    const output = {
      document_id: p.document_id, workflow_id: p.workflow_id, action: p.action, package_saved: false,
      execution_started: false, visible: previewOpen, placement, panel_collapsed: collapsed,
      stored_enabled: [true, 1, '1', 'true'].includes(enabled),
      stored_position: [0, 1, 2].includes(storedPosition) ? storedPosition : 0,
      inspector_visible: inspectorVisible, state, status_message: message,
      active_node_id: noSelection ? null : activeNode?.FGuid ?? null,
      active_port_guid: noSelection ? null : activePort?.FGuid ?? null,
      active_port_kind: !noSelection && ['table', 'variables', 'tree'].includes(activeKind) ? activeKind : null,
      title: title || tabs.find(tab => tab.active)?.title || '', tabs, view_kind: view, summary,
      focused_inside: inside, focused_control: focusKind, selected_canvas_nodes: selectedIds,
    };
    if (command === 'record') {
      const saved = {...output, ...(arg.output.menu ? {menu: arg.output.menu} : {})};
      if (JSON.stringify(saved) !== JSON.stringify(arg.output)) return null;
      prepare.previewPanelProof = {operationId, active, output: saved};
    }
    if (command === 'verify') {
      const proof = prepare.previewPanelProof;
      if (proof?.operationId !== operationId || proof.active !== active) return null;
      const observed = {...output, ...(proof.output.menu ? {menu: proof.output.menu} : {})};
      return JSON.stringify(observed) === JSON.stringify(proof.output) ? observed : null;
    }
    return {output, selected_port: selectedPort?.FGuid ?? null};
  }
  need(!blocked && !menuShown, 'PREVIEW_PANEL_OVERLAY');

  if (command === 'check_open_target') {
    for (const node of selectedNodes) checkExport(node);
    const ids = p.node_ids ?? (p.node_id ? [p.node_id] : null);
    let targetPort;
    for (const id of ids ?? []) {
      const node = one(nodes.filter(node => node.FGuid === id), 'canvas node');
      need(node, 'PREVIEW_PANEL_NODE_MISSING');
      checkExport(node);
      if (p.node_id === id && (p.port_kind || p.port_index !== undefined || p.port_direction)) {
        targetPort = portTarget(node, p.port_direction === 'input');
        need(targetPort?.FGuid, 'PREVIEW_PANEL_PORT_MISSING');
      }
    }
    const usesLastPreview = ids ? ids.length === 0 : selectedNodes.length === 0 || p.keep_selection === false;
    if (usesLastPreview || p.keep_focus) checkExport(lastPreviewNode);
    return {
      port_guid: targetPort?.FGuid ?? null,
      port_selected: Boolean(p.port_direction !== 'input' && targetPort && selectedPort
        && soleNode.FGuid === p.node_id && selectedPort.FCell === targetPort.FCell),
    };
  }
  if (command === 'check_active_target') {
    checkExport(form?.FCurrentPreviewNode);
    return true;
  }
  if (command === 'target') {
    const nodeId = arg.node ?? p.node_id;
    const node = nodeId ? one(nodes.filter(node => node.FGuid === nodeId), 'canvas node') : null;
    if (nodeId) need(node, 'PREVIEW_PANEL_NODE_MISSING');
    if (arg.preview || (p.action === 'select_canvas' && previewOpen)) checkExport(node);
    const port = arg.port ? portTarget(node, p.port_direction === 'input') : null;
    if (arg.port) need(port?.FGuid, 'PREVIEW_PANEL_PORT_MISSING');
    const cell = port?.FCell ?? node?.FCell;
    const shape = cell ? drawing(cell) : canvas;
    const button = '.x-btn,[role="button"],input,button,[role="menuitem"]';
    const point = findPoint(shape, (x, y, hit) => canvas.contains(hit) && !hit.closest(button)
      && (cell ? canvasCell(x, y) === cell : !canvasCell(x, y)));
    if (!point && arg.probe && windowOpen && visible(shape) && inViewport(shape)) {
      return {covered: true, guid: port.FGuid};
    }
    need(point, 'PREVIEW_PANEL_CANVAS_TARGET_UNAVAILABLE');
    return {...point, guid: port?.FGuid ?? null, hasOutputs: !arg.port && Boolean(node && portTarget(node, false))};
  }
  if (command === 'keyboard') {
    if (arg.key === 'F3') {
      for (const node of selectedNodes) checkExport(node);
      if (!selectedNodes.length) checkExport(lastPreviewNode);
    }
    if (arg.focus === 'current') {
      need(inside || canvas.contains(focus), 'PREVIEW_PANEL_FOCUS_UNAVAILABLE');
    } else if (arg.focus === 'canvas') {
      native(canvas)?.focus?.();
      if (!canvas.contains(document.activeElement)) canvas.focus();
      need(canvas.contains(document.activeElement), 'PREVIEW_PANEL_FOCUS_UNAVAILABLE');
    } else if (arg.focus === 'inside' || arg.focus === 'selected_cell') {
      need(inside && (arg.focus === 'inside' || focusKind === 'cell'), 'PREVIEW_PANEL_FOCUS_UNAVAILABLE');
    } else {
      need(previewRoot, 'PREVIEW_PANEL_FOCUS_UNAVAILABLE');
      const fieldPattern = arg.focus === 'search' ? /;fld(?:DisplayName|Name)Search$/ : /;fldRowNumber$/;
      const cell = arg.focus === 'cell';
      const el = cell ? (all('.x-grid-cell-selected', previewRoot).find(el => hitPoint(el))
        ?? all('.x-grid-cell', previewRoot).find(el => hitPoint(el))) : matching(previewRoot, fieldPattern)[0];
      const target = cell || el?.matches('input') ? el : el?.querySelectorAll('input')[0];
      need(target, 'PREVIEW_PANEL_FOCUS_UNAVAILABLE');
      if (arg.focus === 'cell') {
        const point = hitPoint(target);
        need(point, 'PREVIEW_PANEL_FOCUS_UNAVAILABLE');
        return {point};
      }
      target.focus();
      need(document.activeElement === target, 'PREVIEW_PANEL_FOCUS_UNAVAILABLE');
    }
    const input = document.activeElement;
    return {focusKind: input === focus ? focusKind : arg.focus, inputValue: typeof input?.value === 'string' ? input.value : null};
  }
  if (command === 'input_value') return document.activeElement?.value ?? null;
  if (command === 'tab') {
    const choices = tabs.filter(tab => p.tab_index !== undefined ? tab.index === p.tab_index : tab.title === p.tab_title);
    const tab = one(choices, 'preview tab');
    need(tab, 'PREVIEW_PANEL_TAB_MISSING');
    return {index: tab.index, active: tab.active, point: hitPoint(tabEls[tab.index])};
  }

  let button;
  if (command === 'splitter') {
    const splitter = control('pnlWorkarea;bordersplitter-1');
    button = splitter && one(all('.x-collapse-el', splitter), 'splitter');
  } else if (command === 'inspector') {
    button = control('btnTogglePropInspector');
  } else if (command === 'backdrop_click') {
    need(windowOpen, 'PREVIEW_PANEL_WINDOW_REQUIRED');
    const mask = win.zIndexManager?.mask?.dom ?? globalThis.Ext?.WindowManager?.mask?.dom;
    const point = findPoint(canvas, (x, y, hit) => hit && !window.contains(hit)
      && (visible(mask) ? mask.contains(hit) : hit.matches('.x-mask.x-border-box')
        || canvas.contains(hit) && !canvasCell(x, y)));
    need(point, 'PREVIEW_PANEL_BACKDROP_UNAVAILABLE');
    return point;
  } else {
    const windowTools = {dock_bottom: 'btnDown', maximize: 'maximize', restore: 'maximize', close: 'close'};
    const panelTools = {maximize: 'btnMaximize', restore: 'btnRestore', close: 'btnClose'};
    if (windowOpen && windowTools[command]) button = control('PreviewWindow;p.h;' + windowTools[command]);
    if (panelOpen && panelTools[command]) button = suffix(formEl, 'PreviewForm;p.h;' + panelTools[command]);
  }
  const point = hitPoint(button);
  need(point, 'PREVIEW_PANEL_CONTROL_UNAVAILABLE');
  return point;
}

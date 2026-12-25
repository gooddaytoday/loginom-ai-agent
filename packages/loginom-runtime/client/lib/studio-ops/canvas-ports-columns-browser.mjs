export async function columnsSurface(rt, { operationId, parameters, step, detail }, treeOperation) {
  const { requireSession, need, one, exact, inside, native, hitPoint, classifyOverlays, readCompleteStoreRows } = rt;
  const tree = typeof treeOperation === 'function';
  const { prep, app, model, active, workflow, prefix, prepare } = requireSession({ allowNested: true });
  const records = prep.canvasColumns ??= new Map();
  const saved = records.get(operationId);
  if (step === 'release') return records.delete(operationId);
  const wizardTid = prefix + ';WizrdMCF';
  const wizard = one(exact(wizardTid));
  const graph = model?.FDiagram?.FmxGraph;
  const canvas = one(exact(prefix + ';ModelForm;cmpDiagram'));
  const overlay = classifyOverlays({ prep });

  const settling = ['graph', 'close', 'closed', 'confirm_close'].includes(step);
  const onGraph = active === workflow && model instanceof app.ModelForm;
  const originalPort = () => saved?.prepare === prepare && saved.node.data === saved.nodeData
    && saved.model.FDiagram.FmxGraph === saved.graph && saved.model.FDiagram.FNodes.FCollection.includes(saved.node)
    && saved.node.FPorts.some(group => group.FCollection.includes(saved.port))
    && saved.node.FGuid === parameters.node_id && saved.port.parent === saved.node
    && saved.port.data === saved.portData && saved.port.FGuid === parameters.port_id
    && saved.port.FCell?.parent === saved.node.FCell;
  const graphTopology = ({ FNodes, FLinks }) => {
    const nodes = FNodes?.FCollection;
    const links = FLinks?.FCollection;
    need(Array.isArray(nodes) && Array.isArray(links), 'The graph topology is unavailable');
    const id = item => {
      need(typeof item?.FGuid === 'string' && item.FGuid.length > 0, 'A graph identity is unavailable');
      return item.FGuid;
    };
    const owners = new Map(nodes.map(node => [id(node), node]));
    need(owners.size === nodes.length, 'The graph node identities are ambiguous');
    const nodeCells = new Map(nodes.map(node => [node.FCell, node]));
    const InheritanceLink = globalThis.mx?.link?.InheritanceLink;
    const endpoint = (port, cell, kind, direction) => {
      need(cell && port?.FCell === cell, 'A graph link endpoint is unavailable');
      if (kind === 'inheritance') {
        const owner = nodeCells.get(cell.parent);
        need(port.constructor?.name === 'InheritancePort' && cell.parent && owner
          && nodeCells.size === nodes.length, 'An inheritance endpoint is unavailable');
        return [id(owner), id(port), port, cell, owner];
      }
      const owner = port.parent;
      const nodeId = id(owner);
      const attached = kind === 'order'
        ? port === (direction === 1 ? owner.FOrderOutputPort : owner.FOrderInputPort)
          && port.FSubType === 9 && port.data && (direction === 1 ? port.IsSource : port.IsTarget)
        : port.FSubType !== 9 && owner.FPorts.some(group => group.FCollection.includes(port));
      need(owners.get(nodeId) === owner && cell.parent === owner.FCell && port.FType === direction
        && attached, 'A graph link endpoint is unavailable');
      return [nodeId, id(port), port, cell, owner, port.FSubType];
    };
    const linkIds = new Set();
    const edges = links.map(link => {
      const linkId = id(link);
      need(!linkIds.has(linkId), 'The graph link identities are ambiguous');
      linkIds.add(linkId);
      const inheritance = typeof InheritanceLink === 'function'
        ? link instanceof InheritanceLink : link.constructor?.name === 'InheritanceLink';
      const kind = inheritance ? 'inheritance'
        : link.FSourcePort?.FSubType === 9 || link.FTargetPort?.FSubType === 9 ? 'order' : 'regular';
      return [linkId, kind, link.FCell,
        ...endpoint(link.FSourcePort, link.FCell?.source, kind, 1),
        ...endpoint(link.FTargetPort, link.FCell?.target, kind, 0)];
    });
    return [...[...owners].sort(([a], [b]) => a.localeCompare(b)),
      ...edges.sort(([a], [b]) => a.localeCompare(b))];
  };
  const requireOriginalTopology = (current = graphTopology(saved.model.FDiagram)) => {
    need(current.length === saved.topology.length && current.every((row, i) =>
      row.length === saved.topology[i].length && row.every((value, j) => value === saved.topology[i][j])),
    'The original graph topology changed');
  };
  const busyRoot = element => element?.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)');
  const ownsMask = (root, mask) => busyRoot(root) && (mask === root
    || root.contains(mask) && mask.matches('.x-mask-msg') && !mask.getAttribute('data-tid'));
  const frameRoots = [one(exact(prefix + ';ModelForm')), one(exact(prefix))];
  const frameMask = mask => frameRoots.some(root => ownsMask(root, mask));

  if (['open', 'reopen'].includes(step) || !wizard && active === workflow && (settling || step === 'read')) {
    if (saved) {
      need(originalPort() && (!onGraph || saved.model === model && saved.graph === graph),
        'The original graph or port changed');
    }
    const ownedMask = mask => onGraph && graph?.container === canvas
      && frameRoots.some(root => root?.contains(canvas) && ownsMask(root, mask));
    need(!overlay.foreignDialogs.length && !overlay.menus.length
      && overlay.blockingMasks.every(ownedMask), 'The graph is covered by a foreign overlay');
    if (!onGraph || !canvas || graph?.container !== canvas || wizard || overlay.hasBlockingOverlay) return null;
    need(!graph.isMouseDown && !graph.isEditing?.() && !graph.connectionHandler?.first
      && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph && !model.FDraggedNode, 'The canvas is busy');
    if (settling || step === 'read') {
      need(saved?.graph === graph && saved?.prepare === prepare, 'The original graph changed');
      need(step !== 'confirm_close', 'The close confirmation disappeared');
      requireOriginalTopology();
      return settling ? 'graph' : null;
    }
    need((step === 'reopen' ? saved?.graph === graph && saved?.prepare === prepare : !saved)
      && model.ReadOnly !== true, 'A matching writable graph is required');
    const node = one(model.FDiagram.FNodes.FCollection.filter(node => node.FGuid === parameters.node_id), 'node');
    const port = node && one(node.FPorts.flatMap(group => group.FCollection)
      .filter(port => port.FGuid === parameters.port_id), 'port');
    need(node?.FLocked === false && node.data && port?.data && port.parent === node
      && port.FType === 0 && (tree || port.FSubType === 1) && port.FCell?.parent === node.FCell,
      'The requested input is unavailable');
    const nodeData = node.data;
    const portData = port.data;
    const status = await nodeData.Status;
    const current = requireSession();
    need(Number.isInteger(status) && status >= 0 && status < 4 && node.FLocked === false
      && current.model === model && model.ReadOnly !== true && model.FDiagram.FmxGraph === graph
      && model.FDiagram.FNodes.FCollection.includes(node) && node.data === nodeData && port.data === portData
      && node.FPorts.some(group => group.FCollection.includes(port)) && !graph.isMouseDown
      && !graph.connectionHandler?.first && !graph.isEditing?.() && !model.FDraggingOverGraph
      && !model.FCreateDraggedNodeStarted && !model.FDraggedNode
      && !classifyOverlays({ prep }).hasBlockingOverlay,
      'The input owner is active, busy or has changed');
    const element = graph.view.getState(port.FCell)?.shape?.node;
    const tid = element?.getAttribute('data-tid');
    const suffix = tree ? /;Input_DataTree-\d+$/ : /;Input_Data-\d+$/;
    need(tid?.startsWith(prefix + ';Graph;') && suffix.test(tid) && canvas.contains(element),
      'The selected port is not a displayed input of the requested type');
    const point = hitPoint(element, { double: true });
    if (step === 'reopen') need(saved.node === node && saved.port === port
      && saved.nodeData === node.data && saved.portData === port.data, 'The original port changed');
    if (point) {
      const topology = graphTopology(model.FDiagram);
      if (saved) requireOriginalTopology(topology);
      records.set(operationId, { model, graph, prepare, node, port, nodeData, portData, topology });
    }
    return point;
  }

  if (!wizard && active === workflow) return null;
  const portTree = active?.ParentNode;
  const nodeTree = portTree?.ParentNode?.ParentNode;
  const wizardModel = model?.constructor?.name === 'WizardModelComponentForm' && !model.FModelNode;
  const wizardMask = mask => ownsMask(wizard, mask);
  const wrongPort = portTree?.FModelNodePort != null && portTree.FModelNodePort !== saved?.portData;
  const wrongNode = nodeTree && (nodeTree.ParentNode != null && nodeTree.ParentNode !== workflow
    || nodeTree.FGuid != null && nodeTree.FGuid !== parameters.node_id
    || nodeTree.FModelNode != null && nodeTree.FModelNode !== saved?.nodeData);
  need(originalPort() && active instanceof app.WizardTreeNode && !wrongPort && !wrongNode,
    'The displayed wizard belongs to another port');
  // Studio can hide the wizard before restoring the workflow node.
  if (settling && saved.wizard && !wizard && model === null && active === saved.wizardNode) {
    need(!overlay.foreignDialogs.length && !overlay.menus.length && overlay.blockingMasks.every(frameMask),
      'A foreign overlay appeared while closing the wizard');
    return null;
  }
  const wizardView = model?.FView?.el?.dom;
  const owned = wizard && wizardModel && wizardView === wizard && model.FModelSocket
    && nodeTree?.ParentNode === workflow && nodeTree.FGuid === parameters.node_id && nodeTree.FModelNode === saved.nodeData
    && portTree.FModelNodePort === saved.portData;
  if (!owned && !saved.wizard && (model == null || wizardModel && (!wizardView || !wizard || wizardView === wizard))) {
    need(!overlay.foreignDialogs.length && !overlay.menus.length
      && overlay.blockingMasks.every(mask => frameMask(mask) || wizardMask(mask)),
    'The opening wizard is covered by a foreign overlay');
    return null;
  }
  need(owned && (!saved.wizard || saved.wizard === wizard && saved.wizardModel === model),
    'The displayed wizard belongs to another port');
  saved.wizard = wizard;
  saved.wizardModel = model;
  saved.wizardNode = active;

  const isDisabledDeleteHeaderMask = mask => {
    const parent = mask.parentElement;
    const tid = parent?.getAttribute('data-tid');
    if (!tid?.startsWith(wizardTid + ';') || !/;col(?:Target)?Delete$/.test(tid) || !wizard.contains(parent))
      return false;
    const classes = mask.getAttribute('class')?.trim().split(/\s+/) ?? [];
    const dialog = '[role="dialog"],[role="alertdialog"],.x-message-box';
    return native(parent)?.disabled === true && parent._extData?.maskEl?.dom === mask
      && mask.classList.contains('x-mask') && classes.every(cls => cls === 'x-mask' || cls === 'x-border-box')
      && !rt.text(mask) && !globalThis.Ext?.getCmp?.(mask.id) && !mask.matches(dialog)
      && !rt.all('.x-mask-msg,.bg-mask-message,' + dialog, mask).length;
  };
  const hasForeignOverlay = (ov, expectedMenu) => ov.foreignDialogs.length > 0
    || ov.menus.some(menu => menu !== expectedMenu) || ov.blockingMasks.some(mask => !isDisabledDeleteHeaderMask(mask));
  if (step === 'closed' || step === 'confirm_close') {
    if (saved.closeIssued && overlay.dialogs.length === 1) {
      const dialog = overlay.dialogs[0];
      const message = inside(dialog, 'msgbox;cnt;cnt') ?? inside(dialog, 'msgbox;cnt;cnt;cmp') ?? dialog;
      const yes = inside(dialog, 'msgbox;tlb;yes');
      if (rt.text(yes) === 'Да' && rt.text(message).includes('Вы действительно хотите закрыть мастер настройки?')
        && !hasForeignOverlay(classifyOverlays({ prep, ownedWizard: wizard, expectedModal: dialog }))) {
        const point = hitPoint(yes);
        if (point) {
          requireOriginalTopology();
          return step === 'closed' ? 'confirm' : point;
        }
      }
    }
    need(!overlay.foreignDialogs.length && !overlay.menus.length
      && overlay.blockingMasks.every(mask => frameMask(mask) || wizardMask(mask) || isDisabledDeleteHeaderMask(mask)),
      'A foreign overlay appeared while closing the wizard');
    return null;
  }
  if (['editor_name', 'editor_input', 'edit_apply', 'editor_cancel'].includes(step)) {
    const editorTid = 'EditTuneColumnDefForm';
    const editor = one(exact(editorTid));
    if (!editor) return null;
    const component = native(editor);
    const editorRecords = component?.Controller?.Records;
    const creating = parameters.mode === 'add_field' || parameters.mode === 'clone_field';
    need(Array.isArray(editorRecords) && (creating
      ? saved.newFieldIssued && editorRecords.length <= 1
        && editorRecords.every(record => record === saved.editRecord || !saved.targetRecords.includes(record))
      : saved.editRecord && editorRecords.length === 1 && editorRecords[0] === saved.editRecord)
      && (!saved.editor || saved.editor === editor)
      && !hasForeignOverlay(classifyOverlays({ prep, ownedWizard: wizard, expectedModal: editor })),
      'The field editor belongs to another record');
    saved.editor = editor;
    const element = key => inside(editor, editorTid + ';' + key);
    const button = key => native(element(key)) && hitPoint(element(key));
    if (step === 'editor_cancel') return button('btnCancel');
    const name = native(element('edtName'));
    if (!creating) need(name?.getValue?.() === parameters.field, 'The editor field name changed');
    const field = native(element('edtDisplayName'));
    if (step === 'edit_apply') {
      if (!creating) return field?.getValue?.() === parameters.label ? button('btnApply') : null;
      const { name: fieldName, label, type, kind, usage } = parameters.new_field;
      const fields = [['cbxDataType', type], ['cbxDataKind', kind], ['cbxUsageType', usage]];
      const matches = fields.every(([key, value]) => {
        const control = native(element(key));
        return typeof control?.getValue === 'function' && (control.getValue() ?? null) === value;
      });
      return matches && name?.getValue?.() === fieldName && field?.getValue?.() === label ? button('btnApply') : null;
    }
    const input = (step === 'editor_name' ? name : field)?.inputEl?.dom;
    return input?.id && editor.contains(input) && !input.readOnly && hitPoint(input)
      ? '[id=' + JSON.stringify(input.id) + ']:visible' : null;
  }
  if (step === 'create_all_yes' || step === 'create_all_no') {
    if (!saved.createAllIssued || overlay.dialogs.length !== 1) return null;
    const dialog = overlay.dialogs[0];
    const message = inside(dialog, 'msgbox;cnt;cnt') ?? inside(dialog, 'msgbox;cnt;cnt;cmp') ?? dialog;
    if (!rt.text(message).includes('Вы действительно хотите создать выходные столбцы для всех входных?')
      || hasForeignOverlay(classifyOverlays({ prep, ownedWizard: wizard, expectedModal: dialog }))) return null;
    const yes = step === 'create_all_yes';
    const control = inside(dialog, 'msgbox;tlb;' + (yes ? 'yes' : 'no'));
    return rt.text(control) === (yes ? 'Да' : 'Нет') ? hitPoint(control) : null;
  }
  if (tree && (step.startsWith('json_') || step.startsWith('tree_editor_')))
    return treeOperation(rt, { parameters, step, detail, saved, wizard, wizardTid, prep, overlay, hasForeignOverlay });

  if (hasForeignOverlay(overlay)) {
    const expectedModal = step === 'imported_tree' ? saved.jsonDialog : saved.editor;
    const blockers = expectedModal && overlay.dialogs.includes(expectedModal)
      ? classifyOverlays({ prep, ownedWizard: wizard, expectedModal }) : overlay;
    need(!blockers.foreignDialogs.length && !blockers.menus.length
      && blockers.blockingMasks.every(mask => frameMask(mask) || wizardMask(mask) || isDisabledDeleteHeaderMask(mask)
        || expectedModal && busyRoot(expectedModal) && mask === expectedModal),
    'The wizard is covered by a foreign overlay');
    return null;
  }
  if (step === 'graph') return null;
  if (step === 'done' || step === 'close') requireOriginalTopology();
  if (step === 'close') {
    const button = inside(wizard, wizardTid + ';btnClose');
    const point = native(button) && hitPoint(button);
    if (point) saved.closeIssued = true;
    return point;
  }

  if (tree)
    return treeOperation(rt, { parameters, step, detail, saved, wizard, wizardTid, prep, overlay, hasForeignOverlay });

  const names = ['TuneDataSourceMappingWizard', 'TuneDataSourceInputPortWizard'];
  const form = one(names.map(name => inside(wizard, wizardTid + ';' + name)).filter(Boolean), 'table input page');
  if (!form) return null;
  const base = form.getAttribute('data-tid');
  const hasSource = base.endsWith(';TuneDataSourceMappingWizard');
  const radioElement = view => inside(form, base + (view === 'table' ? ';rbTable' : ';rbLinks'));
  const table = native(radioElement('table'))?.getValue?.();
  const links = native(radioElement('links'))?.getValue?.();
  const tableView = table === true && links === false;
  const linksView = table === false && links === true;
  if (['current_view', 'switch_view', 'view_is'].includes(step)) {
    if (tableView || linksView) {
      const current = tableView ? 'table' : 'links';
      if (step === 'current_view') return current;
      if (step === 'view_is') return current === detail;
      const radio = radioElement(detail);
      return hitPoint(native(radio).displayEl?.dom ?? radio);
    }
    return null;
  }
  const gridTids = side => {
    const tid = base + ';grd' + side + 'Columns';
    return [tid, tid + ';tbl'];
  };
  const visibleGridElements = side => gridTids(side).map(path => inside(form, path)).filter(Boolean);
  const gridComponent = elements => elements.map(native).find(component => typeof component?.getStore === 'function');
  const sourceElements = visibleGridElements('Source');
  const sourceGrid = gridComponent(sourceElements);
  let sourceStore = sourceGrid?.getStore();
  if (hasSource && tableView && !sourceElements.length) {
    const [panel, view] = gridTids('Source').map(path => {
      const component = native(one([...form.querySelectorAll(`[data-tid=${JSON.stringify(path)}]`)]
        .filter(el => !rt.visible(el)), 'hidden source grid'));
      return typeof component?.getStore === 'function' ? component : null;
    });
    const panelStore = panel?.getStore();
    const viewStore = view?.getStore();
    if (panel && view) {
      need(panelStore === viewStore && (typeof panel.getView !== 'function' || panel.getView() === view),
        'Ambiguous hidden source grid store');
    }
    sourceStore = panelStore ?? viewStore;
  }
  const targetGrid = gridComponent(visibleGridElements('Target'));
  const targetStore = targetGrid?.getStore?.();
  const viewOf = grid => grid?.getView?.() ?? grid;
  const rowElement = (grid, record) => {
    const view = viewOf(grid);
    const element = view?.getNode?.(record);
    return element && view.getRecord?.(element) === record && form.contains(element) ? element : null;
  };
  if (step === 'filter_state' || step === 'clear_filter') {
    const field = inside(form, base + ';TargetFilter');
    const value = native(field)?.getValue?.();
    if (typeof value !== 'string') return null;
    if (step === 'clear_filter') {
      if (value !== parameters.filter) return null;
      const clear = inside(field, base + ';TargetFilter;trg_ClearFilterTrigger');
      return hitPoint(clear);
    }
    if (targetStore?.isLoading?.() === true || targetStore?.getRemoteFilter?.() === true) return null;
    const collection = targetStore?.getData?.();
    const visible = collection?.items;
    const full = collection?.getSource?.()?.items ?? visible;
    const selected = targetGrid?.getSelectionModel?.()?.getSelection?.();
    if (!Array.isArray(visible) || !Array.isArray(full) || !Array.isArray(selected)
      || visible.length !== targetStore.getCount() || selected.some(record => !full.includes(record))) return null;
    return { value, visible: visible.map(row => row.data.Name),
      selected: full.filter(record => selected.includes(record)).map(row => row.data.Name) };
  }
  if ((hasSource && !sourceStore) || !targetStore) return null;
  rt.need(sourceStore !== targetStore, 'The two grids must have distinct stores');
  const source = hasSource ? readCompleteStoreRows(sourceStore) : { complete: true, items: [] };
  const target = readCompleteStoreRows(targetStore);
  if (!source.complete || !target.complete) return null;
  const describe = (items, peers) => {
    const names = new Set();
    const ids = new Set();
    return items.map(record => {
      const d = record?.data;
      rt.need(record?.isModel && typeof d?.Name === 'string' && d.Name.length > 0 && d.Name.length <= 240
        && !names.has(d.Name) && Number.isSafeInteger(d.ID) && d.ID >= 0 && !ids.has(d.ID)
        && typeof d.DisplayName === 'string' && d.DisplayName.length <= 240 && [1, 2, 3, 4, 5, 6].includes(d.DataType)
        && typeof d.Required === 'boolean' && (d.DataKind == null || [0, 1, 2].includes(d.DataKind))
        && (d.UsageType == null || Number.isInteger(d.UsageType)) && !d.Broken && !d.ReverseBroken,
        'Invalid field definition');
      const peer = d.ConnectedRecord;
      rt.need(peer == null || peers.includes(peer) && peer.data.ConnectedRecord === record,
        'The field connection could not be verified on both sides');
      names.add(d.Name);
      ids.add(d.ID);
      return {
        name: d.Name, label: d.DisplayName, field_id: d.ID, type: d.DataType, kind: d.DataKind ?? null,
        usage: d.UsageType ?? null, required: d.Required, connected_to: peer?.data.Name ?? null,
      };
    });
  };
  const auto = native(rt.inside(form, base + ';btnAutoSyncThroughColumns'));
  const snapshot = {
    source: describe(source.items, target.items), target: describe(target.items, source.items),
    auto_sync: typeof auto?.pressed === 'boolean' ? auto.pressed : null,
  };
  if (step === 'read') return snapshot;
  const comparable = step === 'drop_fields' && parameters.mode === 'retarget_fields'
    && snapshot.source.some(row => row.name === parameters.source_field && row.connected_to === null)
    ? { ...snapshot,
      source: snapshot.source.map(row => row.name === parameters.source_field
        ? { ...row, connected_to: parameters.previous_field } : row),
      target: snapshot.target.map(row => row.name === parameters.previous_field && row.connected_to === null
        ? { ...row, connected_to: parameters.source_field } : row) }
    : snapshot;
  need(JSON.stringify(comparable) === JSON.stringify(step === 'range_select' ? detail.snapshot : detail), 'The schemas changed before the gesture');
  const button = (owner, tid) => {
    const element = inside(owner, tid);
    return native(element) && hitPoint(element);
  };
  if (step === 'filter_input' || step === 'range_select') {
    need(native(inside(form, base + ';rbTable'))?.getValue?.() === true, 'Table view is required');
    const field = native(inside(form, base + ';TargetFilter'));
    need(field?.getValue?.() === '', 'An empty target filter is required before selection');
    if (step === 'filter_input') {
      const input = field?.inputEl?.dom;
      return input?.id && form.contains(input) && !input.readOnly && hitPoint(input)
        ? '[id=' + JSON.stringify(input.id) + ']:visible' : null;
    }
    const row = one(target.items.filter(r => r.data.Name === detail.name), 'target range endpoint');
    const element = row && rowElement(targetGrid, row);
    if (!element) return null;
    const tid = ';colName_' + detail.name;
    return hitPoint(one([element, ...element.querySelectorAll('[data-tid]')].filter(el =>
      el.getAttribute('data-tid')?.endsWith(tid) && rt.visible(el)), 'table field cell'));
  }
  if (step === 'done') return button(wizard, wizardTid + ';btnDone');
  if (step === 'toggle_sync') return button(form, base + ';btnAutoSyncThroughColumns');
  if (step === 'clear_links' || step === 'auto_link') {
    const names = step === 'clear_links' ? ['btnClearLinks', 'btnTargetClearLinks'] : ['btnAutoLink', 'btnTargetAutoLink'];
    return one(names.map(name => button(form, base + ';' + name)).filter(Boolean), 'mapping toolbar control');
  }
  if (['hover_link', 'drag_endpoint', 'drag_fields', 'drop_fields'].includes(step)) {
    if (!linksView || !sourceGrid) return null;
    const cell = (records, grid, name, prefix) => {
      const row = one(records.items.filter(record => record.data.Name === name), 'mapping field');
      const element = row && rowElement(grid, row);
      if (!element) return null;
      const tid = prefix + name;
      const matches = el => el.getAttribute('data-tid')?.split(';').at(-1) === tid;
      return one([element, ...element.querySelectorAll('[data-tid]')].filter(el => matches(el) && rt.visible(el)),
        'mapping field cell');
    };
    const to = hitPoint(cell(target, targetGrid, parameters.field, 'colDisplayName_'));
    if (step === 'drop_fields') return to;
    const sourceCell = cell(source, sourceGrid, parameters.source_field, 'colSourceName_');
    if (step === 'drag_fields') {
      const from = hitPoint(sourceCell);
      return from && to ? { from, to } : null;
    }
    const previousCell = cell(target, targetGrid, parameters.previous_field, 'colDisplayName_');
    const draw = one(rt.all('[data-tid]', form).filter(el => el.getAttribute('data-tid').endsWith(';draw'))
      .flatMap(el => el.tagName.toLowerCase() === 'svg' ? [el] : rt.all('svg', el)), 'link drawing');
    if (!sourceCell || !previousCell || !draw || !to) return null;
    const left = sourceCell.getBoundingClientRect(), right = previousCell.getBoundingClientRect();
    const paths = rt.all('path', draw);
    const screen = (path, distance) => {
      const matrix = path.getScreenCTM?.();
      if (!matrix) return null;
      const { x, y } = path.getPointAtLength(distance);
      return { x: matrix.a * x + matrix.c * y + matrix.e, y: matrix.b * x + matrix.d * y + matrix.f };
    };
    const nearPort = (point, box, x) => point && Math.abs(point.x - x) <= box.height
      && point.y >= box.y && point.y <= box.y + box.height;
    const line = one(paths.flatMap(path => {
      const length = path.getTotalLength?.();
      if (!length || !path.getPointAtLength) return [];
      const ends = [screen(path, 0), screen(path, length)];
      for (const [from, end] of [ends, [...ends].reverse()]) {
        if (nearPort(from, left, left.x + left.width) && nearPort(end, right, right.x) && from.x < end.x)
          return [{ path, length, end }];
      }
      return [];
    }), 'line for the existing pair');
    if (!line) return null;
    if (step === 'hover_link') {
      // Studio draws a transparent polygon around the same four-point connector.
      const number = '-?(?:[0-9]+(?:[.][0-9]+)?|[.][0-9]+)';
      const shape = new RegExp(`^M0,(${number})L20,\\1L80,(${number})L100,\\2$`);
      const ends = shape.exec(line.path.getAttribute('d') ?? '');
      let area;
      if (ends) {
        const sy = Number(ends[1]), ty = Number(ends[2]);
        const delta = (ty - sy) / 40;
        const round = x => Number(x.toFixed(8));
        const geometry = `M0,${sy - 5}L${round(20 + delta)},${sy - 5}L${round(80 + delta)},${ty - 5}`
          + `L100,${ty - 5}L100,${ty + 5}L${round(80 - delta)},${ty + 5}L${round(20 - delta)},${sy + 5}L0,${sy + 5}Z`;
        const transform = line.path.getScreenCTM();
        area = one(paths.filter(path => {
          if (path.getAttribute('d') !== geometry) return false;
          const style = getComputedStyle(path);
          const matrix = path.getScreenCTM?.();
          return matrix && ['a', 'b', 'c', 'd', 'e', 'f'].every(key => matrix[key] === transform[key])
            && style.fill === 'rgb(255, 255, 255)' && Number(style.fillOpacity) === .01
            && Number(style.strokeOpacity) === .01;
        }), 'hover area for the existing pair');
      }
      return [.25, .75, .2, .8].map(ratio => screen(line.path, line.length * ratio)).find(point => {
        if (!point) return false;
        const hit = document.elementFromPoint(point.x, point.y);
        return hit && (hit === line.path || hit === area)
          && !document.elementsFromPoint(point.x, point.y)
            .some(element => paths.includes(element) && element !== line.path && element !== area);
      });
    }
    const from = one(paths.filter(path => path !== line.path).flatMap(path => {
      const box = path.getBoundingClientRect();
      const point = hitPoint(path);
      return point && box.width > 0 && box.height > 0 && Math.max(box.width, box.height) <= Math.min(right.height / 2, 11)
        && Math.abs(point.x - line.end.x) <= Math.max(box.width, 8)
        && Math.abs(point.y - line.end.y) <= Math.max(box.height, 8)
        ? [point] : [];
    }), 'selected right endpoint');
    return from ? { from, to } : null;
  }
  if (step === 'resort_links') {
    need(native(inside(form, base + ';rbLinks'))?.getValue?.() === true, 'Links view is required');
    return button(form, base + ';btnResortLinks');
  }
  if (step === 'create_all_outputs') {
    need(native(inside(form, base + ';rbLinks'))?.getValue?.() === true, 'Links view is required');
    const point = button(form, base + ';btnCreateMappingToAll');
    if (point) saved.createAllIssued = true;
    return point;
  }
  if (step === 'select_source' || step === 'create_output') {
    if (!linksView || !sourceGrid) return null;
    const row = one(source.items.filter(r => r.data.Name === parameters.field), 'source field');
    need(row && row.data.ConnectedRecord == null, 'The source field is already assigned');
    if (step === 'select_source') {
      return hitPoint(rowElement(sourceGrid, row));
    }
    const selected = sourceGrid.getSelectionModel?.()?.getSelection?.();
    need(selected?.length === 1 && selected[0] === row, 'The selected source field changed');
    return button(form, base + ';btnCreateMapping');
  }
  if (step === 'add_field') {
    const point = button(form, base + ';btnAddMappingColumn');
    if (point) {
      saved.newFieldIssued = true;
      saved.targetRecords = target.items;
    }
    return point;
  }
  const row = one(target.items.filter(r => r.data.Name === parameters.field), 'target field');
  if (step === 'select') {
    return hitPoint(rowElement(targetGrid, row));
  }
  if (['edit', 'clone_field', 'move_field', 'delete_field'].includes(step)) {
    const selections = targetGrid.getSelectionModel?.()?.getSelection?.();
    need(selections?.length === 1 && selections[0] === row, 'The selected field changed');
    if (step === 'delete_field') {
      const element = rowElement(targetGrid, row);
      const active = document.activeElement;
      return Boolean(native(inside(form, base + ';rbLinks'))?.getValue?.() === true
        && active && element?.contains(active) && !active.matches('input,textarea,[contenteditable="true"]'));
    }
    if (step === 'move_field') {
      return button(form, base + (parameters.direction === 'up' ? ';btnMoveMappingColumnUp' : ';btnMoveMappingColumnDown'));
    }
    const point = button(form, base + (step === 'clone_field' ? ';btnCloneMappingColumn' : ';btnEditMappingColumn'));
    if (point) {
      saved.editRecord = row;
      if (step === 'clone_field') {
        saved.newFieldIssued = true;
        saved.targetRecords = target.items;
      }
    }
    return point;
  }
  return null;
}

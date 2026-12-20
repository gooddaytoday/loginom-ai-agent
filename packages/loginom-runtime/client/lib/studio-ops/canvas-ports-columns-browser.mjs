export async function columnsSurface(rt, { operationId, parameters, step, detail }) {
  const { requireSession, need, one, exact, inside, native, hitPoint, classifyOverlays, readCompleteStoreRows } = rt;
  const tree = parameters.mode === 'inspect_tree';
  const { prep, app, model, active, workflow, prefix, prepare } = requireSession({ allowNested: true });
  const records = prep.canvasColumns ??= new Map();
  const saved = records.get(operationId);
  if (step === 'release') return records.delete(operationId);
  const wizardTid = prefix + ';WizrdMCF';
  const wizard = one(exact(wizardTid));
  const graph = model?.FDiagram?.FmxGraph;
  const canvas = one(exact(prefix + ';ModelForm;cmpDiagram'));
  const overlay = classifyOverlays({ prep });

  if (['open', 'reopen', 'graph'].includes(step) || step === 'closed' && !wizard) {
    if (active !== workflow || !(model instanceof app.ModelForm) || !canvas || graph?.container !== canvas) return null;
    if (wizard || overlay.hasBlockingOverlay) return null;
    need(!graph.isMouseDown && !graph.isEditing?.() && !graph.connectionHandler?.first
      && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph && !model.FDraggedNode, 'The canvas is busy');
    if (step === 'graph' || step === 'closed') {
      need(saved?.graph === graph && saved?.prepare === prepare, 'The original graph changed');
      return 'graph';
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
    if (point) records.set(operationId, { graph, prepare, node, port, nodeData: node.data, portData: port.data });
    return point;
  }

  if (!wizard) return null;
  const portTree = active?.ParentNode;
  const nodeTree = portTree?.ParentNode?.ParentNode;
  need(saved?.prepare === prepare && model?.constructor?.name === 'WizardModelComponentForm'
    && model.FView?.el?.dom === wizard && model.FModelSocket && !model.FModelNode
    && nodeTree?.ParentNode === workflow && nodeTree.FGuid === parameters.node_id
    && nodeTree.FModelNode === saved.nodeData && portTree.FModelNodePort === saved.portData
    && saved.node.data === saved.nodeData && saved.port.parent === saved.node && saved.port.data === saved.portData
    && saved.port.FGuid === parameters.port_id && (!saved.wizard || saved.wizard === wizard),
    'The displayed wizard belongs to another port');
  saved.wizard = wizard;

  if (step === 'closed' || step === 'confirm_close') {
    const confirm = saved.closeIssued && rt.findCloseConfirmDialog({ prep, ownedWizard: wizard });
    if (!confirm) return null;
    return step === 'closed' ? 'confirm' : hitPoint(confirm.yesButton);
  }
  if (['editor_input', 'edit_apply', 'editor_cancel'].includes(step)) {
    const editorTid = 'EditTuneColumnDefForm';
    const editor = one(exact(editorTid));
    if (!editor) return null;
    const component = native(editor);
    need(saved.editRecord && component?.Controller?.Records?.length === 1
      && component.Controller.Records[0] === saved.editRecord
      && (!saved.editor || saved.editor === editor)
      && !classifyOverlays({ prep, ownedWizard: wizard, expectedModal: editor }).hasBlockingOverlay,
      'The field editor belongs to another record');
    saved.editor = editor;
    const element = key => inside(editor, editorTid + ';' + key);
    const button = key => native(element(key)) && hitPoint(element(key));
    if (step === 'editor_cancel') return button('btnCancel');
    need(native(element('edtName'))?.getValue?.() === parameters.field, 'The editor field name changed');
    const field = native(element('edtDisplayName'));
    if (step === 'edit_apply') return field?.getValue?.() === parameters.label ? button('btnApply') : null;
    const input = field?.inputEl?.dom;
    return input?.id && editor.contains(input) && !input.readOnly && hitPoint(input)
      ? '[id=' + JSON.stringify(input.id) + ']:visible' : null;
  }
  if (overlay.hasBlockingOverlay) {
    if (saved.editor && overlay.foreignDialogs.length === 1 && overlay.foreignDialogs[0] === saved.editor) return null;
    need(!overlay.foreignDialogs.length && !overlay.menus.length, 'The wizard is covered by another dialog');
    return null;
  }
  if (step === 'close') {
    const button = inside(wizard, wizardTid + ';btnClose');
    const point = native(button) && hitPoint(button);
    if (point) saved.closeIssued = true;
    return point;
  }

  if (tree) {
    const base = wizardTid + ';TuneDataTreeInputPortWizard';
    const form = inside(wizard, base);
    if (!form) return null;
    const auto = native(inside(form, base + ';btnAutoSync'));
    const readTree = side => {
      const component = native(inside(form, base + ';trp' + side + 'Tree;tree'));
      const store = component?.getStore?.();
      if (!store || store.isLoading?.() !== false || store.getRemoteFilter?.() === true || store.isFiltered?.() === true)
        return null;
      const root = store.getRoot?.();
      if (!Array.isArray(root?.childNodes) || root.childNodes.length > 1 || store.isLoaded?.() === false) return null;
      const rows = [];
      const seen = new Set();
      const visit = (record, owner, parent, depth) => {
        need(record?.isModel && record.parentNode === owner && Array.isArray(record.childNodes) && depth <= 32
          && !seen.has(record) && rows.length < 200 && (record.isLeaf?.() === true || record.isLoaded?.() !== false), 'Incomplete tree structure');
        const d = record.data;
        need(typeof d?.Name === 'string' && d.Name.length > 0 && d.Name.length <= 240
          && typeof d.DisplayName === 'string' && d.DisplayName.length <= 240
          && typeof d.IsContainer === 'boolean' && typeof d.IsArray === 'boolean'
          && (d.IsContainer || [1, 2, 3, 4, 5, 6].includes(d.DataType)), 'Unverified tree field');
        seen.add(record);
        const index = rows.length;
        rows.push({ name: d.Name, label: d.DisplayName, parent, type: d.IsContainer ? null : d.DataType,
          array: d.IsArray, container: d.IsContainer });
        for (const child of record.childNodes) visit(child, record, index, depth + 1);
      };
      for (const record of root.childNodes) visit(record, root, null, 0);
      return rows;
    };
    const source = readTree('Source');
    const target = readTree('Target');
    return source && target ? { source, target, auto_sync: typeof auto?.pressed === 'boolean' ? auto.pressed : null } : null;
  }

  const names = ['TuneDataSourceMappingWizard', 'TuneDataSourceInputPortWizard'];
  const form = one(names.map(name => inside(wizard, wizardTid + ';' + name)).filter(Boolean), 'table input page');
  if (!form) return null;
  const base = form.getAttribute('data-tid');
  const hasSource = base.endsWith(';TuneDataSourceMappingWizard');
  if (['current_view', 'switch_view', 'view_is'].includes(step)) {
    const element = view => inside(form, base + (view === 'table' ? ';rbTable' : ';rbLinks'));
    const table = native(element('table'))?.getValue?.();
    const links = native(element('links'))?.getValue?.();
    if (table === true && links === false || table === false && links === true) {
      const current = table ? 'table' : 'links';
      if (step === 'current_view') return current;
      if (step === 'view_is') return current === detail;
      const radio = element(detail);
      return hitPoint(native(radio).displayEl?.dom ?? radio);
    }
    return null;
  }
  const grid = side => native(one([...form.querySelectorAll(
    '[data-tid=' + JSON.stringify(base + ';grd' + side + 'Columns;tbl') + ']')], side + ' grid'));
  const sourceStore = grid('Source')?.getStore?.();
  const targetGrid = grid('Target');
  const targetStore = targetGrid?.getStore?.();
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
  need(JSON.stringify(snapshot) === JSON.stringify(detail), 'The schemas changed before the gesture');
  const button = (owner, tid) => {
    const element = inside(owner, tid);
    return native(element) && hitPoint(element);
  };
  if (step === 'done') return button(wizard, wizardTid + ';btnDone');
  if (step === 'toggle_sync') return button(form, base + ';btnAutoSyncThroughColumns');
  if (step === 'clear_links' || step === 'auto_link') {
    const names = step === 'clear_links' ? ['btnClearLinks', 'btnTargetClearLinks'] : ['btnAutoLink', 'btnTargetAutoLink'];
    return one(names.map(name => button(form, base + ';' + name)).filter(Boolean), 'mapping toolbar control');
  }
  const row = one(target.items.filter(r => r.data.Name === parameters.field), 'target field');
  if (step === 'select') {
    const element = targetGrid.getNode?.(row);
    return element && targetGrid.getRecord?.(element) === row && form.contains(element) ? hitPoint(element) : null;
  }
  if (step === 'edit' || step === 'move_field') {
    const selections = targetGrid.getSelectionModel?.()?.getSelection?.();
    need(selections?.length === 1 && selections[0] === row, 'The selected field changed');
    if (step === 'move_field') {
      return button(form, base + (parameters.direction === 'up' ? ';btnMoveMappingColumnUp' : ';btnMoveMappingColumnDown'));
    }
    const point = button(form, base + ';btnEditMappingColumn');
    if (point) saved.editRecord = row;
    return point;
  }
  return null;
}

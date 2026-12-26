export function treeSurface(rt, { parameters, step, detail, saved, wizard, wizardTid, prep, overlay, hasForeignOverlay }) {
  const { need, one, exact, inside, native, hitPoint, classifyOverlays } = rt;
  if (step === 'json_choose' || step === 'json_menu_open') {
    if (!saved.jsonMenuIssued || overlay.menus.length !== 1 || hasForeignOverlay(overlay, overlay.menus[0]))
      return null;
    const menu = overlay.menus[0];
    const control = one(rt.all('[data-tid]', menu).filter(el => el.getAttribute('data-tid').endsWith(';mniLoadByJSON')),
      'JSON import menu item');
    const point = native(control) && hitPoint(control);
    if (!point) return null;
    if (step === 'json_menu_open') return true;
    saved.jsonRequested = true;
    return point;
  }
  if (['json_text_tab', 'json_input', 'json_apply', 'json_cancel'].includes(step)) {
    const tid = wizardTid + ';JSONLoadingDialog';
    const dialog = one(exact(tid));
    if (!saved.jsonRequested || !native(dialog) || !overlay.dialogs.includes(dialog)
      || (saved.jsonDialog && saved.jsonDialog !== dialog)
      || hasForeignOverlay(classifyOverlays({ prep, ownedWizard: wizard, expectedModal: dialog }))) return null;
    saved.jsonDialog = dialog;
    const button = name => {
      const element = inside(dialog, tid + ';' + name);
      return native(element) && hitPoint(element);
    };
    if (step === 'json_text_tab') return button('pnlSource;t.br;tb-1');
    if (step === 'json_cancel') return button('btnCancel');
    const field = native(inside(dialog, tid + ';txtJSONText'));
    const input = field?.inputEl?.dom;
    if (!input?.id || input.tagName.toLowerCase() !== 'textarea' || !dialog.contains(input)
      || input.readOnly || !rt.visible(input)) return null;
    if (step === 'json_apply') return field.getValue?.() === parameters.json ? button('btnApply') : null;
    return hitPoint(input) ? '[id=' + JSON.stringify(input.id) + ']:visible' : null;
  }
  if (step.startsWith('tree_editor_')) {
    const tid = 'EditDataTreeNodeDefForm';
    const editor = one(exact(tid));
    if (!saved.treeEditorIssued || !native(editor) || !overlay.dialogs.includes(editor)
      || (saved.editor && saved.editor !== editor)
      || hasForeignOverlay(classifyOverlays({ prep, ownedWizard: wizard, expectedModal: editor }))) return null;
    saved.editor = editor;
    const element = key => inside(editor, tid + ';' + key);
    const state = key => native(element(key))?.getValue?.();
    const button = key => native(element(key)) && hitPoint(element(key));
    if (step === 'tree_editor_cancel') return button('btnCancel');
    if (step === 'tree_editor_flag' || step === 'tree_editor_toggle') {
      const key = detail === 'container' ? 'chbIsContainer' : 'chbIsArray';
      const on = state(key);
      if (typeof on !== 'boolean') return null;
      if (step === 'tree_editor_flag') return on ? 'on' : 'off';
      return on !== parameters.new_node[detail] ? hitPoint(element(key + ';DisplayEl')) : null;
    }
    if (step === 'tree_editor_apply') {
      const node = parameters.new_node;
      const type = native(element('cbxDataType'));
      const matches = node.container ? type?.disabled === true : type?.getValue?.() === node.type;
      return matches && state('edtName') === node.name && state('edtDisplayName') === node.label
        && state('chbIsContainer') === node.container && state('chbIsArray') === node.array
        ? button('btnApply') : null;
    }
    const field = native(element(step === 'tree_editor_name' ? 'edtName' : 'edtDisplayName'));
    const input = field?.inputEl?.dom;
    return input?.id && editor.contains(input) && !input.readOnly && hitPoint(input)
      ? '[id=' + JSON.stringify(input.id) + ']:visible' : null;
  }
  if (hasForeignOverlay(overlay)) return null;
  const form = one(['TuneDataTreeMappingWizard', 'TuneDataTreeInputPortWizard']
    .map(name => inside(wizard, wizardTid + ';' + name)).filter(Boolean), 'tree input page');
  if (!form) return null;
  const base = form.getAttribute('data-tid');
  const button = inside(form, base + ';btnAutoSync');
  const auto = native(button);
  const readTree = side => {
    const tid = base + ';trp' + side + 'Tree';
    const paths = [tid, tid + ';tree'];
    const component = paths.map(path => native(inside(form, path))).find(cmp => cmp?.getStore);
    if (side === 'Source' && !component && paths.every(path => !form.querySelectorAll(
      `[data-tid=${JSON.stringify(path)}]`).length)) return { rows: [], records: [], component: null };
    const store = component?.getStore?.();
    if (!store || store.isLoading?.() !== false || store.getRemoteFilter?.() === true) return null;
    const filterTid = base + ';' + side + 'Filter';
    const field = one([...form.querySelectorAll(`[data-tid=${JSON.stringify(filterTid)}]`)], 'tree filter field');
    if (field && native(field)?.getValue?.() !== '') return null;
    const filters = store.getFilters?.()?.items ?? [];
    if (!Array.isArray(filters) || store.isFiltered?.() === true && !filters.length) return null;
    let hasBuiltInSourceFilter = false;
    if (filters.some(filter => {
      if (filter?.getDisabled?.() === true || filter?.disabled === true) return false;
      const id = filter?.getId?.() ?? filter?.id;
      const property = filter?.getProperty?.() ?? filter?.property;
      const value = filter?.getValue?.() ?? filter?.value;
      if (side === 'Source' && base.endsWith(';TuneDataTreeMappingWizard')
        && typeof id === 'string' && /^ext-filter-\d+$/.test(id) && property == null && value == null) {
        if (native(inside(form, base + ';btnShowInvalidRelations'))?.pressed === true) return true;
        hasBuiltInSourceFilter = true;
        return false;
      }
      return typeof id !== 'string' || !id.startsWith('filterfield_treecolumn-') || property !== 'text'
        || (value != null && value !== '');
    })) return null;
    const root = store.getRoot?.();
    if (!Array.isArray(root?.childNodes) || root.childNodes.length > 1) return null;
    const rows = [];
    const seen = new Set();
    const visit = (record, owner, parent, depth) => {
      need(record?.isModel && record.parentNode === owner && Array.isArray(record.childNodes) && depth <= 32
        && !seen.has(record) && rows.length < 200 && record.isLoading?.() !== true, 'Incomplete tree structure');
      const d = record.data;
      if (hasBuiltInSourceFilter && d?.visible === false) return false;
      need(typeof d?.Name === 'string' && d.Name.length > 0 && d.Name.length <= 240
        && typeof d.DisplayName === 'string' && d.DisplayName.length <= 240
        && typeof d.IsContainer === 'boolean' && typeof d.IsArray === 'boolean'
        && (d.IsContainer || [1, 2, 3, 4, 5, 6].includes(d.DataType)), 'Unverified tree field');
      seen.add(record);
      const index = rows.length;
      rows.push({ name: d.Name, label: d.DisplayName, parent, type: d.IsContainer ? null : d.DataType,
        array: d.IsArray, container: d.IsContainer });
      return record.childNodes.every(child => visit(child, record, index, depth + 1));
    };
    if (!root.childNodes.every(record => visit(record, root, null, 0))) return null;
    return { rows, records: [...seen], component };
  };
  const source = readTree('Source');
  const target = readTree('Target');
  if (!source || !target) return null;
  const connections = (side, peers) => side.rows.map((row, index) => {
    const { ConnectedRecord, SourceName } = side.records[index].data;
    if (ConnectedRecord != null) {
      const peer = peers.records.indexOf(ConnectedRecord);
      need(peer >= 0, 'A connected tree record is outside the verified schemas');
      row.connected_to_index = peer;
    }
    if (typeof SourceName === 'string' && SourceName) row.source_name = SourceName;
    const nativeIndex = side.records[index].data.Index;
    if (Number.isSafeInteger(nativeIndex) && nativeIndex >= -1) row.index = nativeIndex;
    return row;
  });
  const snapshot = { source: connections(source, target), target: connections(target, source),
    auto_sync: typeof auto?.pressed === 'boolean' ? auto.pressed : null };
  if (step === 'read') return snapshot;
  if (step === 'imported_tree') {
    // An unchanged pre-import snapshot can still be visible while the import settles.
    if (!saved.jsonDialog || rt.visible(saved.jsonDialog)) return null;
    const original = saved.jsonTargetRecords;
    const replaced = target.records.length !== original.length
      || target.records.some((record, index) => record !== original[index]);
    return replaced || JSON.stringify(snapshot.target) !== JSON.stringify(detail.target) ? snapshot : null;
  }
  need(JSON.stringify(snapshot) === JSON.stringify(detail), 'The tree changed before the gesture');
  if (step === 'toggle_sync') return auto && hitPoint(button);
  if (step === 'json_open') {
    const control = inside(form, base + ';btnLoadByXSD');
    const point = native(control) && hitPoint(control);
    if (point) {
      saved.jsonMenuIssued = true;
      saved.jsonTargetRecords = target.records;
    }
    return point;
  }
  if (['select_tree_node', 'move_tree_node', 'add_tree_node'].includes(step)) {
    let parent = null;
    for (const name of parameters.node_path) {
      const matches = target.rows.filter(row => row.parent === parent && row.name === name);
      const row = one(matches, 'tree node path');
      need(row, 'The tree node is unavailable');
      parent = target.rows.indexOf(row);
    }
    const record = target.records[parent];
    if (step === 'select_tree_node') {
      const view = target.component.getView?.();
      const element = view?.getNode?.(record);
      if (!element || view.getRecord(element) !== record || !form.contains(element)) return null;
      const text = one([element, ...element.querySelectorAll('[data-tid]')].filter(el =>
        el.getAttribute('data-tid')?.endsWith(';TreeText') && rt.visible(el)), 'tree node text');
      return hitPoint(text);
    }
    const selected = target.component.getSelectionModel?.()?.getSelection?.();
    need(selected?.length === 1 && selected[0] === record, 'The selected tree node changed');
    if (step === 'add_tree_node') {
      const button = parameters.relation === 'child' ? ';btnAddChild' : ';btnAddSibling';
      const control = inside(form, base + button);
      const point = native(control) && hitPoint(control);
      if (point) saved.treeEditorIssued = true;
      return point;
    }
    const control = inside(form, base + (parameters.direction === 'up' ? ';btnMoveUp' : ';btnMoveDown'));
    return native(control) && hitPoint(control);
  }
  if (step === 'done') {
    const done = inside(wizard, wizardTid + ';btnDone');
    return native(done) && hitPoint(done);
  }
  return null;
}

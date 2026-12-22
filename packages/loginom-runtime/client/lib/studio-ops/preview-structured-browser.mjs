export function structuredSurface(rt, ui, root, {step, arg, task}) {
  const {local, tid, point, value, selectionValue, display, dtype, resolveColumns, rowsFrom, cellFor, columnAction} = ui;
  const variables = local(root, 'grdValuePreview');
  const tree = local(root, 'trpTreePreview');
  rt.need(Boolean(variables) !== Boolean(tree), 'PREVIEW_STRUCTURED_REQUIRED');
  const kind = variables ? 'variables' : 'tree';
  rt.need(!task.parameters.kind || task.parameters.kind === kind, 'PREVIEW_VIEW_MISMATCH');
  const el = variables ?? tree;
  const grid = rt.native(el);
  const store = grid?.getStore?.();
  rt.need(grid && store && store.isLoading?.() !== true, 'PREVIEW_STRUCTURED_NOT_READY');

  const treeNames = {colTreeNumber: 'Index', colTreeNode: 'DisplayName', colTreeValue: 'Value'};
  const columns = resolveColumns(grid, tree ? treeNames : null).filter(c => c.name !== '__row_number__');
  if (['header_hover','header_trigger','menu','check_item'].includes(step)) return columnAction(columns);

  const withColumn = (row, name) => cellFor(row, columns.find(c => c.name === name));
  const rows = rowsFrom(grid, el);
  const nodes = tree ? rows.flatMap(row => {
    const cell = withColumn(row, 'DisplayName');
    const id = tid(cell)?.match(/^colTreeNode_(.+)$/)?.[1];
    if (!id) return [];
    const expander = rt.all('.x-tree-expander', cell)[0];
    const expanded = row.elements.some(e => e.classList.contains('x-grid-tree-node-expanded'));
    return [{row, expander, path_id: id, index_label: display(withColumn(row, 'Index')) || String(row.record.data.Index ?? ''),
      label: display(cell), expanded,
      expandable: Boolean(expander), depth: id.split('>').length - 1}];
  }) : [];
  const nodeAt = address => rt.one(nodes.filter(n => address.path_id
    ? n.path_id === address.path_id : n.index_label === address.index_label), 'tree path');
  if (step === 'tree_point') return point(nodeAt(arg)?.expander, 'PREVIEW_TREE_NODE_UNAVAILABLE');
  if (step === 'tree_node') {
    const node = nodeAt(arg);
    return node && {path_id: node.path_id, expanded: node.expanded, expandable: node.expandable};
  }
  const cell = target => withColumn(tree ? nodeAt(target)?.row : rows.find(r => r.index === target.row), target.column);
  if (step === 'cell_point') return point(cell(arg), 'PREVIEW_CELL_UNAVAILABLE');
  if (step === 'selection_values') return arg.map(target => selectionValue(cell(target)));
  if (step === 'sort_order') {
    // The DOM must follow the store after a redraw, including within expanded branches.
    const view = grid.getView?.();
    const rendered = view?.getNodes?.() ?? rows.flatMap(row => row.elements);
    const indexes = Array.from(rendered, node => {
      const record = view?.getRecord?.(node);
      return record ? store.indexOf?.(record) : rows.find(r => r.elements.includes(node))?.index - 1;
    });
    if (indexes.some((index, i) => !Number.isInteger(index) || index < 0 || i > 0 && index <= indexes[i - 1]))
      return false;
    const sorter = store.getSorters?.()?.first?.();
    if (!sorter || typeof sorter.sort !== 'function') return true;
    const groups = new Map();
    for (const {record} of rows) {
      const parent = tree ? record.parentNode : null;
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(record);
    }
    return [...groups.values()].every(group => group.every((record, i) => i === 0 || sorter.sort(group[i-1], record) <= 0));
  }
  const base = {kind, columns: columns.map(({name, label, visible, el}) => ({name, label, visible,
    sort: ['ASC','DESC'].find(dir => el?.classList.contains('x-column-header-sort-' + dir)) ?? null}))};
  if (tree) {
    const visible_nodes = ui.limited(nodes.slice(0, 200), ({row, expander, ...node}) => {
      const {display_text, value_truncated, contains_replacement} = value(withColumn(row, 'Value'));
      return {...node, value: display_text, value_truncated, contains_replacement};
    });
    return {...base, visible_nodes_count: nodes.length, visible_nodes,
      ...(visible_nodes.length < nodes.length ? {response_truncated: true} : {})};
  }
  const visibleRows = ui.limited(rows.slice(0, 100), row => {
    const d = row.record.data;
    const {display_text, ...flags} = value(withColumn(row, 'Value'), d.ValueVariant);
    return {index: row.index, name: d.Name, label: d.DisplayName, data_type: dtype(d.DataType),
      display_value: display_text, description: d.Description ?? '', ...flags};
  });
  return {...base, row_count: store.getCount(), total_count: store.getTotalCount?.() ?? store.getCount(),
    rows: visibleRows, ...(visibleRows.length < rows.length ? {response_truncated: true} : {})};
}

export async function runPreviewStructured(driver, q, _form, configureColumns, copySelection) {
  const initial = await driver.read();
  const kind = initial.kind;
  if (q.action === 'configure_columns') {
    driver.need(!q.show_columns?.some(c => q.hide_columns?.includes(c)), 'PREVIEW_COLUMN_UNAVAILABLE');
    await configureColumns(driver, q, s => s.columns);
  }
  if (q.action === 'sort') {
    const column = q.column ?? (kind === 'tree' ? 'DisplayName' : 'Name');
    const expected = q.direction === 'clear' ? null : q.direction.toUpperCase();
    const original = initial.columns.find(c => c.name === column);
    driver.need(original?.visible, 'PREVIEW_COLUMN_UNAVAILABLE');
    if (original.sort !== expected) {
      await driver.header(column);
      await driver.click(await driver.get('menu', {item: q.direction + 'Item'}));
      await driver.dismiss();
    }
    await driver.confirm(async () => (await driver.read()).columns.find(c => c.name === column)?.sort === expected
      && await driver.get('sort_order'));
  }
  if (q.action === 'toggle_tree_node') {
    driver.need(kind === 'tree', 'PREVIEW_TREE_REQUIRED');
    const node = await driver.get('tree_node', {path_id: q.path_id, index_label: q.index_label});
    driver.need(node?.expandable, 'PREVIEW_TREE_NODE_UNAVAILABLE');
    const target = {path_id: node.path_id};
    if (node.expanded !== q.expanded) {
      await driver.click(await driver.get('tree_point', target));
      await driver.confirm(async () => (await driver.get('tree_node', target))?.expanded === q.expanded);
    }
  }
  if (q.action === 'copy_cell') {
    driver.need(kind === 'tree' ? q.row === undefined : q.row !== undefined, 'PREVIEW_VIEW_MISMATCH');
    return copySelection(driver, q, initial, {column: q.column ?? 'Value', row: q.row,
      path_id: q.path_id, index_label: q.index_label});
  }
  return {};
}

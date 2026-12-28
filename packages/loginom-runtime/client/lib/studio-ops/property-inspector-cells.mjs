export function inspectorCells(rt, state, {tree, element}, {root, records}, parameters, display, redactor) {
  const {action, cell, end_cell, menu_command, direction} = parameters;
  const keys = ['property', 'value'];
  const headers = ['text', 'DisplayValue'].map(key => rt.native(state.control('PropertyInspector;trpInspector;headercontainer;' + key)));
  const resolve = address => {
    let target = root;
    for (const label of address.path) {
      const parent = target;
      target = rt.one(records.filter(record => record.parentNode === parent && record.data?.text === label), 'inspector cell path');
      rt.need(target, 'The requested inspector cell is not in the open tree');
    }
    return [records.indexOf(target), keys.indexOf(address.column)];
  };
  const render = tree.getView?.();
  const targetCell = (i, j) => {
    const record = records[i];
    const row = render?.getNode?.(record);
    if (!rt.visible(row) || !element.contains(row) || render.getRecord?.(row) !== record) return null;
    const id = headers[j]?.id;
    const itemId = headers[j]?.getItemId?.() ?? headers[j]?.itemId;
    return rt.one(rt.all('.x-grid-cell', row).filter(cell =>
      (id && cell.classList.contains('x-grid-cell-' + id)) ||
      (itemId && cell.classList.contains('x-grid-cell-' + itemId))), 'rendered inspector cell');
  };
  if (action === 'navigate') {
    const position = render?.getNavigationModel?.()?.getPosition?.();
    const rowIndex = records.indexOf(position?.record);
    const columnIndex = headers.indexOf(position?.column ?? null);
    const active = rowIndex >= 0 && columnIndex >= 0 && headers[columnIndex] && targetCell(rowIndex, columnIndex);
    if (!active?.contains(document.activeElement)) return {};
    const marker = (row, column) => {
      const id = records[row]?.getId?.();
      return (typeof id === 'string' || Number.isSafeInteger(id)) && headers[column] ? {id, row, column} : null;
    };
    const nextRow = rowIndex + Number(direction === 'down') - Number(direction === 'up');
    const nextColumn = columnIndex + Number(direction === 'right') - Number(direction === 'left');
    return {
      position:marker(rowIndex, columnIndex), destination:marker(nextRow, nextColumn),
      selected:active.classList.contains('x-grid-cell-selected'),
    };
  }
  const [firstRow, firstColumn] = resolve(cell);
  const [lastRow, lastColumn] = resolve(end_cell ?? cell);
  const clean = redactor();
  const expected = new Set();
  for (let i = Math.min(firstRow, lastRow); i <= Math.max(firstRow, lastRow); i++) {
    for (let j = Math.min(firstColumn, lastColumn); j <= Math.max(firstColumn, lastColumn); j++) {
      const target = targetCell(i, j);
      rt.need(target, 'The requested inspector range is not fully rendered');
      if (action === 'copy') {
        const shown = target.textContent;
        const expectedText = j === 0 ? records[i].data.text : display(records[i], clean);
        rt.need(clean.text(shown) === shown && (
          expectedText === shown || expectedText === null && (shown === '' || shown === '\u00a0') &&
          records[i].data.DisplayValue == null
        ), 'The inspector cell does not have a safe confirmed display value');
      }
      expected.add(target);
    }
  }
  const selectedCells = rt.all('.x-grid-cell-selected', element);
  const size = (Math.abs(lastRow - firstRow) + 1) * (Math.abs(lastColumn - firstColumn) + 1);
  rt.need(expected.size === size, 'The rendered inspector range is ambiguous');
  const active = document.activeElement;
  const focused = element.contains(active);
  // Ext JS temporarily focuses this offscreen textarea while the browser handles Ctrl+C.
  const clipboardFocus = action === 'copy' && active?.tagName === 'TEXTAREA' &&
    active.parentElement === document.body && active.tabIndex === -1 &&
    active.style.position === 'absolute' && active.style.top === '-1000px' &&
    active.style.width === '1px' && active.style.height === '1px';
  const target = records[firstRow];
  if (action === 'tooltip') {
    const dom = targetCell(firstRow, firstColumn);
    const inner = rt.one(rt.all('.x-grid-cell-inner', dom), 'inspector cell text');
    rt.need(inner && typeof inner.scrollWidth === 'number' && typeof inner.clientWidth === 'number',
      'The inspector cell text has no measurable layout');
    const expectedText = firstColumn === 0 ? target.data.text : display(target, clean);
    rt.need(typeof expectedText === 'string' && clean.text(expectedText) === expectedText &&
      inner.textContent === expectedText, 'The tooltip source is not a safe confirmed display value');
    const overflow = inner.scrollWidth > inner.clientWidth;
    const tip = rt.one(rt.exact('ttip').filter(el => el.closest('.x-tip')), 'visible overflow tooltip');
    return {
      hover:rt.hitPoint(inner), overflow, tipVisible:Boolean(tip),
      tipExpected:overflow || Boolean(dom.getAttribute('data-qtip') || inner.getAttribute('data-qtip')),
      tooltip:tip?.textContent === expectedText ? expectedText : null,
    };
  }
  const leaf = record => record.data?.leaf === true || record.data?.expandable === false || record.isLeaf?.() === true;
  const expanded = record => record.isExpanded?.() === true && record.childNodes?.length > 0;
  const collapsed = record => record.isExpanded?.() === false && !records.some(child => child.parentNode === record);
  const menuResult = menu_command && (target === root
    ? records.slice(1).every(record => leaf(record) || (menu_command === 'expand' ? expanded(record) : collapsed(record)))
    : leaf(target) || (menu_command === 'expand' ? expanded(target) : collapsed(target)));
  return {
    start:rt.hitPoint(targetCell(firstRow, firstColumn)), end:rt.hitPoint(targetCell(lastRow, lastColumn)),
    size, focused, clipboardFocus, menuResult,
    selected:selectedCells.length === size && selectedCells.every(cell => expected.has(cell)),
  };
}

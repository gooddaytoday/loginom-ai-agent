// Serialized with the Cube browser surface. Keep display text separate from raw values.
export function normalizeCubeHeaderId(id) {
  return id && typeof id === 'object' ? [id.DW0, id.DW1, id.DW2, id.DW3].join(':') : id ?? null;
}

// Serialized into the Cube document by layout and both detail operations.
export async function revealCubeCell(grid, root, address, totals, windowReady, clear, deadline) {
  const { row_index: row, col_index: col } = address;
  if (!Number.isSafeInteger(totals.rows) || !Number.isSafeInteger(totals.cols)
    || row < 0 || col < 0 || row >= totals.rows || col >= totals.cols || !clear()) return false;
  const previous = windowReady ? null : grid.FCellEls?.map(line => line?.slice());
  const raw = grid.FCellRawData;
  const ready = windowReady ?? (() => {
    const y = row - (grid.FromRow ?? 0), x = col - (grid.FromCol ?? 0);
    const cell = grid.FCellEls?.[y]?.[x];
    // FromRow/FromCol can already refer to the new window while the old cells are still mounted.
    return cell && root.contains(cell) && (cell !== previous?.[y]?.[x] || grid.FCellRawData !== raw);
  });
  const wait = async () => {
    for (let attempt = 0; attempt < 8 && clear() && Date.now() < deadline; attempt++) {
      if (ready()) return true;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    return clear() && ready();
  };
  const commands = [
    [['ScrollToCell', col, row]],
    [['ScrollToRow', row], ['ScrollToCol', col]],
    [['ScrollToIdx', col, row]],
  ];
  for (const commandsForMethod of commands) {
    let moved = false;
    for (const [method, ...args] of commandsForMethod) {
      if (typeof grid[method] !== 'function' || !clear() || Date.now() >= deadline) continue;
      try {
        await grid[method](...args);
        moved = true;
      } catch {
        // Some Studio grids expose only a subset of the native scroll methods.
      }
    }
    if (moved && await wait()) return true;
  }

  const cell = grid.FCellEls?.find(line => line?.some(el => root.contains(el)))?.find(el => root.contains(el));
  const panes = [...root.querySelectorAll('[data-tid]')].filter(el => el.getAttribute('data-tid').endsWith(';cmpPivotGrid'));
  const pane = cell ? panes.find(el => el.contains(cell)) : panes.length === 1 ? panes[0] : null;
  const ownedScroller = grid.Elements?.CellsScrollerEl;
  const nativeScroller = ownedScroller && root.contains(ownedScroller) ? ownedScroller
    : pane?.querySelectorAll('.bg-viewers-cube-pivot-cells-scroller')[0];
  const candidates = [];
  for (let el = cell?.parentElement ?? pane; el && el !== root; el = el.parentElement) candidates.push(el);
  if (!cell && pane) candidates.push(...pane.querySelectorAll('div'));
  const scroller = (size, client, overflow) => {
    if (nativeScroller && nativeScroller[size] > nativeScroller[client]) return nativeScroller;
    return candidates.find(el => el[size] > el[client] && /^(auto|scroll|overlay)$/.test(getComputedStyle(el)[overflow]));
  };
  const vertical = scroller('scrollHeight', 'clientHeight', 'overflowY');
  const horizontal = scroller('scrollWidth', 'clientWidth', 'overflowX');
  const position = (target, origin, visible, total, maximum, previous) => {
    const step = maximum / Math.max(1, total - visible);
    const estimate = previous === undefined ? target * step : previous + (target - origin) * step;
    return Math.max(0, Math.min(maximum, Math.round(estimate)));
  };
  for (let attempt = 0; attempt < 4 && clear() && Date.now() < deadline; attempt++) {
    const changed = new Set();
    if (vertical) {
      const current = vertical.scrollTop;
      vertical.scrollTop = position(row, grid.FromRow ?? 0, grid.FCellEls?.length ?? 1, totals.rows,
        vertical.scrollHeight - vertical.clientHeight, attempt ? current : undefined);
      if (vertical.scrollTop !== current) changed.add(vertical);
    }
    if (horizontal) {
      const current = horizontal.scrollLeft;
      horizontal.scrollLeft = position(col, grid.FromCol ?? 0, grid.FCellEls?.[0]?.length ?? 1, totals.cols,
        horizontal.scrollWidth - horizontal.clientWidth, attempt ? current : undefined);
      if (horizontal.scrollLeft !== current) changed.add(horizontal);
    }
    if (!changed.size) break;
    for (const element of changed) element.dispatchEvent(new Event('scroll'));
    if (await wait()) return true;
  }
  return false;
}

export function readCubeMatrix(grid, { row_offset, col_offset, max_rows, max_cols }, totals, requireRaw = false) {
  const rowHeaders = grid?.FRowHeadersRaw ?? [];
  const colHeaders = grid?.FColHeadersRaw ?? [];
  const fromRow = Number.isInteger(grid?.FromRow) && grid.FromRow > 0 ? grid.FromRow : 0;
  const fromCol = Number.isInteger(grid?.FromCol) && grid.FromCol > 0 ? grid.FromCol : 0;
  const elements = grid?.FCellEls;
  // Studio stores viewport data. A full raw array can also cover the viewport at its absolute offset.
  const rawAxis = (length, from, visible, storeCount) => {
    const count = Number.isSafeInteger(storeCount) ? storeCount : 0;
    const full = count <= length && (visible > 0 ? length >= from + visible : count > 0 && count === length);
    const start = full ? 0 : from;
    return { start, total: Math.max(start + length, count) };
  };
  const { start: rawFromRow, total: rows_total } = rawAxis(rowHeaders.length, fromRow, elements?.length, totals?.rows);
  const { start: rawFromCol, total: cols_total } = rawAxis(colHeaders.length, fromCol,
    elements?.[0]?.length ?? grid?.FColumnWidths?.length, totals?.cols);
  const rawData = grid?.FCellRawData;
  const dataFromRow = rawAxis(rawData?.length ?? 0, fromRow, elements?.length, totals?.rows).start;
  const dataFromCol = rawAxis(rawData?.find?.(Array.isArray)?.length ?? 0, fromCol,
    elements?.[0]?.length ?? grid?.FColumnWidths?.length, totals?.cols).start;
  const parts = headers => headers.map(part => ({
    caption: String(part.Caption ?? ''),
    level: part.Level ?? null,
    index: part.Index ?? null,
    header_id: normalizeCubeHeaderId(part.HeaderID),
    total: Boolean(part.Total),
    expandable: Boolean(part.Expandable),
    expanded: Boolean(part.Expanded),
    sorted: part.Sorted ?? null,
    sort_nested: part.SortNested ?? null,
    sort_header_index: part.SortHeaderIndex ?? null,
    fact: part.CaseNode ? {
      name: part.CaseNode.CaseName,
      aggregation: part.CaseNode.DisplayFunctionType,
      type: part.CaseNode.Type,
    } : null,
  }));
  const pageLength = (offset, limit, total) => Math.min(limit, Math.max(0, total - offset));
  const rows = Array.from({ length: pageLength(row_offset, max_rows, rows_total) }, (_, i) => {
    const row_index = row_offset + i;
    const local = row_index - rawFromRow;
    const headers = rowHeaders[local];
    return { row_index, parts: parts(headers ?? []), total: Boolean(headers && grid.FRowTotalIdx?.[local]) };
  });
  const columns = Array.from({ length: pageLength(col_offset, max_cols, cols_total) }, (_, i) => {
    const col_index = col_offset + i;
    const local = col_index - rawFromCol;
    const headers = colHeaders[local];
    return { col_index, parts: parts(headers ?? []), total: Boolean(headers && grid.FColTotalIdx?.[local]) };
  });
  let unavailable = false;
  const maxSafeInteger = BigInt(Number.MAX_SAFE_INTEGER);
  const cells = rows.map(({ row_index }) => columns.map(({ col_index }) => {
    const rawRow = row_index - rawFromRow, rawCol = col_index - rawFromCol;
    const elRow = row_index - fromRow, elCol = col_index - fromCol;
    const loaded = rowHeaders[rawRow] && colHeaders[rawCol];
    const raw = loaded ? rawData?.[row_index - dataFromRow]?.[col_index - dataFromCol] : undefined;
    const element = loaded && (!requireRaw || raw !== undefined) && elRow >= 0 && elCol >= 0
      ? elements?.[elRow]?.[elCol] : undefined;
    const text = element?.textContent ?? (raw == null ? '' : String(raw));
    const decimal = typeof raw === 'string'
      && /^-?(?:(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+|\d+)(?:[.,]\d+)?|[.,]\d+)(?:e[+-]?\d+)?$/i.test(raw)
      ? raw.replace(/[ \u00a0\u202f]/g, '').replace(',', '.') : null;
    const whole = decimal?.match(/^(-?\d+)(?:\.\d+)?$/)?.[1];
    const integer = whole === undefined ? null : BigInt(whole);
    const unsafeInteger = integer !== null && (integer < -maxSafeInteger || integer > maxSafeInteger);
    const number = typeof raw === 'number' ? raw : decimal !== null && !unsafeInteger ? Number(decimal) : NaN;
    const numeric_value = Number.isFinite(number) ? number : null;
    const value_kind = numeric_value !== null ? 'number' : unsafeInteger || text !== '' ? 'text'
      : raw === null || raw === '' || element ? 'empty_or_null' : 'unavailable';
    unavailable ||= value_kind === 'unavailable';
    return {
      row_index, col_index, text, raw: raw ?? null, numeric_value, value_kind,
      negative: unsafeInteger ? integer < 0n
        : element?.classList?.contains('bg-viewers-cube-pivot-negativecell') ?? (numeric_value !== null && numeric_value < 0),
    };
  }));
  const rows_truncated = Math.min(rows.length, rowHeaders.length) < rows_total;
  const cols_truncated = Math.min(columns.length, colHeaders.length) < cols_total;
  return {
    row_offset, col_offset, rows_total, cols_total, rows, columns, cells,
    rows_truncated, cols_truncated,
    cells_truncated: unavailable || rows_truncated && cols_total > 0 || cols_truncated && rows_total > 0,
  };
}

export function trimCubeMatrix(output) {
  const { matrix } = output;
  if (matrix?.rows.length) {
    matrix.rows.pop();
    matrix.cells.pop();
    matrix.rows_truncated = true;
  } else if (matrix?.columns.length) {
    matrix.columns.pop();
    matrix.cols_truncated = true;
  } else if (output.fields?.length) {
    output.fields.pop();
    output.fields_truncated = true;
    return true;
  } else {
    return false;
  }
  matrix.cells_truncated ||= matrix.rows_total > 0 && matrix.cols_total > 0;
  return true;
}

export function planCubeAxes(current, fields, request) {
  const axes = Object.fromEntries(['rows', 'columns', 'filters'].map(axis => [
    axis, [...(request[axis] ?? (request.clear_all ? [] : current[axis]))],
  ]));
  const names = Object.values(axes).flat();
  const available = new Set(fields);
  if (names.some(name => !available.has(name))) return { refusal: 'CUBE_FIELD_UNAVAILABLE' };
  if (new Set(names).size !== names.length) return { refusal: 'CUBE_DUPLICATE_FIELD' };
  return { axes };
}

export function cubeHierarchyState(grid, { scope, axis, path, level, state }, totals) {
  const headers = { rows: grid?.FRowHeadersRaw ?? [], columns: grid?.FColHeadersRaw ?? [] };
  if (scope === 'node') {
    const matches = [];
    for (const [index, parts] of headers[axis].entries()) {
      const levels = parts.filter(part => part.Level >= 0 && !part.CaseNode);
      const prefix = levels.slice(0, path.length);
      const part = prefix.at(-1);
      if (prefix.length === path.length && !part.Total
        && prefix.every((header, i) => String(header.Caption ?? '') === path[i])) {
        matches.push({ index, level: part.Level, expandable: Boolean(part.Expandable), expanded: Boolean(part.Expanded),
          id: normalizeCubeHeaderId(part.HeaderID) ?? part.Index ?? null });
      }
    }
    const match = matches.find(item => item.expandable) ?? matches[0];
    if (!match || matches.some(item => item.expandable && item !== match && (match.id == null || item.id !== match.id))) {
      return null;
    }
    return match;
  }
  const axes = scope === 'all' ? ['rows', 'columns'] : [axis ?? scope];
  const parts = axes.flatMap(axis => headers[axis].flatMap(parts => parts.filter(part =>
    part.Expandable && !part.Total && (level === undefined || part.Level === level))));
  const incomplete = axes.some(axis => axis === 'rows'
    ? totals?.rows > headers.rows.length || grid?.FromRow > 0
    : totals?.cols > headers.columns.length || grid?.FromCol > 0);
  return { target_count: parts.length, incomplete,
    matches: parts.every(part => Boolean(part.Expanded) === (state === 'expand')) };
}

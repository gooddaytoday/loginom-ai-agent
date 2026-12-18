// Serialized with the Cube browser surface. Keep display text separate from raw values.
export function normalizeCubeHeaderId(id) {
  return id && typeof id === 'object' ? [id.DW0, id.DW1, id.DW2, id.DW3].join(':') : id ?? null;
}

export function readCubeMatrix(grid, { row_offset, col_offset, max_rows, max_cols }, totals) {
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
    const element = loaded && elRow >= 0 && elCol >= 0 ? elements?.[elRow]?.[elCol] : undefined;
    const raw = loaded ? grid.FCellRawData?.[rawRow]?.[rawCol] : undefined;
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

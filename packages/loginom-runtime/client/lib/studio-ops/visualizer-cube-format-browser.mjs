// Serialized with the shared Cube surface and executed in the prepared document.
export async function cubeFormatSurface({ base, root, clear, isPauseMask, rt, task, step, arg }) {
  const panel = base.FCubeFormatPanel;
  const dialog = panel?.View?.el?.dom;
  const tid = el => el?.getAttribute('data-tid');
  const dialogTid = tid(root) + ';CubeFormatPanel';
  const owned = tid(dialog) === dialogTid && rt.visible(dialog);
  const control = (parent, suffix) => rt.one(rt.all('[data-tid]', parent)
    .filter(el => tid(el).endsWith(';' + suffix)), suffix);
  const masked = () => {
    const overlay = rt.classifyOverlays({ expectedModal: dialog });
    return overlay.foreignDialogs.length || overlay.menus.length || overlay.errorDialogs.length
      || overlay.blockingMasks.some(mask => {
        if (isPauseMask?.(mask)) return false;
        // ExtJS masks disabled format controls while leaving the dialog interactive.
        const disabledControl = mask.parentElement?.closest('.x-item-disabled');
        return !disabledControl || disabledControl === dialog || !dialog.contains(disabledControl)
          || !mask.matches('.x-mask.x-border-box') || Boolean(rt.text(mask));
      });
  };
  const grid = base.FPivotGrid;
  const nameOf = async dim => await dim.get_SourceName() || await dim.get_Name();
  const cache = base.FCachedCubeView;
  if (step === 'format_closed') return !owned && clear();
  if (step === 'format_open') {
    if (!clear() || base.FStatus !== 4 || !grid || !cache) return null;
    // Studio can drop the locked handler call while the active grid is still initializing.
    if (!cache.FSuspendUpdate && grid.FCasesStoreVersion === -1 && grid.FCellsRenderMode === 3) return null;
    return rt.hitPoint(control(root, 'btnFormatCube'));
  }
  if (step === 'format_render') {
    if (!clear() || base.FStatus !== 4) return null;
    const after = generation();
    if (arg.before?.required.some(index => after[index] === arg.before.versions[index])) return null;
    const rendered = await witnesses(arg.targets, arg.settings);
    return rendered?.map(({ axis, ...row }) => row) ?? null;
  }
  if (!owned || masked()) return null;
  if (step === 'format_cancel') return rt.hitPoint(control(dialog, 'btnCancel'));
  if (step === 'format_apply') {
    return generation().every((version, index) => version === arg[index])
      ? rt.hitPoint(control(dialog, 'btnApply')) : null;
  }
  if (base.FStatus !== 4 || !cache) return null;
  if (step === 'format_render_baseline') {
    const versions = generation();
    const rendered = await witnesses(arg);
    const required = [...new Set(rendered?.map(row => row.axis === 'rows' ? 1 : row.axis === 'columns' ? 2 : 0))];
    if (cache.FSuspendUpdate || !rendered || required.some(index => !Number.isInteger(versions[index]))) {
      return { refusal: task.uncertain };
    }
    return { versions, required };
  }

  const targetType = step === 'format_list' ? arg : (arg.row ?? arg).fact === undefined ? 'dimension' : 'fact';
  const fact = targetType === 'fact';
  const tabs = panel.Items?.pnlCasesDimensions;
  const table = fact ? panel.Items?.grdCases : panel.Items?.grdDimensions;
  const editor = fact ? panel.FCasesFormatPanelController : panel.FDimensionsFormatPanelController;
  const tabTid = dialogTid + ';pnlCasesDimensions;t.br;' + (fact ? 'tb' : 'tb-1');
  if (!tabs || !editor || !table || !rt.inside(dialog, tabTid)) return null;
  const ownerTab = tabs.items?.getAt(fact ? 0 : 1);
  if (!ownerTab) return null;
  if (tabs.getActiveTab() !== ownerTab) tabs.setActiveTab(ownerTab);
  const tableEl = table.el?.dom;
  if (!rt.visible(tableEl) || !ownerTab.el?.dom?.contains(tableEl) || !dialog.contains(tableEl) || !tid(tableEl)?.endsWith(fact ? ';grdCases' : ';grdDimensions')) {
    return null;
  }
  const store = table.getStore();
  const proof = rt.readCompleteStoreRows(store, { maxItems: 10_000 });
  const collection = store.getProxy()?.getCollection?.();
  const count = await collection?.get_Count?.();
  if (!Number.isSafeInteger(count) || count < 0 || count > 10_000 || masked()) return null;
  // Studio filters the dimension store to row and column dimensions.
  const data = store.getData();
  const source = data?.getSource?.()?.items ?? data?.items;
  const shown = data?.items;
  const free = globalThis.bg.TBGCubeDimensionType.cdtFree;
  if (!Array.isArray(source) || source.length !== count || !Array.isArray(shown) || shown.length !== store.getCount()) {
    return null;
  }
  const expectedItems = fact ? source : source.filter(record => record.data.DimensionType !== free);
  const localFilter = !fact && ['store_filtered', 'store_count_or_limit'].includes(proof.reason);
  const inventory = new Set(expectedItems);
  if (!(proof.complete || localFilter) || shown.length !== inventory.size
    || !shown.every(record => inventory.delete(record))) return null;

  if (step === 'format_list') {
    const rows = await Promise.all(shown.map(async (record, pos) => {
      const { Index, DataType, SubFunctionType, DisplayFunctionType, CaseDisplayName, DisplayName } = record.data;
      if (!Number.isInteger(Index) || Index < 0 || !Number.isInteger(DataType)) return null;
      const item = record.data.$self ?? await collection.getItem(source === shown ? pos : source.indexOf(record));
      const name = fact ? await (await item.get_CubeCase()).get_Name() : await nameOf(item);
      if (!name || fact && (!Number.isInteger(SubFunctionType) || !Number.isInteger(DisplayFunctionType))) return null;
      return fact ? { index: Index, name, label: CaseDisplayName || name, data_type: DataType,
        fact: name, agg: DisplayFunctionType, display: SubFunctionType }
        : { index: Index, name, label: DisplayName || name, data_type: DataType, dimension: name };
    }));
    if (masked() || !rt.visible(dialog) || rows.some(row => !row)
      || new Set(rows.map(row => row.index)).size !== rows.length
      || new Set(rows.map(row => JSON.stringify([row.name, row.agg, row.display]))).size !== rows.length) return null;
    return rows;
  }

  const { index, sample_value, ...identity } = arg.row ?? arg;
  const record = rt.one(shown.filter(record => record.data.Index === index), 'Cube format item');
  if (!record || record.data.DataType !== identity.data_type) return null;
  const selection = table.getSelectionModel();
  selection.select(record);
  if (selection.getSelection().length !== 1 || selection.getSelection()[0] !== record) return null;
  const items = editor.Items;
  const raw = items.edtFormatStr;
  const active = items.cntFormat.checkboxCmp;
  const custom = items.cbFormatStr;
  const dateGrid = items.grdDateFormat;
  const type = globalThis.bg.TBGDataType;
  const numeric = [type.dtInteger, type.dtFloat].includes(identity.data_type);
  const date = type.dtDateTime === identity.data_type;
  const disabled = cmp => !cmp || cmp.disabled || cmp.isDisabled?.();
  const value = cmp => cmp?.getValue?.() ?? null;
  const alignments = ['left', 'right', 'center'];
  const numbers = {
    decimals: items.edtDecimalDigit, thousands_separator: items.cbThousand,
    currency: items.edtCurrency, exponential: items.cbScientific,
  };
  const enabled = numeric || date ? value(active) : null;
  const customMode = value(custom);
  const hasCustomMask = enabled && customMode && Boolean(value(raw));
  if (date) {
    const dateStore = dateGrid?.getStore?.();
    if (!(dateStore?.getCount?.() > 0) || ('FDateFormatStore' in editor && editor.FDateFormatStore !== dateStore)) return null;
    const dateSelection = dateGrid.getSelectionModel();
    const { DisplayFormat } = record.data;
    if (enabled && !customMode && DisplayFormat && !dateSelection.getSelection().length
      && dateStore.findRecord(items.colDateFormat.dataIndex, DisplayFormat, 0, false, true, true)) {
      // Selecting the same row again is a no-op after the preset store loads.
      selection.deselectAll();
      selection.select(record);
      if (!dateSelection.getSelection().length) return null;
    }
  }
  if (step === 'format_row') {
    const use_custom_format = enabled == null ? null : hasCustomMask;
    const dateFormat = dateGrid.getSelectionModel().getSelection()[0]?.get(items.colDateFormat.dataIndex);
    return {
      index, ...identity,
      align: fact && (numeric || date) ? alignments[value(items.cbbHAlignment)] ?? null : null,
      negative_red: fact && numeric ? value(items.cbNegValuesRedColor) : null,
      format_enabled: enabled, use_custom_format,
      custom_format: use_custom_format ? value(raw) : null,
      date_format: date && enabled && !customMode ? dateFormat ?? null : null,
      ...Object.fromEntries(Object.entries(numbers)
        .map(([key, cmp]) => [key, numeric && enabled && !customMode ? value(cmp) : null])),
      sample_result: await sample(sample_value),
    };
  }
  const { patch } = arg;
  const reset = patch.custom_format === null || patch.reset_custom_format === true;
  const hasMask = typeof patch.custom_format === 'string';
  const numericKeys = Object.keys(numbers).filter(key => key in patch);
  const hasStandardFormat = numericKeys.length > 0 || 'date_format' in patch;
  const hasFormat = reset || hasMask || hasStandardFormat;
  const unsupported = !numeric && !date || !fact && ('align' in patch || 'negative_red' in patch)
    || !numeric && ('negative_red' in patch || numericKeys.length) || !date && 'date_format' in patch;
  if (unsupported) return { refusal: 'CUBE_FORMAT_UNSUPPORTED' };
  const invalid = { refusal: task.invalid };
  if (hasMask && (reset || !patch.custom_format || hasStandardFormat)
    || hasFormat && !enabled && patch.format_enabled !== true
    || hasStandardFormat && hasCustomMask && !reset) return invalid;
  const set = (cmp, next) => {
    if (value(cmp) === next) return true;
    if (masked() || disabled(cmp)) return false;
    cmp.setValue(next);
    return value(cmp) === next && cmp.isValid?.() !== false;
  };
  if ('align' in patch && !set(items.cbbHAlignment, alignments.indexOf(patch.align))) return invalid;
  if ('negative_red' in patch && !set(items.cbNegValuesRedColor, patch.negative_red)) return invalid;
  if ('format_enabled' in patch && !set(active, patch.format_enabled)) return invalid;
  if (hasMask && (!set(custom, true) || !set(raw, patch.custom_format) || raw.isValid() !== true)) return invalid;
  if ((reset || hasStandardFormat && value(custom) && !hasCustomMask) && !set(custom, false)) return invalid;
  if ('date_format' in patch) {
    const preset = dateGrid.getStore().findRecord(items.colDateFormat.dataIndex, patch.date_format, 0, false, true, true);
    if (!preset || disabled(dateGrid)) return invalid;
    dateGrid.getSelectionModel().select(preset);
    if (dateGrid.getSelectionModel().getSelection()[0] !== preset) return invalid;
  }
  // Scientific notation can disable the grouping and currency controls.
  if (patch.exponential === false && !set(numbers.exponential, false)) return invalid;
  for (const key of numericKeys) {
    if (key !== 'exponential' && !set(numbers[key], patch[key])) return invalid;
  }
  if (patch.exponential === true && !set(numbers.exponential, true)) return invalid;
  if (hasFormat && (raw.isValid() !== true || await sample(task.parameters.sample_value) === null)) return invalid;
  // Flush this row into the dialog's local store before selecting any other target.
  editor.ApplyChanges();
  selection.deselectAll();
  return { staged: true };

  async function sample(sampleValue) {
    if ((!numeric && !date) || raw.isValid?.() === false) return null;
    const source = items.edtSampleSource;
    const requested = sampleValue === undefined ? null : String(sampleValue);
    if (requested !== null && disabled(source)) return null;
    const mask = value(raw) ?? '';
    let result;
    try {
      if (numeric && task.parameters.apply === false && requested !== null
        && /^[+-]?(?:\d*[.,]\d+(?:e[+-]?\d+)?|\d+e[+-]?\d+)$/i.test(requested)) {
        // Use the editor's native formatter with the Studio locale and a fractional sample type.
        // OnSampleChange would send the target's Integer type and reject the fraction.
        const decimal = editor.GetSample?.(2)?.match(/([.,])\d+(?:e[+-]?\d+)?$/i)?.[1]
          ?? globalThis.Ext?.util?.Format?.decimalSeparator;
        const localized = decimal === ',' ? requested.replace('.', ',')
          : decimal === '.' ? requested.replace(',', '.') : requested;
        result = await editor.FFormatController.TestDisplayFormat(localized, mask, type.dtFloat);
      } else {
        if (requested !== null) {
          source.setValue(requested);
          if (value(source) !== requested || source.isValid?.() === false) return null;
        }
        if (!value(source)) return null;
        // The sample field's change callback is async. Await a preview of this exact mask.
        await editor.TestDisplayFormat(mask);
        result = value(items.edtSampleResult);
      }
    } catch {
      return null;
    }
    return !masked() && result != null && result !== '' ? String(result) : null;
  }

  function generation() {
    return [grid?.FCellStoreVersion, grid?.FRowHeaderStoreVersion, grid?.FColHeaderStoreVersion];
  }

  async function witnesses(targets, settings) {
    const result = [];
    const elements = grid?.Elements;
    if (!elements) return null;
    const cellEls = grid.FCellEls ?? [];
    const rowHeaders = grid.FRowHeadersRaw ?? [];
    const colHeaders = grid.FColHeadersRaw ?? [];
    const rawData = grid.FCellRawData ?? [];
    const fromRow = Number.isInteger(grid.FromRow) && grid.FromRow > 0 ? grid.FromRow : 0;
    const fromCol = Number.isInteger(grid.FromCol) && grid.FromCol > 0 ? grid.FromCol : 0;
    const visibleRows = cellEls.length;
    const visibleCols = cellEls[0]?.length ?? grid.FColumnWidths?.length;
    const rowCount = base.FPivotDataSource?.RowHeaderStore?.ItemsCount;
    const colCount = base.FPivotDataSource?.ColHeaderStore?.ItemsCount;
    // Match readCubeMatrix's origin rule, independently for headers and values.
    const rawStart = (length, from, visible, storeCount) => {
      const count = Number.isSafeInteger(storeCount) ? storeCount : 0;
      const full = count <= length && (visible > 0 ? length >= from + visible : count > 0 && count === length);
      return full ? 0 : from;
    };
    const rawFromRow = rawStart(rowHeaders.length, fromRow, visibleRows, rowCount);
    const rawFromCol = rawStart(colHeaders.length, fromCol, visibleCols, colCount);
    const rawDataFromRow = rawStart(rawData.length, fromRow, visibleRows, rowCount);
    const sameFact = (node, target) => node?.CaseName === target.fact
      && node.DisplayFunctionType === target.agg && node.Type === target.display;
    for (const target of targets) {
      const samples = [];
      if (target.target_type === 'fact') {
        const owner = elements.CellsContentEl;
        if (!rt.visible(owner) || !root.contains(owner)) return null;
        const format = settings?.find(row => row.fact === target.fact && row.agg === target.agg
          && row.display === target.display);
        for (const [y, cells] of cellEls.entries()) {
          if (!Array.isArray(cells)) continue;
          const absRow = fromRow + y;
          const rowFact = rowHeaders[absRow - rawFromRow]?.at(-1)?.CaseNode;
          const dataRow = rawData[absRow - rawDataFromRow];
          const rawDataFromCol = rawStart(dataRow?.length ?? 0, fromCol, visibleCols, colCount);
          for (const [x, cell] of cells.entries()) {
            const absCol = fromCol + x;
            const node = rowFact ?? colHeaders[absCol - rawFromCol]?.at(-1)?.CaseNode;
            if (!sameFact(node, target) || !rt.visible(cell) || !owner.contains(cell)) continue;
            const source = dataRow?.[absCol - rawDataFromCol];
            const text = cell.textContent;
            if (source == null || text === '') continue;
            const negative_red = cell.classList.contains('bg-viewers-cube-pivot-negativecell');
            if (settings && (String(source) !== text
              || negative_red !== (format.negative_red === true && text.startsWith('-'))
              || format.align && cell.style.textAlign !== format.align)) return null;
            if (!samples.some(sample => sample.negative_red === negative_red)) {
              samples.push({ target_type: 'fact', name: target.fact, agg: target.agg, display: target.display,
                text, negative_red });
            }
          }
        }
      } else {
        for (const [axis, dims, owner, headers, from, rawFrom, visible] of [
          ['rows', cache.RowsDimensions, elements.RowHeaderTableEl, rowHeaders, fromRow, rawFromRow, visibleRows],
          ['columns', cache.ColsDimensions, elements.ColHeaderTableEl, colHeaders, fromCol, rawFromCol, visibleCols],
        ]) {
          const count = await dims?.get_Count();
          if (!Number.isSafeInteger(count) || count < 0) return null;
          const names = await Promise.all(Array.from({ length: count }, async (_, i) => nameOf(await dims.getItem(i))));
          const level = names.indexOf(target.dimension);
          if (level < 0 || !rt.visible(owner) || !root.contains(owner)) continue;
          for (const cell of rt.all(`td[data-y="${level}"][data-x]`, owner)) {
            const index = Number(cell.getAttribute('data-x'));
            const text = [...cell.children].find(child => child.tagName === 'DIV')?.textContent;
            if (!text || !Number.isInteger(index) || index < 0) continue;
            // Header cells can expose a viewport-local or absolute data-x.
            const confirmed = [from + index, index].some(absolute => {
              if (absolute < from || visible > 0 && absolute >= from + visible) return false;
              const part = headers[absolute - rawFrom]?.find(part => part.Level === level);
              return part && !part.Total && text === part.Caption;
            });
            if (!confirmed) continue;
            samples.push({ target_type: 'dimension', name: target.dimension, text, negative_red: null, axis });
            break;
          }
        }
      }
      if (!samples.length) return null;
      result.push(...samples);
    }
    return result;
  }
}

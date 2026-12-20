// Serialized with the shared Cube surface.
export async function cubeFilterInventory(cache, need, details = false) {
  const sources = [
    ['rows', cache.RowsDimensions],
    ['columns', cache.ColsDimensions],
    ['filters', cache.FreeDimensions],
  ];
  const entries = await Promise.all(sources.map(async ([axis, source]) => {
    const count = await source?.get_Count();
    need(Number.isSafeInteger(count) && count >= 0, 'Cube dimensions unavailable');
    return Promise.all(Array.from({ length: count }, async (_, index) => {
      const dimension = await source.getItem(index);
      const enabled = await dimension.get_FilterEnabled();
      const usable = axis !== 'filters' || await dimension.get_FilterUsable();
      need(typeof enabled === 'boolean' && typeof usable === 'boolean', 'Cube dimension filter state unavailable');
      if (!usable && !enabled) return null;
      const name = await dimension.get_SourceName() || await dimension.get_Name();
      const identity = { axis, name, label: await dimension.get_DisplayName(), enabled, hidden: !usable };
      if (!details) return identity;
      const filter = await dimension.get_Filter();
      const [type, exclusive, loop, total, checked_count, selected_index] = await Promise.all([
        filter.get_FilterType(), filter.get_Exclusive(), filter.get_Rollable(),
        dimension.get_Count(), dimension.get_AcceptedCount(), dimension.get_FilterItemIndex(),
      ]);
      const mode = ['multiple', 'single', 'combined'][type];
      need(mode && [total, checked_count, selected_index].every(Number.isSafeInteger)
        && checked_count >= 0 && checked_count <= total, 'Cube dimension counts unavailable');
      return { ...identity, mode, policy: exclusive ? 'exclude' : 'include', loop, total,
        checked_count, selected_index, dimension };
    }));
  }));
  return entries.flat().filter(Boolean);
}

export async function cubeFiltersSurface(
  { base, root, clear, isPauseMask, rt, task, step, arg }, inventory, summary, readMatrix, members, valueOf, memberWindow,
  valueChecks, writeClipboard, scalar, settings,
) {
  const q = task.parameters;
  const bg = globalThis.bg;
  const tid = el => el.getAttribute('data-tid');
  const end = (root, suffix) => rt.one(rt.all('[data-tid]', root).filter(el => tid(el).endsWith(';' + suffix)), suffix);
  const kind = arg?.kind ?? (q.action === 'fact_filter' ? 'fact' : 'dimension');
  const panelTid = tid(root) + (kind === 'fact' ? ';CasesFilterPanel' : ';DimensionsFilterPanel');
  const cfp = base.FCasesFilterPanel;
  const panel = rt.one(rt.exact(panelTid));
  const ctrl = kind === 'fact' ? cfp : rt.native(panel)?.Controller;
  const control = name => end(panel, name);
  const allowed = () => {
    const overlay = rt.classifyOverlays({ expectedModal: panel });
    // ExtJS masks disabled controls inside the editor even when it is ready.
    const disabledControlMask = mask => {
      const owner = mask.parentElement;
      return owner !== panel && panel?.contains(owner) && owner.classList.contains('x-item-disabled')
        && mask.matches('.x-mask:not(.x-mask-msg)') && !rt.text(mask);
    };
    return !overlay.foreignDialogs.length && !overlay.errorDialogs.length
      && overlay.blockingMasks.every(mask => isPauseMask?.(mask) || disabledControlMask(mask))
      && overlay.menus.every(menu => panel && (menu.contains(panel) || panel.contains(menu)));
  };
  if (step === 'cancel') {
    if (!panel) return clear() ? { closed: true } : null;
    return ctrl && allowed() ? rt.hitPoint(control('btnCancel')) : null;
  }
  if (step === 'closed') return !panel && clear();
  if (base.FStatus !== 4 || !base.FCachedCubeView) return null;
  const cache = base.FCachedCubeView;
  const prep = () => rt.requireSession({ allowNested: true }).prepare;
  const owned = () => {
    const { model } = rt.requireSession({ allowNested: true });
    const card = model.FViewDescList?.[model.FActiveViewGuid];
    return card?.BaseView === base && rt.visible(root) && allowed();
  };
  const dimensionFor = async () => rt.one((await inventory(cache, rt.need, true))
    .filter(dim => !dim.hidden && dim.name === q.dimension), 'Cube filter dimension');
  const chip = (dim, suffix) => end(root,
    'tlb' + { rows: 'Row', columns: 'Col', filters: 'Filter' }[dim.axis] + 'DimReciever;' + dim.name + ';' + suffix);
  const marks = items => items.map(item => item.index + (item.checked ? '+' : '-')).join(',');
  const refusal = code => ({ refusal: code });
  const invalid = () => refusal('CUBE_FILTER_INVALID');
  const dimensionUnavailable = () => refusal('CUBE_FILTER_DIMENSION_UNAVAILABLE');
  const valueMissing = () => refusal('CUBE_FILTER_VALUE_NOT_FOUND');

  if (step === 'snapshot') {
    const grid = base.FPivotGrid;
    if (panel || !clear() || !grid) return null;
    // Studio leaves raw cell data unset for a calculated empty slice.
    if (grid.FRowHeadersRaw?.length > 0 && grid.FColHeadersRaw?.length > 0 && !grid.FCellRawData) return null;
    const state = await summary(base);
    const dimensions = (await inventory(cache, rt.need, true)).map(({ dimension, ...entry }) => entry);
    if (!clear() || base.FStatus !== 4) return null;
    const fact_filter = state.case_filter;
    if (!state.auto_calculate) state.warnings.push('cube_calculation_suspended');
    if (fact_filter) {
      for (const key of ['relation', 'top_bottom_n', 'part_of_total', 'value', 'min', 'max']) {
        const raw = fact_filter[key];
        const observed = scalar(raw);
        fact_filter[key] = observed;
        if (q.action === 'fact_filter' && raw instanceof Date && typeof q[key] === 'string' && observed !== q[key]) {
          // Keep the normalization evidence available to the client receipt validator.
          state.warnings.push('fact_filter_' + key + '_normalized_to_iso');
        }
      }
    }
    return {
      dimensions, fact_filter, hidden_fact_filter: state.hidden_fact_filter,
      warnings: state.warnings, auto_calculate: state.auto_calculate,
      matrix: readMatrix(grid, { row_offset: 0, col_offset: 0, max_rows: 8, max_cols: 8 }),
    };
  }
  if (step === 'open_filter') {
    if (panel || !clear()) return null;
    if (kind === 'fact') return rt.hitPoint(end(root, 'btnFilterCase'));
    const dim = await dimensionFor();
    return dim ? rt.hitPoint(chip(dim, 'btnCaption')) : dimensionUnavailable();
  }
  if (step === 'verify_dimension') {
    if (panel || !clear()) return null;
    const saved = prep().cubeFilterEdit;
    if (saved?.operation !== task.operationId) return null;
    const proof = saved.proof;
    const dim = await dimensionFor();
    if (!dim || dim.mode !== proof.mode || dim.policy !== proof.policy || dim.loop !== proof.loop
      || dim.mode !== 'multiple' && dim.selected_index !== proof.selected_index) return null;
    const list = await dim.dimension.get_ValueList();
    if (await list.get_ChangedCount() !== 0) return null;
    if (proof.marks !== null) {
      const { items } = await members(list, x => x);
      if (marks(items) !== proof.marks) return null;
    }
    if (!clear() || base.FStatus !== 4) return null;
    delete prep().cubeFilterEdit;
    return true;
  }
  if (step === 'move_ready' || step === 'move') {
    if (panel || !clear()) return null;
    const dim = await dimensionFor();
    if (!dim) return dimensionUnavailable();
    if (dim.mode === 'multiple') return invalid();
    const next = q.direction === 'next';
    const button = chip(dim, next ? 'btnForward' : 'btnBackward');
    const canMove = await dim.dimension[next ? 'get_CanMoveFilterForward' : 'get_CanMoveFilterBackward']();
    if (step === 'move_ready') return { canMove };
    if (!canMove) return refusal('CUBE_RESULT_UNCONFIRMED');
    const native = rt.native(button);
    rt.need(native && owned() && clear(), 'Cube step control unavailable');
    await base.FDDController[next ? 'OnMoveFilterForward' : 'OnMoveFilterBackward'](native);
    const after = await dim.dimension.get_FilterItemIndex();
    rt.need(after !== dim.selected_index && base.FStatus === 4 && clear(), 'Cube step unconfirmed');
    return { moved: true };
  }

  if (!panel || !ctrl || !allowed()) return null;
  const apply = ctrl.Items?.btnApply;
  if (step === 'apply') return rt.hitPoint(control('btnApply'));
  if (kind === 'fact') {
    if (step === 'editor') {
      const d = rt.readCompleteStoreRows(ctrl.FDimensionStore, { maxItems: 10_000 });
      const f = rt.readCompleteStoreRows(ctrl.FCaseStore, { maxItems: 10_000 });
      return d.complete && f.complete && Boolean(ctrl.FDisabledFilterRecord);
    }
    if (step === 'edit_fact') return editFact();
    return null;
  }

  const editor = ctrl.FNewState;
  const list = ctrl.FValueList;
  if (!editor || !list || !apply || apply.disabled || apply.isDisabled?.() || ctrl.FStore?.isLoading?.()) return null;
  const dim = await dimensionFor();
  const owner = ctrl.FOwner.GetDimension();
  rt.need(dim && (await owner.get_SourceName() || await owner.get_Name()) === dim.name && allowed(),
    'Cube dimension editor changed');
  if (step === 'editor') return true;
  const types = bg.TBGDataType;
  const type = await owner.get_DataType();
  const readMembers = (offset, limit) => members(list, label => valueOf(label, type, types), offset, limit);
  const state = () => ({
    mode: settings.modes[editor.FilterType], policy: editor.Exclusive ? 'exclude' : 'include',
    loop: editor.Rollable, selected_index: editor.CheckedIndex,
  });
  const publicItem = ({ native, ...value }) => ({ ...value,
    checked: editor.FilterType === 0 ? value.checked : value.index === editor.CheckedIndex });
  if (step === 'members') {
    if (!q.search) {
      const { count, items } = await readMembers(q.offset, q.limit);
      return { total: count, offset: q.offset, items: items.map(publicItem),
        items_truncated: items.length < count, match: null, search_matches: 0 };
    }
    const { items } = await readMembers();
    const session = prep();
    const key = JSON.stringify([rt.requireSession({ allowNested: true }).model.FActiveViewGuid, q.dimension, q.search]);
    const previous = session.cubeSearch?.key === key ? session.cubeSearch.index : undefined;
    const found = memberWindow(items.map(publicItem), q, previous);
    if (found.match) session.cubeSearch = { key, index: found.match.index };
    return found;
  }
  if (step === 'copy') {
    const clipboard = globalThis.navigator?.clipboard;
    if (!globalThis.isSecureContext || !clipboard?.writeText || !clipboard?.readText) return invalid();
    const value = await ctrl.ReadData();
    if (typeof value !== 'string' || !allowed()) return invalid();
    await clipboard.writeText(value);
    rt.need(await clipboard.readText() === value, 'Cube clipboard copy unconfirmed');
    return { copied: true };
  }
  if (step === 'edit_dimension') return editDimension();
  return null;

  async function editDimension() {
    const targetMode = q.mode ?? settings.modes[editor.FilterType];
    const targetType = settings.modes.indexOf(targetMode);
    const masked = q.action === 'dimension_mask';
    const arrayChanges = ['include_values', 'exclude_values', 'set_values', 'apply_values'].some(key => q[key] !== undefined);
    const grouped = q.select_all || q.clear_all || q.invert || q.include_values || q.exclude_values;
    if ((targetType !== 0 && (grouped || masked || q.policy !== undefined))
      || (targetType === 0 && q.loop !== undefined)) return invalid();
    let paste, verifiedItems;
    if (q.paste_values) {
      const clipboard = globalThis.navigator?.clipboard;
      if (!globalThis.isSecureContext || !clipboard?.readText) return invalid();
      paste = await clipboard.readText();
    }

    rt.need(owned(), 'Cube dimension editor no longer owns the target');
    const before = state();
    if (targetType !== editor.FilterType) {
      const button = ctrl.Items.btnFilterType;
      const entry = bg.ext.GetEnumMenuItem(button.menu, bg.TBGCubeDimensionFilterType, targetType);
      rt.need(entry && allowed(), 'Cube filter mode unavailable');
      await ctrl.OnFilterTypeChange(button, entry);
      rt.need(editor.FilterType === targetType && allowed(), 'Cube filter mode unconfirmed');
    }
    if (q.policy !== undefined) ctrl.OnExclusiveToggle(ctrl.Items.btnExclusive, q.policy === 'exclude');
    if (q.loop !== undefined) ctrl.OnRollableToggle(ctrl.Items.btnRollable, q.loop);
    if (paste !== undefined && !await writeClipboard(ctrl, paste)) return valueMissing();
    if (masked) {
      const index = settings.maskActions.indexOf(q.mask_action);
      await list.SetUsableConditional(q.pattern, settings.maskConditions[q.condition],
        editor.Exclusive ? index ^ 1 : index, q.case_sensitive);
    } else if (targetType !== 0 && arrayChanges) {
      const values = q.set_values ?? q.apply_values;
      if (values?.length !== 1) return invalid();
      const { items } = await readMembers();
      const exact = items.filter(item => Object.is(item.value, values[0]));
      if (exact.length !== 1) return valueMissing();
      editor.CheckedIndex = exact[0].index;
    } else if (arrayChanges || grouped) {
      if (q.select_all) await list.CheckAll();
      if (q.clear_all) await list.UncheckAll();
      if (q.invert) await list.ReverseCheckAll();
      if (arrayChanges) {
        const { items } = await readMembers();
        const desired = valueChecks(items, {
          include_values: q.include_values, exclude_values: q.exclude_values,
          set_values: q.set_values, apply_values: q.apply_values,
        });
        if (desired.refusal) return desired;
        const changes = items.flatMap((item, i) => desired.checks[i] === item.checked ? [] : [[item, desired.checks[i]]]);
        const stored = items.filter((_, i) => desired.checks[i] !== editor.Exclusive);
        const labels = stored.map(item => item.label);
        const bulk = changes.length > 64 && new Set(labels).size === labels.length
          && stored.every(({ value, label }) => typeof value === 'string' && label && label !== '<null>' && !/[\r\n]/.test(label));
        if (bulk) {
          if (editor.Exclusive) await list.CheckAll();
          else await list.UncheckAll();
          if (labels.length && !await writeClipboard(ctrl, labels.join(bg.LINE_BREAK))) return valueMissing();
        } else {
          for (let i = 0; i < changes.length; i += 64) {
            rt.need(owned() && Date.now() < task.deadline - 5000, 'Cube dimension edit interrupted');
            await Promise.all(changes.slice(i, i + 64).map(([item, check]) => item.native.set_Usable(check)));
          }
        }
        const updated = await readMembers();
        rt.need(updated.items.length === items.length && updated.items.every((item, i) =>
          item.index === items[i].index && item.checked === desired.checks[i]), 'Cube draft marks unconfirmed');
        verifiedItems = updated.items;
      }
    }
    ctrl.FChangedCount = await list.get_ChangedCount();
    const after = state();
    const changed = ctrl.FChangedCount > 0 || Object.keys(before).some(key => before[key] !== after[key]);
    const items = verifiedItems ?? (masked || (changed && targetType === 0) ? (await readMembers()).items : []);
    let preview = null;
    if (masked) {
      const checked = items.filter(item => item.checked);
      preview = { checked_count: checked.length, total: items.length };
      if (q.apply === false) {
        preview.checked_items = checked.slice(0, settings.maskPreviewLimit).map(({ index, label, value }) =>
          ({ index, label, value, is_null: value === null }));
        preview.checked_items_truncated = checked.length > preview.checked_items.length;
      }
    }
    if (changed && q.apply !== false) prep().cubeFilterEdit = {
      operation: task.operationId, proof: { ...after, marks: targetType === 0 ? marks(items) : null },
    };
    return { changed, preview };
  }

  async function editFact() {
    const args = task.fact;
    const dimensions = rt.readCompleteStoreRows(ctrl.FDimensionStore, { maxItems: 10_000 });
    const cases = rt.readCompleteStoreRows(ctrl.FCaseStore, { maxItems: 10_000 });
    if (!dimensions.complete || !cases.complete) return refusal('VISUALIZER_PREFLIGHT');
    const disabled = ctrl.FDisabledFilterRecord;
    const dim = q.clear ? disabled : rt.one(dimensions.items.filter(row => row !== disabled
      && [row.data.SourceName, row.data.DisplayName].includes(q.dimension)), 'Fact filter dimension');
    if (!dim) return dimensionUnavailable();
    let fact;
    if (!q.clear) {
      const named = await Promise.all(cases.items.filter(row => row.data.DisplayFunctionType === q.agg).map(async row => {
        const parent = await row.data.Self.get_CubeCase();
        const names = [await parent.get_Name(), await parent.get_SourceName(), row.data.CaseDisplayName];
        return names.includes(q.fact) ? row : null;
      }));
      fact = rt.one(named.filter(Boolean), 'Fact filter aggregation');
      if (!fact) return refusal('CUBE_FILTER_FACT_UNAVAILABLE');
    }
    rt.need(owned(), 'Cube fact filter covered');
    ctrl.Items.grdDimensions.setSelection(dim);
    if (ctrl.FCachedFilter.Dimension !== dim) ctrl.OnDimensionSelect(ctrl.Items.grdDimensions, dim);
    if (fact) {
      ctrl.Items.grdCases.setSelection(fact);
      if (ctrl.FCachedFilter.CubeFunction !== fact) ctrl.OnCaseSelect(ctrl.Items.grdCases, fact);
      const combo = ctrl.Items.cbbRelation;
      if (!combo.getStore().findRecord('Value', args.relation, 0, false, true, true)) return invalid();
      combo.setValue(args.relation);
      if (ctrl.FCachedFilter.FilterRelation !== args.relation) ctrl.OnRelationChange(combo, args.relation);
      for (const [key, value] of Object.entries(args.fields)) {
        const field = {
          value: 'ValueEditor', min: 'MinEditor', max: 'MaxEditor',
          top_n: 'edtTopBottom', share_percent: 'edtPartOfTotal',
        }[key];
        const component = field.endsWith('Editor') ? ctrl[field].CurrentEditor : ctrl.Items[field];
        const date = component.isXType?.('datefield') && typeof value === 'string';
        if (date && !Number.isFinite(Date.parse(value))) return invalid();
        component.setValue(date ? new Date(value) : value);
        const observed = scalar(component.getValue());
        if (date ? Date.parse(observed) !== Date.parse(value) : observed !== value) return invalid();
        // ExtJS can omit validitychange when both values are valid, leaving the panel's cached validity stale.
        component.fireEvent?.('validitychange', component,
          typeof component.isValid === 'function' ? Boolean(component.isValid()) : true);
      }
    }
    if (!ctrl.CheckInputValidity() || apply.disabled || apply.isDisabled?.()) return invalid();
    return { changed: true };
  }
}

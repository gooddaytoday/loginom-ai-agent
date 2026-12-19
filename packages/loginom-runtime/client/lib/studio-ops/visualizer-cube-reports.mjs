// The native ReportsForm is shared. The card driver has already admitted a Cube
// GUID on the selected port and ReportsForm resolves each placement by source GUID.
export async function cubeReportSteps(rt, context, reportSurface, layout, matrix) {
  const {state: {step, arg, task}, session: {model, prefix}, binding, reportView,
    views, reports, clear, menuClear} = context;
  if (step === 'report_cube_state' || step === 'report_cube_transpose') {
    if (!reportView || !clear) return null;
    const base = model.FViewer;
    const root = base?.FView?.el?.dom;
    const tid = root?.getAttribute('data-tid');
    const target = binding.reportTarget;
    if (!target || base?.constructor?.name !== 'CubeView'
      || base.FStatus !== 4 || !base.FCachedCubeView || !base.FPivotGrid || !rt.visible(root)
      || !tid?.startsWith(prefix + ';ReportsView;CubeView') || target.viewer && target.viewer !== base) return null;
    if (step === 'report_cube_transpose') {
      const button = rt.inside(root, tid + ';btnTranspose');
      return target.viewer === base ? rt.hitPoint(button) : null;
    }
    const grid = base.FPivotGrid;
    const cache = base.FCachedCubeView;
    const totals = {
      rows: base.FPivotDataSource?.RowHeaderStore?.ItemsCount,
      cols: base.FPivotDataSource?.ColHeaderStore?.ItemsCount,
    };
    if (!Array.isArray(grid.FRowHeadersRaw) || !Array.isArray(grid.FColHeadersRaw)
      || totals.rows > 0 && !grid.FRowHeadersRaw.length || totals.cols > 0 && !grid.FColHeadersRaw.length
      || grid.FRowHeadersRaw.length && grid.FColHeadersRaw.length
        && !grid.FCellEls?.length && !grid.FCellRawData?.length) return null;
    const isClear = () => !rt.classifyOverlays().hasBlockingOverlay;
    const state = await layout({base, root, clear:isClear, rt, task, step:'layout_state'});
    if (!state || model.FViewer !== base || base.FPivotGrid !== grid || base.FCachedCubeView !== cache
      || base.FStatus !== 4 || !isClear()) return null;
    target.viewer = base;
    return {...state, matrix:matrix(grid, {...task.parameters,row_offset:0,col_offset:0}, totals)};
  }
  const canOpenRoot = views && model.FReports && typeof model.DoShowNode === 'function';
  if (step === 'report_open_root') {
    if (!canOpenRoot || !clear) return null;
    await model.DoShowNode(model.FReports);
    return true;
  }
  if (reports && step === 'report_hide_context_menu') {
    if (rt.classifyOverlays().menus.length) globalThis.Ext?.menu?.Manager?.hideAll?.();
    return true;
  }
  if (step === 'report_clean') return reports && clear;
  const result = await reportSurface(rt, context);
  if (!result && reports && menuClear && step === 'report_command' && arg === 'btnReloadViewData') {
    const item = rt.one(rt.all('[data-tid]').filter(el => {
      const tid = el.getAttribute('data-tid');
      return tid === 'mn;btnReloadViewData' || tid?.endsWith(';mn;btnReloadViewData');
    }), arg);
    const cmp = rt.native(item);
    if (cmp?.disabled || cmp?.isDisabled?.()) return {disabled: true};
  }
  if (arg?.path?.length > 1 && canOpenRoot && menuClear) {
    // Studio 7.4.2 omits nested placements from Show in Reports.
    if (step === 'report_show_button' && result?.disabled === true) {
      return {disabled: false, hasMenu: false, point: {openReportsRoot: true}};
    }
    if (step === 'report_show_choice' && result?.point === null) {
      return {point: {openReportsRoot: true}};
    }
  }
  if (step !== 'report_inventory' || !result?.rows) return result;
  const id = context.binding.reportTarget.id;
  return {...result, rows: result.rows.filter(row => row.report_id === id).map(row => ({...row, kind: 'Cube'}))};
}

export async function runCubeReport(page, task, ui, view, runReport) {
  const {action, group_path} = task.parameters;
  const createdIntermediatePaths = [];
  let menuDepth;
  const waitForPath = (path, step, arg) => ui.wait(step,
    step === 'report_show_button' || step === 'report_show_choice' ? {...arg, path} : arg);
  const mouse = async (point, options) => {
    if (!point?.openReportsRoot) return ui.mouse(point, options);
    await ui.read('report_hide_menus');
    await ui.wait('clean_views');
    await ui.wait('report_open_root');
  };
  const wait = async (step, arg) => {
    const nativeStep = action === 'report_open' && step === 'report_chart' ? 'report_cube_state' : step;
    const item = await waitForPath(group_path, nativeStep, arg);
    if (step === 'report_add_item') menuDepth = arg.path.length;
    if (action === 'report_add' && step === 'report_add_result' && !item.conflict
      && menuDepth !== undefined && menuDepth < group_path.length - 1) {
      createdIntermediatePaths.push(group_path.slice(0, menuDepth + 1));
      // Studio 7.4.2 only loads the updated group menu in a fresh ViewsForm.
      await ui.graph();
      const reopened = await ui.openViews();
      if (reopened?.refusal) throw Error(reopened.refusal);
    }
    return item;
  };
  const reloadDisabled = Symbol('reload disabled');
  const click = async (step, arg, options) => {
    if (step !== 'report_command' || arg !== 'btnReloadViewData') return ui.click(step, arg, options);
    const point = await ui.wait(step, arg);
    if (point.disabled) throw reloadDisabled;
    await ui.mouse(point, options);
  };
  let result;
  try {
    result = await runReport(page, task, {...ui, wait, mouse, click}, view);
  } catch (error) {
    if (error !== reloadDisabled) throw error;
    await ui.read('report_hide_context_menu');
    await ui.wait('report_clean', undefined, true);
    return {refusal: 'VISUALIZER_PREFLIGHT'};
  }
  if (result.refusal) {
    return {refusal: result.refusal.replace(/^CHART_REPORT_/, 'CUBE_REPORT_')};
  }
  if (action === 'report_open') {
    const {facts_axis, ...opened} = result;
    if (!task.parameters.transpose) return opened;
    await ui.mutate('report_cube_transpose');
    const {rows, columns, filters} = opened.axes;
    const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    const sameDimensions = equal(rows, columns);
    const transposed = await ui.pollStep('report_cube_state', async () => {
      const current = await ui.read('report_cube_state');
      if (!current || !equal(current.axes.rows, columns) || !equal(current.axes.columns, rows)
        || !equal(current.axes.filters, filters)) return null;
      if (sameDimensions && (!facts_axis || !current.facts_axis || current.facts_axis === facts_axis)) return null;
      return current;
    });
    return {...opened, axes:transposed.axes, matrix:transposed.matrix};
  }
  // Creating a group through Add to Reports also places the Cube in that group.
  for (const path of createdIntermediatePaths.reverse()) {
    const removed = await runReport(page, {
      ...task,
      parameters: {...task.parameters, action: 'report_delete', group_path: path},
    }, {...ui, wait: (step, arg) => waitForPath(path, step, arg), mouse}, view);
    if (removed.refusal) throw Error(removed.refusal);
  }
  return result;
}

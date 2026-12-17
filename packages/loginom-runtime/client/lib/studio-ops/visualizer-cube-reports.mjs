// The native ReportsForm is shared. The card driver has already admitted a Cube
// GUID on the selected port and ReportsForm resolves each placement by source GUID.
export async function cubeReportSteps(rt, context, reportSurface) {
  const {state: {step, arg}, session: {model}, views, clear, menuClear} = context;
  const canOpenRoot = views && model.FReports && typeof model.DoShowNode === 'function';
  if (step === 'report_open_root') {
    if (!canOpenRoot || !clear) return null;
    await model.DoShowNode(model.FReports);
    return true;
  }
  const result = await reportSurface(rt, context);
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
    const item = await waitForPath(group_path, step, arg);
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
  const result = await runReport(page, task, {...ui, wait, mouse}, view);
  if (result.refusal) {
    return {refusal: result.refusal.replace(/^CHART_REPORT_/, 'CUBE_REPORT_')};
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

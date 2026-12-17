// The native ReportsForm is shared. The card driver has already admitted a Cube
// GUID on the selected port and ReportsForm resolves each placement by source GUID.
export async function cubeReportSteps(rt, context, reportSurface) {
  const result = await reportSurface(rt, context);
  const {step, arg} = context.state;
  if (step === 'report_show_choice' && result?.point === null && arg.path?.length > 1) {
    // Studio lists each placement by its final group and opens that group directly.
    const leaf = arg.path.at(-1);
    const showTid = 'mn;ShowInReportsItemId';
    const show = rt.native(rt.one(rt.all('[data-tid]').filter(el => {
      const tid = el.getAttribute('data-tid');
      return tid === showTid || tid?.endsWith(';' + showTid);
    }), showTid));
    const menu = show?.menu;
    if (rt.visible(menu?.el?.dom)) {
      const matches = (menu.items?.items ?? []).filter(item =>
        String(item.getText?.() ?? item.text ?? '').trim() === leaf
        && !item.disabled && !item.isDisabled?.());
      const point = matches.length === 1 ? rt.hitPoint(matches[0].el?.dom) : null;
      if (point) return {point};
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
  const waitForPath = (path, step, arg) =>
    ui.wait(step, step === 'report_show_choice' ? {...arg, path} : arg);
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
  const result = await runReport(page, task, {...ui,wait}, view);
  if (result.refusal) {
    return {refusal: result.refusal.replace(/^CHART_REPORT_/, 'CUBE_REPORT_')};
  }
  // Creating a group through Add to Reports also places the Cube in that group.
  for (const path of createdIntermediatePaths.reverse()) {
    const removed = await runReport(page, {
      ...task,
      parameters: {...task.parameters, action: 'report_delete', group_path: path},
    }, {...ui, wait: (step, arg) => waitForPath(path, step, arg)}, view);
    if (removed.refusal) throw Error(removed.refusal);
  }
  return result;
}

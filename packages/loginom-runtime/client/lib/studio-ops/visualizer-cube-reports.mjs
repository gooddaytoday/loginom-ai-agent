// The native ReportsForm is shared. The card driver has already admitted a Cube
// GUID on the selected port and ReportsForm resolves each placement by source GUID.
export async function cubeReportSteps(rt, context, reportSurface) {
  const result = await reportSurface(rt, context);
  if (context.state.step !== 'report_inventory' || !result?.rows) return result;
  const id = context.binding.reportTarget.id;
  return {...result, rows: result.rows.filter(row => row.report_id === id).map(row => ({...row, kind: 'Cube'}))};
}

export async function runCubeReport(page, task, ui, view, runReport) {
  const {group_path} = task.parameters;
  let menuDepth, createdGroupDepth;
  const wait = async (step, arg) => {
    const item = await ui.wait(step, arg);
    // The shared driver revisits the menu only after creating an intermediate group.
    if (step === 'report_add_result' && !item.conflict) createdGroupDepth = menuDepth;
    if (step !== 'report_add_item') return item;
    menuDepth = arg.path.length;
    if (menuDepth !== createdGroupDepth || arg.name !== group_path[menuDepth]) return item;
    createdGroupDepth = undefined;
    if (item.hasSub && item.point) return item;
    // The toolbar can open a stale menu while Studio publishes the new group.
    return ui.pollStep(step, async () => {
      await ui.wait('report_hide_menus');
      await ui.wait('report_add_open');
      for (const [index, name] of arg.path.entries()) {
        const ancestor = await ui.wait(step, {path:arg.path.slice(0,index),name});
        if (!ancestor.hasSub || !ancestor.point) return null;
        await page.mouse.move(ancestor.point.x, ancestor.point.y);
      }
      const refreshed = await ui.wait(step, arg);
      return refreshed.hasSub && refreshed.point ? refreshed : null;
    });
  };
  const result = await runReport(page, task, {...ui,wait}, view);
  if (result.refusal?.startsWith('CHART_REPORT_')) {
    return {refusal: result.refusal.replace('CHART_REPORT_', 'CUBE_REPORT_')};
  }
  return result;
}

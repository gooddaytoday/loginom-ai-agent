// The native ReportsForm is shared. The card driver has already admitted a Cube
// GUID on the selected port and ReportsForm resolves each placement by source GUID.
export async function cubeReportSteps(rt, context, reportSurface) {
  const result = await reportSurface(rt, context);
  if (context.state.step !== 'report_inventory' || !result?.rows) return result;
  const id = context.binding.reportTarget.id;
  return {...result, rows: result.rows.filter(row => row.report_id === id).map(row => ({...row, kind: 'Cube'}))};
}

export async function runCubeReport(page, task, ui, view, runReport) {
  const {action, group_path} = task.parameters;
  const createdIntermediatePaths = [];
  let menuDepth;
  const wait = async (step, arg) => {
    const item = await ui.wait(step, arg);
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
    }, ui, view);
    if (removed.refusal) throw Error(removed.refusal);
  }
  return result;
}

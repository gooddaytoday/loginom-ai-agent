// The native ReportsForm is shared. The card driver has already admitted a Cube
// GUID on the selected port and ReportsForm resolves each placement by source GUID.
export async function cubeReportSteps(rt, context, reportSurface) {
  const result = await reportSurface(rt, context);
  if (context.state.step !== 'report_inventory' || !result?.rows) return result;
  const id = context.binding.reportTarget.id;
  return {...result, rows: result.rows.filter(row => row.report_id === id).map(row => ({...row, kind: 'Cube'}))};
}

export async function runCubeReport(page, task, ui, view, runReport) {
  const result = await runReport(page, task, ui, view);
  if (result.refusal?.startsWith('CHART_REPORT_')) {
    return {refusal: result.refusal.replace('CHART_REPORT_', 'CUBE_REPORT_')};
  }
  return result;
}

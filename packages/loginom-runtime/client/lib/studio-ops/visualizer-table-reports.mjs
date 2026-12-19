export async function tableReportSteps(rt, context, cubeReportSteps, reportSurface) {
  const result = await cubeReportSteps(rt, context, reportSurface);
  if (result?.disabled && context.state.step === 'report_command' && context.state.arg === 'btnReloadViewData')
    globalThis.Ext?.menu?.Manager?.hideAll?.();
  if (context.state.step !== 'report_inventory' || !result?.rows) return result;
  return {...result, rows:result.rows.map(row => ({...row, kind:'Table'}))};
}

export async function runTableReport(page, task, ui, view, runCubeReport, runChartReport) {
  const result = await runCubeReport(page, task, ui, view, runChartReport);
  return result.refusal ? {refusal:result.refusal.replace(/^(?:CHART|CUBE)_REPORT_/, 'TABLE_REPORT_')} : result;
}

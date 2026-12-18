// Shared report commands bind native report entries by source GUID.
export async function qualityReportSurface(rt,context,reportSurface) {
  const {state:{step,arg},session,binding,views,reports,clear,menuClear}=context;
  const {model}=session;
  const canOpenRoot=views && model.FReports && typeof model.DoShowNode==='function';
  if (step==='report_open_root') {
    if (!canOpenRoot || !clear) return null;
    await model.DoShowNode(model.FReports);
    return true;
  }
  if (step==='report_show_button' && arg?.path?.length>1 && canOpenRoot && menuClear)
    return {disabled:false,hasMenu:false,point:{openReportsRoot:true}};
  if (step==='report_hide_context_menu') {
    if (!reports) return null;
    globalThis.Ext?.menu?.Manager?.hideAll?.();
    return true;
  }
  if (step==='report_clean') return reports && clear;
  const result=await reportSurface(rt,context);
  if (!result && reports && menuClear && step==='report_command' && arg==='btnReloadViewData') {
    const item=rt.one(rt.all('[data-tid]').filter(el=>{
      const tid=el.getAttribute('data-tid');
      return tid==='mn;btnReloadViewData' || tid?.endsWith(';mn;btnReloadViewData');
    }),arg);
    const cmp=rt.native(item);
    if (cmp?.disabled || cmp?.isDisabled?.()) return {disabled:true};
  }
  if (step!=='report_inventory' || !result?.rows) return result;
  const target=binding.reportTarget.id;
  const entries=new Map(Object.values(session.model.FReportCards).map(card=>[card.FId,card]));
  const rows=await Promise.all(result.rows.map(async row=>{
    const card=entries.get(row.report_id);
    const vendor=card?.FVendor??card?.Vendor;
    if (row.report_id===target || vendor?.constructor?.name==='QualityViewVendor') return {...row,kind:'Quality'};
    if (vendor || !binding.qualityGuids?.length) return null;
    const source=await card?.FData?.get_ViewNode?.();
    const guid=card?.view_guid??await source?.get_Guid?.();
    return binding.qualityGuids.includes(guid)?{...row,kind:'Quality'}:null;
  }));
  return {...result,rows:rows.filter(Boolean)};
}

export async function runQualityReport(page,task,ui,view,runReport) {
  const wait=(step,arg)=>ui.wait(step,
    step==='report_show_button'?{path:task.parameters.group_path}:arg);
  const mouse=async (point,options)=>{
    if (!point?.openReportsRoot) return ui.mouse(point,options);
    await ui.read('report_hide_menus');
    await ui.wait('clean_views');
    await ui.wait('report_open_root');
  };
  const reloadDisabled=Symbol('reload disabled');
  const click=async (step,arg,options)=>{
    if (step!=='report_command' || arg!=='btnReloadViewData') return ui.click(step,arg,options);
    const point=await ui.wait(step,arg);
    if (point.disabled) throw reloadDisabled;
    await ui.mouse(point,options);
  };
  try {
    return await runReport(page,task,{...ui,wait,mouse,click},view);
  } catch (error) {
    if (error!==reloadDisabled) throw error;
    await ui.read('report_hide_context_menu');
    await ui.wait('report_clean',undefined,true);
    return {refusal:'VISUALIZER_PREFLIGHT'};
  }
}

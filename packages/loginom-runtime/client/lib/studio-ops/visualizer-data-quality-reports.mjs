// Shared report commands bind native report entries by source GUID.
export async function qualityReportSurface(rt,context,reportSurface) {
  const result=await reportSurface(rt,context);
  if (context.state.step!=='report_inventory' || !result?.rows) return result;
  const {binding,session}=context;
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

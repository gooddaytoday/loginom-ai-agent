export async function coarseClassesSurface(rt,state,controls,window) {
  const {step,arg,base,scope,overlay,task,binding} = state;
  const q = task.parameters;
  const viewer = base.FCoarseClassViewer;
  const root = viewer?.FView?.el?.dom ?? viewer?.el?.dom;
  if (!rt.visible(root) || !scope.contains(root) || !/(?:^|;)CoarseClassesViewer(?:-\d+)?$/.test(root.getAttribute('data-tid')))
    return null;
  const ui = controls(rt,root,viewer);
  const fields = ui.grid('grdUsedColumns');
  const bins = ui.grid('grdBinning');
  const records = ui.store(fields);
  const selected = ()=>fields?.getSelectionModel?.().getSelection()?.[0];
  const combo = ui.cmp('cbbUsedColumns');
  const sampleIds = {mniTrained:'trained',mniActual:'actual',mniTrainedActual:'trained_actual'};
  const sample = ()=>sampleIds[ui.mode(ui.cmp('btnClassParamsViewMode'))] ?? null;
  const chart = (kind)=>ui.el({fine:'cntFineClassesChart',woe:'cntClassWoeChart',iv:'cntClassIvChart'}[kind]);
  const chartState = kind=>{
    const node = chart(kind);
    return rt.visible(node) && Boolean(node.querySelector('svg.main-svg'));
  };
  const binColumns = ()=>ui.columns(bins).filter(col=>!col.hidden).map(col=>col.dataIndex).filter(Boolean);
  const binFields = columns=>[...new Set(['Index','Mark','LowBorder','HighBorder','Total','Rate','WoE','IV',...columns])];
  const summary = ()=>rt.text(ui.el('grdBinning;summaryBar'));
  const binning = ()=>{
    const store = ui.store(bins);
    if (!store || store.isLoading?.() || store.isLoaded?.() === false) return null;
    const rows = store.getRange?.() ?? store.getData?.()?.items;
    if (!rows || rows.length !== store.getCount?.()) return null;
    const nodes = bins.getView?.()?.getNodes?.() ?? [];
    const keys = binFields(binColumns());
    return {rows:[...rows], nodes:[...nodes], data:JSON.stringify(rows.map(row=>ui.data(row,keys))),
      display:JSON.stringify([nodes.map(node=>rt.text(node)),summary()])};
  };
  const selectField = (field,select)=>{
    if (binding.coarseField?.operationId === task.operationId) return true;
    const before = binning();
    if (!before) return false;
    binding.coarseField = {operationId:task.operationId,viewer,field,before};
    select();
    return true;
  };
  if (['detail_button','detail_menu','detail_menu_point','detail_mode','detail_pressed'].includes(step))
    return ui.controlStep(step,arg,overlay);
  if (overlay.hasBlockingOverlay) return null;

  if (step === 'detail_select') {
    const gridRows = rt.readCompleteStoreRows(records,{maxItems:10000});
    const rows = gridRows.complete ? gridRows.items
      : gridRows.reason === 'store_not_loaded' ? records.getRange?.() : null;
    if (!Array.isArray(rows) || records.updating > 0) return null;
    if (!gridRows.complete && (rows.length !== records.getCount?.() || rows.length > 10000
      || (records.getTotalCount?.() ?? rows.length) > rows.length
      || (records.getData?.()?.getSource?.()?.items?.length ?? rows.length) !== rows.length)) return null;
    const matches = rows.filter(row=>row.data.DisplayName === arg.field || row.data.Name === arg.field);
    if (matches.length !== 1) return {refusal:'COARSE_FIELD_UNAVAILABLE'};
    const row = matches[0];
    const expected = row.data.DisplayName;
    if (arg.source === 'fine_chart') {
      if (ui.disabled(combo) || !rt.visible(ui.dom(combo))) return {refusal:'COARSE_FIELD_PICKER_UNAVAILABLE'};
      const values = ui.store(combo);
      const option = (values?.getRange?.() ?? values?.getData?.()?.items ?? [])
        .find(item=>item.data.DisplayName === expected || item.data.Name === row.data.Name && row.data.Name !== undefined);
      if (!option || !combo.valueField || !combo.select) return {refusal:'COARSE_FIELD_UNAVAILABLE'};
      const value = option.get?.(combo.valueField) ?? option.data[combo.valueField];
      if (combo.getValue?.() !== value && !selectField(expected,()=>combo.select(option))) return null;
      return combo.getValue?.() === value ? {field:expected} : null;
    }
    if (!rt.visible(ui.dom(fields))) return {refusal:'COARSE_FIELD_LIST_HIDDEN'};
    const selection = fields.getSelectionModel?.();
    if (!selection?.select) return {refusal:'COARSE_FIELD_UNAVAILABLE'};
    if (selected() !== row && !selectField(expected,()=>selection.select(row))) return null;
    return selected() === row ? {field:expected} : null;
  }
  if (step === 'detail_chart_state') {
    const name = {fine:'Fine',woe:'Woe',iv:'Iv'}[arg.chart];
    return chartState(arg.chart)
      && rt.visible(ui.dom(ui.cmp('btn'+(arg.expanded ? 'Collapse' : 'Expand')+name+'Chart')));
  }
  if (step !== 'detail_snapshot') return null;
  const status = ui.cmp('lblStatus');
  if (rt.visible(ui.dom(status))) return {viewer_ready:false,status:rt.text(ui.dom(status))};
  const source = sample();
  const actual = await (viewer.ActualStatLoaded ?? base.ActualStatLoaded ?? selected()?.data?.ActualStatLoaded);
  if (source && source !== 'trained' && actual !== true || arg?.sample && source !== arg.sample) return null;
  if (arg?.field && selected()?.data?.DisplayName !== arg.field && combo?.getSelection?.()?.data?.DisplayName !== arg.field)
    return null;
  const transition = binding.coarseField;
  if (arg?.field && transition?.operationId === task.operationId) {
    if (transition.viewer !== viewer || transition.field !== arg.field) return null;
    const current = binning();
    const before = transition.before;
    const differs = (a,b)=>a.length !== b.length || a.some((item,index)=>item !== b[index]);
    if (!current || (before.rows.length && !current.rows.length)
      || (current.data === before.data && !differs(current.rows,before.rows))
      || (before.nodes.length && (!current.nodes.length
        || current.display === before.display && !differs(current.nodes,before.nodes)))) {
      transition.last = null;
      return null;
    }
    const last = transition.last;
    transition.last = current;
    // The store can change before Ext paints the interval rows and summary.
    if (!last || current.data !== last.data || current.display !== last.display
      || differs(current.nodes,last.nodes)) return null;
  }
  const columns = binColumns();
  if (source && source !== 'trained' && !columns.some(id=>id.startsWith('Actual'))) return null;
  const used = window(rt,records,q,row=>ui.data(row,['DisplayName','Name','TotalIV','ActualTotalIV','Significance','IsLocked']),
    {allowUnloaded:true});
  const intervals = window(rt,ui.store(bins),q,row=>ui.data(row,binFields(columns)));
  if (!used || !intervals) return null;
  if (transition?.operationId === task.operationId) delete binding.coarseField;
  return {viewer_ready:true, selected_field:arg?.field ?? selected()?.data?.DisplayName ?? combo?.getSelection?.()?.data?.DisplayName ?? null,
    fields:used, intervals, visible_columns:columns, sample:source, actual_stat_loaded:actual === true,
    sidebar:Boolean(ui.cmp('btnShowSideBar')?.pressed), counts:Boolean(ui.cmp('btnShowEventRate')?.pressed),
    summary:summary().slice(0,500),
    charts:Object.fromEntries(['fine','woe','iv'].map(kind=>{
      const node = chart(kind);
      const labels = chartState(kind) ? rt.all('svg.main-svg text',node).slice(0,16).map(el=>rt.text(el).slice(0,80)) : [];
      return [kind,{visible:chartState(kind),labels}];
    }))};
}

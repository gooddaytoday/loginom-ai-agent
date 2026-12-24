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
  const optionText = item=>item?.get?.(combo?.displayField) ?? item?.data?.[combo?.displayField]
    ?? item?.data?.DisplayName ?? item?.data?.text
    ?? item?.get?.(combo?.valueField) ?? item?.data?.[combo?.valueField] ?? null;
  const fineSelected = ()=>{
    const value = optionText(combo?.getSelection?.()) ?? combo?.getRawValue?.() ?? combo?.getValue?.() ?? null;
    const matches = value == null ? [] : (records?.getRange?.() ?? records?.getData?.()?.items ?? [])
      .filter(row=>row.data.Name === value || row.data.DisplayName === value);
    return matches.length === 1 ? matches[0].data.DisplayName ?? value : value;
  };
  const fineLayout = ()=>{
    const pickerVisible = rt.visible(ui.dom(combo));
    const expanded = !rt.visible(ui.dom(fields))
      && (pickerVisible || rt.visible(ui.dom(ui.cmp('btnCollapseFineChart'))));
    const field = expanded && pickerVisible ? fineSelected() : null;
    return {expanded,field:field === '' ? null : field};
  };
  const boundFineField = ()=>binding.coarseFine?.viewer === viewer ? binding.coarseFine.field : null;
  const sampleIds = {mniTrained:'trained',mniActual:'actual',mniTrainedActual:'trained_actual'};
  const sample = ()=>sampleIds[ui.mode(ui.cmp('btnClassParamsViewMode'))] ?? null;
  const chart = (kind)=>ui.el({fine:'cntFineClassesChart',woe:'cntClassWoeChart',iv:'cntClassIvChart'}[kind]);
  const svgs = kind=>{
    const node = chart(kind);
    return rt.visible(node) ? rt.all('svg.main-svg',node) : [];
  };
  const svg = kind=>svgs(kind)[0] ?? null;
  const labels = kind=>svgs(kind).flatMap(el=>rt.all('text',el).map(node=>rt.text(node).slice(0,80)))
    .filter(Boolean).slice(0,16);
  const finePlotSignature = ()=>{
    const list = svgs('fine');
    const ticks = list.flatMap(el=>rt.all('.xtick text',el).map(node=>rt.text(node).slice(0,80))).filter(Boolean);
    const paths = list.flatMap(el=>[...el.querySelectorAll('g.trace path,g.bars path,g.points path,g.lines path')]
      .slice(0,16).map(path=>(path.getAttribute('d') ?? '').slice(0,60))).filter(Boolean);
    return JSON.stringify({ticks:ticks.slice(0,24),paths:paths.slice(0,16),text:labels('fine')});
  };
  const binColumns = ()=>ui.columns(bins).filter(col=>!col.hidden).map(col=>col.dataIndex).filter(Boolean);
  const binFields = columns=>[...new Set(['Index','Mark','LowBorder','HighBorder','Total','Rate','WoE','IV',...columns])];
  const summary = ()=>rt.text(ui.el('grdBinning;summaryBar'));
  const binning = ()=>{
    const store = ui.store(bins);
    if (!store || store.isLoading?.() || store.isLoaded?.() === false) return null;
    const rows = store.getRange?.() ?? store.getData?.()?.items;
    if (!rows || rows.length !== store.getCount?.()) return null;
    const visible = rt.visible(ui.dom(bins));
    const nodes = visible ? bins.getView?.()?.getNodes?.() ?? [] : [];
    const keys = binFields(binColumns());
    return {rows:[...rows],visible,nodes:[...nodes],data:JSON.stringify(rows.map(row=>ui.data(row,keys))),
      display:visible ? JSON.stringify([nodes.map(node=>rt.text(node)),summary()]) : null};
  };
  const selectField = (field,source,select)=>{
    if (binding.coarseField?.operationId === task.operationId) return true;
    const before = binning();
    if (!before) return false;
    binding.coarseField = {operationId:task.operationId,viewer,field,before,source};
    select();
    return true;
  };
  if (['detail_button','detail_menu','detail_menu_point','detail_mode','detail_pressed'].includes(step))
    return ui.controlStep(step,arg,overlay);
  if (overlay.hasBlockingOverlay) return null;

  if (step === 'detail_select_check' || step === 'detail_select') {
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
      const options = values?.getRange?.() ?? values?.getData?.()?.items ?? [];
      const byName = row.data.Name == null ? [] : options.filter(item=>item.data?.Name === row.data.Name);
      const byDisplay = byName.length ? byName : options.filter(item=>item.data?.DisplayName === expected);
      const candidates = byDisplay.length ? byDisplay : options.filter(item=>{
        const text = optionText(item);
        return text === expected || row.data.Name != null && text === row.data.Name;
      });
      const option = candidates.length === 1 ? candidates[0] : null;
      if (!option || !combo.valueField || !combo.select || !combo.fireEvent)
        return {refusal:'COARSE_FIELD_UNAVAILABLE'};
      const value = option.get?.(combo.valueField) ?? option.data?.[combo.valueField];
      if (value === undefined) return {refusal:'COARSE_FIELD_UNAVAILABLE'};
      const needsChange = combo.getValue?.() !== value || combo.getSelection?.() !== option;
      if (step === 'detail_select_check') return !needsChange || binning() ? {field:expected,needsChange} : null;
      if (needsChange && !selectField(expected,arg.source,()=>{
        combo.select(option);
        combo.fireEvent('select',combo,option);
      })) return null;
      return combo.getValue?.() === value && combo.getSelection?.() === option ? {field:expected} : null;
    }
    if (!rt.visible(ui.dom(fields))) return {refusal:'COARSE_FIELD_LIST_HIDDEN'};
    const selection = fields.getSelectionModel?.();
    if (!selection?.select) return {refusal:'COARSE_FIELD_UNAVAILABLE'};
    if (step === 'detail_select_check') {
      const needsChange = selected() !== row;
      return !needsChange || binning() ? {field:expected,needsChange} : null;
    }
    if (selected() !== row && !selectField(expected,arg.source,()=>selection.select(row))) return null;
    return selected() === row ? {field:expected} : null;
  }
  if (step === 'detail_chart_state') {
    const name = {fine:'Fine',woe:'Woe',iv:'Iv'}[arg.chart];
    return Boolean(svg(arg.chart))
      && rt.visible(ui.dom(ui.cmp('btn'+(arg.expanded ? 'Collapse' : 'Expand')+name+'Chart')));
  }
  if (step === 'detail_fine_selection') {
    const fine = fineLayout();
    return {field:fine.expanded ? fine.field ?? boundFineField() : null};
  }
  if (step !== 'detail_snapshot') return null;
  const status = ui.cmp('lblStatus');
  if (rt.visible(ui.dom(status))) return arg?.field || arg?.sidebarField ? null
    : {viewer_ready:false,status:rt.text(ui.dom(status))};
  const source = sample();
  const actual = await (viewer.ActualStatLoaded ?? base.ActualStatLoaded ?? selected()?.data?.ActualStatLoaded);
  if (source && source !== 'trained' && actual !== true || arg?.sample && source !== arg.sample) return null;
  const sidebarField = selected()?.data?.DisplayName;
  const fine = fineLayout();
  if (arg?.sidebarField && sidebarField !== arg.sidebarField
    || arg?.field && (arg.fieldSource === 'fine_chart' ? fine.field : sidebarField) !== arg.field) return null;
  const transition = binding.coarseField;
  if (arg?.field && transition?.operationId === task.operationId) {
    if (transition.viewer !== viewer || transition.field !== arg.field) return null;
    const current = binning();
    const before = transition.before;
    const binsVisible = Boolean(before.visible && current?.visible && before.nodes.length);
    const fineSig = transition.source === 'fine_chart' ? finePlotSignature() : null;
    const differs = (a,b)=>a.length !== b.length || a.some((item,index)=>item !== b[index]);
    // The field picker can update before the interval store.
    if (!current || (before.rows.length && !current.rows.length)
      || (current.data === before.data && !differs(current.rows,before.rows))
      || (binsVisible && (!current.nodes.length
        || current.display === before.display && !differs(current.nodes,before.nodes)))) {
      transition.last = null;
      return null;
    }
    const last = transition.last;
    transition.last = {...current,fineSig};
    // The store can change before Ext paints the interval rows and summary.
    if (!last || current.data !== last.data || fineSig !== last.fineSig
      || binsVisible && (current.display !== last.display || differs(current.nodes,last.nodes))) return null;
  }
  const columns = binColumns();
  if (source && source !== 'trained' && !columns.some(id=>id.startsWith('Actual'))) return null;
  const used = window(rt,records,q,row=>ui.data(row,['DisplayName','Name','TotalIV','ActualTotalIV','Significance','IsLocked']),
    {allowUnloaded:true});
  const intervals = window(rt,ui.store(bins),q,row=>ui.data(row,binFields(columns)));
  if (!used || !intervals) return null;
  if (transition?.operationId === task.operationId) delete binding.coarseField;
  // Layout collapse verifies the sidebar selection above before clearing the binding.
  if (arg?.fieldSource === 'fine_chart') binding.coarseFine = {viewer,field:arg.field};
  else if (!fine.expanded || arg?.field || arg?.sidebarField) delete binding.coarseFine;
  const selectedField = fine.expanded
    ? fine.field ?? boundFineField()
    : arg?.field ?? sidebarField ?? null;
  return {viewer_ready:true, selected_field:selectedField,
    fields:used, intervals, visible_columns:columns, sample:source, actual_stat_loaded:actual === true,
    sidebar:Boolean(ui.cmp('btnShowSideBar')?.pressed), counts:Boolean(ui.cmp('btnShowEventRate')?.pressed),
    summary:summary().slice(0,500),
    charts:Object.fromEntries(['fine','woe','iv'].map(kind=>[
      kind,{visible:Boolean(svg(kind)),labels:labels(kind)},
    ]))};
}

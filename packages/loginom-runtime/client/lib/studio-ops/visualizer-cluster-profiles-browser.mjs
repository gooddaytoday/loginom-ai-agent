export function clusterProfilesSurface(rt,state,controls,window) {
  const {step,arg,base,scope,overlay,task} = state;
  const q = task.parameters;
  const ui = controls(rt,scope,base);
  const axis = ()=>ui.mode(ui.cmp('btnClusterGridPosition'));
  const matrix = ()=>ui.grid(axis() === 'cgpColumns' ? 'grdInColumns' : 'grdInRows');
  const index = {cluster:'Cluster',column:'Column',cell:'Cell'};
  const flags = {heat_map:'btnImportanceHeatMap',hide_unused:'btnHideUnused',null_bar:'btnNullBar',
    residue_bar:'btnResidueBar',total_histogram:'btnTotalHistogram',stacked:'btnStackedHistogram'};
  const pressed = id=>Boolean(ui.cmp(id)?.pressed);
  const bounds = target=>['Min','Max'].map(end=>ui.cmp('edtFilter'+index[target]+end));
  const activeCellClasses = Array.from({length:7},(_,i)=>'bg-clusterprofiles-selection-'+(i+1));
  const classes = el=>activeCellClasses.filter(name=>el?.classList.contains(name));
  const cell = address=>{
    const grid = matrix();
    const rows = ui.store(grid)?.getRange?.() ?? ui.store(grid)?.getData?.()?.items ?? [];
    const matches = rows.filter(row=>String(row.data.Index) === String(address.row)
      || row.data.DisplayName === address.row);
    const col = rt.one(ui.columns(grid).filter(c=>c.dataIndex === address.column && !c.hidden),'matrix column');
    if (matches.length !== 1 || !col) return null;
    const record = matches[0];
    const views = [grid.getView?.(),grid.lockedGrid?.getView?.(),grid.normalGrid?.getView?.()].filter(Boolean);
    return views.map(view=>view.getCell?.(record,col,true) ?? view.getCellByPosition?.({
      row:ui.store(grid).indexOf?.(record),column:ui.columns(grid).indexOf(col),
    },true)).map(el=>el?.dom ?? el).find(el=>rt.visible(el)) ?? null;
  };
  if (['detail_button','detail_menu','detail_menu_point','detail_mode','detail_pressed'].includes(step))
    return ui.controlStep(step,arg,overlay);
  if (step === 'detail_column_menu_point') {
    if (overlay.dialogs.length || overlay.blockingMasks.length) return null;
    const node = rt.one(overlay.menus.flatMap(menu=>rt.all('[data-tid]',menu)
      .filter(el=>ui.tag(el).endsWith(';'+arg))),arg);
    return rt.hitPoint(node);
  }
  if (overlay.hasBlockingOverlay) return null;
  if (step === 'detail_axis') return axis();
  if (step === 'detail_bounds') {
    const editors = bounds(arg.target);
    if (pressed('btnFilter'+index[arg.target])) return {refusal:'CLUSTER_RANGE_DISABLED'};
    if (editors.some(editor=>ui.disabled(editor) || !rt.visible(ui.dom(editor)) || !editor.setValue)) return null;
    const [min,max] = editors;
    const minValue = arg.min ?? min.getValue();
    const maxValue = arg.max ?? max.getValue();
    if (minValue > maxValue || arg.min < min.minValue || arg.min > min.maxValue
      || arg.max < max.minValue || arg.max > max.maxValue) return {refusal:'CLUSTER_INVALID_RANGE'};
    if (arg.min !== undefined && arg.max !== undefined && arg.min > max.getValue()) max.setValue(arg.max);
    if (arg.min !== undefined) min.setValue(arg.min);
    if (arg.max !== undefined && max.getValue() !== arg.max) max.setValue(arg.max);
    if (editors.some(editor=>editor.isValid?.() === false
      || ui.dom(editor).classList.contains('x-form-invalid-field'))) return {refusal:'CLUSTER_INVALID_RANGE'};
    return (arg.min === undefined || min.getValue() === arg.min)
      && (arg.max === undefined || max.getValue() === arg.max);
  }
  if (step === 'detail_cell') {
    const el = cell(arg);
    return rt.hitPoint(el) ?? {refusal:'CLUSTER_CELL_UNAVAILABLE'};
  }
  if (step === 'detail_selected') {
    return arg.every(address=>{
      const el = cell(address);
      return classes(el).length || Boolean(el && rt.all('[class]',el).some(node=>classes(node).length));
    });
  }
  if (['detail_column_header','detail_column_menu','detail_column_verified'].includes(step)) {
    const grid = matrix();
    const column = rt.one(ui.columns(grid).filter(col=>col.dataIndex === arg.column || col.itemId === arg.column),arg.column);
    if (!column || column.hidden) return {refusal:'CLUSTER_COLUMN_UNAVAILABLE'};
    if (step === 'detail_column_header') return rt.hitPoint(ui.dom(column));
    if (step === 'detail_column_menu') return rt.hitPoint(ui.dom(column)?.querySelector('.x-column-header-trigger'));
    if (arg.command === 'lockItem' || arg.command === 'unlockItem')
      return Boolean(column.locked ?? grid.lockedGrid?.headerCt?.getGridColumns?.().includes(column)) === (arg.command === 'lockItem');
    const sorters = ui.store(grid)?.getSorters?.()?.items ?? [];
    const sorter = sorters.find(item=>(item.getProperty?.() ?? item.property) === column.dataIndex);
    return arg.command === 'clearItem' ? !sorter
      : (sorter?.getDirection?.() ?? sorter?.direction) === (arg.command === 'ascItem' ? 'ASC' : 'DESC');
  }
  if (step !== 'detail_snapshot' || !matrix()) return null;

  const cols = ui.columns(matrix()).filter(col=>col.dataIndex && !col.hidden);
  const selectedFields = [...new Set(['Index','DisplayName','RowShare','DataKind',...cols.slice(0,12).map(col=>col.dataIndex)])];
  const rows = window(rt,ui.store(matrix()),q,row=>ui.data(row,selectedFields));
  if (!rows) return null;
  const panels = Object.fromEntries(['Filter','Comparison','Detailing'].map(name=>{
    const panel = ui.cmp('pnl'+name);
    return [name.toLowerCase(), Boolean(panel && !panel.collapsed && rt.visible(ui.dom(panel)))];
  }));
  const detailMode = ui.mode(ui.cmp('btnDetailingType'));
  const detailGridTid = {
    dtBrowse:/(?:^|;)EmbeddedBrowseView(?:-\d+)?;grdData$/,
    dtForm:/(?:^|;)EmbeddedBrowseForm(?:-\d+)?;grdDataDetail$/,
    dtStatistics:/(?:^|;)EmbeddedStatView(?:-\d+)?;grdStatisticsInColumns$/,
  }[detailMode];
  const snapshotGrid = (grid,options)=>{
    if (!rt.visible(ui.dom(grid))) return null;
    const fields = ui.columns(grid).map(col=>col.dataIndex).filter(Boolean).slice(0,12);
    return window(rt,ui.store(grid),q,row=>ui.data(row,fields),options);
  };
  const detailRoot = ui.dom(ui.cmp('pnlDetailing')) ?? scope;
  const detailEl = panels.detailing && detailGridTid ? rt.one(
    rt.all('[data-tid]',detailRoot).filter(el=>detailGridTid.test(ui.tag(el))),'cluster detail grid') : null;
  const detailing = snapshotGrid(rt.native(detailEl),{allowUnloaded:true});
  if (q.action === 'detail' && !detailing) return null;
  const ranges = Object.fromEntries(Object.keys(index).map(target=>[target,{
    enabled:!pressed('btnFilter'+index[target]),
    limits:bounds(target).map(editor=>({value:ui.cell(editor?.getValue?.()),
      min:ui.cell(editor?.minValue),max:ui.cell(editor?.maxValue),disabled:ui.disabled(editor)})),
  }]));
  const histogramLayers = ['bg-cont-histogram-data','bg-cont-histogram-total-data','bg-histogram-data',
    'bg-histogram-total-data','bg-histogram-residue','bg-histogram-total-residue','bg-histogram-null',
    'bg-histogram-total-null'];
  const comparison = panels.comparison ? {
    indicators:snapshotGrid(ui.grid('grdIndicators')),
    discrete:snapshotGrid(ui.grid('grdDiscreteHistogram')),
    scale:ui.mode(ui.cmp('btnHistogramScale')),
    layers:Object.fromEntries(histogramLayers.map(cls=>[cls,
      rt.all('svg.bg-histogram .'+cls,scope).filter(rt.visible).length])),
  } : null;
  return {axis:axis(), indicator:ui.mode(ui.cmp('btnIndicator')), matrix:rows,
    columns:cols.slice(0,12).map(col=>({id:col.dataIndex,label:String(col.text ?? '').slice(0,120),locked:Boolean(col.locked)})),
    column_count:cols.length, panels, ranges, flags:Object.fromEntries(Object.entries(flags).map(([k,id])=>[k,pressed(id)])),
    comparison,detail_mode:detailMode,detailing};
}

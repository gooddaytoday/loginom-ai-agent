export async function clusterProfilesSurface(rt,state,controls,window) {
  const {step,arg,base,scope,task,binding,overlay} = state;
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
  const classes = el=>activeCellClasses.filter(name=>el?.classList?.contains(name));
  const isShown = col=>Boolean(col && !col.hidden && !col.isHidden?.());
  const colTid = col=>{
    const tail = ui.tag(ui.dom(col)).split(';').at(-1);
    return /^Col\d+$/.test(tail) ? tail : '';
  };
  const colId = col=>col.xtype === 'rownumberer' ? '' : col.dataIndex || colTid(col) || col.itemId || '';
  const findColumn = (grid,target)=>{
    const shown = ui.columns(grid).filter(col=>isShown(col) && colId(col));
    const exact = shown.filter(col=>colId(col) === target || col.dataIndex === target
      || col.itemId === target || colTid(col) === target);
    return rt.one(exact.length ? exact : shown.filter(col=>String(col.text ?? '').trim() === target),'matrix column');
  };
  const isLocked = (grid,col)=>Boolean(col.locked
    || grid?.lockedGrid?.headerCt?.getGridColumns?.()?.includes(col)
    || grid?.lockedGrid?.getColumns?.()?.includes(col));
  const scrollPoint = el=>{
    const point = rt.hitPoint(el);
    if (point || !el) return point;
    el.scrollIntoView?.({block:'nearest',inline:'nearest'});
    return rt.hitPoint(el);
  };
  const cell = address=>{
    const grid = matrix();
    const rows = ui.store(grid)?.getRange?.() ?? ui.store(grid)?.getData?.()?.items ?? [];
    const matches = rows.filter(row=>String(row.data.Index) === String(address.row)
      || row.data.DisplayName === address.row);
    const col = findColumn(grid,address.column);
    if (matches.length !== 1 || !col) return null;
    const record = matches[0];
    const owner = (isLocked(grid,col) ? grid.lockedGrid : grid.normalGrid) ?? grid;
    const ownerView = owner.getView?.();
    const views = new Set([ownerView,grid.getView?.(),grid.lockedGrid?.getView?.(),grid.normalGrid?.getView?.()]);
    for (const view of views) {
      const target = view?.getCell?.(record,col,true);
      const el = target?.dom ?? target;
      if (rt.visible(el)) return el;
    }
    const row = ui.store(grid).indexOf?.(record);
    const column = ui.columns(owner).indexOf(col);
    if (row == null || row < 0 || column < 0) return null;
    const target = ownerView?.getCellByPosition?.({row,column},true);
    return target?.dom ?? target ?? null;
  };
  const panel = ui.cmp('pnlDetailing');
  const panelRoot = ui.dom(panel);
  const panelOpen = ()=>Boolean(panel && !panel.collapsed && rt.visible(panelRoot));
  const detailMode = ui.mode(ui.cmp('btnDetailingType'));
  const detailGridTids = {
    dtBrowse:/(?:^|;)EmbeddedBrowseView(?:-\d+)?;grdData$/,
    dtForm:/(?:^|;)EmbeddedBrowseForm(?:-\d+)?;grdDataDetail$/,
    dtStatistics:/(?:^|;)EmbeddedStatView(?:-\d+)?;grdStatisticsIn(?:Columns|Rows)$/,
  };
  const detailElements = () => [...(panelRoot?.querySelectorAll('[data-tid]') ?? [])]
    .filter(el=>Object.values(detailGridTids).some(tid=>tid.test(ui.tag(el))));
  const detailGrid = ()=>{
    const tid = detailGridTids[detailMode];
    if (!tid || !panelOpen()) return null;
    const grids = detailElements().filter(el=>rt.visible(el) && tid.test(ui.tag(el))
      && !el.closest?.('.x-hidden-offsets,.x-hide-display,.x-hide-visibility'));
    if (detailMode === 'dtStatistics' && grids.length > 1) {
      const inRows = ui.cmp('btnStatisticsInRows',panelRoot)?.pressed;
      if (typeof inRows !== 'boolean') return null;
      return rt.native(rt.one(grids.filter(el=>ui.tag(el).endsWith(inRows ? 'InRows' : 'InColumns'))));
    }
    return rt.native(rt.one(grids,'cluster detail grid'));
  };
  const isBrowseGrid = grid=>detailGridTids.dtBrowse.test(ui.tag(ui.dom(grid)));
  const detailRows = (grid,query)=>{
    const store = ui.store(grid);
    const range = store?.getRange?.();
    if (range?.length) return range;
    const items = store?.getData?.()?.items;
    if (items?.length) return items;
    const count = store?.getCount?.();
    if (!(count > 0) || typeof store?.getAt !== 'function') return range ?? items;
    const browse = isBrowseGrid(grid);
    const offset = browse ? query.row_offset ?? 0 : 0;
    const limit = browse ? query.max_rows ?? 10 : count;
    if (browse && offset >= count) return store.getAt(0) ? [] : null;
    const rows = [];
    for (let i = offset; i < Math.min(count,offset+limit); i++) {
      const row = store.getAt(i);
      if (!row) return null;
      rows.push(row);
    }
    return rows;
  };
  const fixedDetailRows = grid=>detailRows(grid,{row_offset:0,max_rows:10});
  const detailFields = grid=>ui.columns(grid).map(col=>col.dataIndex).filter(Boolean).slice(0,12);
  const detailContext = grid=>{
    const tid = ui.tag(ui.dom(grid));
    const ownerTid = tid.slice(0,tid.lastIndexOf(';'));
    const ownerEl = rt.inside(panelRoot,ownerTid) ?? panelRoot;
    const owner = rt.native(ownerEl);
    const managerIndex = Object.values(detailGridTids).findIndex(pattern=>pattern.test(tid));
    const manager = base.FDetailingController?.FViewManagers?.[managerIndex];
    const controllers = [grid,grid?.Controller,owner,owner?.Controller,
      manager?.FBrowseManager?.FController,manager?.FController,base].filter(Boolean);
    const browse = controllers.find(c=>c.FBrowseViewDataGrid?.FCurrentSelectedCell);
    const index = browse?.FBrowseViewDataGrid.FCurrentSelectedCell[0];
    const source = Number.isSafeInteger(index) && index >= 0
      ? browse.FBrowseViewDataSourceController?.FDataStore?.getAt?.(index)?.data : null;
    return {ownerEl,controllers,index,source,form:managerIndex === 1};
  };
  const detailProjection = (grid,rows,context)=>{
    const fields = detailFields(grid);
    if (!fields.length && !context.form) fields.push(...Object.keys(rows[0]?.data ?? {})
      .filter(key=>key !== 'id').slice(0,12));
    if (context.form) {
      for (const key of ['Name','DisplayName','Value']) if (!fields.includes(key)) fields.push(key);
    }
    const valueColumn = context.form && ui.columns(grid).find(col=>
      (col.getItemId?.() ?? col.itemId) === 'colDetailValue' || ui.tag(ui.dom(col)).endsWith(';colDetailValue'));
    return row=>{
      const data = ui.data(row,fields);
      if (!context.form || Object.hasOwn(data,'Value') || typeof row.data.Name !== 'string') return data;
      if (context.source && Object.hasOwn(context.source,row.data.Name)) {
        data.Value = ui.cell(context.source[row.data.Name]);
        return data;
      }
      const cell = valueColumn && grid.getView?.()?.getCell?.(row,valueColumn,true);
      const el = cell?.dom ?? cell ?? rt.one(rt.all('[data-tid]',ui.dom(grid)).filter(node=>
        ui.tag(node).endsWith(';colDetailValue_'+row.data.Name)));
      if (rt.visible(el)) data.Value = ui.cell(rt.text(el));
      return data;
    };
  };
  const pendingDetail = ()=>binding.clusterDetail?.base === base ? binding.clusterDetail : null;
  const captureDetail = (grid,context = detailContext(grid))=>{
    const rows = fixedDetailRows(grid);
    if (!rows?.length) return null;
    const store = ui.store(grid);
    const project = detailProjection(grid,rows,context);
    return {count:store?.getCount?.() ?? null,total:store?.getTotalCount?.() ?? null,
      rows:[...rows],values:JSON.stringify(rows.map(project))};
  };
  const snapshotGrid = grid=>{
    if (!rt.visible(ui.dom(grid))) return null;
    const fields = detailFields(grid);
    return window(rt,ui.store(grid),q,row=>ui.data(row,fields));
  };
  const detailState = grid=>{
    if (!grid) return null;
    const el = ui.dom(grid);
    if (overlay.masks.some(mask=>mask === panelRoot || mask === scope) && !rt.hitPoint(el)) return null;
    const context = detailContext(grid);
    const det = base.FDetailingController;
    if (det?.FCoordsDirty || det?.FShowDirty || det?.FDetailingTypeDirty) return null;
    const {controllers} = context;
    const proxy = controllers.find(c=>c.FBrowseViewDataProxyController)?.FBrowseViewDataProxyController;
    if ([...controllers,proxy].some(c=>c?.FRequiredPrepareViewData || c?.FViewDataInvalid)) return null;
    const rows = detailRows(grid,q), store = ui.store(grid);
    const count = store?.getCount?.();
    const total = store?.getTotalCount?.();
    if (!rows || !(count > 0)) return null;
    if (detailMode === 'dtBrowse') {
      const expected = Math.max(0,Math.min(count-(q.row_offset ?? 0),q.max_rows ?? 10));
      if (rows.length !== expected && rows.length !== count) return null;
    } else if (rows.length !== count || Number.isSafeInteger(total) && total > rows.length) return null;
    const project = detailProjection(grid,rows,context);
    const projected = rows.map(project);
    if (rows.length && !projected.some(row=>Object.keys(row).length)
      || context.form && projected.some(row=>!Object.hasOwn(row,'Value') && Object.hasOwn(row,'Name'))) return null;
    const data = window(rt,store,q,project,{allowUnloaded:true});
    if (!data) return null;
    const values = JSON.stringify(projected);
    const pending = pendingDetail();
    const staleTarget = pending?.grids.get(el) || pending?.modeGrid?.el === el;
    if (staleTarget) {
      const current = captureDetail(grid,context);
      if (!current) return null;
      const unchanged = old=>old && old.count === current.count && old.total === current.total
        && old.values === current.values && old.rows.length === current.rows.length
        && current.rows.every((row,index)=>row === old.rows[index]);
      if (unchanged(pending?.grids.get(el))
        || pending?.modeGrid?.el === el && unchanged(pending.modeGrid)) return null;
    }
    return {data,values,ownerEl:context.ownerEl,index:context.index ?? proxy?.FPageIndex ?? null};
  };
  const selectionVisible = addresses=>addresses.every(address=>{
    const el = cell(address);
    return Boolean(el && (classes(el).length || rt.all('[class]',el).some(node=>classes(node).length)
      || el.classList?.contains('bg-clusterprofiles-selection-minor') && classes(el.closest?.('tr')).length));
  });
  const rememberSelection = (addresses,refresh)=>{
    const pending = pendingDetail() ?? {base,grids:new Map()};
    for (const el of detailElements()) {
      if (!refresh && pending.grids.has(el)) continue;
      const snapshot = captureDetail(rt.native(el));
      if (snapshot) pending.grids.set(el,snapshot);
    }
    binding.clusterDetail = pending;
    binding.clusterSelection = {base,addresses};
  };

  if (step === 'ml_cancel_dialog') {
    if (overlay.dialogs.length) return null;
    if (overlay.menus.length === 1) {
      const [menu] = overlay.menus;
      const owned = ['btnClusterGridPosition','btnIndicator','btnDetailingType','btnHistogramScale'].map(id=>{
        const button = ui.cmp(id);
        return button?.getMenu?.() ?? button?.menu;
      }).find(item=>ui.dom(item) === menu);
      const column = binding.clusterColumn;
      const columnMenu = [column?.menu,...(column?.headers ?? []).map(header=>header.menu)]
        .find(item=>ui.dom(item) === menu);
      const openMenu = owned ?? columnMenu;
      if (!openMenu?.hide) return null;
      openMenu.hide();
      return {open:()=>rt.visible(menu)};
    }
    if (!arg?.failed || !panelOpen() || overlay.hasBlockingOverlay) return null;
    const point = ui.point('btnDetailing');
    return point ? {point,open:panelOpen} : null;
  }
  if (['detail_button','detail_menu','detail_menu_point','detail_mode','detail_pressed'].includes(step))
    return ui.controlStep(step,arg,overlay);
  if (step === 'detail_column_menu_point') {
    if (overlay.dialogs.length || overlay.blockingMasks.length) return null;
    if (overlay.menus.length !== 1) return null;
    const [menu] = overlay.menus;
    const node = rt.one(rt.all('[data-tid]',menu).filter(el=>ui.tag(el).endsWith(';'+arg)),arg);
    const point = rt.hitPoint(node);
    const owner = rt.native(menu);
    if (point && owner && binding.clusterColumn) binding.clusterColumn.menu = owner;
    return point;
  }
  if (overlay.hasBlockingOverlay) return null;
  if (step === 'detail_clear_selection') {
    const controller = base.FActiveGridController ?? (axis() === 'cgpColumns'
      ? base.FClustersInColumnsGridController : base.FClustersInRowsGridController);
    const cells = controller?.FSelectedCellData;
    if (!Array.isArray(cells) || !cells.length) return;
    if (typeof controller.RemoveCellFromSelection !== 'function')
      throw Error('Cluster selection cannot be cleared');
    // Studio 7.4.2 can resume the grid before its view element exists.
    while (controller.FSelectedCellData.length) {
      const count = controller.FSelectedCellData.length;
      controller.RemoveCellFromSelection(count - 1);
      if (controller.FSelectedCellData.length >= count) throw Error('Cluster selection did not shrink');
    }
    // Wait for Studio to synchronize the comparison stores before navigating away.
    if (typeof base.UpdateComparisonSelection === 'function') {
      await base.UpdateComparisonSelection([]);
    } else {
      controller.FireSelectionChangeEvent?.();
    }
    if (controller.FSelectedCellData.length !== 0) throw Error('Cluster selection did not clear');
    if (binding.clusterSelection?.base === base) delete binding.clusterSelection;
    return true;
  }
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
  if (step === 'detail_cell_exists' || step === 'detail_cell') {
    const target = cell(arg);
    const result = step === 'detail_cell_exists' ? Boolean(target) : scrollPoint(target);
    return result || {refusal:'CLUSTER_CELL_UNAVAILABLE'};
  }
  if (step === 'detail_selected') return selectionVisible(arg);
  if (step === 'detail_track_selection') {
    const previous = binding.clusterSelection;
    const changed = previous?.base !== base || JSON.stringify(previous.addresses) !== JSON.stringify(arg);
    if (changed || !selectionVisible(arg)) rememberSelection(arg,changed);
    return true;
  }
  if (step === 'detail_track_mode') {
    if (arg && detailMode !== arg) {
      const pending = pendingDetail() ?? {base,grids:new Map()};
      const grid = detailGrid();
      const snapshot = captureDetail(grid);
      pending.modeGrid = snapshot ? {el:ui.dom(grid),...snapshot} : null;
      binding.clusterDetail = pending;
    }
    return true;
  }
  if (step === 'detail_record_target' || step === 'detail_record_changed') {
    const current = detailState(detailGrid());
    if (!current || detailMode !== 'dtForm') return null;
    if (step === 'detail_record_changed') return (current.index !== null && arg.index !== null && current.index !== arg.index)
      || current.values !== arg.values;
    const id = {first:'btnSelectFirst',previous:'btnSelectPrev',next:'btnSelectNext',last:'btnSelectLast'}[arg];
    const button = ui.cmp(id,current.ownerEl);
    if (!button) return null;
    if (ui.disabled(button)) return ['first','last'].includes(arg) ? {boundary:true}
      : {refusal:'CLUSTER_RECORD_UNAVAILABLE'};
    const point = rt.hitPoint(ui.dom(button));
    return point ? {point,index:current.index,values:current.values} : null;
  }
  if (['detail_column_header','detail_column_menu','detail_column_verified'].includes(step)) {
    const grid = matrix();
    const column = findColumn(grid,arg.column);
    if (!column) return {refusal:'CLUSTER_COLUMN_UNAVAILABLE'};
    if (step === 'detail_column_header') return scrollPoint(ui.dom(column));
    if (step === 'detail_column_menu') {
      const header = column.ownerCt ?? grid.headerCt;
      const headers = [header,grid.lockedGrid?.headerCt,grid.normalGrid?.headerCt].filter(Boolean);
      binding.clusterColumn = {headers};
      return rt.hitPoint(ui.dom(column)?.querySelector('.x-column-header-trigger'));
    }
    if (arg.command === 'lockItem' || arg.command === 'unlockItem')
      return isLocked(grid,column) === (arg.command === 'lockItem');
    const colEl = ui.dom(column);
    const colSort = column.sortState ?? (colEl?.classList?.contains('x-column-header-sort-ASC') ? 'ASC'
      : colEl?.classList?.contains('x-column-header-sort-DESC') ? 'DESC' : null);
    const sorters = column.dataIndex ? ui.store(grid)?.getSorters?.()?.items ?? [] : [];
    const sorter = sorters.find(item=>(item.getProperty?.() ?? item.property) === column.dataIndex);
    const activeSort = colSort ?? sorter?.getDirection?.() ?? sorter?.direction ?? null;
    return arg.command === 'clearItem' ? !activeSort : activeSort === (arg.command === 'ascItem' ? 'ASC' : 'DESC');
  }
  if (step !== 'detail_snapshot' || !matrix()) return null;

  const matrixGrid = matrix();
  const cols = ui.columns(matrixGrid).filter(col=>isShown(col) && colId(col));
  const selectedFields = [...new Set(['Index','DisplayName','RowShare','DataKind',
    ...cols.slice(0,12).map(col=>col.dataIndex).filter(Boolean)])];
  const rows = window(rt,ui.store(matrix()),q,row=>ui.data(row,selectedFields));
  if (!rows) return null;
  const panels = Object.fromEntries(['Filter','Comparison','Detailing'].map(name=>{
    const panel = ui.cmp('pnl'+name);
    return [name.toLowerCase(), Boolean(panel && !panel.collapsed && rt.visible(ui.dom(panel)))];
  }));
  const selection = binding.clusterSelection;
  const selected = selection?.base !== base || selectionVisible(selection.addresses);
  const grid = selected ? detailGrid() : null;
  const detailing = detailState(grid)?.data ?? null;
  if (q.action === 'detail' && !detailing) return null;
  const pending = pendingDetail();
  if (detailing && pending) {
    delete pending.modeGrid;
    pending.grids.delete(ui.dom(grid));
    if (!pending.grids.size) delete binding.clusterDetail;
  }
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
    columns:cols.slice(0,12).map(col=>({id:colId(col),label:String(col.text ?? '').slice(0,120),locked:isLocked(matrixGrid,col)})),
    column_count:cols.length, panels, ranges, flags:Object.fromEntries(Object.entries(flags).map(([k,id])=>[k,pressed(id)])),
    comparison,detail_mode:detailMode,detailing};
}

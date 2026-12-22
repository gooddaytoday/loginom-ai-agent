export async function duplicatesSurface(rt,state,controls,window,filterTools,groupsMatch,operators) {
  const {step,arg,base,scope,overlay,task} = state;
  const q = task.parameters;
  const ui = controls(rt,scope,base);
  const grid = ui.grid('grdData');
  const store = ui.store(grid) ?? base.FBrowseViewDataSourceController?.FDataStore;
  const lockedColumns = [grid?.lockedGrid,grid?.normalGrid].flatMap(part=>part?.headerCt?.getGridColumns?.() ?? []);
  const columns = lockedColumns.length ? lockedColumns : ui.columns(grid);
  const tag = ui.tag;
  const dialog = name=>{
    const suffix = new RegExp('(?:^|;)ModalWindow_'+name+'(?:-\\d+)?$');
    return rt.one(overlay.dialogs.filter(el=>suffix.test(tag(el))),name);
  };
  const dialogs = ['BrowseFormat','BrowseSorting','BrowseFilter','BrowseGoToLine'];
  const dlg = dialogs.map(dialog).find(Boolean);
  const tableOverlays = options=>{
    const current = rt.classifyOverlays(options);
    if (!current.blockingMasks.includes(scope) || !scope.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
      return current;
    const blockingMasks = current.blockingMasks.filter(el=>el !== scope);
    return {...current,blockingMasks,
      hasBlockingOverlay:Boolean(current.foreignDialogs.length || current.menus.length || blockingMasks.length)};
  };
  const component = (root,id)=>ui.cmp(id,root);
  const point = (root,id)=>ui.point(id,root);
  const dataRows = (s,max=10000,{allowFiltered=false}={})=>{
    const checked = rt.readCompleteStoreRows(s,{maxItems:max});
    if (checked.complete) return checked.items;
    if (!s || s.isLoading?.() || s.isBufferedStore || s.getRemoteFilter?.() || s.getProxy?.()?.enablePaging) return null;
    const rows = s.getRange?.();
    return Array.isArray(rows) && rows.length === s.getCount?.() && rows.length <= max
      && (allowFiltered || (s.getData?.()?.getSource?.()?.items?.length ?? rows.length) === rows.length) ? rows : null;
  };
  const nav = {rt,task:{...task,operators},step:step.slice(7),arg,base,tableRoot:scope,tableOverlays,
    filterDialog:dialog('BrowseFilter'),dialog,button:(root,id)=>!ui.disabled(component(root,id)) ? point(root,id) : null,
    point,component,
    end:(root,id)=>ui.el(id,root),dataRows,groupsMatch};
  if (step === 'ml_cancel_dialog') {
    const cleanup = filterTools.cleanup(nav) ?? filterTools.search({...nav,step:'search_cleanup'});
    if (cleanup?.point) { pageClick(cleanup.point); return true; }
    if (!dlg) return clearOwnedMenu();
    const cancel = overlay.dialogs.length === 1 && point(dlg,'btnCancel');
    if (!cancel) return false;
    pageClick(cancel);
    return true;
  }
  function pageClick(p) { document.elementFromPoint(p.x,p.y)?.click(); }
  function clearOwnedMenu() {
    const menu = ui.cmp('btnExport')?.menu;
    if (!overlay.menus.includes(ui.dom(menu))) return false;
    menu.hide();
    return true;
  }
  if (step.startsWith('detail_search_')) return filterTools.search(nav);
  if (step.startsWith('detail_filter_') || ['detail_validate_filter','detail_apply_filter','detail_cancel_filter',
    'detail_apply_nested','detail_interval','detail_nested_closed'].includes(step) || step.startsWith('detail_list_'))
    return filterTools.edit(nav);
  if (step === 'detail_dialog_closed') return !dlg && !overlay.hasBlockingOverlay;
  if (step === 'detail_validate_search') {
    return q.search?.column && !columns.some(col=>col.dataIndex === q.search.column && !col.hidden)
      ? {refusal:'VISUALIZER_FIELD_UNAVAILABLE'} : {};
  }
  if (step === 'detail_go_menu') {
    if (overlay.dialogs.length || overlay.blockingMasks.length) return null;
    const menu = overlay.menus[0];
    if (overlay.menus.length !== 1 || !/(?:^|;)mnContextData$/.test(tag(menu))) return null;
    const item = component(menu,'mnContextData;mniGoToLine') ?? component(menu,'mniGoToLine');
    if (item) return ui.disabled(item) ? null : rt.hitPoint(ui.dom(item));
    return rt.hitPoint(rt.one(rt.all('.x-menu-item',menu)
      .filter(el=>/^перейти к строке(?:\.{3}|…)?$/i.test(rt.text(el)))));
  }
  if (dlg) {
    const owned = tableOverlays({expectedModal:dlg,ownedWizard:dlg});
    if (owned.hasBlockingOverlay) return null;
    if (step === 'detail_apply' || step === 'detail_cancel') return point(dlg,step === 'detail_apply' ? 'btnApply' : 'btnCancel');
    if (dlg === dialog('BrowseFormat') && step === 'detail_format') {
      const fields = component(dlg,'grdFields');
      const records = dataRows(ui.store(fields));
      if (!records) return null;
      const record = rt.one(records.filter(r=>r.data.Name === q.format_spec.column),'format field');
      if (!record) return {refusal:'VISUALIZER_FIELD_UNAVAILABLE'};
      const selection = fields.getSelectionModel?.();
      if (selection?.getSelection()[0] !== record) {
        selection?.select(record);
        if (!arg?.readOnly) return null;
      }
      if (selection?.getSelection()[0] !== record) return null;
      const keys = {width:'edtWidth',decimals:'edtDecimalDigit',custom_mask:'edtFormatStr',
        thousands_separator:'cbThousand',currency:'edtCurrency',scientific:'cbScientific'};
      const before = {width:record.data.Width,pinned:record.data.Locked,detail:record.data.InDetail,
        display_format:record.data.DisplayFormat};
      if (arg?.readOnly) return before;
      if (Object.keys(keys).some(key=>key !== 'width' && q.format_spec[key] !== undefined)) {
        const toggle = component(dlg,'cntFormat;cnt-1;chb');
        if (ui.disabled(toggle) || !toggle.setValue) return {refusal:'DUPLICATES_FORMAT_UNAVAILABLE'};
        toggle.setValue(true);
        const mask = component(dlg,'cbFormatStr');
        if (ui.disabled(mask) || !mask.setValue) return {refusal:'DUPLICATES_FORMAT_UNAVAILABLE'};
        mask.setValue(q.format_spec.custom_mask !== undefined);
      }
      for (const [key,id] of Object.entries(keys)) {
        const value = q.format_spec[key];
        if (value === undefined) continue;
        const input = component(dlg,id);
        if (ui.disabled(input) || !input.setValue) return {refusal:'DUPLICATES_FORMAT_UNAVAILABLE'};
        input.setValue(value);
        if (input.isValid?.() === false || input.getValue?.() !== value) return {refusal:'DUPLICATES_FORMAT_INVALID'};
      }
      return {before,after:{width:component(dlg,'edtWidth')?.getValue?.(),
        display_format:component(dlg,'edtFormatStr')?.getValue?.()}};
    }
    if (dlg === dialog('BrowseGoToLine') && step === 'detail_line') {
      const input = component(dlg,'BrowseGoToLine;cbbRowNo');
      if (!input) return null;
      const max = input.maxValue ?? base.FBrowseViewDataProxyController?.FTotalRowCount ?? store?.getTotalCount?.();
      if (!Number.isSafeInteger(max) || arg < (input.minValue ?? 1) || arg > max)
        return {refusal:'TABLE_ROW_OUT_OF_RANGE'};
      input.setValue(arg);
      return input.isValid?.() === false ? {refusal:'TABLE_ROW_OUT_OF_RANGE'} : point(dlg,'btnApply');
    }
    if (dlg === dialog('BrowseSorting')) {
      const draft = component(dlg,'grdSorting'), records = dataRows(ui.store(draft),9);
      if (!records) return null;
      const check = {locale_aware:'chkLocaleAware',buffer_whole:'chkBufferWhole'};
      const keys = records.map(({data:d})=>({column:d.Name,direction:d.SortDirection === 1 ? 'desc' : 'asc',
        case_sensitive:[5,6].includes(d.DataType) && Boolean(d.CaseSensitive)}));
      if (step === 'detail_sort_state') {
        return {keys,locale_aware:component(dlg,check.locale_aware)?.getValue?.(),
          buffer_whole:component(dlg,check.buffer_whole)?.getValue?.()};
      }
      if (step === 'detail_sort_add') return point(dlg,'btnSortingAdd');
      if (step === 'detail_sort_flag') return point(dlg,check[arg]+';DisplayEl') ?? point(dlg,check[arg]);
      if (step === 'detail_sort_select') {
        const fields = component(dlg,'grdFields');
        const available = dataRows(ui.store(fields),10000,{allowFiltered:true});
        if (!available) return null;
        const record = rt.one(available.filter(r=>r.data.Name === arg),'sort field');
        if (!record) return {refusal:'VISUALIZER_FIELD_UNAVAILABLE'};
        fields.getSelectionModel().select(record);
        return fields.getSelectionModel().getSelection()[0] === record;
      }
      const record = records.find(r=>r.data.Name === arg);
      if (step === 'detail_sort_key') return record ? keys[records.indexOf(record)] : null;
      const action = {detail_sort_delete:'colActionDelete',detail_sort_direction:'colSortDirection',detail_sort_case:'colCaseSensitive'}[step];
      const row = record && draft.getView?.().getNode?.(record);
      const cell = action && row?.querySelector('td[data-columnid="'+action+'"]');
      return rt.hitPoint(cell?.querySelector('.x-action-col-icon') ?? cell);
    }
    return null;
  }
  if (['detail_button','detail_menu','detail_menu_point','detail_pressed'].includes(step))
    return ui.controlStep(step,arg,overlay);
  if (step === 'detail_export_done') {
    clearOwnedMenu();
    const toast = overlay.infoToasts.find(el=>tag(el).startsWith(tag(scope)+';'));
    if (toast) {
      const close = rt.inside(toast,'toast;p.h;close');
      if (rt.hitPoint(close)) close.click();
      return false;
    }
    return !overlay.hasBlockingOverlay;
  }
  if (overlay.hasBlockingOverlay || !grid || store?.isLoading?.()) return null;

  const dupIndex = base.FDuplicateIndexColumnName ?? 'DuplicateGroup';
  const conIndex = base.FContradictionIndexColumnName ?? 'ContradictionGroup';
  const hasClass = (col,code)=>[col.cls,col.tdCls,ui.dom(col)?.className]
    .some(classes=>String(classes ?? '').split(/\s+/).includes('bg-duplicates-'+code+'-col'));
  const findFlag = (name,standard,code)=>{
    const candidates = columns.filter(col=>col.dataIndex && ![dupIndex,conIndex].includes(col.dataIndex));
    return candidates.find(col=>col.dataIndex === name)
      ?? candidates.find(col=>col.dataIndex === standard)
      ?? rt.one(candidates.filter(col=>hasClass(col,code)),standard);
  };
  const duplicate = findFlag(base.FDuplicateColumnName,'Duplicate','dup');
  const contradiction = findFlag(base.FContradictionColumnName,'Contradiction','con');
  const role = col=>{
    const name = col.dataIndex;
    if (name === base.FDuplicateColumnName || name === dupIndex || col === duplicate || hasClass(col,'dup')) return 'duplicate';
    if (name === base.FContradictionColumnName || name === conIndex || col === contradiction || hasClass(col,'con')) return 'contradiction';
    if (base.FInputColumnNames?.includes(name) || hasClass(col,'input')) return 'input';
    if (base.FOutputColumnNames?.includes(name) || hasClass(col,'output')) return 'output';
    return null;
  };
  const [focusRow,focusColumn] = base.FBrowseViewDataGrid?.FCurrentSelectedCell ?? [];
  const proxy = base.FBrowseViewDataProxyController;
  const offset = (proxy?.FPageIndex ?? 0) * (proxy?.FPageSize ?? 0);
  const recordAt = index=>store?.getAt?.(index) ?? store?.getData?.()?.items?.[index];
  const current = recordAt(focusRow);
  const columnName = col=>col?.dataIndex;
  const visible = columns.filter(col=>columnName(col) && !col.hidden && !col.isHidden?.());
  const selected = current ? {row:offset+focusRow+1,column:focusColumn ?? null,
    row_index:ui.cell(current.data.$RowIndex),record_index:ui.cell(current.data.$RecIndex)} : null;
  if (step === 'detail_focus') {
    const rowIndex = (arg.row ?? selected?.row ?? offset+1) - offset - 1;
    const col = rt.one(visible.filter(c=>columnName(c) === (arg.column ?? focusColumn)),'focus column')
      ?? (arg.column === undefined ? visible[0] : null);
    const record = recordAt(rowIndex);
    const view = col?.getView?.() ?? grid.getView?.();
    const el = record && col && view?.getCell?.(record,col,true);
    return rt.hitPoint(el?.dom ?? el) ?? {refusal:'DUPLICATES_CELL_UNAVAILABLE'};
  }
  if (step === 'detail_focused') return selected && (arg.row === undefined || selected.row === arg.row)
    && (arg.column === undefined || selected.column === arg.column);
  if (step === 'detail_visibility') {
    const col = arg.flag === 'duplicate' ? duplicate : contradiction;
    if (!col || (arg.visible ? !col.show : !col.hide)) return {refusal:'VISUALIZER_FIELD_UNAVAILABLE'};
    if (arg.visible === Boolean(col.hidden)) {
      if (arg.visible) col.show();
      else col.hide();
    }
    return !col.hidden === arg.visible;
  }
  if (step !== 'detail_snapshot') return null;
  if (proxy?.FRequiredPrepareViewData || proxy?.FViewDataInvalid) return null;
  const names = [...new Set(visible.slice(0,12).map(columnName).concat('$RowIndex','$RecIndex'))];
  const rowCount = proxy?.FTotalRowCount ?? store?.getTotalCount?.();
  const start = q.row_offset ?? offset;
  if (!Number.isSafeInteger(rowCount) || !store) return null;
  const duplicateName = duplicate?.dataIndex ?? base.FDuplicateColumnName ?? 'Duplicate';
  const contradictionName = contradiction?.dataIndex ?? base.FContradictionColumnName ?? 'Contradiction';
  const has = (data,flag,index)=>{
    const value = ui.cell(data[flag]);
    return [true,1,'1','да','true'].includes(typeof value === 'string' ? value.trim().toLowerCase() : value)
      || Number(ui.cell(data[index])) > 0;
  };
  const rows = [];
  for (let i=Math.max(start,offset); i<Math.min(rowCount,start+(q.max_rows ?? 10)); i++) {
    const record = recordAt(i-offset);
    if (!record) break;
    const d = record.data;
    rows.push({row:i+1,values:ui.data(record,names),
      duplicate:has(d,duplicateName,dupIndex),contradiction:has(d,contradictionName,conIndex)});
  }
  const details = ui.grid('grdDataDetail');
  const detail = rt.visible(ui.dom(details)) ? window(rt,ui.store(details),q,row=>
    ui.data(row,['DisplayName','Name','Label','Value','DisplayValue'])) : null;
  const sortController = base.FBrowseViewSortingController;
  const sortKeys = dataRows(sortController?.FSortingStore,9)?.map(({data:d})=>({
    column:d.Name,direction:d.SortDirection === 1 ? 'desc' : 'asc',
    case_sensitive:[5,6].includes(d.DataType ?? base.ViewColumnsStore?.findRecord?.('Name',d.Name)?.data?.DataType)
      && Boolean(d.CaseSensitive),
  }));
  const toolbar = Object.fromEntries(['btnShowRowNo','btnShowRecNo','btnDataGridDataTypeIcon',
    'btnHeaderWordWrap','btnDataGridShowNulls','btnDataGridDetail'].map(id=>{
    const button = ui.cmp(id);
    return [id,{pressed:button ? Boolean(button.pressed) : null,enabled:!ui.disabled(button)}];
  }));
  return {toolbar,table:{rows,row_count:rowCount,row_offset:start,rows_truncated:rows.length < rowCount},
    columns:columns.filter(col=>columnName(col)).slice(0,20).map(col=>({name:columnName(col),
      label:String(col.text ?? '').slice(0,120),role:role(col),visible:!col.hidden,width:col.getWidth?.() ?? null})),
    column_count:columns.length, focused_cell:selected,detail,
    sort:sortKeys ? {keys:sortKeys,locale_aware:sortController.FLocaleAware,buffer_whole:sortController.FBufferWhole} : null};
}

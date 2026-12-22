export async function duplicatesSurface(rt,state,controls,window,filterTools,groupsMatch,operators) {
  const {step,arg,base,scope,overlay,task} = state;
  const q = task.parameters;
  const ui = controls(rt,scope,base);
  const grid = ui.grid('grdData');
  const store = ui.store(grid) ?? base.FBrowseViewDataSourceController?.FDataStore;
  const columns = ui.columns(grid);
  const tag = ui.tag;
  const dialog = name=>{
    const suffix = new RegExp('(?:^|;)ModalWindow_'+name+'(?:-\\d+)?$');
    return rt.one(overlay.dialogs.filter(el=>suffix.test(tag(el))),name);
  };
  const dialogs = ['BrowseFormat','BrowseSorting','BrowseFilter','BrowseGoToLine'];
  const dlg = dialogs.map(dialog).find(Boolean);
  const tableOverlays = options=>rt.classifyOverlays(options);
  const component = (root,id)=>ui.cmp(id,root);
  const point = (root,id)=>ui.point(id,root);
  const dataRows = (s,max=10000,{allowFiltered=false}={})=>{
    const checked = rt.readCompleteStoreRows(s,{maxItems:max});
    if (checked.complete) return checked.items;
    if (!s || s.isLoading?.() || s.isBufferedStore || s.getRemoteFilter?.() || s.getProxy?.()?.enablePaging) return null;
    const rows = s.getRange?.();
    return rows?.length === s.getCount?.() && rows.length <= max
      && (allowFiltered || !s.isFiltered?.()) ? rows : null;
  };
  const nav = {rt,task:{...task,operators},step:step.slice(7),arg,base,tableRoot:scope,tableOverlays,
    filterDialog:dialog('BrowseFilter'),dialog,button:point,point,component,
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
    const menus = overlay.menus.filter(menu=>tag(menu).endsWith(';mnContextData'));
    return rt.hitPoint(rt.one(menus.flatMap(menu=>rt.all('[data-tid]',menu)
      .filter(el=>/перейти к строке/i.test(rt.text(el)) && rt.text(el).length < 40))));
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
      if (selection?.getSelection()[0] !== record) selection?.select(record);
      if (selection?.getSelection()[0] !== record) return null;
      const keys = {width:'edtWidth',decimals:'edtDecimalDigit',custom_mask:'edtFormatStr',
        thousands_separator:'cbThousand',currency:'edtCurrency',scientific:'cbScientific'};
      const before = {width:record.data.Width,pinned:record.data.Locked,detail:record.data.InDetail,
        display_format:record.data.DisplayFormat};
      if (arg?.readOnly) return before;
      if (q.format_spec.custom_mask !== undefined) component(dlg,'cbFormatStr')?.setValue(true);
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

  const duplicate = base.FDuplicateColumnName;
  const contradiction = base.FContradictionColumnName;
  const dupIndex = base.FDuplicateIndexColumnName;
  const conIndex = base.FContradictionIndexColumnName;
  const role = name=> name === duplicate || name === dupIndex ? 'duplicate'
    : name === contradiction || name === conIndex ? 'contradiction'
    : base.FInputColumnNames?.includes(name) ? 'input' : base.FOutputColumnNames?.includes(name) ? 'output' : null;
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
    const col = rt.one(columns.filter(c=>columnName(c) === (arg.flag === 'duplicate' ? duplicate : contradiction)),arg.flag);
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
  const rows = [];
  for (let i=Math.max(start,offset); i<Math.min(rowCount,start+(q.max_rows ?? 10)); i++) {
    const record = recordAt(i-offset);
    if (!record) break;
    const d = record.data;
    const has = (flag,index)=>d[flag] === true || d[flag] === 1 || Number(d[index]) > 0;
    rows.push({row:i+1, values:ui.data(record,names),
      duplicate:has(duplicate,dupIndex), contradiction:has(contradiction,conIndex)});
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
      label:String(col.text ?? '').slice(0,120),role:role(columnName(col)),visible:!col.hidden,width:col.getWidth?.() ?? null})),
    column_count:columns.length, focused_cell:selected,detail,
    sort:sortKeys ? {keys:sortKeys,locale_aware:sortController.FLocaleAware,buffer_whole:sortController.FBufferWhole} : null};
}

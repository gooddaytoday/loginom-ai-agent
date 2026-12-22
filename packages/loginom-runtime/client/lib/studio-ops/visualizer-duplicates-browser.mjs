export async function duplicatesSurface(rt,state,controls,window,filterTools,groupsMatch,operators,isExportWarning) {
  const {step,arg,base,scope,overlay,task,binding} = state;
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
  const dialogName = {format:'BrowseFormat',sort:'BrowseSorting',filter:'BrowseFilter',go_to_row:'BrowseGoToLine'}[q.action];
  const dlg = dialogName ? dialog(dialogName) : null;
  const tableOverlays = options=>ui.localOverlays([scope],options);
  const component = (root,id)=>{
    const control = ui.cmp(id,root);
    return id === 'BrowseFilter' ? ui.cmp('grdFilter',root) ?? control : control;
  };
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
  const exportState = ()=>binding.duplicatesExport?.id === task.operationId ? binding.duplicatesExport : null;
  const exportWarning = ()=>{
    if (!exportState() || overlay.dialogs.length !== 1) return null;
    const [modal] = overlay.dialogs;
    return tag(modal) === 'msgbox' && isExportWarning(rt.text(modal))
      && rt.inside(modal,'msgbox;tlb;yes') && rt.inside(modal,'msgbox;tlb;no') ? modal : null;
  };
  const exportToast = ()=>overlay.infoToasts.find(el=>exportState() && !exportState().toasts.has(el)
    && (tag(el).startsWith(tag(scope)+';') || tag(el) === 'toast' && /экспорт|выгруз/i.test(rt.text(el))));
  if (step === 'detail_export_start') {
    if (overlay.dialogs.length || overlay.blockingMasks.length) return null;
    binding.duplicatesExport = {id:task.operationId,toasts:new Set(overlay.infoToasts)};
    return true;
  }
  if (step === 'detail_export_warning') return Boolean(exportState() && overlay.dialogs.length);
  if (step === 'ml_cancel_dialog') {
    const filter = nav.filterDialog;
    const nested = filter && (dialog('ValueListEditor') ?? dialog('BetweenValuesEditor'));
    const owned = nested ?? dlg ?? exportWarning();
    const dismiss = (target,p)=>p ? {point:p,open:()=>rt.visible(target)} : null;
    if (owned) {
      const current = tableOverlays({expectedModal:owned,ownedWizard:owned});
      if (current.foreignDialogs.some(el=>el !== filter || !nested)
        || current.menus.length || current.blockingMasks.some(el=>!nested || !filter.contains(el) || rt.text(el)))
        return null;
      const cancel = owned === dlg || nested ? nav.button(owned,'btnCancel')
        : rt.hitPoint(rt.inside(owned,'msgbox;tlb;no'));
      return dismiss(owned,cancel);
    }
    if (q.action === 'search') {
      const result = filterTools.search({...nav,step:'search_cleanup'});
      const hit = result?.point && document.elementFromPoint(result.point.x,result.point.y);
      const target = [...overlay.menus,...overlay.infoToasts,...overlay.dialogs].find(el=>hit && el.contains(hit));
      if (target && overlay.dialogs.length <= 1 && !overlay.blockingMasks.length) return dismiss(target,result.point);
    }
    if (overlay.hasBlockingOverlay === false) {
      const toast = exportToast();
      if (toast) return dismiss(toast,rt.hitPoint(rt.inside(toast,'toast;p.h;close')));
    }
    if (overlay.dialogs.length || overlay.menus.length !== 1) return null;
    const [menu] = overlay.menus;
    const button = ui.cmp('btnExport');
    const native = q.action === 'export' ? button?.getMenu?.() ?? button?.menu
      : q.action === 'go_to_row' && /(?:^|;)mnContextData$/.test(tag(menu)) ? rt.native(menu) : null;
    if (menu !== ui.dom(native) || !native?.hide) return null;
    native.hide();
    return {open:()=>rt.visible(menu)};
  }
  if (step === 'detail_filter_apply_state') {
    const apply = component(nav.filterDialog,'btnApply');
    return apply ? {disabled:ui.disabled(apply)} : null;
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
    const current = tableOverlays();
    if (current.dialogs.length || current.blockingMasks.length || current.menus.length !== 1) return null;
    const [menu] = current.menus;
    if (!/(?:^|;)mnContextData$/.test(tag(menu))) return null;
    const item = component(menu,'mnContextData;mn.i-2')
      ?? component(menu,'mnContextData;mniGoToLine') ?? component(menu,'mniGoToLine');
    const label = String(item?.getText?.() ?? item?.text ?? rt.text(item?.textEl?.dom ?? ui.dom(item)))
      .trim().replace(/\s*Ctrl\s*\+\s*G$/i,'');
    return !ui.disabled(item) && /^перейти к строке(?:\.{3}|…)?$/i.test(label)
      ? rt.hitPoint(ui.dom(item)) : null;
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
      const range = component(dlg,'BrowseGoToLine;lblRowsRange');
      const limits = String(range?.getText?.() ?? range?.text ?? rt.text(ui.dom(range)))
        .match(/[0-9]+/g)?.map(Number);
      const min = Math.max(input.minValue ?? 1,limits?.length === 2 ? limits[0] : 1);
      const max = Math.min(input.maxValue ?? Infinity,limits?.length === 2 ? limits[1] : Infinity,
        base.FBrowseViewDataProxyController?.FTotalRowCount ?? store?.getTotalCount?.() ?? Infinity);
      if (!Number.isSafeInteger(max) || arg < min || arg > max) return {refusal:'TABLE_ROW_OUT_OF_RANGE'};
      input.setValue(arg);
      const apply = component(dlg,'btnApply');
      if (input.isValid?.() === false || ui.disabled(apply)) return {refusal:'TABLE_ROW_OUT_OF_RANGE'};
      return rt.hitPoint(ui.dom(apply));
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
    return ui.controlStep(step,arg,tableOverlays());
  if (step === 'detail_export_done') {
    if (overlay.hasBlockingOverlay) return null;
    const toast = exportToast();
    if (!toast) return {done:true};
    const toastClose = rt.hitPoint(rt.inside(toast,'toast;p.h;close'));
    if (!toastClose) return null;
    binding.mlClosing = ()=>rt.visible(toast);
    return {toastClose};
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
  if (proxy?.FRequiredPrepareViewData || proxy?.FViewDataInvalid) return null;
  if (step === 'detail_rows_ready') return Boolean(store && (store.getCount?.() === 0 || recordAt(0)));
  if (step !== 'detail_snapshot') return null;
  const names = [...new Set(visible.slice(0,12).map(columnName).concat('$RowIndex','$RecIndex'))];
  const rowCount = proxy?.FTotalRowCount ?? store?.getTotalCount?.();
  const start = q.row_offset ?? offset;
  if (!Number.isSafeInteger(rowCount) || !store) return null;
  const duplicateName = duplicate?.dataIndex ?? base.FDuplicateColumnName ?? 'Duplicate';
  const contradictionName = contradiction?.dataIndex ?? base.FContradictionColumnName ?? 'Contradiction';
  const parseValue = raw=>{
    const value = typeof raw === 'string' ? raw.trim().toLowerCase() : raw;
    if (value == null || value === '') return null;
    if ([true,1,'1','true','да','истина'].includes(value)) return true;
    if ([false,0,'0','false','нет','ложь'].includes(value)) return false;
    throw Error('Invalid duplicate flag');
  };
  const parseFlag = raw=>{
    if (!raw || typeof raw !== 'object') return parseValue(raw);
    if (raw.IsNull === true) return null;
    const value = parseValue(raw.Value), text = parseValue(raw.ValueText);
    if (value !== null && text !== null && value !== text) throw Error('Conflicting duplicate flag');
    return value ?? text;
  };
  const has = (data,flag,index)=>{
    const value = parseFlag(data[flag]);
    const grouped = Number(ui.cell(data[index])) > 0;
    if (value === false && grouped) throw Error('Conflicting duplicate group');
    return value ?? grouped;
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

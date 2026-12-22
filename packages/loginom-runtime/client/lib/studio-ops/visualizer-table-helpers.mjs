export function sameFilterGroups(observed,requested,fields=[],allowOmission=false) {
  const dates=new Set(fields.filter(field=>field.data_type===2).map(field=>field.name));
  const same=(a,b)=>{
    const value=v=>dates.has(a.field) && typeof v==='string' && v.endsWith('.000')?v.slice(0,-4):v;
    if (a.field!==b.field || a.operator!==b.operator || Boolean(a.case_sensitive)!==Boolean(b.case_sensitive)
      || !['value','lower','upper'].every(key=>value(a[key])===value(b[key]))) return false;
    if (b.selection_mode==='all') return Boolean(a.values?.length);
    if (b.selection_mode==='invert') {
      const excluded=new Set(b.values?.map(value));
      return Boolean(a.values?.length) && a.values.every(v=>!excluded.has(value(v)));
    }
    return JSON.stringify(a.values?.map(v=>JSON.stringify(value(v))).sort())
      ===JSON.stringify(b.values?.map(v=>JSON.stringify(value(v))).sort());
  };
  return (allowOmission?observed.length<=requested.length:observed.length===requested.length)
    && observed.every((group,i)=>group.length===requested[i].length && group.every((row,j)=>same(row,requested[i][j])));
}

export function boundTableReceipt(receipt,budget) {
  const output=receipt.output, table=output.table, filter=output.filter;
  const bytes=text=>{
    let length=0;
    for (const char of text) {
      const code=char.codePointAt(0);
      length+=code<128?1:code<2048?2:code<65536?3:4;
    }
    return length;
  };
  const size=()=>{
    const json=JSON.stringify(receipt);
    return bytes(json)+bytes(JSON.stringify({result:json}));
  };
  output.fields_total=output.fields.length;
  output.fields_truncated=false;
  const unique=output.unique_values;
  while (size()>budget) {
    if (table.rows.length) {
      table.rows.pop();
      table.rows_truncated=true;
    } else if (unique?.values.length) {
      unique.values.pop();
      unique.values_truncated=true;
    } else if (filter.groups.length) {
      filter.groups.pop();
    } else if (output.fields.length) {
      output.fields.pop();
      output.fields_truncated=true;
    } else if (table.columns.length) {
      table.columns.pop();
      table.columns_truncated=true;
    } else if (output.selected_cell?.value?.length) {
      // Preserve the selected address while bounding a single very large cell.
      const selected={...output.selected_cell,value:output.selected_cell.value.slice(0,512),value_truncated:true};
      if (selected.value===output.selected_cell.value) throw Error('Table receipt cannot fit');
      output.selected_cell=selected;
      if (output.search) output.search.selected_cell=selected;
    } else {
      throw Error('Table receipt cannot fit');
    }
  }
  return receipt;
}

export function tableFilter() {
  const localValue=v=>{
    if (!(v instanceof Date)) return v??null;
    const z=(n,width=2)=>String(n).padStart(width,'0');
    return `${z(v.getFullYear(),4)}-${z(v.getMonth()+1)}-${z(v.getDate())}T${z(v.getHours())}:${z(v.getMinutes())}:${z(v.getSeconds())}.${z(v.getMilliseconds(),3)}`;
  };
  const nativeValue=(v,type)=>type===2 && v!==null?new Date(v):v;
  const equal=(a,b,type)=>localValue(a)===localValue(nativeValue(b,type));
  const namesByCode=task=>Object.fromEntries(Object.entries(task.operators).map(([name,op])=>[op.code,name]));
  const valid=(value,type,list)=>value===null?list:
    type===1?typeof value==='boolean':
    type===2?typeof value==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?$/.test(value)
      && Number.isFinite(+new Date(value)) && localValue(new Date(value))===(value.length===19?value+'.000':value):
    type===3?typeof value==='number' && Number.isFinite(value):
    type===4?Number.isSafeInteger(value):type===5?typeof value==='string':
    type===6 && ['string','number','boolean'].includes(typeof value);

  function validate(task,fields,searchColumns) {
    const {sort,filter,search}=task.parameters;
    const refusal=code=>({refusal:code});
    const lookup=new Map(fields.map(field=>[field.name,field.data_type]));
    if (search?.scope==='in_column' && !search.column) return refusal('TABLE_SEARCH_COLUMN_REQUIRED');
    if (search?.column && !searchColumns.some(col=>col.name===search.column))
      return refusal('VISUALIZER_FIELD_UNAVAILABLE');
    for (const key of sort?.keys??[]) {
      if (!lookup.has(key.column)) return refusal('VISUALIZER_FIELD_UNAVAILABLE');
      if (key.case_sensitive && ![5,6].includes(lookup.get(key.column))) return refusal('TABLE_SORT_CASE_UNSUPPORTED');
    }
    for (const group of filter?.groups??[]) for (const row of group) {
      const type=row.field===''?4:lookup.get(row.field);
      const op=task.operators[row.operator], arity=op.arity??1;
      if (!type) return refusal('VISUALIZER_FIELD_UNAVAILABLE');
      if (op.string && ![5,6].includes(type) || op.boolean && type!==1
        || type===1 && arity!==0 || row.case_sensitive && (![5,6].includes(type) || arity===0))
        return refusal('TABLE_FILTER_OPERATOR_UNSUPPORTED');
      const values=arity===0?[]:arity===2?[row.lower,row.upper]:arity==='list'?row.values??[]:[row.value];
      if (!values.every(value=>valid(value,type,arity==='list')) ||
        arity==='list' && new Set(values.map(value=>JSON.stringify(localValue(nativeValue(value,type))))).size!==values.length)
        return refusal('TABLE_FILTER_VALUE_INVALID');
    }
    return {};
  }

  async function edit({rt,task,step,arg,base,filterDialog,dialog,button,component,end,point,dataRows,groupsMatch,tableOverlays}) {
    const {all,native,hitPoint,one,need}=rt;
    const ctrl=native(filterDialog)?.Controller?.FModalWindowContent;
    if (!ctrl) return null;
    const list=dialog('ValueListEditor'), range=dialog('BetweenValuesEditor');
    const nested=list??range;
    const overlay=tableOverlays({ownedWizard:nested??filterDialog,expectedModal:nested??filterDialog});
    const capNotice=step==='list_loaded' && list
      ?[...rt.all('[data-tid="toast"].bg-notify-msg-color-info'),...overlay.infoToasts,
        ...overlay.foreignDialogs.filter(el=>el.getAttribute('data-tid')==='msgbox')]
        .find(el=>/(?:перв|показ|огранич)\D{0,40}10[\s\u202f,.]*000\b/iu.test(rt.text(el)))
      :null;
    if (overlay.foreignDialogs.some(el=>el!==filterDialog && el!==capNotice) || overlay.menus.length) return null;
    if (capNotice) {
      if (arg.dismissed) return null;
      const dismiss=hitPoint(rt.inside(capNotice,capNotice.getAttribute('data-tid')==='msgbox'
        ?'msgbox;tlb;ok':'toast;p.h;close'));
      return dismiss?{dismiss}:null;
    }
    if (nested && overlay.masks.some(el=>nested.contains(el) && el.matches('.x-mask,.x-mask-msg'))
      || overlay.blockingMasks.some(el=>!filterDialog.contains(el) || rt.text(el))) return null;
    if (step==='nested_closed') return !nested;
    const rows=dataRows(ctrl.FFilterItemsStore);
    if (step==='filter_rows') return rows?.length===arg;
    const fieldRows=dataRows(ctrl.FColumnInfoStore);
    if (!rows || !fieldRows) return null;
    const grid=component(filterDialog,'BrowseFilter');
    const plugin=ctrl.FCellEditing??grid?.editingPlugin;
    const type=plugin?.context?.record?.data?.DataType??ctrl.FValueListEditor?.FFilterRecord?.data?.DataType
      ??ctrl.FBetweenValuesEditor?.FModel?.data?.DataType;
    const fields=fieldRows.filter(r=>r.data.RowNumberer!==1).map(({data:d})=>({
      name:d.Value,label:d.DisplayText??d.Value,data_type:d.DataType,
    }));
    const listStore=()=>component(list,'grdCheckList')?.getStore?.();
    const values=slot=>dataRows(listStore())?.filter(row=>slot===undefined || row.data.Checked===slot);
    const toggle=record=>{
      const view=component(list,'grdCheckList')?.getView();
      const el=view?.getNode(record);
      const cell=el&&one(all('td[data-columnid="colChecked"]',el));
      return cell?hitPoint(one(all('.x-grid-checkcolumn',cell))??cell):null;
    };
    const setInput=(root,value,type,anchor)=>{
      if (!root) return false;
      const input=one(all('input',root).filter(el=>el.type!=='hidden' &&
        (!anchor || el.closest('[data-tid]')?.getAttribute('data-tid')?.includes(anchor))));
      if (!input) return false;
      const control=globalThis.Ext?.getCmp(input.getAttribute('componentid'));
      if (!control || control.inputEl?.dom!==input) return false;
      input.focus?.();
      control.setValue(nativeValue(value,type));
      control.checkChange?.();
      return true;
    };
    if (nested) {
      if (step==='apply_nested') return button(nested,'btnApply');
      if (step==='interval' && range) return setInput(range,arg.lower,type,'edtMinValue;ValueContainer')
        && setInput(range,arg.upper,type,'edtMaxValue;ValueContainer');
      if (!list) return null;
      if (step==='cancel_list') return button(list,'btnCancel');
      if (step==='list_load') {
        const load=component(list,'btnGetValueList');
        if (!load) return null;
        if (load.isDisabled?.() || load.disabled) return {available:false};
        const p=button(list,'btnGetValueList');
        return p?{available:true,point:p}:null;
      }
      if (step==='list_loaded') {
        // The unique-values RPC fills this local store without calling store.load().
        const records=dataRows(listStore());
        return records && (records.length || !arg.requireValues)?{count:records.length}:null;
      }
      if (step==='list_search') {
        const input=component(list,'txtFilterValue');
        if (!input?.setValue) return null;
        input.setValue(arg);
        input.checkChange?.();
        return input.getValue()===arg;
      }
      if (step==='list_sample') {
        const store=listStore();
        if (arg.search && !store?.isFiltered?.()) return null;
        const records=dataRows(store,10000,{allowFiltered:true});
        return records?{filtered_count:records.length,values:records.slice(0,arg.max_values).map(row=>localValue(row.data.Value))}:null;
      }
      if (step==='list_clear') {
        const records=values();
        if (!records) return null;
        if (!records.some(row=>row.data.Checked===true)) return {};
        const p=button(list,'btnUncheckAll');
        return p?{point:p}:null;
      }
      if (step==='list_bulk') return button(list,arg==='all'?'btnCheckAll':'btnReverseCheck');
      if (step==='list_checked') {
        const checked=values(true);
        return checked?.map(row=>localValue(row.data.Value));
      }
      if (step==='list_enter') return setInput(list,arg.value,type,'VariantFieldEditor;');
      if (step==='list_exact') {
        const checked=values(true);
        return checked?.length===arg.length && arg.every(v=>checked.some(r=>equal(r.data.Value,v,type)));
      }
      if (step==='list_choose' || step==='list_selected') {
        const records=values();
        if (!records) return null;
        const row=records.find(r=>equal(r.data.Value,arg.value,type));
        if (row?.data.Checked===true && row.data.Valid!==false) return step==='list_selected'?true:{};
        if (step==='list_selected') return null;
        if (row) {
          const grid=component(list,'grdCheckList');
          grid.ensureVisible?.(row,{animate:false});
          const p=toggle(row);
          return p?{point:p}:null;
        }
        if (arg.onlyLoaded) return {missing:true};
        const add=button(list,'btnAdd');
        return add?{point:add,add:true}:null;
      }
      return null;
    }
    const enabled=ctrl.GetEnable();
    const groups=[];
    const code=namesByCode(task);
    const condition=({data:d})=>{
      const operator=code[d.RelationType], arity=task.operators[operator]?.arity??1;
      need(operator && !d.UseVariables,'Table filter condition unavailable');
      const row={field:d.RowNumberer===1?'':d.Name,operator};
      if ([5,6].includes(d.DataType) && arity!==0) row.case_sensitive=Boolean(d.CaseSensitive);
      if (arity===1) row.value=localValue(d.CompareValue);
      if (arity===2) Object.assign(row,{lower:localValue(d.CompareValueLowerBound),upper:localValue(d.CompareValueUpperBound)});
      if (arity==='list') row.values=(d.CompareValueList??[]).map(localValue);
      return row;
    };
    if (step==='filter_state' || step==='filter_matches' || step==='validate_filter') {
      if (step==='validate_filter') return validate(task,fields,fields);
      for (const row of rows) {
        if (row.data.IsOperatorRecord) {
          if (groups.at(-1)?.length) groups.push([]);
        } else {
          if (!groups.length) groups.push([]);
          groups.at(-1).push(condition(row));
        }
      }
      if (groups.at(-1)?.length===0) groups.pop();
      if (step==='filter_matches') return enabled===arg.enabled && groupsMatch(groups,arg.groups,fields);
      const fc=base.FBrowseViewFilterController;
      const savedColumns=fc?.FFilterColumns;
      if (arg?.saved===true && typeof savedColumns?.get_Count==='function') {
        const savedCount=await savedColumns.get_Count();
        const savedEnabled=typeof fc.FBrowseViewFilter?.get_Enabled==='function'
          ? await fc.FBrowseViewFilter.get_Enabled() : fc.GetEnable();
        if (groups.flat().length!==savedCount || enabled!==(savedCount>0 && Boolean(savedEnabled))) return null;
        if (typeof savedColumns.getItem==='function') {
          // Studio loads condition rows before inserting the OR separators.
          let savedGroups=savedCount>0?1:0;
          for (let index=1;index<savedCount;index++) {
            // Studio owns this shared proxy, and dispose would disconnect it.
            const item=await savedColumns.getItem(index);
            if (await item.get_ConcatenationType?.()===1) savedGroups++;
          }
          if (groups.length!==savedGroups) return null;
        }
      }
      return {enabled,groups,rows:rows.length,fields};
    }
    if (step==='filter_enable') return point(filterDialog,'chkEnableFilter;DisplayEl');
    if (step==='apply_filter' || step==='cancel_filter')
      return button(filterDialog,step==='apply_filter'?'btnApply':'btnCancel');
    if (step==='filter_add' || step==='filter_or') return button(filterDialog,step==='filter_add'?'btnAdd':'btnAddOR');
    if (step==='filter_delete') {
      const row=rows[arg], view=grid?.getView?.();
      if (!row || !view) return null;
      grid.ensureVisible?.(row,{animate:false});
      const el=view.getNode(row), cell=el&&one(all('td[data-columnid="colDelete"]',el));
      return hitPoint(cell&&one(all('.x-action-col-icon',cell)));
    }
    if (step==='filter_picker') return point(filterDialog,'PropTriggerEditor;pickerfield;trg_picker');
    if (step==='filter_condition' || step==='filter_commit') {
      const record=rows[arg.index], row=arg.row, column=(itemId)=>grid?.getColumnManager()?.getColumns()
        .find(col=>(col.getItemId?.()??col.itemId)===itemId);
      if (!record || record.data.IsOperatorRecord || !plugin) return null;
      const editCell=(id,value)=>{
        const col=column(id);
        if (!col) return false;
        if (!plugin.editing || plugin.context?.record!==record || plugin.context?.column!==col) plugin.startEdit(record,col);
        const field=plugin.getActiveEditor?.()?.field??plugin.activeEditor?.field;
        if (!plugin.editing || plugin.context?.record!==record || !field) return false;
        if (value===undefined) return true;
        if (id==='colField' || id==='colRelationType') {
          const combo=field.isXType?.('combobox')?field:field.down?.('combobox');
          const store=combo?.getStore(), valueField=combo?.valueField;
          // ExtJS findRecord skips the empty value used by the row-number field.
          const choice=value===''
            ?dataRows(store,10000,{allowFiltered:true})?.find(
              record=>(record.get?.(valueField)??record.data?.[valueField])===value)
            :store?.findRecord(valueField,value,0,false,true,true);
          if (!choice) return false;
          combo.setValue(value);
          combo.fireEvent('select',combo,choice);
        } else if (id==='colValue') {
          if (!setInput(field.el?.dom,value,record.data.DataType)) return false;
        } else {
          const checkbox=field.down?.('checkbox');
          if (!checkbox) return false;
          checkbox.setValue(value);
        }
        plugin.completeEdit();
        return true;
      };
      if (step==='filter_condition') {
        const op=task.operators[row.operator], arity=op.arity??1;
        if (row.field===''?record.data.RowNumberer!==1:record.data.Name!==row.field || !record.data.DataType) {
          if (!editCell('colField',row.field)) return null;
        }
        if (record.data.RelationType!==op.code && !editCell('colRelationType',op.code)) return null;
        if (arity==='list' || arity===2) return editCell('colValue');
        if (arity===1 && !equal(record.data.CompareValue,row.value,record.data.DataType)
          && !editCell('colValue',row.value)) return null;
      }
      plugin.completeEdit();
      if ([5,6].includes(record.data.DataType) && Boolean(record.data.CaseSensitive)!==Boolean(row.case_sensitive)
        && !editCell('colCaseSensitive',Boolean(row.case_sensitive))) return null;
      return groupsMatch([[condition(record)]],[[row]],fields);
    }
    return null;
  }

  function noMatch(rt,overlays) {
    const dialog=rt.one(overlays.dialogs.filter(el=>el.getAttribute('data-tid')==='msgbox'
      && /(?:не найден|не обнаружен|нет совпад|совпадений нет)/i.test(rt.text(el))));
    return dialog?rt.hitPoint(rt.inside(dialog,'msgbox;tlb;ok')):null;
  }

  function search({rt,task,step,arg,base,tableRoot,button,component,tableOverlays}) {
    const q=task.parameters.search;
    if (!q) return null;
    const control=component(tableRoot,'btnHeaderSearch'), input=component(tableRoot,'cbbHeaderSearch');
    const menu=control?.menu?.el?.dom;
    const overlays=tableOverlays();
    const toast=rt.all('[data-tid="toast"].bg-notify-msg-color-info').find(el=>
      /(?:совпадений не найдено|нет совпад|совпадений нет)/i.test(rt.text(el)));
    const toastClose=()=>rt.hitPoint(rt.inside(toast,'toast;p.h;close'));
    const engine=base.FBrowseViewSearch, cached=engine?.FSearchParamsCached;
    const [row,col]=base.FBrowseViewDataGrid?.FCurrentSelectedCell??[];
    const cellKey=col+'%'+row, results=Object.keys(engine?.FSearchResults??{});
    const sameQuery=cached?.SearchText===q.query && cached.CaseSensitive===q.case_sensitive
      && Number(cached.CompareType)===['substring','starts_with','whole'].indexOf(q.match)
      && Number(cached.SearchMode)===(q.scope==='by_columns'?1:0);
    if (overlays.menus.some(el=>!menu?.contains(el))) return null;
    if (step==='search_cleanup') {
      const dismissToast=overlays.dialogs.length || overlays.blockingMasks.length?null:toastClose();
      const p=noMatch(rt,overlays)??dismissToast??button(menu,'btnSearchCancel');
      return p?{point:p}:!toast && !overlays.hasBlockingOverlay?{}:null;
    }
    if (step==='search_open') {
      if (overlays.dialogs.length || overlays.blockingMasks.length || !control || !input?.inputEl?.dom) return null;
      if (input.getValue()!==q.query) input.clearValue?.();
      input.setValue(q.query);
      if (!rt.visible(menu)) control.showMenu();
      return rt.visible(menu)?true:null;
    }
    if (step==='search_settings') {
      if (!rt.visible(menu)) return null;
      for (const [group,values,key] of [
        ['rgpSearchMode',['by_rows','by_columns','in_column'],'scope'],
        ['rgpSearchCompareType',['substring','starts_with','whole'],'match'],
      ]) {
        const cmp=component(menu,group);
        const slot=String(values.indexOf(q[key]));
        const radio=cmp?.items?.items?.find(r=>String(r.inputValue)===slot);
        if (!radio) return null;
        if (!radio.getValue()) radio.setValue(true);
      }
      const box=component(menu,'chbSearchCaseSensitive');
      if (!box) return null;
      if (box.getValue()!==q.case_sensitive) box.setValue(q.case_sensitive);
      if (q.column) {
        const combo=component(menu,'cbxSearchColumn');
        if (combo?.valueField!=='Name') return null;
        const record=combo.getStore()?.findRecord(combo.valueField,q.column,0,false,true,true);
        if (!record) return null;
        combo.setValue(q.column);
        combo.fireEvent('select',combo,record);
        if (combo.getValue()!==q.column) return null;
      }
      return input.getValue()===q.query?{previous:sameQuery && results.includes(cellKey)?cellKey:null}:null;
    }
    if (step==='search_submit') return button(menu,q.step==='first'?'btnFind':'btnFindAgain');
    if (step==='search_close') {
      if (!rt.visible(menu)) return {};
      const p=button(menu,'btnSearchCancel');
      return p?{point:p}:null;
    }
    if (step==='search_closed') return !overlays.hasBlockingOverlay && !toast;
    if (step==='search_result') {
      const label=rt.text(base.Items?.lblSearchResult?.el?.dom);
      const miss=noMatch(rt,overlays);
      if (miss) return {dismiss:miss,visible_match_count:results.length};
      if (overlays.dialogs.length || overlays.blockingMasks.length) return null;
      if (toast) {
        const dismiss=toastClose();
        return dismiss?{dismiss,visible_match_count:0}:null;
      }
      const empty=/(?:не найден|не обнаружен|нет совпад|совпадений нет|^0$)/i.test(label);
      const matched=!empty && results.includes(cellKey) && (!q.column || col===q.column);
      if (!sameQuery || !matched && !empty || matched && q.step==='next' && arg.previous===cellKey) return null;
      return {...q,column:q.column??null,matched,visible_match_count:results.length};
    }
    return null;
  }

  function cleanup(args) {
    const {filterDialog,dialog,button}=args;
    const root=dialog('ValueListEditor')??dialog('BetweenValuesEditor')??filterDialog;
    const p=root&&button(root,'btnCancel');
    return p?{point:p}:null;
  }

  return {validate,edit,search,cleanup};
}

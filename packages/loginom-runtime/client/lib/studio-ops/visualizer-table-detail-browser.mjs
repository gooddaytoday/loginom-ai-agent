// Serialized with shared-browser and the existing Table navigator.
export async function detailSurface(rt,state,navigate) {
  const {step,arg,task,view}=state, q=task.parameters;
  const {all,one,native,hitPoint,visible,requireSession,classifyOverlays,readCompleteStoreRows,need}=rt;
  const tag=el=>el?.getAttribute('data-tid')??'';
  const ends=(el,suffix)=>tag(el)===suffix || tag(el).endsWith(';'+suffix);
  const dom=cmp=>cmp?.el?.dom;
  const component=(root,suffix)=>native(one(all('[data-tid]',root).filter(el=>ends(el,suffix)),suffix));
  const overlays=(root,modal)=>{
    const o=classifyOverlays({ownedWizard:root,expectedModal:modal});
    const masks=o.blockingMasks.filter(el=>el!==root || !el.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'));
    return {...o,blocked:Boolean(o.foreignDialogs.length || masks.length)};
  };
  let session;
  try { session=requireSession({allowNested:true}); }
  catch (error) {
    if (step!=='target') throw error;
    return classifyOverlays().hasBlockingOverlay?null:{refusal:'VISUALIZER_SCENARIO_REQUIRED'};
  }
  const {prepare,model,active,workflow,prefix,app}=session;
  const inViews=model?.constructor?.name==='ViewsForm';
  const activeBase=model?.FViewDescList?.[model.FActiveViewGuid]?.BaseView;
  const root=activeBase?.constructor?.name==='BrowseView'?dom(activeBase.FView):null;
  const scenarioBreadcrumb=()=>{
    const viewsRoot=dom(model?.FView), o=overlays(root);
    if (!inViews || active===workflow || !visible(viewsRoot) || tag(viewsRoot)!==prefix+';ViewsForm'
      || o.blocked || o.menus.length || root && !viewsRoot.contains(root)) return null;
    const tid=task.workflowRef.navigation_path?.at(-1)?.tid;
    const el=tid?one(rt.exact(tid)):null;
    return native(el)?._node?.data?.node===workflow?hitPoint(el):null;
  };
  if (step==='remember') {
    prepare.tableDetailProof={id:task.operationId,parameters:JSON.stringify(q),result:arg};
    return true;
  }
  if (step==='recover') {
    const proof=prepare.tableDetailProof;
    need(proof?.id===task.operationId && proof.parameters===JSON.stringify(q),'Table details proof unavailable');
    const result=proof.result;
    if (result.status==='NOT_APPLIED' || result.output.returned_to_scenario)
      need(await navigate(rt,{...state,step:'stable_graph'}),'Table scenario changed');
    else {
      const current=await navigate(rt,{...state,step:'target'});
      need(current?.view===result.output.view_guid && current?.port===result.output.port_guid,'Table card changed');
    }
    return result;
  }
  if (step==='target') {
    const found=await navigate(rt,state);
    if (found) return found;
    if (scenarioBreadcrumb()) return {return_to_graph:true};
    return active===workflow && model instanceof app.ModelForm || overlays(root).blocked
      ?null:{refusal:'VISUALIZER_SCENARIO_REQUIRED'};
  }
  if (step==='breadcrumb') return scenarioBreadcrumb();
  if (['inventory','card'].includes(step) && !inViews) return null;
  if (['select_node','launch'].includes(step) && !(model instanceof app.ModelForm)) return null;
  if (['stable_graph','select_node','launch','inventory','card'].includes(step)) return navigate(rt,state);
  const clipboardOverlay=()=>{
    const o=overlays(root);
    if (!o.blocked && !o.menus.length) return null;
    const box=o.dialogs.length===1 && o.dialogs[0];
    const message=box && rt.text(box);
    if (box && ends(box,'msgbox') && /clipboard|буфер обмена/i.test(message)
      && /denied|notallowederror|failed to execute ['"]write|запис|отказ/i.test(message)) {
      return {box};
    }
    return {pending:'table_overlay_blocked'};
  };
  if (['clipboard','clipboard_dialog','clipboard_cleared'].includes(step)) {
    if (!root || !visible(root) || model.FActiveViewGuid!==view) return {pending:'table_preflight_pending'};
    const blocker=clipboardOverlay();
    if (step==='clipboard_cleared') return !blocker || {pending:'table_overlay_blocked'};
    if (blocker?.box) {
      if (step==='clipboard') return {denied:true};
      const point=hitPoint(rt.inside(blocker.box,'msgbox;tlb;ok'));
      return point?{point}:{pending:'clipboard_denied'};
    }
    if (blocker || step==='clipboard_dialog') return blocker??true;
  }
  if (!await navigate(rt,{...state,step:'preflight'})) return {pending:'table_preflight_pending'};

  const base=model.FViewDescList[view].BaseView;
  const {grdData:grid,grdDataDetail:detailGrid}=base.Items;
  const detail=base.FBrowseViewDataGridDetail;
  const store=base.FBrowseViewDataSourceController?.FDataStore;
  const proxy=base.FBrowseViewDataProxyController;
  const select=base.FBrowseViewDataGrid?.FCurrentSelectedCell;
  const open=detail?.IsVisible?.();
  const shown=col=>col && !col.hidden && !col.isHidden?.();
  const columnId=col=>col.itemId??col.getItemId?.();
  const detailColumns=detailGrid?.getColumnManager?.().getColumns()??detailGrid?.headerCt?.getGridColumns?.()??[];
  const labelColumn=detailColumns.find(col=>columnId(col)==='colDetailName');
  const nameColumn=detailColumns.find(col=>columnId(col)==='colName');
  const valueColumn=detailColumns.find(col=>columnId(col)==='colDetailValue');
  if (typeof open!=='boolean' || !labelColumn || !nameColumn || !valueColumn)
    return {pending:'detail_grid_unavailable'};

  const dialog=one(classifyOverlays().dialogs.filter(el=>ends(el,'ModalWindow_BrowseGoToLine')),'go-to-row dialog');
  const menu=one(classifyOverlays().menus.filter(el=>['mnContextData','mnContextDataDetail'].some(id=>ends(el,id))));
  const o=overlays(root,dialog);
  if (o.blocked || o.menus.some(el=>el!==menu)) return {pending:'table_overlay_blocked'};
  if (step==='menu') {
    if (!menu || dialog || !ends(menu,arg.menu)) return null;
    const item=component(menu,arg.menu+';'+arg.item);
    if (!item) return null;
    return item.disabled || item.isDisabled?.()?{disabled:true}:hitPoint(dom(item));
  }
  if (step==='menu_open') return Boolean(menu && ends(menu,arg));
  if (step==='clear') return !menu && !dialog;
  if (dialog) {
    if (step==='cancel') return hitPoint(dom(component(dialog,'ModalWindow_BrowseGoToLine;btnCancel')));
    if (step!=='row_input') return null;
    const input=component(dialog,'BrowseGoToLine;cbbRowNo');
    if (!input) return null;
    const range=component(dialog,'BrowseGoToLine;lblRowsRange');
    const limits=(range?.getText?.()??range?.text??dom(range)?.textContent??'').match(/[0-9]+/g)?.map(Number);
    const min=input.minValue??(limits?.length===2?limits[0]:1);
    const max=input.maxValue??(limits?.length===2?limits[1]:Infinity);
    if (arg<min || arg>max) return {refusal:'TABLE_ROW_OUT_OF_RANGE'};
    input.setValue(arg);
    const apply=component(dialog,'ModalWindow_BrowseGoToLine;btnApply');
    if (input.isValid?.()===false || apply?.disabled || apply?.isDisabled?.())
      return {refusal:'TABLE_ROW_OUT_OF_RANGE'};
    return hitPoint(dom(apply));
  }
  if (menu) return null;

  const {FTotalRowCount:row_count,FPageSize:pageSize,FPageIndex:pageIndex}=proxy??{};
  if (store?.isLoading?.()!==false || proxy?.FRequiredPrepareViewData!==false || proxy.FViewDataInvalid!==false
    || ![row_count,pageSize,pageIndex].every(n=>Number.isSafeInteger(n) && n>=0) || pageSize===0)
    return {pending:'grid_data_pending'};
  const offset=pageSize*pageIndex, pageRows=Math.min(pageSize,Math.max(0,row_count-offset));
  if (store.totalCount!==pageRows) return {pending:'grid_row_count_mismatch'};
  const index=Number.isSafeInteger(select?.[0]) && select[0]>=0 && select[0]<pageRows?select[0]:null;
  const selected=index===null?null:store.getAt(index);
  if (index!==null && !selected) return {pending:'grid_selection_mismatch'};
  const selected_row=selected?offset+index+1:null;
  const parts=[grid?.lockedGrid,grid?.normalGrid].filter(Boolean);
  if (!parts.length) parts.push(grid);
  const gridColumns=parts.flatMap(part=>(part?.headerCt?.getGridColumns?.()??[]).map(col=>({col,part})))
    .filter(({col})=>shown(col));
  const fields=gridColumns.filter(({col})=>base.FBrowseViewColumnsController?.FColumnNames?.includes(col.dataIndex));
  const field_order=fields.map(({col})=>col.dataIndex);
  const systemCount=detail.GetSystemRowCount();
  const systemKinds={RowNo:'row_number',RecNo:'record_number'};
  const detailStore=detail.FBrowseViewDataDetailStore;
  const list=open?readCompleteStoreRows(detailStore,{maxItems:10002}):null;
  // This is a local store populated when the panel opens, without a proxy load.
  const records=open?(list.complete?list.items:
    !detailStore?.isLoading?.() && !detailStore?.isBufferedStore && !detailStore?.getRemoteFilter?.()
      && !detailStore?.isFiltered?.() && detailStore?.getRange?.()):[];
  if (!Array.isArray(records) || open && (records.length!==detailStore.getCount()
    || !Number.isSafeInteger(systemCount) || systemCount<0 || systemCount>records.length))
    return {pending:'detail_store_unavailable'};
  const inDetail=row=>row.data.InDetail!==false;
  const detailSelected=record=>{
    const selection=detailGrid.getSelectionModel?.()?.getSelection?.();
    return selection?.length===1 && selection[0]===record;
  };
  const systemRows=records.slice(0,systemCount).filter(inDetail);
  const fieldRows=records.slice(systemCount).filter(inDetail);
  const numberRow=systemRows.find(row=>row.data.Name==='RowNo');
  if (open && (systemRows.some(row=>!Object.hasOwn(systemKinds,row.data.Name))
    || Boolean(numberRow)!==detail.IsRowNoVisible()
    || systemRows.some(row=>row.data.Name==='RecNo')!==detail.IsRecNoVisible()))
    return {pending:'detail_system_rows_mismatch'};
  if (open && (fieldRows.length!==field_order.length || fieldRows.some((row,i)=>row.data.Name!==field_order[i])))
    return {pending:'field_order_mismatch'};

  const panel={open,show_labels:Boolean(shown(labelColumn)),show_names:Boolean(shown(nameColumn)),row_count,selected_row};
  if (step==='toggle') return hitPoint(dom(component(root,tag(root)?tag(root)+';btnDataGridDetail':'btnDataGridDetail')));
  const cell=(part,record,col)=>{
    if (part===detailGrid && record && !inDetail(record)) return null;
    const found=record && col?(col.getView?.()??part?.getView?.())?.getCell?.(record,col,true):null;
    return found?.dom??found;
  };
  const cellText=el=>{
    const inner=el?.querySelector?.('.x-grid-cell-inner')??el;
    // Ext grid renders an NBSP placeholder for empty cells.
    return inner?.textContent==='\u00a0' && inner.innerHTML==='&nbsp;'?'':inner?.textContent;
  };
  const bounded=value=>{
    let text='', length=0;
    for (const char of value) {
      if (++length>512) return {text,truncated:true};
      text+=char;
    }
    return {text,truncated:false};
  };
  const nativeValue=name=>selected?.data?.[name];
  const isNullValue=value=>Boolean(value) && (value.IsNull===true || value.ValueText==null);
  const panelRow=detail.SelectedRow;
  const panelRowMatches=()=>{
    if (!open || !selected) return true;
    const renderedNumber=cellText(cell(detailGrid,numberRow,valueColumn));
    if (renderedNumber!==undefined && ![String(selected_row),String(index+1)].includes(renderedNumber.trim())) return false;
    let compared=false;
    for (const [i,{col,part}] of fields.entries()) {
      const expected=cellText(cell(part,selected,col));
      const actual=cellText(cell(detailGrid,fieldRows[i],valueColumn));
      if (expected===undefined || actual===undefined) continue;
      if (expected!==actual) return false;
      compared=true;
    }
    return compared || renderedNumber!==undefined || panelRow===selected || panelRow===selected.data || panelRow===index;
  };
  if (!panelRowMatches()) return {pending:'panel_row_mismatch'};
  if (step==='state') return {...panel,field_order};
  if (step==='snapshot') {
    const rows=[...systemRows,...fieldRows].map((record,i)=>{
      const {Name:name,DisplayName:label}=record.data;
      const kind=i<systemRows.length?systemKinds[name]:'field';
      const value=nativeValue(name);
      const el=cell(detailGrid,record,valueColumn);
      const systemColumn=kind==='record_number'
        ?gridColumns.find(({col})=>columnId(col)==='colRecNumber'):null;
      const fallback=systemColumn && cellText(cell(systemColumn.part,selected,systemColumn.col));
      const text=!selected?'':cellText(el)??fallback
        ??(kind==='row_number'?String(selected_row):String(value?.ValueText??''));
      const display=bounded(text);
      return {kind,name,label:label??name,display_value:display.text,is_null:isNullValue(value),value_truncated:display.truncated};
    });
    return {...panel,rows,rows_total:rows.length,rows_truncated:false};
  }
  const isDetail=arg?.surface==='detail';
  const field=fields.find(({col})=>col.dataIndex===arg?.column);
  if (step==='cell' || step==='copy_start' || step==='clipboard') {
    if (arg.column!==undefined && !field) return {refusal:'VISUALIZER_FIELD_UNAVAILABLE'};
    const target=isDetail?{part:detailGrid,col:valueColumn}
      :field??fields.find(({col})=>col.dataIndex===select?.[1])??fields[0]??gridColumns[0];
    const record=isDetail
      ? arg.column===undefined?records.find(inDetail):fieldRows.find(row=>row.data.Name===arg.column)
      : selected??store.getAt(0);
    if (!record || !target) return null;
    const el=cell(target.part,record,target.col);
    if (step==='cell') {
      const point=hitPoint(el);
      if (point) return point;
      target.part.ensureVisible?.(record,{column:target.col});
      return null;
    }
    if (!visible(el)) return {pending:'cell_not_rendered'};
    if (!selected || selected_row!==arg.row || !isDetail && select?.[1]!==arg.column)
      return {pending:'grid_selection_mismatch'};
    if (isDetail && !detailSelected(record)) return {pending:'detail_selection_mismatch'};
    const value=nativeValue(arg.column);
    if (!value) return {pending:'cell_value_unavailable'};
    const is_null=isNullValue(value);
    const rendered=cellText(el)??'';
    const display=bounded(rendered);
    if (step==='clipboard') {
      let timer,text;
      try {
        text=await Promise.race([
          navigator.clipboard?.readText?.(),
          new Promise(resolve=>{timer=setTimeout(resolve,250);}),
        ]);
      } catch {
        return {pending:'clipboard_unconfirmed'};
      } finally {
        clearTimeout(timer);
      }
      const blocker=clipboardOverlay();
      if (blocker) return blocker.box?{denied:true}:blocker;
      const expected=is_null?'':String(value.ValueText??rendered);
      return text===expected?bounded(text):{pending:'clipboard_unconfirmed'};
    }
    return {
      surface:arg.surface,row_index:selected_row,column:arg.column,label:field.col.text??arg.column,
      display_text:display.text,is_null,value_truncated:display.truncated,
    };
  }
  if (step==='detail_selection') {
    const record=fieldRows.find(row=>row.data.Name===arg.column);
    return record && detailSelected(record)?true:{pending:'detail_selection_mismatch'};
  }
  return null;
}

export async function runTableDetail(page,task,runtime,poll,evaluate,surface,receipt) {
  const q=task.parameters;
  let browserTask=task;
  let port,view,opened=false,changed=false,returned=false,ownedMenu,dialog=false,stage='target',reason;
  let copyAttempted=false;
  const step=async(name,arg)=>{
    stage=name;
    const value=await evaluate(page,browserTask,runtime,surface,{task:browserTask,step:name,arg,port,view});
    reason=value?.pending;
    return reason?null:value;
  };
  const wait=(fn,cleanup=false)=>poll(page,cleanup?browserTask.deadline:task.deadline-5000,fn,
    {label:'Table details '+stage});
  const get=async(name,arg,cleanup=false)=>{
    const value=await wait(()=>step(name,arg),cleanup);
    if (value.refusal) throw Error(value.refusal);
    return value;
  };
  const click=(point,options)=>page.mouse.click(point.x,point.y,options);
  const back=async()=>{
    if (!await step('stable_graph')) await click(await get('breadcrumb',null,true));
    await get('stable_graph',null,true);
    returned=true;
  };
  const outcome=(status,output={},code=null,cleanupComplete=true)=>receipt(task,{
    actionKey:task.actionKey,status,output:{...output,package_saved:false},code,
    effectPossible:changed,cleanupComplete,message:code?code+' (stage='+stage+(reason?', reason='+reason:'')+')':null,
  });
  const panelState=async (predicate,mismatch)=>wait(async()=>{
    const result=await step('state');
    if (!result || predicate(result)) return result;
    reason=mismatch;
    return null;
  });
  const toggle=async open=>{
    const point=await get('toggle');
    changed=true;
    await click(point);
    return panelState(state=>state.open===open,'detail_visibility_mismatch');
  };
  const menuItem=async(cell,menu,item,select=false)=>{
    if (select) {
      await click(await get('cell',cell));
      await get('detail_selection',cell);
    }
    const point=await get('cell',cell);
    ownedMenu=menu;
    await click(point,{button:'right'});
    return get('menu',{menu,item});
  };
  const closeMenu=async()=>{
    if (await step('menu_open',ownedMenu)) await page.keyboard.press('Escape');
    await get('clear',null,true);
    ownedMenu=null;
  };
  const goTo=async(row,before)=>{
    if (!before.row_count) throw Error('TABLE_EMPTY');
    if (row<1 || row>before.row_count) throw Error('TABLE_ROW_OUT_OF_RANGE');
    const item=await menuItem({surface:'grid'},'mnContextData','mn.i-2');
    if (item.disabled) throw Error('VISUALIZER_PREFLIGHT');
    dialog=true;
    await click(item);
    const apply=await get('row_input',row);
    changed=true;
    await click(apply);
    await get('clear');
    dialog=false;
    ownedMenu=null;
    return panelState(state=>state.selected_row===row,'grid_selection_mismatch');
  };

  if (task.verifyOnly) return step('recover');
  try {
    let target=await poll(page,Math.min(task.deadline-5000,Date.now()+5000),()=>step('target'),{label:'Table details target'})
      .catch(error=>{
        if (error.message==='Timed out waiting for Table details target') return null;
        throw error;
      });
    if (target?.return_to_graph) {
      await back();
      returned=false;
      target=await get('target');
    }
    if (!target || target.return_to_graph) throw Error('VISUALIZER_SCENARIO_REQUIRED');
    if (target.refusal) throw Error(target.refusal);
    ({port,view}=target);
    if (!view) {
      const selection=await get('select_node');
      if (selection.hover) await page.mouse.move(selection.hover.x,selection.hover.y);
      if (selection.point) await click(selection.point);
      const launch=await get('launch');
      opened=true;
      await click(launch);
      const {matches}=await get('inventory');
      if (!q.view_guid && matches.length>1) throw Error('VISUALIZER_CARD_REQUIRED');
      view=q.view_guid??matches[0];
      if (!matches.includes(view)) throw Error('VISUALIZER_CARD_NOT_FOUND');
      const card=await get('card');
      await click(card,{clickCount:card.clickCount??2});
    }
    opened=true;
    let before=await get('state'), result;
    if (q.action==='configure') {
      const open=q.open??before.open;
      const labels=q.show_labels??before.show_labels, names=q.show_names??before.show_names;
      const move=q.move_field;
      if (!labels && !names || move && !before.open && q.open!==true) throw Error('TABLE_DETAIL_INVALID');
      if (move && !before.field_order.includes(move.column)) throw Error('VISUALIZER_FIELD_UNAVAILABLE');
      const edits=[['show_labels',labels,'mn.ch'],['show_names',names,'mn.ch-1']]
        .filter(([flag,value])=>before[flag]!==value).sort((a,b)=>Number(b[1])-Number(a[1]));
      if (!before.open && (open || edits.length)) before=await toggle(true);
      for (const [flag,value,id] of edits) {
        const item=await menuItem({surface:'detail'},'mnContextDataDetail',id);
        if (item.disabled) throw Error('TABLE_DETAIL_INVALID');
        changed=true;
        await click(item);
        await closeMenu();
        before=await panelState(state=>state[flag]===value,'detail_columns_mismatch');
      }
      let moved=false;
      for (let i=0;move && i<(move.steps??1);i++) {
        const order=[...before.field_order];
        const down=move.direction==='down';
        const from=order.indexOf(move.column), to=from+(down?1:-1);
        if (from<0) throw Error('VISUALIZER_FIELD_UNAVAILABLE');
        if (to<0 || to>=order.length) break;
        // Studio 7.4.2 MoveSelectedRecords case 1 overshoots, so move the lower field up.
        const item=await menuItem({surface:'detail',column:order[down?to:from]},'mnContextDataDetail','mn.i',true);
        if (item.disabled) throw Error('TABLE_DETAIL_INVALID');
        [order[from],order[to]]=[order[to],order[from]];
        changed=true;
        await click(item);
        await closeMenu();
        before=await panelState(state=>JSON.stringify(state.field_order)===JSON.stringify(order),'field_order_mismatch');
        moved=true;
      }
      if (moved && open && move.direction==='down') {
        const cell={surface:'detail',column:move.column};
        await click(await get('cell',cell));
        await get('detail_selection',cell);
      }
      if (open!==before.open) before=await toggle(open);
      result={...await get('snapshot'),field_order:before.field_order,moved};
    } else if (q.action==='go_to_row') {
      before=await goTo(q.row,before);
      if (q.open_detail && !before.open) await toggle(true);
      result=await get('snapshot');
    } else if (q.action==='copy_cell') {
      const surface=q.surface??'grid';
      if (!before.row_count) throw Error('TABLE_EMPTY');
      if (!before.field_order.includes(q.column)) throw Error('VISUALIZER_FIELD_UNAVAILABLE');
      if (surface==='detail' && !before.open) throw Error('TABLE_DETAIL_INVALID');
      const row=q.row??before.selected_row;
      if (row===null) throw Error('VISUALIZER_PREFLIGHT');
      if (row!==before.selected_row) await goTo(row,before);
      const cell={surface,column:q.column,row};
      await click(await get('cell',cell));
      stage='clipboard';
      try {
        await page.context?.()?.grantPermissions(['clipboard-read','clipboard-write'],{origin:task.origin});
      } catch {
        reason='clipboard_denied';
        throw Error(task.uncertain);
      }
      result=await get('copy_start',cell);
      const changedBeforeCopy=changed;
      copyAttempted=true;
      changed=true;
      await page.keyboard.press('Control+c');
      let matched=false;
      const copied=await wait(async()=>{
        const proof=await step('clipboard',cell);
        // Give Studio's asynchronous write rejection a poll before accepting matching clipboard text.
        const confirming=proof?.text!==undefined;
        if (proof?.denied || matched && confirming) return proof;
        matched=confirming;
        if (confirming) reason='clipboard_unconfirmed';
        return null;
      });
      if (copied.denied) {
        changed=changedBeforeCopy;
        reason='clipboard_denied';
        throw Error(task.uncertain);
      }
      copyAttempted=false;
      result.copied_text=copied.text;
      result.value_truncated||=copied.truncated;
    } else {
      result=await get('snapshot');
    }
    if (q.return_to_scenario) await back();
    const output={document_id:q.document_id,workflow_id:q.workflow_id,node_id:q.node_id,output_port:q.output_port,
      port_guid:port,view_guid:view,returned_to_scenario:returned,...result};
    const bytes=text=>encodeURIComponent(text).replace(/%[\dA-F]{2}/g,'x').length;
    const size=value=>{
      const json=JSON.stringify(value);
      return bytes(json)+bytes(JSON.stringify({result:json}));
    };
    let answer=outcome('SUCCEEDED',output);
    if (size(answer)>task.budget && output.rows?.length) {
      const rows=output.rows;
      output.rows_truncated=true;
      let low=0, high=rows.length-1;
      while (low<high) {
        const middle=Math.ceil((low+high)/2);
        output.rows=rows.slice(0,middle);
        if (size(outcome('SUCCEEDED',output))<=task.budget) low=middle;
        else high=middle-1;
      }
      output.rows=rows.slice(0,low);
      answer=outcome('SUCCEEDED',output);
    }
    if (size(answer)>task.budget) throw Error(task.uncertain);
    await step('remember',answer);
    return answer;
  } catch (error) {
    const failedStage=stage, failedReason=reason;
    // Both polling and the browser-side session check need the cleanup deadline.
    browserTask={...task,deadline:Math.max(task.deadline,Date.now()+5000)};
    let clean=true;
    try {
      if (copyAttempted) {
        const clipboardDialog=await get('clipboard_dialog',null,true);
        if (clipboardDialog.point) await click(clipboardDialog.point);
        await get('clipboard_cleared',null,true);
      }
      if (dialog && !await step('clear')) {
        const cancel=await step('cancel');
        if (cancel) await click(cancel);
      }
      if (ownedMenu) await closeMenu();
      if (opened) await back();
    } catch { clean=false; }
    stage=failedStage;
    reason=failedReason;
    const code=/^(?:VISUALIZER_|TABLE_)[A-Z_]+$/.test(error.message)?error.message:task.uncertain;
    const answer=outcome(changed || !clean?'AMBIGUOUS':'NOT_APPLIED',{},code,clean);
    if (clean && opened && !changed) await step('remember',answer);
    return answer;
  }
}

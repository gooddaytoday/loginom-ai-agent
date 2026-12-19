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
  if (step==='copy_stop') {
    const capture=document.__loginomTableDetailCopy;
    if (capture?.id!==task.operationId) return null;
    document.removeEventListener('copy',capture.handler);
    delete document.__loginomTableDetailCopy;
    return {text:capture.text??null};
  }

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
  if (!await navigate(rt,{...state,step:'preflight'})) return null;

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
  if (typeof open!=='boolean' || !labelColumn || !nameColumn || !valueColumn) return null;

  const dialog=one(classifyOverlays().dialogs.filter(el=>ends(el,'ModalWindow_BrowseGoToLine')),'go-to-row dialog');
  const menu=one(classifyOverlays().menus.filter(el=>['mnContextData','mnContextDataDetail'].some(id=>ends(el,id))));
  const o=overlays(root,dialog);
  if (o.blocked || o.menus.some(el=>el!==menu)) return null;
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
    || ![row_count,pageSize,pageIndex].every(n=>Number.isSafeInteger(n) && n>=0) || pageSize===0) return null;
  const offset=pageSize*pageIndex, pageRows=Math.min(pageSize,Math.max(0,row_count-offset));
  if (store.totalCount!==pageRows) return null;
  const index=Number.isSafeInteger(select?.[0]) && select[0]>=0 && select[0]<pageRows?select[0]:null;
  const selected=index===null?null:store.getAt(index);
  if (index!==null && !selected) return null;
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
    || !Number.isSafeInteger(systemCount) || systemCount<0 || systemCount>records.length)) return null;
  const inDetail=row=>row.data.InDetail!==false;
  const systemRows=records.slice(0,systemCount).filter(inDetail);
  const fieldRows=records.slice(systemCount).filter(inDetail);
  const numberRow=systemRows.find(row=>row.data.Name==='RowNo');
  if (open && (systemRows.some(row=>!Object.hasOwn(systemKinds,row.data.Name))
    || Boolean(numberRow)!==detail.IsRowNoVisible()
    || systemRows.some(row=>row.data.Name==='RecNo')!==detail.IsRecNoVisible()
    || JSON.stringify(fieldRows.map(row=>row.data.Name))!==JSON.stringify(field_order))) return null;

  const panel={open,show_labels:Boolean(shown(labelColumn)),show_names:Boolean(shown(nameColumn)),row_count,selected_row};
  if (step==='state') return {...panel,field_order};
  if (step==='toggle') return hitPoint(dom(component(root,'BrowseView;btnDataGridDetail')));
  const cell=(part,record,col)=>{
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
    if (renderedNumber!==undefined)
      return [String(selected_row),String(index+1)].includes(renderedNumber.trim());
    if (panelRow===selected || panelRow===selected.data || panelRow===index) return true;
    const rendered=fields.flatMap(({col,part},i)=>{
      const expected=cellText(cell(part,selected,col));
      const actual=cellText(cell(detailGrid,fieldRows[i],valueColumn));
      return expected===undefined || actual===undefined?[]:[expected===actual];
    });
    return rendered.length>0 && rendered.every(Boolean);
  };
  if (!panelRowMatches()) return null;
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
  if (step==='cell' || step==='copy_start') {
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
    if (!visible(el) || !selected || selected_row!==arg.row
      || !isDetail && select?.[1]!==arg.column) return null;
    const value=nativeValue(arg.column);
    if (!value) return null;
    const is_null=isNullValue(value);
    const display=bounded(cellText(el)??'');
    const capture={id:task.operationId,handler:event=>{
      const text=event.clipboardData?.getData('text/plain');
      if (typeof text==='string' && (text!=='' || event.clipboardData.types?.includes('text/plain')))
        capture.text=bounded(text);
    }};
    document.__loginomTableDetailCopy=capture;
    document.addEventListener('copy',capture.handler,{once:true});
    return {
      surface:arg.surface,row_index:selected_row,column:arg.column,label:field.col.text??arg.column,
      display_text:display.text,copied_text:is_null?'':display.text,is_null,value_truncated:display.truncated,
    };
  }
  if (step==='clipboard') {
    try {
      if (arg.value_truncated || typeof navigator.clipboard?.readText!=='function') return null;
      let timer;
      try {
        const text=await Promise.race([
          navigator.clipboard.readText(),
          new Promise(resolve=>{timer=setTimeout(()=>resolve(null),250);}),
        ]);
        return text===arg.copied_text?bounded(text):null;
      } finally {
        clearTimeout(timer);
      }
    } catch { return null; }
  }
  return null;
}

export async function runTableDetail(page,task,runtime,poll,evaluate,surface,receipt) {
  const q=task.parameters;
  let browserTask=task;
  let port,view,opened=false,changed=false,returned=false,ownedMenu,dialog=false,stage='target';
  const step=(name,arg)=>{
    stage=name;
    return evaluate(page,browserTask,runtime,surface,{task:browserTask,step:name,arg,port,view});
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
    effectPossible:changed,cleanupComplete,message:code?code+' (stage='+stage+')':null,
  });
  const panelState=async predicate=>wait(async()=>{
    const result=await step('state');
    return result && predicate(result)?result:null;
  });
  const toggle=async open=>{
    const point=await get('toggle');
    changed=true;
    await click(point);
    return panelState(state=>state.open===open);
  };
  const menuItem=async(cell,menu,item,select=false)=>{
    if (select) {
      await click(await get('cell',cell));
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
    return panelState(state=>state.selected_row===row);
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
        before=await panelState(state=>state[flag]===value);
      }
      let moved=false;
      for (let i=0;move && i<(move.steps??1);i++) {
        const order=[...before.field_order];
        const from=order.indexOf(move.column), to=from+(move.direction==='up'?-1:1);
        const item=await menuItem({surface:'detail',column:move.column},'mnContextDataDetail',
          move.direction==='up'?'mn.i':'mn.i-1',true);
        if (item.disabled) {
          await closeMenu();
          break;
        }
        if (to<0 || to>=order.length) throw Error('TABLE_DETAIL_INVALID');
        [order[from],order[to]]=[order[to],order[from]];
        changed=true;
        await click(item);
        await closeMenu();
        before=await panelState(state=>JSON.stringify(state.field_order)===JSON.stringify(order));
        moved=true;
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
      let capture;
      try {
        result=await get('copy_start',cell);
        changed=true;
        await page.keyboard.press('Control+c');
      } finally {
        capture=await step('copy_stop');
      }
      const copied=capture?.text??await step('clipboard',result);
      if (copied) {
        result.copied_text=copied.text;
        result.value_truncated||=copied.truncated;
      }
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
    const failedStage=stage;
    // Both polling and the browser-side session check need the cleanup deadline.
    browserTask={...task,deadline:Math.max(task.deadline,Date.now()+5000)};
    let clean=true;
    try {
      if (dialog && !await step('clear')) {
        const cancel=await step('cancel');
        if (cancel) await click(cancel);
      }
      if (ownedMenu) await closeMenu();
      if (opened) await back();
    } catch { clean=false; }
    stage=failedStage;
    const code=/^(?:VISUALIZER_|TABLE_)[A-Z_]+$/.test(error.message)?error.message:task.uncertain;
    const answer=outcome(changed || !clean?'AMBIGUOUS':'NOT_APPLIED',{},code,clean);
    if (clean && opened && !changed) await step('remember',answer);
    return answer;
  }
}

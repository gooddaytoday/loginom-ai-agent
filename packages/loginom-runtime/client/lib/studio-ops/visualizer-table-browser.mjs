// Serialized with shared-browser into the prepared document.
export async function tableSurface(rt,{task,step,arg,port,view},filterSurface,groupsMatch) {
  const {need,visible,all,exact,one,native,hitPoint,requireSession,classifyOverlays,readCompleteStoreRows}=rt;
  const q=task.parameters;
  let session;
  try { session=requireSession({allowNested:true}); }
  catch (error) {
    if (step!=='target') throw error;
    return classifyOverlays().hasBlockingOverlay?null:{refusal:'VISUALIZER_SCENARIO_REQUIRED'};
  }
  const {prepare,app,model,active,workflow,prefix}=session;
  const tag=el=>el?.getAttribute('data-tid');
  const end=(root,suffix)=>root?one(all('[data-tid]',root).filter(el=>tag(el).endsWith(';'+suffix)),suffix):null;
  const dom=cmp=>cmp?.el?.dom;
  const component=(root,suffix)=>native(end(root,suffix));
  const point=(root,suffix)=>hitPoint(end(root,suffix));
  const button=(root,suffix)=>{
    const el=end(root,suffix), cmp=native(el);
    return cmp && !cmp.isDisabled?.() && !cmp.disabled?hitPoint(rt.control(root,tag(el))):null;
  };
  const dataRows=(store,maxItems=10000,{allowFiltered=false}={})=>{
    const list=readCompleteStoreRows(store,{maxItems});
    if (list.complete) return list.items;
    // Local dialog stores may skip loading or retain totalCount after deletions.
    if (!store || store.isLoading?.() || store.isBufferedStore || store.getRemoteFilter?.() || store.getProxy?.()?.enablePaging) return null;
    const records=store.getRange?.();
    return Array.isArray(records) && records.length===store.getCount?.() && records.length<=maxItems
      && (allowFiltered || (store.getData?.().getSource?.()?.items?.length??records.length)===records.length)
      ?records:null;
  };
  const diagram=active===workflow && model instanceof app.ModelForm?model.FDiagram:null;
  const graph=diagram?.FmxGraph;
  const graphRoot=graph?.container;
  const onGraph=visible(graphRoot) && tag(graphRoot)===prefix+';ModelForm;cmpDiagram';
  const viewsTid=prefix+';ViewsForm';
  const root=dom(model?.FView);
  const isViews=model?.constructor?.name==='ViewsForm' && visible(root) && tag(root)===viewsTid;
  const target=prepare.tableTarget;
  let nodeContext=active;
  while (nodeContext && nodeContext!==workflow && nodeContext.ParentNode!==workflow) nodeContext=nodeContext.ParentNode;
  const inViews=target && isViews
    && model.FModelNode===target.node.data && nodeContext?.FGuid===target.node.FGuid
    && nodeContext.FModelNode===target.node.data;
  const inventory=Object.entries(model?.FViewDescList??{});
  const activeBase=isViews && model.FViewDescList?.[model.FActiveViewGuid]?.BaseView;
  const tableRoot=activeBase?.constructor?.name==='BrowseView'?dom(activeBase.FView):null;
  const tableOverlays=options=>{
    const overlay=classifyOverlays(options);
    if (!overlay.blockingMasks.includes(tableRoot)
      || !root.contains(tableRoot) || !tableRoot.matches?.('.bg-mask-message:not(.x-mask):not(.x-mask-msg)')) return overlay;
    const blockingMasks=overlay.blockingMasks.filter(el=>el!==tableRoot);
    return {...overlay,blockingMasks,
      hasBlockingOverlay:Boolean(overlay.foreignDialogs.length || overlay.menus.length || blockingMasks.length)};
  };
  const clear=()=>!tableOverlays().hasBlockingOverlay;
  const scenarioBreadcrumb=()=>{
    if (!isViews || active===workflow || !clear()) return null;
    const tid=task.workflowRef.navigation_path?.at(-1)?.tid;
    const el=tid?one(exact(tid)):null;
    return native(el)?._node?.data?.node===workflow?hitPoint(el):null;
  };
  if (step==='stable_graph') return onGraph && clear();
  if (step==='target') {
    if (!clear()) return null;
    if (!onGraph) {
      const backToGraph=()=>scenarioBreadcrumb()?{return_to_graph:true}:null;
      if (!isViews || nodeContext?.FGuid!==q.node_id || nodeContext.FModelNode!==model.FModelNode)
        return backToGraph();
      let current=inViews && target.outputTid.split(';').at(-1)===q.output_port?target:null;
      if (!current) {
        const form=workflow.FCustomForm;
        const wfDiag=form instanceof app.ModelForm?form.FDiagram:null;
        const node=wfDiag?.FNodes?.FCollection?.find(node=>node.FGuid===q.node_id && node.data===model.FModelNode);
        const tid=node && wfDiag.TestIdentifier?.GetId?.(node.FCell);
        if (!tid?.startsWith(prefix+';Graph;')) return backToGraph();
        const outputTid=tid+';'+q.output_port;
        const outputs=node.FPorts.flatMap(list=>list.FCollection).filter(candidate=>
          candidate.FType===1 && candidate.parent===node && candidate.FCell?.parent===node.FCell
          && wfDiag.TestIdentifier?.GetId?.(candidate.FCell)===outputTid);
        if (outputs.length!==1) return backToGraph();
        const [output]=outputs;
        if (q.output_port.startsWith('Output_Var-')) return {refusal:'VISUALIZER_VARIABLE_PORT'};
        if (q.output_port.startsWith('Output_DataTree-')) return {refusal:'VISUALIZER_TREE_PORT'};
        const socket=await output.data.Socket;
        if (node.FRunning || await node.data.Status!==4 || await socket?.Status!==3)
          return {refusal:'VISUALIZER_INACTIVE'};
        current={node,output,outputTid,socket,tid};
      }
      const port=current.output.FGuid;
      const panel=model.FPortList?.[port], portRoot=dom(panel?.Panel);
      if (panel?.Type!==0 || !root.contains(portRoot) || tag(portRoot)!==viewsTid+';cntPorts;'+port)
        return backToGraph();
      const activeCards=inventory.filter(([,card])=>card.Vendor?.constructor?.name==='BrowseViewVendor'
        && card.PortPanel===panel.Panel);
      if (!q.view_guid && activeCards.length>1) return {refusal:'VISUALIZER_CARD_REQUIRED'};
      const activeView=model.FActiveViewGuid;
      const card=model.FViewDescList?.[activeView];
      if (!activeView || q.view_guid && q.view_guid!==activeView
        || card?.Vendor?.constructor?.name!=='BrowseViewVendor' || card.PortPanel!==panel.Panel)
        return backToGraph();
      if (current!==target) {
        need(requireSession({allowNested:true}).model===model && clear(),'Table view changed');
        prepare.tableTarget=current;
      }
      return {port,view:activeView};
    }
    const node=one(diagram.FNodes.FCollection.filter(node=>node.FGuid===q.node_id),'Table node');
    const drawing=node && graph.view.getState(node.FCell)?.shape?.node;
    const tid=tag(drawing);
    if (!tid?.startsWith(prefix+';Graph;') || rt.inside(graphRoot,tid)!==drawing) return null;
    const outputTid=tid+';'+q.output_port;
    const output=one(node.FPorts.flatMap(list=>list.FCollection).filter(candidate=>
      candidate.FType===1 && candidate.parent===node && candidate.FCell?.parent===node.FCell &&
      (diagram.TestIdentifier?.GetId(candidate.FCell)===outputTid ||
        rt.inside(graphRoot,outputTid)===graph.view.getState(candidate.FCell)?.shape?.node
        && rt.inside(graphRoot,outputTid)!=null)
    ),'Table output');
    if (!output) return null;
    if (q.output_port.startsWith('Output_Var-')) return {refusal:'VISUALIZER_VARIABLE_PORT'};
    if (q.output_port.startsWith('Output_DataTree-')) return {refusal:'VISUALIZER_TREE_PORT'};
    const socket=await output.data.Socket;
    if (node.FRunning || await node.data.Status!==4 || await socket?.Status!==3)
      return {refusal:'VISUALIZER_INACTIVE'};
    need(requireSession().model===model && clear(),'Table graph changed');
    prepare.tableTarget={node,output,outputTid,socket,tid};
    return {port:output.FGuid};
  }
  const proof=prepare.tableProof;
  const entry=step==='remember'?arg:step==='recover' && task.verifyCleanupOnly?proof:null;
  const openBoundary=q.return_to_scenario===false && entry?.state?.data_ready===true
    && entry.result.status==='NOT_APPLIED' && entry.result.effect_possible===false
    && entry.result.error?.code==='VISUALIZER_PAGE_OUT_OF_RANGE'?entry.state:null;
  const remember=grid=>{
    prepare.tableProof={operation:task.operationId,signature:JSON.stringify(q),...arg,grid};
    return true;
  };
  if (step==='remember' && !openBoundary) {
    const {result}=arg;
    if (!clear() || (result.output.returned_to_scenario || result.status!=='SUCCEEDED') && !onGraph) return false;
    return remember();
  }
  if (step==='recover') {
    need(proof?.operation===task.operationId && proof.signature===JSON.stringify(q) && clear(),'Table proof unavailable');
    const result=proof.result;
    if (task.verifyCleanupOnly) {
      if (!openBoundary) {
        need(result.status==='NOT_APPLIED' && onGraph,'Table cleanup unconfirmed');
        return result;
      }
    } else {
      need(result.status==='SUCCEEDED','Table result unconfirmed');
      if (result.output.returned_to_scenario) {
        need(onGraph && target?.node.FGuid===q.node_id && target.output.FGuid===result.output.port_guid,
          'Table graph changed');
        return result;
      }
      ({port_guid:port,view_guid:view}=result.output);
    }
  }
  if (openBoundary) ({port,view}=openBoundary);
  const checkView=matches=>{
    if (openBoundary && step==='recover') need(matches,'Table cleanup unconfirmed');
    return matches;
  };
  if (step==='breadcrumb') return scenarioBreadcrumb();
  const {node,output,socket,tid}=target??{};
  need(port && output?.FGuid===port && output.parent===node && output.FCell?.parent===node.FCell
    && node.FPorts.some(list=>list.FCollection.includes(output))
    && !node.FRunning && await node.data.Status===4
    && await output.data.Socket===socket && await socket.Status===3
    && requireSession({allowNested:true}).model===model,'Table port changed');
  if (step==='select_node' || step==='launch') {
    if (!onGraph || !clear()) return null;
    const selected=graph.getSelectionCells();
    const isSelected=selected.length===1 && selected[0]===node.FCell;
    const drawing=graph.view.getState(node.FCell)?.shape?.node;
    const launch=rt.inside(graphRoot,tid+';Visualizers');
    const graphPoint=el=>{
      const direct=hitPoint(el);
      if (direct || !visible(el)) return direct;
      const rect=el.getBoundingClientRect(), box=graphRoot.getBoundingClientRect();
      const x=rect.x+rect.width/2, y=rect.y+rect.height/2;
      if (!graphRoot.contains(document.elementFromPoint(x,y))) return null;
      const cell=graph.getCellAt?.(x-box.x+graphRoot.scrollLeft,y-box.y+graphRoot.scrollTop);
      return (el===drawing?cell===node.FCell:cell?.parent===node.FCell
        && diagram.TestIdentifier?.GetId(cell)===tag(el))?{x,y}:null;
    };
    if (step==='launch') return isSelected?graphPoint(launch):null;
    if (isSelected && graphPoint(launch)) return {point:null};
    const select=graphPoint(drawing);
    return select?(isSelected?{hover:select,point:select}:{point:select}):null;
  }

  if (!checkView(inViews)) return null;
  const panel=model.FPortList?.[port], portRoot=dom(panel?.Panel);
  if (!checkView(panel?.Type===0 && root.contains(portRoot) && tag(portRoot)===viewsTid+';cntPorts;'+port)) return null;
  const cards=inventory.filter(([,card])=>card.PortPanel===panel.Panel && card.Vendor?.constructor?.name==='BrowseViewVendor');
  const card=cards.find(([id])=>id===view)?.[1];
  if (['inventory','vendor','add_card','new_card','card','source'].includes(step)) {
    if (!clear() || model.FActiveViewGuid) return null;
    if (step==='source') {
      if (q.action==='read') return {};
      const proxies=[];
      try {
        const out=await output.data.get_Output(); proxies.push(out);
        const source=await out.QueryInterface(bg.IBGDataSource); proxies.push(source);
        need(out.$S===output.data.$S && source.$S===output.data.$S,'Table source connection changed');
        const columns=await source.get_Columns(); proxies.push(columns);
        const count=await columns.get_Count(), fields=[];
        need(Number.isSafeInteger(count) && count>=0 && count<=10000,'Table fields unavailable');
        for (let i=0;i<count;i++) {
          const field=await columns.getItem(i);
          try { fields.push({name:await field.get_Name(),data_type:await field.get_DataType()}); }
          finally { await field.dispose(); }
        }
        need(requireSession({allowNested:true}).model===model && clear(),'Table view changed');
        return filterSurface.validate(task,fields,fields);
      } finally {
        for (const proxy of proxies.reverse()) await proxy.dispose();
      }
    }
    if (step==='inventory') return model.FCardsContextMenu && visible(dom(model.Items?.pnlVendors))
      ?{all:inventory.map(([id])=>id),matches:cards.map(([id])=>id)}:null;
    if (step==='vendor') return hitPoint(rt.inside(root,
      viewsTid+';colVendors_Визуализаторы>Табличное_представление>Таблица;TreeText'));
    if (step==='card') {
      const el=dom(card?.ViewerCard?.FView);
      return portRoot.contains(el) && /;ViewerCard(?:-\d+)?$/.test(tag(el))?hitPoint(el,{double:true}):null;
    }
    const added=inventory.filter(([id])=>!arg.includes(id));
    need(arg.every(id=>Object.hasOwn(model.FViewDescList,id)),'Table inventory changed');
    if (step==='new_card') {
      if (!added.length) return null;
      need(added.length===1 && cards.some(([id])=>id===added[0][0]),'Unexpected new visualizer');
      return added[0][0];
    }
    const selected=model.Items?.pnlVendors?.getSelectionModel().getSelection();
    if (added.length || selected?.length!==1 || selected[0].data.text!=='Таблица' || !selected[0].data.vendor) return null;
    return hitPoint(one(all('[data-tid]',portRoot).filter(el=>/;ViewerAddCard(?:-\d+)?$/.test(tag(el)))));
  }

  const base=card?.BaseView;
  if (!checkView(model.FActiveViewGuid===view && base?.constructor?.name==='BrowseView' && base.FStatus===4
    && root.contains(tableRoot) && visible(tableRoot) && /;BrowseView(?:-\d+)?$/.test(tag(tableRoot)))) return null;
  const controller=base.FBrowseViewSortingController;
  const store=base.FBrowseViewDataSourceController?.FDataStore, proxy=base.FBrowseViewDataProxyController;
  const grid=base.Items?.grdData;
  const columns=[grid?.lockedGrid,grid?.normalGrid].flatMap(part=>part?.headerCt?.getGridColumns?.()??[])
    .filter(col=>!col.isHidden?.() && !col.hidden && col.dataIndex &&
      !['colRowNumberer','colRecNumber'].includes(col.itemId??col.getItemId?.()));
  const names=base.FBrowseViewColumnsController?.FColumnNames;
  const visibleColumns=columns.filter(col=>names?.includes(col.dataIndex));
  const dataReady=proxy?.FViewDataInvalid===false && proxy.FRequiredPrepareViewData===false;
  const paging=()=>{
    if (!clear() || !Array.isArray(names) || store?.isLoading?.()!==false) return null;
    const page_size=proxy?.FPageSize;
    if (!Number.isSafeInteger(page_size) || page_size<1) return null;
    const navigation=(page,pageCount)=>{
      const navigator_visible=pageCount>1 && visible(end(tableRoot,'tbrPaging'));
      const can_prev=navigator_visible && page>1, can_next=navigator_visible && page<pageCount;
      return {navigator_visible,can_first:can_prev,can_prev,can_next,can_last:can_next};
    };
    if (proxy.FViewDataInvalid===true)
      return {page:1,page_count:1,page_size,row_count:0,row_offset:0,...navigation(1,1)};
    if (!dataReady) return null;
    const {FTotalRowCount:row_count,FPageIndex:index}=proxy;
    if (![row_count,index].every(n=>Number.isSafeInteger(n)&&n>=0)) return null;
    const row_offset=index*page_size, page_count=Math.max(1,Math.ceil(row_count/page_size));
    if (index>=page_count || store.totalCount!==Math.min(page_size,Math.max(0,row_count-row_offset))) return null;
    return {page:index+1,page_count,page_size,row_count,row_offset,...navigation(index+1,page_count)};
  };
  const columnType=name=>base.ViewColumnsStore?.findRecord?.('Name',name,0,false,true,true)?.data?.DataType;
  const keys=(rows)=>rows?.map(({data:{Name,SortDirection,CaseSensitive,DataType}})=>({
    column:Name,direction:SortDirection===1?'desc':'asc',
    case_sensitive:Boolean(CaseSensitive) &&
      ([5,6].includes(DataType || columnType(Name)) || !DataType && !names?.includes(Name)),
  }));
  const sorting=()=>{
    const rows=dataRows(controller?.FSortingStore,9);
    if (!rows || typeof controller.FLocaleAware!=='boolean' || typeof controller.FBufferWhole!=='boolean') return null;
    return {keys:keys(rows),locale_aware:controller.FLocaleAware,buffer_whole:controller.FBufferWhole};
  };
  const actualPage=paging();
  if (openBoundary) {
    const matches=grid && dataReady && actualPage?.page===openBoundary.page && actualPage.page_count===openBoundary.page_count;
    if (step==='remember') return Boolean(matches && remember(grid));
    need(matches && proof.grid===grid,'Table cleanup unconfirmed');
    return proof.result;
  }
  const actualSort=sorting();
  if (step==='grid') return actualPage && actualSort?{...actualPage,data_ready:dataReady,sort:actualSort}:null;
  if (step==='sort_applied') return Boolean(actualPage && JSON.stringify(actualSort)===JSON.stringify(arg));
  if (step==='preflight') {
    if (q.search?.scope==='in_column' && !q.search.column) return {refusal:'TABLE_SEARCH_COLUMN_REQUIRED'};
    if (q.search?.column && !visibleColumns.some(col=>col.dataIndex===q.search.column))
      return {refusal:'VISUALIZER_FIELD_UNAVAILABLE'};
    return {};
  }
  if (step==='open_sort' || step==='open_filter') {
    return clear()?button(tableRoot,step==='open_sort'?'btnDataGridSort':'btnDataGridFilter'):null;
  }
  const dialogs=classifyOverlays().dialogs;
  const dialog=name=>{
    const tid=new RegExp('(?:^|;)ModalWindow_'+name+'(?:-\\d+)?$');
    return one(dialogs.filter(el=>tid.test(tag(el)??'')),name);
  };
  const sortDialog=dialog('BrowseSorting');
  const filterDialog=dialog('BrowseFilter');
  const nav={rt,task,step,arg,base,tableRoot,tableOverlays,filterDialog,dialog,button,component,end,point,dataRows,groupsMatch};
  if (step==='cleanup') {
    if (sortDialog && dialogs.length===1) return button(sortDialog,'btnCancel')&&{point:button(sortDialog,'btnCancel')};
    const close=filterSurface.cleanup(nav);
    if (close) return close;
    if (q.search) return filterSurface.search({...nav,step:'search_cleanup'});
    return clear()?{}:null;
  }
  if (sortDialog) {
    const overlay=tableOverlays({ownedWizard:sortDialog,expectedModal:sortDialog});
    if (overlay.hasBlockingOverlay || !controller?.FBrowseSortingModal) return null;
    const draftGrid=component(sortDialog,'grdSorting');
    const rows=dataRows(draftGrid?.getStore?.(),9);
    if (!rows) return null;
    const box=(key)=>key==='locale_aware'?'chkLocaleAware':'chkBufferWhole';
    const draft={keys:keys(rows),locale_aware:component(sortDialog,box('locale_aware'))?.getValue?.(),
      buffer_whole:component(sortDialog,box('buffer_whole'))?.getValue?.()};
    if (step==='sort_draft') return draft;
    if (step==='sort_matches') return JSON.stringify(draft)===JSON.stringify(arg);
    if (step==='apply_sort' || step==='cancel_sort') return button(sortDialog,step==='apply_sort'?'btnApply':'btnCancel');
    if (step==='sort_add') return button(sortDialog,'btnSortingAdd');
    if (step==='sort_flag') return point(sortDialog,box(arg)+';DisplayEl');
    if (step==='sort_select' || step==='validate_sort') {
      const fields=component(sortDialog,'grdFields');
      // Studio hides fields that already appear in the draft.
      const records=dataRows(fields?.getStore?.(),10000,{allowFiltered:true});
      if (!records) return null;
      const found=records.find(r=>r.data.Name===arg);
      if (step==='validate_sort') {
        const fields=rows.flatMap(({data:d})=>{
          const type=columnType(d.Name) || (names.includes(d.Name)?d.DataType:0);
          return type?[{name:d.Name,data_type:type}]:[];
        });
        fields.push(...records.map(({data:d})=>({name:d.Name,data_type:d.DataType})));
        return filterSurface.validate(task,fields,fields);
      }
      if (!found) return null;
      fields.getSelectionModel().select(found);
      return fields.getSelectionModel().getSelection()[0]===found;
    }
    const row=rows.find(record=>record.data.Name===arg);
    if (step==='sort_row') return row?keys([row])[0]:null;
    const column={sort_delete:'colActionDelete',sort_direction:'colSortDirection',sort_case:'colCaseSensitive'}[step];
    const rowEl=row&&draftGrid.getView().getNode(row);
    const cell=column && rowEl && one(all('td[data-columnid="'+column+'"]',rowEl));
    return cell?hitPoint(one(all('.x-action-col-icon',cell))):null;
  }
  if (filterDialog || dialog('ValueListEditor') || dialog('BetweenValuesEditor')) return filterSurface.edit(nav);
  if (step.startsWith('search_')) return filterSurface.search(nav);
  if (!actualPage) return null;
  if (step==='change_page') {
    const pager=base.FBrowseViewPagingPanel;
    need(arg<=actualPage.page_count && pager?.Owner===base && typeof pager.SetPageIndex==='function','Paging unavailable');
    target.pageLoad={store,count:store.loadCount,first:store.getAt(0)};
    const action=q.page_action;
    const relative={first:1,prev:actualPage.page-1,next:actualPage.page+1,last:actualPage.page_count}[action];
    if (arg===relative) {
      const id={first:'btnFirstPage',prev:'btnPrevPage',next:'btnNextPage',last:'btnLastPage'}[action];
      const p=button(end(tableRoot,'tbrPaging'),id);
      if (p) return {point:p};
    }
    pager.SetPageIndex(arg-1);
    return {};
  }
  if (step==='page_ready') {
    const before=target.pageLoad;
    return actualPage.page===arg && (store!==before.store || store.loadCount>before.count
      || store.getAt(0)!==before.first || store.totalCount===0);
  }
  if (step!=='snapshot' && step!=='recover') return null;
  if (!actualSort) return null;
  const value=(row,col)=>{
    const cell=row?.data?.[col];
    return cell?.IsNull || cell?.ValueText===undefined || cell.ValueText===null?null:String(cell.ValueText);
  };
  const state=step==='snapshot'?arg:proof.state;
  if (base.FBrowseViewFilterController?.GetEnable()!==state.filter.enabled) return null;
  const preview=visibleColumns.slice(0,q.max_columns);
  const pageRows=dataReady?store.totalCount:0;
  const rowLength=Math.min(q.max_rows,pageRows);
  const records=Array.from({length:rowLength},(_,i)=>store.getAt(i));
  if (records.some((row,i)=>!row?.data || row.data.$RowIndex!==i+(records[0]?.data?.$RowIndex===0?0:actualPage.row_offset))) return null;
  const [index,col]=base.FBrowseViewDataGrid?.FCurrentSelectedCell??[];
  const row=index>=0 && index<pageRows?store.getAt(index):null;
  const selected_cell=row?.data && names.includes(col)
    ?{row_index:index,column:col,value:value(row,col),value_truncated:false}:null;
  if (state.search?.matched && !selected_cell) return null;
  const table={
    columns:preview.map(c=>({name:c.dataIndex,label:c.text??c.dataIndex})),
    rows:records.map(row=>preview.map(c=>value(row,c.dataIndex))),
    column_count:visibleColumns.length,row_count:actualPage.row_count,
    rows_truncated:rowLength<pageRows,columns_truncated:preview.length<visibleColumns.length,
  };
  const selected=state.search && !state.search.matched?null:selected_cell;
  const result={data_ready:dataReady,fields:state.filter.fields,paging:actualPage,sort:actualSort,table,selected_cell:selected,
    filter:{enabled:state.filter.enabled,condition_count:state.filter.groups.flat().length,groups:state.filter.groups},
    ...(state.search?{search:{...state.search,selected_cell:selected}}:{})};
  if (step==='recover') {
    const original=proof.result.output;
    need(dataReady===original.data_ready && JSON.stringify(actualPage)===JSON.stringify(original.paging)
      && JSON.stringify(actualSort)===JSON.stringify(original.sort)
      && base.FBrowseViewFilterController.GetEnable()===original.filter.enabled
      && JSON.stringify(table.rows.slice(0,original.table.rows.length).map(row=>row.slice(0,original.table.columns.length)))
        ===JSON.stringify(original.table.rows),'Table observation changed');
    return proof.result;
  }
  return result;
}

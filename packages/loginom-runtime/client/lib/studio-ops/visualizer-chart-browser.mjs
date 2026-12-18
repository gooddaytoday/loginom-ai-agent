// Serialized with shared-browser.mjs into the prepared Studio document.
export async function chartSurface(rt,{task,step,arg,port,view,modal},renderSeries,makeControls,inspectUi) {
  const {need,visible,all,exact,one,native,hitPoint,requireSession,classifyOverlays,readCompleteStoreRows}=rt;
  const q=task.parameters;
  let session;
  try {
    session=requireSession({allowNested:true});
  } catch (error) {
    if (step==='on_graph') return false;
    throw error;
  }
  const {prepare,workflow,active,app,model,prefix}=session;
  const viewsTid=prefix+';ViewsForm';
  const tag=el=>el?.getAttribute('data-tid');
  const ending=(root,suffix)=>one(all('[data-tid]',root).filter(el=>tag(el).endsWith(';'+suffix)),suffix);
  const component=(root,suffix)=>native(ending(root,suffix));
  const button=(root,suffix)=>{
    const el=ending(root,suffix), cmp=native(el);
    return cmp && !cmp.disabled && !cmp.isDisabled?.()?rt.control(root,tag(el)):null;
  };
  const linkProps={y:'YDataColumnName',y_max:'YHighDataColumnName',
    color_field:'YColorDataColumnName',size_field:'BubbleDataColumnName'};
  const mapped=(number,values)=>{need(values[number]!==undefined,'Unknown Chart enum');return values[number];};
  const makeField=(name,label,type)=>{
    const data_type=mapped(type,[null,'dtBoolean','dtDateTime','dtFloat','dtInteger','dtString','dtVariant']);
    const can_y=[2,3,4].includes(type);
    return {name,label:label||name,data_type,can_x:can_y,can_y,can_labels:type!==6};
  };
  const diagram=active===workflow && model instanceof app.ModelForm?model.FDiagram:null;
  const graph=diagram?.FmxGraph;
  const graphRoot=graph?.container;
  const onGraph=visible(graphRoot) && tag(graphRoot)===prefix+';ModelForm;cmpDiagram';
  const target=prepare.chartTarget?.operation===task.operationId?prepare.chartTarget:null;
  const clear=()=>!classifyOverlays().hasBlockingOverlay;

  async function bindPort() {
    if (!onGraph) return null;
    const node=one(diagram.FNodes.FCollection.filter(node=>node.FGuid===q.node_id),'Chart node');
    if (!node) return null;
    const drawing=graph.view.getState(node.FCell)?.shape?.node;
    const tid=tag(drawing);
    if (!tid?.startsWith(prefix+';Graph;') || rt.inside(graphRoot,tid)!==drawing) return null;
    const outputTid=tid+';'+q.output_port;
    const output=one(node.FPorts.flatMap(list=>list.FCollection).filter(candidate=>
      candidate.FType===1 && candidate.parent===node && candidate.FCell?.parent===node.FCell &&
      (diagram.TestIdentifier?.GetId(candidate.FCell)===outputTid ||
        rt.inside(graphRoot,outputTid)===graph.view.getState(candidate.FCell)?.shape?.node
        && rt.inside(graphRoot,outputTid)!=null)
    ),'Chart output');
    if (!output) return null;
    if (q.output_port.startsWith('Output_Var-')) return {refusal:'VISUALIZER_VARIABLE_PORT'};
    if (q.output_port.startsWith('Output_DataTree-')) return {refusal:'VISUALIZER_TREE_PORT'};
    const socket=await output.data.Socket;
    if (node.FRunning || await node.data.Status!==4 || await socket?.Status!==3)
      return {refusal:'VISUALIZER_INACTIVE'};
    need(requireSession().model===model && clear(),'Chart graph changed');
    return {operation:task.operationId,node,output,socket,tid};
  }
  async function checkPort() {
    const {node,output,socket}=target??{};
    need(output?.FGuid===port && output.parent===node && output.FCell?.parent===node.FCell
      && node.FPorts.some(list=>list.FCollection.includes(output))
      && !node.FRunning && await node.data.Status===4
      && await output.data.Socket===socket && await socket.Status===3
      && requireSession({allowNested:true}).model===model,'Chart port changed');
  }
  async function readSource() {
    const data=target.output.data;
    const proxies=[];
    const retain=proxy=>(proxies.push(proxy),proxy);
    try {
      const output=retain(await data.get_Output());
      const source=retain(await output.QueryInterface(bg.IBGDataSource));
      need(output.$S===data.$S && source.$S===data.$S,'Chart source changed');
      const rowCount=await source.get_RowCount();
      need(Number.isSafeInteger(rowCount) && rowCount>=0,'Chart row count unavailable');
      const fields=[];
      if (q.action==='configure' && q.create_if_missing) {
        const columns=retain(await source.get_Columns());
        const count=await columns.get_Count();
        need(Number.isInteger(count) && count>=0 && count<=10000,'Chart source columns unavailable');
        for (let i=0;i<count;i++) {
          const col=await columns.getItem(i);
          try {
            const type=await col.get_DataType();
            fields.push(makeField(await col.get_Name(),await col.get_DisplayName(),type));
          } finally { await col.dispose(); }
        }
      }
      await checkPort();
      return {fields,rowCount};
    } finally {
      let released=true;
      for (const proxy of proxies.reverse()) {
        try { await proxy.dispose(); } catch { released=false; }
      }
      need(released,'Chart source release failed');
    }
  }

  if (step==='on_graph') return onGraph;
  if (step==='stable_graph') return onGraph&&clear();
  if (step==='target') {
    const bound=await bindPort();
    if (!bound || bound.refusal) return bound;
    prepare.chartTarget=bound;
    return {guid:bound.output.FGuid};
  }
  const proof=prepare.chartProof;
  const signature=JSON.stringify(q);
  if (step==='recover') {
    need(proof?.operation===task.operationId && proof.signature===signature && clear(),'Chart proof unavailable');
    const result=proof.result;
    if (task.verifyCleanupOnly) {
      need(result.status==='NOT_APPLIED' && onGraph,'Chart cleanup unconfirmed');
      return result;
    }
    need(result.status==='SUCCEEDED','Chart result unconfirmed');
    if (result.output.returned_to_scenario) {
      const bound=await bindPort();
      need(bound?.output===target?.output && bound?.output?.FGuid===result.output.port_guid,'Chart proof port changed');
      return result;
    }
    port=result.output.port_guid;
    view=result.output.view_guid;
  }
  if (step==='remember' && arg.status==='NOT_APPLIED') {
    if (onGraph && clear()) prepare.chartProof={operation:task.operationId,signature,result:arg};
    return true;
  }
  if (step==='source' || step==='launch' || step==='select_node') {
    if (!onGraph || !clear()) return null;
    await checkPort();
    if (step==='source') return readSource();
    const {node,tid}=target;
    const launch=rt.inside(graphRoot,tid+';Visualizers');
    const selected=graph.getSelectionCells();
    const isSelected=selected.length===1 && selected[0]===node.FCell;
    const drawing=graph.view.getState(node.FCell)?.shape?.node;
    const point=el=>{
      const direct=hitPoint(el);
      if (direct || !visible(el)) return direct;
      const rect=el.getBoundingClientRect(), x=rect.x+rect.width/2, y=rect.y+rect.height/2;
      const hit=document.elementFromPoint(x,y), box=graphRoot.getBoundingClientRect();
      if (!graphRoot.contains(hit) || hit?.closest?.('button,a,input,[role="button"],[role="menuitem"]')) return null;
      const cell=graph.getCellAt?.(x-box.x+graphRoot.scrollLeft,y-box.y+graphRoot.scrollTop);
      const owned=el===drawing?cell===node.FCell:cell?.parent===node.FCell
        && diagram.TestIdentifier?.GetId(cell)===tag(el);
      return owned?{x,y}:null;
    };
    if (step==='launch') return isSelected?point(launch):null;
    if (isSelected && point(launch)) return {point:null};
    const select=point(drawing);
    return select?(isSelected?{hover:select,point:select}:{point:select}):null;
  }

  let nodeContext=active;
  while (nodeContext && nodeContext!==workflow && nodeContext.ParentNode!==workflow)
    nodeContext=nodeContext.ParentNode;
  const root=model?.FView?.el?.dom;
  if (model?.constructor?.name!=='ViewsForm' || !visible(root) || tag(root)!==viewsTid
    || nodeContext?.FGuid!==q.node_id || nodeContext.FModelNode!==target.node.data
    || model.FModelNode!==target.node.data) return null;
  if (step==='breadcrumb') {
    if (!clear()) return null;
    const tid=task.workflowRef.navigation_path?.at(-1)?.tid;
    const el=tid?one(exact(tid)):null;
    return native(el)?._node?.data?.node===workflow?hitPoint(el):null;
  }

  if (step!=='cancel' && step!=='editor_present' && step!=='editor_closed') await checkPort();
  const panel=model.FPortList?.[port];
  const portRoot=panel?.Panel?.el?.dom;
  if (panel?.Type!==0 || !root.contains(portRoot) || tag(portRoot)!==viewsTid+';cntPorts;'+port) return null;
  const inventory=Object.entries(model.FViewDescList??{});
  const cards=inventory.filter(([,card])=>card.PortPanel===panel.Panel
    && card.Vendor?.constructor?.name==='ChartViewVendor');
  const card=cards.find(([id])=>id===view)?.[1];
  if (['inventory','vendor','add_card','new_card','card'].includes(step)) {
    if (!clear() || model.FActiveViewGuid) return null;
    if (step==='inventory') return model.FCardsContextMenu && visible(model.Items?.pnlVendors?.el?.dom)
      ?{all:inventory.map(([id])=>id),matches:cards.map(([id])=>id)}:null;
    if (step==='vendor') return hitPoint(rt.inside(root,
      viewsTid+';colVendors_Визуализаторы>Табличное_представление>Диаграмма;TreeText'));
    if (step==='card') {
      const el=card?.ViewerCard?.FView?.el?.dom;
      return portRoot.contains(el) && /;ViewerCard(?:-\d+)?$/.test(tag(el))?hitPoint(el,{double:true}):null;
    }
    const added=inventory.filter(([id])=>!arg.includes(id));
    need(arg.every(id=>Object.hasOwn(model.FViewDescList,id)),'Chart inventory changed');
    if (step==='new_card') {
      if (!added.length) return null;
      need(added.length===1 && cards.some(([id])=>id===added[0][0]),
        'Unexpected new visualizer');
      return added[0][0];
    }
    const selected=model.Items?.pnlVendors?.getSelectionModel().getSelection();
    if (added.length || selected?.length!==1 || selected[0].data.text!=='Диаграмма' || !selected[0].data.vendor) return null;
    return hitPoint(one(all('[data-tid]',portRoot).filter(el=>/;ViewerAddCard(?:-\d+)?$/.test(tag(el)))));
  }

  const base=card?.BaseView, chartRoot=base?.FView?.el?.dom;
  if (model.FActiveViewGuid!==view || base?.constructor?.name!=='ChartView' || base.FStatus!==4
    || !root.contains(chartRoot) || !visible(chartRoot) || !/;ChartView(?:-\d+)?$/.test(tag(chartRoot))) return null;
  const horizontal=base.FParametres?.Data?.Inverted;
  const ui=(name,value)=>inspectUi(rt,name,value,{
    base,chartRoot,component,ending,button,
    records:name==='legend'?readSeriesStore(base.FSeries.Store)?.filter(record=>!record.data.Deleted):undefined,
  });
  if (step==='chart') {
    if (!clear() || typeof horizontal!=='boolean' || typeof arg==='boolean' && arg!==horizontal) return null;
    const columns=readCompleteStoreRows(base.FColumnsStore,{maxItems:10000});
    need(columns.complete,'Chart store is incomplete');
    const fields=columns.items.map(({data:r})=>makeField(r.Name,r.DisplayName,r.DataType));
    const series=readSeriesStore(base.FSeries.Store);
    return series?{horizontal,fields,
      seriesVisibility:series.filter(record=>!record.data.Deleted).map(record=>record.data.Visible!==false),
      fields_panel:ui('fields_state'),
    }:null;
  }
  if (step==='remember') {
    need(clear(),'Chart is obscured');
    prepare.chartProof={operation:task.operationId,signature,...arg,base};
    return true;
  }
  if (step==='recover') {
    need(clear() && proof.base===base
      && JSON.stringify(renderChart(proof.observation))===JSON.stringify(proof.series)
      && JSON.stringify(ui('viewport_state'))===JSON.stringify(proof.viewport)
      && JSON.stringify(ui('fields_state'))===JSON.stringify(proof.fields_panel),'Chart proof changed');
    return proof.result;
  }
  if (step==='recover_settings') {
    need(clear() && proof?.base===base && proof.signature===signature
      && Object.entries(arg).every(([key,value])=>JSON.stringify(value)===JSON.stringify(proof.observation[key])),
    'Chart settings changed');
    return proof.result;
  }
  if (step==='render') return clear()?renderChart(arg):null;
  if (step.startsWith('viewport_') || step.startsWith('field') || ['toolbar','drag_mode','legend','gesture'].includes(step))
    return clear()?ui(step,arg):null;
  if (step==='invert' || step==='open_editor') {
    if (!clear()) return null;
    const editorButton={axes:'btnAxesOptions',series:'btnSeriesOptions',options:'btnChartOptions'};
    return hitPoint(button(chartRoot,step==='invert'?'btnInvert':editorButton[arg]));
  }

  const title={axes:'AxesEditor',series:'SeriesEditor',options:'ParametresEditor'}[modal];
  const modalObject=base['F'+title];
  const dialog=one(classifyOverlays().dialogs.filter(el=>tag(el)?.endsWith('ModalWindow_'+title)),title);
  const nativeDialog=modalObject?.View?.el?.dom??modalObject?.FView?.el?.dom;
  const content=modalObject?.FModalWindowContent;
  const owned=dialog && (modal==='options'?tag(dialog)===tag(chartRoot)+';ModalWindow_'+title:
    modalObject && (!visible(nativeDialog) || nativeDialog===dialog
      || nativeDialog.contains(dialog) || dialog.contains(nativeDialog)));
  if (step==='editor_present') return Boolean(owned);
  if (step==='editor_closed') return !dialog && clear();
  if (!owned) return null;
  const overlay=classifyOverlays({ownedWizard:dialog,expectedModal:dialog});
  // ExtJS masks disabled options inside the series editor after a row is marked for deletion.
  const blockingMask=overlay.blockingMasks.some(mask=>
    !(modal==='series' && dialog.contains(mask) && mask.matches('.x-mask:not(.x-mask-msg)') && !rt.text(mask)));
  if (overlay.foreignDialogs.length || blockingMask) return null;
  const grid=modal==='series'?component(dialog,'grdSeries'):null;
  const add=()=>component(dialog,'btnAddSerie');

  if (step==='series_choice') {
    const menu=add()?.menu;
    const menuRoot=menu?.el?.dom;
    if (overlay.menus.some(el=>!menuRoot?.contains(el))) return null;
    if (!visible(menuRoot)) {
      const point=arg.reopen && hitPoint(button(dialog,'btnAddSerie'));
      return point?{...point,reopen:true}:null;
    }
    const items=menu.items.items.filter(item=>hitPoint(item.el?.dom));
    const named=items.filter(item=>item.text===arg.label || rt.text(item.el.dom)===arg.label);
    return hitPoint((named.length===1?named[0]:items[0])?.el.dom);
  }
  if (overlay.menus.length) return null;
  if (step==='editor_ready') {
    if (modal==='options') return Boolean(component(dialog,'ParametresEditor;edtChartTitle'));
    return Boolean(content && (modal==='axes'?component(dialog,'tabAxes'):grid));
  }
  if (step==='cancel' || step==='apply') return hitPoint(button(dialog,step==='apply'?'btnApply':'btnCancel'));
  if (step==='apply_enabled') {
    const apply=component(dialog,'btnApply');
    return {enabled:Boolean(apply && !apply.disabled && !apply.isDisabled?.())};
  }
  if (step==='set_link') {
    const combo=component(dialog,arg.suffix+';cbxColumn');
    need(combo,'Chart binding unavailable');
    if (arg.value) choose(combo,arg.value,'Name');
    const clear=!arg.value && combo.getValue()?hitPoint(button(dialog,arg.suffix+';btnDelete')):null;
    need(arg.value || !combo.getValue() || clear,'Chart clear control unavailable');
    return {clear};
  }
  if (step==='check_cleared') {
    const combo=component(dialog,arg+';cbxColumn');
    need(combo && !combo.getValue(),'Chart link did not clear');
    return true;
  }
  const controls=makeControls(task,rt,dialog,component,choose);
  if (step==='axis_state') return Object.fromEntries(['x','left','right'].map(name=>
    [name,controls.axisState(name,base.FParametresLinks)]));
  if (step==='axis_tab') {
    controls.axisTab(arg);
    return true;
  }
  if (step==='set_axis') return controls.setAxis(arg);
  if (step==='options_state') return controls.optionsState();
  if (step==='set_options') return controls.setOptions(arg);
  if (step==='set_series_style') {
    const record=grid.getSelectionModel().getSelection()[0];
    need(record,'Chart editor row unavailable');
    return controls.setSeries(arg,record);
  }

  const records=readSeriesStore(grid.getStore());
  if (!records) return null;
  const selection=grid.getSelectionModel();
  const select=index=>{
    need(records[index],'Chart editor row unavailable');
    selection.select(index);
    need(selection.getSelection()[0]===records[index],'Chart editor selection changed');
  };
  if (step==='editor_count') return records.length;
  if (step==='add_series') {
    const point=hitPoint(button(dialog,'btnAddSerie'));
    return point?{point,hasMenu:Boolean(add()?.menu)}:null;
  }
  if (step==='series_added') return records.length===arg+1;
  if (step==='move_series') {
    select(arg.index);
    const point=hitPoint(button(dialog,arg.delta<0?'btnMoveUp':'btnMoveDown'));
    if (point) prepare.chartMovedRow=records[arg.index];
    return point;
  }
  if (step==='verify_move') {
    need(records[arg.to]===prepare.chartMovedRow,'Chart editor permutation unconfirmed');
    delete prepare.chartMovedRow;
    return true;
  }
  if (step==='delete_series') {
    const record=records[arg];
    need(record && !record.data.Deleted,'Chart deletion target changed');
    const row=grid.getView().getNode(record);
    const point=hitPoint(row?.querySelector('td[data-columnid="colDeleted"] .x-grid-checkcolumn'));
    if (!point) grid.ensureVisible?.(record);
    return point;
  }
  if (step==='verify_delete') {
    need(records[arg]?.data.Deleted===true,'Chart removal not marked');
    return true;
  }
  if (step==='series_state') return records.map((record,index)=>{
    select(index);
    controls.seriesTab(0);
    const type=mapped(component(dialog,'cbxSerieType').getValue(),task.types);
    const name=component(dialog,'edtSerieTitle').getValue()??'';
    return {name,type,...bindings(record),...controls.seriesState(record)};
  });
  if (step==='set_title') {
    const title=component(dialog,'edtSerieTitle');
    if (title.getValue()!==arg) title.setValue(arg);
    need(title.getValue()===arg,'Chart title unconfirmed');
    return true;
  }
  need(step==='select_series','Unknown series step');
  select(arg.index);
  controls.seriesTab(0);
  choose(component(dialog,'cbxSerieType'),task.types.indexOf(arg.type),'Value');
  return {y_max:task.extras.y_max.includes(arg.type),size_field:task.extras.size_field.includes(arg.type)};

  function choose(combo,value,property) {
    need(combo,'Chart combo unavailable');
    if (combo.getValue()===value) return;
    const record=one(combo.getStore().getRange().filter(row=>row.data[property]===value),'Chart combo item');
    need(record && !combo.disabled && !combo.isDisabled?.(),'Chart combo item unavailable');
    combo.setValue(value);
    combo.fireEvent('select',combo,record);
    need(combo.getValue()===value,'Chart combo value unconfirmed');
  }
  function bindings(record) {
    const links=record.data.SerieLinks;
    need(links,'Chart links unavailable');
    return Object.fromEntries(Object.entries(linkProps).map(([key,prop])=>[key,links[prop]||'']));
  }
  function readSeriesStore(store) {
    if (store?.isLoading?.() || store?.isLoaded?.()===false) return null;
    // ExtJS can retain totalCount from before deletion in these local series stores.
    const items=store?.getData?.()?.items;
    need(Array.isArray(items) && items.length===store.getCount() && items.length<=10000
      && !store.isFiltered?.() && !store.getRemoteFilter?.() && !store.isBufferedStore
      && !store.getProxy?.()?.enablePaging,'Chart series store is incomplete');
    return [...items];
  }
  function renderChart({x,rows,rowCount,horizontal}) {
    const records=readSeriesStore(base.FSeries.Store);
    if (!records) return null;
    const store=records.filter(record=>!record.data.Deleted);
    if (store.length!==rows.length || base.FParametres.Data.Inverted!==horizontal
      || (base.FParametresLinks.XDataColumnName||'')!==x.column
      || (base.FParametresLinks.LabelsColumnName||'')!==x.labels_column) return null;
    if (rows.some((row,i)=>Object.entries(bindings(store[i])).some(([key,value])=>row[key]!==value)))
      return null;
    return renderSeries({chart:base.FChart,chartRoot,store,visible,extras:task.extras,x,rows,rowCount,horizontal});
  }
}

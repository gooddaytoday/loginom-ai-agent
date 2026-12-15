// Serialized with shared-browser.mjs into the prepared Studio document.
export async function chartSurface(rt,{task,step,arg,port,view,modal}) {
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
  if (step!=='breadcrumb' && step!=='cancel' && step!=='editor_present' && step!=='editor_closed')
    await checkPort();
  if (step==='source') return readSource();
  if (step==='launch' || step==='select_node') {
    need(onGraph && clear(),'Chart graph unavailable');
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
  if (step==='chart') {
    if (!clear() || typeof horizontal!=='boolean' || typeof arg==='boolean' && arg!==horizontal) return null;
    const columns=readCompleteStoreRows(base.FGridColumnsController.GridColumnsStore,{maxItems:10000});
    need(columns.complete,'Chart store is incomplete');
    const fields=columns.items.map(({data:r})=>makeField(r.Name,r.DisplayName,r.DataType));
    return {horizontal,fields};
  }
  if (step==='remember') {
    need(clear(),'Chart is obscured');
    prepare.chartProof={operation:task.operationId,signature,...arg,base};
    return true;
  }
  if (step==='recover') {
    need(clear() && proof.base===base
      && JSON.stringify(renderChart(proof.observation))===JSON.stringify(proof.result.output.series),'Chart proof changed');
    return proof.result;
  }
  if (step==='render') return clear()?renderChart(arg):null;
  if (step==='invert' || step==='open_editor') {
    if (!clear()) return null;
    return hitPoint(button(chartRoot,step==='invert'?'btnInvert':arg==='axes'?'btnAxesOptions':'btnSeriesOptions'));
  }

  const title=modal==='axes'?'AxesEditor':'SeriesEditor';
  const modalObject=modal==='axes'?base.FAxesEditor:base.FSeriesEditor;
  const dialog=one(classifyOverlays().dialogs.filter(el=>tag(el)?.endsWith('ModalWindow_'+title)),title);
  const nativeDialog=modalObject?.View?.el?.dom??modalObject?.FView?.el?.dom;
  const content=modalObject?.FModalWindowContent;
  const owned=dialog && modalObject && (!visible(nativeDialog) || nativeDialog===dialog
    || nativeDialog.contains(dialog) || dialog.contains(nativeDialog));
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
  if (step==='editor_ready') return Boolean(content && (modal==='axes'?component(dialog,'cbxAxisType'):grid));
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
  if (modal==='axes') {
    const scale=component(dialog,'cbxAxisType');
    if (step==='axis_state') return {
      column:base.FParametresLinks.XDataColumnName||'',labels_column:base.FParametresLinks.LabelsColumnName||'',
      scale:mapped(scale.getValue(),task.scales),
    };
    need(step==='set_scale','Unknown axis step');
    choose(scale,task.scales.indexOf(arg),'Value');
    return true;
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
  if (step==='add_series') return hitPoint(button(dialog,'btnAddSerie'));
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
    const type=mapped(component(dialog,'cbxSerieType').getValue(),task.types);
    const name=component(dialog,'edtSerieTitle').getValue()??'';
    return {name,type,...bindings(record)};
  });
  if (step==='set_title') {
    const title=component(dialog,'edtSerieTitle');
    if (title.getValue()!==arg) title.setValue(arg);
    need(title.getValue()===arg,'Chart title unconfirmed');
    return true;
  }
  need(step==='select_series','Unknown series step');
  select(arg.index);
  choose(component(dialog,'cbxSerieType'),task.types.indexOf(arg.type),'Value');
  return {y_max:task.extras.y_max.includes(arg.type),size_field:task.extras.size_field.includes(arg.type)};

  function choose(combo,value,property) {
    need(combo,'Chart combo unavailable');
    if (combo.getValue()===value) return;
    const record=one(combo.getStore().getRange().filter(row=>row.data[property]===value),'Chart combo item');
    need(record && !combo.disabled,'Chart combo item unavailable');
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
    const chart=base.FChart, plot=chart?.View?.el?.dom;
    const records=readSeriesStore(base.FSeries.Store);
    if (!records) return null;
    const store=records.filter(record=>!record.data.Deleted);
    if (store.length!==rows.length || base.FParametres.Data.Inverted!==horizontal
      || (base.FParametresLinks.XDataColumnName||'')!==x.column
      || (base.FParametresLinks.LabelsColumnName||'')!==x.labels_column) return null;
    if (rows.some((row,i)=>Object.entries(bindings(store[i])).some(([key,value])=>row[key]!==value)))
      return null;
    const traces=plot?._fullData??[], controller=chart?.FSeriesControler;
    const rendered=new Set();
    if (rows.some(row=>row.y) && rowCount) {
      if (!visible(plot) || !chartRoot.contains(plot) || !controller) return null;
      const axis=plot._fullLayout?.[horizontal?'yaxis':'xaxis'];
      if (traces.some(trace=>trace.visible!==false && trace.visible!=='legendonly')) {
        if (axis?.type!==(x.scale==='datetime'?'date':x.scale)) return null;
        if (x.labels_column && !axis?.ticktext?.length) return null;
      }
      for (const type of ['scatter','bar','waterfall','heatmap']) {
        const live=traces.filter(trace=>trace.type===type && trace.visible!==false && trace.visible!=='legendonly');
        const nodes=[...plot.querySelectorAll(type==='heatmap'?'svg .heatmaplayer image':'svg .'+type+'layer .trace')];
        live.forEach((trace,i)=>{
          const node=type==='scatter'?nodes.find(el=>el.classList.contains('trace'+trace.uid)):nodes[i];
          if (node && (type==='heatmap' || node.querySelector('path[d]:not([d=""])'))) rendered.add(trace);
        });
      }
    }
    const result=rows.map((row,index)=>{
      const own=traces.filter((_,i)=>controller?.GetSerieByTraceIndex(i)===store[index]);
      const shown=trace=>trace.visible!==false && trace.visible!=='legendonly';
      const visible=store[index].data.Visible!==false && (!own.length || own.some(shown));
      const info={index,...row,visible,trace_count:0,point_count:0,sample_points:[]};
      for (const [key,types] of Object.entries(task.extras)) if (!types.includes(row.type)) info[key]='';
      if (!row.y || !rowCount || !visible && !own.length) return info;
      const type=row.type;
      const ranges=type==='area_range'||type==='area_spline_range';
      const kind=type==='column'||type==='column_range'?'bar':type==='waterfall'||type==='heatmap'?type:'scatter';
      if (own.length!==(ranges?2:1) || own.some(trace=>trace.type!==kind || shown(trace)&&!rendered.has(trace))) return null;
      const trace=own[0];
      if ((ranges && (trace.fill!=='none' || own[1].fill!=='tonexty' && !(horizontal && own[1].fill==='tonextx'))) ||
        (type==='error_bar' && (trace.mode!=='none' || !(horizontal?trace.error_x:trace.error_y))) ||
        (type==='column_range' && trace.base==null) ||
        (horizontal && (kind==='bar'||kind==='waterfall') && trace.orientation!=='h')) return null;
      const scalar=value=>typeof value==='string'?value.slice(0,160):
        Number.isFinite(value)||typeof value==='boolean'?value:null;
      const point=(i,j=i)=>({
        x:scalar(trace.x?trace.x[i]:!horizontal && !x.column?i:null),
        y:scalar(trace.y?trace.y[j]:horizontal && !x.column?j:null),
      });
      info.trace_count=own.length;
      if (kind==='heatmap') {
        const addPoint=(value,i,j)=>{
          const z=scalar(value);
          if (z==null) return;
          info.point_count++;
          if (info.sample_points.length<8) info.sample_points.push({...point(i,j),z});
        };
        for (let j=0;j<(trace.z?.length??0);j++) {
          const row=trace.z[j];
          if (Array.isArray(row) || ArrayBuffer.isView(row)) {
            for (let i=0;i<row.length;i++) addPoint(row[i],i,j);
          } else addPoint(row,j,j);
        }
      } else {
        info.point_count=(horizontal?trace.x:trace.y)?.length??0;
        for (let i=0;i<Math.min(info.point_count,8);i++) info.sample_points.push(point(i));
      }
      return info.point_count?info:null;
    });
    return result.every(Boolean)?result:null;
  }
}

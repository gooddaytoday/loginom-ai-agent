// Reuse ViewsForm and ReportsForm navigation and controls across visualizers.
export async function qualityManageSurface(rt,state,viewsSurface,reportSurface) {
  const {step,arg,task,view}=state, q=task.parameters;
  const shared=(name=step,value=arg)=>viewsSurface(rt,{...state,step:name,arg:value},reportSurface);
  const tag=el=>el?.getAttribute('data-tid')??'';
  if (step==='bind_graph') {
    const port=arg==='source'?q.output_port:q.target_output_port??q.output_port;
    const bound=arg==='source'?await viewsSurface(rt,{...state,task:{...task,parameters:{
      ...q,target_node_id:q.node_id,target_output_port:port,
    }}},reportSurface):await shared();
    if (!bound || bound.refusal==='VISUALIZER_PREFLIGHT') return bound;
    if (port.startsWith('Output_Var-')) return {refusal:'VISUALIZER_VARIABLE_PORT'};
    if (port.startsWith('Output_DataTree-')) return {refusal:'VISUALIZER_TREE_PORT'};
    if (bound.refusal) return bound;
    const {node,port:guid}=rt.requireSession({allowNested:true}).prepare.chartManageBinding;
    const output=node.FPorts.flatMap(list=>list.FCollection).find(candidate=>candidate.FGuid===guid);
    const socket=await output?.data?.Socket;
    if (node.FRunning || await node.data.Status!==4 || await socket?.Status!==3)
      return {refusal:'VISUALIZER_INACTIVE'};
    return bound;
  }
  if (step==='select_node' || step==='launch') {
    const {app,active,workflow,model,prefix,prepare}=rt.requireSession({allowNested:true});
    const binding=prepare.chartManageBinding;
    const diagram=active===workflow && model instanceof app.ModelForm?model.FDiagram:null;
    const graph=diagram?.FmxGraph, canvas=graph?.container;
    if (binding?.id!==task.operationId || !rt.visible(canvas) || tag(canvas)!==prefix+';ModelForm;cmpDiagram'
      || rt.classifyOverlays().hasBlockingOverlay || !diagram.FNodes.FCollection.includes(binding.node)) return null;
    const nodeCell=binding.node.FCell;
    const selection=graph.getSelectionCells();
    const isSelected=selection.length===1 && selection[0]===nodeCell;
    const graphPoint=(element,launcher=false)=>{
      if (!rt.visible(element) || !canvas.contains(element)) return null;
      const point=rt.hitPoint(element);
      if (point) return point;
      const rect=element.getBoundingClientRect(), box=canvas.getBoundingClientRect();
      const x=rect.x+rect.width/2, y=rect.y+rect.height/2;
      if (!canvas.contains(document.elementFromPoint(x,y))) return null;
      const cell=graph.getCellAt?.(x-box.x+canvas.scrollLeft,y-box.y+canvas.scrollTop);
      const belongs=cell===nodeCell || cell?.parent===nodeCell;
      const matches=launcher
        ? (belongs || cell?.parent?.parent===nodeCell) && diagram.TestIdentifier?.GetId(cell)===tag(element)
        : belongs;
      return matches?{x,y}:null;
    };
    const launch=rt.inside(canvas,binding.tid+';Visualizers');
    const launchPoint=isSelected?graphPoint(launch,true):null;
    if (step==='launch') return launchPoint;
    if (launchPoint) return {point:null};
    const drawing=graph.view.getState(nodeCell)?.shape?.node;
    const point=tag(drawing)===binding.tid?graphPoint(drawing):null;
    return point?{point}:null;
  }
  if (step==='cards') {
    const result=await shared();
    if (!result) return null;
    const {model,prepare}=rt.requireSession({allowNested:true});
    prepare.chartManageBinding.qualityGuids=Object.entries(model.FViewDescList??{})
      .filter(([,desc])=>desc.Vendor?.constructor?.name==='QualityViewVendor').map(([id])=>id);
    return {...result,allIds:result.cards.map(row=>row.view_guid),
      cards:result.cards.filter(row=>row.kind==='Quality')};
  }
  if (step==='resume_detail') {
    if (!await shared('owned_surface')) return null;
    let session;
    try { session=rt.requireSession({allowNested:true}); } catch { return null; }
    const {model,prepare}=session, binding=prepare.chartManageBinding;
    const id=model.FActiveViewGuid;
    if (!id || binding?.node?.FGuid!==q.node_id || binding.ports[q.output_port]!==binding.port) return null;
    const panel=model.FPortList?.[binding.port]?.Panel;
    const matches=Object.entries(model.FViewDescList??{}).filter(([,desc])=>
      desc.PortPanel===panel && desc.Vendor?.constructor?.name==='QualityViewVendor');
    if (q.view_guid?q.view_guid!==id:matches.length!==1) return null;
    const desc=matches.find(([guid])=>guid===id)?.[1];
    if (desc?.BaseView?.constructor?.name!=='QualityView' || rt.classifyOverlays().hasBlockingOverlay) return null;
    binding.id=task.operationId;
    return id;
  }
  const exportBack=step==='views_crumb' && q.action==='export' && Boolean(view);
  const exportDone=step==='dq_export_done';
  if (!step.startsWith('dq_') && !exportBack) return shared();

  let session;
  try { session=rt.requireSession({allowNested:true}); }
  catch (error) {
    if (exportDone) return true;
    throw error;
  }
  const {model,prefix,prepare}=session;
  const binding=prepare.chartManageBinding;
  const root=model?.FView?.el?.dom;
  const {all,one,visible,native,hitPoint,classifyOverlays,text}=rt;
  const ends=(el,id)=>tag(el)===id || tag(el).endsWith(';'+id);
  const control=(scope,id)=>scope?one(all('[data-tid]',scope).filter(el=>ends(el,id)),id):null;
  const point=el=>native(el)?.isDisabled?.() || native(el)?.disabled ? null : hitPoint(el);
  const overlays=classifyOverlays();
  const clear=!overlays.hasBlockingOverlay;
  if (!binding || (!exportDone && binding.id!==task.operationId) || !visible(root)
    || tag(root)!==prefix+';ViewsForm' || model.FModelNode!==binding.node.data) return exportDone?true:null;
  const panel=model.FPortList?.[binding.port]?.Panel;
  const quality=d=>d?.Vendor?.constructor?.name==='QualityViewVendor';
  const activeView=exportDone?model.FActiveViewGuid:view;
  const desc=model.FViewDescList?.[activeView];
  const selected=quality(desc) && desc.PortPanel===panel;
  const peekClipboard=()=>{
    const clipboard=globalThis.bg?.viewers?.common?.ModelViewsClipboard;
    if (typeof clipboard?.GetBuffer!=='function' || typeof clipboard.SetBuffer!=='function') return null;
    const buffer=clipboard.GetBuffer();
    // Studio consumes a Cut buffer on read. Restore it before inspecting its nodes.
    if (buffer?.Cut) clipboard.SetBuffer(buffer);
    return {clipboard,buffer};
  };
  const warmClipboardWorkflow=async buffer=>{
    const bg=globalThis.bg;
    if (!buffer?.WorkFlow || typeof bg?.selectAsyncValue!=='function' || typeof bg?.objectId!=='function') return;
    // Studio compares the clipboard workflow's cached ObjectId when closing the package.
    try { await bg.selectAsyncValue(buffer.WorkFlow,wf=>[bg.objectId(wf)],()=>{}); } catch {}
  };
  if (step==='dq_vendor') {
    const tid=tag(root)+';colVendors_Визуализаторы>Табличное_представление>Качество_данных;TreeText';
    return clear && point(rt.inside(root,tid));
  }
  if (step==='dq_add') {
    const vendor=model.Items?.pnlVendors?.getSelectionModel?.().getSelection();
    if (!clear || vendor?.length!==1 || vendor[0].data.text!=='Качество данных' || !vendor[0].data.vendor
      || !visible(panel?.el?.dom)) return null;
    const tiles=all('[data-tid]',panel.el.dom).filter(el=>/;ViewerAddCard(?:-\d+)?$/.test(tag(el)));
    const tile=one(tiles,'Data Quality add tile');
    if (!tile || native(tile)?.disabled || native(tile)?.isDisabled?.())
      return {refusal:'VISUALIZER_INCOMPATIBLE_OUTPUT'};
    return point(tile);
  }
  if (step==='dq_deleted') {
    const inventory=await shared('cards');
    return inventory && arg.every(id=>!Object.hasOwn(model.FViewDescList??{},id));
  }
  if (step==='dq_added') {
    const inventory=await shared('cards');
    if (!inventory) return null;
    const added=inventory.cards.filter(row=>!arg.includes(row.view_guid));
    if (!added.length) return null;
    rt.need(added.length===1 && arg.every(id=>inventory.cards.some(row=>row.view_guid===id)),
      'Unexpected Data Quality add result');
    return added[0].view_guid;
  }
  if (step==='dq_pasted') {
    const inventory=await shared('cards');
    if (!inventory) return null;
    const ids=inventory.cards.map(row=>row.view_guid);
    const added=ids.filter(id=>!arg.existing.includes(id));
    if (added.length>=arg.expectedCount) return added;
    if (arg.cut && arg.guids.length===arg.expectedCount
      && arg.guids.every(id=>arg.existing.includes(id) && ids.includes(id))) {
      const state=peekClipboard();
      // IsPastable can be false while a Cut buffer is still populated.
      if (state && !state.clipboard.IsPastable?.() && !state.buffer?.Nodes?.length) return arg.guids;
    }
    return null;
  }
  if (step==='dq_clipboard_check') {
    if (!clear || model.FActiveViewGuid) return null;
    const buffer=peekClipboard()?.buffer;
    await warmClipboardWorkflow(buffer);
    const nodes=buffer?.Nodes;
    if (!Array.isArray(nodes) || !nodes.length) return {refusal:'DQ_CLIPBOARD_EMPTY'};
    if (nodes.length>40) return {refusal:'VISUALIZER_PREFLIGHT'};
    const wrongSource={refusal:'VISUALIZER_CARD_NOT_FOUND'};
    const qualityVendor=globalThis.bg?.IBGQualityViewVendor;
    if (!qualityVendor) return wrongSource;
    try {
      for (const node of nodes) {
        const vendor=await node?.get_Vendor?.();
        if (!await vendor?.QueryInterface?.(qualityVendor)) return wrongSource;
      }
      const expectedCount=nodes.length;
      if (!buffer.Cut) return arg?wrongSource:{cut:false,expectedCount};
      const guids=await Promise.all(nodes.map(node=>node.get_Guid()));
      if (binding.node.FGuid===q.node_id) {
        const source=model.FPortList?.[binding.ports[q.output_port]]?.Panel;
        if (!source || !guids.every(id=>model.FViewDescList?.[id]?.PortPanel===source)) return wrongSource;
      }
      if (arg && (guids.length!==arg.length || !guids.every(id=>arg.includes(id)))) return wrongSource;
      return {cut:true,guids,expectedCount};
    } catch {
      return wrongSource;
    }
  }
  if (step==='dq_clipboard_ready') {
    if (!clear || model.FActiveViewGuid || !panel) return null;
    const paste=await shared('button_state','btnPaste');
    if (!paste || paste.disabled) return null;
    const buffer=peekClipboard()?.buffer;
    if (!Array.isArray(buffer?.Nodes) || buffer.Nodes.length!==arg.count || Boolean(buffer.Cut)!==arg.cut)
      return null;
    const guids=new Set(await Promise.all(buffer.Nodes.map(node=>node?.get_Guid?.())));
    const matches=arg.ids.every(id=>{
      const card=model.FViewDescList?.[id];
      return guids.has(id) && quality(card) && card.PortPanel===panel;
    });
    if (matches) await warmClipboardWorkflow(buffer);
    return matches;
  }
  if (step==='dq_enter') {
    const card=desc?.ViewerCard?.FView?.el?.dom;
    return clear && selected && visible(card) && panel.el.dom.contains(card)
      && /;ViewerCard(?:-\d+)?$/.test(tag(card)) && hitPoint(card,{double:true});
  }
  const base=desc?.BaseView, scope=base?.FView?.el?.dom;
  if (!selected || model.FActiveViewGuid!==activeView || base?.constructor?.name!=='QualityView'
    || base.FStatus!==4 || !visible(scope) || !root.contains(scope))
    return exportBack?shared():exportDone?true:null;
  if (exportDone) {
    for (const button of all('[data-tid]',scope).filter(el=>ends(el,'btnExport'))) {
      const cmp=native(button), menu=cmp?.getMenu?.()??cmp?.menu;
      if (overlays.menus.includes(menu?.el?.dom)) {
        menu.hide();
        return false;
      }
    }
    const qualityTid=prefix+';ViewsForm;QualityView';
    const toast=overlays.infoToasts.find(el=>
      tag(el)===qualityTid+';toast' || tag(el)===qualityTid+';EmbeddedBrowseView;toast');
    if (!toast) return true;
    const close=control(toast,'toast;p.h;close');
    if (hitPoint(close)) close.click();
    return false;
  }
  if (step==='dq_calculated' && base.FCalculating===true) return {calculating:true};
  if (exportBack || step==='dq_ready' || step==='dq_calculate' || step==='dq_calculated') {
    // Before calculation, Studio keeps a placeholder mask on the empty overview.
    const idle=base.FReadyFlag===false && !base.FCalculating;
    const emptyOverviewMask=idle
      && !overlays.dialogs.length && !overlays.menus.length && overlays.blockingMasks.every(mask=>{
        if (!mask.matches('.x-mask:not(.x-mask-msg)') || text(mask) || !scope.contains(mask)) return false;
        const grid=mask.closest('.empty-mask');
        return (scope.contains(grid) && ends(grid,'grdOverviewFields'))
          || ends(mask.parentElement,'grdOverviewFields;grd-1');
      });
    const dqClear=clear || emptyOverviewMask;
    if (exportBack) {
      if (clear || !dqClear) return shared();
      return viewsSurface({...rt,classifyOverlays:()=>({
        ...overlays,blockingMasks:[],hasBlockingOverlay:false,
      })},state,reportSurface);
    }
    if (step==='dq_ready') return dqClear && !base.FCalculating && {ready:base.FReadyFlag===true};
    return dqClear && {
      ready:base.FReadyFlag===true && !base.FCalculating,
      point:idle?point(control(scope,'btnCalculateQualityStatistics')):null,
    };
  }
  if (step==='dq_tab' || step==='dq_tab_active') {
    const tabs={summary:'btnOverview',discrete:'btnDiscreteFields',continuous:'btnContinueFields'};
    const el=control(scope,tabs[arg]), button=native(el);
    if (!clear || !button) return null;
    return step==='dq_tab_active'?button.pressed===true:{active:button.pressed===true,point:point(el)};
  }
  async function findQualityCell(root,find,deadline) {
    const rendered=find();
    if (rendered || !root) return rendered;
    const inner=one(all('[data-tid$=";grd-1"]',root),'Data Quality grid');
    const grid=[native(inner),native(root)].find(cmp=>typeof cmp?.ensureVisible==='function');
    const view=grid?.getView?.();
    const records=grid?.getStore?.()?.getRange?.();
    if (!view?.getNode || !records) return null;
    for (const record of records) {
      if (view.getNode(record)) continue;
      const remaining=deadline-Date.now();
      if (remaining<=0 || classifyOverlays().hasBlockingOverlay) break;
      // The grid renders buffered rows when ensureVisible completes.
      let timer;
      try {
        await new Promise(resolve=>{
          timer=setTimeout(resolve,remaining);
          grid.ensureVisible(record,{select:false,focus:false,callback:resolve});
        });
      } finally {
        clearTimeout(timer);
      }
      const cell=find();
      if (cell) return cell;
    }
    return null;
  }
  if (step==='dq_field_index' || step==='dq_metric' || step==='dq_metric_selected') {
    if (!clear) return null;
    const field=step==='dq_field_index';
    const grids={summary:'grdOverviewFields',discrete:'grdDiscreteFields',continuous:'grdContinueFields'};
    const grid=control(scope,grids[field?'summary':arg.tab]);
    if (step==='dq_metric_selected') {
      if (!grid) return null;
      const cell=control(grid,arg.id);
      const target=cell?.closest('td')??cell;
      return target && (target.contains(document.activeElement)
        || target.matches('.x-grid-item-focused,.x-grid-cell-focused'));
    }
    if (field && grid) {
      const inner=control(grid,'grd-1');
      const store=native(inner)?.getStore?.()??native(grid)?.getStore?.();
      const {complete,items}=rt.readCompleteStoreRows(store,{maxItems:Infinity});
      if (complete) {
        const rows=items.map(record=>record?.data??{});
        if (rows.every(({Index,Name,DisplayName})=>
          ((Number.isInteger(Index) && Index>=0) || (typeof Index==='string' && /^\d+$/.test(Index)))
          && (typeof Name==='string' || typeof DisplayName==='string'))) {
          const matches=rows.filter(data=>data.DisplayName===arg || data.Name===arg);
          if (matches.length===1) return {index:String(matches[0].Index)};
        }
      }
    }
    const cell=await findQualityCell(grid,()=>one(all('[data-tid]',grid??scope).filter(el=>{
      if (!field) return ends(el,arg.id);
      if (!/colOverviewIndex(?:[_;-]\d+)?$/.test(tag(el))) return false;
      const row=el.closest('tr,[role="row"]');
      if (!row) return false;
      const cells=all('td,[role="gridcell"]',row);
      const named=cells.find(cell=>/colOverviewName(?:[_;-]\d+)?$/.test(tag(cell)));
      if (named) return text(named)===arg;
      const labels=cells.filter(cell=>cell!==el
        && !/colOverview(?:Index|Selected|DataType|Problems)(?:[_;-]\d+)?$/.test(tag(cell)));
      return labels.length===1 && text(labels[0])===arg;
    }),field?'Data Quality field index':'Data Quality metric cell'),task.deadline-5000);
    if (classifyOverlays().hasBlockingOverlay) return null;
    if (field) {
      const index=text(cell);
      return {index:/^\d+$/.test(index)?index:null};
    }
    if (cell && !point(cell)) cell.scrollIntoView?.({block:'nearest',inline:'nearest',behavior:'instant'});
    return {point:point(cell)};
  }
  const preview=control(scope,'pnlPreview');
  const detailGrid=visible(preview) && !native(preview)?.collapsed && all('[data-tid]',preview)
    .some(el=>/(?:^|;)EmbeddedBrowseView(?:-\d+)?;grdData$/.test(tag(el)));
  if (step==='dq_detail_grid') return clear && detailGrid;
  if (step==='dq_detail' || step==='dq_detail_pressed') {
    if (!clear) return null;
    const toggle=control(scope,'btnShowPreview')??one(all('[data-tid]',scope).filter(el=>{
      const cmp=native(el);
      return cmp && ((cmp.getText?.()??cmp.text)==='Детализация'
        || (cmp.getTooltip?.()??cmp.tooltip)==='Детализация');
    }),'Data Quality detail control');
    const cmp=native(toggle);
    if (step==='dq_detail_pressed') return cmp?.pressed===arg;
    return detailGrid?{open:true}:{open:false,pressed:cmp?.pressed===true,point:point(toggle)};
  }

  const toolbar=control(scope,'tlbQualityTools');
  const button=q.target==='detail'?(detailGrid && (control(preview,'EmbeddedBrowseView;btnExport')
    ??one(all('[data-tid]',preview).filter(el=>ends(el,'btnExport')),'detail export'))):
    (control(toolbar,'btnExport')??one(all('[data-tid]',scope)
      .filter(el=>ends(el,'btnExport') && !preview?.contains(el)),'QualityView export'));
  const exportView=detailGrid && button && preview?.contains(button)
    && /(?:^|;)EmbeddedBrowseView(?:-\d+)?;btnExport$/.test(tag(button)??'') ? 'detail'
    : button && !preview?.contains(button) && (toolbar?.contains(button)
      || /(?:^|;)QualityView(?:-\d+)?;/.test(tag(button)??'') && ends(button,'btnExport')) ? 'quality'
    : null;
  const cmp=native(button), menu=cmp?.getMenu?.()??cmp?.menu;
  if (step==='dq_export_button') return clear && {
    enabled:Boolean(cmp && point(button)),
    view:exportView,
    currentFormat:(cmp?.getText?.()??cmp?.text)?.trim?.().toLowerCase()??null,
  };
  if (step==='dq_export_open') {
    if (!clear || !cmp || !point(button)) return null;
    cmp.showMenu();
    return true;
  }
  if (step==='dq_export_format') {
    if (!cmp || overlays.dialogs.length || overlays.blockingMasks.length
      || overlays.menus.length!==1 || overlays.menus[0]!==menu?.el?.dom) return null;
    const format=arg==='xlsx'?/xlsx/i:/html/i;
    for (const item of menu.items?.items??[]) {
      if (!format.test(item.getText?.()??item.text)) continue;
      const itemPoint=point(item.el?.dom);
      if (itemPoint) return itemPoint;
    }
    return point(control(menu.el.dom,arg==='xlsx'?'mn.ch':'mn.ch-1'));
  }
  if (step==='dq_export_trigger') {
    if (!clear || !cmp || (cmp.getText?.()??cmp.text)!==q.format.toUpperCase() || !point(button)) return null;
    return hitPoint(cmp.btnEl?.dom??button.querySelector('.x-btn-button')??button);
  }
  return null;
}

export async function runQualityManage(page,task,runtime,poll,evaluate,surface,baseSurface,
  qualityReportSurface,reportSurface,runReport,runQualityReport,download,receipt,boundListing) {
  const q=task.parameters;
  const {document_id,workflow_id,node_id,output_port,action}=q;
  let changed=false, launched=false, returned=false, stage='scenario', view;
  const surfaceCode={toString:()=>`(rt,args)=>(${surface})(rt,args,${baseSurface},
    (runtime,args)=>(${qualityReportSurface})(runtime,args,${reportSurface}))`};
  const read=(step,arg)=>{
    stage=step;
    return evaluate(page,task,runtime,surfaceCode,{task,step,arg,view});
  };
  const wait=(step,arg,cleanup=false)=>poll(page,task.deadline-(cleanup?0:5000),()=>read(step,arg),{label:step});
  const waitForPreview=()=>{
    const graceEnd=Date.now()+3500;
    return poll(page,task.deadline-5000,
      async()=>await read('dq_detail_grid') || Date.now()>=graceEnd,{label:'dq_detail_grid'});
  };
  const mouse=(point,options)=>page.mouse.click(point.x,point.y,{clickCount:point.clickCount??1,...options});
  const markEffect=()=>{changed=true;};
  const click=async(step,arg,options)=>mouse(await wait(step,arg),options);
  const mutate=async(step,arg)=>{
    const point=await wait(step,arg);
    markEffect();
    await mouse(point);
  };
  const graph=async()=>{
    if (!await read('graph')) {
      if (await read('report_has_card')) await ui.source();
      await wait('dq_export_done',undefined,true);
      const visualizers=await read('views_crumb');
      if (visualizers) await mouse(visualizers);
      const crumb=await read('scenario_crumb');
      if (crumb) await mouse(crumb);
      else if (!await read('scenario_tree_return')) await mouse(await wait('scenario_crumb',undefined,true));
      await wait('graph',undefined,true);
    }
    returned=true;
  };
  const settle=(status,code=null,output={},clean=true,phase=null)=>receipt(task,{
    actionKey:task.actionKey,status,output:{package_saved:false,save:0,save_as:0,...output},effectPossible:changed,cleanupComplete:clean,code,phase,
    message:code?code+' (stage='+stage+')':null,
  });
  const refuse=async(code,uncertain=false)=>{
    if (launched && !returned) await graph();
    if (action==='export' && !uncertain) changed=false;
    return settle(changed?'AMBIGUOUS':'NOT_APPLIED',changed && !uncertain?task.uncertain:code);
  };
  const openViews=async scope=>{
    const bound=await wait('bind_graph',scope);
    if (bound.refusal) return bound;
    const selectNode=async()=>{
      const selected=await wait('select_node');
      if (selected.point) await mouse(selected.point);
    };
    await selectNode();
    const launchDeadline=task.deadline-5000;
    let launch=await poll(page,Math.min(launchDeadline,Date.now()+5000),()=>read('launch'),{label:'launch'})
      .catch(error=>{
        if (error.message==='Timed out waiting for launch' && Date.now()<launchDeadline) return null;
        throw error;
      });
    launch??=await read('launch');
    if (!launch) {
      await selectNode();
      launch=await wait('launch');
    }
    launched=true;
    returned=false;
    await mouse(launch);
    return wait('cards');
  };
  const ui={read,wait,poll,waitForPreview,mouse,click,mutate,markEffect,boundListing,graph,openViews,
    effect:()=>changed,clearEffect:()=>{changed=false;},
    async source() {
      await click('report_name',view,{button:'right'});
      await click('source',view);
      await wait('clean_views');
    },
  };
  try {
    let details;
    if (action==='export' && q.target==='detail' && !q.field) {
      view=await read('resume_detail');
      if (view) launched=true;
    }
    if (view) {
      const exported=await download(page,task,ui,true);
      if (exported.refusal) return await refuse(exported.refusal,exported.uncertain);
      if (q.return_to_scenario) await graph();
      return settle('SUCCEEDED',null,{document_id,workflow_id,node_id,output_port,action,
        returned_to_scenario:returned,view_guid:view,export:exported},true,'downloaded');
    }
    if (!await read('graph')) {
      if (!await read('owned_surface')) return settle('NOT_APPLIED','VISUALIZER_SCENARIO_REQUIRED');
      launched=true;
      await graph();
    }
    let inventory=await openViews();
    if (inventory.refusal) return await refuse(inventory.refusal);
    const matches=inventory.cards;
    const ids=q.view_guids??(q.view_guid?[q.view_guid]:matches.slice(0,1).map(row=>row.view_guid));
    if (!['cards_list','card_add','card_paste','card_delete_all'].includes(action)) {
      if (!ids.length || ids.some(id=>!matches.some(row=>row.view_guid===id)))
        return await refuse('VISUALIZER_CARD_NOT_FOUND');
      if (!q.view_guid && !q.view_guids && matches.length>1) return await refuse('VISUALIZER_CARD_REQUIRED');
      view=ids[0];
    }
    const rename=async()=>{
      await click('button_point','btnRename');
      await wait('rename_field');
      await page.keyboard.press('Control+a');
      await page.keyboard.insertText(q.name);
      markEffect();
      await page.keyboard.press('Enter');
    };
    ui.rename=rename;
    if (action==='export') {
      const exported=await download(page,task,ui);
      if (exported.refusal) return await refuse(exported.refusal,exported.uncertain);
      details={view_guid:view,export:exported};
    } else if (action.startsWith('report_')) {
      details=await runQualityReport(page,task,ui,view,runReport);
      if (details.refusal) return await refuse(details.refusal.replace(/^CHART_/, 'DQ_'));
    } else if (action==='cards_list') {
      details=boundListing('cards',inventory.cards);
    } else if (action==='card_add') {
      await click('dq_vendor');
      const add=await wait('dq_add');
      if (add.refusal) return await refuse(add.refusal);
      markEffect();
      await mouse(add);
      details={view_guid:await wait('dq_added',inventory.allIds)};
    } else if (action==='card_paste') {
      let button=await wait('button_state','btnPaste');
      if (button.disabled) return await refuse('DQ_CLIPBOARD_EMPTY');
      let clipboard=await wait('dq_clipboard_check');
      if (clipboard.refusal) return await refuse(clipboard.refusal);
      if (clipboard.cut && q.target_node_id!==node_id) {
        // A ViewsForm only exposes card descriptors for its own node.
        await graph();
        const source=await openViews('source');
        if (source.refusal) return await refuse(source.refusal);
        const checked=await wait('dq_clipboard_check',clipboard.guids);
        if (checked.refusal) return await refuse(checked.refusal);
        await graph();
        inventory=await openViews();
        if (inventory.refusal) return await refuse(inventory.refusal);
        clipboard=await wait('dq_clipboard_check',checked.guids);
        if (clipboard.refusal) return await refuse(clipboard.refusal);
        button=await wait('button_state','btnPaste');
        if (button.disabled) return await refuse('DQ_CLIPBOARD_EMPTY');
      }
      if (button.hasMenu) {
        await wait('paste_menu');
        await mutate('paste_port');
      } else {
        if (button.directPort!==q.target_output_port) return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
        await mutate('button_point','btnPaste');
      }
      const result=await poll(page,task.deadline-5000,async()=>{
        const notice=await read('paste_result',inventory.allIds);
        if (notice?.incompatible) return notice;
        const pasted=await read('dq_pasted',{existing:inventory.allIds,...clipboard});
        return pasted && {ids:pasted};
      },{label:'Data Quality paste'});
      if (result.incompatible) {
        await click('message_ok','incompatible');
        await wait('clean_views');
        changed=false;
        return await refuse('VISUALIZER_INCOMPATIBLE_OUTPUT');
      }
      details={target_node_id:q.target_node_id,target_output_port:q.target_output_port,pasted_view_guids:result.ids};
    } else {
      const all=action==='card_delete_all';
      const selected=all?inventory.cards.map(row=>row.view_guid):ids;
      if (!selected.length) return await refuse('VISUALIZER_CARD_NOT_FOUND');
      // Studio's Delete All spans every port and visualizer kind on this node.
      const nativeDeleteAll=all && selected.length===inventory.total;
      if (!nativeDeleteAll) {
        for (const [index,id] of selected.entries()) {
          if (index) await page.keyboard.down('Control');
          try { await click('card_name',id); }
          finally { if (index) await page.keyboard.up('Control'); }
        }
      }
      if (action==='card_rename') {
        await rename();
        await wait('card_renamed',{id:view,name:q.name});
        details={view_guid:view,name:q.name};
      } else if (action==='card_clone') {
        await mutate('button_point','btnClone');
        const added=await wait('dq_added',inventory.allIds);
        details={view_guid:view,cloned_view_guid:added};
      } else if (action==='card_copy' || action==='card_cut') {
        await mutate('button_point',action==='card_copy'?'btnCopy':'btnCut');
        await wait('dq_clipboard_ready',{ids:selected,count:selected.length,cut:action==='card_cut'});
        details={view_guids:selected};
      } else {
        await click('button_point',nativeDeleteAll?'btnDeleteAll':'btnDelete');
        await mutate('delete_yes');
        await wait('dq_deleted',selected);
        details=all?{deleted_total:selected.length}:{deleted_view_guids:selected};
      }
    }
    if (q.return_to_scenario) await graph();
    return settle('SUCCEEDED',null,{document_id,workflow_id,node_id,output_port,action,
      returned_to_scenario:returned,...details},true,action==='export'?'downloaded':null);
  } catch {
    const failedStage=stage;
    let clean=!launched;
    if (launched) {
      try {
        await graph();
        clean=true;
      } catch {}
    }
    stage=failedStage;
    if (action==='export' && clean) {
      changed=false;
      return settle('NOT_APPLIED','DQ_EXPORT_FAILED');
    }
    return changed || !clean?settle('AMBIGUOUS',task.uncertain,{},clean):
      settle('NOT_APPLIED','VISUALIZER_PREFLIGHT');
  }
}

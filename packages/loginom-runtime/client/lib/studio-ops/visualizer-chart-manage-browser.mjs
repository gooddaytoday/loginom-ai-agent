// Serialized with shared-browser.mjs. Bind every gesture to the prepared native form.
export async function chartManageSurface(rt,state,reportSurface) {
  const {task,step,arg,view}=state, q=task.parameters;
  const {need,visible,all,exact,one,native,hitPoint,classifyOverlays,requireSession,text}=rt;
  const tag=el=>el?.getAttribute('data-tid')??'';
  const suffix=(root,name)=>root?one(all('[data-tid]',root).filter(el=>tag(el).endsWith(';'+name)),name):null;
  const overlay=classifyOverlays();
  const clear=!overlay.hasBlockingOverlay;
  const menuClear=!overlay.dialogs.length&&!overlay.blockingMasks.length;
  const prepared=globalThis.__loginomDockPreparationV1?.receipts?.get(task.sourceOperation);
  const nodeClass=node=>node?.activeNodeCls??node?.constructor?.name;
  const isReportsNode=node=>['ReportsTreeNode','ReportsGroupTreeNode','ReportViewTreeNode'].includes(nodeClass(node));
  const inPackage=(node,pkg)=>{
    for (let depth=0; node && depth<32; node=node.ParentNode,depth++)
      if (node===pkg) return true;
    return false;
  };
  let session;
  try { session=requireSession({allowNested:true}); }
  catch {
    // Reports is a sibling of the workflow. Keep the original account, package,
    // preparation and tab bound while the Reports node owns the controller.
    const s=prepared?.chartManageBinding?.session;
    const prep=globalThis.__loginomDockPreparationV1;
    const active=s?.controller.Node?.data?.node;
    if (s && inPackage(active,s.pkg) && isReportsNode(active)
      && Date.now()<task.deadline && location.origin===task.origin && location.pathname===task.pathname
      && prep===s.prep && prep.document===document && prep.id===task.documentId
      && prepared.phase==='verified' && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
      && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
      && s.app.Version===task.build && s.pkg.ReadOnly===false && s.pkg.PackageFileName===prepared.chartManageBinding.packageFile
      && s.main.Items.Workspace.getActiveTab()===s.card && s.card.Controller===s.controller
      && visible(s.tab) && s.tab.classList.contains('x-tab-active')
      && s.main.FMapTree.FServerConnection===s.conn && s.conn.Connected && !s.main.FReconnecting
      && s.conn.UserName===task.account && s.conn.Session===s.owner.nativeSession
      && s.conn.FSession===s.owner.local && s.conn.FRemoteSession===s.owner.remote) {
      session={...s,active,model:s.controller.FController};
    } else {
      if (step==='graph' || step==='owned_surface') return false;
      throw Error('Chart Manage session changed');
    }
  }

  const {app,active,workflow,model,prefix,prepare}=session;
  async function warmClipboardWorkflow(workflow) {
    let timer;
    try {
      const bg=globalThis.bg, clipboard=bg?.viewers?.common?.ModelViewsClipboard;
      if (!clipboard || typeof bg.selectAsyncValue!=='function' || typeof bg.objectId!=='function') return;
      const flows=new Set([clipboard.WorkFlow,clipboard.GetWorkflow?.(),workflow].filter(Boolean));
      // Closing a draft compares clipboard workflows synchronously by cached ObjectId.
      const reads=Array.from(flows,flow=>new Promise(resolve=>{
        Promise.resolve(bg.selectAsyncValue(flow,v=>[bg.objectId(v)],()=>resolve())).catch(resolve);
      }));
      await Promise.race([Promise.allSettled(reads),new Promise(resolve=>{timer=setTimeout(resolve,1500);})]);
    } catch {
      // Cache warming is best effort.
    } finally {
      if (timer!==undefined) clearTimeout(timer);
    }
  }
  const binding=prepare.chartManageBinding;
  const nodeId=q.target_node_id??q.node_id, portName=q.target_output_port??q.output_port;
  const modelForm=active===workflow && model instanceof app.ModelForm;
  const diagram=modelForm?model.FDiagram:null;
  const graph=diagram?.FmxGraph;
  const canvas=graph?.container;
  const onGraph=visible(canvas)&&tag(canvas)===prefix+';ModelForm;cmpDiagram';
  if (step==='graph') return onGraph&&clear;
  if (step==='bind_graph') {
    if (!onGraph || !clear) return null;
    const node=one(diagram.FNodes.FCollection.filter(row=>row.FGuid===nodeId),'visualizer node');
    if (!node) return {refusal:'VISUALIZER_PREFLIGHT'};
    const drawing=graph.view.getState(node.FCell)?.shape?.node;
    const tid=tag(drawing);
    if (!tid.startsWith(prefix+';Graph;') || !canvas.contains(drawing)) return null;
    const ports=Object.fromEntries(node.FPorts.flatMap(list=>list.FCollection).filter(port=>
      port.FType===1 && port.parent===node && port.FCell?.parent===node.FCell).map(port=>{
        const drawingTid=tag(graph.view.getState(port.FCell)?.shape?.node);
        const outputTid=[diagram.TestIdentifier?.GetId(port.FCell),drawingTid]
          .find(value=>value?.startsWith(tid+';'));
        return [outputTid?.slice(tid.length+1)??'',port.FGuid];
      }).filter(([name])=>/^Output_(Data|DataTree|Var)-\d+$/.test(name)));
    const port=ports[portName];
    if (!port) return {refusal:'VISUALIZER_PREFLIGHT'};
    if (portName.startsWith('Output_Var-')) return {refusal:'VISUALIZER_INCOMPATIBLE_OUTPUT'};
    prepare.chartManageBinding={id:task.operationId,session,packageFile:session.pkg.PackageFileName,
      node,tid,drawing,port,ports};
    return {bound:true};
  }
  if (!binding) return null;
  if (step==='select_node' || step==='launch') {
    if (!onGraph || !clear || !diagram.FNodes.FCollection.includes(binding.node)) return null;
    const launch=rt.inside(canvas,binding.tid+';Visualizers');
    const selected=graph.getSelectionCells();
    const isSelected=selected.length===1 && selected[0]===binding.node.FCell;
    const graphPoint=el=>{
      const point=hitPoint(el);
      if (point || !visible(el)) return point;
      const rect=el.getBoundingClientRect(), box=canvas.getBoundingClientRect();
      const x=rect.x+rect.width/2,y=rect.y+rect.height/2,hit=document.elementFromPoint(x,y);
      if (!canvas.contains(hit) || hit?.closest?.('button,a,input,[role="button"],[role="menuitem"]')) return null;
      const cell=graph.getCellAt?.(x-box.x+canvas.scrollLeft,y-box.y+canvas.scrollTop);
      return (el===binding.drawing?cell===binding.node.FCell:
        cell?.parent===binding.node.FCell && diagram.TestIdentifier?.GetId(cell)===tag(el))?{x,y}:null;
    };
    if (step==='launch') return isSelected?graphPoint(launch):null;
    if (isSelected && graphPoint(launch)) return {point:null};
    const point=graphPoint(binding.drawing);
    return point?{point}:null;
  }

  const root=model?.FView?.el?.dom;
  const views=model?.constructor?.name==='ViewsForm' && visible(root) && tag(root)===prefix+';ViewsForm'
    && model.FModelNode===binding.node.data;
  const reports=model?.constructor?.name==='ReportsForm' && visible(root) && tag(root)===prefix+';ReportsForm'
    && isReportsNode(active) && inPackage(active,session.pkg);
  const reportView=nodeClass(active)==='ReportViewTreeNode' && inPackage(active,session.pkg);
  if (step==='owned_surface') return views || reports || reportView;
  if (step==='reports_navigation') return reports || reportView;
  if (step==='views_crumb') {
    if (!views || !clear || !model.FActiveViewGuid) return null;
    return hitPoint(one(all('[data-tid]').filter(el=>tag(el).endsWith('>Визуализаторы')),'visualizers link'));
  }
  if (step==='scenario_crumb') {
    if (!clear || (!views && !reports && !reportView)) return null;
    const crumb=task.workflowRef.navigation_path?.at(-1)?.tid;
    const original=crumb?one(exact(crumb)):null;
    if (native(original)?._node?.data?.node===workflow) return hitPoint(original);
    const candidates=all('[data-tid]').filter(el=>/>Сценарий$|;TreeText$/.test(tag(el)));
    const fallback=candidates.filter(el=>native(el)?._node?.data?.node===workflow);
    return fallback.map(el=>hitPoint(el)).find(Boolean)??null;
  }

  if (step==='scenario_tree_return') {
    const {controller}=session;
    if ((!reports && !reportView) || !clear || !app.TabForm || !(controller instanceof app.TabForm)
      || typeof controller.SetNode!=='function' || controller.SetNode!==app.TabForm.prototype.SetNode) return null;
    const record=controller.FMapStore?.GetNodeByRef(workflow);
    if (record?.data?.node!==workflow) return null;
    await controller.SetNode(record);
    return true;
  }

  const ownedDialog=pattern=>{
    if (overlay.dialogs.length!==1) return null;
    const owned=overlay.dialogs[0];
    if (!pattern.test(text(owned))) return null;
    const sub=classifyOverlays({expectedModal:owned,ownedWizard:root});
    return sub.dialogs.every(d=>d===owned) && !sub.menus.length && sub.blockingMasks.every(mask=>
      (mask===root || mask.contains(root)) && mask.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
      ?owned:null;
  };
  const dialog=(pattern,button)=>hitPoint(rt.inside(ownedDialog(pattern),'msgbox;tlb;'+button));
  if (step==='delete_yes') return (views||reports)?dialog(/удал/i,'yes'):null;
  if (step==='reload_yes') return reports?dialog(/перевыполнен|пересч[еёи]т|расч[её]т|обнов|перечит/i,'yes'):null;
  if (step==='message_ok') {
    if (arg==='incompatible' && views) return dialog(/не\s*совместим/i,'ok');
    if (arg==='group_conflict' && views) return dialog(/групп[ауы].*(?:уже существует|уже есть)|(?:имя|названи).*(?:занято|уже существует)/i,'ok');
    if (arg==='group_created' && views) return dialog(/Создание группы/,'ok');
    return null;
  }
  const button=(name)=>rt.inside(root,tag(root)+';'+name)??suffix(root,name);
  const component=name=>native(button(name));
  if (step==='button_state' && (views||reports) && clear) {
    const el=button(arg);
    if (!el) return null;
    const cmp=native(el);
    if (arg==='btnPaste') binding.pasteSeenToasts=new Set(overlay.infoToasts);
    const directPort=Object.keys(binding.ports).find(name=>!name.startsWith('Output_Var-'));
    return {disabled:!hitPoint(el) || cmp?.disabled===true || cmp?.isDisabled?.()===true,
      hasMenu:Boolean(cmp?.menu),directPort};
  }
  if (step==='button_point') return (views||reports)&&clear?hitPoint(button(arg)):null;
  if (step==='rename_field') {
    const edit=(views||reports)&&clear?suffix(root,'fldDisplayName'):null;
    const field=edit?.querySelector('input');
    const point=hitPoint(field);
    if (!point) return null;
    field.focus();
    return true;
  }
  if (step==='clean_views') return views && clear && !model.FActiveViewGuid;

  const viewerCard=desc=>{
    const card=desc?.ViewerCard?.FView?.el?.dom;
    return visible(card)&&root.contains(card)&&/;ViewerCard(?:-\d+)?$/.test(tag(card))?card:null;
  };
  const nameEl=desc=>suffix(viewerCard(desc),'dspViewerDisplayName');
  const entries=views?Object.entries(model.FViewDescList??{}):[];
  const byPort=views?entries.filter(([,desc])=>desc.PortPanel===model.FPortList?.[binding.port]?.Panel):[];
  const getName=id=>nameEl(entries.find(([key])=>key===id)?.[1]);
  const cards=()=>byPort.map(([view_guid,d])=>({view_guid,name:nameEl(d)?.textContent?.trim()??'',
    kind:d.Vendor?.constructor?.name?.replace(/ViewVendor$/,'')??'Visualizer',output_port:portName}));
  const menuItem=(menu,name)=>one((menu?.items?.items??[]).filter(item=>String(item.getText?.()??item.text??'').trim()===name),'menu item');

  if (step.startsWith('report_') || step==='source')
    return reportSurface(rt,{state,session,binding,root,views,reports,reportView,
      getName,clear,menuClear,menuItem,ownedDialog,nodeClass});
  if (!views) return null;
  const chart=model.FViewDescList?.[view]?.BaseView;
  const chartRoot=chart?.FView?.el?.dom;
  const chartOpen=model.FActiveViewGuid===view && chart?.constructor?.name==='ChartView'
    && visible(chartRoot) && root.contains(chartRoot);
  if (step==='chart_ready') return clear && chartOpen && chart.FStatus===4;
  if (step==='chart_title') return clear && chartOpen && chart.FStatus===4
    && chart.FParametres?.Data && (chart.FParametres.Data.Title??'')===arg;
  if (step.startsWith('export_')) {
    if (!chartOpen || !menuClear) return null;
    const el=suffix(chartRoot,'spltBtnExport'), cmp=native(el);
    if (!el || !cmp) return null;
    if (step==='export_button_format') {
      const selected=String(cmp.getText?.() || text(el)).trim().toLowerCase();
      return clear && selected===arg?selected:null;
    }
    if (step==='export_button') return {disabled:cmp.disabled===true || cmp.isDisabled?.()===true || !hitPoint(el)};
    if (step==='export_menu' && clear && hitPoint(el)) { cmp.showMenu(); return true; }
    const label='Экспорт в '+arg.toUpperCase();
    return hitPoint(menuItem(cmp.menu,label)?.el?.dom ??
      one(all('[data-tid*=";spltBtnExport;CheckedMenu;"]').filter(item=>text(item)===label),label));
  }
  if (step==='paste_menu') {
    if (!clear || !hitPoint(button('btnPaste'))) return null;
    component('btnPaste')?.showMenu?.();
    return true;
  }
  if (step==='paste_port') {
    if (!menuClear) return null;
    const panel=model.FPortList?.[binding.port]?.Panel;
    const label=panel?.getTitle?.()??panel?.title;
    const menu=component('btnPaste')?.menu;
    const items=menu?.items?.items??[];
    const match=items.filter(item=>{
      const name=String(item.getText?.()??item.text??'').trim();
      return item.itemId===binding.port || tag(item.el?.dom).endsWith(';btnPasteMenu;'+binding.port)
        || name===portName || Boolean(label)&&name===String(label).trim();
    });
    return hitPoint(one(match,'paste target port')?.el?.dom);
  }
  if (step==='paste_result' && dialog(/не\s*совместим/i,'ok')) {
    return {incompatible:true,dialog:true};
  }
  if (!clear || model.FActiveViewGuid) return null;
  if (step==='cards') {
    const panel=model.FPortList?.[binding.port]?.Panel?.el?.dom;
    if (!panel || !root.contains(panel) || !model.FCardsContextMenu || byPort.some(([,d])=>!nameEl(d))) return null;
    return {cards:cards(),total:entries.length};
  }
  if (step==='card_name') return hitPoint(getName(arg));
  if (step==='enter_chart') return hitPoint(viewerCard(model.FViewDescList?.[arg]),{double:true});
  if (step==='card_renamed') return Boolean(getName(arg.id))&&getName(arg.id).textContent.trim()===arg.name;
  if (step==='cloned' || step==='paste_result' || step==='paste_partial') {
    const added=byPort.map(([id])=>id).filter(id=>!arg.includes(id));
    if (step==='cloned') {
      need(added.length<=1 && arg.every(id=>byPort.some(([current])=>current===id)),'Unexpected clone result');
      return added[0]??null;
    }
    if (byPort.some(([,desc])=>!nameEl(desc))) return null;
    const paste=component('btnPaste');
    const cutConsumed=arg.length>0 && arg.every(id=>byPort.some(([current])=>current===id))
      && (paste?.disabled===true || paste?.isDisabled?.()===true);
    const warning=step==='paste_result' && overlay.infoToasts.some(toast=>
      !binding.pasteSeenToasts?.has(toast) && /не\s*совместим/i.test(text(toast)));
    if (!added.length && !warning && step!=='paste_partial' && !cutConsumed) return null;
    await warmClipboardWorkflow(workflow);
    return {ids:added,incompatible:warning};
  }
  if (step==='clipboard_ready') {
    if (!arg.every(id=>Boolean(getName(id)))) return false;
    await warmClipboardWorkflow(workflow);
    return true;
  }
  if (step==='deleted') return arg.every(id=>!Object.hasOwn(model.FViewDescList,id));
  return null;
}

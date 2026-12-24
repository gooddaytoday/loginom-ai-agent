export async function mlViewsSurface(rt,state,chartSurface,reportSurface,vendors,detail,controls,window) {
  const {step,arg,task,view} = state;
  const q = task.parameters;
  const binding = globalThis.__loginomDockPreparationV1?.receipts?.get(task.sourceOperation)?.chartManageBinding;
  if ((step === 'ml_inventory' || step === 'graph') && binding?.id === task.operationId
    && binding.node.FGuid === q.node_id) {
    const navigationFailed = rt.classifyOverlays().dialogs.some(dialog=>{
      const message = rt.text(dialog);
      return /При переходе на ["«][^"»]*Визуализаторы["»] возникла ошибка/i.test(message)
        || ((dialog.getAttribute('data-tid') === 'msgbox-1' || dialog.id === 'msgbox-1')
          && /Cannot read properties of undefined \(reading ['"]query['"]\)/i.test(message));
    });
    // Abort the inventory and the cleanup's graph probe while the Studio error is open.
    if (navigationFailed) throw Error('Studio visualizer navigation failed');
  }
  if (q.action === 'report_reload') {
    const b = binding;
    const owned = b?.id === task.operationId && b.node.FGuid === q.node_id;
    const readEntry = ()=>Object.values(b.session.controller.FController?.FReportCards ?? {})
      .find(card=>card.FId === b.reportTarget?.id);
    if (owned && ['ml_cancel_dialog','report_hide_menus','scenario_crumb'].includes(step))
      b.mlReload?.cleanup?.();
    if (step === 'ml_report_opened') {
      if (!owned || !await chartSurface(rt,{...state,step:'reports_navigation'},reportSurface)) return null;
      if ((await b.node.data?.Status) !== 4) return {refusal:'ML_REPORT_RELOAD_REQUIRES_EXECUTION'};
      const model = b.session.controller.FController;
      return model?.constructor?.name === 'ReportsView' && !rt.classifyOverlays().hasBlockingOverlay
        && b.mlReload?.entry.FStatus === 4;
    }
    if (step === 'report_inventory' || step === 'report_command') {
      if (!owned) return null;
      const nodeStatus = await b.node.data?.Status;
      const result = await chartSurface(rt,state,reportSurface);
      if (nodeStatus !== 4) return {refusal:'ML_REPORT_RELOAD_REQUIRES_EXECUTION'};
      if (step === 'report_inventory') return result;
      const entry = b.reportTarget?.id != null ? readEntry() : null;
      if (!entry) return {refusal:'VISUALIZER_PREFLIGHT'};
      if (result) b.mlReload = {entry,view:entry.FView,wasReady:entry.FStatus === 4};
      if (result?.disabled) return {...result,entryStatus:entry.FStatus,reportId:entry.FId};
      return result;
    }
    if (step === 'reload_yes' || step === 'report_reloaded') {
      if (!owned) return null;
      const model = b.session.controller.FController;
      const entry = readEntry();
      const result = await chartSurface(rt,state,reportSurface);
      const proof = b.mlReload;
      if (step === 'reload_yes') {
        const overlay = rt.classifyOverlays();
        if (!result || overlay.dialogs.length !== 1) return null;
        const [dialog] = overlay.dialogs;
        if ((await b.node.data.Status) !== 4) {
          const cancel = rt.hitPoint(rt.inside(dialog,'msgbox;tlb;no'));
          return cancel ? {refusal:'ML_REPORT_RELOAD_REQUIRES_EXECUTION',cancel} : null;
        }
        if (!proof || !entry) return null;
        proof.dialog = dialog;
        proof.refreshing = proof.wasReady && entry.FStatus !== 4;
        watchReload(proof,entry,model);
        return result;
      }
      if (!proof?.dialog || rt.visible(proof.dialog)) return null;
      proof.closedAt ??= Date.now();
      if (!entry) return null;
      if (entry.FStatus !== 4) proof.refreshing = true;
      const settled = ()=>entry.FStatus === 4 && !proof.networkPending.size && !proof.methodPending
        && !proof.networkFailed && !proof.methodFailed
        && !rt.all('.bg-notify-msg-color-error').some(el=>!proof.seenErrors.has(el));
      if (result !== true || !settled()) return false;
      const refreshed = ()=>proof.refreshing || entry !== proof.entry || entry.FView !== proof.view
        || proof.methodDone || proof.networkDone;
      if (!refreshed() && Date.now() - proof.closedAt < 2800) return false;
      // Reading the node state can itself use RPC. Recheck the proof once it settles.
      if ((await b.node.data.Status) !== 4 || readEntry() !== entry || !settled()
        || rt.classifyOverlays().hasBlockingOverlay) return false;
      const reloaded = Boolean(refreshed());
      proof.cleanup();
      return reloaded ? {reloaded:true} : {reloaded:false,unchanged:true};
    }
  }

  function watchReload(proof,entry,model) {
    const undo = [];
    proof.cleanup = ()=>{
      for (const restore of undo.splice(0).reverse()) restore();
    };
    proof.seenErrors = new Set(rt.all('.bg-notify-msg-color-error'));
    proof.networkPending = new Set();
    proof.methodPending = 0;
    for (const key of ['FStatus','FView']) {
      const original = Object.getOwnPropertyDescriptor(entry,key);
      if (!original?.configurable || !original.writable && !original.set) continue;
      const data = Object.hasOwn(original,'value');
      let value = original.value;
      const read = ()=>data ? value : original.get?.call(entry);
      const set = next=>{
        const before = read();
        if (data) value = next;
        else original.set.call(entry,next);
        const after = read();
        if (key === 'FStatus' ? after !== 4 : after !== before) proof.refreshing = true;
      };
      Object.defineProperty(entry,key,{configurable:true,enumerable:original.enumerable,get:read,set});
      undo.push(()=>{
        if (Object.getOwnPropertyDescriptor(entry,key)?.set === set)
          Object.defineProperty(entry,key,data ? {...original,value} : original);
      });
    }
    const cardArgs = [entry,entry.FId,entry.FData,entry.FViewNode].filter(value=>value != null);
    const updateArgs = [...cardArgs,entry.FView,view,q.node_id].filter(value=>value != null);
    const matchesArgs = (args,targets)=>args.flat().some(arg=>targets.includes(arg));
    const watchMethod = (key,observe)=>{
      const method = model?.[key];
      if (typeof method !== 'function') return;
      const own = Object.getOwnPropertyDescriptor(model,key);
      if (own && !own.configurable && !own.writable) return;
      const wrapped = function(...args) {return observe(method,this,args);};
      const descriptor = own && Object.hasOwn(own,'value') ? {...own,value:wrapped}
        : {configurable:true,enumerable:own?.enumerable ?? false,writable:true,value:wrapped};
      Object.defineProperty(model,key,descriptor);
      undo.push(()=>{
        if (Object.getOwnPropertyDescriptor(model,key)?.value !== wrapped) return;
        if (own) Object.defineProperty(model,key,own);
        else delete model[key];
      });
    };
    watchMethod('UpdateVisualizerAsync',(method,receiver,args)=>{
      const cards = args.length ? [] : Object.values(model.FReportCards ?? {});
      const targeted = args.length ? matchesArgs(args,updateArgs)
        : model.GetOneSelectedCard?.() === entry || (cards.length === 1 && cards[0] === entry);
      if (!targeted) return method.apply(receiver,args);
      proof.methodPending++;
      const finish = failed=>{
        proof.methodPending--;
        if (failed) proof.methodFailed = true;
        else proof.methodDone = true;
      };
      try {
        const result = method.apply(receiver,args);
        if (typeof result?.then === 'function') result.then(()=>finish(false),()=>finish(true));
        else finish(false);
        return result;
      } catch (error) {
        finish(true);
        throw error;
      }
    });
    watchMethod('DoReportStatusChanged',(method,receiver,args)=>{
      if (args.length ? matchesArgs(args,cardArgs) : model.GetOneSelectedCard?.() === entry)
        proof.refreshing = true;
      return method.apply(receiver,args);
    });

    const ajax = globalThis.Ext?.Ajax;
    if (!ajax?.on || !ajax?.un) return;
    const identifierPatterns = ids=>ids
      .filter(id=>typeof id === 'string' ? id.trim() : Number.isFinite(id))
      .map(id=>{
        const literal = String(id).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
        return new RegExp('(?:^|[^\\w-])'+literal+'(?=$|[^\\w-])','i');
      });
    const cardIds = card=>[card.FId,card.FData?.__ObjectId,card.view_guid];
    const targetIds = identifierPatterns([...cardIds(entry),view,q.view_guid]);
    const matchesRequest = options=>{
      if (!options) return false;
      const payload = [options.url,options.params,options.jsonData,options.rawData].map(value=>{
        if (typeof value !== 'string') {
          try { return JSON.stringify(value); } catch { return ''; }
        }
        try { return decodeURIComponent(value); } catch { return value; }
      }).join(' ');
      return targetIds.some(pattern=>pattern.test(payload));
    };
    const pending = proof.networkPending;
    const listeners = {
      beforerequest:(_connection,options)=>{if (matchesRequest(options)) pending.add(options);},
      requestcomplete:(_connection,response,options)=>{
        if (!pending.delete(options)) return;
        if (response?.status >= 400) proof.networkFailed = true;
        else proof.networkDone = true;
      },
      requestexception:(_connection,_response,options)=>{
        if (pending.delete(options)) proof.networkFailed = true;
      },
    };
    for (const [event,listener] of Object.entries(listeners)) {
      ajax.on(event,listener);
      undo.push(()=>ajax.un(event,listener));
    }
  }
  if (['reports_navigation','scenario_tree_return','report_hide_menus','report_has_card','graph',
    'owned_surface','source','reload_yes'].includes(step) || step.startsWith('report_'))
    return chartSurface(rt,state,reportSurface);

  const scrollPoint = (el,options)=>{
    const point = rt.hitPoint(el,options);
    if (point || !rt.visible(el)) return point;
    el.scrollIntoView?.({block:'nearest',inline:'nearest'});
    return rt.hitPoint(el,options);
  };
  if (step === 'enter_chart') return chartSurface({...rt,hitPoint:scrollPoint},state,reportSurface);
  if (['button_state','button_point','rename_field','delete_yes','message_ok','clean_views','card_name',
    'card_renamed','cloned','paste_menu','paste_port','deleted'].includes(step))
    return chartSurface(rt,state,reportSurface);
  let overlay = rt.classifyOverlays();
  let clear = !overlay.hasBlockingOverlay;
  const leavingViews = step === 'views_crumb' || step === 'scenario_crumb';
  if ((step === 'scenario_crumb' && !task.kind) || (leavingViews && clear && task.kind !== 'cluster_profiles'))
    return chartSurface(rt,state,reportSurface);
  if (step === 'ml_remember' || step === 'ml_recover') {
    const prepare = globalThis.__loginomDockPreparationV1?.receipts?.get(task.sourceOperation);
    const binding = prepare?.chartManageBinding;
    if (binding?.node?.FGuid !== q.node_id
      || !(await chartSurface(rt,{...state,step:'graph'},reportSurface)
        || await chartSurface(rt,{...state,step:'owned_surface'},reportSurface))) return null;
    const model = binding.session.controller.FController;
    const proof = prepare.mlVisualizerProof;
    const result = step === 'ml_remember' ? arg : proof?.receipt;
    const card = model.FViewDescList?.[model.FActiveViewGuid]?.BaseView;
    const scope = card?.FView?.el?.dom;
    if (['duplicates','cluster_profiles'].includes(task.kind) && model.FActiveViewGuid === result?.output?.data?.view_guid
      && card?.constructor?.name === vendors[task.kind][1] && rt.visible(scope)) {
      const ui = controls(rt,scope,card);
      overlay = ui.localOverlays([scope,ui.dom(ui.cmp('pnlDetailing'))]);
      clear = !overlay.hasBlockingOverlay;
    }
    const empty = result?.output?.data?.ready === false && model.FActiveViewGuid === result.output.data.view_guid
      && card?.FStatus === 2 && !overlay.dialogs.length && !overlay.menus.length
      && overlay.blockingMasks.every(mask=>scope?.contains(mask) && !rt.text(mask));
    if (!clear && !empty) return null;
    if (step === 'ml_remember') {
      prepare.mlVisualizerProof = {id:task.operationId,key:task.key,request:JSON.stringify(q),model,receipt:arg};
      return true;
    }
    rt.need(proof?.id === task.operationId && proof.key === task.key && proof.request === JSON.stringify(q)
      && proof.model === model,'ML visualizer result unavailable');
    return proof.receipt;
  }
  const session = rt.requireSession({allowNested:true});
  const {app,active,workflow,model,prefix,prepare} = session;
  const tag = el=>el?.getAttribute('data-tid') ?? '';
  if (step === 'bind_ml_graph') {
    const diagram = active === workflow && model instanceof app.ModelForm ? model.FDiagram : null;
    const graph = diagram?.FmxGraph;
    const canvas = graph?.container;
    if (!clear || !rt.visible(canvas) || tag(canvas) !== prefix+';ModelForm;cmpDiagram') return null;
    const node = rt.one(diagram.FNodes.FCollection.filter(row=>row.FGuid === q.node_id),'ML visualizer node');
    if (!node) return {refusal:'VISUALIZER_PREFLIGHT'};
    const drawing = graph.view.getState(node.FCell)?.shape?.node;
    const tid = tag(drawing);
    if (!tid.startsWith(prefix+';Graph;') || !canvas.contains(drawing)) return null;
    prepare.chartManageBinding = {id:task.operationId, session, packageFile:session.pkg.PackageFileName, node, drawing, tid};
    return true;
  }
  const b = prepare.chartManageBinding;
  if (!b || b.node.FGuid !== q.node_id) return null;
  if (['select_node','launch'].includes(step) && b.id === task.operationId) {
    return chartSurface(rt,state,reportSurface);
  }
  const root = model?.FView?.el?.dom;
  if (model?.constructor?.name !== 'ViewsForm' || !rt.visible(root) || tag(root) !== prefix+';ViewsForm'
    || model.FModelNode !== b.node.data) {
    return step === 'scenario_crumb' && clear ? chartSurface(rt,state,reportSurface) : null;
  }

  const ports = Object.entries(model.FPortList ?? {}).filter(([id,port])=>
    [0,1].includes(port.Type) && tag(port.Panel?.el?.dom) === tag(root)+';cntPorts;'+id);
  const component = rt.one(ports.filter(([,port])=>port.Type === 1),'component port');
  const entries = Object.entries(model.FViewDescList ?? {});
  const kind = desc=>Object.keys(vendors).find(id=>desc.Vendor?.constructor?.name === vendors[id][1]+'Vendor');
  const rows = ([portGuid,port])=>entries.filter(([,desc])=>desc.PortPanel === port.Panel).map(([id,desc])=>{
    const card = desc.ViewerCard?.FView?.el?.dom;
    const label = card && rt.one(rt.all('[data-tid]',card).filter(el=>tag(el).endsWith(';dspViewerDisplayName')));
    return {view_guid:id, port_guid:portGuid, kind:kind(desc) ?? 'other', name:rt.text(label).slice(0,256)};
  });
  const activeDesc = model.FViewDescList?.[model.FActiveViewGuid];
  const base = activeDesc?.BaseView;
  const scope = base?.FView?.el?.dom;
  const ownedDetail = task.kind && activeDesc && component && activeDesc.PortPanel === component[1].Panel
    && kind(activeDesc) === task.kind && base?.constructor?.name === vendors[task.kind][1] && scope && root.contains(scope)
    && rt.visible(scope);

  if (ownedDetail && ['duplicates','cluster_profiles'].includes(task.kind)) {
    const ui = controls(rt,scope,base);
    const localOverlays = ()=>ui.localOverlays([scope,ui.dom(ui.cmp('pnlDetailing'))]);
    overlay = localOverlays();
    clear = !overlay.hasBlockingOverlay;
    if (clear && leavingViews) {
      if (task.kind === 'cluster_profiles' && base.FStatus === 4) {
        await detail(rt,{...state,step:'detail_clear_selection',base,scope,overlay,binding:b},controls,window);
      }
      return chartSurface({...rt,classifyOverlays:localOverlays},state,reportSurface);
    }
  }
  if (step === 'scenario_crumb' || (step === 'views_crumb' && clear))
    return chartSurface(rt,state,reportSurface);
  if (step === 'ml_cleanup_settled') {
    if (b.id !== task.operationId || !b.mlClosing || b.mlClosing()) return false;
    delete b.mlClosing;
    return true;
  }

  // The untrained view can have its own empty-grid mask. Foreign overlays still block.
  const empty = base?.FStatus === 2 && !overlay.dialogs.length && !overlay.menus.length
    && overlay.blockingMasks.every(mask=>scope?.contains(mask) && !rt.text(mask));
  if (step === 'views_crumb' && empty) {
    return chartSurface({...rt,classifyOverlays:()=>({...overlay,hasBlockingOverlay:false})},state,reportSurface);
  }
  if (step === 'ml_resume') {
    if (!ownedDetail || !clear && !empty || q.view_guid && model.FActiveViewGuid !== q.view_guid) return null;
    if (!q.view_guid && rows(component).filter(row=>row.kind === task.kind).length !== 1) return null;
    b.id = task.operationId;
    b.port = component[0];
    return model.FActiveViewGuid;
  }
  if (b.id !== task.operationId) return null;
  if (step === 'ml_node_execution_state') return {executed:(await b.node.data.Status) === 4};
  if (step === 'ml_ready') {
    if (!ownedDetail || model.FActiveViewGuid !== view || !clear && !empty) return null;
    return readiness();
  }
  if ((step.startsWith('detail_') || step === 'ml_cancel_dialog') && detail && ownedDetail
    && model.FActiveViewGuid === view && base.FStatus === 4) {
    if (step === 'ml_cancel_dialog' && b.mlClosing) return {};
    const result = await detail(rt,{...state,base,scope,overlay,binding:b},controls,window);
    if (step !== 'ml_cancel_dialog' || !result?.open) return result;
    b.mlClosing = result.open;
    return {point:result.point};
  }

  if (step === 'ml_inventory') {
    if (!clear || model.FActiveViewGuid || !model.FCardsContextMenu) return null;
    const selected = arg && arg !== 'component' ? ports.find(([id])=>id === arg) : component;
    b.ports = Object.fromEntries(ports.map(([id])=>[id,id]));
    b.port = selected?.[0];
    const inventory = {cards:selected ? rows(selected) : [], ids:entries.map(([id])=>id), port_guid:b.port,
      ports:ports.map(port=>({port_guid:port[0], type:port[1].Type, cards:rows(port)}))};
    if (!selected && arg && arg !== 'component') return {refusal:'VISUALIZER_PORT_NOT_FOUND'};
    if (!selected && task.kind) return {refusal:'VISUALIZER_COMPONENT_PORT_REQUIRED'};
    return inventory;
  }
  const selected = ports.find(([id])=>id === b.port);
  const portRoot = selected?.[1].Panel.el.dom;
  const tree = model.Items?.pnlVendors;
  const treeRoot = tree?.el?.dom;
  const vendorIcon = id=>'bg-vendor-icon-'+vendors[id]?.[0];
  const findVendor = id=>{
    const treeView = tree?.getView?.();
    const labels = rt.all('[data-tid]',treeRoot).filter(el=>tag(el).endsWith(';TreeText'));
    return rt.one(labels.filter(el=>{
      const row = el.closest?.('.x-grid-item');
      const record = row && treeView?.getRecord?.(row);
      return record?.data?.iconCls === vendorIcon(id) ||
        Boolean((row ?? el.parentElement)?.querySelector?.('.'+vendorIcon(id)));
    }),id);
  };
  if (step === 'ml_catalog' || step === 'ml_vendor') {
    if (!clear || model.FActiveViewGuid || !treeRoot || !rt.visible(treeRoot)) return null;
    if (step === 'ml_catalog') return Object.entries(vendors).map(([id,value])=>
      ({kind:id,name:value[2],available:Boolean(findVendor(id))}));
    const vendor = findVendor(arg);
    return vendor ? scrollPoint(vendor) : {refusal:'VISUALIZER_VENDOR_UNAVAILABLE'};
  }
  if (step === 'ml_expand_catalog') {
    if (!clear || !treeRoot || !rt.visible(treeRoot)) return null;
    const rootNode = tree.getStore?.()?.getRoot?.() ?? tree.getRootNode?.();
    const vendorBranch = rootNode?.findChild?.('text','Визуализаторы',true);
    const branch = vendorBranch?.findChild?.('text','Общие');
    if (branch) {
      for (const node of [vendorBranch,branch]) {
        if (node.isExpanded?.() === false) node.expand();
        if (node.isExpanded?.() === false) return null;
      }
      return true;
    }
    const general = rt.one(rt.all('[data-tid]',treeRoot)
      .filter(el=>tag(el).endsWith(';TreeText') && rt.text(el) === 'Общие'),'common vendors');
    const node = tree.getView?.()?.getRecord?.(general?.closest?.('.x-grid-item'));
    if (node?.isExpanded?.() === false) node.expand();
    return true;
  }
  if (step === 'ml_add') {
    if (!clear || model.FActiveViewGuid || !portRoot) return null;
    const selection = tree?.getSelectionModel?.()?.getSelection?.();
    if (selection?.length !== 1 || !selection[0].data.vendor
      || selection[0].data.iconCls !== vendorIcon(arg)) return null;
    return scrollPoint(rt.one(rt.all('[data-tid]',portRoot)
      .filter(el=>/;ViewerAddCard(?:-\d+)?$/.test(tag(el))),'component add tile'));
  }
  if (step === 'ml_added') {
    const incompatible = await chartSurface(rt,{...state,step:'message_ok',arg:'incompatible'},reportSurface);
    if (incompatible && entries.every(([id])=>arg.before.includes(id))) return {incompatible};
    if (!clear && !empty) return null;
    const added = entries.filter(([id])=>!arg.before.includes(id));
    if (!added.length) return null;
    rt.need(added.length === 1 && entries.length === arg.before.length + 1
      && kind(added[0][1]) === arg.kind && added[0][1].PortPanel === selected?.[1].Panel,
    'Unexpected ML visualizer add result');
    return {view_guid:added[0][0]};
  }
  if (step === 'ml_rename_done') {
    const editor = rt.all('[data-tid$=";fldDisplayName"]',root).find(rt.visible);
    if (editor || !clear || !selected) return null;
    return rows(selected).some(row=>row.view_guid === arg.id && row.name === arg.name);
  }
  if (step === 'ml_status') {
    if (!clear && !empty || !activeDesc || model.FActiveViewGuid !== view
      || activeDesc.PortPanel !== selected?.[1].Panel || base?.constructor?.name !== vendors[kind(activeDesc)]?.[1]
      || !rt.visible(scope) || !root.contains(scope)) return null;
    return readiness();
  }
  async function readiness() {
    if (base.FStatus === 4) return {ready:true};
    if (base.FStatus === 2 && (await b.node.data.Status) !== 4) return {ready:false};
    return null;
  }
  if (step === 'ml_clipboard') {
    if (!clear || model.FActiveViewGuid) return null;
    const clipboard = globalThis.bg?.viewers?.common?.ModelViewsClipboard;
    if (!clipboard?.GetBuffer || !clipboard?.SetBuffer) return {empty:true};
    const buffer = clipboard.GetBuffer();
    if (buffer?.Cut) clipboard.SetBuffer(buffer);
    if (!buffer?.Nodes?.length) return {empty:true};
    const ids = await Promise.all(buffer.Nodes.map(node=>node.get_Guid?.()));
    if (ids.some(id=>typeof id !== 'string')) return null;
    if (arg && (Boolean(buffer.Cut) !== arg.cut || ids.length !== arg.ids.length
      || !arg.ids.every(id=>ids.includes(id)))) return null;
    const bg = globalThis.bg;
    if (buffer.WorkFlow && bg.selectAsyncValue && bg.objectId) {
      await bg.selectAsyncValue(buffer.WorkFlow,wf=>[bg.objectId(wf)],()=>{});
    }
    if (arg) {
      prepare.mlClipboard = {ids,workflow:buffer.WorkFlow,
        kinds:ids.map(id=>kind(model.FViewDescList?.[id] ?? {}))};
    }
    const proof = prepare.mlClipboard;
    const known = proof && proof.workflow === buffer.WorkFlow && ids.length === proof.ids.length
      && ids.every(id=>proof.ids.includes(id));
    const incompatible = Boolean(known && selected?.[1].Type === 0 && proof.kinds.every(Boolean));
    return {ids,cut:Boolean(buffer.Cut),incompatible};
  }
  if (step === 'ml_deleted_exactly') {
    return clear && model.FViewDescList && entries.length === arg.length
      && arg.every(id=>Object.hasOwn(model.FViewDescList,id));
  }
  if (step === 'ml_deleted_all') return clear && model.FViewDescList && entries.length === 0;
  if (step === 'ml_pasted') {
    const modal = await chartSurface(rt,{...state,step:'message_ok',arg:'incompatible'},reportSurface);
    if (modal) return {incompatible:modal};
    if (!clear || !selected) return null;
    const ids = rows(selected).map(row=>row.view_guid);
    const added = ids.filter(id=>!arg.before.includes(id));
    if (added.length >= arg.clip.ids.length) return {ids:added};
    const warning = overlay.infoToasts.some(toast=>!b.pasteSeenToasts?.has(toast) && /не\s*совместим/i.test(rt.text(toast)));
    if (warning) return {ids:added};
    if (added.length) {
      const now = Date.now();
      const last = b.partialPaste;
      if (!last || last.ids.length !== added.length || added.some(id=>!last.ids.includes(id)))
        b.partialPaste = {ids:added,since:now};
      return now - b.partialPaste.since >= 350 ? {ids:added} : null;
    }
    b.partialPaste = null;
    const paste = model.Items?.btnPaste;
    const consumed = paste?.disabled === true || paste?.isDisabled?.() === true;
    if (arg.clip.incompatible && (!arg.clip.cut || consumed)) return {ids:[]};
    if (arg.clip.cut && arg.clip.ids.every(id=>ids.includes(id)) && consumed)
      return {ids:arg.clip.ids};
    return null;
  }
  return chartSurface(rt,state,reportSurface);
}

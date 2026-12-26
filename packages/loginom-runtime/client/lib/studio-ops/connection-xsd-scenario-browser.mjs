export async function xsdScenarioSurface(rt,args) {
  const {task,step} = args;
  const {requireSession,need,visible,classifyOverlays,hitPoint,one,native,inside,exact,text,all,readCompleteStoreRows} = rt;
  const restorePaletteAnimation = palette=>{
    if (palette.view) palette.view.animate = palette.animate;
    if (palette.accordionLayout) palette.accordionLayout.animate = palette.accordionAnimate;
  };
  if (step==='palette_release') {
    // Restore the retained view even if the operation exhausted its deadline or lost the active tab.
    const prep = globalThis.__loginomDockPreparationV1;
    const state = prep?.receipts?.get(task.sourceOperation)?.xsdScenario;
    const palette = state?.palette;
    if (prep?.document===document && prep.id===task.documentId && state?.operationId===task.operationId && palette)
      restorePaletteAnimation(palette);
    return true;
  }
  const session = requireSession({writable:task.writable,allowNested:true});
  const {prepare,model,active,prefix,app} = session;
  const request = task.parameters;
  const diagram = model?.FDiagram, graph = diagram?.FmxGraph;
  const clear = ()=>!classifyOverlays().hasBlockingOverlay;
  const drawing = item=>item && graph?.view.getState(item.FCell)?.shape?.node;
  const tag = element=>element?.getAttribute('data-tid');
  const ports = node=>node.FPorts.flatMap(group=>group.FCollection);
  const xsdIcon = 'bg-vendor-icon-xsdfilesconnection';
  const outputName = 'Output_Connection-0';
  const portName = port=>tag(drawing(port))?.split(';').at(-1);
  const outputPort = node=>ports(node).find(port=>port.FType===1 && port.FSubType===6
    && (port.FPortIndex===0 || portName(port)===outputName));
  const controls = node=>ports(node).find(port=>port.FType===0 && (port.FSubType===3 || port.FSubType===4
    || port.FName==='ControlVariables' || /^Input_(?:Var-\d+|ControlVar)$/.test(portName(port)??'')));
  const modelNode = node=>node.GetData?.()??node.data;
  const lastActivationError = async data=>{
    if (typeof data.GetLastActivateExceptionInfo!=='function' || typeof Out!=='function') return null;
    const ref = new Out(), time = new Out();
    if (!await data.GetLastActivateExceptionInfo(ref,time)) return null;
    const value = time.value??time.$??null;
    return {time:value instanceof Date?value.getTime():value,exception:ref.value??ref.$};
  };
  const exceptionMessages = async exception=>{
    const message = await exception?.Message;
    need(typeof message==='string' && message.trim(),'XSD_SCENARIO_UNCONFIRMED');
    const messages = [message];
    const children = await exception.InnerExceptions;
    if (Array.isArray(children)) {
      for (const child of children) messages.push(...await exceptionMessages(child));
    } else if (children) {
      const count = await (children.Count??children.get_Count?.());
      const item = children.Items??children.getItem;
      need(Number.isInteger(count) && count>=0 && (!count || typeof item==='function'),'XSD_SCENARIO_UNCONFIRMED');
      for (let i=0;i<count;i++) messages.push(...await exceptionMessages(await item.call(children,i)));
    }
    return messages;
  };
  const isXsd = node=>node?.FIconCls===xsdIcon && Boolean(outputPort(node));
  const isInheritanceNode = node=>{
    const {InheritedNode,GenericInheritedNode} = globalThis.mx?.node??{};
    return Boolean(globalThis.mx?.Graph?.IsInheritanceNode?.(node)
      || InheritedNode && node instanceof InheritedNode || GenericInheritedNode && node instanceof GenericInheritedNode
      || ['InheritedNode','GenericInheritedNode'].includes(node?.constructor?.name));
  };
  const isDerived = node=>isInheritanceNode(node) || Boolean(controls(node));
  const canvas = ()=>visible(graph?.container) && tag(graph.container)===prefix+';ModelForm;cmpDiagram';
  const status = (value, enumeration)=>{
    const names = {mnsNotInitialized:'unconfigured',mnsVendorMalfunction:'error',
      mnsInactive:'configured',mnsInactiveError:'error',mnsActive:'active'};
    const key = Object.keys(names).find(name=>enumeration?.[name]===value);
    need(key && Number.isInteger(value),'XSD_SCENARIO_UNCONFIRMED');
    return {value,name:names[key]};
  };
  const graphState = ()=>{
    const nodes = diagram?.FNodes?.FCollection, links = diagram?.FLinks?.FCollection;
    need(canvas() && Array.isArray(nodes) && nodes.length<=200 && Array.isArray(links) && links.length<=400,
      'XSD_SCENARIO_UNAVAILABLE');
    return {nodes,links};
  };
  const findNode = (id,xsd=false)=>{
    const candidates = graphState().nodes.filter(node=>node.FGuid===id);
    need(candidates.length===1 && (!xsd || isXsd(candidates[0])),'XSD_NODE_NOT_FOUND');
    return candidates[0];
  };
  const snapshot = ({nodes,links})=>({
    nodes:nodes.map(node=>node.FGuid).sort(),
    links:links.map(link=>[link.FGuid,link.FSourcePort.parent.FGuid,link.FSourcePort.FGuid,
      link.FTargetPort.parent.FGuid,link.FTargetPort.FGuid]).sort((a,b)=>a[0].localeCompare(b[0])),
  });
  const rectangle = ({FCell})=>{
    const {x,y,width,height} = FCell?.geometry??{};
    need([x,y,width,height].every(Number.isFinite) && width>0 && height>0,'XSD_SCENARIO_UNCONFIRMED');
    return {x,y,width,height};
  };
  const same = (left,right)=>JSON.stringify(left)===JSON.stringify(right);
  const cache = (from,to)=>diagram.FValidatedConnectionsCache?.FCache?.[from.FCell.id]?.[to.FCell.id];
  const xsdInput = async (target,from,tid)=>{
    const inputs = ports(target).filter(port=>port.FType===0 && port.FSubType===6);
    const named = await Promise.all(inputs.map(async port=>[port,await (port.FName??port.data?.Name)]));
    const matches = named.filter(([port,name])=>name==='XSDConnection'
      || (!name && /^Input_Connection-\d+$/.test(portName(port)??'') && cache(from,port)===true))
      .map(([port])=>port).filter(port=>!tid || [portName(port),tag(drawing(port))].includes(tid));
    need(matches.length===1,'XSD_INCOMPATIBLE_PORT');
    return matches[0];
  };
  const edges = ({FSourcePort:source,FTargetPort:target,FGuid})=>({
    source_node_id:source.parent.FGuid,target_node_id:target.parent.FGuid,link_id:FGuid,
    source_port:portName(source)??source.FName,target_port:portName(target)??target.FName,
  });
  const state = prepare.xsdScenario;
  if (step==='begin') {
    need(clear() && canvas() && (!task.writable || model.ReadOnly!==true),'XSD_SCENARIO_UNAVAILABLE');
    prepare.xsdScenario = {operationId:task.operationId,active,effect:false};
    return true;
  }
  const owned = state?.operationId===task.operationId;
  if (!owned && (step==='dismiss' || step==='settle')) return {clean:true,effect:false};
  const onScenario = owned && state.active===active && canvas();
  const ownedChild = ()=>{
    if (!owned || !state.ownerTree) return false;
    for (let node=active,depth=0;node && depth<8;node=node.ParentNode,depth++)
      if (node.ParentNode===state.ownerTree) return true;
    return false;
  };
  const form = model?.FView?.el?.dom;
  const wizard = owned && state.nodeData && model?.FModelNode===state.nodeData && ownedChild()
    && visible(form) && tag(form)===prefix+';WizrdMCF' ? form : null;
  const views = owned && state.nodeData && model?.FModelNode===state.nodeData && ownedChild()
    && visible(form) && tag(form)===prefix+';ViewsForm' ? form : null;
  const executing = owned && state.wizardExit==='btnExecute';
  if (owned && !onScenario && !wizard && !views && state.nodeData
    && (active===state.active || ownedChild())) return null;
  need(onScenario || wizard || views,'XSD_SCENARIO_UNCONFIRMED');
  const {action} = request;
  const menu = ()=>one(classifyOverlays().menus.filter(root=>/^mn(?:-\d+)?$/.test(tag(root)??'')));
  const enabled = element=>Boolean(visible(element) && native(element)?.disabled!==true
    && !element.disabled && !element.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]'));
  const click = element=>{
    need(enabled(element),'XSD_SCENARIO_UNAVAILABLE');
    element.click();
    return true;
  };
  const menuCommand = name=>{
    const root = menu();
    const overlay = classifyOverlays();
    return root && !overlay.dialogs.length && !overlay.blockingMasks.length
      ? inside(root,tag(root)+';'+name) : null;
  };
  const branchLabel = record=>record?.data?.text??record?.data?.Title??'';
  const collapsed = section=>Boolean(section?.collapsed);
  const panelTransitioning = panel=>Boolean(panel?.isCollapsingOrExpanding || panel?.el?.getActiveAnimation?.());
  const normalizeGuid = value=>typeof value==='string' && /^\{?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}?$/i.test(value)
    ? value.replace(/[{}]/g,'').toLowerCase() : null;
  const rememberGraph = ()=>{
    state.graph ??= graph;
    state.selection ??= graph.getSelectionCells?.();
    state.scroll ??= [graph.container.scrollLeft,graph.container.scrollTop];
    need(graph===state.graph,'XSD_SCENARIO_UNCONFIRMED');
  };
  const selected = cell=>{
    const cells = graph.getSelectionCells();
    return cells.length===1 && cells[0]===cell;
  };
  const answer = (messageText,cancel,prior)=>{
    const box = globalThis.Ext?.Msg, dialog = box?.el?.dom;
    const modelForm = tag(form)===prefix+';ModelForm' && form.contains(graph?.container)?form:null;
    const maskOwner = wizard??modelForm;
    const overlay = classifyOverlays({ownedWizard:maskOwner,expectedModal:dialog});
    if (!overlay.dialogs.length) return null;
    const manager = box?.zIndexManager??globalThis.Ext?.WindowManager;
    const backdrop = manager?.mask?.dom;
    const title = wizard?'Подтвердить':'Loginom '+(app?.Version??task.build);
    const message = box?.msg?.el?.dom;
    need(visible(dialog) && native(dialog)===box && overlay.dialogs.length===1 && overlay.dialogs[0]===dialog
      && !overlay.hasBlockingOverlay && overlay.masks.every(mask=>mask===maskOwner || mask===backdrop)
      && box.cfg && box.cfg!==prior && Number.isInteger(box.YESNO) && box.cfg.buttons===box.YESNO
      && (box.cfg.title??box.title)===title && visible(message) && dialog.contains(message)
      && text(message)===messageText,'XSD_SCENARIO_UNCONFIRMED');
    for (const [verb,caption] of [['yes',wizard?'Да':'Удалить'],['no','Нет']]) {
      const button = box.msgButtons?.[verb]?.el?.dom;
      const buttonTid = /^msgbox(?:-\d+)?;tlb;(yes|no)$/.exec(tag(button)??'');
      need(enabled(button) && dialog.contains(button) && buttonTid?.[1]===verb
        && text(button)===caption,'XSD_SCENARIO_UNCONFIRMED');
    }
    return box.msgButtons[cancel?'no':'yes'].el.dom;
  };
  const executionStatus = async ()=>{
    const baseline = state.executeBaseline, node = state.node;
    const root = visible(state.executeWizard)?state.executeWizard:null;
    if (root || !onScenario || node.FRunning) {
      const {foreignDialogs} = classifyOverlays({ownedWizard:root,expectedModal:root});
      need(foreignDialogs.every(el=>el.matches('.bg-notify-msg-color-error')),'XSD_SCENARIO_UNCONFIRMED');
      return null;
    }
    const data = await modelNode(node);
    need(graphState().nodes.includes(node) && data===baseline.data,'XSD_SCENARIO_UNCONFIRMED');
    const failure = await lastActivationError(data);
    const freshError = failure?.time!=null && (baseline.errorTime===null || failure.time>baseline.errorTime);
    const error = freshError?await node.GetErrorMsg?.():null;
    const label = node.Label?.GetValue?.();
    const message = freshError?await failure.exception?.Message:null;
    const errorReady = Boolean(error && message && label && node.Info?.FStatus?.FError);
    const errorProved = errorReady && error===label+': '+message;
    if (errorReady) need(errorProved,'XSD_SCENARIO_UNCONFIRMED');
    const nodeStatus = await data.Status, output = outputPort(node)?.FStatus;
    const current = requireSession({allowNested:true});
    need(current.model===model && current.active===state.active && graphState().nodes.includes(node),
      'XSD_SCENARIO_UNCONFIRMED');
    if (node.FRunning) return null;
    const overlay = classifyOverlays();
    const newToasts = all('.bg-notify-msg-color-error').filter(el=>!baseline.toasts.has(el));
    if (overlay.dialogs.length) {
      const [toast] = overlay.dialogs, component = native(toast);
      need(overlay.dialogs.length===1 && newToasts.length===1 && newToasts[0]===toast && tag(toast)==='toast'
        && toast.matches('.bg-notify-msg-color-error') && !toast.matches('.x-message-box,[aria-modal="true"]')
        && component?.el?.dom===toast && component.$className==='Ext.window.Toast' && component.modal!==true
        && component.title==='Ошибка' && component.iconCls==='bg-icon-info-negative','XSD_SCENARIO_UNCONFIRMED');
      const caption = inside(toast,'toast;cnt;cnt;cmp'), messages = inside(toast,'toast;cnt;cnt;MessagesView');
      const close = inside(toast,'toast;p.h;close');
      if (label && text(caption)) need(text(caption)===(label+':').replace(/\s+/g,' ').trim(),'XSD_SCENARIO_UNCONFIRMED');
      if (messages) need(messages.classList.contains('bg-error-messages'),'XSD_SCENARIO_UNCONFIRMED');
      if (!errorProved || !text(caption) || !text(messages) || !enabled(close)) return null;
      const expected = await exceptionMessages(failure.exception);
      const rendered = text(messages);
      let offset = 0;
      for (const [index,entry] of expected.entries()) {
        const part = entry.replace(/\s+/g,' ').trim();
        // MessagesView renders line breaks as BR elements, which textContent omits.
        const position = rendered.indexOf(part,offset);
        const withoutBreaks = entry.replace(/\r?\n/g,'').replace(/\s+/g,' ').trim();
        const match = position>=0?position:rendered.indexOf(withoutBreaks,offset);
        if (match<0 && index>0 && all('.bg-error-item',messages).length<expected.length) return null;
        need(match>=0,'XSD_SCENARIO_UNCONFIRMED');
        offset = match+(position>=0?part.length:withoutBreaks.length);
      }
      if (overlay.menus.length || overlay.blockingMasks.length) return null;
      need(!state.executeToast || state.executeToast===toast,'XSD_SCENARIO_UNCONFIRMED');
      if (!state.executeToast) {
        state.executeToast = toast;
        click(close);
      }
      return null;
    }
    if (overlay.hasBlockingOverlay || newToasts.length || freshError && !errorProved || !Number.isInteger(nodeStatus) || !Number.isInteger(output)
      || nodeStatus===baseline.status && output===baseline.output && !errorProved) return null;
    return {nodeStatus,output};
  };
  const suffix = (root,name)=>root && one(all('[data-tid]',root).filter(element=>tag(element)?.endsWith(';'+name)),name);
  const picker = wizard && state.pickerRequested ? one(exact('OpenDialogForm').filter(visible)) : null;
  const wizardUiReady = (dialog=wizard)=>wizard
    && !classifyOverlays({ownedWizard:wizard,expectedModal:dialog}).hasBlockingOverlay
    && (dialog!==wizard || [...document.querySelectorAll('[data-tid="OpenDialogForm"]')].every(element=>{
      const fileForm = native(element);
      return fileForm?.isVisible?.()===false && globalThis.Ext?.WindowManager?.getActive?.()!==fileForm;
    }));
  const wizardGrid = ()=>{
    const root = suffix(wizard,'grdXsdFiles'), table = native(suffix(root,'tbl'));
    return table?.ownerGrid??table??native(root);
  };
  const lockQueueIdle = scopes=>scopes.every(scope=>!scope || Object.getOwnPropertySymbols(scope)
    .every(sym=>sym.description!=='LockQueue' || scope[sym]?.IsEmpty!==false));
  const wizardReady = (grid=wizardGrid())=>{
    if (!wizardUiReady()) return false;
    const activeWizard = model?.FActiveWizard, wizardView = native(wizard);
    const scopes = [model,model?.FView,model?.View,model?.GetUserFormView?.(),activeWizard,
      activeWizard?.View,activeWizard?.GetUserFormView?.(),model?.FChildWizard,wizardView];
    for (let owner=grid;owner && owner!==wizardView;owner=owner.ownerCt) scopes.push(owner);
    return lockQueueIdle(scopes);
  };
  const field = (root,name)=>native(suffix(root,name));
  const setValue = (component,value)=>{
    if (component?.getValue?.()===value) return;
    need(enabled(component?.el?.dom) && !component.readOnly && typeof component.setValue==='function',
      'XSD_SCENARIO_UNAVAILABLE');
    component.setValue(value);
    need(component.getValue()===value,'XSD_SCENARIO_UNCONFIRMED');
  };
  const wizardButton = name=>{
    const button = suffix(wizard,name);
    need(enabled(button),'XSD_SCENARIO_UNAVAILABLE');
    if (['btnDone','btnExecute'].includes(name)) state.effect = true;
    if (['btnDone','btnExecute','btnView','btnClose'].includes(name)) {
      state.wizardExit = name;
      state.closePrior = globalThis.Ext?.Msg?.cfg;
    }
    if (name==='btnExecute') state.executeWizard = wizard;
    return click(button);
  };
  const returnFromViews = async ()=>{
    if (!views || !clear() || state.viewReturned) return null;
    const crumb = one(all('[data-tid]').filter(el=>tag(el)?.startsWith(prefix+';cnrNaviMode;')
      && native(el)?._node?.data?.node===state.active),'scenario breadcrumb');
    if (enabled(crumb)) {state.viewReturned = true; return click(crumb);}
    const {controller} = session;
    const record = controller.FMapStore?.GetNodeByRef(state.active);
    if (record?.data?.node!==state.active) return null;
    state.viewReturned = true;
    await controller.SetNode(record);
    return true;
  };
  const finishClose = ()=>{
    if (!wizard || state.wizardExit!=='btnClose' || state.closeAnswered || !classifyOverlays({ownedWizard:wizard}).dialogs.length)
      return;
    const button = answer('Вы действительно хотите закрыть мастер настройки?',false,state.closePrior);
    if (button) { state.closeAnswered = true; click(button); }
  };
  if (step==='dismiss') {
    if (state.removal?.issued && !state.removal.answered) {
      const button = answer(state.removal.message,true,state.removal.prior);
      if (button && selected(state.removal.item.FCell)) {
        state.removal.answered = true;
        state.removal.cancelled = true;
        click(button);
      }
    }
    if (views) await returnFromViews();
    return {menu:state.menuOpened && Boolean(menu())};
  }
  if (step==='settle') {
    if (views) {
      await returnFromViews();
      return null;
    }
    if (picker) {
      const cancel = suffix(picker,'btnCancel');
      if (state.cancelledPicker!==picker && wizardUiReady(picker) && enabled(cancel)) {
        state.cancelledPicker = picker;
        click(cancel);
      }
      return null;
    }
    if (executing && !await executionStatus()) return null;
    if (wizard && !state.wizardExit && wizardReady()) wizardButton('btnClose');
    finishClose();
    if (!clear() || !onScenario || graph.isMouseDown || graph.connectionHandler?.first) return null;
    const palette = state.palette;
    if (palette) {
      const expanded = [...palette.expanded];
      if (palette.tree.getStore()?.isLoading?.() || expanded.some(record=>record.data.loading)) return null;
      for (const record of expanded.reverse()) if (record.isExpanded()) record.collapse(false);
      if (palette.activeSection && collapsed(palette.activeSection)) palette.activeSection.expand(false);
      else if (palette.sectionClosed && !collapsed(palette.section)) palette.section.collapse(null,false);
      if (palette.accordionClosed && !collapsed(palette.accordion)) palette.accordion.collapse(null,false);
      if (palette.filter?.getValue()!==palette.filterValue) palette.filter.setValue(palette.filterValue);
      if (collapsed(palette.section)!==palette.sectionClosed || collapsed(palette.accordion)!==palette.accordionClosed
        || collapsed(palette.activeSection) || expanded.some(record=>record.isExpanded())
        || [palette.accordion,palette.section,palette.activeSection].some(panelTransitioning)
        || palette.filter?.getValue()!==palette.filterValue) return null;
      restorePaletteAnimation(palette);
      state.palette = null;
    }
    if (state.graph) {
      need(state.graph===graph,'XSD_SCENARIO_UNCONFIRMED');
      const [left,top] = state.scroll;
      if (Number.isFinite(left)) graph.container.scrollLeft = left;
      if (Number.isFinite(top)) graph.container.scrollTop = top;
      if (state.selection) graph.setSelectionCells(state.selection.filter(cell=>graph.getModel?.()?.contains(cell)
        ?? [...graphState().nodes,...graphState().links].some(item=>item.FCell===cell)));
    }
    if (state.removal?.cancelled && same(snapshot(graphState()),state.removal.before)) state.effect = false;
    return {clean:true,effect:state.effect};
  }
  if (step==='palette_open') {
    const items = model.Items;
    const tree = items?.pnlConnections, accordion = items?.pnlVendorsAccordeon, section = items?.pnlConnectionsContainer;
    need(clear() && tree?.getStore && accordion?.expand && section?.expand,'XSD_SCENARIO_UNAVAILABLE');
    const activeSection = [items.pnlVendorsContainer,items.pnlDerivedVendorsContainer,section]
      .find(panel=>panel?.collapsed===false);
    const filter = items.txtConnectionFilterField;
    const filterValue = filter?.getValue();
    const view = tree.getView?.();
    const accordionLayout = accordion.getLayout?.();
    const accordionClosed = collapsed(accordion), sectionClosed = collapsed(section);
    const busy = [accordion,section,activeSection].some(panelTransitioning);
    const accordionExpandRequested = accordionClosed && !busy;
    const sectionExpandRequested = !accordionClosed && sectionClosed && !busy;
    state.palette = {tree,view,animate:view?.animate,accordion,section,activeSection,filter,filterValue,
      accordionLayout,accordionAnimate:accordionLayout?.animate,expanded:new Set(),
      sectionClosed,accordionClosed,accordionExpandRequested,sectionExpandRequested};
    if (view) view.animate = false;
    if (accordionLayout) accordionLayout.animate = false;
    if (filterValue) filter.setValue('');
    if (accordionExpandRequested) accordion.expand(false);
    else if (sectionExpandRequested) section.expand(false);
    return true;
  }
  if (step==='palette_list') {
    const {palette} = state, {accordion,section,activeSection,tree} = palette;
    if (!clear()) return {blocked:'clear'};
    if ([accordion,section,activeSection].some(panelTransitioning)) return {blocked:'animation'};
    if (accordion.collapsed!==false) {
      if (!palette.accordionExpandRequested && accordion.expand) {
        palette.accordionExpandRequested = true;
        accordion.expand(false);
      }
      return {blocked:'accordion_collapsed'};
    }
    if (section.collapsed!==false) {
      // ExtJS ignores a section expand until the accordion finishes opening.
      if (!palette.sectionExpandRequested && section.expand) {
        palette.sectionExpandRequested = true;
        section.expand(false);
      }
      return {blocked:'section_collapsed'};
    }
    if (!visible(tree.el?.dom)) return {blocked:'palette_tree'};
    const store = tree.getStore(), root = store?.getRoot?.();
    if (!root?.data?.loaded || store.isLoading?.()) return {blocked:'palette_store'};
    const stack = [[root,[]]], rows = [];
    let visited = 0;
    while (stack.length) {
      const [record,parents] = stack.pop();
      need(++visited<=400 && parents.length<=12,'XSD_SCENARIO_UNAVAILABLE');
      const {data} = record;
      if ((data.IconCls??data.iconCls)===xsdIcon) {
        const [group,module] = parents;
        const local = branchLabel(group)==='Текущий модуль';
        const connection = data.node??data.Data;
        const candidate = data.connection_id??await data.modelNode?.Guid??await data.remoteNode?.Guid
          ??await connection?.Guid??await (await connection?.FConnectionNode)?.Guid
          ??data.connectionGuid??data.Guid??data.FGuid??data.id;
        const guid = normalizeGuid(candidate);
        const row = {scope:local?'current_module':'external_package',label:branchLabel(record)};
        if (guid) row.connection_id = guid;
        if (!local && group) row.package_name = branchLabel(group);
        if (!local && module) row.module_name = branchLabel(module);
        rows.push({row,record});
        continue;
      }
      if (data.leaf===true || record.isLeaf?.()) continue;
      if (!record.isExpanded()) {
        if (palette.expanded.has(record)) return null;
        palette.expanded.add(record);
        record.expand(false);
      }
      if (data.loading || !Array.isArray(record.childNodes) || !record.isExpanded()
        || (data.loaded===false && !record.childNodes.length)) return null;
      const ancestry = record===root?parents:[...parents,record];
      stack.push(...[...record.childNodes].reverse().map(child=>[child,ancestry]));
    }
    need(requireSession({writable:task.writable,allowNested:true}).model===model && palette.tree.getStore().getRoot()===root,
      'XSD_SCENARIO_UNCONFIRMED');
    const localIds = new Set(rows.filter(({row})=>row.scope==='current_module').map(({row})=>row.connection_id));
    const connections = rows.filter(({row})=>row.scope==='current_module'
      || !(row.connection_id && localIds.has(row.connection_id)));
    if (action==='list_palette') return {connections:connections.map(({row})=>row)};
    const selected = connections.filter(({row})=>['connection_id','label','package_name','module_name']
      .every(field=>request[field]===undefined || row[field]===(field==='connection_id'
        ? request[field].replace(/[{}]/g,'').toLowerCase() : request[field])));
    need(selected.length===1,selected.length?'XSD_PALETTE_AMBIGUOUS':'XSD_PALETTE_NOT_FOUND');
    const [{row,record}] = selected;
    palette.record = record;
    palette.connectionId = row.connection_id;
    palette.modelNode = record.data.modelNode??null;
    need(palette.connectionId || palette.modelNode,'XSD_SCENARIO_UNCONFIRMED');
    palette.tree.ensureVisible?.(record,{animate:false});
    return true;
  }
  if (step==='palette_point') {
    const {palette} = state, {tree,record,accordion,section,activeSection,lastPoint} = palette;
    palette.lastPoint = null;
    if (!clear()) return {blocked:'clear'};
    if (accordion.collapsed!==false) return {blocked:'accordion_collapsed'};
    if (section.collapsed!==false) return {blocked:'section_collapsed'};
    if ([accordion,section,activeSection].some(panelTransitioning)) return {blocked:'animation'};
    const view = tree.getView(), viewport = view.el?.dom;
    let row = view.getNode(record);
    if (!row || !viewport?.contains(row) || view.getRecord(row)!==record) return {blocked:'palette_row'};
    row.scrollIntoView?.({block:'nearest'});
    row = view.getNode(record);
    if (!row || !viewport.contains(row) || view.getRecord(row)!==record) return {blocked:'palette_row'};
    const viewRect = viewport.getBoundingClientRect(), rowRect = row.getBoundingClientRect();
    const top = Math.max(0,viewRect.y), bottom = Math.min(globalThis.innerHeight,viewRect.y+viewRect.height);
    const left = Math.max(0,viewRect.x), right = Math.min(globalThis.innerWidth,viewRect.x+viewRect.width);
    if (!(bottom>top && right>left && rowRect.height>0 && rowRect.width>0
      && rowRect.y>=top && rowRect.y+rowRect.height<=bottom
      && rowRect.x>=left && rowRect.x+rowRect.width<=right)) return {blocked:'viewport'};
    // hitPoint checks elementFromPoint against the current row before sharing coordinates.
    const point = hitPoint(row);
    if (!point) return {blocked:'hit_point'};
    if (point.x!==lastPoint?.x || point.y!==lastPoint?.y) {
      palette.lastPoint = point;
      return {blocked:'point_unstable'};
    }
    state.menuOpened = true;
    return point;
  }
  if (step==='palette_add') {
    const command = menuCommand(action==='add_reference'?'mniAddConnectionReferenceNode':'mniAddConnectionInheritedNode');
    if (!menu()) return null;
    const {tree,record} = state.palette, selection = tree.getSelectionModel?.().getSelection?.();
    need(selection?.length===1 && selection[0]===record && enabled(command),'XSD_SCENARIO_UNAVAILABLE');
    const before = graphState();
    need(before.nodes.length<200,'XSD_SCENARIO_UNAVAILABLE');
    const fixed = before.nodes.filter(node=>node!==diagram.GenericOutputNode);
    state.before = {nodes:[...before.nodes],graph:snapshot(before),fixed,rectangles:fixed.map(rectangle)};
    state.effect = true;
    return click(command);
  }
  if (step==='palette_proof') {
    if (!clear()) return null;
    const {nodes,links} = graphState(), before = state.before;
    const added = nodes.filter(node=>!before.nodes.includes(node));
    if (!added.length) return null;
    need(added.length===1 && before.nodes.every(node=>nodes.includes(node))
      && same(snapshot({nodes:before.nodes,links}),before.graph)
      && same(before.fixed.map(rectangle),before.rectangles),'XSD_SCENARIO_UNCONFIRMED');
    const [node] = added, derived = action==='add_derived';
    if (!isXsd(node) || portName(outputPort(node))!==outputName) return null;
    const reference = globalThis.mx?.Graph?.IsConnectionReferenceNode;
    need(derived ? isInheritanceNode(node) : !isInheritanceNode(node)
      && (typeof reference==='function'?globalThis.mx.Graph.IsConnectionReferenceNode(node)
        : node.constructor?.name==='ConnectionReferenceNode'),'XSD_SCENARIO_UNCONFIRMED');
    const port = derived ? node.GetInheritanceInputPort?.() : node.GetReferenceInputPort?.();
    const modelPort = await (port?.GetData?.()??port?.data);
    const inputLink = await modelPort?.InputLink;
    const upstream = await inputLink?.SourcePort;
    const parent = await upstream?.Parent;
    const card = await parent?.ParentNode;
    if (!card) return null;
    const {modelNode:expectedCard,connectionId} = state.palette;
    if (card!==expectedCard) {
      const guid = normalizeGuid(await card.Guid);
      if (connectionId && !guid) return null;
      need(connectionId && guid===connectionId,'XSD_SCENARIO_UNCONFIRMED');
    }
    const rect = rectangle(node);
    const occupied = before.nodes.map(rectangle);
    const free = ({x,y,width,height})=>occupied.every(other=>x+width+16<=other.x
      || other.x+other.width+16<=x || y+height+16<=other.y || other.y+other.height+16<=y);
    if (!free(rect)) {
      need(!state.placementSent && graph.isCellMovable(node.FCell),'XSD_SCENARIO_UNCONFIRMED');
      const snap = value=>Math.ceil(Math.max(value,64)/8)*8;
      const right = snap(Math.max(...occupied.map(r=>r.x+r.width+32)));
      const below = snap(Math.max(...occupied.map(r=>r.y+r.height+32)));
      const spot = [[right,snap(rect.y)],[snap(rect.x),below],[right,below],[64,below]]
        .find(([x,y])=>x>=64 && x<=10000 && y>=64 && y<=10000 && free({...rect,x,y}));
      need(spot,'XSD_SCENARIO_UNCONFIRMED');
      const [x,y] = spot;
      state.placementSent = true;
      graph.moveCells([node.FCell],x-rect.x,y-rect.y);
      return null;
    }
    const control = controls(node);
    return {node_id:node.FGuid,port:outputName,node_kind:derived?'derived':'reference',
      ...(derived?{has_control_variables_port:visible(drawing(control))}: {})};
  }
  if (step==='link_target') {
    if (!clear()) return null;
    rememberGraph();
    const vars = action==='link_control_variables';
    const source = findNode(request.source_node_id,!vars), target = findNode(request.target_node_id,vars);
    need(!source.FLocked && !target.FLocked,'XSD_SCENARIO_UNAVAILABLE');
    if (vars) need(isDerived(target),'XSD_INCOMPATIBLE_PORT');
    const variableOutputs = vars?ports(source).filter(port=>port.FType===1 && port.FSubType===3):[];
    // The scenario variables builtin has several outputs. Port 3 is package variables.
    const outputs = source.FIconCls==='bg-vendor-icon-modelvariables'
      ? variableOutputs.filter(port=>port.FName==='PackageVariables' || portName(port)==='Output_Var-3')
      : variableOutputs;
    const from = vars && outputs.length===1?outputs[0]:!vars?outputPort(source):null;
    need(from,'XSD_INCOMPATIBLE_PORT');
    const to = vars?controls(target):await xsdInput(target,from,request.target_port_tid);
    need(requireSession({allowNested:true}).model===model,'XSD_SCENARIO_UNCONFIRMED');
    if (vars && !visible(drawing(to))) {
      if (state.showedControl) return null;
      state.node = target;
      return {hidden_control:true};
    }
    const current = graphState(), occupied = current.links.filter(edge=>edge.FTargetPort===to);
    need(ports(source).includes(from) && ports(target).includes(to)
      && from.parent===source && to.parent===target,'XSD_INCOMPATIBLE_PORT');
    const existing = occupied.length===1 && occupied[0].FSourcePort===from;
    need(existing || cache(from,to)!==false,'XSD_INCOMPATIBLE_PORT');
    need(occupied.length===0 || existing || occupied.length===1 && !vars && request.retarget===true,
      'XSD_SCENARIO_UNAVAILABLE');
    need(existing || occupied.length || current.links.length<400,'XSD_SCENARIO_UNAVAILABLE');
    state.binding = {from,to,before:snapshot(current),previous:occupied[0],existing,
      targetTid:tag(drawing(to))??to.FName};
    return {existing};
  }
  if (step==='node_menu_point') {
    if (!clear()) return null;
    const node = state.node;
    need(graphState().nodes.includes(node) && !node.FLocked,'XSD_NODE_NOT_FOUND');
    if (!selected(node.FCell)) diagram.SelectItems([node],[]);
    if (!hitPoint(drawing(node))) graph.scrollCellToVisible?.(node.FCell);
    const point = hitPoint(drawing(node));
    if (point) state.menuOpened = true;
    return point;
  }
  if (step==='node_command') {
    if (!menu()) return null;
    const button = menuCommand(args.command);
    need(selected(state.node.FCell) && enabled(button),'XSD_SCENARIO_UNAVAILABLE');
    const method = {mniResetConfiguration:'OnResetConfiguration',mniUpdateConfiguration:'OnUpdateConfiguration'}[args.command];
    if (method) {
      const item = native(button), root = native(menu());
      need(typeof item?.handler==='function' && item.handler===model[method] && item.scope===model
        && typeof root?.hide==='function','XSD_SCENARIO_UNAVAILABLE');
      // ModelFormLock drops commands while its queue is busy.
      const scope = model.GetUserFormView?.()??model.View??model.FView;
      const ownSymbol = (object,name)=>object && Object.getOwnPropertySymbols(object).find(key=>key.description===name);
      const queues = scope?.[ownSymbol(scope,'LockQueues')];
      const queue = queues?.[ownSymbol(queues,'ModelFormQueue')];
      if (queue?.IsEmpty===false || queue?.FLast) return null;
      need(!state.nodeCommandDispatched,'XSD_SCENARIO_UNCONFIRMED');
      state.nodeCommandDispatched = state.effect = true;
      const pending = item.handler.call(model,item);
      root.hide();
      need(typeof pending?.then==='function','XSD_SCENARIO_UNCONFIRMED');
      await pending;
      return true;
    }
    state.effect = true;
    if (args.command==='mniShowControlVariablesPort') state.showedControl = true;
    return click(button);
  }
  if (['drag_points','drag_begin','drag_guard','drag_cancelled','link_proof'].includes(step)) {
    if (!clear()) return null;
    const {from,to,before,previous,existing,targetTid} = state.binding;
    const current = graphState(), observed = snapshot(current);
    need(graph===state.graph,'XSD_SCENARIO_UNCONFIRMED');
    if (step==='link_proof') {
      const matches = current.links.filter(edge=>edge.FSourcePort===from && edge.FTargetPort===to);
      if (!matches.length) return null;
      const [link] = matches;
      const keep = row=>row[0]!==link.FGuid && row[0]!==previous?.FGuid;
      need(matches.length===1 && current.links.filter(edge=>edge.FTargetPort===to).length===1
        && (existing?same(observed,before):same(observed.nodes,before.nodes)
        && same(observed.links.filter(keep),before.links.filter(row=>row[0]!==previous?.FGuid))
        && current.links.length===before.links.length+(previous?0:1)),'XSD_SCENARIO_UNCONFIRMED');
      return {source_node_id:from.parent.FGuid,target_node_id:to.parent.FGuid,target_port_tid:targetTid,
        linked:true,retargeted:Boolean(previous && !existing),link:edges(link)};
    }
    need(same(observed,before),'XSD_SCENARIO_UNCONFIRMED');
    const handler = graph.connectionHandler;
    if (step==='drag_cancelled') {
      if (graph.isMouseDown || handler?.first) return null;
      state.effect = state.binding.effectBeforeDrag;
      return true;
    }
    const validated = cache(from,to);
    need(validated!==false,'XSD_INCOMPATIBLE_PORT');
    if (step==='drag_begin') {
      state.binding.effectBeforeDrag = state.effect;
      state.effect = true;
      return true;
    }
    if (step==='drag_guard') {
      if (validated!==true || !graph.isMouseDown || !handler?.first
        || handler.previous?.cell!==from.FCell) return null;
      const targetEl = drawing(to);
      if (!visible(targetEl)) return null;
      const box = targetEl.getBoundingClientRect();
      const canvasBox = graph.container.getBoundingClientRect();
      const target = {x:box.x+box.width/2,y:box.y+box.height/2};
      if (!(box.width>0 && box.height>0 && target.x>=canvasBox.x && target.x<canvasBox.x+canvasBox.width
        && target.y>=canvasBox.y && target.y<canvasBox.y+canvasBox.height)) return null;
      if (!args.point || target.x!==args.point.x || target.y!==args.point.y) return {ready:false,point:target};
      if (handler.error==null && handler.marker?.validState?.cell===to.FCell) return {ready:true};
      return {ready:false,point:target,rehover:true};
    }
    for (const port of [from,to]) if (!hitPoint(drawing(port))) graph.scrollCellToVisible?.(port.FCell);
    const start = hitPoint(drawing(from)), end = hitPoint(drawing(to));
    return start && end?{from:start,to:end}:null;
  }
  if (step==='remove_select') {
    need(clear(),'XSD_SCENARIO_UNAVAILABLE');
    rememberGraph();
    const current = graphState(), deleting = action==='delete_node';
    const node = findNode(deleting?request.node_id:request.source_node_id,true);
    need(!node.FLocked,'XSD_SCENARIO_UNAVAILABLE');
    const from = outputPort(node), target = deleting?null:findNode(request.target_node_id);
    const to = target?await xsdInput(target,from):null;
    const links = current.links.filter(edge=>deleting
      ? edge.FSourcePort.parent===node || edge.FTargetPort.parent===node
      : edge.FSourcePort===from && edge.FTargetPort===to);
    if (!deleting) need(!target.FLocked && links.length===1,'XSD_LINK_NOT_FOUND');
    const before = snapshot(current), item = deleting?node:links[0];
    need(requireSession({allowNested:true}).model===model && same(before,snapshot(graphState())),'XSD_SCENARIO_UNCONFIRMED');
    diagram.SelectItems(deleting?[node]:[],deleting?[]:links);
    state.removal = {item,links,node,before,
      message:deleting?'Удалить выделенный узел?':'Удалить выделенную связь?'};
    return true;
  }
  if (step==='remove_command') {
    if (!clear()) return null;
    const entry = state.removal;
    const remove = one(exact(prefix+';ModelForm;btnRemoveSelected'));
    need(selected(entry.item.FCell) && same(snapshot(graphState()),entry.before) && enabled(remove),
      'XSD_SCENARIO_UNAVAILABLE');
    entry.issued = true;
    entry.prior = globalThis.Ext?.Msg?.cfg;
    state.effect = true;
    return click(remove);
  }
  if (step==='remove_answer') {
    const button = answer(state.removal.message,args.cancel,state.removal.prior);
    if (!button) return null;
    const entry = state.removal;
    need(!entry.answered && selected(entry.item.FCell) && same(snapshot(graphState()),entry.before),
      'XSD_SCENARIO_UNCONFIRMED');
    entry.answered = true;
    entry.cancelled = args.cancel;
    return click(button);
  }
  if (step==='remove_proof') {
    if (!clear()) return null;
    const entry = state.removal, deleting = action==='delete_node', cancelled = entry.cancelled;
    const {before,links,node} = entry;
    const expected = cancelled?before:{
      nodes:before.nodes.filter(id=>!deleting || id!==node.FGuid),
      links:before.links.filter(([id])=>!links.some(link=>link.FGuid===id)),
    };
    const after = snapshot(graphState());
    if (!same(after,expected)) return null;
    if (cancelled) state.effect = false;
    return deleting?{node_id:node.FGuid,deleted:!cancelled,cancelled}
      :{source_node_id:node.FGuid,target_node_id:request.target_node_id,linked:cancelled,cancelled};
  }
  if (step==='node_find' || step==='wizard_open' || step==='node_status') {
    if (!onScenario || !executing && !clear()) return null;
    const node = findNode(request.node_id,true);
    need(isDerived(node),'XSD_NODE_NOT_FOUND');
    if (step==='node_find') {state.node = node; return true;}
    if (step==='node_status') {
      const observed = executing ? await executionStatus()
        : {nodeStatus:await (await modelNode(node)).Status,output:outputPort(node)?.FStatus};
      if (!observed || node.FRunning || !Number.isInteger(observed.output) || !Number.isInteger(observed.nodeStatus))
        return null;
      const portStatusNames = {0:'configured',1:'active',2:'partially_configured',3:'unconfigured'};
      const value = observed.output;
      need(Object.hasOwn(portStatusNames,value),'XSD_SCENARIO_UNCONFIRMED');
      return {status:status(observed.nodeStatus,globalThis.bg.TBGModelNodeStatus),
        output_status:{value,name:portStatusNames[value]}};
    }
    const {controller} = session, data = await modelNode(node);
    const nodeStatus = await data?.Status;
    const {mnsActive,mnsVendorMalfunction} = globalThis.bg?.TBGModelNodeStatus ?? {};
    need(Number.isInteger(nodeStatus) && Number.isInteger(mnsActive) && Number.isInteger(mnsVendorMalfunction)
      && nodeStatus!==mnsActive && nodeStatus!==mnsVendorMalfunction
      && await data.VendorModified!==true && await data.Locked!==true,'XSD_SCENARIO_UNAVAILABLE');
    const binding = await controller.NodeMapping(data);
    if (!clear()) return null;
    const ownerTree = binding?.MapNode, record = binding?.Node, type = app.MapTreeNodeType?.Wizard;
    need(requireSession({writable:task.writable,allowNested:true}).model===model
      && graphState().nodes.includes(node) && !node.FLocked && ownerTree?.ParentNode===active
      && record?.data?.node===ownerTree && ownerTree.FModelNode===data
      && ownerTree.FGuid===request.node_id && type!==undefined,'XSD_SCENARIO_UNAVAILABLE');
    Object.assign(state,{nodeData:data,ownerTree,wizardExit:null,closeAnswered:false,pickerRequested:false,viewReturned:false});
    await controller.SetNode(record,type);
    return true;
  }
  if (step==='scenario_return') {
    finishClose();
    if (!onScenario || !clear() || state.node.FLocked || await state.nodeData.Locked===true) return null;
    const binding = await session.controller.NodeMapping(state.nodeData);
    return binding?.MapNode?.ParentNode===active && binding?.Node?.data?.node===binding.MapNode
      && binding.MapNode.FModelNode===state.nodeData;
  }
  if (step==='views_return') return returnFromViews();
  if (step==='file_accept') {
    if (!picker || !wizardUiReady(picker)) return null;
    const kind = field(picker,'cbbPathKind'), name = field(picker,'edtFileName');
    if (!kind || !name || !field(picker,'cbxFileType')) return null;
    const mode = args.edit.path_mode==='absolute'?0:1;
    const value = typeof kind.getValue()==='string'?String(mode):mode;
    setValue(kind,value);
    setValue(name,args.edit.path);
    const button = suffix(picker,'btnOpen');
    return click(button);
  }
  if (step==='wizard_button') {
    if (!wizardReady()) return null;
    if (args.name==='trg_trgReturnDefaultConnectionTitle' && !suffix(wizard,args.name)) {
      const auto = field(wizard,'cbxConnectionTitleMode')?.getValue();
      const title = field(wizard,'fldLabel')?.getValue();
      const vendorCaption = model?.FActiveWizard?.FVendorCaption;
      if (typeof auto!=='boolean' || typeof title!=='string') return null;
      need(auto || typeof vendorCaption==='string' && title===vendorCaption,'XSD_SCENARIO_UNAVAILABLE');
      return true;
    }
    if (args.name==='btnExecute') {
      state.executeBaseline = {
        data:state.nodeData,status:await state.nodeData.Status,
        output:outputPort(state.node)?.FStatus,
        errorTime:(await lastActivationError(state.nodeData))?.time??null,
        toasts:new Set(document.querySelectorAll('.bg-notify-msg-color-error')),
      };
      need(requireSession({writable:task.writable,allowNested:true}).model===model,'XSD_SCENARIO_UNAVAILABLE');
      if (!wizardReady()) return null;
    }
    return wizardButton(args.name);
  }
  if (step==='wizard_fields') {
    if (!wizardReady()) return null;
    const {label_mode,title,comment} = args.settings;
    const mode = label_mode??(title===undefined?undefined:'custom');
    if (mode!==undefined) setValue(field(wizard,'cbxConnectionTitleMode'),mode==='auto');
    if (title!==undefined) setValue(field(wizard,'fldLabel'),title);
    if (comment!==undefined) setValue(field(wizard,'fldDescription'),comment);
    return true;
  }
  if (['wizard_read','file_edit','file_remove_point'].includes(step)) {
    const grid = wizardGrid();
    if (!wizardReady(grid)) return null;
    state.pickerRequested = false;
    const columns = grid?.getColumnManager?.()?.getColumns?.()??[];
    const column = one(columns.filter(col=>col.itemId==='colFileName' || col.text==='Имя файла'),'XSD filename column');
    const store = grid?.getStore?.(), source = globalThis.bg.ext?.GetStoreSource?.(store);
    if (store?.updating || source?.updating || store?.getData?.()?.getSource?.()?.updating) return null;
    const complete = readCompleteStoreRows(store);
    let items = complete.items;
    if (!complete.complete) {
      // The XSD wizard populates its local store directly on hosts without a load event.
      if (complete.reason!=='store_not_loaded') return null;
      items = source?.getRange?.();
      if (source?.isLoading?.() || source?.isBufferedStore || !Array.isArray(items) || items.length>200
        || items.length!==source.getCount?.() || source.getTotalCount?.()>items.length) return null;
      if (!items.length && !readCompleteStoreRows(source).complete) return null;
      const rendered = store.getRange?.();
      if (rendered?.length!==items.length || items.some((record,index)=>record!==rendered[index])) return null;
    }
    if (!column?.dataIndex || !visible(column.el?.dom)) return null;
    const files = items.map(({data})=>{
      const path = data[column.dataIndex], kind = data.PathKind??data.FilePathKind;
      need(typeof path==='string' && path.length>0,'XSD_SCENARIO_UNCONFIRMED');
      const absolute = kind===undefined ? /^[\\/]|^[A-Za-z]:[\\/]/.test(path) : String(kind)==='0';
      return {path,path_mode:absolute?'absolute':'relative'};
    });
    if (step==='file_remove_point') {
      const {record,grid: owner} = state.fileRemoval;
      const selection = grid.getSelectionModel?.()?.getSelection?.();
      need(grid===owner && items[args.edit.index]===record && selection?.length===1 && selection[0]===record,
        'XSD_SCENARIO_UNCONFIRMED');
      const view = grid.getView(), row = view.getNode(record);
      if (!row || view.getRecord(row)!==record) return null;
      const column = one(columns.filter(col=>col.itemId==='colRemoveFile'),'XSD remove column');
      const rendered = column && view.getCell?.(record,column);
      const cell = rendered?.dom??rendered;
      if (!cell || !row.contains(cell)) return null;
      return hitPoint(one(all('.x-action-col-icon',cell),'remove file icon'));
    }
    if (step==='file_edit') {
      const {edit} = args, {op,index} = edit;
      if (op!=='add') {
        const record = items[index], selection = grid.getSelectionModel?.();
        need(record && selection,'XSD_SCENARIO_UNAVAILABLE');
        const selected = selection.getSelection();
        if (selected?.length!==1 || selected[0]!==record) selection.select(record);
        need(selection.getSelection()?.length===1 && selection.getSelection()[0]===record,'XSD_SCENARIO_UNCONFIRMED');
        if (!wizardReady(grid)) return null;
        if (op==='remove') {
          grid.ensureVisible?.(record,{animate:false});
          const view = grid.getView(), row = view.getNode(record);
          if (!row || view.getRecord(row)!==record) return null;
          const scrollOptions = {block:'nearest',inline:'nearest'};
          row.scrollIntoView?.(scrollOptions);
          const removeColumn = one(columns.filter(col=>col.itemId==='colRemoveFile'),'XSD remove column');
          const rendered = removeColumn && view.getCell?.(record,removeColumn);
          const cell = rendered?.dom??rendered;
          if (cell && !hitPoint(cell)) cell.scrollIntoView?.(scrollOptions);
          const refreshed = view.getNode(record);
          if (!refreshed || view.getRecord(refreshed)!==record) return null;
          const point = hitPoint(refreshed);
          if (point) state.fileRemoval = {record,grid};
          return point;
        }
      }
      const name = {add:'btnAdd',edit:'btnEdit',up:'btnUp',down:'btnDown'}[op];
      state.pickerRequested = op==='add' || op==='edit';
      return click(suffix(wizard,name));
    }
    const raw = field(wizard,'cbxConnectionTitleMode')?.getValue(), title = field(wizard,'fldLabel')?.getValue();
    const comment = field(wizard,'fldDescription')?.getValue()??'';
    if (typeof raw!=='boolean' || typeof title!=='string' || typeof comment!=='string'
      || args.files && !same(files,args.files)) return null;
    const header = column.el.dom.classList;
    return {settings:{label_mode:raw?'auto':'custom',title,comment,files},
      use_base_file_storage_icon:header.contains('bg-gridheader-icon') && header.contains('bg-usebasefilestorage-before'),
      enabled:Object.fromEntries(['Done','Execute','View'].map(name=>[name.toLowerCase(),enabled(suffix(wizard,'btn'+name))]))};
  }
  if (step==='inspect' && clear()) {
    const {nodes,links} = graphState();
    const inspected = await Promise.all(nodes.filter(isXsd).map(async node=>{
      const control = controls(node), output = outputPort(node);
      return {node_id:node.FGuid,label:node.FLabel.FRawValue,node_kind:isDerived(node)?'derived':'reference',
        status:status(await (await modelNode(node))?.Status,globalThis.bg.TBGModelNodeStatus),
        ports:control?[outputName,'ControlVariables']:[outputName],
        outgoing_xsd:links.filter(edge=>edge.FSourcePort===output).map(edges),
        incoming_control_variables:links.filter(edge=>edge.FTargetPort===control && control).map(edges)};
    }));
    need(requireSession({writable:task.writable,allowNested:true}).model===model,'XSD_SCENARIO_UNCONFIRMED');
    return {nodes:inspected};
  }
  return null;
}

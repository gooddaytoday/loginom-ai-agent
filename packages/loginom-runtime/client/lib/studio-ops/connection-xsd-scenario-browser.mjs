export async function xsdScenarioSurface(rt,args) {
  const {task,step} = args;
  const {requireSession,need,visible,classifyOverlays,hitPoint,one,native,inside,exact,text,all,readCompleteStoreRows} = rt;
  const session = requireSession({writable:task.writable,allowNested:true});
  const {prepare,model,active,prefix} = session;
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
  const lastActivationErrorTime = async data=>{
    if (typeof data.GetLastActivateExceptionInfo!=='function' || typeof Out!=='function') return null;
    const ref = new Out(), time = new Out();
    if (!await data.GetLastActivateExceptionInfo(ref,time)) return null;
    const value = time.value??time.$??null;
    return value instanceof Date?value.getTime():value;
  };
  const isXsd = node=>node?.FIconCls===xsdIcon && Boolean(outputPort(node));
  const isDerived = node=>{
    const {InheritedNode,GenericInheritedNode} = globalThis.mx?.node??{};
    return Boolean(controls(node) || node?.constructor?.name==='InheritedNode'
      || InheritedNode && node instanceof InheritedNode || GenericInheritedNode && node instanceof GenericInheritedNode
      || prepare.xsdDerivedNodes?.has(node));
  };
  const canvas = ()=>visible(graph?.container) && tag(graph.container)===prefix+';ModelForm;cmpDiagram';
  const status = (value, enumeration, fallback='unconfigured')=>{
    need(Number.isInteger(value),'XSD_SCENARIO_UNCONFIRMED');
    const key = String(enumeration?.[value]
      ??Object.getOwnPropertyNames(enumeration??{}).find(name=>enumeration[name]===value)??'');
    const name = /error|malfunction|invalid/i.test(key)?'error':/unconfigured|not.*config|notready|undefined/i.test(key)?'unconfigured'
      : /configured|inactive|ready/i.test(key)?'configured':/active/i.test(key)?'active':fallback;
    return {value,name};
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
  const executionBlocked = ()=>{
    const root = visible(state.executeWizard)?state.executeWizard:null;
    const overlay = classifyOverlays({ownedWizard:root,expectedModal:root});
    need(!overlay.foreignDialogs.length,'XSD_SCENARIO_UNCONFIRMED');
    const running = state.node.FRunning===true;
    if (step==='node_status' && (running || onScenario && !root && overlay.blockingMasks.length>0))
      state.executionSeen = true;
    return Boolean(root || running || overlay.hasBlockingOverlay);
  };
  if (executing && ['node_status','settle'].includes(step) && executionBlocked()) return null;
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
    const overlay = classifyOverlays({ownedWizard:wizard});
    const [dialog] = overlay.dialogs;
    if (!dialog) return null;
    const base = tag(dialog), box = globalThis.Ext?.Msg;
    need(overlay.dialogs.length===1 && overlay.menus.length===0 && /^msgbox(?:-\d+)?$/.test(base??'')
      && native(dialog)===box && box.cfg!==prior,'XSD_SCENARIO_UNCONFIRMED');
    const verb = cancel?'no':'yes', button = inside(dialog,base+';tlb;'+verb);
    const message = inside(dialog,base+';cnt;cnt;cmp')??inside(dialog,base+';cnt;cnt');
    need(text(message)===messageText && enabled(button) && native(button)===box.msgButtons?.[verb]
      && (cancel?text(button)==='Нет':['Да','Удалить'].includes(text(button))),'XSD_SCENARIO_UNCONFIRMED');
    return button;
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
    if (picker && wizardUiReady(picker)) click(suffix(picker,'btnCancel'));
    // Discard the uncommitted draft even if the file toolbar queue timed out.
    if (wizard && !state.wizardExit && wizardUiReady()) wizardButton('btnClose');
    finishClose();
    if (!clear() || !onScenario) return null;
    const palette = state.palette;
    if (palette) {
      const view = palette.tree.getView?.();
      const origAnimate = view?.animate;
      try {
        if (origAnimate !== undefined) view.animate = false;
        for (const record of [...palette.expanded].reverse()) if (record.isExpanded()) record.collapse(false);
      } finally {
        if (origAnimate !== undefined) view.animate = origAnimate;
      }
      if (palette.activeSection && collapsed(palette.activeSection)) palette.activeSection.expand(false);
      else if (palette.sectionClosed && !collapsed(palette.section)) palette.section.collapse(null,false);
      if (palette.accordionClosed && !collapsed(palette.accordion)) palette.accordion.collapse(null,false);
      if (palette.filter?.getValue()!==palette.filterValue) palette.filter.setValue(palette.filterValue);
      if (collapsed(palette.section)!==palette.sectionClosed || collapsed(palette.accordion)!==palette.accordionClosed
        || collapsed(palette.activeSection) || [...palette.expanded].some(record=>record.isExpanded())) return null;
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
    state.palette = {tree,accordion,section,activeSection,filter,filterValue,expanded:new Set(),
      sectionClosed:collapsed(section),accordionClosed:collapsed(accordion)};
    if (filterValue) filter.setValue('');
    if (collapsed(accordion)) accordion.expand(false);
    if (collapsed(section)) section.expand(false);
    return true;
  }
  if (step==='palette_list') {
    const {palette} = state, store = palette.tree.getStore(), root = store?.getRoot?.();
    if (!clear() || !visible(palette.tree.el?.dom) || !root?.data?.loaded || store.isLoading?.()) return null;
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
        const guid = typeof candidate==='string' && /^\{?[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\}?$/i.test(candidate)
          ? candidate.replace(/[{}]/g,'').toLowerCase() : null;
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
    palette.record = selected[0].record;
    palette.tree.ensureVisible?.(palette.record,{animate:false});
    return true;
  }
  if (step==='palette_point') {
    const {tree,record} = state.palette, view = tree.getView();
    const row = view.getNode(record);
    if (!clear() || !row || !tree.el.dom.contains(row) || view.getRecord(row)!==record) return null;
    const point = hitPoint(row);
    if (point) state.menuOpened = true;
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
    need(derived || !isDerived(node),'XSD_SCENARIO_UNCONFIRMED');
    if (derived) (prepare.xsdDerivedNodes??=new WeakSet()).add(node);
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
      root.hide();
      state.effect = true;
      await item.handler.call(model,item);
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
        || handler.previous?.cell!==from.FCell || handler.error!=null) return null;
      const targetEl = drawing(to);
      if (!visible(targetEl)) return null;
      const box = targetEl.getBoundingClientRect();
      const canvasBox = graph.container.getBoundingClientRect();
      const target = {x:box.x+box.width/2,y:box.y+box.height/2};
      if (!(box.width>0 && box.height>0 && target.x>=canvasBox.x && target.x<canvasBox.x+canvasBox.width
        && target.y>=canvasBox.y && target.y<canvasBox.y+canvasBox.height)) return null;
      if (!args.point || target.x!==args.point.x || target.y!==args.point.y) return {ready:false,point:target};
      return handler.marker?.validState?.cell===to.FCell ? {ready:true} : null;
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
    if (!onScenario || !clear()) return null;
    const node = findNode(request.node_id,true);
    need(isDerived(node),'XSD_NODE_NOT_FOUND');
    if (step==='node_find') {state.node = node; return true;}
    const data = await modelNode(node);
    if (step==='node_status') {
      let nodeStatus = await data.Status;
      let value = outputPort(node)?.FStatus;
      if (executing) {
        const baseline = state.executeBaseline;
        // Returning to the canvas can precede the start of execution.
        let proved = state.executionSeen || nodeStatus!==baseline.status || value!==baseline.output;
        if (!proved) {
          const errorTime = await lastActivationErrorTime(data);
          proved = errorTime!==null && errorTime!==baseline.errorTime;
          if (proved) {
            nodeStatus = await data.Status;
            value = outputPort(node)?.FStatus;
          }
        }
        if (node.FRunning) {
          state.executionSeen = true;
          return null;
        }
        if (executionBlocked() || !proved || requireSession({allowNested:true}).model!==model) return null;
      }
      if (node.FRunning || !Number.isInteger(value) || !Number.isInteger(nodeStatus)) return null;
      const output_status = status(value,globalThis.bg.TBGModelPortStatus,['configured','active','error'][value]);
      return {status:status(nodeStatus,globalThis.bg.TBGModelNodeStatus),output_status};
    }
    const {controller,app} = session;
    const nodeStatus = await data?.Status;
    const {mnsActive,mnsVendorMalfunction} = globalThis.bg?.TBGModelNodeStatus ?? {};
    need(Number.isInteger(nodeStatus) && Number.isInteger(mnsActive) && Number.isInteger(mnsVendorMalfunction)
      && nodeStatus!==mnsActive && nodeStatus!==mnsVendorMalfunction
      && await data.VendorModified!==true && await data.Locked!==true,'XSD_SCENARIO_UNAVAILABLE');
    const binding = await controller.NodeMapping(data);
    const ownerTree = binding?.MapNode, record = binding?.Node, type = app.MapTreeNodeType?.Wizard;
    need(requireSession({writable:task.writable,allowNested:true}).model===model && clear()
      && graphState().nodes.includes(node) && !node.FLocked && ownerTree?.ParentNode===active
      && record?.data?.node===ownerTree && ownerTree.FModelNode===data
      && ownerTree.FGuid===request.node_id && type!==undefined,'XSD_SCENARIO_UNAVAILABLE');
    Object.assign(state,{nodeData:data,ownerTree,wizardExit:null,closeAnswered:false,pickerRequested:false,viewReturned:false});
    await controller.SetNode(record,type);
    return true;
  }
  if (step==='scenario_return') {
    finishClose();
    return onScenario && clear();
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
    if (args.name==='btnExecute') {
      state.executeBaseline = {
        status:await state.nodeData.Status,
        output:outputPort(state.node)?.FStatus,
        errorTime:await lastActivationErrorTime(state.nodeData),
      };
      state.executionSeen = false;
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
    const store = grid?.getStore?.();
    const complete = readCompleteStoreRows(store);
    let items = complete.items;
    if (!complete.complete) {
      // The XSD wizard populates its local store directly on hosts without a load event.
      if (complete.reason!=='store_not_loaded') return null;
      const source = globalThis.bg.ext?.GetStoreSource?.(store);
      items = source?.getRange?.();
      if (source?.isLoading?.() || source?.isBufferedStore || !Array.isArray(items) || items.length>200
        || items.length!==source.getCount?.() || source.getTotalCount?.()>items.length) return null;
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

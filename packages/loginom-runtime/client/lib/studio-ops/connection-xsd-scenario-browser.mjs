export async function xsdScenarioSurface(rt,args) {
  const {task,step} = args;
  const {requireSession,need,visible,classifyOverlays,hitPoint} = rt;
  const sessionOptions = {writable:task.writable,allowNested:true};
  const {prepare,model,active,prefix} = requireSession(sessionOptions);
  const request = task.parameters;
  const diagram = model?.FDiagram, graph = diagram?.FmxGraph;
  const clear = ()=>!classifyOverlays().hasBlockingOverlay;
  const drawing = item=>item && graph?.view.getState(item.FCell)?.shape?.node;
  const tag = element=>element?.getAttribute('data-tid');
  const ports = node=>node.FPorts.flatMap(group=>group.FCollection);
  const outputName = 'Output_Connection-0';
  const portName = port=>tag(drawing(port))?.split(';').at(-1);
  const outputPort = node=>ports(node).find(port=>port.FType===1 && port.FSubType===6
    && (port.FPortIndex===0 || portName(port)===outputName));
  const controls = node=>ports(node).find(port=>port.FType===0 && (port.FSubType===3 || port.FSubType===4
    || port.FName==='ControlVariables' || /^Input_(?:Var-\d+|ControlVar)$/.test(portName(port)??'')));
  const modelNode = node=>node.GetData?.()??node.data;
  const isXsd = node=>node?.FIconCls==='bg-vendor-icon-xsdfilesconnection' && Boolean(outputPort(node));
  const isDerived = node=>{
    const {InheritedNode,GenericInheritedNode} = globalThis.mx?.node??{};
    return Boolean(globalThis.mx?.Graph?.IsInheritanceNode?.(node)
      || InheritedNode && node instanceof InheritedNode || GenericInheritedNode && node instanceof GenericInheritedNode
      || ['InheritedNode','GenericInheritedNode'].includes(node?.constructor?.name) || controls(node));
  };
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
  const findNode = (nodes,id)=>{
    const candidates = nodes.filter(node=>node.FGuid===id);
    need(candidates.length===1,'XSD_NODE_NOT_FOUND');
    return candidates[0];
  };
  const snapshot = ({nodes,links})=>({
    nodes:nodes.map(({FGuid,FCell})=>{
      const {x,y,width,height} = FCell?.geometry??{};
      return [FGuid,x,y,width,height];
    }).sort((a,b)=>a[0].localeCompare(b[0])),
    links:links.map(link=>[link.FGuid,link.FSourcePort.parent.FGuid,link.FSourcePort.FGuid,
      link.FTargetPort.parent.FGuid,link.FTargetPort.FGuid]).sort((a,b)=>a[0].localeCompare(b[0])),
  });
  const same = (left,right)=>JSON.stringify(left)===JSON.stringify(right);
  const cache = (from,to)=>diagram.FValidatedConnectionsCache?.FCache?.[from.FCell.id]?.[to.FCell.id];
  const xsdInput = async (target,from,tid)=>{
    const inputs = ports(target).filter(port=>port.FType===0 && port.FSubType===6);
    const named = await Promise.all(inputs.map(async port=>[port,await (port.FName??port.data?.Name)]));
    const matches = named.filter(([port,name])=>name==='XSDConnection'
      || (!name && /^Input_Connection-\d+$/.test(portName(port)??'') && cache(from,port)===true));
    need(matches.length===1,'XSD_INCOMPATIBLE_PORT');
    const [port] = matches[0];
    need(!tid || [portName(port),tag(drawing(port))].includes(tid),'XSD_INCOMPATIBLE_PORT');
    return port;
  };
  const edgeInfo = ({FSourcePort:source,FTargetPort:target,FGuid})=>({
    source_node_id:source.parent.FGuid,target_node_id:target.parent.FGuid,link_id:FGuid,
    source_port:portName(source)??source.FName,target_port:portName(target)??target.FName,
  });

  const state = prepare.xsdScenario;
  const handler = graph?.connectionHandler;
  const idle = ()=>!graph.isMouseDown && !handler?.first;
  if (step==='begin') {
    need(clear() && canvas() && idle() && (!task.writable || model.ReadOnly!==true),'XSD_SCENARIO_UNAVAILABLE');
    prepare.xsdScenario = {operationId:task.operationId,active,model,graph,effect:false};
    return true;
  }
  const owning = state?.operationId===task.operationId;
  const settling = step==='dismiss' || step==='settle';
  if (!owning && settling) return {clean:true,effect:false};
  const onScenario = owning && state.active===active && state.model===model && state.graph===graph && canvas();
  if (settling) {
    if (!clear() || !onScenario || !idle()) return null;
    if (step==='dismiss' && state.viewport) {
      const {left,top,selection} = state.viewport;
      if (Number.isFinite(left)) graph.container.scrollLeft = left;
      if (Number.isFinite(top)) graph.container.scrollTop = top;
      if (selection) graph.setSelectionCells(selection.filter(cell=>graph.getModel?.()?.contains(cell)
        ?? [...graphState().nodes,...graphState().links].some(item=>item.FCell===cell)));
    }
    return {clean:true,effect:state.effect};
  }
  need(onScenario && (!task.writable || model.ReadOnly!==true),'XSD_SCENARIO_UNCONFIRMED');
  if (!clear()) return null;

  if (step==='inspect') {
    const {nodes,links} = graphState();
    const inspected = await Promise.all(nodes.filter(isXsd).map(async node=>{
      const control = controls(node), output = outputPort(node);
      return {
        node_id:node.FGuid,label:node.FLabel.FRawValue,node_kind:isDerived(node)?'derived':'reference',
        status:status(await (await modelNode(node))?.Status,globalThis.bg.TBGModelNodeStatus),
        ports:control?[outputName,'ControlVariables']:[outputName],
        outgoing_xsd:links.filter(edge=>edge.FSourcePort===output).map(edgeInfo),
        incoming_control_variables:control?links.filter(edge=>edge.FTargetPort===control).map(edgeInfo):[],
      };
    }));
    const current = requireSession(sessionOptions);
    need(current.model===model && current.active===active,'XSD_SCENARIO_UNCONFIRMED');
    return {nodes:inspected};
  }

  if (step==='link_target') {
    const {nodes} = graphState();
    const source = findNode(nodes,request.source_node_id), target = findNode(nodes,request.target_node_id);
    need(isXsd(source),'XSD_NODE_NOT_FOUND');
    need(!source.FLocked && !target.FLocked,'XSD_SCENARIO_UNAVAILABLE');
    const from = outputPort(source), to = await xsdInput(target,from,request.target_port_tid);
    const session = requireSession(sessionOptions);
    need(session.model===model && session.active===active && model.FDiagram===diagram
      && diagram.FmxGraph===graph,'XSD_SCENARIO_UNCONFIRMED');
    if (!clear()) return null;
    const current = graphState();
    need(current.nodes.includes(source) && current.nodes.includes(target)
      && ports(source).includes(from) && ports(target).includes(to)
      && from.parent===source && to.parent===target,'XSD_INCOMPATIBLE_PORT');
    const occupied = current.links.filter(edge=>edge.FTargetPort===to);
    const existing = occupied.length===1 && occupied[0].FSourcePort===from;
    need(existing || !occupied.length && current.links.length<400,'XSD_SCENARIO_UNAVAILABLE');
    need(existing || cache(from,to)!==false,'XSD_INCOMPATIBLE_PORT');
    state.binding = {from,to,source,target,before:snapshot(current),existing,targetTid:tag(drawing(to))??to.FName};
    return {existing};
  }

  const {from,to,source,target,before,existing,targetTid} = state.binding;
  const current = graphState(), observed = snapshot(current);
  need(from.parent===source && to.parent===target
    && ports(source).includes(from) && ports(target).includes(to),'XSD_SCENARIO_UNCONFIRMED');
  if (step==='link_proof') {
    if (!idle()) return null;
    const matches = current.links.filter(edge=>edge.FSourcePort===from && edge.FTargetPort===to);
    if (!matches.length) return null;
    const [link] = matches;
    const otherLinks = observed.links.filter(row=>row[0]!==link.FGuid);
    need(matches.length===1 && current.links.filter(edge=>edge.FTargetPort===to).length===1
      && (existing?same(observed,before):same(observed.nodes,before.nodes)
        && current.links.length===before.links.length+1 && same(otherLinks,before.links)),'XSD_SCENARIO_UNCONFIRMED');
    return {
      source_node_id:source.FGuid,target_node_id:target.FGuid,target_port_tid:targetTid,linked:true,link:edgeInfo(link),
    };
  }
  need(same(observed,before),'XSD_SCENARIO_UNCONFIRMED');
  if (step==='drag_cancelled') {
    if (!idle()) return null;
    state.effect = false;
    return true;
  }
  const validated = cache(from,to);
  need(validated!==false,'XSD_INCOMPATIBLE_PORT');
  if (step==='drag_points') {
    if (!idle()) return null;
    state.viewport ??= {left:graph.container.scrollLeft,top:graph.container.scrollTop,selection:graph.getSelectionCells?.()};
    for (const port of [from,to]) if (!hitPoint(drawing(port))) graph.scrollCellToVisible?.(port.FCell);
    const start = hitPoint(drawing(from)), end = hitPoint(drawing(to));
    return start && end?{from:start,to:end}:null;
  }
  if (step==='drag_begin') {
    const point = hitPoint(drawing(from));
    need(idle() && !source.FLocked && !target.FLocked
      && point?.x===args.point.x && point?.y===args.point.y,'XSD_SCENARIO_UNAVAILABLE');
    state.effect = true;
    return true;
  }
  if (step==='drag_guard') {
    if (validated!==true || !graph.isMouseDown || !handler?.first
      || handler.previous?.cell!==from.FCell) return null;
    const targetEl = drawing(to);
    if (!visible(targetEl)) return null;
    // The drag icon can cover the port. The native marker proves the exact drop cell.
    const box = targetEl.getBoundingClientRect();
    const canvasBox = graph.container.getBoundingClientRect();
    const point = {x:box.x+box.width/2,y:box.y+box.height/2};
    if (!(point.x>=canvasBox.x && point.x<canvasBox.x+canvasBox.width
      && point.y>=canvasBox.y && point.y<canvasBox.y+canvasBox.height)) return null;
    if (point.x!==args.point.x || point.y!==args.point.y) return {ready:false,point};
    if (handler.error==null && handler.marker?.validState?.cell===to.FCell) return {ready:true};
    return {ready:false,point,rehover:true};
  }
  return null;
}

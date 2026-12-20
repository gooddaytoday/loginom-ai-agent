const actionKey='scenario.link.retarget';
const id={type:'string',minLength:1,maxLength:128};
const index={type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER};
const port={oneOf:[id,index]};
const identity={document_id:id,workflow_id:id,target_node_guid:id};
const endpoints={source_node_guid:id,source_port:port,current_target_node_guid:id,current_target_port:port};
const input={...identity,operation_id:{type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'}};
const output={...identity,link_guid:id,source_node_guid:id,source_port_guid:id,
  previous_target_node_guid:id,previous_target_port_guid:id,target_port_guid:id,package_saved:{const:false}};
const shape=(properties,required=Object.keys(properties))=>({type:'object',additionalProperties:false,properties,required});
const replacement=shape({link_guid:id,occupied_link_guid:id});

export const scenarioLinkRetargetOp={
  tool:{
    name:'dock_scenario_link_retarget',
    description:'Move the target of an existing table link, preserving its GUID. Give link_guid or all four current endpoint fields. Choose the input by target_node_guid and target_port, port_index, or port_name. A busy input requires replace_occupied with link_guid and occupied_link_guid. Does not save. See references/studio/canvas-ports-retarget.md.',
    inputSchema:shape({...input,link_guid:id,...endpoints,target_port:port,port_index:index,port_name:id,replace_occupied:replacement},Object.keys(input)),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,output_schema:shape({...output,replaced_link_guid:id},Object.keys(output))},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const prepared=metadata.workspacePreparation,state=prepared?.state,workflowRef=state?.workflow_ref;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || workflowRef?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || state.package_ref?.read_only!==false)
      throw Error('A matching editable prepared scenario is required');
    const {operation_id,link_guid,source_node_guid,source_port,current_target_node_guid,current_target_port,
      target_port,port_index,port_name,replace_occupied,...ids}=request;
    if (replace_occupied && ((link_guid && link_guid!==replace_occupied.link_guid)
      || replace_occupied.link_guid===replace_occupied.occupied_link_guid))
      throw Error('Replacement requires two distinct and consistent link GUIDs');
    const movingGuid=replace_occupied?.link_guid??link_guid;
    const tuple=[source_node_guid,source_port,current_target_node_guid,current_target_port];
    if (movingGuid ? tuple.some(value=>value!==undefined) : tuple.some(value=>value===undefined))
      throw Error('Supply either link_guid or all four current endpoint fields');
    if ([target_port,port_index,port_name].filter(value=>value!==undefined).length!==1)
      throw Error('Supply exactly one target port selector');
    const parameters={...ids,link_guid:movingGuid,replace_occupied,source_node_guid,source_port,current_target_node_guid,current_target_port,
      target_port:target_port??port_index,port_name};
    const url=new URL(loginomUrl);
    const checkpoint={sourceOperation:prepared.operation_id,sessionId:metadata.sessionId,account:state.loginom_account,
      origin:url.origin,pathname:url.pathname,build:state.target.loginom_build,workflowRef};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode:task=>`(${retargetLink.toString()})(page,${JSON.stringify(task)},${bindRetarget.toString()},${JSON.stringify(actionKey)})`,
  verifyCode:task=>`async page=>(${verifyRetarget.toString()})(page,${JSON.stringify(task)},${JSON.stringify(actionKey)})`,
  validateReceipt(operation,outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const p=operation.parameters;
    const expected={document_id:p.document_id,workflow_id:p.workflow_id,target_node_guid:p.target_node_guid,
      link_guid:p.link_guid,source_node_guid:p.source_node_guid,previous_target_node_guid:p.current_target_node_guid,
      source_port_guid:explicitGuid(p.source_port),previous_target_port_guid:explicitGuid(p.current_target_port),
      target_port_guid:explicitGuid(p.target_port)};
    if (!outcome.effect_possible || outcome.output.replaced_link_guid!==p.replace_occupied?.occupied_link_guid
      || Object.entries(expected).some(([key,value])=>value!==undefined && outcome.output[key]!==value))
      throw Error('The retarget receipt differs from the admitted endpoints');
  },
  uncertainCode:'SCENARIO_LINK_RETARGET_UNCONFIRMED',
  inspectInstruction:'Inspect the original retarget operation. If offered, observe the same scenario and use accept_observed_state to verify the transfer without repeating it.',
};

function explicitGuid(selector) {
  return typeof selector==='string' && !/^(?:Input|Output)_/.test(selector)?selector:undefined;
}

async function verifyRetarget(page,task,actionKey) {
  const proof=await page.evaluate(({sourceOperation,operationId,deadline})=>{
    const retained=globalThis.__loginomDockPreparationV1?.receipts?.get(sourceOperation)?.linkRetarget;
    return retained?.operationId===operationId ? retained.inspect(deadline) : null;
  },task).catch(()=>null);
  const status=proof?.status??'AMBIGUOUS';
  return {status,action_key:actionKey,action_revision:'1',operation_id:task.operationId,
    phase:status==='AMBIGUOUS'?'unverified':'verified',effect_possible:status!=='NOT_APPLIED',
    cleanup_complete:status!=='AMBIGUOUS',output:proof?.output??{},trace:[],
    error:status==='AMBIGUOUS'?{code:'SCENARIO_LINK_RETARGET_UNCONFIRMED',message:'The original graph and viewport could not be verified.'}:null};
}

async function retargetLink(page,task,bind,actionKey) {
  let binding,held=false,effectPossible=false,cleanupComplete=true,output={},error=null;
  try {
    binding=await page.evaluateHandle(bind,task);
    const curve=await binding.evaluate(original=>original.reveal());
    await page.mouse.click(curve.x,curve.y);
    let bend;
    const selectUntil=Math.min(task.deadline-1000,Date.now()+1000);
    while (!(bend=await binding.evaluate(original=>original.start()))) {
      if (Date.now()>=selectUntil) throw Error('SCENARIO_RETARGET_BEND_NOT_UNIQUE');
      await page.waitForTimeout(50);
    }
    await page.mouse.move(bend.x,bend.y);
    await binding.evaluate((original,point)=>original.start(point),bend);
    held=true;
    await page.mouse.down();
    const target=await binding.evaluate(original=>original.target());
    await page.mouse.move(target.x,target.y,{steps:16});
    const validateUntil=Math.min(task.deadline-1000,Date.now()+1500);
    for (;;) {
      if (await binding.evaluate((original,point)=>original.dropReady(point),target)) break;
      if (Date.now()>=validateUntil) throw Error('SCENARIO_RETARGET_DROP_UNCONFIRMED');
      await page.waitForTimeout(50);
    }
    effectPossible=true;
    await page.mouse.up();
    held=false;
    for (;;) {
      const confirmed=await binding.evaluate(original=>original.verify());
      if (confirmed) {
        output=confirmed;
        break;
      }
      if (Date.now()+1000>=task.deadline) throw Error('SCENARIO_RETARGET_UNCONFIRMED');
      await page.waitForTimeout(50);
    }
  } catch (failure) {
    const code=String(failure?.message).match(/\bSCENARIO_RETARGET_[A-Z_]+\b/)?.[0]??'SCENARIO_LINK_RETARGET_UNCONFIRMED';
    const message={
      SCENARIO_RETARGET_OCCUPIED:'The requested input is occupied.',
      SCENARIO_RETARGET_REPLACEMENT_MISMATCH:'The named link is not the sole occupant of the requested input.',
      SCENARIO_RETARGET_INCOMPATIBLE:'The selected ports are not compatible unlocked table ports.',
      SCENARIO_RETARGET_CYCLE:'The requested input would create a cycle.',
      SCENARIO_RETARGET_LINK_NOT_UNIQUE:'The current link could not be uniquely resolved.',
      SCENARIO_RETARGET_NODE_NOT_UNIQUE:'The new target node could not be uniquely resolved.',
      SCENARIO_RETARGET_PORT_NOT_UNIQUE:'The new input could not be uniquely resolved.',
    }[code]??'Studio could not confirm the requested link retarget.';
    error={code,message};
  } finally {
    if (binding) {
      if (held) {
        try {
          await binding.evaluate(original=>original.cancel());
          await page.mouse.up();
          if (!await binding.evaluate(original=>original.unchanged())) effectPossible=true;
        } catch {
          effectPossible=true;
          cleanupComplete=false;
        } finally {
          await binding.evaluate(original=>original.finishRelease?.()).catch(()=>{});
        }
      }
      if (!await binding.evaluate(original=>original.restore()).catch(()=>false)) {
        cleanupComplete=false;
        error={code:'SCENARIO_RETARGET_VIEW_UNCONFIRMED',message:'The original Studio viewport could not be restored.'};
      }
      if (error && effectPossible && cleanupComplete) {
        const proof=await binding.evaluate(original=>original.inspect()).catch(()=>null);
        if (proof?.status==='NOT_APPLIED') effectPossible=false;
      }
      await binding.dispose().catch(()=>{});
    }
  }
  const status=error===null?'SUCCEEDED':effectPossible||!cleanupComplete?'AMBIGUOUS':'NOT_APPLIED';
  return {status,action_key:actionKey,action_revision:'1',operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':status==='NOT_APPLIED'?'preconditions':'unverified',
    effect_possible:effectPossible,cleanup_complete:cleanupComplete && status!=='AMBIGUOUS',output,error,trace:[]};
}

async function bindRetarget(task) {
  const {parameters:p,workflowRef:ref}=task, prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation),owner=receipt?.stepSession;
  const pkg=receipt?.packageNode;
  const workflow=receipt?.nodeTargetWorkflowNode??receipt?.stepWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm,conn=main?.FMapTree?.FServerConnection,workspace=main?.Items?.Workspace;
  const tab=workspace?.getActiveTab(),model=tab?.Controller?.FController,diagram=model?.FDiagram,graph=diagram?.FmxGraph;
  const root=graph?.container,view=graph?.view;
  const visible=e=>e?.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
    && getComputedStyle(e).visibility!=='hidden';
  const exact=(tid,scope=document)=>[...scope.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const masked='.bg-mask-message,.x-mask-msg';
  const sameDiagram=()=>root?.isConnected && root.ownerDocument===document && tab.Controller?.FController===model
    && model.FDiagram===diagram && diagram.FmxGraph===graph && graph.container===root && graph.view===view;
  function context({dragging=false,reading=false,deadline=task.deadline}={}) {
    const activeTab=exact(ref.tab_tid).filter(visible),roots=exact(ref.prefix+';ModelForm;cmpDiagram').filter(visible);
    const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(ref.prefix+';cnrNaviMode;b.s_')+']')].filter(visible);
    if (Date.now()>=deadline || app?.Version!==task.build || location.origin!==task.origin || location.pathname!==task.pathname
      || prep!==globalThis.__loginomDockPreparationV1 || prep?.document!==document || prep.id!==p.document_id
      || prep.stepActivation || prep.connectionGuard?.get(task.sessionId)?.pending
      || [...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
      || receipt!==prep.receipts.get(task.sourceOperation) || receipt?.phase!=='verified' || receipt.workflowId!==p.workflow_id
      || JSON.parse(receipt.request).session!==task.sessionId || receipt.packageNode!==pkg || pkg?.ReadOnly!==false
      || !owner || main.FMapTree?.FServerConnection!==conn || conn?.Connected!==true || !conn.Session || main.FReconnecting===true
      || owner.connection!==conn || owner.nativeSession!==conn.Session || owner.remote!==conn.FRemoteSession
      || owner.local!==conn.FSession || owner.account!==task.account || conn.UserName!==task.account
      || !workflow || workspace?.getActiveTab()!==tab || tab.Controller?.Node?.data?.node!==workflow
      || !(model instanceof app.ModelForm) || !sameDiagram() || roots.length!==1 || roots[0]!==root
      || activeTab.length!==1 || activeTab[0]!==receipt.tab || !activeTab[0].classList.contains('x-tab-active')
      || crumbs.length!==ref.navigation_path.length || crumbs.some((e,i)=>e.getAttribute('data-tid')!==ref.navigation_path[i].tid
        || e.textContent.trim()!==ref.navigation_path[i].label))
      throw Error('SCENARIO_RETARGET_WORKFLOW_CHANGED');
    const blocked=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"],[aria-modal="true"],.x-window,.bg-dialog,'+masked)]
      .filter(e=>{
        if (!visible(e)) return false;
        const picker=e.closest('[data-tid="OpenDialogForm"]');
        const native=picker && globalThis.Ext?.getCmp?.(picker.id);
        return !(native?.el?.dom===picker && native.hidden===true
          && [...prep.receipts.values()].some(r=>r.openDialogElement===picker && r.openDialog===native));
      });
    if (reading && blocked.length && blocked.every(e=>e.matches(masked))) return false;
    if (blocked.length) throw Error('SCENARIO_RETARGET_GRAPH_BLOCKED');
    if ((!dragging && (model.FCreateDraggedNodeStarted || model.FDraggingOverGraph || model.FDraggedNode))
      || graph.connectionHandler?.first || !!graph.isMouseDown!==dragging)
      throw Error('SCENARIO_RETARGET_GRAPH_BUSY');
    return true;
  }
  const drawing=cell=>graph.view.getState(cell)?.shape?.node;
  const guid=value=>{
    if (typeof value?.FGuid!=='string' || value.FGuid.length<1 || value.FGuid.length>128)
      throw Error('SCENARIO_RETARGET_IDENTITY_UNAVAILABLE');
    return value.FGuid;
  };
  const idSort=(a,b)=>a[0].localeCompare(b[0]);
  const nativePorts=node=>node.FPorts.flatMap(group=>group.FCollection);
  function snapshot() {
    const nodes=diagram.FNodes?.FCollection,links=diagram.FLinks?.FCollection;
    if (!Array.isArray(nodes) || nodes.length>200 || !Array.isArray(links) || links.length>400)
      throw Error('SCENARIO_RETARGET_GRAPH_UNAVAILABLE');
    const ports=new Map(),cells=new Set();
    const nodeState=nodes.map(node=>{
      const {x,y}=node.FCell.geometry,portIds=new Set();
      const portState=nativePorts(node).map(port=>{
        if (port.FSubType===10 && !port.FGuid) return [null,port.FType,port.FSubType];
        const portId=guid(port);
        if (port.parent!==node || !port.FCell || port.FCell.parent!==node.FCell || ports.has(port) || portIds.has(portId) || cells.has(port.FCell))
          throw Error('SCENARIO_RETARGET_PORT_CHANGED');
        ports.set(port,portId);
        portIds.add(portId);
        cells.add(port.FCell);
        return [portId,port.FType,port.FSubType];
      });
      const boundaryX=node===diagram.GenericOutputNode?null:x;
      return [guid(node),node.FIconCls,boundaryX,y,node.FLocked===true,portState,node.FLabel?.FRawValue];
    }).sort(idSort);
    const linkState=links.map(link=>{
      const {FSourcePort:from,FTargetPort:to,FCell:cell}=link;
      if (!ports.has(from) || !ports.has(to) || cell?.source!==from.FCell || cell.target!==to.FCell
        || !from.FCell.edges?.includes(cell) || !to.FCell.edges?.includes(cell))
        throw Error('SCENARIO_RETARGET_LINK_CHANGED');
      return [guid(link),guid(from.parent),ports.get(from),guid(to.parent),ports.get(to)];
    }).sort(idSort);
    if (new Set(nodeState.map(row=>row[0])).size!==nodes.length || new Set(linkState.map(row=>row[0])).size!==links.length)
      throw Error('SCENARIO_RETARGET_IDENTITY_AMBIGUOUS');
    return {nodes,links,nodeState,linkState};
  }
  context();
  const initial=snapshot();
  const unique=(matches,code)=>{
    if (matches.length!==1) throw Error(code);
    return matches[0];
  };
  // Resolve aliases through native cells, never by constructing a TID from a node label.
  const portToken=port=>{
    const current=drawing(port.FCell)?.getAttribute('data-tid');
    const observed=receipt.nodeTargetPortIdentities?.get(port);
    const cached=observed?.graph===graph && observed.node===port.parent && observed.cell===port.FCell
      && observed.guid===port.FGuid && observed.data===port.data?observed.tid:undefined;
    return (current??cached)?.split(';').at(-1);
  };
  const matchesPort=(candidate,selector)=>{
    if (selector===candidate.FGuid) return true;
    const token=portToken(candidate);
    if (!token || !/^(?:Input|Output)_\w+-\d+$/.test(token)) return false;
    return selector===token || (typeof selector==='number' && selector===Number(token.split('-').at(-1)));
  };
  const link=unique(initial.links.filter(edge=>p.link_guid!==undefined?edge.FGuid===p.link_guid:
    edge.FSourcePort.parent.FGuid===p.source_node_guid && matchesPort(edge.FSourcePort,p.source_port)
    && edge.FTargetPort.parent.FGuid===p.current_target_node_guid && matchesPort(edge.FTargetPort,p.current_target_port)),
  'SCENARIO_RETARGET_LINK_NOT_UNIQUE');
  const from=link.FSourcePort,old=link.FTargetPort,cell=link.FCell;
  const targetNode=unique(initial.nodes.filter(node=>node.FGuid===p.target_node_guid),'SCENARIO_RETARGET_NODE_NOT_UNIQUE');
  const candidates=nativePorts(targetNode).filter(port=>port.FType===0 && port.FGuid && port.FSubType!==10);
  const target=unique(p.port_name===undefined?candidates.filter(port=>matchesPort(port,p.target_port)):
    (await Promise.all(candidates.map(async port=>({port,name:await Promise.resolve(port.FDisplayName)}))))
      .filter(({name})=>name===p.port_name).map(({port})=>port),'SCENARIO_RETARGET_PORT_NOT_UNIQUE');
  const table=(port,direction,kind)=>{
    const token=portToken(port);
    return port.FType===kind && port.FSubType===1
      && (token===undefined || new RegExp('^'+direction+'_Data-\\d+$').test(token));
  };
  if (from.parent.FLocked===true || old.parent.FLocked===true || targetNode.FLocked===true
    || !table(from,'Output',1) || !table(old,'Input',0) || !table(target,'Input',0))
    throw Error('SCENARIO_RETARGET_INCOMPATIBLE');
  const cachedValidation=()=>diagram.FValidatedConnectionsCache?.FCache?.[from.FCell.id]?.[target.FCell.id];
  if (cachedValidation()===false) throw Error('SCENARIO_RETARGET_INCOMPATIBLE');
  const occupied=()=>target.FCell.edges?.length || diagram.FLinks.FCollection.some(edge=>edge.FTargetPort===target);
  const displaced=p.replace_occupied && initial.links.find(edge=>edge.FGuid===p.replace_occupied.occupied_link_guid);
  const displacedCell=displaced?.FCell,displacedSource=displaced?.FSourcePort;
  const occupantMatches=()=>displaced && displaced!==link && diagram.FLinks.FCollection.includes(displaced)
    && displaced.FGuid===p.replace_occupied.occupied_link_guid && displaced.FCell===displacedCell
    && displaced.FSourcePort===displacedSource && displaced.FTargetPort===target && target.FCell.edges?.length===1
    && target.FCell.edges[0]===displaced.FCell
    && diagram.FLinks.FCollection.every(edge=>edge===displaced || edge.FTargetPort!==target);
  if (p.replace_occupied && !occupantMatches()) throw Error('SCENARIO_RETARGET_REPLACEMENT_MISMATCH');
  if (!displaced && occupied()) throw Error('SCENARIO_RETARGET_OCCUPIED');
  const downstream=new Set([targetNode.FGuid]);
  for (const id of downstream)
    for (const [edge,source,,destination] of initial.linkState)
      if (edge!==link.FGuid && source===id) downstream.add(destination);
  if (downstream.has(from.parent.FGuid)) throw Error('SCENARIO_RETARGET_CYCLE');

  const serialize=JSON.stringify;
  const autoLabelNodes=new Set([old.parent.FGuid,targetNode.FGuid]);
  // Studio can change the automatic Join caption as either input is reconnected.
  const comparableNodes=rows=>rows.map(row=>autoLabelNodes.has(row[0]) && row[1]==='bg-vendor-icon-joindata'
    ?row.slice(0,-1):row);
  const before=serialize([initial.nodeState,initial.linkState]);
  const expectedLinks=initial.linkState.filter(row=>row[0]!==displaced?.FGuid).map(row=>row[0]===link.FGuid
    ?[row[0],row[1],row[2],targetNode.FGuid,target.FGuid]:row);
  const expected=serialize([comparableNodes(initial.nodeState),expectedLinks]);
  const unchanged=()=>{
    const {nodeState,linkState}=snapshot();
    return serialize([nodeState,linkState])===before;
  };
  const {scale,translate}=view;
  const x=translate?.x,y=translate?.y,scrollX=root.scrollLeft,scrollY=root.scrollTop;
  if (![scale,x,y,scrollX,scrollY].every(Number.isFinite) || scale<=0) throw Error('SCENARIO_RETARGET_VIEW_UNAVAILABLE');
  const viewportRestored=()=>view.scale===scale && view.translate.x===x && view.translate.y===y
    && root.scrollLeft===scrollX && root.scrollTop===scrollY;
  const output={document_id:p.document_id,workflow_id:p.workflow_id,link_guid:link.FGuid,
    source_node_guid:from.parent.FGuid,source_port_guid:from.FGuid,previous_target_node_guid:old.parent.FGuid,
    previous_target_port_guid:old.FGuid,target_node_guid:targetNode.FGuid,target_port_guid:target.FGuid,package_saved:false,
    ...(displaced && {replaced_link_guid:displaced.FGuid})};
  function readback(deadline) {
    if (!context({reading:true,deadline})) return null;
    const {nodeState,linkState}=snapshot();
    if (serialize([nodeState,linkState])===before) return {status:'NOT_APPLIED'};
    if (serialize([comparableNodes(nodeState),linkState])!==expected) throw Error('SCENARIO_RETARGET_UNEXPECTED_DELTA');
    if (displaced && (displacedSource.FCell.edges?.includes(displacedCell) || target.FCell.edges?.length!==1)) return null;
    return {status:'SUCCEEDED',output};
  }
  const inspect=deadline=>viewportRestored() ? readback(deadline) : null;
  // The pending operation owns the latest graph snapshot for this prepared tab.
  receipt.linkRetarget={operationId:task.operationId,inspect};
  const bound={};
  let handler;
  function validateBefore(dragging=false) {
    if (!context({dragging,reading:dragging})) return false;
    if (!unchanged() || !diagram.FLinks.FCollection.includes(link) || link.FCell!==cell
      || link.FSourcePort!==from || link.FTargetPort!==old || !nativePorts(targetNode).includes(target)
      || (displaced ? !occupantMatches() : occupied()) || cachedValidation()===false)
      throw Error('SCENARIO_RETARGET_GRAPH_CHANGED');
    return true;
  }

  const center=box=>({x:box.x+box.width/2,y:box.y+box.height/2});
  const contains=(element,point)=>element?.contains(document.elementFromPoint(point.x,point.y));
  const portBox=port=>{
    const rendered=drawing(port.FCell);
    if (!visible(rendered) || !root.contains(rendered)) throw Error('SCENARIO_RETARGET_PORT_UNREACHABLE');
    return rendered.getBoundingClientRect();
  };
  const portPoint=port=>center(portBox(port));
  const targetAt=point=>{
    const box=root.getBoundingClientRect();
    return root.contains(document.elementFromPoint(point.x,point.y))
      && graph.getCellAt(point.x-box.x+root.scrollLeft,point.y-box.y+root.scrollTop)===target.FCell;
  };
  function curvePoints() {
    const edge=drawing(cell);
    if (!edge || !root.contains(edge)) throw Error('SCENARIO_RETARGET_LINK_UNREACHABLE');
    return [edge,...edge.querySelectorAll('path')].flatMap(path=>{
      if (typeof path.getTotalLength!=='function') return [];
      const matrix=path.getScreenCTM();
      if (!matrix) return [];
      return [.75,.5,.25].map(fraction=>{
        const pt=path.getPointAtLength(path.getTotalLength()*fraction);
        const point=new DOMPoint(pt.x,pt.y).matrixTransform(matrix);
        return {x:point.x,y:point.y};
      });
    });
  }
  function selectedHandler() {
    const selection=graph.getSelectionCells();
    if (selection.length!==1 || selection[0]!==cell || cell.edge!==true) throw Error('SCENARIO_RETARGET_SELECTION_CHANGED');
    const selected=graph.selectionCellsHandler?.getHandler(cell);
    if (!selected || (handler && selected!==handler)) throw Error('SCENARIO_RETARGET_HANDLER_CHANGED');
    return selected;
  }

  return Object.assign(bound,{
    reveal() {
      validateBefore();
      const canvas=root.getBoundingClientRect();
      const left=Math.max(canvas.left,0)+5,top=Math.max(canvas.top,0)+5;
      const right=Math.min(canvas.right,innerWidth)-5,bottom=Math.min(canvas.bottom,innerHeight)-5;
      const bounds=()=>{
        const curve=curvePoints()[0];
        if (!curve) throw Error('SCENARIO_RETARGET_LINK_UNREACHABLE');
        const boxes=[portBox(old),portBox(target),{x:curve.x,y:curve.y,width:0,height:0}];
        return {left:Math.min(...boxes.map(b=>b.x)),right:Math.max(...boxes.map(b=>b.x+b.width)),
          top:Math.min(...boxes.map(b=>b.y)),bottom:Math.max(...boxes.map(b=>b.y+b.height))};
      };
      const reachable=()=>curvePoints().find(point=>contains(drawing(cell),point));
      const first=reachable();
      let extent=bounds();
      if (first && extent.left>=left && extent.right<=right && extent.top>=top && extent.bottom<=bottom
        && targetAt(portPoint(target))) return first;
      const minScale=0.3855432894295314;
      if ((extent.right-extent.left>right-left || extent.bottom-extent.top>bottom-top) && view.scale>minScale) {
        view.setScale(minScale);
        extent=bounds();
      }
      root.scrollLeft+=extent.left<left?extent.left-left:Math.max(0,extent.right-right);
      root.scrollTop+=extent.top<top?extent.top-top:Math.max(0,extent.bottom-bottom);
      const point=reachable();
      if (!point || !targetAt(portPoint(target))) throw Error('SCENARIO_RETARGET_PORT_UNREACHABLE');
      return point;
    },
    start(previous) {
      validateBefore();
      const tid=drawing(cell)?.getAttribute('data-tid');
      const bends=tid?exact(tid+';TargetBend',root).filter(visible):[];
      if (!bends.length && !previous) return null;
      const bend=unique(bends,'SCENARIO_RETARGET_BEND_NOT_UNIQUE');
      handler=selectedHandler();
      const point=center(bend.getBoundingClientRect());
      if (!contains(bend,point) || !targetAt(portPoint(target))
        || (previous && (previous.x!==point.x || previous.y!==point.y))) throw Error('SCENARIO_RETARGET_BEND_UNREACHABLE');
      return point;
    },
    target() {
      if (!validateBefore(true)) throw Error('SCENARIO_RETARGET_GRAPH_BLOCKED');
      if (selectedHandler().isTarget!==true || handler.index==null) throw Error('SCENARIO_RETARGET_GESTURE_CHANGED');
      const point=portPoint(target);
      if (!targetAt(point)) throw Error('SCENARIO_RETARGET_PORT_UNREACHABLE');
      return point;
    },
    dropReady(point) {
      if (!validateBefore(true)) return false;
      if (selectedHandler().isTarget!==true || handler.index==null || !targetAt(point))
        throw Error('SCENARIO_RETARGET_GESTURE_CHANGED');
      return handler.error==null && handler.marker?.validState?.cell===target.FCell;
    },
    verify() {
      return readback()?.output??null;
    },
    inspect,
    unchanged,
    cancel() {
      if (!sameDiagram()) throw Error('SCENARIO_RETARGET_GESTURE_CHANGED');
      if (graph.isMouseDown) {
        if (selectedHandler().isTarget!==true || handler.index==null || typeof handler.reset!=='function')
          throw Error('SCENARIO_RETARGET_GESTURE_CHANGED');
        handler.reset();
        graph.isMouseDown=false;
      }
      const events=['pointerup','mouseup','click'];
      const suppress=event=>{
        if (event.button!==0) return;
        event.preventDefault();
        event.stopImmediatePropagation();
      };
      for (const type of events) window.addEventListener(type,suppress,true);
      bound.finishRelease=()=>{ for (const type of events) window.removeEventListener(type,suppress,true); };
    },
    restore() {
      if (!sameDiagram() || graph.isMouseDown) return false;
      if (view.scale!==scale || view.translate.x!==x || view.translate.y!==y) view.scaleAndTranslate(scale,x,y);
      root.scrollLeft=scrollX;
      root.scrollTop=scrollY;
      return viewportRestored();
    },
  });
}

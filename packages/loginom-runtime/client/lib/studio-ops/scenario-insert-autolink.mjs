import {NODE_POSITION_MIN, NODE_TYPES} from '../node-contracts.mjs';

const actionKey = 'scenario.insert_autolink';
const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const index = {type:'integer', minimum:0, maximum:Number.MAX_SAFE_INTEGER};
const coordinate = {type:'integer', minimum:NODE_POSITION_MIN, maximum:10000};
const shape = (properties, required=Object.keys(properties)) => ({type:'object', additionalProperties:false, properties, required});
const linkProof = shape({link_guid:id, source_node_id:id, source_port_guid:id, target_node_id:id, target_port_guid:id});
const identities = {document_id:id, workflow_id:id};
const mode = {enum:['add','insert']};
const input = {operation_id:id, ...identities, mode, node_type:{enum:Object.keys(NODE_TYPES)},
  position:shape({x:coordinate,y:coordinate}), autolink:{type:'boolean'}, link_guid:id,
  source_node_id:id, target_node_id:id, output_port:index, input_port:index};
const output = shape({...identities, mode, requested_state_verified:{type:'boolean'},
  node_ids:{type:'array', maxItems:200, items:id}, new_links:{type:'array', maxItems:400, items:linkProof},
  missing_link_guids:{type:'array', maxItems:400, items:id},
  direct_link_present:{enum:[true,false,null]}, viewport_restored:{const:true}, package_saved:{const:false}});

export const scenarioInsertAutolinkOp = {
  tool:{
    name:'dock_scenario_insert_autolink',
    description:'Add one palette node in a prepared editable scenario. In add mode explicitly choose autolink:true (give source_node_id) or false (Alt). In insert mode replace a table link identified by link_guid or exact source/target node IDs and logical ports. Use free model coordinates. Inspect and recover the original operation if uncertain.',
    inputSchema:shape(input,['operation_id','document_id','workflow_id','mode','node_type','position']),
    annotations:{readOnlyHint:false, destructiveHint:true, idempotentHint:true, openWorldHint:false},
  },
  action:{action_key:actionKey, revision:'1', capability:actionKey, timeout_ms:30_000, output_schema:output},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const prepared=metadata.workspacePreparation;
    const state=prepared?.state;
    const workflowRef=state?.workflow_ref;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || workflowRef?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || state.package_ref?.read_only!==false)
      throw Error('A matching editable prepared scenario is required');
    const {operation_id,...parameters}=request;
    const {mode,autolink,link_guid,source_node_id,target_node_id,output_port,input_port}=parameters;
    if (mode==='add' && (typeof autolink!=='boolean' || !!source_node_id!==autolink
      || link_guid || target_node_id || output_port!==undefined || input_port!==undefined))
      throw Error('Add requires explicit autolink and a source_node_id only when autolink is true');
    if (mode==='insert' && (autolink!==undefined || (link_guid
      ? source_node_id || target_node_id || output_port!==undefined || input_port!==undefined
      : !source_node_id || !target_node_id || source_node_id===target_node_id)))
      throw Error('Insert requires link_guid or distinct source and target node IDs with optional logical ports');
    const type=NODE_TYPES[request.node_type];
    if (type.target_modes?.includes('new')===false
      || (mode==='insert' && (!type.tabular_inputs || !type.tabular_outputs || type.type==='control.condition')))
      throw Error('The palette type does not have the required table ports');
    const url=new URL(loginomUrl);
    const checkpoint={sourceOperation:prepared.operation_id, documentId:state.document_id, workflowRef,
      sessionId:metadata.sessionId, account:state.loginom_account, build:state.target.loginom_build,
      origin:url.origin, pathname:url.pathname};
    const palette=workflowRef.prefix+';ModelForm;colVendors_Компоненты>'+type.palette_group+'>'+type.title.replace(/\s/g,'_')+';TreeText';
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters,palette,icon:type.icon_class,actionKey}};
  },
  browserCode:task=>browserCode(task,false),
  verifyCode:task=>'async page=>'+browserCode(task,true),
  validateReceipt(operation,outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    if (!outcome.effect_possible || ['document_id','workflow_id','mode'].some(key=>outcome.output[key]!==operation.parameters[key])
      || (!outcome.output.requested_state_verified && outcome.phase!=='observed_state_accepted'))
      throw Error('The insert/autolink receipt differs from the admitted operation');
  },
  uncertainCode:'SCENARIO_INSERT_AUTOLINK_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation, observe the same scenario, and recover with accept_observed_state. Review the observed graph before making further changes.',
};

function browserCode(task,verifyOnly) {
  return `(${editScenario})(page,${JSON.stringify(task)},${inspectStudio},${verifyOnly})`;
}

async function editScenario(page,task,inspectStudio,verifyOnly) {
  let phase='preflight', effectPossible=verifyOnly, opened=false, abortedDrop=false, state, failure;
  const inspect=(command,parameters)=>page.evaluate(inspectStudio,{task,command,parameters});
  const wait=async (probe,deadline=task.deadline-700)=>{
    do {
      const result=await probe();
      if (result) return result;
      await page.waitForTimeout(80);
    } while (Date.now()<deadline);
    throw Error('SCENARIO_OBSERVATION_TIMEOUT');
  };
  const require=(condition,code)=>{if (!condition) throw Error(code);};
  const link=async (source,target)=>{
    const from=await inspect('reveal_ports',{source,target});
    await page.mouse.move(from.x,from.y);
    const points=await inspect('bind_ports',{source,target});
    let held=true;
    try {
      await page.mouse.down();
      await inspect('check_press');
      await page.mouse.move(points.target.x,points.target.y,{steps:16});
      const to=await wait(()=>inspect('link_target'));
      await page.mouse.move(to.x,to.y);
      await wait(()=>inspect('link_target',to));
      await page.mouse.up();
      held=false;
    } finally {
      try {
        if (held) {
          await inspect('cancel_link');
          await page.mouse.up();
        }
      } finally {
        await inspect('release_link');
      }
    }
    await wait(async()=>{
      const snapshot=await inspect('state');
      return snapshot?.new_links.some(edge=>edge.source_node_id===source.nodeId && edge.source_port_guid===source.portId
        && edge.target_node_id===target.nodeId && edge.target_port_guid===target.portId);
    });
  };
  try {
    if (verifyOnly) {
      // The recovery path may restore the view or cancel an owned prompt, but
      // cannot dispatch the palette drop, a port gesture, or a delete confirmation.
      await inspect('cancel_remove');
      await wait(()=>inspect('state'));
    } else {
      const plan=await inspect('preflight');
      opened=true;
      try {
        await page.locator('[data-tid='+JSON.stringify(task.palette)+']')
          .scrollIntoViewIfNeeded({timeout:Math.max(1,Math.min(15_000,task.deadline-Date.now()-700))});
      } catch {
        throw Error('SCENARIO_PALETTE_ITEM_UNREACHABLE');
      }
      let previousPalette;
      const placement=await wait(async()=>{
        const next=await inspect('placement');
        const stable=next && previousPalette?.x===next.palette.x && previousPalette.y===next.palette.y;
        previousPalette=next?.palette;
        return stable ? next : null;
      });
      const {palette,point}=placement;
      const suppressAutolink=task.parameters.autolink!==true;
      phase='add_node';
      await page.mouse.move(palette.x,palette.y);
      await inspect('check_drop_start',placement);
      effectPossible=true;
      let down=false, alt=false, checkingDrop=false;
      try {
        down=true;
        await page.mouse.down();
        if (suppressAutolink) {
          alt=true;
          await page.keyboard.down('Alt');
        }
        await page.mouse.move(point.x,point.y,{steps:24});
        checkingDrop=true;
        await inspect('check_drop',point);
        checkingDrop=false;
        await page.mouse.up();
        down=false;
      } finally {
        try {
          if (down) {
            // Release outside the canvas on an aborted drop.
            await page.mouse.move(palette.x,palette.y);
            await page.mouse.up();
          }
        } finally {
          if (alt) await page.keyboard.up('Alt');
        }
        abortedDrop=checkingDrop;
      }
      const added=await wait(()=>inspect('added'));
      if (plan.direct) {
        phase='connect_upstream';
        await link({nodeId:plan.direct.source_node_id,portId:plan.direct.source_port_guid},
          {nodeId:added.nodeId,portId:added.input});
        phase='remove_direct';
        const point=await inspect('reveal_direct');
        await page.mouse.click(point.x,point.y);
        await inspect('remove');
        await wait(()=>inspect('confirm_remove'));
        await wait(async()=> (await inspect('state'))?.direct_link_present===false);
        phase='connect_downstream';
        await link({nodeId:added.nodeId,portId:added.output},
          {nodeId:plan.direct.target_node_id,portId:plan.direct.target_port_guid});
      }
      phase='verify_topology';
      state=await wait(async()=>{
        const snapshot=await inspect('state');
        return snapshot?.requested_state_verified ? snapshot : null;
      });
    }
  } catch (error) {
    failure=String(error?.message??'').match(/\bSCENARIO_[A-Z_]+\b/)?.[0]??'SCENARIO_INSERT_AUTOLINK_UNCONFIRMED';
  }
  let restored=!opened && !verifyOnly;
  if (opened || verifyOnly) {
    if (failure) await inspect('cancel_remove').catch(()=>{});
    restored=await wait(()=>inspect('restore'),task.deadline).then(()=>true,()=>false);
    state=await inspect('state').catch(()=>null)??(verifyOnly?null:state);
  }
  const {graphUnchanged,...observedState}=state??{};
  if (abortedDrop && restored && graphUnchanged) effectPossible=false;
  const succeeded=restored && state && (verifyOnly ? !failure : !failure && state.requested_state_verified);
  const status=succeeded?'SUCCEEDED':effectPossible||!restored?'AMBIGUOUS':'NOT_APPLIED';
  return {status,action_key:task.actionKey,action_revision:'1',operation_id:task.operationId,
    phase:succeeded?(state.requested_state_verified?'verified':'observed_state_accepted'):phase,
    effect_possible:effectPossible||!restored, cleanup_complete:status!=='AMBIGUOUS', trace:[],
    output:state?{document_id:task.documentId,workflow_id:task.workflowRef.workflow_id,mode:task.parameters.mode,
      ...observedState,viewport_restored:restored,package_saved:false}:{viewport_restored:restored,package_saved:false},
    error:succeeded?null:{code:!restored?'SCENARIO_VIEWPORT_UNCONFIRMED':failure??'SCENARIO_TOPOLOGY_UNCONFIRMED',
      message:status==='AMBIGUOUS'
        ?'Inspect the original operation and verify the graph before continuing. Some steps may have applied.'
        :'The requested add or insert was refused before changing the graph.'}};
}

async function inspectStudio({task,command,parameters}) {
  const require=(condition,code)=>{if (!condition) throw Error(code);};
  const prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const source=prep?.receipts?.get(task.sourceOperation), owner=source?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const tab=main?.Items?.Workspace?.getActiveTab(), controller=tab?.Controller, model=controller?.FController;
  const diagram=model?.FDiagram, graph=diagram?.FmxGraph, root=graph?.container, view=graph?.view;
  const ref=task.workflowRef, prefix=ref.prefix+';ModelForm', p=task.parameters;
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const visible=e=>e?.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
    && getComputedStyle(e).visibility!=='hidden';
  const tabs=exact(ref.tab_tid), roots=exact(prefix+';cmpDiagram');
  const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(ref.prefix+';cnrNaviMode;b.s_')+']')];
  require(location.origin===task.origin && location.pathname===task.pathname && app?.Version===task.build
    && prep?.document===document && prep.id===task.documentId && !prep.stepActivation
    && !prep.connectionGuard?.get(task.sessionId)?.pending
    && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    && source?.phase==='verified' && source.workflowId===ref.workflow_id && JSON.parse(source.request).session===task.sessionId
    && owner && conn?.Connected===true && !!conn.Session && main.FReconnecting!==true && conn.UserName===task.account
    && owner.account===task.account && owner.connection===conn && owner.nativeSession===conn.Session
    && owner.remote===conn.FRemoteSession && owner.local===conn.FSession && source.packageNode?.ReadOnly===false
    && controller?.Node?.data?.node && controller.Node.data.node===(source.nodeTargetWorkflowNode??source.stepWorkflowNode)
    && tabs.length===1 && tabs[0]===source.tab && tabs[0].classList.contains('x-tab-active')
    && crumbs.length===ref.navigation_path.length && crumbs.every((e,i)=>e.getAttribute('data-tid')===ref.navigation_path[i].tid
      && e.textContent.trim()===ref.navigation_path[i].label)
    && model instanceof app.ModelForm && roots.length===1 && roots[0]===root && visible(root),
  'SCENARIO_WORKFLOW_CHANGED');

  const records=prep.scenarioInsertAutolink??=new Map();
  const original=records.get(task.operationId);
  if (command==='preflight') require(!original,'SCENARIO_ALREADY_ATTEMPTED');
  else require(original?.graph===graph && original.model===model && original.source===source && original.view===view,
    'SCENARIO_ORIGINAL_VIEW_UNAVAILABLE');
  const viewport=()=>[view.scale,view.translate?.x,view.translate?.y,root.scrollLeft,root.scrollTop];
  const idle=()=>!graph.isMouseDown && !graph.connectionHandler?.first
    && !model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph && !model.FDraggedNode;
  if (command==='restore') {
    if (!idle()) return false;
    const [scale,x,y,left,top]=original.viewport;
    const current=viewport();
    if (current[0]!==scale || current[1]!==x || current[2]!==y) view.scaleAndTranslate(scale,x,y);
    root.scrollLeft=left;
    root.scrollTop=top;
    return viewport().every((value,i)=>value===original.viewport[i]);
  }

  const modalSelector='[role="dialog"],[role="alertdialog"],[aria-modal="true"],.x-window,.bg-dialog,.x-message-box';
  const paletteDragActive=model.FCreateDraggedNodeStarted || model.FDraggingOverGraph;
  const ext=globalThis.Ext;
  const blockers=[...document.querySelectorAll(modalSelector+',.bg-mask-message,.x-mask-msg,[data-tid$=";WizrdMCF"]')].filter(e=>{
    if (!visible(e) || (command==='check_drop' && paletteDragActive && e.closest('.x-dd-drag-proxy'))) return false;
    const component=e.id && ext?.getCmp?.(e.id);
    if (component?.el?.dom===e && component.hidden===true) return false;
    const picker=e.closest('[data-tid="OpenDialogForm"]');
    const native=picker&&ext?.getCmp?.(picker.id);
    return !(native?.el?.dom===picker && native.hidden===true
      && [...prep.receipts.values()].some(entry=>entry.openDialogElement===picker && entry.openDialog===native));
  });
  const point=e=>{
    if (!visible(e)) return null;
    const b=e.getBoundingClientRect();
    return {x:b.x+b.width/2,y:b.y+b.height/2};
  };
  const hit=({x,y})=>document.elementFromPoint(x,y);
  const reach=e=>{
    const there=point(e);
    return there && e.contains(hit(there)) ? there : null;
  };
  const shape=cell=>view.getState(cell)?.shape?.node;
  const cellAt=({x,y})=>{
    const b=root.getBoundingClientRect();
    return graph.getCellAt(x-b.x+root.scrollLeft,y-b.y+root.scrollTop);
  };
  const inCanvas=({x,y})=>{
    const b=root.getBoundingClientRect();
    return x>=Math.max(0,b.x)+2 && x<=Math.min(innerWidth,b.right)-2
      && y>=Math.max(0,b.y)+2 && y<=Math.min(innerHeight,b.bottom)-2;
  };
  const selection=cell=>{
    const selected=graph.getSelectionCells();
    return selected.length===1 && selected[0]===cell;
  };
  const cancelOrConfirm=command==='confirm_remove' || command==='cancel_remove';
  if (cancelOrConfirm) {
    const attempt=original.remove;
    if (!attempt || attempt.confirmed || !blockers.length) return false;
    const message=exact('msgbox;cnt;cnt;cmp').filter(visible);
    const dialog=message[0]?.closest(modalSelector);
    const buttons=exact(command==='confirm_remove'?'msgbox;tlb;yes':'msgbox;tlb;no').filter(visible);
    const box=globalThis.Ext?.Msg;
    if (!dialog || message.length!==1 || buttons.length!==1 || !dialog.contains(buttons[0])
      || message[0].textContent.trim()!=='Удалить выделенную связь?' || !selection(attempt.cell)
      || (box && (box.el?.dom!==dialog || !box.cfg || box.cfg===attempt.previousConfig))
      || blockers.some(e=>!dialog.contains(e) && !e.contains(dialog)
        // Studio masks this model form while its own link confirmation is open.
        && !(e.matches('.bg-mask-message') && e.getAttribute('data-tid')===prefix && e.contains(root)))) return false;
    if (!reach(buttons[0]) || buttons[0].matches(':disabled,[aria-disabled="true"],.x-btn-disabled')) return false;
    attempt.confirmed=true;
    buttons[0].click();
    return true;
  }
  if (command==='release_link') {
    original.link?.clearRelease?.();
    original.link=null;
    return;
  }
  const handler=graph.connectionHandler, delegation=diagram.FHandlers?.FConnectionHandler?.FDelegationHandler;
  if (command==='cancel_link') {
    const drag=original.link;
    if (!drag) return;
    if (graph.isMouseDown || handler?.first) {
      require(drag.handler===handler && handler.previous?.cell===drag.from.FCell
        && (!drag.first || handler.first===drag.first) && typeof handler.reset==='function',
      'SCENARIO_LINK_DRAG_CHANGED');
      handler.reset();
      graph.isMouseDown=false;
      if (delegation) delegation.FMouseDown=false;
    }
    const types=['pointerup','mouseup','click'];
    const suppress=event=>{
      if (event.button!==0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    for (const type of types) window.addEventListener(type,suppress,true);
    drag.clearRelease=()=>{ for (const type of types) window.removeEventListener(type,suppress,true); };
    return true;
  }
  const mutatingGesture=['check_drop_start','check_drop','bind_ports','check_press','link_target','remove'].includes(command);
  if (mutatingGesture) require(Date.now()<task.deadline-700,'SCENARIO_OBSERVATION_TIMEOUT');
  if (blockers.length) {
    if (['state','added','link_target'].includes(command)) return null;
    throw Error('SCENARIO_GRAPH_BLOCKED');
  }
  if (['state','added'].includes(command) && !idle()) return null;

  const nodes=diagram.FNodes?.FCollection, links=diagram.FLinks?.FCollection;
  require(Array.isArray(nodes) && nodes.length<=201 && Array.isArray(links) && links.length<=512,'SCENARIO_GRAPH_UNAVAILABLE');
  const guid=value=>{
    const id=value?.FGuid;
    require(typeof id==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(id),'SCENARIO_GRAPH_IDENTITY_UNAVAILABLE');
    return id;
  };
  // Node IDs may contain the separator.
  const portKey=(nodeId,portId)=>`${encodeURIComponent(nodeId)}:${portId}`;
  const priorIds=new Set(original?.nodeFacts.map(node=>node.id));
  const priorLinks=new Map(original?.linkFacts.map(edge=>[edge.link_guid,edge]));
  const checkingDrag=command==='check_drop' && paletteDragActive;
  const previews=checkingDrag ? nodes.filter(node=>!priorIds.has(node?.FGuid)) : [];
  const previewNode=previews[0];
  require(previews.length===0 || (previews.length===1 && previewNode
    && (!previewNode.FIconCls || previewNode.FIconCls===task.icon)),'SCENARIO_GRAPH_CHANGED_BEFORE_DROP');
  const previewLinks=new Set(checkingDrag && p.autolink===true ? links.filter(link=>{
    if (!link || priorLinks.has(link.FGuid)) return false;
    const from=link.FSourcePort?.parent, to=link.FTargetPort?.parent;
    if (priorIds.has(from?.FGuid) && priorIds.has(to?.FGuid)) return false;
    return (previewNode && (from===previewNode || to===previewNode)) || link.FGuid==null || link.FGuid==='';
  }) : []);
  const grid=Number.isFinite(graph.gridSize) && graph.gridSize>0 ? graph.gridSize : 8;
  const position={x:Math.round(p.position.x/grid)*grid,y:Math.round(p.position.y/grid)*grid};
  const atPosition=({x,y})=>Math.abs(x-position.x)<0.1 && Math.abs(y-position.y)<0.1;
  const unexpectedDelta='SCENARIO_UNEXPECTED_NODE_OR_LINK_DELTA';
  let pendingDrop;
  if (command==='added') {
    const dropped=nodes.filter(node=>!priorIds.has(guid(node)));
    require(dropped.length<=1 && (p.autolink || links.every(link=>priorLinks.has(guid(link)))),unexpectedDelta);
    const node=dropped[0];
    if (node) {
      const g=node.FCell?.geometry, icon=node.FIconCls;
      const hasIcon=typeof icon==='string' && !!icon;
      const hasPosition=Number.isFinite(g?.x) && Number.isFinite(g?.y);
      require(!hasIcon || (icon===task.icon && (!hasPosition || atPosition(g))),unexpectedDelta);
      // Studio can publish the GUID before the palette node is ready to use.
      if (!hasIcon || !hasPosition || !Number.isFinite(g.width) || !Number.isFinite(g.height) || !node.FPorts?.length)
        pendingDrop=node;
    }
  }
  const nativeNodes=new Map(), nativePorts=new Map(), nativeLinks=new Map();
  const nodeFacts=nodes.filter(node=>node!==pendingDrop && node!==previewNode).map(node=>{
    const id=guid(node), g=node.FCell?.geometry;
    require(!nativeNodes.has(id) && g && [g.x,g.y,g.width,g.height].every(Number.isFinite),'SCENARIO_NODE_IDENTITY_UNAVAILABLE');
    nativeNodes.set(id,node);
    for (const port of node.FPorts.flatMap(group=>group.FCollection)) {
      require(port.parent===node,'SCENARIO_PORT_IDENTITY_UNAVAILABLE');
      if (port.FCell==null || (port.FSubType===10 && !port.FGuid)) continue;
      const key=portKey(id,guid(port));
      require(!nativePorts.has(key) && port.FCell.parent===node.FCell,'SCENARIO_PORT_IDENTITY_UNAVAILABLE');
      nativePorts.set(key,port);
    }
    return {id,x:g.x,y:g.y,width:g.width,height:g.height,icon:node.FIconCls};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  // A native autolink can already point at the dropped node before its ports are indexed.
  const observableLinks=pendingDrop ? links.filter(link=>
    priorLinks.has(guid(link)) || link.FTargetPort?.parent!==pendingDrop) : links;
  const linkFacts=observableLinks.filter(link=>!previewLinks.has(link)).map(link=>{
    const from=link.FSourcePort, to=link.FTargetPort, cell=link.FCell, id=guid(link);
    const sourcePortId=guid(from), targetPortId=guid(to);
    const sourceNodeId=guid(from.parent), targetNodeId=guid(to.parent);
    require(!nativeLinks.has(id) && nativePorts.get(portKey(sourceNodeId,sourcePortId))===from
      && nativePorts.get(portKey(targetNodeId,targetPortId))===to
      && cell?.source===from.FCell && cell?.target===to.FCell
      && from.FCell.edges?.includes(cell) && to.FCell.edges?.includes(cell),'SCENARIO_LINK_IDENTITY_UNAVAILABLE');
    nativeLinks.set(id,link);
    return {link_guid:id,source_node_id:sourceNodeId,source_port_guid:sourcePortId,
      target_node_id:targetNodeId,target_port_guid:targetPortId};
  }).sort((a,b)=>a.link_guid.localeCompare(b.link_guid));
  const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const table=(port,direction)=>port?.FType===direction && port.FSubType===1 && port.parent.FLocked!==true;
  const tablePort=(node,direction,i=0)=>node?.FPorts.flatMap(group=>group.FCollection)
    .filter(port=>table(port,direction))[i];
  const checkAutolink=()=>{
    const sourceNode=nativeNodes.get(p.source_node_id);
    const initialScale=diagram.FInitialScale;
    require(Number.isFinite(initialScale) && initialScale>0,'SCENARIO_AUTOLINK_ZONE_REQUIRED');
    const x=(position.x+view.translate.x)*initialScale;
    const inputLeft=x-16*initialScale;
    const inputAnchorX=inputLeft+7.5*view.scale/initialScale;
    const candidates=[...nativePorts.values()].flatMap(port=>{
      if (port.FType!==1 || ![1,2,3,6].includes(port.FSubType)) return [];
      const point=port.GetCoordsForAutoLink();
      return point && point.left>inputLeft-192 && point.left<inputAnchorX ? [{port,...point}] : [];
    });
    const intended=candidates.filter(({port})=>port.parent===sourceNode);
    require(intended.length && sourceNode.FLocked!==true,'SCENARIO_AUTOLINK_ZONE_REQUIRED');
    // At most one input per compatible subtype can autolink. Before dragging,
    // the output subtypes in reach bound the compatible input subtypes.
    const possibleLinks=new Set(candidates.map(({port})=>port.FSubType)).size;
    require(links.length+possibleLinks<=400,'SCENARIO_GRAPH_LIMIT');
    // Both outputs are left of the input anchor, so the aligned output with greater X is closer.
    require(candidates.every(candidate=>candidate.port.parent===sourceNode || intended.some(own=>
      own.port.FSubType===candidate.port.FSubType && own.top===candidate.top
      && own.left>candidate.left)),'SCENARIO_AUTOLINK_SOURCE_AMBIGUOUS');
  };
  if (command==='preflight') {
    require(idle(),'SCENARIO_GRAPH_BUSY');
    require(nodes.length+1<=200 && links.length+(p.mode==='insert'?1:0)<=400,'SCENARIO_GRAPH_LIMIT');
    // Reserve room for the node body at the native snapped position.
    require(!nodeFacts.some(g=>position.x<g.x+g.width && position.x+56>g.x
      && position.y<g.y+g.height && position.y+56>g.y),'SCENARIO_POSITION_OCCUPIED');
    const candidates=p.mode==='insert' && !p.link_guid ? linkFacts.filter(edge=>
      edge.source_node_id===p.source_node_id && edge.target_node_id===p.target_node_id
      && (p.output_port===undefined || edge.source_port_guid===tablePort(nativeNodes.get(p.source_node_id),1,p.output_port)?.FGuid)
      && (p.input_port===undefined || edge.target_port_guid===tablePort(nativeNodes.get(p.target_node_id),0,p.input_port)?.FGuid)) : [];
    const direct=p.mode==='insert'?(p.link_guid?linkFacts.find(edge=>edge.link_guid===p.link_guid)
      :candidates.length===1?candidates[0]:null):null;
    if (p.mode==='insert') require(direct && table(nativePorts.get(portKey(direct.source_node_id,direct.source_port_guid)),1)
      && table(nativePorts.get(portKey(direct.target_node_id,direct.target_port_guid)),0)
      && linkFacts.filter(edge=>edge.target_node_id===direct.target_node_id && edge.target_port_guid===direct.target_port_guid).length===1
      && linkFacts.filter(edge=>edge.source_node_id===direct.source_node_id && edge.target_node_id===direct.target_node_id).length===1
      && direct.source_node_id!==direct.target_node_id,'SCENARIO_DIRECT_TABLE_LINK_REQUIRED');
    if (p.autolink) {
      const anchor=nodeFacts.find(node=>node.id===p.source_node_id);
      require(anchor && position.x>=anchor.x+anchor.width && position.x<=anchor.x+192
        && Math.abs(position.y-anchor.y)<=anchor.height,'SCENARIO_AUTOLINK_ZONE_REQUIRED');
      checkAutolink();
    }
    const originalView=viewport();
    require(originalView.every(Number.isFinite) && originalView[0]>0 && typeof view.scaleAndTranslate==='function',
      'SCENARIO_VIEWPORT_UNAVAILABLE');
    records.set(task.operationId,{source,model,graph,view,viewport:originalView,direct,nodeFacts,linkFacts});
    return {direct};
  }
  const direct=original.direct;
  const newNodes=nodeFacts.filter(node=>!priorIds.has(node.id));
  const newLinks=linkFacts.filter(edge=>!priorLinks.has(edge.link_guid));
  const currentLinks=new Map(linkFacts.map(edge=>[edge.link_guid,edge]));
  const missing=original.linkFacts.filter(edge=>!equal(currentLinks.get(edge.link_guid),edge));
  const withinPixel=(a,b)=>Math.abs(a-b)<1;
  const existingNodes=nodeFacts.filter(node=>priorIds.has(node.id));
  const unchangedNodes=existingNodes.length===original.nodeFacts.length && existingNodes.every((node,i)=>{
    const prior=original.nodeFacts[i];
    return node.id===prior.id && node.icon===prior.icon
      && ['x','y','width','height'].every(key=>withinPixel(node[key],prior[key]));
  });
  const directPresent=direct?linkFacts.some(edge=>edge.source_node_id===direct.source_node_id && edge.target_node_id===direct.target_node_id):null;
  const added=newNodes.length===1 && newNodes[0].icon===task.icon && atPosition(newNodes[0])
      ? nativeNodes.get(newNodes[0].id) : null;
  const newInput=tablePort(added,0)?.FGuid, newOutput=tablePort(added,1)?.FGuid;
  const hasEdge=(fromNode,fromPort,toNode,toPort)=>newLinks.some(edge=>
    edge.source_node_id===fromNode && edge.source_port_guid===fromPort
    && edge.target_node_id===toNode && edge.target_port_guid===toPort);
  if (command==='state') {
    const verified=!!added && unchangedNodes && (direct
      ? !directPresent && missing.length===1 && missing[0].link_guid===direct.link_guid && newLinks.length===2
        && hasEdge(direct.source_node_id,direct.source_port_guid,added.FGuid,newInput)
        && hasEdge(added.FGuid,newOutput,direct.target_node_id,direct.target_port_guid)
      : !missing.length && (p.autolink?newLinks.length===1 && newLinks[0].source_node_id===p.source_node_id
        && nativePorts.get(portKey(newLinks[0].source_node_id,newLinks[0].source_port_guid)).FType===1
        && newLinks[0].target_node_id===added.FGuid
        && nativePorts.get(portKey(newLinks[0].target_node_id,newLinks[0].target_port_guid)).FType===0:newLinks.length===0));
    return {graphUnchanged:unchangedNodes && !newNodes.length && !newLinks.length && !missing.length,
      requested_state_verified:verified,node_ids:newNodes.map(node=>node.id),new_links:newLinks,
      missing_link_guids:missing.map(edge=>edge.link_guid),direct_link_present:directPresent};
  }
  if (command==='added') {
    require(unchangedNodes && !missing.length,unexpectedDelta);
    if (pendingDrop || (!newNodes.length && !newLinks.length)) return null;
    require(added,unexpectedDelta);
    if (direct && (!newInput || !newOutput)) return null;
    let timer;
    try {
      await Promise.race([Promise.resolve(added.GetNodeName?.()),new Promise((_,reject)=>{
        const timeout=Math.max(0,Math.min(1000,task.deadline-Date.now()-700));
        timer=setTimeout(()=>reject(Error('SCENARIO_NEW_NODE_NAME_UNAVAILABLE')),timeout);
      })]);
    } finally { clearTimeout(timer); }
    return {nodeId:added.FGuid,input:newInput,output:newOutput};
  }

  // Scroll and zoom the already bound canvas only. The original transform is
  // kept in the preparation receipt, including across verification retries.
  const reveal=measure=>{
    const b=root.getBoundingClientRect();
    const left=Math.max(b.x,0)+8, right=Math.min(b.right,innerWidth)-8;
    const top=Math.max(b.y,0)+8, bottom=Math.min(b.bottom,innerHeight)-8;
    let points=measure();
    const span=(axis,edge)=>Math[edge](...points.map(p=>p[axis]));
    if ((span('x','max')-span('x','min')>right-left || span('y','max')-span('y','min')>bottom-top)
      && view.scale>0.3855432894295314) {
      view.setScale(0.3855432894295314);
      points=measure();
    }
    root.scrollLeft+=Math.max(0,span('x','max')-right)+Math.min(0,span('x','min')-left);
    root.scrollTop+=Math.max(0,span('y','max')-bottom)+Math.min(0,span('y','min')-top);
  };
  const project=()=>{
    const b=root.getBoundingClientRect();
    return {x:b.x+(position.x+view.translate.x)*view.scale-root.scrollLeft,
      y:b.y+(position.y+view.translate.y)*view.scale-root.scrollTop};
  };
  if (['placement','check_drop_start','check_drop'].includes(command)) {
    require(unchangedNodes && !newNodes.length && !newLinks.length && !missing.length,'SCENARIO_GRAPH_CHANGED_BEFORE_DROP');
    if (command!=='check_drop') require(idle(),'SCENARIO_GRAPH_BUSY');
    if (command==='placement') {
      reveal(()=>[project()]);
      if (!inCanvas(project()) && view.scale>0.3855432894295314) {
        view.setScale(0.3855432894295314);
        reveal(()=>[project()]);
      }
    }
    const destination=project();
    const selected=command==='check_drop'?parameters:destination;
    const top=hit(selected);
    const inside=inCanvas(selected);
    const cell=inside?cellAt(selected):null;
    const overPreview=cell && (cell===previewNode?.FCell || [...previewLinks].some(link=>link.FCell===cell))
      && ![...nativeNodes.values(),...nativeLinks.values()].some(entry=>entry.FCell===cell);
    require(inside && (!cell || overPreview) && (root.contains(top)
      || (checkingDrag && top?.closest('.x-dd-drag-proxy,.x-dd-drag-ghost,.bg-drag-proxy'))),
    'SCENARIO_DROP_NOT_FREE');
    if (command==='check_drop') {
      require(paletteDragActive
        && withinPixel(destination.x,selected.x) && withinPixel(destination.y,selected.y),'SCENARIO_PALETTE_DRAG_CHANGED');
      return true;
    }
    const rows=exact(task.palette);
    require(rows.length===1,'SCENARIO_PALETTE_ITEM_UNREACHABLE');
    const source=reach(rows[0]);
    if (command==='placement' && !source) return null;
    require(source,'SCENARIO_PALETTE_ITEM_UNREACHABLE');
    const plan={point:destination,palette:source};
    if (command==='check_drop_start') {
      require(withinPixel(plan.point.x,parameters.point.x) && withinPixel(plan.point.y,parameters.point.y)
        && equal(plan.palette,parameters.palette),'SCENARIO_PALETTE_POSITION_CHANGED');
      if (p.autolink) checkAutolink();
    }
    return plan;
  }

  const upstreamReady=direct && added && unchangedNodes && newLinks.length===1
    && hasEdge(direct.source_node_id,direct.source_port_guid,added.FGuid,newInput);
  const directCell=direct && nativeLinks.get(direct.link_guid)?.FCell;
  if (command==='reveal_direct' || command==='remove') {
    require(idle() && upstreamReady && !missing.length && directCell?.edge===true,'SCENARIO_DIRECT_LINK_CHANGED');
    if (command==='remove') {
      const buttons=exact(prefix+';btnRemoveSelected');
      const button=buttons[0];
      require(!original.remove && selection(directCell) && buttons.length===1
        && button.closest('[data-tid='+JSON.stringify(prefix+';tlbModel')+']') && reach(button)
        && !button.matches(':disabled,[aria-disabled="true"],.x-btn-disabled'),'SCENARIO_DELETE_CONTROL_UNREACHABLE');
      original.remove={cell:directCell,previousConfig:globalThis.Ext?.Msg?.cfg};
      button.click();
      return true;
    }
    const edge=shape(directCell);
    const curvePoint=()=>{
      const drawing=shape(directCell);
      const curves=[drawing,...(drawing?.querySelectorAll('path')??[])].filter(e=>e && typeof e.getTotalLength==='function');
      return curves.flatMap(curve=>{
        const matrix=curve.getScreenCTM();
        if (!matrix) return [];
        const length=curve.getTotalLength();
        return [.5,.25,.75].map(fraction=>{
          const p=curve.getPointAtLength(length*fraction);
          return new DOMPoint(p.x,p.y).matrixTransform(matrix);
        });
      });
    };
    const reachable=()=>curvePoint().find(point=>inCanvas(point) && shape(directCell)?.contains(hit(point)));
    if (!reachable()) {
      require(edge && curvePoint().length,'SCENARIO_LINK_DRAWING_UNAVAILABLE');
      reveal(()=>curvePoint().slice(0,1));
    }
    const target=reachable();
    require(target,'SCENARIO_LINK_DRAWING_UNREACHABLE');
    return {x:target.x,y:target.y};
  }

  const drag=original.link;
  const from=nativePorts.get(parameters?.source ? portKey(parameters.source.nodeId,parameters.source.portId)
    : portKey(drag?.from.parent?.FGuid,drag?.from.FGuid));
  const to=nativePorts.get(parameters?.target ? portKey(parameters.target.nodeId,parameters.target.portId)
    : portKey(drag?.to.parent?.FGuid,drag?.to.FGuid));
  const upstream=from?.parent?.FGuid===direct?.source_node_id && from?.FGuid===direct?.source_port_guid
    && to?.parent?.FGuid===added?.FGuid && to?.FGuid===newInput
    && !missing.length && !newLinks.length;
  const downstream=upstreamReady && !directPresent && missing.length===1 && missing[0].link_guid===direct.link_guid
    && from?.parent?.FGuid===added.FGuid && from?.FGuid===newOutput
    && to?.parent?.FGuid===direct.target_node_id && to?.FGuid===direct.target_port_guid;
  require(added && unchangedNodes && (upstream||downstream) && table(from,1) && table(to,0)
    && !to.FCell.edges?.length,'SCENARIO_REWIRE_ENDPOINTS_CHANGED');
  const portPoint=port=>point(shape(port.FCell));
  const portReach=(port,there)=>{
    if (!there || !inCanvas(there)) return false;
    const dom=shape(port.FCell), top=hit(there);
    return root.contains(top) && (dom?.contains(top) || cellAt(there)===port.FCell);
  };
  if (command==='reveal_ports' || command==='bind_ports') {
    require(idle(),'SCENARIO_GRAPH_BUSY');
    if (command==='reveal_ports' && ![from,to].every(port=>portReach(port,portPoint(port)))) {
      reveal(()=>{
        const points=[portPoint(from),portPoint(to)];
        require(points.every(Boolean),'SCENARIO_TABLE_PORT_UNREACHABLE');
        return points;
      });
    }
    const points={source:portPoint(from),target:portPoint(to)};
    require(portReach(from,points.source) && portReach(to,points.target),'SCENARIO_TABLE_PORT_UNREACHABLE');
    if (command==='reveal_ports') return points.source;
    original.link={from,to,handler};
    return points;
  }
  require(drag?.from===from && drag.to===to && drag.handler===handler
    && graph.isMouseDown && handler.first && handler.previous?.cell===from.FCell && delegation?.FMouseDown===true,
  'SCENARIO_LINK_DRAG_CHANGED');
  if (command==='check_press') {
    drag.first=handler.first;
    drag.delegation=delegation;
    return true;
  }
  require(command==='link_target' && drag.first===handler.first && drag.delegation===delegation,'SCENARIO_LINK_DRAG_CHANGED');
  const validated=diagram.FValidatedConnectionsCache?.FCache?.[from.FCell.id]?.[to.FCell.id];
  require(validated!==false,'SCENARIO_PORTS_REJECTED');
  if (validated!==true || handler.error!=null || handler.marker?.validState?.cell!==to.FCell) return null;
  const target=portPoint(to);
  return portReach(to,target) && (!parameters || equal(target,parameters)) ? target : null;
}

import {NODE_TYPES} from '../node-contracts.mjs';
import {samePlacementGraph} from '../node-placement.mjs';
import {readGraph} from '../node-target-browser.mjs';
import {
  STUDIO_ID_SCHEMA, studioObjectSchema, prepareStudioScenario,
  makeStudioReceipt, makeStudioBrowserCode, makeStudioVerifyCode,
} from './shared-browser.mjs';

const actionKey = 'studio.variables.scenario_link';
const identity = {document_id:STUDIO_ID_SCHEMA,workflow_id:STUDIO_ID_SCHEMA};
const change = {enum:['connect','replace','remove','cancel_remove']};
const endpoint = {source_port_guid:STUDIO_ID_SCHEMA,target_port_guid:STUDIO_ID_SCHEMA};
const output = studioObjectSchema({...identity,...endpoint,change,link_guid:STUDIO_ID_SCHEMA,previous_link_guid:STUDIO_ID_SCHEMA,
  changed:{type:'boolean'},package_saved:{const:false}},
[...Object.keys(identity),...Object.keys(endpoint),'change','link_guid','changed','package_saved']);

export const variablesScenarioLinkOp = {
  tool:{
    name:'dock_variables_scenario_link',
    description:'Connect a free variable or control input, replace its source explicitly, or remove or cancel removal of one variable link in the prepared graph. Use observed native port GUIDs. Replace requires the previous source port GUID. An existing native link GUID can also be supplied as a guard. Inspect the same operation if uncertain.',
    inputSchema:studioObjectSchema({operation_id:STUDIO_ID_SCHEMA,...identity,...endpoint,change,link_guid:STUDIO_ID_SCHEMA,previous_source_port_guid:STUDIO_ID_SCHEMA},
      ['operation_id',...Object.keys(identity),...Object.keys(endpoint),'change']),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,output_schema:output},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,context) {
    if (request.link_guid && request.change==='connect' ||
      Boolean(request.previous_source_port_guid)!==(request.change==='replace') ||
      request.previous_source_port_guid===request.source_port_guid)
      throw Error('Supply a different, observed previous source port for replacement. Connect requires a free input.');
    return prepareStudioScenario(request,context,{extraTask:{types:NODE_TYPES}});
  },
  browserCode:task=>makeStudioBrowserCode(run,task,inspect,readGraph,samePlacementGraph,makeStudioReceipt,actionKey,safeLinkReason),
  verifyCode:task=>makeStudioVerifyCode(run,task,inspect,readGraph,samePlacementGraph,makeStudioReceipt,actionKey,safeLinkReason),
  validateReceipt({parameters:p},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const o = outcome.output;
    if ([...Object.keys(identity),...Object.keys(endpoint),'change'].some(key=>o[key]!==p[key]) ||
      o.changed!==(p.change!=='cancel_remove') ||
      (p.change==='replace' ? !o.previous_link_guid || o.link_guid===o.previous_link_guid ||
        p.link_guid && o.previous_link_guid!==p.link_guid
        : p.link_guid && o.link_guid!==p.link_guid))
      throw Error('The confirmed variable link differs from the admitted request');
  },
  uncertainCode:'VARIABLE_SCENARIO_LINK_UNCONFIRMED',
  inspectInstruction:'Inspect the same operation_id and observe the prepared graph before any further changes.',
};

function safeLinkReason(error,stage) {
  const allowed = [
    'The link drag deadline elapsed',
    'The previous rendered link differs from the admitted request',
    'The original graph proof is unavailable',
    'A neighboring node, port or edge changed',
    'The rendered variable link differs from the native result',
    'The prepared graph changed',
    'The graph is blocked',
    'The graph is busy',
    'The graph inventory is unavailable',
    'An unbound or ambiguous node',
    'The port inventory is unavailable',
    'An unbound or ambiguous port',
    'An unbound or ambiguous link',
    'The addressed ports are not variable flow endpoints',
    'The original link binding was lost',
    'A neighboring native edge changed',
    'Cancellation changed the graph',
    'The old native link still exists',
    'The removed input still has a source',
    'The expected replacement was not observed',
    'The input occupancy or prior source changed',
    'The original graph changed',
    'A rendered variable port has a different or unsupported owner',
    'A port owner is busy',
    'The requested connection would form a cycle',
    'The native link inventory is full',
    'The variable ports are not reachable',
    'The exact edge is not rendered',
    'The exact edge is not reachable',
    'The native variable drag owner changed',
    'Studio rejected the requested variable ports',
    'The native drop target is no longer ready',
    'The selected object is not the addressed link',
    'The owned remove command is unavailable',
    'The exact single-link confirmation is unavailable',
  ];
  if (['bind','start','validation','toolbar','confirm','verify'].includes(stage))
    allowed.push(`Timed out waiting for ${stage}`);
  const message = error?.message;
  if (typeof message!=='string') return 'unknown';
  const reason = message.startsWith('page.evaluate: ')
    ? message.replace(/^page\.evaluate: (?:Error: )?/,'').split('\n    at ',1)[0]
    : message;
  return allowed.find(entry=>entry===reason)??'unknown';
}

async function run(page,task,runtime,poll,evaluate,inspect,readGraph,sameGraph,receipt,actionKey,safeReason) {
  const p = task.parameters;
  const dropping = ['connect','replace'].includes(p.change);
  const cancel = p.change==='cancel_remove';
  const proofKey = Symbol.for('loginom-dock.variables-scenario-link-proof.v1');
  const deadline = task.deadline-500;
  let stage = 'read_before';
  const view = (phase,position)=>evaluate(page,task,runtime,inspect,{phase,task,position});
  const wait = phase=>{
    stage = phase;
    return poll(page,deadline,()=>view(phase),{label:phase});
  };
  const checkDeadline = ()=>{
    if (Date.now()>=deadline) throw Error('The link drag deadline elapsed');
  };
  const read = ()=>readGraph(page,{...task,track_link_guids:true,
    request:{document_id:p.document_id,workflow_ref:task.workflowRef}});
  const targetsPort = (link,binding)=>link.target===binding.targetNode && link.target_port_guid===p.target_port_guid;
  const neighbors = (graph,binding)=>{
    const {nodes,variable_links=[],...rest} = graph;
    return {...rest,
      nodes:cancel?nodes:nodes.map(node=>node.ref?.node_id===binding.targetNode?{...node,label:''}:node),
      variable_links:variable_links.filter(link=>!targetsPort(link,binding))};
  };
  let attempted = !!task.verifyOnly, held = false, releaseStarted = false;
  let proof = page[proofKey];
  try {
    if (!task.verifyOnly) {
      const before = await read();
      const {points,...binding} = await wait('bind');
      stage = 'before_check';
      const old = (before.variable_links??[]).filter(link=>targetsPort(link,binding));
      if (p.change==='connect' ? old.length!==0 : old.length!==1 || old[0].native_link_guid!==binding.previous ||
        old[0].source!==binding.oldSourceNode ||
        old[0].source_port_guid!==(p.previous_source_port_guid??p.source_port_guid))
        throw Error('The previous rendered link differs from the admitted request');
      proof = {operation:task.operationId,before,binding};
      page[proofKey] = proof;
      attempted = true;
      if (dropping) {
        stage = 'start';
        await page.mouse.move(points.from.x,points.from.y);
        await wait('start');
        checkDeadline();
        held = true;
        await page.mouse.down();
        checkDeadline();
        stage = 'validation';
        await page.mouse.move(points.to.x,points.to.y,{steps:10});
        const validation = await wait('validation');
        checkDeadline();
        stage = 'drop';
        if (!validation.ready || validation.point.x!==points.to.x || validation.point.y!==points.to.y)
          await page.mouse.move(validation.point.x,validation.point.y);
        await view('drop',validation.point);
        checkDeadline();
        releaseStarted = true;
        await page.mouse.up();
        held = false;
      } else {
        stage = 'toolbar';
        await page.mouse.click(points.x,points.y);
        await wait('toolbar');
        await wait('confirm');
      }
    }
    stage = 'verify';
    if (proof?.operation!==task.operationId) throw Error('The original graph proof is unavailable');
    const linkGuid = await wait('verify');
    stage = 'read_after';
    const after = await read();
    const {binding} = proof;
    if (!sameGraph(neighbors(proof.before,binding),neighbors(after,binding))) throw Error('A neighboring node, port or edge changed');
    const current = (after.variable_links??[]).filter(link=>targetsPort(link,binding));
    const expected = dropping || cancel;
    if (current.length!==Number(expected) || expected && (current[0].native_link_guid!==linkGuid ||
      current[0].source!==binding.sourceNode || current[0].source_port_guid!==p.source_port_guid))
      throw Error('The rendered variable link differs from the native result');
    return receipt(task,{actionKey,status:'SUCCEEDED',effectPossible:!cancel,output:{
      document_id:p.document_id,workflow_id:p.workflow_id,source_port_guid:p.source_port_guid,
      target_port_guid:p.target_port_guid,change:p.change,link_guid:linkGuid,changed:!cancel,
      ...(p.change==='replace'?{previous_link_guid:binding.previous}:{}),
    }});
  } catch (error) {
    if (held) {
      try {
        if (await view('cancel_drag').catch(()=>false)) await page.keyboard.press('Escape').catch(()=>{});
        // If ownership or cancellation is uncertain, release away from the ports.
        if (!await view('release_cancelled_drag').catch(()=>false)) await page.mouse.move(-1,-1).catch(()=>{});
        await page.mouse.up();
        if (!releaseStarted && Date.now()<task.deadline &&
          await view('release_cancelled_drag') && sameGraph(proof.before,await read())) attempted = false;
      } catch {
        // Keep the operation pending when release or the unchanged graph cannot be proved.
      }
    }
    const message = attempted?'Inspect the original variable link operation.':'The addressed ports or existing link could not be verified.';
    return receipt(task,{actionKey,status:attempted?'AMBIGUOUS':'NOT_APPLIED',effectPossible:attempted,
      cleanupComplete:!attempted,code:attempted?'VARIABLE_SCENARIO_LINK_UNCONFIRMED':'VARIABLE_SCENARIO_LINK_REFUSED',
      message:`${message} [stage=${stage} reason=${safeReason(error,stage)}]`});
  }
}

function inspect(studio,{phase,task,position}) {
  const {need,requireSession,exact,one,hitPoint,text,native,visible,classifyOverlays} = studio;
  const {prep,prepare,model,app,prefix} = requireSession();
  const p = task.parameters;
  const diagram = model?.FDiagram;
  const graph = diagram?.FmxGraph;
  const canvas = one(exact(prefix+';ModelForm;cmpDiagram'));
  const navigation = studio.all('[data-tid^='+JSON.stringify(prefix+';cnrNaviMode;b.s_')+']');
  need(model instanceof app.ModelForm && canvas===graph?.container &&
    navigation.length===task.workflowRef.navigation_path.length &&
    navigation.every((el,i)=>el.getAttribute('data-tid')===task.workflowRef.navigation_path[i].tid
      && text(el)===task.workflowRef.navigation_path[i].label),'The prepared graph changed');
  const dialog = phase==='confirm'?one(classifyOverlays({prep}).dialogs):null;
  const overlays = classifyOverlays({prep,expectedModal:dialog,ownedWizard:one(exact(prefix+';ModelForm'))});
  if (overlays.hasBlockingOverlay && (['verify','toolbar'].includes(phase) || dialog)) return null;
  need(!overlays.hasBlockingOverlay && !exact('mn').length,'The graph is blocked');
  if (phase==='confirm' && !dialog) return null;
  need(!model.FCreateDraggedNodeStarted && !model.FDraggingOverGraph && !model.FDraggedNode &&
    (['validation','drop','cancel_drag'].includes(phase) || !graph.isMouseDown),'The graph is busy');

  const nodes = diagram.FNodes?.FCollection, edges = diagram.FLinks?.FCollection;
  need(Array.isArray(nodes) && nodes.length<=200 && Array.isArray(edges) && edges.length<=400,'The graph inventory is unavailable');
  const ports = new Set(), portsByGuid = new Map(), nodeIds = new Set(), edgeIds = new Set();
  for (const node of nodes) {
    need(node.FGuid && !nodeIds.has(node.FGuid) && node.FCell && Array.isArray(node.FPorts)
      && node.FPorts.length<=16,'An unbound or ambiguous node');
    nodeIds.add(node.FGuid);
    const portIds = new Set();
    for (const group of node.FPorts) {
      need(Array.isArray(group.FCollection) && group.FCollection.length<=100,'The port inventory is unavailable');
      for (const port of group.FCollection) {
        if (port.FSubType===10 && !port.FGuid) continue;
        need(port.FGuid && !portIds.has(port.FGuid) && port.parent===node &&
          port.FCell?.parent===node.FCell,'An unbound or ambiguous port');
        portIds.add(port.FGuid);
        ports.add(port);
        // The request supplies bare GUIDs. Only unambiguous ones can bind an endpoint.
        portsByGuid.set(port.FGuid,portsByGuid.has(port.FGuid)?null:port);
      }
    }
  }
  const state = edges.map(edge=>{
    const from = edge.FSourcePort, to = edge.FTargetPort, cell = edge.FCell;
    need(edge.FGuid && !edgeIds.has(edge.FGuid) && cell?.id && from && to &&
      ports.has(from) && ports.has(to) &&
      cell.source===from.FCell && cell.target===to.FCell &&
      from.FCell.edges?.includes(cell) && to.FCell.edges?.includes(cell),'An unbound or ambiguous link');
    edgeIds.add(edge.FGuid);
    return {guid:edge.FGuid,cellId:cell.id,from:[from.parent.FGuid,from.FGuid],to:[to.parent.FGuid,to.FGuid]};
  }).sort((a,b)=>a.guid.localeCompare(b.guid));
  const source = portsByGuid.get(p.source_port_guid), target = portsByGuid.get(p.target_port_guid);
  const oldSource = portsByGuid.get(p.previous_source_port_guid??p.source_port_guid);
  need(source?.FType===1 && source.FSubType===3 && oldSource?.FType===1 && oldSource.FSubType===3 &&
    target?.FType===0 && [3,4].includes(target.FSubType),'The addressed ports are not variable flow endpoints');
  const incoming = edges.filter(edge=>edge.FTargetPort===target);
  const original = prep.variablesScenarioLink;
  const same = (left,right)=>JSON.stringify(left)===JSON.stringify(right);
  const neighbors = state.filter(({to:[nodeGuid,portGuid]})=>
    nodeGuid!==target.parent.FGuid || portGuid!==target.FGuid);
  const shape = cell=>graph.view.getState(cell)?.shape?.node;

  if (phase!=='bind')
    need(original?.operation===task.operationId && original.graph===graph && original.source===source &&
      original.target===target && original.oldSource===oldSource,'The original link binding was lost');

  const handler = graph.connectionHandler;
  const delegation = diagram.FHandlers?.FConnectionHandler?.FDelegationHandler;
  const ownsDrag = ()=>handler && handler===original.handler && graph.isMouseDown===true && handler.first &&
    handler.previous?.cell===original.sourceCell && source.FCell===original.sourceCell &&
    target.FCell===original.targetCell && delegation?.FMouseDown===true;
  const dragging = ['replace','connect'].includes(p.change);
  if (phase==='verify') {
    need(original.issued && same(neighbors,original.neighbors),'A neighboring native edge changed');
    if (p.change==='cancel_remove') {
      need(same(state,original.state) && incoming[0]===original.edge,'Cancellation changed the graph');
      return original.edge.FGuid;
    }
    if (same(state,original.state)) return null;
    need(!original.edge || !edges.includes(original.edge) &&
      !graph.getModel?.().contains(original.edge.FCell),'The old native link still exists');
    const oldDrawingVisible = original.edge && canvas.contains(original.drawing);
    if (!dragging) {
      need(incoming.length===0,'The removed input still has a source');
      return oldDrawingVisible?null:original.edge.FGuid;
    }
    const edge = incoming[0];
    need(incoming.length===1 && edge.FSourcePort===source &&
      (!original.edge || edge.FGuid!==original.edge.FGuid && edge.FCell.id!==original.edge.FCell.id),'The expected replacement was not observed');
    return !oldDrawingVisible && canvas.contains(shape(edge.FCell))?edge.FGuid:null;
  }

  const edge = incoming[0];
  const expectedEdge = phase==='bind' ? !p.link_guid || edge?.FGuid===p.link_guid : edge===original.edge;
  need(p.change==='connect' ? incoming.length===0 :
    incoming.length===1 && edge.FSourcePort===oldSource && expectedEdge,'The input occupancy or prior source changed');
  if (phase!=='bind') need(same(state,original.state),'The original graph changed');
  const drawing = edge && shape(edge.FCell);
  const portDrawing = port=>{
    const body = shape(port.parent.FCell);
    const token = port.FSubType===4?'Input_ControlVar':(port.FType?'Output':'Input')+'_Var-'+port.FPortIndex;
    const bodyTid = body?.getAttribute('data-tid');
    const known = prepare.nodeTargetPortIdentities?.get(port);
    const bound = known?.graph===graph && known.node===port.parent && known.cell===port.FCell &&
      known.guid===port.FGuid && known.nodeTid===bodyTid;
    const tid = bound?known.tid:bodyTid+';'+token;
    const el = one(exact(tid,canvas));
    const builtin = port.parent.FIconCls==='bg-vendor-icon-modelvariables';
    need(canvas.contains(body) && el && (el===shape(port.FCell) || bound) &&
      (!builtin || /;Output_Var-[034]$/.test(tid)),'A rendered variable port has a different or unsupported owner');
    return el;
  };
  const from = portDrawing(source), to = portDrawing(target);
  portDrawing(oldSource);
  const portCenter = (el,ownedOverlays)=>{
    if (!ownedOverlays.length) return hitPoint(el);
    if (!visible(el) || el.disabled || native(el)?.disabled===true ||
      el.closest?.('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return null;
    const rect = el.getBoundingClientRect();
    const x = rect.x+rect.width/2, y = rect.y+rect.height/2;
    const stack = typeof document.elementsFromPoint==='function'
      ? document.elementsFromPoint(x,y) : [document.elementFromPoint(x,y)];
    const hit = stack.find(el=>el && !ownedOverlays.some(overlay=>overlay.contains(el)));
    return hit && el.contains(hit)?{x,y}:null;
  };
  const point = (el,port,ownedOverlays=[])=>{
    const center = portCenter(el,ownedOverlays.filter(Boolean));
    if (!center) return null;
    const box = canvas.getBoundingClientRect();
    return graph.getCellAt(center.x-box.x+canvas.scrollLeft,center.y-box.y+canvas.scrollTop)===port.FCell?center:null;
  };

  if (phase==='bind') {
    need(![source,target,oldSource].some(port=>port.parent.FLocked || port.parent.FRunning),'A port owner is busy');
    if (dragging) {
      const visited = new Set([target.parent]);
      for (const node of visited)
        for (const candidate of edges)
          if (candidate!==edge && candidate.FSourcePort.parent===node) visited.add(candidate.FTargetPort.parent);
      need(!visited.has(source.parent),'The requested connection would form a cycle');
      need(edge || edges.length<400,'The native link inventory is full');
    }
    let points;
    if (dragging) {
      points = {from:point(from,source),to:point(to,target)};
      need(points.from && points.to,'The variable ports are not reachable');
    } else {
      need(canvas.contains(drawing) && edge.FCell.edge===true,'The exact edge is not rendered');
      const curves = [drawing,...drawing.querySelectorAll('path')];
      for (const curve of curves) {
        const matrix = curve.getScreenCTM?.();
        if (!matrix || typeof curve.getTotalLength!=='function') continue;
        for (const fraction of [.5,.25,.75]) {
          const pt = curve.getPointAtLength(curve.getTotalLength()*fraction);
          const hit = new DOMPoint(pt.x,pt.y).matrixTransform(matrix);
          if (drawing.contains(document.elementFromPoint(hit.x,hit.y))) { points = {x:hit.x,y:hit.y}; break; }
        }
        if (points) break;
      }
      need(points,'The exact edge is not reachable');
    }
    prep.variablesScenarioLink = {operation:task.operationId,graph,handler,source,target,oldSource,edge,drawing,state,
      sourceCell:source.FCell,targetCell:target.FCell,neighbors,points};
    return {points,previous:edge?.FGuid,
      sourceNode:source.parent.FGuid,targetNode:target.parent.FGuid,oldSourceNode:oldSource.parent.FGuid};
  }
  if (phase==='start') {
    const ownedOverlays = handler===original.handler ? [
      handler?.currentState?.cell===source.FCell?handler.selectedIcon?.node:null,
      handler?.constraintHandler?.highlight?.shape?.node,
    ] : [];
    return same(point(from,source,ownedOverlays),original.points.from);
  }
  if (phase==='cancel_drag') return Boolean(ownsDrag());
  if (phase==='release_cancelled_drag')
    return handler===original.handler && source.FCell===original.sourceCell && target.FCell===original.targetCell &&
      graph.isMouseDown===false && !handler?.first && !delegation?.FMouseDown;
  if (phase==='validation' || phase==='drop') {
    need(ownsDrag() && source.FCell.id && target.FCell.id,'The native variable drag owner changed');
    // This cache belongs to the held native gesture, which starts validation itself.
    const value = diagram.FValidatedConnectionsCache?.FCache?.[source.FCell.id]?.[target.FCell.id];
    need(value==null || value===true,'Studio rejected the requested variable ports');
    if (phase==='validation' && value==null) return null;
    const center = point(to,target,[
      handler.currentState?.cell===target.FCell?handler.selectedIcon?.node:null,
      handler.shape?.node,
      handler.edgeState?.shape?.node,
      handler.marker?.highlight?.shape?.node,
      handler.constraintHandler?.highlight?.shape?.node,
    ]);
    const ready = handler.error==null && handler.marker?.validState?.cell===target.FCell;
    if (phase==='validation') return center?{point:center,ready}:null;
    need(value===true && ready && same(center,position),'The native drop target is no longer ready');
    original.issued = true;
    return true;
  }
  const selected = graph.getSelectionCells();
  need(selected.length===1 && selected[0]===edge.FCell && visible(drawing),'The selected object is not the addressed link');
  if (phase==='toolbar') {
    const button = one(exact(prefix+';ModelForm;btnRemoveSelected'));
    const toolbar = one(exact(prefix+';ModelForm;tlbModel'));
    need(toolbar?.contains(button) && native(button) && hitPoint(button),'The owned remove command is unavailable');
    original.prompt = true;
    button.click();
    return true;
  }
  const message = one(exact('msgbox;cnt;cnt;cmp',dialog));
  const cancel = p.change==='cancel_remove';
  const answer = one(exact('msgbox;tlb;'+(cancel?'no':'yes'),dialog));
  need(original.prompt && text(message)==='Удалить выделенную связь?' && text(answer)===(cancel?'Нет':'Удалить') &&
    native(answer) && hitPoint(answer),'The exact single-link confirmation is unavailable');
  original.issued = true;
  answer.click();
  return true;
}

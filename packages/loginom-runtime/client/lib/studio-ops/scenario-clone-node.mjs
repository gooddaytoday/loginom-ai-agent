import {NODE_TYPES} from '../node-contracts.mjs';
import {samePlacementGraph} from '../node-placement.mjs';
import {readGraph} from '../node-target-browser.mjs';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const identity = {document_id:id, workflow_id:id, node_id:id};
const shape = properties => ({type:'object', additionalProperties:false, properties, required:Object.keys(properties)});
const graphLimits={nodes:200,links:400};

export const scenarioCloneNodeOp = {
  tool:{
    name:'dock_scenario_clone_node',
    description:'Clone one node with its settings and incoming links using the native Clone command in the active writable scenario. If Save changed the package path, prepare it again with dock_prepare open_package and the exact confirmed Save path. Verify the same scenario and observe the source GUID again. Use document_id and workflow_id from dock_prepare and the exact source node_id from dock_workspace_observe. Inspect the original operation_id and read the graph again if the outcome is uncertain.',
    inputSchema:shape({operation_id:id,...identity}),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:false, openWorldHint:false},
  },
  action:{action_key:'scenario.clone_node', revision:'1', capability:'scenario.clone_node', timeout_ms:30_000,
    output_schema:shape({...identity,clone_node_id:id,clone_link_ids:{type:'array',items:id,maxItems:graphLimits.links,uniqueItems:true}})},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(input,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const prepared=metadata.workspacePreparation;
    const state=prepared?.state;
    const packagePath=state?.package_ref?.path;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==input.document_id
      || state.workflow_ref?.workflow_id!==input.workflow_id || metadata.workflowRef?.workflow_id!==input.workflow_id
      || !state.loginom_account || state.package_ref?.read_only!==false
      || (packagePath!==null && (typeof packagePath!=='string' || !packagePath.startsWith('/'))))
      throw Error('The active writable workflow must match the identities from dock_prepare');
    const {operation_id,...parameters}=input;
    const url=new URL(loginomUrl);
    const checkpoint={sourceOperation:prepared.operation_id, sessionId:metadata.sessionId, account:state.loginom_account, packagePath,
      origin:url.origin, pathname:url.pathname, build:state.target.loginom_build,
      request:{document_id:input.document_id,workflow_ref:state.workflow_ref}};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode: task => `(${cloneNode})(page,${JSON.stringify({...task,graphLimits})},${readGraph},${samePlacementGraph},${inspectSurface},${JSON.stringify(NODE_TYPES)})`,
  validateReceipt(operation,outcome) {
    if (outcome.status==='SUCCEEDED' && (outcome.output.clone_node_id===operation.parameters.node_id
      || Object.entries(operation.parameters).some(([key,value])=>outcome.output[key]!==value)))
      throw Error('The verified clone differs from the selected node');
  },
  uncertainCode:'SCENARIO_CLONE_UNCONFIRMED',
  inspectInstruction:'Read the active scenario graph again and inspect this operation before making another clone.',
};

async function cloneNode(page,task,readGraph,sameGraph,inspectSurface,types) {
  const {parameters}=task;
  const nodeId=parameters.node_id;
  let cloneDispatched=false, beforeIds=null;
  const remaining=()=>{
    const ms=task.deadline-Date.now();
    if (ms<=0) throw Error('The Clone verification deadline elapsed');
    return ms;
  };
  const until=async read=>{
    for (;;) {
      remaining();
      const state=await read();
      if (state) return state;
      await page.waitForTimeout(Math.min(80,remaining()));
    }
  };
  const inspect=(control,extra)=>page.evaluate(inspectSurface,{task,control,...extra});
  const read=async()=>{
    try {
      const snapshot=await readGraph(page,{...task,types},inspectSurface);
      if (!snapshot?.interaction_ready || !cloneDispatched && snapshot.unboundLinkIds.length) return null;
      const {sourceSelected,...graph}=snapshot;
      return {sourceSelected,graph:{...graph,variable_links:graph.variable_links??[],rest_connection_links:graph.rest_connection_links??[]}};
    } catch (error) {
      const message=String(error.message);
      if (cloneDispatched && beforeIds && message.includes('Node label is not bound')) {
        const editor=await inspect('clone-label-editor',{beforeIds:[...beforeIds]});
        if (editor?.editingCloneLabel) {
          remaining();
          await page.keyboard.press('Escape');
        }
        return null;
      }
      if (message.includes('Graph is blocked') || cloneDispatched && /Node identity is not rendered|Node label is not bound|Visible port identity is not rendered/.test(message))
        return null;
      throw error;
    }
  };
  const click=async point=>{
    remaining();
    await page.mouse.click(point.x,point.y);
  };
  const nodeKey=node=>node.ref.node_id;
  // Target-port GUIDs can be node-local. Compare the native port kind and
  // position, and keep the exact original output identity in each tuple.
  const inputs=links=>links.map(link=>{
    if (!link.drawingMatches) throw Error('A native incoming connection disagrees with its SVG endpoints');
    return JSON.stringify([link.source,link.output,link.input.kind,link.input.index]);
  }).sort();
  try {
    const {graph:before}=await until(read);
    beforeIds=new Set(before.nodes.map(nodeKey));
    const original=before.nodes.find(node=>nodeKey(node)===nodeId);
    if (!original || beforeIds.size!==before.nodes.length) throw Error('The requested node is not uniquely observable');
    const expected=inputs(before.nativeLinks.filter(link=>link.target===nodeId));
    const topology=links=>links.map(({id,source,output,target,input})=>[id,source,output,target,input]);
    const beforeTopology=JSON.stringify(topology(before.nativeLinks));
    const previouslyDrawn=new Set(before.nativeLinks.filter(link=>link.tid).map(link=>link.id));
    const drawnLinks=before.links.length+before.variable_links.length+before.foreign_links.length;
    if (before.nodes.length>=task.graphLimits.nodes
      || Math.max(drawnLinks,before.nativeLinks.length)+expected.length>task.graphLimits.links)
      throw Error('The graph has no room to verify the new node and its incoming connections');
    const selectable=(control='select')=>until(async()=>{
      const state=await inspect(control);
      return state?.offscreen ? null : state;
    });
    let selection=await until(()=>inspect('select'));
    if (selection.offscreen) {
      const alreadySelected=selection.single;
      await until(()=>inspect('reveal'));
      const revealed=await until(read);
      if (!sameGraph(before,revealed.graph)) throw Error('The graph changed while revealing the requested node');
      if (alreadySelected && !revealed.sourceSelected) throw Error('The selected node changed while revealing it');
      selection=await selectable('select-revealed');
      if (alreadySelected && !selection.single) throw Error('The selected node changed while revealing it');
    }
    if (!selection.single) {
      if (selection.multiple) {
        await click(selection.blank);
        await until(async()=> (await inspect('select'))?.empty);
      }
      await click((await selectable()).point);
      await until(async()=> (await inspect('select'))?.single);
    }

    if (!sameGraph(before,(await until(read)).graph)) throw Error('The graph changed before cloning');
    remaining();
    // A lost browser reply cannot prove that the native command was never called.
    cloneDispatched=true;
    let dispatch=await inspect('clone');
    if (dispatch?.menuPoint) {
      cloneDispatched=false;
      remaining();
      await page.mouse.click(dispatch.menuPoint.x,dispatch.menuPoint.y,{button:'right'});
      remaining();
      cloneDispatched=true;
      dispatch=await inspect('clone-menu');
    }
    if (dispatch?.refused) {
      cloneDispatched=false;
      throw Error(dispatch.refused);
    }
    if (dispatch?.dispatched!==true) throw Error('The native Clone dispatch was not confirmed');

    const verify=async()=>{
      const snapshot=await read();
      if (!snapshot) return null;
      const {sourceSelected,graph}=snapshot;
      const {unboundLinkIds,...after}=graph;
      const added=after.nodes.filter(node=>!beforeIds.has(nodeKey(node)));
      if (!added.length && sameGraph(before,graph)) return null;
      if (added.length!==1 || added[0].type!==original.type) throw Error('Expected exactly one new node of the selected type');

      const cloneId=nodeKey(added[0]);
      const incoming=after.nativeLinks.filter(link=>link.target===cloneId && link.source!==cloneId);
      const linkIds=incoming.map(link=>link.id), addedIds=new Set(linkIds);
      const originalNative=after.nativeLinks.filter(link=>!addedIds.has(link.id));
      if (JSON.stringify(topology(originalNative))!==beforeTopology)
        throw Error('The clone changed an unexpected part of the graph');
      if (unboundLinkIds.some(id=>!addedIds.has(id)) || originalNative.some(link=>!link.tid && previouslyDrawn.has(link.id)))
        return null;
      const newDrawings=new Set(incoming.map(link=>link.tid).filter(Boolean));
      const originalLink=link=>!addedIds.has(link.native_link_guid);
      if (!sameGraph(before,{...after,unboundLinkIds:[],nodes:after.nodes.filter(node=>nodeKey(node)!==cloneId),
        nativeLinks:originalNative,
        links:after.links.filter(originalLink),variable_links:after.variable_links.filter(originalLink),
        rest_connection_links:after.rest_connection_links.filter(originalLink),
        foreign_links:after.foreign_links.filter(tid=>!newDrawings.has(tid))}))
        throw Error('The clone changed an unexpected part of the graph');

      // Native synchronization can expose the new node and its edges before the lines render.
      const actual=inputs(incoming);
      const unmatched=[...expected];
      for (const link of actual) {
        const index=unmatched.indexOf(link);
        if (index<0) throw Error('The clone has an unexpected incoming connection');
        unmatched.splice(index,1);
      }
      if (unmatched.length || unboundLinkIds.length || incoming.some(link=>!link.drawingVisible)) return null;
      if (!sourceSelected) throw Error('The original node is no longer the sole selection');
      return {after,cloneId,linkIds};
    };
    let previous;
    const {cloneId,linkIds}=await until(async()=>{
      const candidate=await verify();
      const stable=previous && candidate && sameGraph(previous.after,candidate.after);
      previous=candidate;
      if (!stable) return null;
      // Recheck the whole settled graph with selection in the decision read.
      remaining();
      const final=await verify();
      if (final && sameGraph(candidate.after,final.after)) return final;
      previous=final;
      return null;
    });
    remaining();
    return {status:'SUCCEEDED',action_key:'scenario.clone_node',action_revision:'1',operation_id:task.operationId,
      phase:'verified',effect_possible:true,cleanup_complete:true,error:null,trace:[],
      output:{...parameters,clone_node_id:cloneId,clone_link_ids:linkIds}};
  } catch (error) {
    const message=String(error.message);
    const saveHint=!cloneDispatched && /^(Workflow navigation|Prepared package path) changed/.test(message);
    return {status:cloneDispatched?'AMBIGUOUS':'NOT_APPLIED',action_key:'scenario.clone_node',action_revision:'1',operation_id:task.operationId,
      phase:cloneDispatched?'unverified':'preconditions',effect_possible:cloneDispatched,cleanup_complete:!cloneDispatched,trace:[],output:{},
      error:{code:cloneDispatched?'SCENARIO_CLONE_UNCONFIRMED':'SCENARIO_CLONE_PREFLIGHT',message:saveHint
        ? message+'. If Save changed the package path, use dock_prepare open_package with the confirmed path. Verify the same scenario and node GUID, then use a new Clone ID.'
        : message.slice(0,240)}};
  }
}

function inspectSurface({task,control,beforeIds}) {
  const id=task.parameters.node_id;
  const dispatching=control==='clone' || control==='clone-menu';
  const refuse=message=>{
    if (dispatching) return {refused:message};
    throw Error(message);
  };
  const unavailable=()=>dispatching ? refuse('The native Clone command is unavailable for the selected node') : null;
  const {request}=task, prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation), owner=receipt?.stepSession;
  const workflow=receipt?.stepWorkflowNode??receipt?.nodeTargetWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(), model=card?.Controller?.FController;
  const tree=card?.Controller?.Node?.data?.node;
  const prefix=request.workflow_ref.prefix;
  const graphPrefix=prefix+';Graph;';
  const cloneTid=prefix+';ModelForm;btnClone';
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const tabs=exact(request.workflow_ref.tab_tid);
  if (Date.now()>=task.deadline || location.origin!==task.origin || location.pathname!==task.pathname
    || app?.Version!==task.build || prep?.document!==document || prep.id!==request.document_id
    || prep.stepActivation || [...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    || prep.connectionGuard?.get(task.sessionId)?.pending
    || receipt?.phase!=='verified' || receipt.workflowId!==request.workflow_ref.workflow_id
    || JSON.parse(receipt.request).session!==task.sessionId || !(workflow instanceof app.WorkFlowTreeNode)
    || !owner || conn?.Connected!==true || !conn.Session || main.FReconnecting===true
    || owner.connection!==conn || owner.nativeSession!==conn.Session || owner.remote!==conn.FRemoteSession
    || owner.local!==conn.FSession || owner.account!==task.account || conn.UserName!==task.account
    || receipt.packageNode?.ReadOnly!==false || tabs.length!==1 || tabs[0]!==receipt.tab || !tabs[0].classList.contains('x-tab-active'))
    return refuse('The original writable Studio workflow is unavailable');

  let packageNode=tree;
  for (let depth=0; packageNode && !(packageNode instanceof app.PackageTreeNode) && depth<32; depth++)
    packageNode=packageNode.ParentNode;
  if (packageNode!==receipt.packageNode) return refuse('Prepared package identity changed');
  const file=packageNode.PackageFileName;
  const path=typeof file==='string' && file ? '/'+file.replaceAll('\\','/').replace(/^\/+/, '') : null;
  if (path!==task.packagePath || path!==receipt.boundPackagePath) return refuse('Prepared package path changed');

  const visible=e=>e?.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
    && getComputedStyle(e).visibility!=='hidden';
  const dialogs='[role="dialog"],[role="alertdialog"],[aria-modal="true"],.x-window,.bg-dialog,.x-message-box';
  const blockers=[...document.querySelectorAll(dialogs+',.bg-mask-message,.x-mask-msg,.x-mask')].filter(e=>{
    if (!visible(e)) return false;
    const picker=e.closest('[data-tid="OpenDialogForm"]');
    return ![...prep.receipts.values()].some(r=>picker && r.openDialogElement===picker && r.openDialog?.hidden===true);
  });
  if (blockers.length) return unavailable();
  const point=e=>{
    if (!visible(e) || e.disabled || e.closest('.x-btn-disabled,.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"]'))
      return null;
    const box=e.getBoundingClientRect(), x=box.x+box.width/2, y=box.y+box.height/2;
    return e.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
  };
  const diagram=model?.FDiagram, graph=diagram?.FmxGraph;
  if (tree!==workflow || !(model instanceof app.ModelForm) || !visible(graph?.container) || graph.isMouseDown
    || model.FCreateDraggedNodeStarted!==false || model.FDraggingOverGraph!==false || model.FDraggedNode) return unavailable();
  // Studio can await server data inside a diagram update after leaving BeginSynchronize.
  if (model.FSynchronizeCount>0 || graph.model?.updateLevel>0) return unavailable();
  const nodes=diagram.FNodes?.FCollection;
  if (!Array.isArray(nodes) || nodes.length>task.graphLimits.nodes) return refuse('Native node identities are unavailable');
  const matches=nodes.filter(node=>node.FGuid===id);
  const node=matches.length===1 ? matches[0] : null;
  const body=node && graph.view.getState(node.FCell)?.shape?.node;
  const tid=body?.getAttribute('data-tid');
  const bound=tid?.startsWith(graphPrefix) && exact(tid).length===1 && graph.container.contains(body);
  const selected=bound ? graph.getSelectionCells() : [];
  const single=selected.length===1 && selected[0]===node.FCell;
  if (control==='clone-label-editor') {
    const editing=graph.cellEditor?.editingCell;
    if (!editing || !Array.isArray(beforeIds)) return {editingCloneLabel:false};
    const added=nodes.filter(candidate=>!beforeIds.includes(candidate.FGuid));
    return {editingCloneLabel:added.length===1 && editing===added[0].FLabel?.FCell};
  }
  if (control==='graph') {
    const links=diagram.FLinks?.FCollection, notes=diagram.FAnnotation?.FCollection;
    if (!Array.isArray(links) || links.length>task.graphLimits.links || !Array.isArray(notes) || notes.length>200)
      throw Error('Native diagram inventory is unavailable');
    const drawPane=graph.view.getDrawPane();
    const endpoint=(port,direction,alternatePortTids)=>{
      const node=port?.parent;
      if (!nodes.includes(node) || port.FType!==direction || !Number.isInteger(port.FSubType)
        || !node.FGuid || port.FCell?.parent!==node.FCell) throw Error('Native port identity is unavailable');
      const collection=node.FPorts?.[direction]?.FCollection;
      const orderPort=direction===0?node.FOrderInputPort:node.FOrderOutputPort;
      const position=port===orderPort?0:collection?.indexOf(port);
      const drawing=graph.view.getState(port.FCell)?.shape?.node;
      const portTid=alternatePortTids.get(port)??drawing?.getAttribute('data-tid');
      const bodyTid=graph.view.getState(node.FCell)?.shape?.node?.getAttribute('data-tid');
      const portName=bodyTid?.startsWith(graphPrefix) && portTid?.startsWith(bodyTid+';')
        ? portTid.slice(bodyTid.length+1) : null;
      const suffix=portName && /-(\d+)$/.exec(portName);
      const drawnIndex=suffix ? Number(suffix[1]) : null;
      const index=port.FPortIndex??drawnIndex??position;
      if (!Number.isInteger(position) || position<0 || !Number.isInteger(index) || index<0)
        throw Error('Native port position is unavailable');
      const directionName=direction===0?'Input_':'Output_';
      const drawnEnd=portName?.startsWith(directionName) && graph.container.contains(drawing)
        ? bodyTid.slice(graphPrefix.length)+'|'+portName : null;
      return {identity:{kind:port.FSubType,index,guid:port.FGuid??null},drawnEnd,
        indexMatches:drawnIndex===null || drawnIndex===index};
    };
    const annotations=notes.map(note=>{
      const geometry=note.FCell?.geometry;
      if (!note.FGuid || !geometry) throw Error('Native annotation identity is unavailable');
      return [note.FGuid,note.FRawValue,note.FStyleNum,geometry.x,geometry.y,geometry.width,geometry.height];
    });
    return alternatePortTids=>{
      const result=links.map(({FGuid,FSourcePort,FTargetPort,FCell})=>{
        const output=endpoint(FSourcePort,1,alternatePortTids), input=endpoint(FTargetPort,0,alternatePortTids);
        const shape=graph.view.getState(FCell)?.shape?.node;
        const drawing=graph.container.contains(shape) ? shape : null;
        const tid=drawing?.getAttribute('data-tid')??null;
        const expectedTid=output.drawnEnd!==null && input.drawnEnd!==null
          ? graphPrefix+output.drawnEnd+'|'+input.drawnEnd : null;
        const drawingMatches=output.indexMatches && input.indexMatches
          && (tid===null || tid===expectedTid);
        const drawingBox=tid && drawing.getBoundingClientRect();
        const drawingVisible=!!drawingBox && (drawingBox.width>0 || drawingBox.height>0)
          && graph.container.contains(drawPane) && drawPane.contains(drawing)
          && drawing.checkVisibility({opacityProperty:true,visibilityProperty:true});
        return {id:FGuid,source:FSourcePort.parent.FGuid,output:output.identity,
          target:FTargetPort.parent.FGuid,input:input.identity,tid,drawing,drawingMatches,drawingVisible,
          pendingTid:tid===null ? expectedTid : null};
      });
      if (result.some(link=>typeof link.id!=='string'||!link.id) || new Set(result.map(link=>link.id)).size!==result.length)
        throw Error('Native link identities are incomplete');
      return {links:result.sort((a,b)=>a.id.localeCompare(b.id)),annotations,sourceSelected:single};
    };
  }
  if (!node) return refuse('The requested node is unavailable');
  if (!bound) return unavailable();
  const menuPoint=()=>{
    if (!visible(body)) return null;
    const box=body.getBoundingClientRect(), canvas=graph.container.getBoundingClientRect();
    let foreignCell=false;
    // A node's hover controls can cover its center. Only use a hit on its native body.
    for (const dx of [.5,.1,.9,.25,.75]) for (const dy of [.5,.1,.9,.25,.75]) {
      const x=box.x+box.width*dx, y=box.y+box.height*dy, hit=document.elementFromPoint(x,y);
      if (!body.contains(hit) || hit?.closest('[data-tid]')!==body) continue;
      const cell=graph.getCellAt(x-canvas.x+graph.container.scrollLeft,y-canvas.y+graph.container.scrollTop);
      if (cell===node.FCell) return {x,y};
      foreignCell ||= cell!=null;
    }
    if (control==='select-revealed' && foreignCell) return refuse('The native hit belongs to another cell');
    return null;
  };
  if (control==='select' || control==='reveal' || control==='select-revealed') {
    const selectedState=single ? {single:true} : null;
    if (single) {
      const [button,...others]=exact(cloneTid);
      if (!button || others.length || visible(button) || menuPoint()) return selectedState;
    }
    if (graph.cellEditor?.editingCell) return selectedState;
    const p=single ? null : point(body);
    if (!p) {
      if (!visible(body)) return selectedState;
      const canvas=graph.container.getBoundingClientRect(), box=body.getBoundingClientRect();
      const left=Math.max(canvas.x,0), right=Math.min(canvas.x+canvas.width,innerWidth);
      const top=Math.max(canvas.y,0), bottom=Math.min(canvas.y+canvas.height,innerHeight);
      const x=box.x+box.width/2, y=box.y+box.height/2;
      if (left>=right || top>=bottom || !single && x>=left && x<right && y>=top && y<bottom) return selectedState;
      // Scroll the owned canvas before rechecking the GUID and opening its menu or selecting it.
      if (control==='reveal') {
        graph.container.scrollLeft+=x-(left+right)/2;
        graph.container.scrollTop+=y-(top+bottom)/2;
      }
      return {offscreen:true,single};
    }
    if (selected.length<2) return {point:p,empty:!selected.length};
    const box=graph.container.getBoundingClientRect();
    for (const dy of [16,80,160]) for (const dx of [280,400,560]) {
      const x=box.x+dx,y=box.y+dy,hit=document.elementFromPoint(x,y);
      if (graph.container.contains(hit) && !hit.closest('[data-tid*=";Graph;"]')) return {multiple:true,blank:{x,y}};
    }
    return null;
  }
  if (!single) return unavailable();
  if (dispatching) {
    const form=model.FView?.el?.dom;
    const native=app.ModelForm.prototype, ext=globalThis.Ext;
    if (graph.cellEditor?.editingCell || !form?.contains(graph.container)
      || typeof native.GetOneSelectedNode!=='function' || model.GetOneSelectedNode!==native.GetOneSelectedNode
      || model.GetOneSelectedNode(false)!==node || Date.now()>=task.deadline) return unavailable();
    // In Studio 7.4.2 the exclusive lock returns undefined before entering
    // Clone. Once entered, the async handler always returns a Promise.
    const dispatchResult=accepted=>task.build==='7.4.2' && accepted===undefined
      ? refuse('The native Clone command was refused before execution')
      : {dispatched:true};
    const menus=exact('mn').filter(visible);
    if (control==='clone-menu') {
      const menu=model.FNodeContextMenu, [root]=menus;
      if (menus.length!==1 || menu?.el?.dom!==root || ext?.getCmp?.(root.id)!==menu) return unavailable();
      const items=exact('mn;mniCloneNode').filter(visible);
      const [item]=items;
      const component=item && ext.getCmp(item.id), handler=component?.handler;
      if (items.length!==1 || !root.contains(item) || !component || component.el?.dom!==item
        || !menu.items?.items?.includes(component) || component.disabled!==false || !point(item)
        || component.scope!==model || typeof handler!=='function' || handler!==native.OnCloneNode
        || typeof item.click!=='function' || Date.now()>=task.deadline) {
        menu.hide();
        return unavailable();
      }
      // Ext dispatches the handler synchronously and drops its return value.
      let called=false, result;
      component.handler=function (...args) {
        if (called || this!==model) return;
        called=true;
        const accepted=handler.apply(this,args);
        result=dispatchResult(accepted);
        return accepted;
      };
      try {
        item.click();
      } finally {
        component.handler=handler;
      }
      return result;
    }
    const [button,...others]=exact(cloneTid);
    const component=button && ext?.getCmp?.(button.id), handler=component?.handler;
    if (menus.length || !button || others.length || !form.contains(button) || !component || component.el?.dom!==button
      || component!==model.Items?.btnClone || component.disabled!==false || component.scope!==model
      || typeof handler!=='function' || handler!==native.OnCloneNode) return unavailable();
    if (!visible(button)) {
      const p=menuPoint();
      return p ? {menuPoint:p} : unavailable();
    }
    if (!point(button) || Date.now()>=task.deadline) return unavailable();
    return dispatchResult(handler.call(model,component));
  }
}

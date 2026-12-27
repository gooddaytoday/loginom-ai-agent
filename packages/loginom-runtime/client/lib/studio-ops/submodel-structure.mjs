const actionKey='submodel.structure';
const id={type:'string',minLength:1,maxLength:160};
const name={type:'string',pattern:'^[A-Za-z_][A-Za-z0-9_]{0,127}$'};
const mode={type:'string',enum:['collapse','expand','configure_port']};
const direction={type:'string',enum:['input','output']};
const kind={type:'string',enum:['table','variables','tree']};
const ids={type:'array',minItems:1,maxItems:200,uniqueItems:true,items:id};
const bool={type:'boolean'};
const scope={document_id:id,workflow_id:id,mode};
const port={type:'object',additionalProperties:false,required:['direction','port_kind','name','display_name','optional'],
  properties:{direction,port_kind:kind,name:{type:'string',maxLength:128},display_name:{type:'string',maxLength:240},optional:bool}};
const portFields=['direction','port_kind','name','existing_name','display_name','optional'];

export const submodelStructureOp={
  tool:{
    name:'dock_submodel_structure',
    description:'Change the active editable scenario without saving the package. collapse takes the selected node IDs; expand takes one submodel node ID. configure_port adds a port or edits the port identified by existing_name. Supply its direction, port_kind and desired name. Use only GUIDs and scope from the current prepared scenario. After AMBIGUOUS inspect the original operation, observe the same tab, and recover with accept_observed_state.',
    inputSchema:{type:'object',additionalProperties:false,required:['operation_id','document_id','workflow_id','mode'],
      properties:{operation_id:{type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'},...scope,node_ids:ids,node_id:id,
        direction,port_kind:kind,name,existing_name:{type:'string',maxLength:128},display_name:port.properties.display_name,optional:bool}},
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,
    output_schema:{type:'object',additionalProperties:false,required:[...Object.keys(scope),'applied','package_saved'],
      properties:{...scope,applied:bool,package_saved:{const:false},submodel_id:id,node_ids:{...ids,minItems:0},
        port,input_count:{type:'integer',minimum:0,maximum:400},reason:{type:'string',maxLength:240}}}},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const source=metadata.workspacePreparation,state=source?.state,workflowRef=state?.workflow_ref;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || workflowRef?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || state.package_ref?.read_only!==false)
      throw Error('A matching editable prepared scenario is required');
    const {operation_id,...parameters}=request;
    const hasPortFields=portFields.some(key=>Object.hasOwn(parameters,key));
    if (parameters.mode==='collapse' ? !parameters.node_ids || parameters.node_id!==undefined || hasPortFields
      : parameters.node_ids!==undefined || !parameters.node_id
        || (parameters.mode==='expand' ? hasPortFields : !parameters.direction || !parameters.port_kind || !parameters.name))
      throw Error('Supply only the node selection or submodel and port fields required by this mode');
    const url=new URL(loginomUrl);
    const checkpoint={sourceOperation:source.operation_id,documentId:state.document_id,workflowRef,
      sessionId:metadata.sessionId,account:state.loginom_account,build:state.target.loginom_build,
      packagePath:state.package_ref.path,origin:url.origin,pathname:url.pathname};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters,actionKey}};
  },
  browserCode:task=>`(${changeSubmodel})(page,${JSON.stringify(task)},${inspectSubmodel})`,
  verifyCode:task=>`async page=>${submodelStructureOp.browserCode({...task,verifyOnly:true})}`,
  validateReceipt({parameters:p},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const o=outcome.output;
    if (o.document_id!==p.document_id || o.workflow_id!==p.workflow_id || o.mode!==p.mode
      || (!o.applied ? !o.reason || outcome.effect_possible : !outcome.effect_possible || !o.submodel_id)
      || (o.applied && (p.mode==='collapse'
        ? [...o.node_ids].sort().join('\0')!==[...p.node_ids].sort().join('\0') || p.node_ids.includes(o.submodel_id)
        : o.submodel_id!==p.node_id || (p.mode==='expand' ? !o.node_ids
          : o.port?.name!==p.name || o.port?.direction!==p.direction || o.port?.port_kind!==p.port_kind
            || p.display_name!==undefined && o.port.display_name!==p.display_name
            || p.optional!==undefined && o.port.optional!==p.optional))))
      throw Error('The submodel receipt differs from the admitted request');
  },
  uncertainCode:'SUBMODEL_STRUCTURE_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation. Observe its prepared tab and recover the original ID. A new structure gesture could duplicate the change.',
};

async function changeSubmodel(page,task,inspect) {
  const {parameters:p}=task;
  const base=task.workflowRef.prefix+';WizrdMCF', form=base+';GenericModelComponentWizard', grid=form+';grdModelPorts';
  // Leave time to restore the viewport if pre-dispatch polling expires.
  const cleanupReserveMs=1000;
  let reserved=task.verifyOnly===true;
  const remaining=(reserveMs=0)=>{
    const ms=task.deadline-Date.now()-reserveMs;
    if (ms<=0) throw Error('The submodel verification deadline elapsed');
    return ms;
  };
  const read=(phase,extra={},reserveMs)=>{remaining(reserveMs);return page.evaluate(inspect,{task,phase,...extra});};
  const until=async (phase,extra,reserveMs=0)=>{
    for (;;) {
      const value=await read(phase,extra,reserveMs);
      if (value) return value;
      await page.waitForTimeout(Math.min(80,remaining(reserveMs)));
    }
  };
  const click=async (phase,extra,reserveMs)=>{
    const point=await until(phase,extra,reserveMs);
    remaining();
    await page.mouse.click(point.x,point.y,point.clickCount ? {clickCount:point.clickCount} : undefined);
  };
  const control=tid=>click('control',{tid});
  const confirmClosed=async ()=>{
    const state=await until('closed_or_confirm');
    if (state.confirm) await until('confirm_close');
    await until('closed');
  };
  const close=async ()=>{
    const state=await until('close_state');
    if (state.error) await click('dismiss_next_error');
    if (state.open) await until('close_wizard');
    if (state.open || state.confirm) await confirmClosed();
  };
  const ports=()=>until('ports');
  const outcome=(status,error,output={},effect=status==='AMBIGUOUS')=>({
    status,action_key:task.actionKey,action_revision:'1',operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':status==='NOT_APPLIED'?'preconditions':'unverified',
    effect_possible:effect,cleanup_complete:status!=='AMBIGUOUS',trace:[],output,
    error:error?{code:status==='AMBIGUOUS'?'SUBMODEL_STRUCTURE_UNCONFIRMED':'SUBMODEL_STRUCTURE_REFUSED',
      message:String(error).slice(0,240)}:null,
  });
  const result=(fields,applied=true)=>outcome('SUCCEEDED',null,{
    document_id:p.document_id,workflow_id:p.workflow_id,mode:p.mode,package_saved:false,applied,...fields,
  },applied);
  const closeAndRead=async ()=>{
    await close();
    await click('open_wizard');
    const readback=await ports();
    await close();
    return readback;
  };
  const finishPort=async ()=>{
    const state=await until('port_receipt');
    if (!state.before) {
      if (state.doneSent) throw Error('Original port inventory is missing');
      await close();
      await until('restore');
      return result({reason:state.reason??state.refusal??'The port wizard closed before its inventory was read'},false);
    }
    const observed=await closeAndRead();
    const proof=await read('verify_port',{observed});
    if (!proof) throw Error('The native port inventory differs from the expected committed or cancelled state');
    await until('restore');
    return result(proof,proof.port!==undefined);
  };
  try {
    if (task.verifyOnly) {
      if (p.mode==='configure_port') return await finishPort();
      const verified=await until('verify_structure');
      await until('restore');
      return result(verified,verified.submodel_id!==undefined);
    }
    if (p.mode==='configure_port' && p.port_kind==='variables' && p.optional===false)
      return outcome('NOT_APPLIED','Variables ports are always optional');
    // A lost preflight reply may have selected/revealed the requested nodes.
    reserved=true;
    const prepared=await until('reserve',undefined,cleanupReserveMs);
    if (prepared.refused) return outcome('NOT_APPLIED',prepared.refused);
    if (p.mode!=='configure_port') {
      await click('structure_dispatch',undefined,cleanupReserveMs);
      const verified=await until('verify_structure');
      await until('restore');
      return result(verified);
    }
    await click('open_wizard',undefined,cleanupReserveMs);
    const before=await ports();
    const planned=await read('plan_port',{observed:before});
    if (planned.refusal || planned.noop) {
      const verified=await finishPort();
      return planned.refusal ? outcome('NOT_APPLIED',planned.refusal,verified.output) : verified;
    }
    let record=planned.recordId;
    if (record===undefined) {
      await control(grid+';tbl;GroupHeader;'+(p.direction==='input'?0:1)+';AddButton');
      await click('add_port_kind');
      record=(await until('added_port')).recordId;
    }
    if (planned.editText) {
      await click('port_cell',{record,column:'colName'});
      const editor=grid+';roweditor';
      for (const [field,value] of [['colName_cbx',p.name],['colDisplayName_txt',p.display_name]]) {
        if (value===undefined) continue;
        const tid=editor+';'+field;
        await until('editor_field',{tid,record});
        await page.locator('[data-tid='+JSON.stringify(tid)+']:visible input:visible').fill(value,{timeout:remaining()});
      }
      await control('roweditorbuttons;update');
    }
    if (p.optional!==undefined && (await ports()).find(row=>row.recordId===record)?.optional!==p.optional)
      await click('port_cell',{record,column:'colOptional'});
    await until('check_draft',{record});
    await control(base+';btnNext');
    const stage=await until('next_result');
    if (stage.refusal) {
      const verified=await finishPort();
      return outcome('NOT_APPLIED',stage.refusal,verified.output);
    }
    await click('port_done');
    await until('closed');
    return await finishPort();
  } catch (error) {
    // Cleanup can close an owned draft or restore its viewport. Only recovery
    // reads back a potentially committed operation after a lost gesture.
    if (!reserved) return outcome('NOT_APPLIED',error.message);
    try {
      if (!task.verifyOnly && (await read('no_effect'))?.reserved===false) return outcome('NOT_APPLIED',error.message);
      if (!task.verifyOnly && p.mode==='configure_port') await close();
      await until('restore');
      if (!task.verifyOnly && await read('no_effect')) return outcome('NOT_APPLIED',error.message);
    } catch {}
    return outcome('AMBIGUOUS',error.message);
  }
}

async function inspectSubmodel({task,phase,tid,record,column,observed}) {
  const {parameters:p,workflowRef:ref}=task, prep=globalThis.__loginomDockPreparationV1, bg=globalThis.bg, app=bg?.app;
  const source=prep?.receipts?.get(task.sourceOperation), owned=source?.stepSession;
  const workflow=source?.nodeTargetWorkflowNode??source?.stepWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm, map=main?.FMapTree, conn=map?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(), controller=card?.Controller;
  const current=controller?.Node?.data?.node, model=controller?.FController;
  const prefix=ref.prefix, wizardTid=prefix+';WizrdMCF', formTid=wizardTid+';GenericModelComponentWizard', gridTid=formTid+';grdModelPorts';
  const need=(condition,message)=>{if (!condition) throw Error(message);};
  const visible=e=>e?.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
    && getComputedStyle(e).visibility!=='hidden';
  const all=selector=>[...document.querySelectorAll(selector)].filter(visible);
  const exact=key=>all('[data-tid='+JSON.stringify(key)+']');
  const unique=(key,root)=> {
    const matches=exact(key).filter(e=>!root || root.contains(e));
    return matches.length===1 ? matches[0] : null;
  };
  const tab=unique(ref.tab_tid);
  const path=file=>typeof file==='string' && file ? '/'+file.replaceAll('\\','/').replace(/^\/+/, '') : null;
  need(Date.now()<task.deadline && location.origin===task.origin && location.pathname===task.pathname
    && app?.Version===task.build && prep?.document===document && prep.id===task.documentId
    && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
    && ![...prep.receipts.values()].some(r=>r.restore?.pending || r.restore?.replaced)
    && source?.phase==='verified' && source.workflowId===ref.workflow_id && JSON.parse(source.request).session===task.sessionId
    && typeof app.WorkFlowTreeNode==='function' && workflow instanceof app.WorkFlowTreeNode
    && owned && owned.connection===conn && conn.Connected===true && main.FReconnecting!==true
    && !!conn.Session && owned.nativeSession===conn.Session && owned.remote===conn.FRemoteSession && owned.local===conn.FSession
    && owned.account===task.account && conn.UserName===task.account
    && tab && tab===source.tab && tab.classList.contains('x-tab-active')
    && source.packageNode?.ReadOnly===false && source.boundPackagePath===task.packagePath
    && path(source.packageNode.PackageFileName)===task.packagePath,'The original editable Studio scenario is unavailable');
  const chain=[];
  for (let node=current; node && chain.length<32 && !chain.includes(node); node=node.ParentNode) chain.push(node);
  need(chain.includes(workflow) && chain.find(node=>node instanceof app.PackageTreeNode)===source.packageNode,'The native workflow changed');

  const receipts=prep.submodelStructureReceipts??=new Map();
  const r=receipts.get(task.operationId);
  if (r) need(r.source===source && r.card===card && r.signature===JSON.stringify(p),'The original submodel operation changed');
  const ownedWizard=!!(r?.wizardOpened && current!==workflow && current?.ParentNode===r.nodeTree
    && current instanceof app.WizardTreeNode && model?.FModelNode===r.nodeTree.FModelNode
    && model?.FView?.el?.dom===unique(wizardTid));
  const wizard=ownedWizard && model.FView.el.dom;
  const modal=all('.x-window,.bg-dialog,.x-message-box,[role="dialog"],[role="alertdialog"]').filter(e=>{
    const picker=e.closest('[data-tid="OpenDialogForm"]');
    return ![...prep.receipts.values()].some(receipt=>picker && receipt.openDialogElement===picker && receipt.openDialog?.hidden===true);
  });
  const busy=all('.bg-mask-message,.x-mask-msg').some(e=>e.getAttribute('data-tid')===wizardTid || !wizard);
  const noForeignModal=()=>need(!modal.length,'An unrelated Studio dialog blocks the operation');
  const point=(element,double=false)=>{
    if (!element || element.disabled || element.closest('.x-btn-disabled,.x-item-disabled,.x-menu-item-disabled,[aria-disabled="true"]')) return null;
    const rect=element.getBoundingClientRect(), x=rect.x+rect.width/2, y=rect.y+rect.height/2;
    return element.contains(document.elementFromPoint(x,y)) ? {x,y,...(double?{clickCount:2}:{})} : null;
  };
  const onGraph=model instanceof app.ModelForm && (current===workflow || current===r?.nodeTree);
  const diagram=onGraph && model.FDiagram, graph=diagram?.FmxGraph, root=graph?.container;
  // Studio silently drops the structure command while this queue is busy.
  const modelFormQueueBusy=()=>{
    const scope=typeof model.GetUserFormView==='function' ? model.GetUserFormView() : (model.View??model.FView);
    const ownSymbol=(object,name)=>object && Object.getOwnPropertySymbols(object).find(key=>key.description===name);
    const queues=scope?.[ownSymbol(scope,'LockQueues')];
    const queue=queues?.[ownSymbol(queues,'ModelFormQueue')];
    return queue?.IsEmpty===false || Boolean(queue?.FLast);
  };
  const graphReady=onGraph && visible(root) && root===unique(prefix+';ModelForm;cmpDiagram',model.FView?.el?.dom)
    && !graph.isMouseDown && !graph.cellEditor?.editingCell && !model.FDraggedNode && !model.FCreateDraggedNodeStarted
    && !model.FDraggingOverGraph && !(model.FSynchronizeCount>0) && !(graph.model?.updateLevel>0) && !modelFormQueueBusy();
  const requireGraph=()=>need(graphReady && (!r || r.graph===graph && r.root===root),'The original diagram is unavailable');
  const InheritanceLink=globalThis.mx?.link?.InheritanceLink;
  const nativeType=value=>value && Object.getPrototypeOf(value)?.constructor?.name;
  // Studio draws ancestry with ports that have no parent node GUID.
  const isInheritanceLink=link=>typeof InheritanceLink==='function' ? link instanceof InheritanceLink
    : nativeType(link)==='InheritanceLink' && nativeType(link.FSourcePort)==='InheritancePort'
      && nativeType(link.FTargetPort)==='InheritancePort';
  const nativeGraph=()=>{
    requireGraph();
    const nodes=diagram.FNodes?.FCollection, links=diagram.FLinks?.FCollection;
    need(Array.isArray(nodes) && nodes.length<=200 && Array.isArray(links) && links.length<=400,'The graph exceeds the 200 node or 400 link limit');
    need(nodes.every(n=>typeof n.FGuid==='string' && n.FGuid) && new Set(nodes.map(n=>n.FGuid)).size===nodes.length,
      'Native graph node GUIDs are unavailable');
    const endpoint=(port,direction)=>{
      const node=port?.parent;
      need(nodes.includes(node) && port.FType===direction && Number.isInteger(port.FSubType)
        && typeof port.FGuid==='string' && port.FGuid,'A link endpoint has no native port GUID');
      return {node:node.FGuid,port:port.FGuid,kind:port.FSubType};
    };
    const edges=[], inheritance=[], linkIds=new Set();
    for (const link of links) {
      const id=link?.FGuid;
      need(typeof id==='string' && id && !linkIds.has(id),'Native graph link GUIDs are unavailable');
      linkIds.add(id);
      if (isInheritanceLink(link)) {
        const from=link.FSourcePort?.FGuid, to=link.FTargetPort?.FGuid;
        inheritance.push({id,from:typeof from==='string'?from:null,to:typeof to==='string'?to:null});
        continue;
      }
      edges.push({id,from:endpoint(link.FSourcePort,1),to:endpoint(link.FTargetPort,0)});
    }
    return {nodes:[...nodes],edges,inheritance};
  };
  function wouldCollapseCycle(ids, edges) {
    const selected = new Set(ids);
    const successors = new Map();
    const outside = [];
    for (const {from, to} of edges) {
      if (selected.has(from.node)) {
        if (!selected.has(to.node)) outside.push(to.node);
      } else {
        const next = successors.get(from.node) ?? [];
        next.push(to.node);
        successors.set(from.node, next);
      }
    }

    const visited = new Set();
    while (outside.length) {
      const node = outside.pop();
      if (selected.has(node)) return true;
      if (visited.has(node)) continue;
      visited.add(node);
      outside.push(...(successors.get(node) ?? []));
    }
    return false;
  }
  const generic=node=>node?.FIconCls==='bg-vendor-icon-modelgeneric';
  const treeFor=node=>{
    const tree=map.FindInNodesLocator(node.data,app.ModelGenericNodeTreeNode);
    return tree instanceof app.ModelGenericNodeTreeNode && tree.FGuid===node.FGuid
      && tree.FModelNode===node.data && tree.ParentNode===workflow ? tree : null;
  };
  const innerGraph=async node=>{
    const tree=treeFor(node), inner=tree?.UnitTreeNode?.WorkflowNode;
    if (!(inner instanceof app.WorkFlowTreeNode) || !inner.FWorkFlow || inner.ParentNode?.ParentNode!==tree) return null;
    const flow=inner.FWorkFlow;
    const collections=await Promise.all([flow.Nodes,flow.ServiceNodes,flow.Links,flow.ServiceLinks]);
    const counts=await Promise.all(collections.map(collection=>collection?.Count));
    need(counts?.every(n=>Number.isSafeInteger(n) && n>=0) && counts[0]+counts[1]<=200 && counts[2]+counts[3]<=400,
      'The internal graph exceeds the native graph limits');
    let nodeIds;
    await bg.selectAsyncValue(flow,w=>[w.Nodes,bg.selectAll(w.Nodes,n=>[n.Guid])],w=>{
      if (w.Nodes?.Count===counts[0]) nodeIds=Array.from({length:counts[0]},(_,i)=>w.Nodes.Items(i).Guid);
    });
    need(nodeIds?.every(id=>typeof id==='string' && id) && new Set(nodeIds).size===nodeIds.length,'Internal node GUIDs are unavailable');
    need(main.Items.Workspace.getActiveTab()===card && controller.FController===model && treeFor(node)===tree
      && location.origin===task.origin && prep.document===document && tab.isConnected && tab.classList.contains('x-tab-active')
      && conn.Session===owned.nativeSession && conn.Connected===true && conn.UserName===owned.account
      && conn.FRemoteSession===owned.remote && conn.FSession===owned.local && main.FReconnecting!==true,
    'The scenario changed during the native read');
    return {nodeIds,linkCount:counts[2]+counts[3]};
  };
  const ids=nodes=>nodes.map(node=>node.FGuid).sort();
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const stamp=({nodes,edges,inheritance})=>JSON.stringify([
    ids(nodes),edges.map(e=>JSON.stringify(e)).sort(),inheritance.map(link=>JSON.stringify(link)).sort(),
  ]);
  const boundary=(edges,set)=>edges.filter(e=>set.has(e.from.node)!==set.has(e.to.node))
    .map(e=>JSON.stringify(set.has(e.from.node)?['output',e.to,e.from.kind]:['input',e.from,e.to.kind])).sort();
  const toolbar=name=>{
    const button=model.Items?.[name], element=button?.el?.dom;
    return button?.disabled===false && visible(element) && model.FView.el.dom.contains(element)
      && element===unique(prefix+';ModelForm;'+name,model.FView.el.dom) ? point(element) : null;
  };

  if (phase==='reserve') {
    noForeignModal();
    if (!graphReady || busy) return null;
    need(!r && current===workflow,'A fresh action requires the prepared scenario');
    const before=nativeGraph(), selection=(p.node_ids??[p.node_id]).map(id=>before.nodes.find(node=>node.FGuid===id));
    const system=node=>node===diagram.GenericInputNode || node===diagram.GenericOutputNode
      || node?.FIconCls==='bg-vendor-icon-modelvariables' || globalThis.mx?.Graph?.IsSideNode?.(node);
    if (selection.some(node=>!node || system(node) || node.FLocked===true)
      || (p.mode==='collapse' ? selection.length===1 && generic(selection[0]) : !generic(selection[0])))
      return {refused:'Select eligible nodes to collapse, or identify one exact submodel to expand or configure'};
    if (p.mode==='collapse' && wouldCollapseCycle(p.node_ids,before.edges))
      return {refused:'Collapsing this selection would create a cycle in the scenario graph'};
    const target=selection[0], nodeTree=p.mode==='configure_port'?treeFor(target):null;
    if (p.mode==='configure_port' && !nodeTree) return null;
    const inner=p.mode==='expand'?await innerGraph(target):null;
    if (p.mode==='expand') {
      if (!inner) return null;
      if (before.nodes.length-1+inner.nodeIds.length>200
        || before.edges.length+before.inheritance.length+inner.linkCount>400
        || inner.nodeIds.some(id=>before.nodes.some(node=>node.FGuid===id)))
        return {refused:'Expansion cannot be verified within the graph limits and native GUID scope'};
      need(stamp(nativeGraph())===stamp(before),'The graph changed while reading the submodel');
    }
    const {view}=graph, {scale,translate}=view;
    const viewport={view,scale,x:translate?.x,y:translate?.y,left:root.scrollLeft,top:root.scrollTop};
    need([viewport.scale,viewport.x,viewport.y,viewport.left,viewport.top].every(Number.isFinite),'The original viewport is unavailable');
    const attempt={signature:JSON.stringify(p),source,card,graph,root,viewport,nodeTree,selection,inner,before,stamp:stamp(before)};
    receipts.set(task.operationId,attempt);
    diagram.SelectItems(selection,[]);
    const shape=graph.view.getState(target.FCell)?.shape?.node;
    const box=shape?.getBoundingClientRect(), canvas=root.getBoundingClientRect();
    if (box && (box.right<=canvas.left || box.left>=canvas.right || box.bottom<=canvas.top || box.top>=canvas.bottom))
      diagram.ScrollObjToVisible(target);
    return {reserved:true};
  }

  if (phase==='no_effect') {
    if (!r) return {reserved:false};
    return !r.structureSent && !r.wizardOpened && !r.doneSent && graphReady ? {reserved:true} : null;
  }
  if (!r && graphReady && !busy && !modal.length) {
    if (task.verifyOnly && (phase==='verify_structure' || phase==='port_receipt')) return {reason:'No submodel command was dispatched'};
    if (phase==='close_state' || phase==='restore') return {closed:true};
  }
  need(r,'The original submodel receipt is unavailable');
  if (phase==='restore') {
    if (!graphReady || busy || modal.length) return null;
    requireGraph();
    const {view,scale,x,y,left,top}=r.viewport;
    need(graph.view===view,'The diagram view changed');
    if (view.scale!==scale || view.translate.x!==x || view.translate.y!==y) view.scaleAndTranslate(scale,x,y);
    root.scrollLeft=left;
    root.scrollTop=top;
    need(view.scale===scale && view.translate.x===x && view.translate.y===y && root.scrollLeft===left
      && root.scrollTop===top,'The original viewport could not be restored');
    return {restored:true};
  }
  if (phase==='structure_dispatch' || phase==='open_wizard') {
    noForeignModal();
    if (!graphReady || busy) return null;
    const before=nativeGraph();
    const target=before.nodes.find(node=>node.FGuid===p.node_id);
    const opening=phase==='open_wizard';
    if (opening && r.wizardOpened) {
      // Reopening here is readback after settlement, with no draft edits.
      need(target && treeFor(target)===r.nodeTree,'The original submodel changed before readback');
      const selected=diagram.GetSelectedNodes();
      if (selected.length!==1 || selected[0]!==target || diagram.GetSelectedAnnotations().length) {
        diagram.SelectItems([target],[]);
        if (modelFormQueueBusy()) return null;
      }
    } else {
      need(stamp(before)===r.stamp,'The diagram changed before dispatch');
    }
    const selection=diagram.GetSelectedNodes();
    need((opening ? selection.length===1 && selection[0]===target
      : selection.length===r.selection.length && selection.every(node=>r.selection.includes(node)))
      && !diagram.GetSelectedAnnotations().length,'Studio selected different objects');
    const button=toolbar(opening?'btnSetup':'btnComposeExpandGenericModel');
    if (!button) return null;
    if (opening) {
      r.wizardOpened=true;
      r.close=undefined;
    } else {
      need(!r.structureSent,'The structure command was already dispatched');
      r.structureSent=true;
    }
    return button;
  }
  if (phase==='verify_structure') {
    noForeignModal();
    if (!graphReady || busy) return null;
    const after=nativeGraph();
    if (!r.structureSent) {
      need(stamp(after)===r.stamp,'The graph changed before the gesture');
      return {reason:'No structure command was dispatched'};
    }
    if (stamp(after)===r.stamp) return null;
    const moving=new Set(p.node_ids??[p.node_id]);
    const neighbors=r.before.nodes.filter(n=>!moving.has(n.FGuid));
    const originalOutside=new Set(neighbors.map(n=>n.FGuid));
    const keep=r.before.edges.filter(l=>!moving.has(l.from.node) && !moving.has(l.to.node));
    const kept=after.edges.filter(l=>originalOutside.has(l.from.node) && originalOutside.has(l.to.node));
    if (!neighbors.every(n=>after.nodes.some(o=>o.FGuid===n.FGuid))
      || !same(keep.map(e=>JSON.stringify(e)).sort(),kept.map(e=>JSON.stringify(e)).sort())) return null;
    if (p.mode==='expand') {
      const expected=[...originalOutside,...r.inner.nodeIds].sort();
      if (!same(ids(after.nodes),expected)) return null;
      return {submodel_id:p.node_id,node_ids:r.inner.nodeIds};
    }
    const added=after.nodes.filter(n=>!r.before.nodes.some(old=>old.FGuid===n.FGuid));
    if (added.length!==1 || !generic(added[0]) || after.nodes.length!==neighbors.length+1) return null;
    const submodel=added[0], external=after.edges.filter(e=>e.from.node===submodel.FGuid || e.to.node===submodel.FGuid);
    const occupied=new Set(external.map(e=>e.from.node===submodel.FGuid?'1:'+e.from.port:'0:'+e.to.port));
    const declared=submodel.FPorts?.flatMap(group=>group.FCollection)
      .filter(port=>port.FGuid && port.FSubType!==10).map(port=>port.FType+':'+port.FGuid);
    if (!Array.isArray(declared)) return null;
    for (const port of [submodel.FOrderInputPort,submodel.FOrderOutputPort]) {
      if (!port?.FGuid || port.FSubType!==9) continue;
      const key=port.FType+':'+port.FGuid;
      if (occupied.has(key) && !declared.includes(key)) declared.push(key);
    }
    if (declared.length!==occupied.size || declared.some(key=>!occupied.has(key))
      || !same(boundary(r.before.edges,moving),boundary(after.edges,new Set([submodel.FGuid])))) return null;
    const inner=await innerGraph(submodel);
    if (!inner || !same([...inner.nodeIds].sort(),[...moving].sort()) || stamp(nativeGraph())!==stamp(after)) return null;
    return {submodel_id:submodel.FGuid,node_ids:[...moving]};
  }

  const messageBox=bg.ext?.errormessage?.ErrorMsg?.FInstance?.FMessageBox;
  const errorRoot=messageBox?.el?.dom;
  const nextRejected=!!(r.nextSent && !r.doneSent && modal.length===1 && modal[0]===errorRoot
    && /Переход запрещ[её]н/i.test(errorRoot.innerText));
  if (['closed','closed_or_confirm','close_state','confirm_close','close_wizard'].includes(phase)) {
    const masks=all('.bg-mask-message,.x-mask,.x-mask-msg');
    const overlays=all('.x-menu,[role="menu"],[aria-modal="true"]');
    const wizards=all('[data-tid$=";WizrdMCF"]');
    const onlyWizard=wizard && wizards.length===1 && wizards[0]===wizard;
    if (phase==='close_wizard') {
      noForeignModal();
      need(!r.close && onlyWizard,'The original wizard is unavailable for Close');
      if (masks.length || overlays.length) return null;
      const button=unique(wizardTid+';btnClose',wizard);
      if (!point(button)) return null;
      r.close={wizard,model,current};
      button.click();
      return {sent:true};
    }

    const [dialog]=modal, closeMessage=unique('msgbox;cnt;cnt'), confirmButton=unique('msgbox;tlb;yes');
    const close=r.close;
    const ownedClosePrompt=close && onlyWizard && close.wizard===wizard && close.model===model && close.current===current
      && modal.length===1 && dialog.contains(closeMessage) && dialog.contains(confirmButton)
      && closeMessage?.textContent.trim()==='Вы действительно хотите закрыть мастер настройки?'
      && confirmButton?.textContent.trim()==='Да';
    if (ownedClosePrompt) {
      const component=globalThis.Ext?.getCmp?.(dialog.id);
      const manager=component?.zIndexManager;
      const backdrop=component?.el?.dom===dialog && component.modal===true && component.hidden===false
        && !component.floatParent && manager?.front===component && manager.mask?.maskTarget===component.container
        ? manager.mask?.dom : null;
      // Studio can mask the exact wizard root while its own Close dialog is open.
      need(masks.every(e=>(e===wizard && e.matches('.bg-mask-message:not(.x-mask):not(.x-mask-msg)'))
        || (e===backdrop && e.matches('.x-mask:not(.bg-mask-message):not(.x-mask-msg)')))
        && overlays.every(e=>e===dialog),'An unrelated Studio overlay blocks the close confirmation');
      const prompt=close.prompt;
      need(!prompt || prompt.dialog===dialog && prompt.message===closeMessage && prompt.button===confirmButton,
        'The original wizard close confirmation changed');
      if (phase==='closed' || close.confirmSent) return null;
      if (phase==='confirm_close') {
        need(prompt,'The owned wizard close confirmation was not observed');
        if (!point(confirmButton)) return null;
        close.confirmSent=true;
        confirmButton.click();
        return {sent:true};
      }
      if (!point(confirmButton)) return null;
      close.prompt??={dialog,message:closeMessage,button:confirmButton};
      return {confirm:true};
    }
    need(phase!=='confirm_close','The owned wizard close confirmation is unavailable');
    if (busy) return null;
    if (phase==='close_state' && nextRejected) return {open:true,error:true};
    noForeignModal();
    if (close && (masks.length || overlays.length)) return null;
    if (phase==='close_state' && wizard) return close?null:{open:true};
    if (unique(wizardTid) && !wizard) throw Error('A different wizard is open');
    return graphReady ? {closed:true} : null;
  }
  if (phase==='next_result' && nextRejected) {
    r.refusal='Loginom rejected the port settings at Next';
    return {refusal:r.refusal};
  }
  if (phase==='dismiss_next_error') {
    need(nextRejected,'The original port validation error is unavailable');
    return point((messageBox.getButton?.('ok')??messageBox.msgButtons?.ok)?.el?.dom) ?? point(errorRoot.querySelector('.x-tool-close'));
  }
  if (phase==='port_receipt') return {before:!!r.portBefore,doneSent:r.doneSent===true,refusal:r.refusal};
  if (phase==='verify_port') {
    requireGraph();
    noForeignModal();
    const actual=observed.map(({recordId,...port})=>port);
    const input_count=actual.filter(x=>x.direction==='input').length;
    if (r.doneSent && same(actual,r.portExpected)) return {submodel_id:p.node_id,port:r.portResult,input_count};
    if (same(actual,r.portBefore)) return {reason:r.refusal??'The native port inventory is unchanged',input_count};
    return null;
  }

  noForeignModal();
  if (busy || !wizard) return null;
  const form=unique(formTid,wizard);
  const gridElement=unique(gridTid,form);
  if (phase==='control' && tid!==wizardTid+';btnNext') {
    need(['roweditorbuttons;update',
      gridTid+';tbl;GroupHeader;'+(p.direction==='input'?0:1)+';AddButton'].includes(tid),'Unexpected wizard control');
    const button=point(unique(tid,wizard));
    if (button && tid.endsWith(';AddButton')) r.addGroup=p.direction;
    return button;
  }
  if (phase==='next_result') return point(unique(wizardTid+';btnDone',wizard))?{ready:true}:null;
  if (phase==='port_done') {
    need(r.nextSent && r.portExpected && !r.doneSent,'Port Done was already sent or its draft was not verified');
    const button=point(unique(wizardTid+';btnDone',wizard));
    if (button) r.doneSent=true;
    return button;
  }
  const labels={table:'Таблица',variables:'Переменные',tree:'Дерево данных'};
  if (phase==='add_port_kind') {
    need(r.addGroup===p.direction,'The original Add port menu was not opened');
    const menu=unique(formTid+';mnAddSocket');
    const items=all('[data-tid^='+JSON.stringify(formTid+';mnAddSocket;')+']').filter(e=>
      (!menu || menu.contains(e)) && e.textContent.trim()===labels[p.port_kind]);
    return items.length===1 ? point(items[0]) : null;
  }

  const grid=gridElement && globalThis.Ext?.getCmp(gridElement.id);
  if (!form || !grid || grid.el?.dom!==gridElement) return null;
  const store=grid.getStore(), data=store?.getData(), records=data?.items, unfiltered=data?.getSource?.()?.items;
  need(!store?.isBufferedStore && !store?.isLoading() && Array.isArray(records) && records.length<=402
    && store.getCount()===records.length && (!unfiltered || (unfiltered.length===records.length && unfiltered.every(x=>records.includes(x)))),
  'The complete native port store is unavailable');
  const ports=[];
  for (const row of records) {
    const d=row.data;
    if (row.isNonData===true && row.isFakeInStore===true && d?.Name===null && d.VendorGUID===undefined) continue;
    const port_kind=Object.keys(labels).find(key=>labels[key]===d?.Caption);
    const direction=d?.SocketType===0?'input':d?.SocketType===1?'output':null;
    need(row.isModel && row.internalId!=null && direction && port_kind && typeof d.Name==='string'
      && typeof d.DisplayName==='string' && typeof d.Optional==='boolean','An unrecognized native port row blocks the edit');
    ports.push({recordId:String(row.internalId),direction,port_kind,name:d.Name,display_name:d.DisplayName,optional:d.Optional});
  }
  need(new Set(ports.map(x=>x.recordId)).size===ports.length,'Native port row identities collide');
  const values=rows=>rows.map(({recordId,...port})=>port);
  const duplicate=(rows,except)=>rows.some(x=>x.direction===p.direction && x.recordId!==except
    && x.name.toLowerCase()===p.name.toLowerCase());
  if (phase==='ports') return ports;
  if (phase==='control' && tid===wizardTid+';btnNext') {
    need(r.portExpected && !r.nextSent && same(values(ports),r.portExpected),'The port draft changed before Next');
    const button=point(unique(tid,wizard));
    if (button) r.nextSent=true;
    return button;
  }
  if (phase==='plan_port') {
    need(same(observed,ports),'Port rows changed while preparing the edit');
    const matches=p.existing_name===undefined?[]:ports.filter(x=>x.direction===p.direction && x.name===p.existing_name);
    const original=matches[0];
    r.portBefore=values(ports);
    r.portRows=ports;
    if (p.existing_name!==undefined && (matches.length!==1 || original.port_kind!==p.port_kind))
      r.refusal='The requested port name, direction and kind do not identify one editable row';
    if (duplicate(ports,original?.recordId)) r.refusal='A port with that name already exists in this direction';
    if (r.refusal) return {refusal:r.refusal};
    const editText=!original || original.name!==p.name || p.display_name!==undefined && original.display_name!==p.display_name;
    if (original && !editText && (p.optional===undefined || original.optional===p.optional)) return {noop:true};
    return {editText,recordId:original?.recordId};
  }
  if (phase==='added_port') {
    const added=ports.filter(x=>!r.portRows.some(old=>old.recordId===x.recordId));
    if (added.length===0) return null;
    need(added.length===1 && added[0].direction===p.direction && added[0].port_kind===p.port_kind
      && same(ports.filter(x=>x!==added[0]),r.portRows),'Add changed a different port or port type');
    return added[0];
  }
  const selected=ports.find(row=>row.recordId===record);
  if (phase==='port_cell' || phase==='editor_field') {
    const row=records.find(item=>String(item.internalId)===record), view=grid.getView(), element=view.getNode(row);
    need(selected && row && element && view.getRecord(element)===row && gridElement.contains(element),'The intended port row is unavailable');
    if (phase==='editor_field') {
      const field=unique(tid,form);
      return field?.querySelector('input') && exact(tid).length===1 ? {ready:true} : null;
    }
    const cells=[...element.querySelectorAll('[data-tid^='+JSON.stringify(formTid+';')+']')].filter(cell=>
      cell.getAttribute('data-tid').split(';').at(-1).startsWith(column+'_'));
    need(cells.length===1,'The intended native port cell is unavailable');
    if (column==='colOptional') {
      const checkbox=cells[0].querySelector('.x-grid-checkcolumn')??cells[0];
      need(!checkbox.closest('.x-item-disabled,.x-grid-checkcolumn-disabled,[aria-disabled="true"]'),'Optional is disabled for this port');
      return point(checkbox);
    }
    return point(cells[0],true);
  }
  if (phase==='check_draft') {
    need(selected && selected.name===p.name && selected.direction===p.direction && selected.port_kind===p.port_kind
      && (p.display_name===undefined || p.display_name===selected.display_name)
      && (p.optional===undefined || p.optional===selected.optional) && !duplicate(ports,record),
    'The requested port is absent from the draft or has a duplicate name');
    const others=r.portRows.filter(x=>p.existing_name===undefined || x.recordId!==record);
    need(same(ports.filter(x=>x!==selected),others),'The draft changed an unrelated port');
    r.portExpected=values(ports);
    r.portResult=values([selected])[0];
    return {verified:true};
  }
  throw Error('Unknown submodel inspection phase');
}

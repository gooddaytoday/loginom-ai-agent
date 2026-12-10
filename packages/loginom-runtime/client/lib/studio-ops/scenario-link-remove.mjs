const identity = {type:'string',minLength:1,maxLength:2048};
const resultFields = {document_id:identity,workflow_id:identity,link_tid:identity,package_saved:{const:false}};
const actionKey = 'scenario.link.remove';

export const scenarioLinkRemoveOp = {
  tool: {
    name:'dock_scenario_link_remove',
    description:'Remove only one existing table-data link from the open scenario. Pass the exact string from a fresh dock_workspace_observe graph links list and its prepared document and workflow IDs. Keeps the nodes and ports. Does not save the package. Inspect the original operation if uncertain.',
    inputSchema:{type:'object',additionalProperties:false,required:['operation_id','document_id','workflow_id','link_tid'],
      properties:{operation_id:{type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'},document_id:identity,workflow_id:identity,link_tid:identity}},
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,
    output_schema:{type:'object',additionalProperties:false,required:Object.keys(resultFields),properties:resultFields}},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const source=metadata.workspacePreparation;
    const state=source?.state;
    const ref=state?.workflow_ref;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || ref?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || state.package_ref?.read_only===true) throw Error('A matching editable prepared scenario is required');
    // The active diagram can retain a graph namespace from an earlier tab, and node keys may contain semicolons.
    if (!/^MF;TF(?:-\d+)?;Graph;[^\x00-\x1f\x7f|]+\|Output_Data-\d+\|[^\x00-\x1f\x7f|]+\|Input_Data-\d+$/.test(request.link_tid))
      throw Error('Supply the exact observed table-data link in the prepared graph');
    const url=new URL(loginomUrl);
    const checkpoint={sourceOperation:source.operation_id,documentId:state.document_id,workflowRef:ref,
      sessionId:metadata.sessionId,account:state.loginom_account,build:state.target.loginom_build,origin:url.origin,pathname:url.pathname};
    return {parameters:{link_tid:request.link_tid},checkpoint,browserTask:{...checkpoint,linkTid:request.link_tid}};
  },
  browserCode:task=>`(${removeScenarioLink.toString()})(page,${JSON.stringify(task)})`,
  verifyCode:task=>`async page=>(${removeScenarioLink.toString()})(page,${JSON.stringify({...task,verifyOnly:true})})`,
  validateReceipt(operation,outcome) {
    if (outcome.status==='SUCCEEDED' && (!outcome.effect_possible || outcome.output.document_id!==operation.checkpoint.documentId
      || outcome.output.workflow_id!==operation.checkpoint.workflowRef.workflow_id || outcome.output.link_tid!==operation.parameters.link_tid))
      throw Error('The removed link receipt differs from the admitted scenario link');
  },
  uncertainCode:'SCENARIO_LINK_REMOVAL_UNCONFIRMED',
  inspectInstruction:'Read the graph and inspect the original operation. Do not repeat removal, change the scenario, or save while its result is uncertain.',
};

async function removeScenarioLink(page,task) {
  let effectPossible=task.verifyOnly===true;
  const inspect=phase=>page.evaluate(({task,phase})=>{
    const ref=task.workflowRef,prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
    const source=prep?.receipts?.get(task.sourceOperation),owned=source?.stepSession;
    const main=app?.Application?.FInstance?.FMainForm,conn=main?.FMapTree?.FServerConnection;
    const controller=main?.Items.Workspace.getActiveTab()?.Controller;
    const active=controller?.Node?.data?.node,model=controller?.FController;
    const diagram=model?.FDiagram,graph=diagram?.FmxGraph;
    const visible=e=>e.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
      && getComputedStyle(e).visibility!=='hidden';
    const find=selector=>[...document.querySelectorAll(selector)].filter(visible);
    const raw=tid=>[...document.querySelectorAll('[data-tid]')].filter(e=>e.getAttribute('data-tid')===tid);
    const exact=tid=>raw(tid).filter(visible);
    const tabs=exact(ref.tab_tid),roots=exact(ref.prefix+';ModelForm;cmpDiagram');
    const tab=tabs[0];
    const root=roots[0];
    const crumbs=find('[data-tid^='+JSON.stringify(ref.prefix+';cnrNaviMode;b.s_')+']');
    if (Date.now()>=task.deadline || location.origin!==task.origin || location.pathname!==task.pathname
      || app?.Version!==task.build || prep?.document!==document || prep.id!==task.documentId
      || prep.stepActivation || prep.connectionGuard?.get(task.sessionId)?.pending
      || [...prep.receipts.values()].some(r=>r.restore?.pending||r.restore?.replaced)
      || source?.phase!=='verified' || source.workflowId!==ref.workflow_id || JSON.parse(source.request).session!==task.sessionId
      || !owned || conn?.Connected!==true || !conn.Session || main.FReconnecting===true || conn.UserName!==task.account
      || owned.account!==task.account || owned.connection!==conn || owned.nativeSession!==conn.Session
      || owned.remote!==conn.FRemoteSession || owned.local!==conn.FSession
      || !active || active!==(source.nodeTargetWorkflowNode??source.stepWorkflowNode) || !source.packageNode || source.packageNode.ReadOnly===true
      || tabs.length!==1 || tab!==source.tab || !tab.classList.contains('x-tab-active')
      || crumbs.length!==ref.navigation_path.length || crumbs.some((e,i)=>e.getAttribute('data-tid')!==ref.navigation_path[i].tid
        || e.textContent.trim()!==ref.navigation_path[i].label)
      || !(model instanceof app.ModelForm) || roots.length!==1 || graph?.container!==root)
      throw Error('SCENARIO_WORKFLOW_CHANGED');

    const modalSelector='.x-window,.bg-dialog,.x-message-box,[role="dialog"]';
    const messages=exact('msgbox;cnt;cnt;cmp'),answers=exact('msgbox;tlb;yes');
    const blockers=find(modalSelector+',.bg-mask-message,.x-mask-msg').filter(e=>{
      // Studio masks this model form while its own link confirmation is open.
      if (phase==='confirm' && messages.length===1 && answers.length===1 && e.matches('.bg-mask-message')
        && e.getAttribute('data-tid')===ref.prefix+';ModelForm' && e.contains(root)) return false;
      const picker=e.closest('[data-tid="OpenDialogForm"]');
      const native=picker&&globalThis.Ext?.getCmp?.(picker.id);
      return !(native?.el?.dom===picker && native.hidden===true
        && [...prep.receipts.values()].some(r=>r.openDialogElement===picker && r.openDialog===native));
    });
    if (blockers.some(e=>e.matches('.bg-mask-message,.x-mask-msg'))) return null;
    if (phase!=='confirm' && blockers.length) {
      if (phase==='verify') return null;
      throw Error('SCENARIO_GRAPH_BLOCKED');
    }
    if (model.FCreateDraggedNodeStarted || model.FDraggingOverGraph || model.FDraggedNode || graph.isMouseDown)
      throw Error('SCENARIO_GRAPH_BUSY');

    const nodes=diagram.FNodes?.FCollection,links=diagram.FLinks?.FCollection;
    if (!Array.isArray(nodes)||nodes.length>200||!Array.isArray(links)||links.length>400) throw Error('SCENARIO_GRAPH_UNAVAILABLE');
    const portIds=new Map();
    const guid=value=>{
      if (typeof value?.FGuid!=='string'||!value.FGuid) throw Error('SCENARIO_IDENTITY_UNAVAILABLE');
      return value.FGuid;
    };
    const byId=(a,b)=>a[0].localeCompare(b[0]);
    const nodeState=nodes.map(node=>{
      const ports=node.FPorts.flatMap(group=>group.FCollection).map(port=>{
        if (port.FSubType===10 && !port.FGuid) return [null,port.FType,port.FSubType]; // Native AddPort control
        const id=guid(port);
        if (port.parent!==node || port.FCell?.parent!==node.FCell || portIds.has(port)) throw Error('SCENARIO_PORT_CHANGED');
        portIds.set(port,id);
        return [id,port.FType,port.FSubType];
      });
      const {x,y}=node.FCell.geometry;
      return [guid(node),node.FLabel.FRawValue,node.FIconCls,x,y,ports];
    }).sort(byId);
    const linkState=links.map(link=>{
      const from=link.FSourcePort,to=link.FTargetPort,cell=link.FCell;
      if (!portIds.has(from)||!portIds.has(to)||cell?.source!==from.FCell||cell.target!==to.FCell
        || !from.FCell.edges?.includes(cell)||!to.FCell.edges?.includes(cell)) throw Error('SCENARIO_LINK_CHANGED');
      return [guid(link),guid(from.parent),portIds.get(from),guid(to.parent),portIds.get(to)];
    }).sort(byId);
    if (new Set(nodeState.map(n=>n[0])).size!==nodes.length || new Set(linkState.map(l=>l[0])).size!==links.length)
      throw Error('SCENARIO_GRAPH_AMBIGUOUS');
    const state=JSON.stringify([nodeState,linkState]);
    const receipts=prep.scenarioLinkRemovals??=new Map();
    const original=receipts.get(task.operationId);
    const shape=cell=>graph.view.getState(cell)?.shape?.node;

    if (phase==='verify') {
      if (!original?.confirmSent || original.source!==source || original.graph!==graph || original.tid!==task.linkTid)
        throw Error('SCENARIO_ORIGINAL_REMOVAL_UNAVAILABLE');
      if (state===original.before) return null;
      if (state!==original.after || raw(task.linkTid).some(e=>root.contains(e)) || graph.getModel().contains(original.cell))
        throw Error('SCENARIO_UNEXPECTED_GRAPH_DELTA');
      return {document_id:task.documentId,workflow_id:ref.workflow_id,link_tid:task.linkTid,package_saved:false};
    }

    const edges=raw(task.linkTid).filter(e=>root.contains(e));
    const edge=edges[0];
    const candidates=links.filter(link=>shape(link.FCell)===edge);
    if (edges.length!==1 || candidates.length!==1) throw Error('SCENARIO_LINK_NOT_UNIQUE');
    const [link]=candidates;
    const from=link.FSourcePort,to=link.FTargetPort;
    const actualTid=edge.getAttribute('data-tid');
    const graphAt=actualTid.indexOf(';Graph;');
    const prefix=actualTid.slice(0,graphAt+7);
    const [fromNode,fromPort,toNode,toPort]=actualTid.slice(graphAt+7).split('|');
    const bound=(port,tid,type)=>{
      const element=shape(port.FCell);
      const matches=exact(tid);
      return port.FType===type && port.FSubType===1 && matches.length===1 && element===matches[0] && root.contains(element);
    };
    if (!bound(from,prefix+fromNode+';'+fromPort,1)
      || !bound(to,prefix+toNode+';'+toPort,0)) throw Error('SCENARIO_LINK_ENDPOINT_CHANGED');

    if (phase==='select') {
      if (original) throw Error('SCENARIO_LINK_ALREADY_ATTEMPTED');
      for (const curve of [edge,...edge.querySelectorAll('path')].filter(e=>typeof e.getTotalLength==='function')) {
        const matrix=curve.getScreenCTM();
        if (!matrix) continue;
        for (const fraction of [.5,.25,.75]) {
          const p=curve.getPointAtLength(curve.getTotalLength()*fraction);
          const hit=new DOMPoint(p.x,p.y).matrixTransform(matrix);
          const top=document.elementFromPoint(hit.x,hit.y);
          if (!top || !edge.contains(top)) continue;
          receipts.set(task.operationId,{source,graph,link,cell:link.FCell,tid:task.linkTid,before:state,
            after:JSON.stringify([nodeState,linkState.filter(l=>l[0]!==link.FGuid)])});
          return {x:hit.x,y:hit.y};
        }
      }
      throw Error('SCENARIO_LINK_NOT_REACHABLE');
    }

    const selection=graph.getSelectionCells();
    if (original?.source!==source || original.graph!==graph || original.link!==link || original.before!==state
      || selection.length!==1 || selection[0]!==link.FCell || link.FCell.edge!==true)
      throw Error('SCENARIO_LINK_SELECTION_CHANGED');
    const requireReachable=button=>{
      const box=button.getBoundingClientRect();
      const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
      if (!hit || !button.contains(hit) || button.matches(':disabled,[aria-disabled="true"],.x-btn-disabled'))
        throw Error('SCENARIO_DELETE_CONTROL_UNREACHABLE');
    };
    // Check native selection and dispatch the bound control in the same page task.
    if (phase==='toolbar') {
      const buttons=exact(ref.prefix+';ModelForm;btnRemoveSelected');
      if (buttons.length!==1 || !buttons[0].closest('[data-tid='+JSON.stringify(ref.prefix+';ModelForm;tlbModel')+']'))
        throw Error('SCENARIO_DELETE_CONTROL_CHANGED');
      requireReachable(buttons[0]);
      buttons[0].click();
      return true;
    }
    if (!messages.length && !answers.length && !blockers.length) return null;
    const dialog=messages[0]?.closest(modalSelector);
    if (messages.length!==1 || answers.length!==1 || !dialog || !dialog.contains(answers[0])
      || blockers.some(e=>!(e.contains(dialog)||dialog.contains(e)))
      || messages[0].textContent.trim()!=='Удалить выделенную связь?')
      throw Error('SCENARIO_SINGLE_LINK_CONFIRMATION_REQUIRED');
    requireReachable(answers[0]);
    original.confirmSent=true;
    answers[0].click();
    return true;
  },{task,phase});

  const wait=async phase=>{
    for (;;) {
      const result=await inspect(phase);
      if (result) return result;
      if (task.verifyOnly || Date.now()+100>=task.deadline) throw Error('SCENARIO_RESULT_UNCONFIRMED');
      await page.waitForTimeout(100);
    }
  };
  const receipt=(status,output,error)=>({status,output,error,action_key:'scenario.link.remove',action_revision:'1',
    operation_id:task.operationId,phase:status==='SUCCEEDED'?'verified':effectPossible?'verification':'preconditions',
    effect_possible:effectPossible,cleanup_complete:status!=='AMBIGUOUS',trace:[]});
  try {
    if (!task.verifyOnly) {
      const point=await wait('select');
      effectPossible=true;
      await page.mouse.click(point.x,point.y);
      await wait('toolbar');
      await wait('confirm');
    }
    return receipt('SUCCEEDED',await wait('verify'),null);
  } catch (error) {
    const code=String(error?.message??'').match(/\bSCENARIO_[A-Z_]+\b/)?.[0]??'SCENARIO_LINK_REMOVAL_UNCONFIRMED';
    return receipt(effectPossible?'AMBIGUOUS':'NOT_APPLIED',{}, {code,message:effectPossible
      ? 'Read the graph and inspect the original removal. Do not repeat it.'
      : 'The requested link could not be verified in the prepared scenario.'});
  }
}

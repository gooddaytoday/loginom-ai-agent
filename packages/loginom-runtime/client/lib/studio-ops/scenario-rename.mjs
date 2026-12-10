import {NODE_TYPES} from '../node-contracts.mjs';
import {readGraph} from '../node-target-browser.mjs';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const label = {type:'string', minLength:1, maxLength:200};
const identity = {document_id:id, workflow_id:id, node_id:id};
const output = {...identity, label};
const objectShape = properties => ({type:'object', additionalProperties:false, properties, required:Object.keys(properties)});

export const scenarioRenameOp = {
  tool:{
    name:'dock_scenario_rename',
    description:'Change only the label of one existing node in the active prepared scenario, including an unconfigured node. Use document_id and workflow_id from dock_prepare and node_id and current_label from dock_workspace_observe. Supply the new label. Re-read the graph; inspect the original operation_id if the outcome is uncertain.',
    inputSchema:objectShape({operation_id:id, ...output, current_label:label}),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action:{action_key:'scenario.rename', revision:'1', capability:'scenario.rename', timeout_ms:30_000, output_schema:objectShape(output)},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl} = studioWorkspace;
    const prepared = metadata.workspacePreparation;
    const state = prepared?.state;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || state.workflow_ref?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || state.package_ref?.read_only!==false)
      throw Error('The active writable workflow must match the identities from dock_prepare');
    if (!request.label.trim() || request.label.length>200 || /[;|<>"'\\\x00-\x1f]/.test(request.label))
      throw Error('Use a nonblank node label without control characters or Loginom TID delimiters');
    const {operation_id,...parameters} = request;
    const {origin,pathname} = new URL(loginomUrl);
    const checkpoint = {sourceOperation:prepared.operation_id, sessionId:metadata.sessionId,
      account:state.loginom_account, origin, pathname, build:state.target.loginom_build,
      request:{document_id:request.document_id, workflow_ref:state.workflow_ref}};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode: task => `(${renameScenarioNode.toString()})(page,${JSON.stringify(task)},${readGraph.toString()},${inspectRenameSurface.toString()},${JSON.stringify(NODE_TYPES)})`,
  validateReceipt(operation,outcome) {
    if (outcome.status==='SUCCEEDED' && Object.keys(output).some(key=>outcome.output[key]!==operation.parameters[key]))
      throw Error('The verified rename differs from the admitted request');
  },
  uncertainCode:'SCENARIO_RENAME_UNCONFIRMED',
  inspectInstruction:'Read the active scenario graph and inspect the original operation before making another change.',
};

async function renameScenarioNode(page,task,readGraph,inspectSurface,types) {
  const {node_id,current_label,label,...ids}=task.parameters;
  const root=page.locator('[data-tid='+JSON.stringify(task.request.workflow_ref.prefix+';ModelForm;cmpDiagram')+']');
  let effectPossible=false, drawing, editor, graphEpoch, nodeState;
  const remaining=()=>{
    const ms=task.deadline-Date.now();
    if (ms<=0) throw Error('The rename verification deadline elapsed');
    return ms;
  };
  const read=()=>readGraph(page,{...task,types,track_link_guids:true});
  const inspect=(phase,element,value)=>page.evaluate(inspectSurface,{task,phase,element,value,graphEpoch,nodeState});
  const result=(status,error=null)=>({
    status, action_key:'scenario.rename', action_revision:'1', operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':effectPossible?'unverified':'preconditions',
    effect_possible:effectPossible, cleanup_complete:status!=='AMBIGUOUS', error, trace:[],
    output:status==='SUCCEEDED'?{...ids,node_id,label}:{},
  });
  const comparable=graph=>{
    const restLinks=(graph.rest_connection_links??[]).map(({tid,...link})=>link)
      .sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
    const restTids=new Set((graph.rest_connection_links??[]).map(link=>link.tid));
    return JSON.stringify({
      ...graph,
      nodes:graph.nodes.map(({dom_epoch,...node})=>node),
      foreign_links:(graph.foreign_links??[]).filter(tid=>!restTids.has(tid)),
      ...(restLinks.length?{rest_connection_links:restLinks}:{}),
    });
  };
  try {
    remaining();
    const before=await read();
    graphEpoch=before.dom_epoch;
    const matches=before.nodes.filter(node=>node.ref.node_id===node_id);
    const [node]=matches;
    if (!before.interaction_ready || matches.length!==1 || node.locked || node.label!==current_label
      || before.nodes.some(other=>other!==node && (other.label===current_label || other.label===label)))
      throw Error('The current label must identify one unlocked node and the new label must be unused');
    const {tid,state}=await inspect('label');
    nodeState=state;
    if (current_label===label) return result('SUCCEEDED');
    drawing=await root.locator('[data-tid='+JSON.stringify(tid)+']').elementHandle({timeout:remaining()});
    if (comparable(await read())!==comparable(before)) throw Error('The diagram changed before renaming');
    await inspect('label',drawing);
    effectPossible=true;
    await drawing.dblclick({timeout:remaining()});
    editor=await root.locator('textarea:visible').elementHandle({timeout:remaining()});
    await inspect('editor',editor,current_label);
    await editor.press('ControlOrMeta+A',{timeout:remaining()});
    await inspect('editor',editor,current_label);
    // Studio commits the keyboard input buffer when Enter is pressed.
    await page.keyboard.type(label,{delay:0});
    await inspect('editor',editor,label);
    await editor.press('Enter',{timeout:remaining()});

    const expected=comparable({...before,nodes:before.nodes.map(other=>other===node?{...node,label}:other)});
    for (;;) {
      remaining();
      const after=await read().catch(()=>null);
      if (after?.interaction_ready && after.nodes.some(node=>node.ref.node_id===node_id && node.label===label)) {
        if (comparable(after)!==expected) throw Error('The diagram changed beyond the requested label');
        await inspect('closed');
        return result('SUCCEEDED');
      }
      await page.waitForTimeout(Math.min(80,remaining()));
    }
  } catch (error) {
    return result(effectPossible?'AMBIGUOUS':'NOT_APPLIED',{
      code:effectPossible?'SCENARIO_RENAME_UNCONFIRMED':'SCENARIO_RENAME_PREFLIGHT',
      message:String(error.message).slice(0,240),
    });
  } finally {
    await drawing?.dispose().catch(()=>{});
    await editor?.dispose().catch(()=>{});
  }
}

function inspectRenameSurface({task,phase,element,value,graphEpoch,nodeState}) {
  const {request}=task, prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation), owner=receipt?.stepSession;
  const workflow=receipt?.stepWorkflowNode??receipt?.nodeTargetWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const tab=main?.Items?.Workspace?.getActiveTab(), model=tab?.Controller?.FController;
  const diagram=model?.FDiagram, graph=diagram?.FmxGraph;
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const [canvas,...otherCanvases]=exact(request.workflow_ref.prefix+';ModelForm;cmpDiagram');
  const [activeTab,...otherTabs]=exact(request.workflow_ref.tab_tid);
  if (Date.now()>=task.deadline || location.origin!==task.origin || location.pathname!==task.pathname
    || app?.Version!==task.build || prep?.document!==document || prep.id!==request.document_id
    || prep.stepActivation || [...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    || prep.connectionGuard?.get(task.sessionId)?.pending
    || receipt?.phase!=='verified' || receipt.workflowId!==request.workflow_ref.workflow_id
    || JSON.parse(receipt.request).session!==task.sessionId
    || !owner || conn?.Connected!==true || !conn.Session || main.FReconnecting===true
    || owner.connection!==conn || owner.nativeSession!==conn.Session || owner.remote!==conn.FRemoteSession
    || owner.local!==conn.FSession || owner.account!==task.account || conn.UserName!==task.account
    || receipt.packageNode?.ReadOnly!==false || !workflow || tab?.Controller?.Node?.data?.node!==workflow
    || !(model instanceof app.ModelForm) || !canvas?.isConnected || otherCanvases.length || canvas!==graph?.container
    || prep.nodeTargetDomEpochs?.objects.get(canvas)!==graphEpoch
    || !activeTab?.isConnected || otherTabs.length || activeTab!==receipt.tab || !activeTab.classList.contains('x-tab-active'))
    throw Error('The original writable Studio diagram is unavailable');

  const visible=e=>{
    const rect=e.getBoundingClientRect(), style=getComputedStyle(e);
    return rect.width>0 && rect.height>0 && style.visibility==='visible' && style.display!=='none';
  };
  const blocker='[role="dialog"],[role="alertdialog"],.x-window,.bg-mask-message,.x-mask-msg,[data-tid$=";WizrdMCF"]';
  if ([...document.querySelectorAll(blocker)].some(e=>{
    const rect=e.getBoundingClientRect();
    return visible(e) && rect.bottom>0 && rect.right>0 && rect.top<innerHeight && rect.left<innerWidth;
  })) throw Error('The diagram is blocked by a Studio window');

  const editors=[...canvas.querySelectorAll('textarea')].filter(visible);
  if (phase!=='editor' && editors.length) throw Error('An inline graph editor is already open');

  const nodes=diagram.FNodes.FCollection.filter(node=>node.FGuid===task.parameters.node_id);
  const [node]=nodes;
  const nativeLabel=node?.FLabel;
  const expectedLabel=phase==='closed'?task.parameters.label:task.parameters.current_label;
  if (nodes.length!==1 || node.FLocked===true || nativeLabel?.parent!==node || nativeLabel.FCell?.parent!==node.FCell
    || nativeLabel.FRawValue!==expectedLabel)
    throw Error('The original node label is unavailable');
  // FState reflects transient canvas hover/selection and drops 1 -> 0 when
  // dblclick opens the inline label editor on a newly placed node; compare
  // execution status and running state instead.
  const state=JSON.stringify([node.FStatus,node.FRunning===true]);
  if (nodeState!==undefined && state!==nodeState) throw Error('The node state changed during renaming');
  if (phase==='closed') return;

  if (phase==='editor') {
    if (editors.length!==1 || editors[0]!==element || graph.cellEditor?.textarea!==element
      || graph.cellEditor.getEditingCell?.()!==nativeLabel.FCell
      || document.activeElement!==element || element.value!==value)
      throw Error('The original inline label editor is not active');
    return;
  }

  const labelDrawing=graph.view.getState(nativeLabel.FCell)?.text?.node;
  const tid=labelDrawing?.getAttribute('data-tid');
  const drawings=tid?exact(tid).filter(e=>canvas.contains(e)):[];
  if (drawings.length!==1 || drawings[0]!==labelDrawing
    || !visible(labelDrawing) || (element && element!==labelDrawing))
    throw Error('The original node label drawing is unavailable');
  return {tid,state};
}

import {readFilterBrowser,readFilterContext} from '../filter-context.mjs';
import {FILTER_OPERATORS} from '../filter-parameters.mjs';
import {readPreparedNodeContext} from '../node-context.mjs';
import {NODE_TYPES} from '../node-contracts.mjs';
import {samePlacementGraph} from '../node-placement.mjs';
import {readGraph} from '../node-target-browser.mjs';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const identity = {document_id:id, workflow_id:id, node_id:id};
const operatorArities = Object.fromEntries(Object.values(FILTER_OPERATORS).map(({code,arity=1})=>[code,arity]));
const shape = properties => ({type:'object', additionalProperties:false, properties, required:Object.keys(properties)});

export const scenarioCloneFilterOp = {
  tool:{
    name:'dock_scenario_clone_filter',
    description:'Clone one configured row filter with its incoming table link in the active writable scenario. Read the graph first. Use document_id and workflow_id from dock_prepare and the exact filter node_id from dock_workspace_observe. Inspect the original operation_id and read the graph again if the outcome is uncertain.',
    inputSchema:shape({operation_id:id,...identity}),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:false, openWorldHint:false},
  },
  action:{action_key:'scenario.clone_filter', revision:'1', capability:'scenario.clone_filter', timeout_ms:30_000,
    output_schema:shape({...identity,clone_node_id:id,clone_link_id:id})},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(input,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const prepared=metadata.workspacePreparation;
    const state=prepared?.state;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==input.document_id
      || state.workflow_ref?.workflow_id!==input.workflow_id || metadata.workflowRef?.workflow_id!==input.workflow_id
      || !state.loginom_account || state.package_ref?.read_only!==false)
      throw Error('The active writable workflow must match the identities from dock_prepare');
    const {operation_id,...parameters}=input;
    const url=new URL(loginomUrl);
    const checkpoint={sourceOperation:prepared.operation_id, sessionId:metadata.sessionId, account:state.loginom_account,
      origin:url.origin, pathname:url.pathname, build:state.target.loginom_build,
      request:{document_id:input.document_id,workflow_ref:state.workflow_ref}};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode: task => `(${cloneFilter})(page,${JSON.stringify(task)},${readGraph},${samePlacementGraph},${inspectSurface},${readFilterContext},${readPreparedNodeContext},${readFilterBrowser},${JSON.stringify(NODE_TYPES)},${JSON.stringify(operatorArities)})`,
  validateReceipt(operation,outcome) {
    if (outcome.status==='SUCCEEDED' && (outcome.output.clone_node_id===operation.parameters.node_id
      || Object.entries(operation.parameters).some(([key,value])=>outcome.output[key]!==value)))
      throw Error('The verified clone differs from the admitted filter');
  },
  uncertainCode:'SCENARIO_CLONE_UNCONFIRMED',
  inspectInstruction:'Read the active scenario graph again and inspect this operation before making another clone.',
};

async function cloneFilter(page,task,readGraph,sameGraph,inspectSurface,readFilter,readNode,readFilterBrowser,types,operatorArities) {
  const {request,parameters}=task;
  const nodeId=parameters.node_id;
  let cloneDispatched=false, wizardMayBeOpen=false;
  const remaining=()=>{
    const ms=task.deadline-Date.now();
    if (ms<=0) throw Error('The filter clone verification deadline elapsed');
    return ms;
  };
  const until=async (read,reserve=0)=>{
    for (;;) {
      if (remaining()<=reserve) throw Error('The filter settings did not become readable');
      const state=await read();
      if (state) return state;
      await page.waitForTimeout(Math.min(80,remaining()));
    }
  };
  const inspect=(node,control)=>page.evaluate(inspectSurface,{task,node,control});
  const graph=async()=>{
    const surface=await inspect(nodeId,'graph');
    if (!surface) return null;
    try {
      const snapshot=await readGraph(page,{...task,types,track_link_guids:true});
      return snapshot.interaction_ready ? {...snapshot,dom_epoch:null,nativeLinks:surface.links} : null;
    } catch (error) {
      if (error.message==='Graph is blocked') return null;
      throw error;
    }
  };
  const click=async (point,beforeClick)=>{
    remaining();
    beforeClick?.();
    await page.mouse.click(point.x,point.y);
  };
  const select=async id=>{
    const initial=await until(()=>inspect(id,'select'));
    if (initial.single) return;
    if (initial.multiple) {
      await click(initial.blank);
      await until(async()=> (await inspect(id,'select'))?.empty);
    }
    await click((await until(()=>inspect(id,'select'))).point);
    await until(async()=> (await inspect(id,'select'))?.single);
  };
  const settings=async id=>{
    const binding={...request,node:{document_id:request.document_id,workflow_id:request.workflow_ref.workflow_id,node_id:id}};
    await select(id);
    await click(await until(()=>inspect(id,'open')),()=>{wizardMayBeOpen=true;});
    let rows;
    try {
      rows=await until(async()=>{
        if (!await inspect(id,'wizard')) return null;
        const state=await readFilter(page,binding,readNode,readFilterBrowser);
        if (!state.verified || !state.inventory_complete || !state.rows.length || !state.input_fields.length
          || state.editor || state.dialogs.length) return null;
        // An idle store can still contain the wizard's untouched placeholder rows.
        if (state.rows.at(-1).kind!=='condition' || state.rows.some((row,index)=>row.kind==='or'
          ? state.rows[index-1]?.kind!=='condition'
          : !row.type || !Object.hasOwn(operatorArities,row.operator_code) || (row.field.kind==='input_field' &&
            !state.input_fields.some(field=>field.name===row.field.name && field.type===row.type)))) return null;
        return state.rows.map(({record_id,cells,case_sensitive,...row})=>
          row.type==='string' && operatorArities[row.operator_code]!==0 ? {...row,case_sensitive} : row);
      },1500);
    } finally {
      const closing=await page.evaluateHandle(inspectSurface,{task,node:id,control:'close'});
      try {
        const close=await closing.evaluate(state=>state?.point);
        if (close) {
          await click(close);
          await until(async()=>{
            const atGraph=await graph();
            if (atGraph) return atGraph;
            const confirm=await page.evaluate(inspectSurface,{task,node:id,control:'confirm_close',closing});
            if (!confirm) return null;
            await click(confirm);
            return until(graph);
          });
          wizardMayBeOpen=false;
        }
      } finally { await closing.dispose(); }
    }
    if (wizardMayBeOpen) throw Error('The filter wizard could not be closed safely');
    return rows;
  };
  const nodeKey=node=>node.ref.node_id;
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  try {
    const before=await until(graph);
    const original=before.nodes.find(node=>nodeKey(node)===nodeId);
    const nativeIncoming=before.nativeLinks.filter(link=>link.target===nodeId);
    const incoming=before.links.filter(link=>link.target===nodeId);
    if (original?.type!=='transform.filter_data' || original.locked || incoming.length!==1 || incoming[0].input!==0
      || nativeIncoming.length!==1 || incoming[0].native_link_guid!==nativeIncoming[0].id || !nativeIncoming[0].table
      || before.nodes.find(node=>nodeKey(node)===incoming[0].source)?.type!=='transform.sorting')
      throw Error('Select one unlocked row filter with a verified incoming table link from a sorting node');
    const expected=await settings(nodeId);
    await select(nodeId);
    await until(()=>inspect(nodeId,'clone'));
    if (!sameGraph(before,await until(graph))) throw Error('The graph changed before cloning');
    const cloneButton=await inspect(nodeId,'clone');
    if (!cloneButton) throw Error('The exact clone control changed before dispatch');
    await click(cloneButton,()=>{cloneDispatched=true;});

    const {after,cloneId,linkId}=await until(async()=>{
      const after=await graph();
      if (!after || after.nodes.length===before.nodes.length) return null;
      const added=after.nodes.filter(node=>!before.nodes.some(old=>nodeKey(old)===nodeKey(node)));
      const cloneId=added[0] && nodeKey(added[0]);
      const addedLinks=after.links.filter(link=>link.target===cloneId);
      const native=after.nativeLinks.filter(link=>link.target===cloneId);
      const linkId=addedLinks[0]?.native_link_guid;
      if (added.length!==1 || added[0].type!==original.type || addedLinks.length>1 || native.length>1
        || !sameGraph(before,{...after,nodes:after.nodes.filter(node=>nodeKey(node)!==cloneId),
          links:after.links.filter(link=>link.target!==cloneId),nativeLinks:after.nativeLinks.filter(link=>link.target!==cloneId)}))
        throw Error('The clone changed an unexpected part of the graph');
      if (!linkId || !native.length) return null;
      if (addedLinks[0].source!==incoming[0].source || addedLinks[0].output!==incoming[0].output
        || addedLinks[0].input!==incoming[0].input || !native[0].table || native[0].id!==linkId || linkId===nativeIncoming[0].id
        || native[0].source!==nativeIncoming[0].source || native[0].output!==nativeIncoming[0].output)
        throw Error('The clone input does not match the original source port');
      return {after,cloneId,linkId};
    });
    if (!same(await settings(nodeId),expected) || !same(await settings(cloneId),expected))
      throw Error('The original and cloned filter settings could not be verified');
    await select(nodeId);
    if (!sameGraph(after,await until(graph)) || !(await inspect(nodeId,'select'))?.single)
      throw Error('The cloned graph or final original filter selection could not be verified');
    return {status:'SUCCEEDED',action_key:'scenario.clone_filter',action_revision:'1',operation_id:task.operationId,
      phase:'verified',effect_possible:true,cleanup_complete:true,error:null,trace:[],
      output:{...parameters,clone_node_id:cloneId,clone_link_id:linkId}};
  } catch (error) {
    const uncertain=cloneDispatched||wizardMayBeOpen;
    return {status:uncertain?'AMBIGUOUS':'NOT_APPLIED',action_key:'scenario.clone_filter',action_revision:'1',operation_id:task.operationId,
      phase:uncertain?'unverified':'preconditions',effect_possible:uncertain,cleanup_complete:!uncertain,trace:[],output:{},
      error:{code:uncertain?'SCENARIO_CLONE_UNCONFIRMED':'SCENARIO_CLONE_PREFLIGHT',message:String(error.message).slice(0,240)}};
  }
}

function inspectSurface({task,node:id,control,closing}) {
  const {request}=task, prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation), owner=receipt?.stepSession;
  const workflow=receipt?.stepWorkflowNode??receipt?.nodeTargetWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(), model=card?.Controller?.FController;
  const tree=card?.Controller?.Node?.data?.node;
  const prefix=request.workflow_ref.prefix;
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
    throw Error('The original writable Studio workflow is unavailable');

  const visible=e=>e?.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
    && getComputedStyle(e).visibility!=='hidden';
  const dialogs='[role="dialog"],[role="alertdialog"],[aria-modal="true"],.x-window,.bg-dialog,.x-message-box';
  const blockers=[...document.querySelectorAll(dialogs+',.bg-mask-message,.x-mask-msg,.x-mask')].filter(e=>{
    if (!visible(e)) return false;
    const picker=e.closest('[data-tid="OpenDialogForm"]');
    return ![...prep.receipts.values()].some(r=>picker && r.openDialogElement===picker && r.openDialog?.hidden===true);
  });
  if (blockers.length && control!=='confirm_close') return null;
  const point=e=>{
    if (!visible(e) || e.disabled || e.closest('.x-btn-disabled,.x-item-disabled,[aria-disabled="true"]')) return null;
    const box=e.getBoundingClientRect(), x=box.x+box.width/2, y=box.y+box.height/2;
    return e.contains(document.elementFromPoint(x,y)) ? {x,y} : null;
  };
  const ownedButton=(root,tid)=>{
    const [button,...others]=exact(tid);
    const component=button && globalThis.Ext?.getCmp?.(button.id);
    return !others.length && root?.contains(button) && component?.el?.dom===button && component.disabled!==true ? point(button) : null;
  };
  if (control==='wizard' || control==='close' || control==='confirm_close') {
    const [root,...others]=exact(prefix+';WizrdMCF');
    const node=tree?.ParentNode;
    if (!visible(root) || others.length || model?.constructor?.name!=='WizardModelComponentForm'
      || !(tree instanceof app.WizardTreeNode) || !(node instanceof app.ModelNodeTreeNode)
      || node?.FGuid!==id || node.ParentNode!==workflow || !node.FModelNode
      || model.FModelNode!==node.FModelNode || model.FView?.el?.dom!==root) return null;
    if (control==='wizard') return true;
    const messageBox=globalThis.Ext?.Msg;
    if (control==='close') {
      const closePoint=ownedButton(root,prefix+';WizrdMCF;btnClose');
      return closePoint ? {point:closePoint,root,model,tree,messageBox,config:messageBox?.cfg} : null;
    }
    const dialog=messageBox?.el?.dom;
    if (closing?.root!==root || closing.model!==model || closing.tree!==tree || messageBox!==closing.messageBox
      || !visible(dialog) || messageBox.$className!=='Ext.window.MessageBox' || messageBox.cfg===closing.config
      || typeof messageBox.cfg?.fn!=='function' || blockers.filter(e=>e.matches(dialogs)).length!==1
      || !blockers.includes(dialog)
      || dialog.innerText?.replace(/\s+/g,' ').trim()!=='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет')
      return null;
    const buttons=[...dialog.querySelectorAll('[data-tid]')].filter(e=>visible(e)
      && /^msgbox(?:-1)?;tlb;(?:yes|no)$/.test(e.getAttribute('data-tid')));
    const yes=buttons.find(e=>e.getAttribute('data-tid').endsWith(';yes')&&e.innerText.trim()==='Да');
    if (buttons.length!==2 || !yes || !buttons.some(e=>e.getAttribute('data-tid')===yes.getAttribute('data-tid').replace(/yes$/,'no')
      && e.innerText.trim()==='Нет')) return null;
    return ownedButton(dialog,yes.getAttribute('data-tid'));
  }
  const diagram=model?.FDiagram, graph=diagram?.FmxGraph;
  if (tree!==workflow || !(model instanceof app.ModelForm) || !visible(graph?.container) || graph.isMouseDown
    || model.FCreateDraggedNodeStarted!==false || model.FDraggingOverGraph!==false || model.FDraggedNode) return null;
  if (control==='graph') {
    const links=diagram.FLinks?.FCollection;
    if (!Array.isArray(links) || links.length>400) throw Error('Native link identities are unavailable');
    const result=links.map(({FGuid,FSourcePort,FTargetPort})=>({id:FGuid,source:FSourcePort?.parent?.FGuid,output:FSourcePort?.FGuid,
      target:FTargetPort?.parent?.FGuid,input:FTargetPort?.FGuid,
      table:FSourcePort?.FType===1 && FSourcePort.FSubType===1 && FTargetPort?.FType===0 && FTargetPort.FSubType===1}));
    if (result.some(({table,...link})=>Object.values(link).some(value=>typeof value!=='string'||!value))
      || new Set(result.map(link=>link.id)).size!==result.length) throw Error('Native link identities are incomplete');
    return {links:result.sort((a,b)=>a.id.localeCompare(b.id))};
  }
  const nodes=diagram.FNodes.FCollection.filter(node=>node.FGuid===id);
  const node=nodes[0];
  if (nodes.length!==1 || node.FIconCls!=='bg-vendor-icon-filterdata' || node.FLocked===true)
    throw Error('The requested filter is unavailable');
  const body=graph.view.getState(node.FCell)?.shape?.node;
  const tid=body?.getAttribute('data-tid');
  if (!tid?.startsWith(prefix+';Graph;') || exact(tid).length!==1 || !graph.container.contains(body)) return null;
  const selected=graph.getSelectionCells();
  const single=selected.length===1 && selected[0]===node.FCell;
  if (control==='select') {
    const p=point(body);
    if (single) return {single:true};
    if (!p) return null;
    if (selected.length<2) return {point:p,empty:!selected.length};
    const box=graph.container.getBoundingClientRect();
    for (const dy of [16,80,160]) for (const dx of [280,400,560]) {
      const x=box.x+dx,y=box.y+dy,hit=document.elementFromPoint(x,y);
      if (graph.container.contains(hit) && !hit.closest('[data-tid*=";Graph;"]')) return {multiple:true,blank:{x,y}};
    }
    return null;
  }
  if (!single) return null;
  if (control==='clone') {
    const form=model.FView?.el?.dom;
    return form?.contains(graph.container) ? ownedButton(form,prefix+';ModelForm;btnClone') : null;
  }
  const [settings,...others]=exact(tid+';Setting');
  return !others.length && graph.container.contains(settings) ? point(settings) : null;
}

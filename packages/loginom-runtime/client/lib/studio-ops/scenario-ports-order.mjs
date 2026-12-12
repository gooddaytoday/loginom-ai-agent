import {validateActionParameters} from '../action-catalog.mjs';

const key = 'scenario.ports.order';
const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const identity = {document_id:id, workflow_id:id};
const enabled = {type:'boolean'};
const endpoints = {source_node_id:id, target_node_id:id};
const modes = {
  set_port_label:{node_id:id, port:{type:'string', pattern:'^(Input|Output)_[A-Za-z]+(-[0-9]+)?$'},
    label:{type:'string', maxLength:200, pattern:'^[^\\x00-\\x1f\\x7f]*$'}},
  set_output_counts:{enabled},
  set_order_ports:{enabled},
  add_order_link:endpoints,
  remove_order_link:endpoints,
};
const shape = properties => ({type:'object', additionalProperties:false, properties, required:Object.keys(properties)});
const counters = {type:'array',items:shape({node_id:id,tid:{type:'string'},count:{type:'integer',minimum:0}})};
const mode = {type:'string', enum:Object.keys(modes)};
const input = shape({operation_id:id, ...identity, mode});
const variant = (mode,fields) => ({...identity, mode:{const:mode}, ...fields});

export const scenarioPortsOrderOp = {
  tool:{
    name:'dock_scenario_ports_order',
    description:'Edit one port label, show or hide output counts, show or hide order ports, or add or remove a directed execution-order link. Use prepared document/workflow IDs and observed node IDs. For set_port_label pass node_id, exact port suffix (e.g. Output_Data-0) and label. Toggle modes take enabled. Link modes take source_node_id and target_node_id. Show order ports before adding. Inspect an uncertain operation by its original ID. Does not save.',
    inputSchema:{...input, properties:{...input.properties,...Object.assign({},...Object.values(modes))}},
    annotations:{readOnlyHint:false, destructiveHint:true, idempotentHint:true, openWorldHint:false},
  },
  action:{action_key:key, revision:'1', capability:key, timeout_ms:30_000,
    output_schema:{oneOf:Object.entries(modes).map(([name,fields])=>shape({...variant(name,fields),
      ...(name==='set_output_counts'?{counters}:{}),package_saved:{const:false}}))}},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    const {metadata,loginomUrl}=studioWorkspace;
    const source=metadata.workspacePreparation, state=source?.state, workflowRef=state?.workflow_ref;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || workflowRef?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || !state.loginom_account || state.package_ref?.read_only!==false)
      throw Error('A matching editable prepared scenario is required');
    const {operation_id,...parameters}=request;
    validateActionParameters(shape(variant(request.mode,modes[request.mode])),parameters);
    const {origin,pathname}=new URL(loginomUrl);
    const checkpoint={sourceOperation:source.operation_id,workflowRef,sessionId:metadata.sessionId,
      account:state.loginom_account,build:state.target.loginom_build,origin,pathname};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode:task=>`(${runPortsOrder.toString()})(page,${JSON.stringify(task)},${portsOrderSurface.toString()})`,
  verifyCode:task=>`async page=>(${runPortsOrder.toString()})(page,${JSON.stringify({...task,verifyOnly:true})},${portsOrderSurface.toString()})`,
  validateReceipt(operation,outcome) {
    if (outcome.status==='SUCCEEDED' && Object.entries(operation.parameters).some(([field,value])=>outcome.output[field]!==value))
      throw Error('The verified port or order state differs from the admitted request');
  },
  uncertainCode:'SCENARIO_PORTS_ORDER_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation_id. If it is pending and offers accept_observed_state, observe the same scenario and recover using the fresh observation_id.',
};

async function runPortsOrder(page,task,surface) {
  const {mode}=task.parameters;
  const inspect=(phase,point)=>page.evaluate(surface,{task,phase,point});
  let held=false, attempted=false, cleanupRequired=false;
  const wait=async phase=>{
    for (;;) {
      if (Date.now()>=task.deadline) throw Error(mode==='set_output_counts' && phase==='verify'
        ?'Studio did not confirm the requested count display on the canvas':'Timed out observing the original scenario');
      const value=await inspect(phase);
      if (value) return value;
      await page.waitForTimeout(60);
    }
  };
  const mutation=async phase=>{
    await wait(phase);
    attempted=true;
    if (!await inspect(phase+'_commit')) throw Error('The Studio confirmation changed before the click');
  };
  const receipt=(status,changed,error=null,output={})=>({
    action_key:'scenario.ports.order', action_revision:'1', operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':changed?'verification':'preconditions',
    status, effect_possible:changed, cleanup_complete:status!=='AMBIGUOUS', error, trace:[],
    output:status==='SUCCEEDED'?{...task.parameters,...output,package_saved:false}:{},
  });
  let failure;
  try {
    if (!task.verifyOnly) {
      const prepared=await inspect('prepare');
      cleanupRequired=true;
      if (!prepared.noop) {
        if (mode==='set_port_label') {
          const {from}=await wait('reveal');
          await page.mouse.click(from.x,from.y,{button:'right'});
          await wait('menu');
          await mutation('prompt');
        } else if (mode==='add_order_link') {
          const {from,to}=await wait('reveal');
          await page.mouse.move(from.x,from.y);
          if (!await inspect('press',from)) throw Error('The Studio diagram is blocked before mouse down');
          held=true;
          await page.mouse.down();
          await page.mouse.move(to.x,to.y,{steps:12});
          if (!await inspect('drop',to)) throw Error('The Studio diagram is blocked before mouse up');
          attempted=true;
          await page.mouse.up();
          held=false;
        } else if (mode==='remove_order_link') {
          await wait('select');
          await wait('remove_button');
          await mutation('confirm');
        } else {
          await mutation('toggle');
        }
      }
    }
  } catch (error) {
    failure=error;
  } finally {
    if (cleanupRequired) {
      try {
        try {
          if (held) {
            await inspect('cancel_drag');
            try { await page.mouse.up(); } finally { await inspect('release_drag'); }
          }
        } finally {
          attempted=(await inspect('restore')).committed;
        }
      } catch (error) {
        failure=error;
        attempted=true;
      }
    }
  }

  if (!failure || attempted) {
    try {
      const proof=await wait('verify');
      return receipt('SUCCEEDED',proof.changed,null,proof.output);
    } catch (error) {
      failure??=error;
    }
  }
  const changed=task.verifyOnly || attempted;
  return receipt(changed?'AMBIGUOUS':'NOT_APPLIED',changed,{
    code:changed?'SCENARIO_PORTS_ORDER_UNCONFIRMED':'SCENARIO_PORTS_ORDER_PREFLIGHT',
    message:String(failure?.message??'The requested state was not confirmed').split('\n',1)[0].slice(0,200),
  });
}

async function portsOrderSurface({task,phase,point}) {
  const p=task.parameters, ref=task.workflowRef, closing=['restore','cancel_drag','release_drag'].includes(phase);
  const prep=globalThis.__loginomDockPreparationV1, bg=globalThis.bg, app=bg?.app;
  const receipt=prep?.receipts?.get(task.sourceOperation), owner=receipt?.stepSession;
  const workflow=receipt?.nodeTargetWorkflowNode??receipt?.stepWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const tab=main?.Items?.Workspace?.getActiveTab(), model=tab?.Controller?.FController;
  const diagram=model?.FDiagram, graph=diagram?.FmxGraph, root=graph?.container, view=graph?.view;
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const [canvas,...otherCanvases]=exact(ref.prefix+';ModelForm;cmpDiagram');
  const [activeTab,...otherTabs]=exact(ref.tab_tid);
  const fail=message=>{throw Error(message);};
  if ((!closing && Date.now()>=task.deadline) || location.origin!==task.origin || location.pathname!==task.pathname
    || app?.Version!==task.build || prep?.document!==document || prep.id!==p.document_id
    || prep.stepActivation || prep.connectionGuard?.get(task.sessionId)?.pending
    || [...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    || receipt?.phase!=='verified' || receipt.workflowId!==ref.workflow_id
    || JSON.parse(receipt.request).session!==task.sessionId || !workflow || tab?.Controller?.Node?.data?.node!==workflow
    || !owner || conn?.Connected!==true || !conn.Session || main.FReconnecting===true
    || owner.connection!==conn || owner.nativeSession!==conn.Session || owner.remote!==conn.FRemoteSession
    || owner.local!==conn.FSession || owner.account!==task.account || conn.UserName!==task.account
    || receipt.packageNode?.ReadOnly!==false || !(model instanceof app.ModelForm) || model.ReadOnly===true
    || !root?.isConnected || canvas!==root || otherCanvases.length || !activeTab?.isConnected
    || activeTab!==receipt.tab || otherTabs.length || !activeTab.classList.contains('x-tab-active'))
    fail('The original writable Studio diagram is unavailable');

  const records=prep.scenarioPortsOrder??=new Map();
  const original=records.get(task.operationId);
  if (phase!=='prepare' && (original?.graph!==graph || original?.view!==view || original?.receipt!==receipt
    || original?.model!==model || original?.signature!==JSON.stringify(p))) fail('The original operation or diagram changed');

  const visible=e=>{
    const box=e?.getBoundingClientRect();
    return !!(e?.isConnected && box.width>0 && box.height>0 && getComputedStyle(e).visibility!=='hidden');
  };
  const modal='.x-window,.bg-dialog,.x-message-box,[role="dialog"],[role="alertdialog"],[aria-modal="true"]';
  const gesture=['reveal','press','drop'].includes(phase) && p.mode==='add_order_link';
  const removing=p.mode==='remove_order_link';
  const blockerSelector=modal+',.bg-mask-message,.x-mask-msg,[data-tid$=";WizrdMCF"]'
    +(gesture || removing?',.x-menu,[role="menu"]':'')
    +(gesture || (removing && !phase.startsWith('confirm') && !closing)?',.x-mask':'');
  const blockers=[...document.querySelectorAll(blockerSelector)].filter(e=>{
    if (!visible(e)) return false;
    const picker=e.closest('[data-tid="OpenDialogForm"]');
    const component=picker && globalThis.Ext?.getCmp?.(picker.id);
    return !(component?.el?.dom===picker && component.hidden===true
      && [...prep.receipts.values()].some(r=>r.openDialogElement===picker && r.openDialog===component));
  });
  const button=(component)=>{
    const dom=component?.el?.dom;
    if (!visible(dom) || component.disabled || dom.matches(':disabled,[aria-disabled="true"],.x-btn-disabled'))
      fail('The Studio control is unavailable');
    return dom;
  };
  const toolbar=name=>{
    const component=model.Items?.[name], dom=button(component);
    if (!dom.closest('[data-tid='+JSON.stringify(ref.prefix+';ModelForm;tlbModel')+']'))
      fail('The Studio toolbar owner changed');
    return component;
  };
  const confirmDialog=()=>{
    const msg=globalThis.Ext?.Msg, messages=exact('msgbox;cnt;cnt;cmp').filter(visible);
    const box=msg?.el?.dom;
    if (messages.length!==1 || !visible(box) || !box.contains(messages[0])
      || messages[0].textContent.trim()!=='Удалить выделенную связь?') return null;
    return msg;
  };
  const promptDialog=()=>{
    const msg=globalThis.Ext?.Msg;
    if (!visible(msg?.el?.dom) || msg.getTitle?.()!=='Редактирование метки порта'
      || msg.msg?.el?.dom?.textContent.trim()!=='Метка:' || !visible(msg.textField?.inputEl?.dom)) return null;
    return msg;
  };
  const ownsDialog=(dialog)=>blockers.every(e=>dialog.el.dom.contains(e) || e.contains(dialog.el.dom)
    || (e===model.FView?.el?.dom && e.matches('.bg-mask-message') && e.contains(root)));

  const handler=graph.connectionHandler;
  const viewport=()=>({scale:view.scale,x:view.translate?.x,y:view.translate?.y,left:root.scrollLeft,top:root.scrollTop});
  const sameView=(expected=original.viewport)=>!expected || Object.entries(viewport()).every(([k,v])=>expected[k]===v);
  const idle=()=>!graph.isMouseDown && !handler?.first && !model.FCreateDraggedNodeStarted
    && !model.FDraggingOverGraph && !model.FDraggedNode && !graph.isEditing?.();
  const restoreViewport=()=>{
    if (sameView()) return;
    if (!idle()) fail('The original viewport could not be restored');
    const {scale,x,y,left,top}=original.viewport;
    if (view.scale!==scale || view.translate.x!==x || view.translate.y!==y) view.scaleAndTranslate(scale,x,y);
    root.scrollLeft=left;
    root.scrollTop=top;
    if (!sameView()) fail('The original viewport could not be restored');
  };
  if (phase==='cancel_drag') {
    const delegation=diagram.FHandlers?.FConnectionHandler?.FDelegationHandler;
    if (handler?.first) {
      if (handler.previous?.cell!==original.from.FCell) fail('The held port changed');
      handler.reset();
      if (handler.first) fail('The held port could not be released');
    }
    graph.isMouseDown=false;
    if (delegation) delegation.FMouseDown=false;
    original.release=event=>{
      if (event.button===0) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    };
    for (const type of ['pointerup','mouseup','click']) window.addEventListener(type,original.release,true);
    return true;
  }
  if (phase==='release_drag') {
    for (const type of ['pointerup','mouseup','click']) window.removeEventListener(type,original.release,true);
    original.release=null;
    return true;
  }
  if (phase==='restore') {
    restoreViewport();
    if (!original.committed) {
      const dialog=original.opened==='prompt'?promptDialog():original.opened==='confirm'?confirmDialog():null;
      if (dialog && ownsDialog(dialog)) dialog.close();
      const menu=model.FPortContextMenu;
      if (original.opened==='menu' && model.FCurrentPortMenu===original.from && visible(menu?.el?.dom)) menu.hide();
      if (original.opened && (blockers.length && !dialog)) fail('An unconfirmed Studio dialog is still open');
    }
    return {committed:original.committed};
  }

  const ownedDialog=phase.startsWith('prompt')?promptDialog():phase.startsWith('confirm')?confirmDialog():null;
  if (blockers.length && (!ownedDialog || !ownsDialog(ownedDialog))) {
    if (phase==='prepare') fail('The scenario is blocked by a Studio window');
    return null;
  }
  if (phase!=='drop' && !idle()) {
    if (phase==='prepare') fail('The Studio diagram is busy');
    return null;
  }
  const nodes=diagram.FNodes?.FCollection, links=diagram.FLinks?.FCollection;
  if (!Array.isArray(nodes) || !Array.isArray(links) || links.length>401) fail('The native graph is unavailable');
  const nodeIds=new Map(nodes.map(node=>[node.FGuid,node]));
  if (nodeIds.has(undefined) || nodeIds.size!==nodes.length) fail('The native node identities are unavailable');
  const node=id=>{
    const value=nodeIds.get(id);
    if (!value || value.FLocked || value.IsRunning?.() || !value.FCell) fail('Use existing unlocked and idle nodes');
    return value;
  };
  const ports=node=>node.FPorts?.flatMap(group=>group.FCollection)??[];
  const drawing=cell=>view.getState(cell)?.shape?.node;
  const portTid=port=>{
    const shape=drawing(port.FCell);
    const tid=shape && root.contains(shape) && shape.getAttribute('data-tid');
    if (tid) return tid;
    const bound=receipt.nodeTargetPortIdentities?.get(port);
    return bound?.graph===graph && bound.node===port.parent && bound.cell===port.FCell
      && bound.guid===port.FGuid && bound.data===port.data?bound.tid:null;
  };
  const cellIs=(port,owner,type)=>port?.parent===owner && port.FCell?.parent===owner.FCell && port.FType===type;
  const orderPort=(owner,type)=>{
    const port=type===1?owner.GetOrderOutputPort?.():owner.GetOrderInputPort?.();
    if (!cellIs(port,owner,type) || port.FSubType!==9 || !port.FGuid || !port.data
      || (type===1?!port.IsSource:!port.IsTarget)) fail('The execution-order port is incompatible or unavailable');
    return port;
  };
  const linkState=link=>[link.FGuid,link.FSourcePort?.parent?.FGuid,link.FTargetPort?.parent?.FGuid,
    link.FSourcePort?.FCell?.id,link.FTargetPort?.FCell?.id];
  const sameLink=(a,b)=>a.every((field,i)=>field===b[i]);
  const orderLink=(link,from,to)=>link.FSourcePort===from && link.FTargetPort===to;
  const countsMode=p.mode==='set_output_counts';
  const toggleName=countsMode?'btnSocketItemCountToggle':'btnExecutionOrder';
  const toggle=countsMode || p.mode==='set_order_ports';
  const graphSame=(before,current)=>before.length===current.length && before.every((row,i)=>sameLink(row,current[i]));
  const occupied=(from,to)=>from.FCell.edges?.length || to.FCell.edges?.length
    || links.some(link=>link.FSourcePort===from || link.FTargetPort===to);
  const snapshot=(ignored=null)=>{
    const state=links.filter(link=>link!==ignored).map(linkState);
    if (state.some(row=>row.some(value=>typeof value!=='string' || !value))
      || new Set(state.map(row=>row[0])).size!==state.length) return null;
    return state.sort((a,b)=>a[0].localeCompare(b[0]));
  };
  const activeCountPorts=()=>nodes.flatMap(ports).filter(port=>port.FType===1
    && [1,3].includes(port.FSubType) && port.FStatus===1 && port.FCell?.visible===true);
  const visibleCountText=port=>{
    const cell=port.Label?.FCell;
    const text=cell && view.getState(cell)?.text?.node;
    return visible(text) && root.contains(text)?text:null;
  };
  const toggleProof=()=>{
    if (toolbar(toggleName).pressed!==p.enabled) return null;
    if (!countsMode) return diagram.IsShowingOrderPorts?.()===p.enabled?{}:null;
    if ((bg.UserStorage.getItem('ShowItemCount')==='true')!==p.enabled) return null;
    const suffix=';PortLabel;Label';
    const labels=[...root.querySelectorAll('[data-tid$="'+suffix+'"]')].filter(visible);
    const active=activeCountPorts();
    if (!p.enabled) return !labels.length && !active.some(visibleCountText)?{counters:[]}:null;
    const counters=[];
    for (const port of active) {
      const native=port.Label?.FCell?.visible===true?visibleCountText(port):null;
      let tid=native?.getAttribute('data-tid');
      if (tid==null) {
        const bound=portTid(port);
        if (!bound) return null;
        tid=bound+suffix;
      }
      if (!tid.endsWith(suffix)) return null;
      const matches=native?[native]:labels.filter(label=>label.getAttribute('data-tid')===tid);
      const text=matches[0]?.textContent.trim();
      if (matches.length!==1 || !/^(?:[0-9]+|[0-9]{1,3}(?:[ \u00a0\u202f][0-9]{3})+)$/.test(text)) return null;
      const count=Number(text.replace(/\s/g,''));
      if (!Number.isSafeInteger(count)) return null;
      counters.push({node_id:port.parent.FGuid,tid,count});
    }
    return counters.length?{counters}:null;
  };

  if (phase==='prepare') {
    if (original) fail('The operation ID has already been attempted');
    const before=snapshot();
    if (!before || links.length>400) fail('The native link inventory is unavailable');
    const state={graph,view,receipt,model,signature:JSON.stringify(p),before,committed:false,noop:false};
    if (toggle) {
      if (countsMode && p.enabled && !activeCountPorts().length)
        fail('Execute a node with a visible table or variable output before enabling counts');
      state.noop=!!toggleProof();
      if (!state.noop && toolbar(toggleName).pressed===p.enabled)
        fail(countsMode?'The requested count display is not verified on the canvas':'The requested toggle is still settling');
    } else if (p.mode==='set_port_label') {
      const owner=node(p.node_id), type=p.port.startsWith('Output_')?1:0;
      await Promise.resolve(owner.GetNodeName?.());
      if (nodes!==diagram.FNodes?.FCollection || !nodes.includes(owner) || !idle()
        || main.Items.Workspace.getActiveTab()!==tab) fail('The native port owner changed');
      const ownerTid=drawing(owner.FCell)?.getAttribute('data-tid');
      const tid=ownerTid+';'+p.port;
      const candidates=ports(owner).filter(port=>cellIs(port,owner,type) && port.FSubType!==10 && port.FGuid && port.data
        && portTid(port)===tid);
      if (!ownerTid?.includes(';Graph;') || candidates.length!==1 || typeof candidates[0].FDisplayName!=='string')
        fail('The observed port does not uniquely belong to the requested node');
      state.from=candidates[0];
      const port=state.from;
      // Studio can redraw the port and its count without TIDs after the label edit.
      (receipt.nodeTargetPortIdentities??=new WeakMap()).set(port,{graph,node:owner,cell:port.FCell,
        guid:port.FGuid,data:port.data,nodeTid:ownerTid,type,subtype:port.FSubType,tid});
      state.label=state.from.FDisplayName;
      state.noop=state.label===p.label;
    } else {
      const source=node(p.source_node_id), target=node(p.target_node_id);
      if (source===target) fail('An execution-order link requires two distinct nodes');
      state.from=orderPort(source,1);
      state.to=orderPort(target,0);
      const matches=links.filter(link=>orderLink(link,state.from,state.to));
      if (p.mode==='add_order_link') {
        if (links.length>=400) fail('The diagram has reached the 400-link limit');
        if (matches.length) fail('This execution-order link already exists');
        if (occupied(state.from,state.to))
          fail('An execution-order port is already occupied');
        const downstream=new Set([p.target_node_id]);
        for (const id of downstream) for (const [,from,to] of before) if (from===id) downstream.add(to);
        if (downstream.has(p.source_node_id)) fail('This execution-order link would create a cycle');
        if (diagram.IsShowingOrderPorts?.()!==true || state.from.FCell.visible!==true || state.to.FCell.visible!==true)
          fail('Show the execution-order ports before adding a link');
      } else {
        if (matches.length!==1 || matches[0].FCell?.source!==state.from.FCell || matches[0].FCell?.target!==state.to.FCell)
          fail('The exact execution-order link is unavailable');
        state.link=matches[0];
        state.linkCell=state.link.FCell;
        state.after=snapshot(state.link);
      }
    }
    for (const role of ['from','to']) if (state[role]) {
      const port=state[role];
      state[role+'Identity']=[port.FGuid,port.FCell,port.data,port.parent];
    }
    if (records.size>=128) records.delete(records.keys().next().value);
    records.set(task.operationId,state);
    return {noop:state.noop};
  }

  const {from,to}=original;
  const validPort=(role,port)=>!port || (nodeIds.get(port.parent?.FGuid)===port.parent
    && port.FCell?.parent===port.parent.FCell
    && sameLink(original[role+'Identity'],[port.FGuid,port.FCell,port.data,port.parent])
    && (to?orderPort(port.parent,role==='from'?1:0)===port:ports(port.parent).includes(port)));
  if (!validPort('from',from) || !validPort('to',to)) fail('The native port identity changed');

  if (phase==='verify') {
    if ((!task.verifyOnly && !sameView()) || (!original.committed && !original.noop)) return null;
    let ignored=null, expected=original.before;
    const output=toggle?toggleProof():{};
    if (!output) return null;
    if (p.mode==='set_port_label' && from.FDisplayName!==p.label) return null;
    if (p.mode==='add_order_link') {
      const matching=links.filter(link=>orderLink(link,from,to));
      if (matching.length!==1 || !matching[0].FGuid || matching[0].FCell?.source!==from.FCell
        || matching[0].FCell?.target!==to.FCell) return null;
      [ignored]=matching;
    }
    if (p.mode==='remove_order_link') {
      if (links.includes(original.link) || graph.getModel().contains(original.linkCell)) return null;
      expected=original.after;
      if (diagram.IsShowingOrderPorts?.()===false
        && [from,to].some(port=>port.FCell.visible===true
          && !links.some(link=>link.FSourcePort===port || link.FTargetPort===port))) return null;
    }
    const current=snapshot(ignored);
    if (!current) return null;
    if (!graphSame(expected,current)) fail('The diagram changed beyond the requested edit');
    if (task.verifyOnly) restoreViewport();
    return {changed:original.committed,output};
  }

  const before=snapshot();
  if (!before || !graphSame(original.before,before)) fail('The link inventory changed before the gesture');
  if (p.mode==='remove_order_link' && (!links.includes(original.link) || original.link.FCell!==original.linkCell
    || original.linkCell.source!==from.FCell || original.linkCell.target!==to.FCell))
    fail('The selected execution-order link changed');
  for (const port of [from,to]) if (port) node(port.parent.FGuid);
  if (p.mode==='set_port_label' && from.FDisplayName!==original.label) fail('The original port label changed');
  const portsToShow=to?[from,to]:[from];
  const hitPort=(port,at)=>{
    const hit=document.elementFromPoint(at.x,at.y);
    if (!hit || !root.contains(hit)) return false;
    const local=globalThis.mxUtils?.convertPoint(root,at.x,at.y);
    if (!local || graph.getCellAt(local.x,local.y)!==port.FCell) return false;
    if (!to) return hit===root || drawing(port.FCell)?.contains(hit);
    // Studio can redraw the hovered port under an mxGraph overlay and remove its TID.
    const svg=view.getDrawPane?.()?.ownerSVGElement;
    if (hit!==root && hit!==svg && (!svg || hit.ownerSVGElement!==svg)
      && !(graph.isMouseDown && handler.selectedIcon?.node?.contains(hit))) return false;
    const bounds=root.getBoundingClientRect(), state=view.getState(port.FCell);
    return at.x>=bounds.left && at.x<bounds.right && at.y>=bounds.top && at.y<bounds.bottom
      && state?.cell===port.FCell && state.width>0 && state.height>0
      && local.x>=state.x && local.x<=state.x+state.width && local.y>=state.y && local.y<=state.y+state.height;
  };
  const position=port=>{
    const box=drawing(port.FCell)?.getBoundingClientRect();
    return box?.width>0 && box.height>0?{x:box.x+box.width/2,y:box.y+box.height/2}:null;
  };
  if (phase==='reveal') {
    original.viewport??=viewport();
    const {scale,x,y,left,top}=original.viewport;
    if (![scale,x,y,left,top].every(Number.isFinite) || scale<=0) fail('The original viewport is unavailable');
    let points=portsToShow.map(position);
    if (!points.every((at,i)=>at && hitPort(portsToShow[i],at))) {
      if (points.some(at=>!at)) {
        graph.scrollCellToVisible(portsToShow[points.findIndex(at=>!at)].FCell);
        points=portsToShow.map(position);
        if (points.some(at=>!at)) fail('The native port drawing is unavailable');
      }
      const bounds=root.getBoundingClientRect();
      const width=Math.min(bounds.right,innerWidth)-Math.max(bounds.left,0)-12;
      const height=Math.min(bounds.bottom,innerHeight)-Math.max(bounds.top,0)-12;
      const extent=axis=>Math.abs(points[0][axis]-points.at(-1)[axis]);
      if ((extent('x')>width || extent('y')>height) && view.scale>0.3855432894295314) {
        view.setScale(0.3855432894295314);
        points=portsToShow.map(position);
        if (points.some(at=>!at)) fail('The zoomed port drawings are unavailable');
      }
      const scroll=(axis,min,max)=>{
        const positions=points.map(at=>at[axis]);
        return Math.min(...positions)<min?Math.min(...positions)-min:Math.max(0,Math.max(...positions)-max);
      };
      root.scrollLeft+=scroll('x',Math.max(bounds.left,0)+6,Math.min(bounds.right,innerWidth)-6);
      root.scrollTop+=scroll('y',Math.max(bounds.top,0)+6,Math.min(bounds.bottom,innerHeight)-6);
      points=portsToShow.map(position);
    }
    if (!points.every((at,i)=>at && hitPort(portsToShow[i],at))) fail('The exact ports are not reachable together');
    if (!to) original.opened='menu';
    else original.gestureViewport=viewport();
    return {from:points[0],to:points[1]};
  }
  if (phase==='press') {
    if (!sameView(original.gestureViewport) || occupied(from,to) || !hitPort(from,point))
      fail('The execution-order ports changed before mouse down');
    return true;
  }
  if (phase==='drop') {
    const delegation=diagram.FHandlers?.FConnectionHandler?.FDelegationHandler;
    if (!graph.isMouseDown || !handler?.first || handler.previous?.cell!==from.FCell || delegation?.FMouseDown!==true
      || handler.error!=null || handler.marker?.validState?.cell!==to.FCell
      || !sameView(original.gestureViewport) || !hitPort(to,point))
      fail('Studio did not validate the exact execution-order target');
    original.committed=true;
    return true;
  }
  if (phase==='menu') {
    const menu=model.FPortContextMenu;
    if (model.FCurrentPortMenu!==from || !visible(menu?.el?.dom)) return null;
    const component=menu.getComponent('mniEditPortDisplayName'), element=button(component);
    const item=component.itemEl?.dom??element;
    if (!menu.el.dom.contains(item)) fail('The port menu owner changed');
    original.opened='prompt';
    item.click();
    return true;
  }
  if (phase.startsWith('prompt')) {
    if (!ownedDialog || original.opened!=='prompt' || model.FCurrentPortMenu!==from) return null;
    const ok=button(ownedDialog.down('#ok'));
    if (!ownedDialog.el.dom.contains(ok)) fail('The label prompt button changed');
    if (phase==='prompt_commit') {
      ownedDialog.textField.setValue(p.label);
      if (ownedDialog.textField.getValue()!==p.label) fail('Studio did not accept the requested label text');
      original.committed=true;
      ok.click();
    }
    return true;
  }
  if (phase==='select') {
    graph.setSelectionCell(original.linkCell);
    return true;
  }
  if (phase==='remove_button') {
    const selection=graph.getSelectionCells();
    if (selection.length!==1 || selection[0]!==original.linkCell) fail('The exact execution-order link was not selected');
    if (model.Items?.btnRemoveSelected?.disabled) return null;
    original.opened='confirm';
    button(toolbar('btnRemoveSelected')).click();
    return true;
  }
  if (phase.startsWith('confirm')) {
    if (!ownedDialog || original.opened!=='confirm') return null;
    const selection=graph.getSelectionCells();
    const yes=button(ownedDialog.down('#yes'));
    if (selection.length!==1 || selection[0]!==original.linkCell || !ownedDialog.el.dom.contains(yes))
      fail('The selected order link or confirmation changed');
    if (phase==='confirm_commit') {
      original.committed=true;
      yes.click();
    }
    return true;
  }
  if (phase.startsWith('toggle')) {
    const control=toolbar(toggleName);
    if (typeof control.pressed!=='boolean' || control.pressed===p.enabled) fail('The toggle changed before the click');
    if (phase==='toggle_commit') {
      original.committed=true;
      button(control).click();
    }
    return true;
  }
  fail('Unknown scenario port operation phase');
}

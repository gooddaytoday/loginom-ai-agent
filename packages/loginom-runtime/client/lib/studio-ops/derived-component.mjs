const key = 'scenario.derived_component';
const id = {type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const text = {type:'string',minLength:1,maxLength:128};
const bool = {type:'boolean'};
const shape = (properties,required=Object.keys(properties)) => ({type:'object',additionalProperties:false,properties,required});
const ids = {type:'array',items:id,maxItems:200,uniqueItems:true};
const removed = {type:'array',items:shape({node_id:id,previous_global_node_id:id}),maxItems:200};
const linkIds = shape({source_node_id:id,source_port_id:id,target_node_id:id,target_port_id:id});
const modes = ['execute','loop','derived'];
const variants = {
  create:shape({kind:{const:'create'},node_id:id,allow_execute:bool,allow_derived:bool}),
  instantiate:shape({kind:{const:'instantiate'},vendor_id:id,mode:{enum:modes}}),
  update:shape({kind:{const:'update'},node_id:id,locally_deleted_node_ids:ids,base_deleted_node_ids:ids,
    locally_deleted_links:{type:'array',items:linkIds,maxItems:400}},['kind','node_id','locally_deleted_node_ids']),
  reset:shape({kind:{const:'reset'},node_id:id,removed_nodes:removed},['kind','node_id']),
  delete_socket:shape({kind:{const:'delete_socket'},node_id:id,direction:{enum:['input','output']},name:text,rank:{type:'integer',minimum:0}},
    ['kind','direction']),
};
const output = shape({document_id:id,workflow_id:id,kind:{enum:Object.keys(variants)},applied:bool,package_saved:{const:false},
  node_id:id,vendor_id:id,mode:{enum:modes},allow_execute:bool,allow_derived:bool,configuration_verified:{const:false},
  restored_nodes:{type:'array',items:shape({node_id:id,global_node_id:id}),maxItems:200}},
['document_id','workflow_id','kind','applied','package_saved']);

export const derivedComponentOp = {
  tool:{name:'dock_derived_component',
    description:'Create a derived component from a submodel, drag an instance from the derived palette, or update/reset an inherited submodel in the active writable scenario. Check inherited socket protection directly on the canvas or inside the derived submodel. Use observed native GUIDs. See references/studio/derived-components.md.',
    inputSchema:shape({operation_id:id,document_id:id,workflow_id:id,change:{oneOf:Object.values(variants)}}),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:false,openWorldHint:false}},
  action:{action_key:key,capability:key,revision:'1',timeout_ms:30_000,output_schema:output},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare({operation_id,...parameters},{studioWorkspace:{metadata,loginomUrl}}) {
    const source=metadata.workspacePreparation, state=source?.state, workflowRef=state?.workflow_ref;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==parameters.document_id
      || workflowRef?.workflow_id!==parameters.workflow_id || metadata.workflowRef?.workflow_id!==parameters.workflow_id
      || state.package_ref?.read_only!==false || !state.loginom_account || state.target?.loginom_build!=='7.4.2')
      throw Error('A matching writable Studio 7.4.2 scenario is required');
    if (parameters.change.kind==='create' && !parameters.change.allow_execute && !parameters.change.allow_derived)
      throw Error('The component must allow at least one target kind');
    const {origin,pathname}=new URL(loginomUrl);
    const checkpoint={sourceOperation:source.operation_id,workflowRef,sessionId:metadata.sessionId,
      account:state.loginom_account,packagePath:state.package_ref.path,build:state.target.loginom_build,origin,pathname};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters}};
  },
  browserCode:task=>`(${run})(page,${JSON.stringify(task)},${inStudio})`,
  verifyCode:task=>`async page=>(${run})(page,${JSON.stringify({...task,verifyOnly:true})},${inStudio})`,
  validateReceipt({parameters},outcome) {
    if (outcome.status!=='SUCCEEDED') return;
    const {change,document_id,workflow_id}=parameters, out=outcome.output;
    if (out.document_id!==document_id || out.workflow_id!==workflow_id || out.kind!==change.kind
      || out.applied!==outcome.effect_possible || ['node_id','vendor_id','mode','allow_execute','allow_derived']
        .some(field=>Object.hasOwn(change,field) && out[field]!==change[field])
      || out.configuration_verified===false && (change.kind!=='update' || !out.applied))
      throw Error('Derived component receipt differs from the admitted request');
  },
  uncertainCode:'DERIVED_COMPONENT_UNCONFIRMED',
  inspectInstruction:'Inspect the original operation, observe the same scenario, then recover with accept_observed_state. Do not retry the edit or save.',
};

async function run(page,task,inStudio) {
  const phase=(name)=>page.evaluate(inStudio,{task,name});
  let timeoutDetail='';
  const wait=async (name,reserve=0)=>{
    let reason='not_ready';
    while (Date.now()+150+reserve<task.deadline) {
      const result=await phase(name);
      if (typeof result==='string') reason=result;
      else if (result) return result;
      await page.waitForTimeout(80);
    }
    timeoutDetail=' Readback timed out in '+name+' ('+reason+').';
    throw Error('DERIVED_READBACK_TIMEOUT');
  };
  const change=task.parameters.change;
  const socketCheck=change.kind==='delete_socket';
  const receipt=(status,effect,clean,output={},code,detail='')=>({status,output,action_key:'scenario.derived_component',action_revision:'1',
    operation_id:task.operationId,phase:status==='SUCCEEDED'?(output.configuration_verified===false?'observed':'verified')
      :effect?'unverified':'preconditions',
    effect_possible:effect,cleanup_complete:clean,trace:[],error:code?{code,message:(({
      DERIVED_SOURCE_UNSUPPORTED:'Studio cannot create a derived component from this node type.',
      DERIVED_SOCKET_PROTECTED:'Studio does not allow inherited sockets to be deleted (IsDerived: true).',
      DERIVED_NODE_LIMIT:'Adding a node would exceed the 200-node scenario limit.',
      DERIVED_NO_FREE_POINT:'No reachable free point was found on the active canvas.',
      DERIVED_SOCKET_NOT_PROVEN:'The requested inherited socket was not uniquely verified in the ports wizard.',
      DERIVED_TARGET_DISABLED:'The component does not allow the requested node kind.',
      DERIVED_ALREADY_EXISTS:'The submodel already has a referring component.',
      DERIVED_BASE_DELETIONS_REQUIRED:'Provide base_deleted_node_ids to distinguish children deleted from the base from local additions.',
      DERIVED_LINK_DELETIONS_REQUIRED:'Provide locally_deleted_links to distinguish local deletions from links added in the base.',
    })[code]??'The original Studio state could not be verified and cleaned up.')+detail}:null});
  let began=task.verifyOnly===true;
  try {
    if (!task.verifyOnly) {
      const ready=socketCheck ? await phase('begin') : await wait('begin');
      if (ready.refusal) return receipt('NOT_APPLIED',false,true,{},ready.refusal,ready.detail);
      began=true;
      if (change.kind==='instantiate') {
        const {from,to}=await wait('drag');
        const modifier={loop:'Shift',derived:'Control'}[change.mode];
        if (modifier) await page.keyboard.down(modifier);
        try {
          await page.mouse.move(from.x,from.y);
          await page.mouse.down();
          try {
            await phase('startDrag');
            // Ext can start the drag on the first move and enter its drop target on the next.
            await page.mouse.move(to.x-4,to.y);
            await page.mouse.move(to.x,to.y);
          } finally {
            await page.mouse.up();
          }
        } finally {
          if (modifier) await page.keyboard.up(modifier);
        }
      } else {
        await (socketCheck ? phase('command') : wait('command'));
        if (change.kind==='create') await wait('apply');
      }
    }
    const proof=task.verifyOnly && socketCheck
      ? {applied:false,...(change.node_id===undefined?{}:{node_id:change.node_id})}
      : await wait('proof',socketCheck?5_000:0);
    const restored=await wait('restore');
    if (socketCheck && restored.effect===true) return receipt('AMBIGUOUS',true,false,{},'DERIVED_GRAPH_CHANGED');
    if (proof.refusal && !task.verifyOnly) return receipt('NOT_APPLIED',false,true,{},proof.refusal);
    return receipt('SUCCEEDED',proof.applied,true,{document_id:task.parameters.document_id,workflow_id:task.parameters.workflow_id,
      kind:change.kind,package_saved:false,...proof});
  } catch (error) {
    const detail=timeoutDetail;
    let clean=!began, effect=began && !socketCheck;
    if (began) {
      try {
        const state=socketCheck ? await wait('cleanup') : await phase('cleanup');
        clean=state?.restored===true;
        effect=socketCheck ? state?.effect===true : state?.effect!==false;
      } catch {
        clean=false;
      }
    }
    const code=String(error?.message).match(/\bDERIVED_[A-Z_]+\b/)?.[0]??'DERIVED_COMPONENT_UNCONFIRMED';
    return receipt(!effect && clean && !task.verifyOnly?'NOT_APPLIED':'AMBIGUOUS',effect,clean,{},code,detail||timeoutDetail);
  }
}

async function inStudio({task,name}) {
  const {parameters:{document_id,change},workflowRef:ref}=task;
  const {bg,Ext,mx}=globalThis, app=bg?.app;
  const prep=globalThis.__loginomDockPreparationV1, source=prep?.receipts?.get(task.sourceOperation), owner=source?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const controller=main?.Items?.Workspace?.getActiveTab()?.Controller, tree=controller?.Node?.data?.node, model=controller?.FController;
  const exact=tid=>[...document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']')];
  const visible=e=>e?.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
    && e.checkVisibility?.({checkVisibilityCSS:true})!==false && getComputedStyle(e).visibility!=='hidden';
  const [tab,...otherTabs]=exact(ref.tab_tid);
  const pkg=source?.packageNode, file=pkg?.PackageFileName;
  const path=typeof file==='string' && file ? '/'+file.replaceAll('\\','/').replace(/^\/+/, '') : null;
  const assertOwner=()=>{
    if (Date.now()>=task.deadline || location.origin!==task.origin || location.pathname!==task.pathname
      || prep?.document!==document || prep.id!==document_id || app?.Version!==task.build || !owner
      || prep.stepActivation || prep.connectionGuard?.get(task.sessionId)?.pending
      || [...prep.receipts.values()].some(r=>r.restore?.pending || r.restore?.replaced)
      || source.phase!=='verified' || source.workflowId!==ref.workflow_id || JSON.parse(source.request).session!==task.sessionId
      || conn.Connected!==true || !conn.Session || owner.connection!==conn || owner.nativeSession!==conn.Session
      || owner.remote!==conn.FRemoteSession || owner.local!==conn.FSession || main.FReconnecting===true
      || owner.account!==task.account || conn.UserName!==task.account || pkg?.ReadOnly!==false
      || path!==task.packagePath || path!==source.boundPackagePath
      || !tab || otherTabs.length || tab!==source.tab || !tab.classList.contains('x-tab-active')
      || main.Items.Workspace.getActiveTab()?.Controller!==controller || controller.FController!==model)
      throw Error('DERIVED_WORKFLOW_CHANGED');
  };
  assertOwner();

  const prefix=ref.prefix+';ModelForm;', diagram=model?.FDiagram, graph=diagram?.FmxGraph, canvas=graph?.container;
  const sameGraph=()=>tree===(source.nodeTargetWorkflowNode??source.stepWorkflowNode) && model instanceof app.ModelForm
    && controller.Node?.data?.node===tree && model.FDiagram===diagram && diagram?.FmxGraph===graph
    && visible(canvas) && exact(prefix+'cmpDiagram').includes(canvas);
  const dialogs=()=>[...document.querySelectorAll('.x-window,[role="dialog"],[role="alertdialog"]')].filter(e=>{
    if (!visible(e) || e.closest?.('.x-dd-drag-proxy,.x-tip')) return false;
    const rootId=e.closest?.('.x-window')?.id;
    return (!e.id || Ext.getCmp(e.id)?.hidden!==true) && (!rootId || Ext.getCmp(rootId)?.hidden!==true);
  });
  // ModelFormLock silently drops these commands while ModelFormQueue is busy.
  const modelFormQueueBusy=()=>{
    const scope=typeof model.GetUserFormView==='function' ? model.GetUserFormView() : (model.View??model.FView);
    const ownSymbol=(object,name)=>object && Object.getOwnPropertySymbols(object).find(key=>key.description===name);
    const queues=scope?.[ownSymbol(scope,'LockQueues')];
    const queue=queues?.[ownSymbol(queues,'ModelFormQueue')];
    return queue?.IsEmpty===false || Boolean(queue?.FLast);
  };
  // Studio can retain FDraggedNode after a completed drop.
  const busy=()=>graph.isMouseDown || graph.model.updateLevel>0 || graph.cellEditor?.editingCell
    || model.FSynchronizeCount>0 || model.FCreateDraggedNodeStarted || model.FDraggingOverGraph || modelFormQueueBusy();
  const InheritanceLink=mx.link?.InheritanceLink;
  const nativeType=value=>value && Object.getPrototypeOf(value)?.constructor?.name;
  // Studio draws ancestry with ports that have no parent node GUID.
  const isInheritanceLink=link=>typeof InheritanceLink==='function' ? link instanceof InheritanceLink
    : nativeType(link)==='InheritanceLink' && nativeType(link.FSourcePort)==='InheritancePort'
      && nativeType(link.FTargetPort)==='InheritancePort';
  const inventory=()=>{
    const nodes=diagram.FNodes?.FCollection, links=diagram.FLinks?.FCollection;
    if (!Array.isArray(nodes) || !Array.isArray(links) || nodes.length>200 || links.length>400
      || nodes.some(n=>typeof n.FGuid!=='string') || new Set(nodes.map(n=>n.FGuid)).size!==nodes.length)
      throw Error('DERIVED_GRAPH_UNAVAILABLE');
    const linkState=links.filter(link=>!isInheritanceLink(link)).map(link=>{
      const from=link?.FSourcePort, to=link?.FTargetPort;
      return [link?.FGuid,from?.parent?.FGuid,from?.FGuid,to?.parent?.FGuid,to?.FGuid];
    });
    if (linkState.some(link=>link.some(id=>typeof id!=='string' || !id))
      || new Set(linkState.map(([id])=>id)).size!==linkState.length) throw Error('DERIVED_GRAPH_UNAVAILABLE');
    return {nodes,links:linkState.sort((a,b)=>a[0].localeCompare(b[0]))};
  };
  const normalized=value=>String(value??'').replace(/^\{|\}$/g,'').toLowerCase();
  const valid=value=>typeof value==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
  const vendorGuid=async item=>item ? normalized(await item.VendorGuid) : '';
  const pickVendor=guid=>{
    const candidates=[];
    panel.getStore().getRoot()?.cascadeBy(record=>{
      if (model.IsDerivedVendorTreeNode(record) && normalized(record.data.vendorGuid)===normalized(guid)) candidates.push(record);
    });
    if (candidates.length!==1) throw Error('DERIVED_PALETTE_ITEM_UNAVAILABLE');
    return candidates[0];
  };
  const target=bg.TBGDerivedModelComponentTarget, flags=globalThis.SetOf;
  const allows=(mask,kind)=>flags.in(kind==='derived'?target.ctDerivedNode:target.ctExecNode,mask);

  const operations=prep.derivedComponents??=new Map();
  let entry=operations.get(task.operationId);
  const wizardTid=ref.prefix+';WizrdMCF';
  const wizardRoots=()=>exact(wizardTid).filter(visible);
  if (change.kind==='delete_socket') {
    const gridTid=wizardTid+';GenericModelComponentWizard;grdModelPorts';
    const notProven={refusal:'DERIVED_SOCKET_NOT_PROVEN'};
    const identify=records=>{
      const socketType=change.direction==='input'?0:1;
      const matches=records.filter(record=>!bg.ext?.fakegrouping?.IsFakeRecord(record)).map(record=>record.data)
        .filter(socket=>socket?.SocketType===socketType
          && (change.name===undefined || socket.Name===change.name || socket.DisplayName===change.name)
          && (change.rank===undefined || socket.Rank===change.rank)
          && (change.name!==undefined || change.rank!==undefined || socket.IsDerived===true));
      return matches.length===1 && matches[0].IsDerived===true?{refusal:'DERIVED_SOCKET_PROTECTED'}:notProven;
    };
    const [root,...otherRoots]=wizardRoots();
    const [gridEl,...otherGrids]=exact(gridTid).filter(visible);
    const wizardTree=app.WizardTreeNode && tree instanceof app.WizardTreeNode?tree.ParentNode:null;
    const workflow=source.nodeTargetWorkflowNode??source.stepWorkflowNode;
    const wizardRoot=root && !otherRoots.length && wizardTree && model?.FView?.el?.dom===root ? root:null;
    const read=()=>{
      if (!gridEl || otherGrids.length || !wizardRoot?.contains(gridEl)) return;
      const grid=Ext.getCmp(gridEl.id);
      if (!grid) return;
      const wizard=model.FWizardItems?.FItems?.find(i=>i.FWizard?.Items?.grdModelPorts===grid)?.FWizard;
      const store=wizard?.FSocketStore;
      if (store && !store.isLoading?.() && store.isLoaded?.()!==false) return identify(store.getRange());
    };
    const snapshot=({nodes,links})=>JSON.stringify([nodes.map(node=>{
      const g=node.FCell?.geometry;
      const ports=node.FPorts?.flatMap(group=>group.FCollection.map(port=>[port.FGuid,port.FType,port.FSubType]));
      return [node.FGuid,node.FLabel?.FRawValue,g?.x,g?.y,g?.width,g?.height,ports];
    }),links]);

    if (name==='begin') {
      if (root || gridEl) {
        const requested=change.node_id===undefined || wizardTree?.FGuid===change.node_id && wizardTree.ParentNode===workflow;
        return requested?read()??notProven:notProven;
      }
      if (!sameGraph() || busy() || dialogs().length || entry) return notProven;
      const original=inventory();
      const target=original.nodes.find(node=>node.FGuid===change.node_id);
      const enclosing=tree.ParentNode?.ParentNode;
      const inside=change.node_id===undefined;
      const node=inside
        ? app.ModelGenericNodeTreeNode && enclosing instanceof app.ModelGenericNodeTreeNode
          && enclosing.FModelNode
        : target instanceof mx.node.GenericInheritedNode && target.GetData();
      if (!node || (inside && !(await globalThis.safeCast(await node.Vendor,bg.IBGDerivedModelComponentVendor)))) return notProven;
      const {Node:record,MapNode:ownerTree}=await controller.NodeMapping(node);
      const wizardType=app.MapTreeNodeType.Wizard;
      if (record?.data?.node!==ownerTree || ownerTree?.FModelNode!==node
        || (inside?ownerTree!==enclosing:ownerTree.ParentNode!==tree || ownerTree.FGuid!==change.node_id)
        || ownerTree.GetNodesByNodeType(wizardType).some(wizard=>wizard.WizardForm)) return notProven;
      assertOwner();
      if (!sameGraph() || busy() || dialogs().length || wizardRoots().length) return notProven;
      operations.set(task.operationId,{source,controller,model,graph,tree,node,change,ownerTree,record,wizardType,
        before:snapshot(original),selection:[...graph.getSelectionCells()],x:canvas.scrollLeft,y:canvas.scrollTop});
      return {ready:true};
    }
    if (!entry || entry.source!==source || entry.controller!==controller
      || JSON.stringify(entry.change)!==JSON.stringify(change)) throw Error('DERIVED_CHECKPOINT_UNAVAILABLE');
    const onCanvas=()=>sameGraph() && entry.model===model && entry.graph===graph && entry.tree===tree;
    const ownedWizard=wizardRoot && model.FModelNode===entry.node && wizardTree===entry.ownerTree
      && wizardTree.FModelNode===entry.node;
    if (name==='command') {
      const status=await entry.node.Status;
      const {mnsActive,mnsVendorMalfunction}=bg.TBGModelNodeStatus;
      // The native setup route can offer deactivation or refresh a malfunctioning vendor.
      if (status===undefined || status===mnsActive || status===mnsVendorMalfunction || await entry.node.Locked===true)
        return notProven;
      // Opening the wizard can apply pending base configuration changes.
      if (await entry.node.VendorModified!==false) return notProven;
      assertOwner();
      if (entry.opened || !onCanvas() || busy() || wizardRoots().length || dialogs().length
        || entry.record.data?.node!==entry.ownerTree || entry.ownerTree.FModelNode!==entry.node
        || entry.ownerTree.GetNodesByNodeType(entry.wizardType).some(wizard=>wizard.WizardForm)
        || snapshot(inventory())!==entry.before)
        throw Error('DERIVED_GRAPH_CHANGED');
      entry.opened=true;
      entry.openPending=true;
      // SetNode is the same tab route as Settings and preserves the prior workflow for Close.
      Promise.resolve().then(()=>controller.SetNode(entry.record,entry.wizardType))
        .catch(()=>{}).finally(()=>{entry.openPending=false;});
      return true;
    }
    if (entry.openPending) return 'ports_open_pending';
    const blockers=dialogs().filter(dialog=>!wizardRoot || dialog!==wizardRoot && !dialog.contains(wizardRoot));
    if (name==='proof') {
      if (ownedWizard && !blockers.length) return read()??'ports_loading';
      if (onCanvas() && !root && !gridEl && !blockers.length && !busy()) return notProven;
      return 'ports_wizard_unverified';
    }
    if (name==='restore' || name==='cleanup') {
      if (onCanvas() && !root && !gridEl && !blockers.length && !busy()) {
        if (snapshot(inventory())!==entry.before) return {restored:false,effect:true};
        const selected=graph.getSelectionCells();
        if (selected.length!==entry.selection.length || selected.some((cell,i)=>cell!==entry.selection[i]))
          graph.setSelectionCells(entry.selection.filter(cell=>graph.model.contains(cell)));
        canvas.scrollLeft=entry.x;
        canvas.scrollTop=entry.y;
        const restored=graph.getSelectionCells();
        return restored.length===entry.selection.length && restored.every((cell,i)=>cell===entry.selection[i])
          && Math.abs(canvas.scrollLeft-entry.x)<=2 && Math.abs(canvas.scrollTop-entry.y)<=2
          ? {restored:true,effect:false}:'ports_view_changed';
      }
      if (!entry.opened || !ownedWizard) return 'ports_wizard_unverified';
      if (!entry.closeSent && !blockers.length) {
        const [button,...others]=exact(wizardTid+';btnClose').filter(el=>visible(el) && wizardRoot.contains(el));
        const cmp=button && Ext.getCmp(button.id);
        if (!cmp || cmp.el?.dom!==button || cmp.disabled || others.length) return 'ports_close_unavailable';
        entry.closeSent=true;
        entry.messageConfig=Ext.Msg?.cfg;
        button.click();
      } else if (entry.closeSent && !entry.confirmSent && blockers.length) {
        const [message,...otherMessages]=exact('msgbox;cnt;cnt;cmp').filter(visible);
        const dialog=message?.closest('.x-window');
        const [yes,...otherButtons]=exact('msgbox;tlb;yes').filter(visible);
        const box=Ext.Msg;
        if (!dialog || blockers.some(window=>window!==dialog && !dialog.contains(window))
          || !blockers.includes(dialog) || otherMessages.length || otherButtons.length || !yes || !dialog.contains(yes)
          || !box || Ext.getCmp(dialog.id)!==box || box.el?.dom!==dialog || box.cfg===entry.messageConfig
          || typeof box.cfg?.fn!=='function' || message.textContent.trim()!=='Вы действительно хотите закрыть мастер настройки?')
          return 'ports_close_dialog_unverified';
        entry.confirmSent=true;
        yes.click();
      }
      return 'ports_close_pending';
    }
    throw Error('DERIVED_CHECKPOINT_UNAVAILABLE');
  }

  if (!sameGraph()) throw Error('DERIVED_WORKFLOW_CHANGED');
  const native=model.Items, panel=native.pnlDerivedVendors, accordion=native.pnlVendorsAccordeon;
  const panelSection=native.pnlDerivedVendorsContainer;

  // The graph uses the model's component engine to open the generic model's Workflow.
  const nested=async component=>{
    const engine=await globalThis.safeCast(await component?.Engine,bg.IBGModelGenericComponentEngine);
    const unit=await engine?.Model;
    const workflow=await unit?.WorkFlow;
    if (!workflow) throw Error('DERIVED_SUBMODEL_UNAVAILABLE');
    return workflow;
  };
  const nativeSnapshot=async component=>{
    const flow=await nested(component);
    const [nodes,serviceNodes,links,serviceLinks]=await Promise.all([flow.Nodes,flow.ServiceNodes,flow.Links,flow.ServiceLinks]);
    const counts=await Promise.all([nodes,serviceNodes,links,serviceLinks].map(list=>list?.Count));
    if (!counts.every(n=>Number.isSafeInteger(n) && n>=0) || counts[0]+counts[1]>200 || counts[2]+counts[3]>400)
      throw Error('DERIVED_SUBMODEL_LIMIT');
    const items=list=>Array.from({length:list.Count},(_,i)=>list.Items(i));
    const nodeFields=n=>[n.Guid,n.GlobalNodeID,n.DisplayName];
    const portFields=p=>[p.Guid,bg.select(p.Parent,c=>[bg.select(c.ParentNode,n=>[n.Guid])])];
    const linkFields=l=>[bg.select(l.SourcePort,portFields),bg.select(l.TargetPort,portFields)];
    let result;
    (await bg.selectAsync(flow,w=>[
      bg.selectAll(w.Nodes,nodeFields),bg.selectAll(w.ServiceNodes,nodeFields),
      bg.selectAll(w.Links,linkFields),bg.selectAll(w.ServiceLinks,linkFields),
    ]))(w=>{
      const list=[...items(w.Nodes),...items(w.ServiceNodes)]
        .map(n=>({id:normalized(n.Guid),global:normalized(n.GlobalNodeID),label:n.DisplayName}));
      const endpoint=p=>[normalized(p?.Parent?.ParentNode?.Guid),normalized(p?.Guid)];
      const edges=[...items(w.Links),...items(w.ServiceLinks)].map(link=>[...endpoint(link.SourcePort),...endpoint(link.TargetPort)]);
      if (list.length>200 || edges.length>400 || list.some(n=>!valid(n.id)||!valid(n.global)||typeof n.label!=='string')
        || new Set(list.map(n=>n.id)).size!==list.length || new Set(list.map(n=>n.global)).size!==list.length
        || edges.some(edge=>edge.some(value=>!valid(value))))
        throw Error('DERIVED_SUBMODEL_UNAVAILABLE');
      result={nodes:list.map(n=>[n.id,n]),edges:edges.map(edge=>JSON.stringify(edge)).sort()};
    });
    return {nodes:new Map(result.nodes),edges:result.edges};
  };

  if (name==='begin') {
    if (modelFormQueueBusy()) return 'model_form_queue_busy';
    if (entry || busy() || dialogs().length || wizardRoots().length || model.ReadOnly===true) throw Error('DERIVED_GRAPH_BUSY');
    const before=inventory();
    const found=before.nodes.find(n=>n.FGuid===change.node_id), node=found?.GetData();
    const ids=before.nodes.map(n=>n.FGuid);
    let readback, record;
    if (change.kind==='create') {
      if (!(found instanceof mx.node.GenericNode)) return {refusal:'DERIVED_SOURCE_UNSUPPORTED'};
      if (await model.FModelUnit.FindReferringVendor(node)) return {refusal:'DERIVED_ALREADY_EXISTS'};
    } else if (change.kind==='instantiate') {
      if (ids.length>=200) return {refusal:'DERIVED_NODE_LIMIT'};
      record=pickVendor(change.vendor_id);
      const vendor=await globalThis.safeCast(record.data.vendor,bg.IBGDerivedModelComponentVendor);
      if (!vendor || !allows(await vendor.Targets,change.mode)) return {refusal:'DERIVED_TARGET_DISABLED'};
    } else {
      if (!(found instanceof mx.node.GenericInheritedNode)) return {refusal:'DERIVED_SOURCE_UNSUPPORTED'};
      if (change.kind==='update' && !(await node.VendorModified)) return {refusal:'DERIVED_CONFIGURATION_CURRENT'};
      const vendor=await globalThis.safeCast(await node.Vendor,bg.IBGDerivedModelComponentVendor);
      if (!vendor) return {refusal:'DERIVED_VENDOR_UNAVAILABLE'};
      const base=await vendor.BaseComponent;
      const instance=await nativeSnapshot(await node.Component), expected=await nativeSnapshot(base);
      const deleted=change.kind==='update'?change.locally_deleted_node_ids.map(normalized):[];
      const baseDeleted=new Set((change.base_deleted_node_ids??[]).map(normalized));
      const deletedLinks=new Set((change.locally_deleted_links??[]).map(link=>JSON.stringify([
        link.source_node_id,link.source_port_id,link.target_node_id,link.target_port_id,
      ].map(normalized))));
      if (change.kind==='update') {
        // Current native snapshots have no history to distinguish the two origins of each difference.
        if (change.base_deleted_node_ids===undefined) {
          const candidate=[...instance.nodes.keys()].find(id=>!expected.nodes.has(id));
          if (candidate) return {refusal:'DERIVED_BASE_DELETIONS_REQUIRED',detail:' Example child GUID: '+candidate+'.'};
        }
        if (change.locally_deleted_links===undefined) {
          const candidate=expected.edges.find(edge=>{
            const [from,,to]=JSON.parse(edge);
            return instance.nodes.has(from) && instance.nodes.has(to) && !instance.edges.includes(edge);
          });
          if (candidate) return {refusal:'DERIVED_LINK_DELETIONS_REQUIRED',detail:' Example link (source node, source port, target node, target port): '+candidate+'.'};
        }
      }
      const removed=change.removed_nodes??[];
      const missing=id=>expected.nodes.has(id) && !instance.nodes.has(id);
      if (deleted.some(id=>!missing(id)) || removed.some(n=>!missing(normalized(n.node_id)))
        || [...baseDeleted].some(id=>!instance.nodes.has(id) || expected.nodes.has(id))
        || [...deletedLinks].some(edge=>{
          const [from,,to]=JSON.parse(edge);
          return !expected.edges.includes(edge) || instance.edges.includes(edge)
            || !instance.nodes.has(from) || !instance.nodes.has(to);
        })
        || new Set(removed.map(n=>normalized(n.node_id))).size!==removed.length) throw Error('DERIVED_BASELINE_CHANGED');
      readback={base,expected,instance,deleted,baseDeleted,deletedLinks,removed,global:normalized(await node.GlobalNodeID)};
      if (!valid(readback.global)) throw Error('DERIVED_NODE_ID_UNAVAILABLE');
    }
    assertOwner();
    if (modelFormQueueBusy()) return 'model_form_queue_busy';
    const current=inventory();
    if (busy() || dialogs().length || current.nodes.length!==ids.length || current.nodes.some((n,i)=>n!==before.nodes[i])
      || JSON.stringify(current.links)!==JSON.stringify(before.links)) throw Error('DERIVED_GRAPH_CHANGED');
    entry={source,model,graph,found,node,readback,record,ids,links:before.links,change,
      selection:graph.getSelectionCells(),x:canvas.scrollLeft,y:canvas.scrollTop,
      effect:false};
    operations.set(task.operationId,entry);
    return {ready:true};
  }
  if (!entry || entry.source!==source || entry.model!==model || entry.graph!==graph
    || JSON.stringify(entry.change)!==JSON.stringify(change)) throw Error('DERIVED_CHECKPOINT_UNAVAILABLE');

  const formTid=prefix+'ConfigureDerivedVendorForm';
  const form=()=>{
    const roots=exact(formTid).filter(visible);
    if (roots.length!==1 || dialogs().some(root=>root!==roots[0]&&!root.contains(roots[0])&&!roots[0].contains(root))) return null;
    const cmp=Ext.getCmp(roots[0].id);
    return cmp?.el.dom===roots[0] && cmp.itemId==='frmConfigureDerivedVendorForm' ? cmp : null;
  };
  const ownedForm=async()=>{
    const dialog=form(), guid=normalized(dialog?.down('#edtGUID')?.getValue());
    if (!valid(guid) || !entry.commandDone) return null;
    const item=await model.FModelUnit.FindReferringVendor(entry.node);
    const itemGuid=await vendorGuid(item);
    assertOwner();
    return itemGuid===guid && form()===dialog ? {dialog,guid} : null;
  };
  const rejectDialog=()=>{
    if (change.kind!=='create' || !entry.commandStarted || entry.applySent) return false;
    const msg=exact('msgbox;cnt;cnt;cmp').filter(visible);
    if (msg.length!==1 || !/^Создание производного компонента по данному узлу невозможно[.!]?$/.test(msg[0].textContent.trim())) return false;
    const dialog=msg[0].closest('.x-window'), buttons=exact('msgbox;tlb;ok').filter(visible);
    if (buttons.length!==1 || !dialog?.contains(buttons[0])) return false;
    buttons[0].click();
    entry.refusal='DERIVED_SOURCE_UNSUPPORTED';
    return true;
  };
  const cancelForm=async()=>{
    if (change.kind!=='create' || !entry.commandStarted || entry.applySent || entry.cancelSent || entry.commandPending) return;
    const owned=await ownedForm();
    const button=owned?.dialog.down('#btnCancel');
    const target=button?.el?.dom;
    if (!button?.disabled && visible(target)) {
      entry.cancelSent=true;
      target.click();
    }
  };

  const readbackBlocker=()=>{
    if (busy()) return 'busy';
    if (dialogs().length || wizardRoots().length) return 'dialog_open';
    if (entry.commandPending) return 'command_pending';
  };
  const restore=()=>{
    const blocker=readbackBlocker();
    if (blocker) return blocker;
    const selection=entry.selection.filter(cell=>graph.model.contains(cell));
    graph.setSelectionCells(selection);
    if (entry.palette) {
      const view=entry.palette;
      try {
        const selection=panel.getSelectionModel?.();
        const records=view.selection.filter(record=>record.getTreeStore?.()===panel.getStore());
        selection?.deselectAll?.();
        selection?.select?.(records);
      } catch {
        // Ext can replace the selected records while rebuilding the palette.
      }
      for (const parent of view.collapsed) if (parent.isExpanded()) parent.collapse(false);
      try {
        if (view.position) view.scroll?.scrollTo?.(view.position.x,view.position.y);
      } catch {
        // The original scroller can be detached after a palette refresh.
      }
      if (view.activeSection?.collapsed) view.activeSection.expand(false);
      else if (!view.activeSection && view.section && !panelSection.collapsed) panelSection.collapse(null,false);
      if (view.accordion && !accordion.collapsed) accordion.collapse(null,false);
    }
    const left=Math.max(0,Math.min(entry.x,canvas.scrollWidth-canvas.clientWidth));
    const top=Math.max(0,Math.min(entry.y,canvas.scrollHeight-canvas.clientHeight));
    canvas.scrollLeft=left;
    canvas.scrollTop=top;
    const restored=graph.getSelectionCells();
    if (restored.length!==selection.length || !restored.every(cell=>selection.includes(cell))) return 'restore_selection';
    return Math.abs(canvas.scrollLeft-left)<=2 && Math.abs(canvas.scrollTop-top)<=2
      ? {restored:true,effect:entry.effect} : 'restore_scroll';
  };
  if (name==='restore') return restore();
  if (name==='cleanup') {
    // A timeout before selecting the node leaves the view untouched.
    if (change.kind!=='instantiate' && !entry.commandSelectionStarted) return {restored:true,effect:false};
    rejectDialog();
    await cancelForm();
    return restore();
  }

  if (name==='command') {
    if (busy()) return 'busy';
    if (entry.commandStarted || dialogs().length || wizardRoots().length || !inventory().nodes.includes(entry.found))
      throw Error('DERIVED_GRAPH_CHANGED');
    if (!entry.commandSelectionStarted) {
      entry.commandSelectionStarted=true;
      diagram.SelectItems([entry.found],[]);
      if (busy()) return 'busy';
    }
    if (model.GetOneSelectedNode(false)!==entry.found) throw Error('DERIVED_NODE_SELECTION_CHANGED');
    const component=change.kind==='create'?native.btnDeriveModelNode:model.FNodeContextMenu.getComponent(
      change.kind==='update'?'mniUpdateConfiguration':'mniResetConfiguration');
    const method={create:'OnDeriveModelNode',update:'OnUpdateConfiguration',reset:'OnResetConfiguration'}[change.kind];
    if (component?.handler!==app.ModelForm.prototype[method] || component.scope!==model
      || change.kind==='create' && component.disabled) throw Error('DERIVED_CONTROL_UNAVAILABLE');
    entry.commandStarted=true;
    entry.effect=true;
    entry.commandPending=true;
    // Keep completion in the page even if the caller loses the browser reply.
    let observing=false;
    try {
      const command=component.handler.call(model,component);
      if (!command || typeof command.then!=='function') {
        entry.effect=false;
        throw Error('DERIVED_COMMAND_REFUSED');
      }
      Promise.resolve(command).then(()=>{entry.commandDone=true;},error=>{
        if (change.kind==='create' && /Создание производного компонента по данному узлу невозможно/.test(String(error?.message??error)))
          entry.refusal='DERIVED_SOURCE_UNSUPPORTED';
      }).finally(()=>{entry.commandPending=false;});
      observing=true;
    } finally {
      if (!observing) entry.commandPending=false;
    }
    return true;
  }
  if (name==='apply') {
    rejectDialog();
    if (entry.refusal) return true;
    const owned=await ownedForm();
    if (!owned || entry.commandPending) return null;
    const {dialog,guid}=owned;
    const exec=dialog.down('#chbAllowExecNode'), derived=dialog.down('#chbAllowDerivedNode'), button=dialog.down('#btnApply');
    if (!exec || !derived || !button || button.disabled || entry.applySent) return null;
    exec.setValue(change.allow_execute);
    derived.setValue(change.allow_derived);
    const target=button.el?.dom;
    if (exec.getValue()!==change.allow_execute || derived.getValue()!==change.allow_derived
      || form()!==dialog || dialog.down('#btnApply')!==button || button.disabled || !visible(target)) return null;
    entry.vendorId=guid;
    entry.applySent=true;
    target.click();
    return true;
  }
  if (name==='startDrag') {
    if (!entry.dragReady || entry.effect) throw Error('DERIVED_PALETTE_ITEM_UNAVAILABLE');
    entry.effect=true;
    return true;
  }
  if (name==='drag') {
    if (entry.effect || busy() || dialogs().length || pickVendor(change.vendor_id)!==entry.record)
      throw Error('DERIVED_PALETTE_ITEM_UNAVAILABLE');
    const view=panel.getView();
    if (!entry.palette) {
      const scroll=view.getScrollable(), collapsed=[];
      for (let parent=entry.record.parentNode;parent;parent=parent.parentNode) if (!parent.isExpanded()) collapsed.push(parent);
      const activeSection=[native.pnlVendorsContainer,panelSection,native.pnlConnectionsContainer].find(p=>p && !p.collapsed);
      entry.palette={scroll,position:scroll?.getPosition(),collapsed,selection:panel.getSelection(),activeSection,
        section:panelSection.collapsed,accordion:accordion.collapsed};
      if (accordion.collapsed) accordion.expand(false);
      if (panelSection.collapsed) panelSection.expand(false);
      panel.ensureVisible(entry.record,{animate:false});
      return null;
    }
    const row=view.getNode(entry.record);
    if (!visible(row)) return null;
    const box=row.getBoundingClientRect(), from={x:box.x+box.width/2,y:box.y+box.height/2};
    if (!row.contains(document.elementFromPoint(from.x,from.y)) || view.getRecord(row)!==entry.record) return null;
    const {nodes,links}=inventory();
    if (nodes.length>=200) throw Error('DERIVED_NODE_LIMIT');
    if (nodes.length!==entry.ids.length || nodes.some(n=>!entry.ids.includes(n.FGuid))
      || JSON.stringify(links)!==JSON.stringify(entry.links)) throw Error('DERIVED_GRAPH_CHANGED');
    const area=canvas.getBoundingClientRect(), footprints=[...nodes,...diagram.FAnnotation.FCollection].map(n=>graph.view.getState(n.FCell));
    const {scale,translate}=graph.view;
    if (footprints.some(box=>!box) || !Number.isFinite(scale) || scale<=0
      || ![translate?.x,translate?.y,canvas.scrollLeft,canvas.scrollTop].every(Number.isFinite))
      throw Error('DERIVED_GRAPH_UNAVAILABLE');
    const zoom=Math.max(1,scale);
    const autolinkWidth=192*zoom, autolinkHeight=135*zoom;
    // Prefer extra clearance, with a final pass outside node bodies and Studio's right-side autolink zone.
    for (const [horizontal,vertical] of [[240,240],[200,135],[0,0]]) {
      const clearanceX=horizontal*zoom, clearanceY=vertical*zoom;
      for (let y=Math.max(0,area.top)+64;y<Math.min(area.bottom,innerHeight)-85;y+=32) {
        for (let x=Math.max(0,area.left)+80;x<Math.min(area.right,innerWidth)-120;x+=40) {
          const hit=document.elementFromPoint(x,y), localX=x-area.left+canvas.scrollLeft, localY=y-area.top+canvas.scrollTop;
          const modelX=localX/scale-translate.x, modelY=localY/scale-translate.y;
          if (modelX<64 || modelX>10000 || modelY<64 || modelY>10000 || !canvas.contains(hit) || hit.closest('[data-tid*=";Graph;"]') || graph.getCellAt(localX,localY)
            || footprints.some((b,i)=>{
              const right=b.x+b.width, bottom=b.y+b.height;
              const withinClearance=localX>=b.x-clearanceX && localX<=right+clearanceX
                && localY>=b.y-clearanceY && localY<=bottom+clearanceY;
              const inAutolinkZone=i<nodes.length && localX>=right && localX<=right+autolinkWidth
                && localY>=b.y-autolinkHeight && localY<=bottom+autolinkHeight;
              return withinClearance || inAutolinkZone;
            })) continue;
          entry.dragReady=true;
          return {from,to:{x,y}};
        }
      }
    }
    throw Error('DERIVED_NO_FREE_POINT');
  }
  if (name!=='proof') throw Error('DERIVED_PHASE_UNAVAILABLE');
  rejectDialog();
  if (task.verifyOnly) await cancelForm();
  const blocker=readbackBlocker();
  if (blocker) return blocker;
  if (change.kind==='create') {
    const item=await model.FModelUnit.FindReferringVendor(entry.node);
    assertOwner();
    if ((entry.refusal || entry.cancelSent) && !item) return task.verifyOnly
      ? {applied:false,node_id:change.node_id,allow_execute:change.allow_execute,allow_derived:change.allow_derived}
      : {refusal:entry.refusal};
    if (!entry.applySent) return 'apply_unconfirmed';
    if (await vendorGuid(item)!==entry.vendorId) return 'vendor_mismatch';
    const vendor=await globalThis.safeCast(await item.Vendor,bg.IBGDerivedModelComponentVendor), mask=await vendor?.Targets;
    assertOwner();
    if (mask==null || allows(mask,'execute')!==change.allow_execute || allows(mask,'derived')!==change.allow_derived)
      return 'vendor_flags_mismatch';
    return {applied:true,node_id:change.node_id,vendor_id:entry.vendorId,allow_execute:change.allow_execute,allow_derived:change.allow_derived};
  }
  const {nodes,links}=inventory();
  if (change.kind==='instantiate') {
    const added=nodes.filter(n=>!entry.ids.includes(n.FGuid));
    if (!entry.effect) return 'drag_unconfirmed';
    if (added.length!==1 || nodes.length!==entry.ids.length+1) return 'added_count';
    const [instance]=added;
    const types=mx.node;
    const type={execute:types.ExecuteNode,loop:types.LoopNode,derived:types.GenericInheritedNode}[change.mode];
    if (!(instance instanceof type) || change.mode==='execute' && (instance instanceof types.LoopNode
      || instance instanceof types.GenericInheritedNode)) return 'type_mismatch';
    if (change.mode==='derived') {
      const vendor=await instance.GetData()?.Vendor;
      const linked=vendor && await model.FModelUnit.GetReferringVendorItem(vendor);
      if (await vendorGuid(linked)!==normalized(change.vendor_id)) return 'vendor_mismatch';
    }
    assertOwner();
    const originalLinks=new Set(entry.links.map(([id])=>id));
    const preserved=links.filter(([id])=>originalLinks.has(id));
    const nodeId=instance.FGuid;
    // Studio may autolink the dropped node. Existing user links must still match.
    if (JSON.stringify(preserved)!==JSON.stringify(entry.links) || links.some(([id,from,,to])=>!originalLinks.has(id)
      && !(from===nodeId && entry.ids.includes(to) || to===nodeId && entry.ids.includes(from)))) return 'links_changed';
    return {applied:true,node_id:nodeId,vendor_id:change.vendor_id,mode:change.mode};
  }

  const found=nodes.find(n=>n.FGuid===change.node_id), node=found?.GetData();
  const {base,expected,instance,deleted,baseDeleted,deletedLinks,removed,global}=entry.readback;
  if (!entry.commandDone || !node || normalized(await node.GlobalNodeID)!==global || await node.VendorModified!==false)
    return 'configuration_unconfirmed';
  const currentBase=await nativeSnapshot(base), actual=await nativeSnapshot(await node.Component);
  assertOwner();
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const sameSnapshot=(a,b)=>same([...a.nodes].sort(),[...b.nodes].sort()) && same(a.edges,b.edges);
  const resetting=change.kind==='reset';
  const verifyConfiguration=()=>{
    if (!sameSnapshot(expected,currentBase)) return null;
    const previousGlobals=new Set([...instance.nodes.values()].map(n=>n.global));
    const restored_nodes=[];
    for (const [id,n] of expected.nodes) {
      const current=actual.nodes.get(id), previous=instance.nodes.get(id);
      if (deleted.includes(id)) {
        if (current) return null;
        continue;
      }
      if (!current || current.label!==n.label || previous && !resetting && current.global!==previous.global) return null;
      if (resetting && !previous) {
        const prior=removed.find(r=>normalized(r.node_id)===id);
        if (previousGlobals.has(current.global) || current.global===n.global
          || current.global===normalized(prior?.previous_global_node_id)) return null;
        restored_nodes.push({node_id:id,global_node_id:current.global});
      }
    }
    for (const [id,n] of actual.nodes) if (!expected.nodes.has(id)
      && (resetting || baseDeleted.has(id) || !same(n,instance.nodes.get(id)))) return null;
    if (!resetting && [...instance.nodes.keys()].some(id=>!expected.nodes.has(id) && !baseDeleted.has(id) && !actual.nodes.has(id))) return null;
    const expectedEdges=expected.edges.filter(edge=>{
      const [from,,to]=JSON.parse(edge);
      return !deleted.includes(from) && !deleted.includes(to) && !deletedLinks.has(edge);
    });
    if (resetting ? !same(actual.edges,expectedEdges) : expectedEdges.some(edge=>!actual.edges.includes(edge))
      || actual.edges.some(edge=>deletedLinks.has(edge))) return null;
    return {applied:true,node_id:change.node_id,...(resetting?{restored_nodes}:{})};
  };
  const verified=verifyConfiguration();
  if (verified || !task.verifyOnly || task.verifyNoOp || resetting || !entry.effect) return verified??'configuration_mismatch';

  const observed=await nativeSnapshot(await node.Component);
  if (normalized(await node.GlobalNodeID)!==global || await node.VendorModified!==false) return 'configuration_unconfirmed';
  assertOwner();
  const current=inventory();
  const recoveryBlocker=readbackBlocker();
  if (recoveryBlocker) return recoveryBlocker;
  if (found.GetData()!==node || !current.nodes.includes(found)
    || !same(current.nodes.map(n=>n.FGuid).sort(),[...entry.ids].sort()) || !same(current.links,entry.links)
    || !sameSnapshot(actual,observed)) return 'configuration_changed';
  return {applied:true,node_id:change.node_id,configuration_verified:false};
}

import {isDeepStrictEqual} from 'node:util';

const id = {type:'string', pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const identity = {document_id:id, workflow_id:id, node_id:id};
const modifiers = {private:['mvPrivate','rdoPrivate'], protected:['mvProtected','rdoPrivateEx'], internal:['mvInternal','rdoInternal']};
const modifier = {enum:Object.keys(modifiers)};
const wizards = {execute:'ExecNodeComponentWizard', reference:'ReferenceNodeComponentWizard'};
const kind = {enum:['visibility',...Object.keys(wizards)]};
const target_path = {type:'array', minItems:1, maxItems:24, items:{type:'string',minLength:1,maxLength:240}};
const portCount = {type:'integer', minimum:0};
const shape = (properties, required=Object.keys(properties)) => ({type:'object', additionalProperties:false, properties, required});
const actionKey = 'scenario.submodel.access';

export const submodelAccessOp = {
  tool:{
    name:'dock_submodel_access',
    description:'Change a local access modifier or configure an existing Execute Node or Reference Node in the prepared scenario. For kind=visibility use modifier=private, protected or internal. Public and published belong to SCN-48. For kind=execute or reference, give target_path as the exact sequence of row labels in the respective wizard tree, excluding the hidden root. Does not execute nodes or save the package. Inspect the original operation if uncertain.',
    inputSchema:shape({operation_id:id,...identity,kind,modifier,target_path},['operation_id',...Object.keys(identity),'kind']),
    annotations:{readOnlyHint:false, destructiveHint:false, idempotentHint:true, openWorldHint:false},
  },
  action:{action_key:actionKey, revision:'1', capability:actionKey, timeout_ms:30_000,
    output_schema:shape({...identity,kind,modifier,target_path,ports:shape({inputs:portCount,outputs:portCount}),
      package_saved:{const:false}},[...Object.keys(identity),'kind','package_saved'])},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace}) {
    if (request.kind==='visibility' ? !request.modifier || request.target_path!==undefined
      : request.modifier!==undefined || !request.target_path?.every(label=>label.trim()===label && !/[\x00-\x1f]/.test(label)))
      throw Error('Use modifier for visibility, or an exact target_path for execute or reference.');
    const {metadata,loginomUrl}=studioWorkspace;
    const source=metadata.workspacePreparation;
    const state=source?.state;
    if (!metadata.workspaceReady || state?.status!=='READY' || state.document_id!==request.document_id
      || state.workflow_ref?.workflow_id!==request.workflow_id || metadata.workflowRef?.workflow_id!==request.workflow_id
      || state.package_ref?.read_only!==false || !state.loginom_account)
      throw Error('Use the active writable scenario and identities from dock_prepare.');
    const {operation_id,...parameters}=request;
    const {origin,pathname}=new URL(loginomUrl);
    const checkpoint={sourceOperation:source.operation_id, sessionId:metadata.sessionId, account:state.loginom_account,
      origin, pathname, build:state.target.loginom_build, workflowRef:state.workflow_ref};
    return {parameters,checkpoint,browserTask:{...checkpoint,parameters,actionKey,modifiers,wizards}};
  },
  browserCode:task=>`(${runSubmodelAccess.toString()})(page,${JSON.stringify(task)},${accessStep.toString()})`,
  verifyCode(task) {
    return `async page=>${this.browserCode({...task,verifyOnly:true})}`;
  },
  validateReceipt({parameters},outcome) {
    if (outcome.status==='SUCCEEDED') {
      const {package_saved,ports,...actual}=outcome.output;
      if (!isDeepStrictEqual(actual,parameters) || (parameters.kind==='visibility')!==(ports===undefined)
        || (parameters.kind==='reference' && ports.inputs!==0)) throw Error('Submodel access receipt differs from the request');
    }
  },
  uncertainCode:'SUBMODEL_ACCESS_UNCONFIRMED',
  inspectInstruction:'Inspect the operation, observe the original scenario tab and use accept_observed_state to verify the result.',
};

async function runSubmodelAccess(page,task,accessStep) {
  let opened=task.verifyOnly, changed=false, ports, stage, pickReason, refusal;
  const visibility=task.parameters.kind==='visibility';
  const inspect=(step,deadline=task.deadline)=>{
    stage=step;
    return page.evaluate(accessStep,{task,step,deadline});
  };
  const preflightDeadline=task.deadline-2000;
  const timeoutMessage='Studio did not confirm the requested state or cleanup in time.';
  const wait=async (step,deadline=task.deadline)=>{
    while (Date.now()<deadline) {
      const result=await inspect(step,deadline);
      if (result?.pending) pickReason=result.pending;
      else if (result) return result;
      await page.waitForTimeout(80);
    }
    throw Error(timeoutMessage);
  };
  const receipt=(status,error=null,cleanupComplete=status!=='AMBIGUOUS')=>({
    status, action_key:task.actionKey, action_revision:'1', operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':opened?'verification':'preconditions',
    effect_possible:status==='AMBIGUOUS' || status==='SUCCEEDED' && changed,
    cleanup_complete:cleanupComplete, error, trace:[],
    output:status==='SUCCEEDED'?{...task.parameters,...(ports?{ports}:{}),package_saved:false}:{},
  });
  try {
    if (!task.verifyOnly) {
      const start=await inspect('start');
      if (start.noChange) return receipt('SUCCEEDED');
      let point;
      try {
        point=await wait('point',preflightDeadline);
      } catch (error) {
        try {
          await wait('restore');
        } catch (restoreError) {
          return receipt('AMBIGUOUS',{code:'SUBMODEL_ACCESS_UNCONFIRMED',message:String(restoreError.message).slice(0,240)});
        }
        return receipt('NOT_APPLIED',{code:'SUBMODEL_ACCESS_PREFLIGHT',message:String(error.message).slice(0,240)});
      }
      opened=true;
      stage='menu';
      await page.mouse.click(point.x,point.y,{button:'right'});
      await wait('menu',preflightDeadline);
      if (visibility) {
        await wait('visibility',preflightDeadline);
      } else {
        const picked=await wait('pick',preflightDeadline);
        const advance=typeof picked==='object' && picked!==null && picked.error
          ?picked:await wait('apply',preflightDeadline);
        if (advance.error) {
          refusal=advance.error;
          throw Error('Studio refused the wizard target.');
        }
        if (advance.next) await wait('done');
      }
    } else {
      await wait('dismiss');
    }
    await wait('restore',visibility?task.deadline-1000:task.deadline);
    if (await inspect('declined')) {
      opened=false;
      return receipt('NOT_APPLIED',{code:'SUBMODEL_ACCESS_PREFLIGHT',message:'The node setup dialog was closed without changes.'});
    }
    const proof=await wait('proof');
    changed=proof.changed;
    ports=proof.ports;
    return receipt('SUCCEEDED');
  } catch (error) {
    const failedStep=stage;
    const timedOut=error?.message===timeoutMessage;
    const pickTag=timedOut?pickReason??'pick_wizard_missing':
      String(error?.message??'').match(/\[(pick_(?:session_binding|workflow_binding|unexpected_dialog|wizard_root|wizard_owner|wizard_replaced|wizard_binding|tree_filtered|target_changed|control_unavailable))\]/)?.[1]
      ?? 'pick_native_read_failed';
    const message=(refusal?.message??((timedOut?timeoutMessage+' Step '+failedStep+'.':
      'Studio submodel access failed at the '+failedStep+' step.')+(failedStep==='pick'?' '+pickTag+'.':''))).slice(0,240);
    let cleanupComplete=!opened;
    if (opened && !task.verifyOnly) {
      try {
        const wizardSelection=!visibility && ['menu','pick','apply'].includes(failedStep);
        // The browser call has 5 seconds of transport headroom beyond the action deadline.
        const deadline=wizardSelection?Math.min(Date.now()+5000,task.deadline+4000):task.deadline;
        const affected=await inspect('affected',deadline);
        if (!affected || visibility || failedStep==='pick' || refusal) {
          await wait('dismiss',deadline);
          await wait('restore',deadline);
          cleanupComplete=true;
          if (!affected) opened=false;
        }
      } catch {
        // Keep the operation pending when dismissal or viewport cleanup is unconfirmed.
      }
    }
    return receipt(opened?'AMBIGUOUS':'NOT_APPLIED',{code:opened?'SUBMODEL_ACCESS_UNCONFIRMED':refusal?.code??'SUBMODEL_ACCESS_PREFLIGHT',
      message},cleanupComplete);
  }
}

async function accessStep({task,step,deadline}) {
  const b=globalThis.bg, app=b?.app, prep=globalThis.__loginomDockPreparationV1, ref=task.workflowRef;
  const source=prep?.receipts?.get(task.sourceOperation), owner=source?.stepSession;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(), controller=card?.Controller, model=controller?.FController;
  const visible=e=>e?.isConnected && e.checkVisibility({checkVisibilityCSS:true}) && e.getBoundingClientRect().width>0;
  const find=selector=>[...document.querySelectorAll(selector)].filter(visible);
  const byTid=tid=>find('[data-tid='+JSON.stringify(tid)+']');
  const one=xs=>xs.length===1?xs[0]:null;
  const require=(condition,message,pickTag)=>{
    if (!condition) throw Error(step==='pick' && pickTag?'['+pickTag+']':message);
  };
  const tab=one(byTid(ref.tab_tid));
  require(Date.now()<deadline && location.origin===task.origin && location.pathname===task.pathname
    && app?.Version===task.build && prep?.document===document && prep.id===task.parameters.document_id
    && !prep.stepActivation && !prep.connectionGuard?.get(task.sessionId)?.pending
    && ![...prep.receipts.values()].some(entry=>entry.restore?.pending || entry.restore?.replaced)
    && source?.phase==='verified' && source.workflowId===ref.workflow_id && JSON.parse(source.request).session===task.sessionId
    && owner && conn?.Connected===true && conn.Session && !main.FReconnecting
    && owner.connection===conn && owner.nativeSession===conn.Session && owner.local===conn.FSession
    && owner.remote===conn.FRemoteSession && owner.account===task.account && conn.UserName===task.account
    && source.packageNode?.ReadOnly===false && tab && tab===source.tab && tab.classList.contains('x-tab-active'),
    'The original writable Studio session or tab changed.','pick_session_binding');

  const records=prep.submodelAccessReceipts??=new Map();
  let record=records.get(task.operationId);
  const workflow=source.nodeTargetWorkflowNode??source.stepWorkflowNode;
  let ancestor=controller?.Node?.data?.node;
  const trail=[];
  for (let depth=0;ancestor && depth<32;depth++,ancestor=ancestor.ParentNode) trail.push(ancestor);
  require(workflow && trail.includes(workflow) && trail.includes(source.packageNode), 'The native workflow changed.','pick_workflow_binding');
  const {kind,modifier,target_path}=task.parameters;
  const mod=task.modifiers[modifier];
  const desired=mod && b.TBGMemberVisibility?.[mod[0]];
  if (mod) require(Number.isInteger(desired), 'Studio has no matching local access modifier.');
  const diagram=model?.FDiagram, graph=diagram?.FmxGraph;
  const canvas=one(byTid(ref.prefix+';ModelForm;cmpDiagram'));
  const component=e=>e && globalThis.Ext?.getCmp(e.id);
  const sameProxy=(a,c)=>a===c || a!=null && c!=null && b.ObjectEqualsCached?.(a,c)===true;
  const wizardTid=ref.prefix+';WizrdMCF';
  const wizardRoots=byTid(wizardTid);
  require(wizardRoots.length<2, 'The open wizard could not be identified.','pick_wizard_root');
  const [wizardRoot]=wizardRoots;
  const ownedWizard=wizardRoot && !mod && record?.source===source && record.openRequested
    && model?.constructor?.name==='WizardModelComponentForm' && model.FView?.el?.dom===wizardRoot;
  const dialogSelector='[role="dialog"],.x-window,.bg-dialog,.x-message-box';
  const dialogs=find(dialogSelector).filter(e=>{
    const picker=e.closest('[data-tid="OpenDialogForm"]');
    const native=component(picker);
    return !(picker && native?.el?.dom===picker && native.hidden===true
      && [...prep.receipts.values()].some(entry=>entry.openDialogElement===picker && entry.openDialog===native));
  });
  const menus=byTid('mn');
  const popup=mod && record?.openRequested && one(dialogs.filter(e=>{
    const native=component(e), dialog=native?.Controller;
    return native?.el?.dom===e && dialog?.Items?.RadioGroup && sameProxy(dialog.FNode,record.nodeData)
      && (/(?:^|;)(?:frm)?SelectVisibilityForm$/.test(e.getAttribute('data-tid')??'')
        || dialog.constructor?.name==='SelectVisibilityForm');
  }));
  const buttonIn=(dialog,tid)=>one(byTid(tid).filter(e=>dialog.contains(e)));
  const closePrompt=record?.closeRequested && one(dialogs.filter(e=>
    e.innerText?.replace(/\s+/g,' ').includes('Вы действительно хотите закрыть мастер настройки?')
    && buttonIn(e,'msgbox;tlb;yes')?.innerText?.trim()==='Да'));
  const deactivationPrompt=!mod && record?.openRequested && one(dialogs.filter(e=>{
    const text=(e.innerText??'').replace(/\s+/g,' ').trim();
    return text.includes('Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел?')
      && buttonIn(e,'msgbox;tlb;yes')?.innerText?.trim()==='Да'
      && buttonIn(e,'msgbox;tlb;cancel')?.innerText?.trim()==='Нет';
  }));
  require(dialogs.every(e=>e===popup || e===closePrompt || e===deactivationPrompt || ownedWizard && e===wizardRoot),
    step==='point'?'The native node shape is obscured.':'An unrelated Studio dialog is open.','pick_unexpected_dialog');

  const enabled=e=>visible(e) && !e.closest(':disabled,[aria-disabled="true"],.x-item-disabled,.x-btn-disabled');
  const click=e=>{
    require(enabled(e),
      'The bound Studio control is unavailable.','pick_control_unavailable');
    e.click();
    return true;
  };
  const view=()=>[graph.view.scale,graph.view.translate.x,graph.view.translate.y,canvas.scrollLeft,canvas.scrollTop];
  const sameView=expected=>view().every((value,i)=>value===expected[i]);
  if (step==='affected') return record?.modified===true || record?.deactivationConfirmed===true;
  if (step==='declined') return record?.deactivationDeclined===true && record.modified!==true;
  if (deactivationPrompt) {
    if (!record.deactivationConfirmed && !record.modified && !record.deactivationDeclined) {
      if (step==='pick') {
        const yes=buttonIn(deactivationPrompt,'msgbox;tlb;yes');
        if (enabled(yes)) {
          record.deactivationConfirmed=true;
          click(yes);
        }
      } else if (step==='dismiss') {
        const cancel=buttonIn(deactivationPrompt,'msgbox;tlb;cancel');
        if (enabled(cancel)) {
          record.deactivationDeclined=true;
          click(cancel);
        }
      }
    }
    return null;
  }

  const masked=()=>find('.bg-mask-message,.x-mask-msg').length>0;
  const pickPending=reason=>step==='pick'?{pending:reason}:null;
  if (wizardRoot) {
    require(ownedWizard, 'The open wizard does not belong to this operation.','pick_wizard_owner');
    require(!record.wizard || record.wizard===model && record.wizardRoot===wizardRoot, 'The original node wizard was replaced.','pick_wizard_replaced');
    record.wizard=model;
    record.wizardRoot=wizardRoot;
  }
  if (step==='dismiss' && closePrompt) {
    const yes=buttonIn(closePrompt,'msgbox;tlb;yes');
    if (!record.closeConfirmed && enabled(yes)) {
      record.closeConfirmed=true;
      click(yes);
    }
    return null;
  }
  if (wizardRoot) {
    const button=name=>one(byTid(wizardTid+';'+name).filter(e=>wizardRoot.contains(e)));
    if (step==='dismiss') {
      if (!record.closeRequested && enabled(button('btnClose'))) {
        record.closeRequested=true;
        click(button('btnClose'));
      }
      return null;
    }
    // Applying changes additionally requires the native node proxies to agree.
    require(sameProxy(model.FModelNode,record.nodeData)
      && trail.some(n=>n.FGuid===task.parameters.node_id && sameProxy(n.FModelNode,record.nodeData)),
      'The open wizard is not bound to the requested native node.','pick_wizard_binding');
    if (masked() || closePrompt) return pickPending('pick_tree_loading');
    const wizard=one(model.FWizardItems?.FItems?.map(item=>item.FWizard)
      .filter(w=>w?.constructor?.name===task.wizards[kind])??[]);
    if (step==='done') {
      if (wizard && !visible(wizard.Items.pnlNodesTree?.el?.dom)) {
        const done=button('btnDone');
        if (enabled(done)) return click(done);
      }
      return null;
    }
    if (step!=='pick' && step!=='apply') return null;
    if (!wizard) return {error:{code:'SUBMODEL_WIZARD_TYPE_MISMATCH',message:'The node does not have the requested configuration wizard. Step pick. pick_wizard_type.'}};
    const pane=one(byTid(wizardTid+';'+task.wizards[kind]+';pnlNodesTree').filter(e=>wizardRoot.contains(e)));
    if (!pane) return pickPending('pick_tree_loading');
    const panel=component(pane)??wizard.Items?.pnlNodesTree;
    const isTree=cmp=>typeof cmp?.getStore==='function' && typeof cmp.getView==='function';
    const grid=panel?.el?.dom===pane && (isTree(panel)?panel:
      one((panel.query?.('treepanel')??[]).filter(cmp=>isTree(cmp) && visible(cmp.el?.dom) && pane.contains(cmp.el.dom))));
    if (!grid) return pickPending('pick_tree_binding');
    const store=grid.getStore(), root=store?.getRoot?.();
    if (!root || store.isLoading?.()
      || wizard.FTreeViewPrepared===false && !root.childNodes?.length) return pickPending('pick_tree_loading');
    // Studio 7.4.2 reports a filtered store even with its two empty search filters.
    const filters=store.getFilters?.()?.items;
    const filtered=Array.isArray(filters) && filters.length ? filters.some(filter=>{
      if ((filter?.getDisabled?.() ?? filter?._disabled)===true) return false;
      const property=filter?.getProperty?.() ?? filter?._property;
      const name=property || filter?.getId?.() || filter?._id;
      const value=filter?.getValue?.() ?? filter?._value;
      return (name!=='text' && name!=='description') || (value!=null && value!=='');
    }) : store.isFiltered?.();
    const searchEntered=[...wizardRoot.querySelectorAll('input')].some(input=>
      (input.type==='text' || input.type==='search') && visible(input) && input.value.trim().length>0);
    require(!filtered && !searchEntered, 'Clear the wizard tree filter before configuring the node.','pick_tree_filtered');
    const children=row=>Array.isArray(row.childNodes)?row.childNodes:[];
    const wrapper=one(children(root));
    let row=wrapper && (wrapper.data?.hidden===true || wrapper.data?.root===true
      || sameProxy(wrapper.data?.node,source.packageNode)) ? wrapper : root;
    for (const label of target_path) {
      if (row.isLoading?.()) return pickPending('pick_tree_loading');
      const loaded=row.isLoaded?.();
      const rows=children(row);
      if (row.isExpanded?.()===false && (loaded===false || rows.length)) {
        if (typeof grid.expandNode==='function') grid.expandNode(row);
        else row.expand?.(false);
        return pickPending('pick_tree_loading');
      }
      if (loaded===false) return pickPending('pick_tree_loading');
      const matches=rows.filter(child=>[child?.data?.text,child?.data?.DisplayName]
        .some(value=>typeof value==='string' && value.trim()===label));
      if (matches.length!==1) return {error:{
        code:matches.length?'SUBMODEL_TARGET_AMBIGUOUS':'SUBMODEL_TARGET_NOT_VISIBLE',
        message:matches.length?'The path names more than one row in the wizard tree. Step pick. pick_target_ambiguous.':kind==='execute'
          ? 'Target absent from ExecNodeComponentWizard. A parent-module node needs an available derived component. Step pick. pick_target_not_visible.'
          : 'Target absent from ReferenceNodeComponentWizard. Check the path and access of the target and enclosing submodels. Step pick. pick_target_not_visible.',
      }};
      [row]=matches;
    }
    const vendor=kind==='execute'?row.data.vendor:null;
    const target=kind==='execute'?vendor??row.data.target:row.data.modelNode;
    if (!target || typeof row.data.checked!=='boolean') return {error:{code:'SUBMODEL_TARGET_NOT_SELECTABLE',
      message:'The exact wizard row exists but is not a selectable target. Step pick. pick_target_not_selectable.'}};
    if (step==='pick') {
      const view=grid.getView(), rowDom=view.getNode(row);
      if (!rowDom) {
        grid.ensureVisible(row,{select:false,focus:false});
        return pickPending('pick_row_pending');
      }
      if (!grid.el.dom.contains(rowDom) || view.getRecord(rowDom)!==row) return pickPending('pick_row_binding');
      const tagged=[...rowDom.querySelectorAll('[data-tid$=";TreeCheckbox"]')].filter(visible);
      const checkbox=one(tagged.length?tagged:[...rowDom.querySelectorAll('.x-tree-checkbox')].filter(visible));
      if (!enabled(checkbox)) return pickPending('pick_checkbox_missing');
      if (record.checkboxClicked) require(sameProxy(target,record.target), 'The selected target changed.','pick_target_changed');
      record.target=target;
      record.vendor=Boolean(vendor);
      if (row.data.checked) return true;
      if (!record.checkboxClicked) {
        record.checkboxClicked=true;
        click(checkbox);
      }
      return pickPending('pick_checked_not_updated');
    }
    require(sameProxy(target,record.target), 'The selected target changed.');
    const checked=grid.getChecked();
    if (checked.length!==1 || checked[0]!==row || row.data.checked!==true) return null;
    const next=button('btnNext'), done=button('btnDone');
    const control=enabled(next)?next:done;
    if (!enabled(control)) return null;
    record.modified=true;
    click(control);
    return {next:control===next};
  }

  if (step==='pick' || step==='apply' || step==='done') return pickPending('pick_wizard_missing');
  if (step==='dismiss' && !mod && record?.openRequested && !record.wizard && !record.deactivationDeclined) {
    // A setup click can open the wizard after its evaluation has already failed.
    record.dismissAfter??=Date.now()+1000;
    if (Date.now()<record.dismissAfter) return null;
  }

  if (!(model instanceof app.ModelForm) || !canvas || canvas!==graph?.container) {
    if (record && !mod) return null;
    throw Error('The native graph is unavailable.');
  }
  const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(ref.prefix+';cnrNaviMode;b.s_')+']')];
  const originalNavigation=crumbs.length===ref.navigation_path.length && ref.navigation_path.every((item,i)=>
    crumbs[i].getAttribute('data-tid')===item.tid && crumbs[i].textContent.trim()===item.label);
  const node=one(diagram.FNodes.FCollection.filter(n=>n.FGuid===task.parameters.node_id));
  const editable=node?.data && !node.FLocked && !node.FRunning && !graph.cellEditor?.editingCell;
  if (!mod && record?.openRequested && (step==='dismiss' || step==='restore') && (!originalNavigation || !editable)) return null;
  require(originalNavigation, 'The scenario navigation changed.');
  require(editable, 'The requested editable node is unavailable.');
  if (step==='start') {
    require(!record && !dialogs.length && !menus.length
      && !find('.bg-mask-message,.x-mask-msg,[data-tid$=";WizrdMCF"]').length, 'The graph is blocked.');
    const current=mod?await node.data.Visibility:undefined;
    if (mod) require(Number.isInteger(current), 'The native access modifier could not be read.');
    record={source,nodeData:node.data,viewport:view(),modified:false};
    records.set(task.operationId,record);
    return {noChange:Boolean(mod) && current===desired};
  }
  require(record?.source===source && sameProxy(record.nodeData,node.data), 'The original node could not be rebound.');

  if (step==='point') {
    require(!dialogs.length && !menus.length && !masked(), 'The native node shape is obscured.');
    const body=graph.view.getState(node.FCell)?.shape?.node;
    require(visible(body) && canvas.contains(body), 'The native node shape is unavailable.');
    const clearSelection=()=>{
      if (typeof graph.clearSelection==='function') graph.clearSelection();
      else diagram.SelectItems([],[]);
      return null;
    };
    if (graph.getSelectionCells().includes(node.FCell)) return clearSelection();
    const controls=node.FControls;
    const controlsValid=controls?.parent===node && controls.FCell?.parent===node.FCell;
    const controlsEl=controlsValid ? graph.view.getState(controls.FCell)?.shape?.node : null;
    const blockedHit=dialogSelector+',.x-menu,.bg-mask-message,.x-mask,.x-mask-msg';
    const controlHit='[data-tid$=";NodesControls"],'
      +'[data-tid$=";Launch"],[data-tid$=";Setting"],[data-tid$=";GenericEnterLabel"]';
    const box=body.getBoundingClientRect(), bounds=canvas.getBoundingClientRect();
    const left=Math.max(0,bounds.left), right=Math.min(innerWidth,bounds.right);
    const top=Math.max(0,bounds.top), bottom=Math.min(innerHeight,bounds.bottom);
    for (const [dx,dy] of [[.5,.5],[.25,.5],[.75,.5],[.5,.25],[.5,.75]]) {
      const x=box.left+box.width*dx, y=box.top+box.height*dy;
      if (!(x>left && x<right && y>top && y<bottom)) continue;
      const hit=document.elementFromPoint(x,y);
      if (!hit || !canvas.contains(hit) || hit.closest(blockedHit)) continue;
      const cellAt=body.ownerSVGElement && hit.ownerSVGElement===body.ownerSVGElement
        ? graph.getCellAt(x-bounds.left+canvas.scrollLeft,y-bounds.top+canvas.scrollTop) : null;
      if (controlsEl?.contains(hit) || controlsValid && cellAt===controls.FCell) return clearSelection();
      if (!hit.closest(controlHit) && (body.contains(hit) || cellAt===node.FCell)) return {x,y};
    }
    const x=(box.left+box.right)/2, y=(box.top+box.bottom)/2;
    const outsideX=x<=left || x>=right, outsideY=y<=top || y>=bottom;
    if (outsideX || outsideY) {
      const {scrollLeft,scrollTop}=canvas;
      if (outsideX) canvas.scrollLeft=scrollLeft+x-(left+right)/2;
      if (outsideY) canvas.scrollTop=scrollTop+y-(top+bottom)/2;
      require((!outsideX || canvas.scrollLeft!==scrollLeft) && (!outsideY || canvas.scrollTop!==scrollTop),
        'The native node shape is outside the scrollable canvas.');
      return null;
    }
    throw Error('The native node shape is obscured.');
  }
  if (step==='menu') {
    if (!menus.length) return null;
    const menu=one(menus);
    require(!popup && menu && model.FNodeContextMenu?.el?.dom===menu,
      'The context menu does not belong to the requested node.');
    if (model.GetOneSelectedNode(false)!==node) return null;
    const item=one(byTid(mod?'mn;mniNodeVisiblity':'mn;mniSetupNode'));
    require(item && menu.contains(item), 'The requested node menu item is unavailable.');
    record.openRequested=true;
    return click(item);
  }
  if (popup) {
    const dialog=component(popup).Controller;
    require(!record.dialog || record.dialog===popup, 'The access modifier dialog was replaced.');
    record.dialog=popup;
    const control=tid=>one(find('[data-tid$='+JSON.stringify(';'+tid)+']').filter(e=>popup.contains(e)));
    if (step==='visibility') {
      const radio=dialog.Items[mod[1]], input=radio?.inputEl?.dom;
      const selected=radio?.getValue?.()===true || input?.checked===true
        || String(dialog.Items.RadioGroup.getValue?.()?.Visibility)===String(desired);
      if (!selected) {
        if (!record.radioClicked) {
          require(input && control(mod[1])?.contains(input), 'The native radio input is unavailable.');
          record.radioClicked=true;
          click(input);
        }
        return null;
      }
      const apply=control('btnApply');
      if (!enabled(apply)) return null;
      record.modified=true;
      return click(apply);
    }
    if (step==='dismiss' && !masked() && !record.dialogCancelRequested) {
      const cancel=control('btnCancel');
      if (enabled(cancel)) {
        record.dialogCancelRequested=true;
        click(cancel);
      }
    }
    return null;
  }
  if (step==='dismiss' && menus.length) {
    const menu=one(menus), native=model.FNodeContextMenu;
    require(menu && native?.el?.dom===menu, 'The context menu does not belong to the requested graph.');
    if (!record.menuDismissRequested) {
      record.menuDismissRequested=true;
      native.hide();
    }
    return null;
  }
  if (step==='dismiss') return !menus.length && !dialogs.length && !masked() && !find('[data-tid$=";WizrdMCF"]').length;
  if (step==='proof') {
    if (menus.length || masked()) return null;
    if (mod) return await node.data.Visibility===desired ? {changed:record.modified} : null;
    if (!record.modified || !record.target) return null;
    const lookup=async (proxy,type)=>await cast(proxy,type);
    const component=await node.data.Component;
    let inputs=0, outputs;
    if (kind==='execute') {
      const exec=await lookup(component,b.IBGExecNodeComponent);
      const vendor=await exec.ReferencedVendor;
      if (!vendor) return null;
      if (record.vendor) {
        if (!sameProxy(vendor,record.target)) return null;
        const derived=await lookup(vendor,b.IBGDerivedModelComponentVendor);
        inputs=await (await derived.InputSocketDefs).Count;
        outputs=await (await derived.OutputSocketDefs).Count;
      } else {
        const derived=await lookup(vendor,b.IBGDerivedModelComponentVendor);
        const baseComponent=await derived.BaseComponent;
        const targetComponent=await record.target.Component;
        if (baseComponent==null || targetComponent==null) return null;
        if (await b.ObjectEquals(baseComponent,targetComponent)!==true) return null;
        inputs=await (await record.target.InputPorts).Count;
        outputs=await (await record.target.OutputPorts).Count;
      }
    } else {
      const engine=await lookup(await component.Engine,b.IBGReferenceNodeComponentEngine);
      if (!sameProxy(await engine.ReferencedNode,record.target)) return null;
      outputs=await (await record.target.OutputPorts).Count;
    }
    const ports=node.FPorts.flatMap(group=>group.FCollection).filter(port=>port.FSubType!==10);
    if (!Number.isInteger(inputs) || !Number.isInteger(outputs)
      || ports.filter(p=>p.FType===0).length!==inputs || ports.filter(p=>p.FType===1).length!==outputs) return null;
    return {changed:true,ports:{inputs,outputs}};
  }
  if (step==='restore') {
    if (menus.length || dialogs.length || masked() || find('[data-tid$=";WizrdMCF"]').length) return null;
    if (!sameView(record.viewport)) {
      const [scale,x,y,left,top]=record.viewport;
      if (graph.view.scale!==scale || graph.view.translate.x!==x || graph.view.translate.y!==y) graph.view.scaleAndTranslate(scale,x,y);
      canvas.scrollLeft=left;
      canvas.scrollTop=top;
    }
    return sameView(record.viewport);
  }
  return null;
}

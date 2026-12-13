import {scenarioCloneNodeOp} from './scenario-clone-node.mjs';

const id = {type:'string',pattern:'^[A-Za-z0-9_.:{}-]{1,128}$'};
const variableName = {type:'string',pattern:'^[A-Za-z_][A-Za-z_0-9]{0,127}$'};
const shape = (properties,required=Object.keys(properties)) => ({type:'object',additionalProperties:false,properties,required});
const names = {type:'array',items:variableName,maxItems:128,uniqueItems:true};
const copyOutput = {document_id:id,workflow_id:id,copy_applied:{type:'boolean'},package_saved:{const:false}};
const nameCount = {type:'integer',minimum:0,maximum:128};
const port = shape({node_id:id,port_guid:id,submodel_path:{type:'array',items:id,maxItems:8}},['node_id','port_guid']);
const identity = {document_id:id,workflow_id:id,source:port,target:port};
const tool = 'dock_variables_copy';
const actionKey = 'variables.copy';
const uncertainCode = 'VARIABLES_COPY_UNCONFIRMED';
const inspectInstruction = 'Inspect the original operation, observe the same workspace, then use accept_observed_state to verify the copy.';

export const variablesCopyOp = {
  tool:{
    name:tool,
    description:'Copy local variables between two distinct editable variable ports in the prepared writable package. Use node IDs and port GUIDs from workspace observations. An optional submodel_path lists the owning submodel node IDs relative to the prepared scenario. Pass variable_names to select exact names case-insensitively or omit them to copy the current selection (all rows if none are selected). Set conflict_policy to unique, replace or skip when names overlap. Saving the package is a separate operation. '+inspectInstruction,
    inputSchema:shape({operation_id:id,...identity,variable_names:{...names,minItems:1},
      conflict_policy:{enum:['unique','replace','skip']},apply_all:{type:'boolean'}},['operation_id',...Object.keys(identity)]),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:60_000,
    output_schema:{oneOf:[
      shape({...copyOutput,copied_names:names,conflicting_names:names}),
      shape({...copyOutput,truncated:{const:true},copied_count:nameCount,conflicting_count:nameCount}),
    ]}},
  enabled:({userProfile,config})=>userProfile && config?.closeSavedPackageOnShutdown===true,
  connectionGuard:'in-receipt',
  prepare(request,context) {
    if (context.studioWorkspace.metadata.browserWindowMode!=='headless')
      throw Error('Copying variables requires an isolated headless CLI browser');
    const {parameters,checkpoint} = scenarioCloneNodeOp.prepare(request,context);
    if (request.variable_names && new Set(request.variable_names.map(name=>name.toUpperCase())).size!==request.variable_names.length)
      throw Error('Variable names must be distinct ignoring case');
    if (request.source.node_id===request.target.node_id && request.source.port_guid===request.target.port_guid
      && (request.source.submodel_path??[]).join('/')===(request.target.submodel_path??[]).join('/'))
      throw Error('Choose two distinct variable ports');
    return {parameters,checkpoint:{...checkpoint,workflowRef:checkpoint.request.workflow_ref},
      browserTask:{...checkpoint,parameters,actionKey,uncertainCode,inspectInstruction}};
  },
  browserCode:task=>`(${copyVariables})(page,${JSON.stringify(task)},${variableSurface})`,
  verifyCode(task) {
    return `async page=>${this.browserCode({...task,verifyOnly:true})}`;
  },
  validateReceipt({parameters},{status,output}) {
    if (status==='SUCCEEDED' && (output.document_id!==parameters.document_id || output.workflow_id!==parameters.workflow_id))
      throw Error('Verified variables copy belongs to a different workspace');
  },
  uncertainCode,
  inspectInstruction,
};

async function copyVariables(page,task,surface) {
  const {document_id,workflow_id,conflict_policy} = task.parameters;
  const deadline=task.deadline, cleanupBudget=10_000;
  if (!task.verifyOnly) task.deadline=deadline-cleanupBudget;
  let ownsSurface=false, clipboardUsed=false, pastePossible=false, conflictingNames=[];
  let failureStage='start', failureDetail;
  const result = (status,code,message,output={},cleanup=status!=='AMBIGUOUS') => ({
    action_key:task.actionKey,action_revision:'1',operation_id:task.operationId,status,
    phase:status==='SUCCEEDED'?'verified':status==='NOT_APPLIED'?'preconditions':'verification',
    effect_possible:pastePossible,cleanup_complete:cleanup,trace:[],output,error:code?{code,message}:null,
  });
  const inspect = (stage,extra={}) => {
    if (failureStage!==stage) failureDetail=undefined;
    failureStage=stage;
    return page.evaluate(surface,{task,stage,...extra});
  };
  const remaining = () => {
    const ms=task.deadline-Date.now();
    if (ms<=0) throw Error('Variable copy deadline');
    return ms;
  };
  const wait = async (stage,extra={}) => {
    failureDetail=undefined;
    failureStage=stage;
    for (;;) {
      remaining();
      const value=await inspect(stage,extra);
      if (value?.detail) {
        failureDetail=value.detail;
        if (value.refused) throw Error('Variable surface unavailable');
      } else if (value!==null) return value;
      await page.waitForTimeout(Math.min(60,remaining()));
    }
  };
  const click = async (stage,extra={}) => {
    failureDetail=undefined;
    failureStage=stage;
    const handle=await page.evaluateHandle(surface,{task,stage,handle:true,...extra});
    try {
      const element=handle.asElement();
      if (!element && (stage==='apply-all'||stage==='grid-links-mode') && await handle.jsonValue()===null) return;
      if (!element) throw Error('Owned variable control unavailable');
      if (stage==='paste') pastePossible=true;
      await element.click({timeout:remaining()});
    } finally { await handle.dispose(); }
  };
  const arrive = async (emergency=false) => {
    if (await wait('arrive',{emergency})==='parent-card') {
      await click('parent-scenario',{emergency});
      await wait('arrive',{emergency});
    }
  };
  const returnToScenario = async emergency => {
    await arrive(emergency);
    while (await inspect('depth')) {
      await click('leave');
      await arrive();
    }
  };
  const open = async side => {
    for (const guid of task.parameters[side].submodel_path??[]) {
      if (await wait('enter-control',{guid})==='select') await click('select-submodel',{guid});
      await click('enter',{guid});
      await wait('arrive');
    }
    const point=await wait('port',{side});
    await page.mouse.click(point.x,point.y,{button:'right'});
    await wait('port-menu');
    await click('configure');
    const opened=await wait('opened');
    if (opened==='deactivation') {
      await click('refuse-deactivation');
      await wait('closed');
      await returnToScenario();
      return false;
    }
    if (await wait('grid',{offerLinksMode:true})==='links-mode') {
      await click('grid-links-mode');
      await wait('grid');
    }
    return true;
  };
  const close = async (emergency=false) => {
    if (!emergency) await arrive();
    let state=await wait('surface',{emergency});
    if (state==='conflict') await click('abort-conflict',{emergency});
    if (state==='deactivation') await click('refuse-deactivation');
    if (state==='menu') await inspect('hide-menu');
    if (state==='wizard'||state==='conflict') {
      if (!emergency) await wait('opened');
      await click('close',{emergency});
      state='closing';
    }
    if (state==='closing') state=await wait('closing',{emergency});
    if (state==='confirm-close') await click('confirm-close',{emergency});
    await wait('closed',{emergency});
    await returnToScenario(emergency);
  };
  const unavailable = (diagnostic='') => result('NOT_APPLIED','VARIABLES_COPY_PORT_UNAVAILABLE',
    'Both ports must be editable local variable ports. Prefer inactive nodes to avoid deactivation.'+diagnostic);
  const success = proof => {
    pastePossible=proof.changed===true;
    const output={document_id,workflow_id,copy_applied:proof.applied,package_saved:false};
    const lists={copied_names:proof.copied,conflicting_names:proof.conflicts};
    // Names are ASCII. Leave room for JSON escaping and both copies of the receipt in the MCP reply.
    if (JSON.stringify(lists).length<=20_000) return result('SUCCEEDED',null,null,{...output,...lists});
    return {...result('SUCCEEDED',null,null,{
      ...output,truncated:true,copied_count:proof.copied.length,conflicting_count:proof.conflicts.length,
    }),trace:[{event:'variables_copy_full_names',...lists}]};
  };

  try {
    if (task.verifyOnly) {
      const retained=await inspect('resume');
      ownsSurface=true;
      pastePossible=retained.paste;
      await close(true);
      if (!retained.baseline) return success({copied:[],conflicts:[],applied:false});
      if (!await open('target')) throw Error('Destination cannot be rechecked');
      const proof=await inspect('readback',{recover:true});
      await close();
      return success(proof);
    }

    if (await inspect('start')==='clipboard-unavailable') {
      return result('NOT_APPLIED','VARIABLES_COPY_CLIPBOARD_UNAVAILABLE',
        'The native Studio clipboard requires a secure browser context. Open Studio over HTTPS or localhost.');
    }
    ownsSurface=true;
    if (!await open('target')) return unavailable();
    await inspect('baseline');
    await close();
    if (!await open('source')) return unavailable();
    const planned=await inspect('plan');
    if (!planned.conflicts) {
      await close();
      return result('NOT_APPLIED','VARIABLES_COPY_SELECTION_UNAVAILABLE',
        'The source selection is empty or the port does not contain every requested variable.');
    }
    conflictingNames=planned.conflicts;
    if (conflictingNames.length&&!conflict_policy) {
      await close();
      return result('NOT_APPLIED','VARIABLES_COPY_CONFLICT',
        'Matching names at the destination. Specify conflict_policy (unique / replace / skip).',
        {conflicting_names:conflictingNames});
    }

    failureStage='clipboard-permission';
    await page.context().grantPermissions(['clipboard-read','clipboard-write'],{origin:task.origin});
    clipboardUsed=true;
    await inspect('clear-clipboard');
    await click('copy');
    await wait('clipboard');
    await close();

    if (!await open('target')) return unavailable();
    await click('paste');
    for (;;) {
      const state=await wait('paste-result');
      if (state==='ready') break;
      await click('choose-policy');
      await click('apply-all');
      await click('resolve-conflict');
    }
    await inspect('clear-clipboard');
    clipboardUsed=false;
    if (await inspect('no-change')) await close();
    else {
      await click('done');
      await wait('closed');
      await returnToScenario();
    }
    if (!await open('target')) throw Error('Destination cannot be reopened');
    const proof=await inspect('readback');
    await close();
    return success(proof);
  } catch (error) {
    const reason=Date.now()>=task.deadline||error?.message==='Variable copy deadline'||error?.name==='TimeoutError'?'DEADLINE'
      :error?.message==='Owned variable control unavailable'?'CONTROL_UNAVAILABLE':'STAGE_FAILED';
    let diagnostic=' (stage='+failureStage+(failureDetail?' detail='+failureDetail:'')+' reason='+reason+')';
    let cleanup=!ownsSurface;
    if (ownsSurface) {
      if (!task.verifyOnly) task.deadline=Math.min(deadline,Date.now()+cleanupBudget);
      try {
        await close(true);
        cleanup=true;
      } catch {
        diagnostic+=' (cleanup_stage='+failureStage+')';
      }
    }
    if (!pastePossible && cleanup && !task.verifyOnly) return unavailable(diagnostic);
    return result('AMBIGUOUS',task.uncertainCode,task.inspectInstruction+diagnostic,{},cleanup);
  } finally {
    if (clipboardUsed) {
      try { await inspect('stop-copy-watch'); } catch {}
      try { await inspect('clear-clipboard'); } catch {}
    }
  }
}

// Values, row records and browser object identities stay inside the document.
async function variableSurface({task,stage,side,handle,recover,guid,emergency,offerLinksMode}) {
  const {request:binding,parameters} = task;
  const {prefix,tab_tid} = binding.workflow_ref;
  const base=prefix+';WizrdMCF';
  const need=(condition,message)=>{if (!condition) throw Error(message);};
  const prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const prepare=prep?.receipts?.get(task.sourceOperation), owner=prepare?.stepSession;
  const pkg=prepare?.packageNode, file=pkg?.PackageFileName;
  const path=file?'/'+file.replaceAll('\\','/').replace(/^\/+/, ''):null;
  const original=prepare?.nodeTargetWorkflowNode??prepare?.stepWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(), controller=card?.Controller;
  const active=controller?.Node?.data?.node, model=controller?.FController;
  const visible=e=>e?.checkVisibility({checkVisibilityCSS:true});
  const all=selector=>[...document.querySelectorAll(selector)].filter(visible);
  const exact=tid=>all('[data-tid='+JSON.stringify(tid)+']');
  const one=list=>{need(list.length<=1,'Ambiguous variable control');return list[0];};
  const native=e=>{
    const cmp=e&&globalThis.Ext?.getCmp?.(e.id);
    return cmp?.el?.dom===e?cmp:null;
  };
  const inside=(root,tid)=>one(exact(tid).filter(e=>root.contains(e)));
  const control=(root,tid,label)=>{
    const el=inside(root,tid);
    need(el && native(el) && !native(el).disabled
      && !el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled') && (!label||text(el)===label),
    'Owned variable control unavailable');
    return el;
  };
  const text=e=>e?.textContent?.replace(/\s+/g,' ').trim();
  const tab=one(exact(tab_tid));
  need(Date.now()<task.deadline && location.origin===task.origin && location.pathname===task.pathname
    && app?.Version===task.build && prep?.document===document && prep.id===binding.document_id
    && prepare?.phase==='verified' && prepare.workflowId===binding.workflow_ref.workflow_id
    && JSON.parse(prepare.request).session===task.sessionId && !prep.stepActivation
    && !prep.connectionGuard?.get(task.sessionId)?.pending
    && ![...prep.receipts.values()].some(entry=>entry.restore?.pending||entry.restore?.replaced)
    && owner && conn?.Connected===true && conn.Session && main.FReconnecting!==true
    && owner.account===task.account && conn.UserName===task.account && owner.connection===conn
    && owner.nativeSession===conn.Session && owner.local===conn.FSession && owner.remote===conn.FRemoteSession
    && pkg instanceof app.PackageTreeNode && pkg.ReadOnly===false && path===task.packagePath
    && path===prepare.boundPackagePath && original instanceof app.WorkFlowTreeNode
    && tab && tab===prepare.tab && tab.classList.contains('x-tab-active'),'Original writable workspace changed');
  let ancestor=original;
  for (let depth=0;ancestor && ancestor!==pkg && depth<32;depth++) ancestor=ancestor.ParentNode;
  need(ancestor===pkg,'Prepared workflow is outside the package');

  const visibleDialogs=()=>all('[role="dialog"],.x-window,.bg-dialog,.x-message-box,.x-toast,[data-tid="toast"]').filter(e=>{
    const picker=e.closest('[data-tid="OpenDialogForm"]');
    return !(picker && [...prep.receipts.values()].some(r=>r.openDialogElement===picker && r.openDialog===native(picker) && r.openDialog?.hidden===true));
  });
  const visibleMenus=()=>all('.x-menu,[data-tid="mn"]');
  const dialogs=visibleDialogs();
  const dialog=stage==='clipboard'||stage==='stop-copy-watch'?dialogs[0]:one(dialogs);
  const menu=one(visibleMenus());
  const root=one(exact(base));
  const graph=model?.FDiagram?.FmxGraph;
  const canvas=exact(prefix+';ModelForm;cmpDiagram').find(el=>el===graph?.container);
  const graphVisible=model instanceof app.ModelForm && canvas && graph?.container===canvas;
  // Ext also uses bare masks on disabled controls within the wizard.
  const maskOwners=[document.body,root,tab,card?.el?.dom,canvas];
  const visibleMasks=()=>all('.x-mask,.x-mask-msg,.bg-mask-message').filter(e=>!e.closest('[data-tid="OpenDialogForm"]')
    && (e.matches('.x-mask-msg,.bg-mask-message,[data-tid="MF"] > .x-mask') || maskOwners.includes(e.parentElement)));
  const masks=visibleMasks();
  const blocked=masks.length>0;
  const key=Symbol.for('loginom-dock.variables-copy.v1');
  if (stage==='start') {
    if (!globalThis.isSecureContext || !navigator.clipboard?.readText || !navigator.clipboard?.writeText)
      return 'clipboard-unavailable';
    need(active===original&&graphVisible&&!dialog&&!menu&&!root&&!blocked,'Quiet variable graph required');
    prep[key]={id:task.operationId,prepare,pkg,tab,original,ports:{},decisions:0,scopes:[{workflow:original}]};
    return true;
  }
  const op=prep[key];
  need(op?.id===task.operationId && op.prepare===prepare && op.pkg===pkg && op.tab===tab && op.original===original,
    'Original variables copy proof unavailable');
  if (stage==='resume') return {baseline:!!op.baseline,paste:op.paste===true};

  const opening=op.opening;
  const scope=op.scopes.at(-1), transition=op.transition;
  const graphReady=active===scope.workflow && graphVisible;
  const crumb=workflow=>one(all('[data-tid^='+JSON.stringify(prefix+';cnrNaviMode;b.s_')+']')
    .filter(el=>native(el)?._node?.data?.node===workflow));
  const parent=transition?.enter?scope.workflow:op.scopes.at(-2)?.workflow;
  const atOwner=!!transition && active?.ParentNode===parent && (transition.enter
    ? active?.FGuid===transition.guid && active.FModelNode===transition.data : active===scope.ownerTree);
  if (stage==='depth') return op.scopes.length-1;
  if (stage==='arrive') {
    if (!transition && !emergency) return true;
    if (blocked || dialog || root || menu) return {detail:'masked'};
    if (!transition) return graphReady?true:{detail:'arrive_original_graph'};
    if (emergency && graphReady) {
      op.transition=null;
      return true;
    }
    if (atOwner && (!transition.enter||emergency) && !transition.returned) return 'parent-card';
    if (transition.enter) {
      if (active===scope.workflow || !(active instanceof app.WorkFlowTreeNode)) return {detail:'arrive_enter_owner'};
      if (!graphVisible) return {detail:'arrive_enter_graph'};
      let ownerTree=active;
      for (let depth=0;ownerTree && ownerTree.ParentNode!==scope.workflow && depth<16;depth++)
        ownerTree=ownerTree.ParentNode;
      if (active===ownerTree) return {detail:'arrive_enter_owner'};
      need(ownerTree?.ParentNode===scope.workflow && ownerTree.FGuid===transition.guid
        && ownerTree.FModelNode===transition.data,'Submodel navigation changed owner');
      op.scopes.push({workflow:active,ownerTree});
    } else {
      if (active===scope.workflow || active===scope.ownerTree) return {detail:'arrive_leave_owner'};
      if (!graphVisible) return {detail:'arrive_leave_graph'};
      need(active===parent,'Submodel return changed owner');
      op.scopes.pop();
    }
    op.transition=null;
    return true;
  }
  if (stage==='parent-scenario') {
    const element=parent&&crumb(parent);
    need(atOwner && (!transition.enter||emergency) && !transition.returned
      && !blocked&&!dialog&&!menu&&!root && element,'Parent scenario breadcrumb unavailable');
    op.transition.returned=true;
    return element;
  }
  if (stage==='enter-control'||stage==='select-submodel'||stage==='enter'||stage==='leave') {
    if (blocked && stage==='enter-control') return null;
    need(graphReady&&!opening&&!transition&&!dialog&&!root&&!menu&&!blocked,'Submodel navigation requires a quiet graph');
    if (stage==='leave') {
      const element=one(exact(prefix+';Graph;LeaveSubmodelLabel;Label'));
      need(op.scopes.length>1&&element&&canvas.contains(element),'Submodel leave control unavailable');
      op.transition={enter:false};
      return element;
    }
    const owner=one(model.FDiagram.FNodes.FCollection.filter(node=>node.FGuid===guid));
    const body=owner&&graph.view.getState(owner.FCell)?.shape?.node;
    const tid=body?.getAttribute('data-tid'), enter=owner?.FEnterLabel;
    need(owner?.FIconCls==='bg-vendor-icon-modelgeneric' && owner.data && tid && canvas.contains(body)
      && enter?.parent===owner && enter.FCell?.parent===owner.FCell,'Unbound submodel entry');
    const entry=one(exact(tid+';GenericEnterLabel;Label'));
    if (entry && canvas.contains(entry) && graph.view.getState(enter.FCell)?.text?.node===entry) {
      if (stage==='enter-control') return 'enter';
      need(stage==='enter','Submodel is already selected');
      op.transition={enter:true,guid,data:owner.data};
      return entry;
    }
    const select=owner.FControls, element=one(exact(tid+';NodesControls'));
    need(stage!=='enter' && enter.FCell.visible===false && !entry && graph.view.getState(enter.FCell)?.text?.node==null
      && select?.parent===owner && select.FCell?.parent===owner.FCell && element
      && graph.view.getState(select.FCell)?.shape?.node===element && canvas.contains(element),'Submodel selection unavailable');
    return handle?element:'select';
  }
  const configureDialog=dialog && opening?.configure && !root && graphReady && opening.model===model
    && opening.workflow===active && (model.FCurrentPortMenu==null||model.FCurrentPortMenu===opening.port)
    && text(dialog).includes('Настройка порта приведет к деактивации узла. Вы действительно хотите начать настраивать порт?');
  const sameWizard=root && opening?.wizard && opening.wizard===model && opening.wizardNode===active
    && opening.wizardRoot===root && model.FView?.el?.dom===root;
  if (stage==='stop-copy-watch') {
    opening?.copyWatch?.stop();
    return true;
  }
  if (stage==='clipboard') {
    if (!sameWizard || opening.side!=='source' || !opening.copyWatch)
      return {detail:'copy_owner_changed',refused:true};
    const state=opening.copyWatch.check();
    if (state) return state;
  }
  const closeDialog=dialog && sameWizard && opening.closing && text(dialog).includes('Вы действительно хотите закрыть мастер настройки?');
  const conflictComponent=native(dialog);
  const conflictMessage=dialog && inside(dialog,'msgbox;cnt;cnt;cmp')?.textContent;
  const conflictMatch=/^Переменная с именем ([A-Za-z_][A-Za-z_0-9]*) уже существует\. Всего конфликтов: ([1-9]\d*)\. Осталось решить: ([1-9]\d*)\.$/.exec(conflictMessage??'');
  const conflictCount=op.conflicts?.length ?? 0;
  const remainingConflicts=Number(conflictMatch?.[3]);
  const wizardMessageMask=e=>e===root&&e.matches('.bg-mask-message:not(.x-mask,.x-mask-msg)');
  const conflictModalMask=e=>e.matches('.x-mask:not(.x-mask-msg)') && !text(e)
    && e.parentElement?.getAttribute('data-tid')==='MF';
  const conflictDialog=dialog && sameWizard && opening.side==='target' && opening.pasteClicked
    && dialog.matches('.x-window.x-message-box:not([data-tid])')
    && conflictComponent?.$className==='Ext.window.MessageBox' && conflictComponent.xtype==='messagebox'
    && native(root)?.$className==='bg.wizards.view.WizardForm'
    && masks.length===2 && masks.some(wizardMessageMask) && masks.some(conflictModalMask)
    && inside(dialog,'msgbox;p.h;p.t')?.textContent==='Конфликт переменных с одинаковыми именами'
    && native(inside(dialog,'msgbox;tlb;ok')) && native(inside(dialog,'msgbox;tlb;cancel'))
    && conflictMatch && Number(conflictMatch[2])===conflictCount
    && remainingConflicts<=conflictCount && (remainingConflicts===conflictCount-op.decisions||remainingConflicts===op.lastConflict)
    && op.conflicts.some(name=>name.toUpperCase()===conflictMatch[1].toUpperCase());
  if (dialog && !conflictDialog) {
    need(native(dialog) && (configureDialog || closeDialog),'Foreign dialog in variables copy');
    const modalMask=e=>e.classList.contains('x-mask')&&!e.classList.contains('x-mask-msg')&&!text(e)
      && (e.parentElement===document.body || e.parentElement===root || e.parentElement?.getAttribute('data-tid')==='MF');
    const graphMask=e=>configureDialog&&e.classList.contains('bg-mask-message')&&!e.matches('.x-mask,.x-mask-msg')
      && (e.getAttribute('data-tid')===prefix || e===model.FView?.el?.dom) && e.contains(canvas);
    const wizardMask=e=>closeDialog&&opening.closeClicked&&wizardMessageMask(e);
    need(masks.every(e=>modalMask(e)||graphMask(e)||wizardMask(e)),'Foreign mask in variables copy');
  }
  if (menu) need(opening && graphReady && model.FCurrentPortMenu===opening.port && native(menu)===model.FPortContextMenu,
    'Foreign menu in variables copy');
  const pendingOpen=opening?.configure&&!opening.wizard&&!opening.refused;
  if (stage==='surface') {
    if (closeDialog) return 'confirm-close';
    if (configureDialog) return 'deactivation';
    if (conflictDialog) return 'conflict';
    if (menu) return 'menu';
    if (root) return opening?.closing?'closing':'wizard';
    return (emergency||graphReady)&&!blocked&&!pendingOpen?'graph':null;
  }
  if (stage==='refuse-deactivation') {
    need(configureDialog,'Original deactivation prompt unavailable');
    const el=control(dialog,'msgbox;tlb;cancel','Нет');
    opening.refused=true;
    return el;
  }
  if (stage==='hide-menu') {
    need(menu && typeof native(menu).hide==='function','Original port menu unavailable');
    native(menu).hide();
    return true;
  }
  if (stage==='closed'||stage==='closing') {
    if (stage==='closing'&&closeDialog) return 'confirm-close';
    if (root||menu||dialog||blocked||(!emergency&&!graphReady)||pendingOpen) return null;
    op.opening=null;
    return 'graph';
  }
  if (stage==='confirm-close') {
    need(closeDialog,'Original wizard Close confirmation unavailable');
    return control(dialog,'msgbox;tlb;yes','Да');
  }
  if (stage==='clear-clipboard') {
    need(!task.verifyOnly && !dialog && !menu && !blocked && (root?sameWizard:graphReady),
      'Quiet variables surface required to clear the clipboard');
    if ((op.clipboardText ? await navigator.clipboard.readText()===op.clipboardText : !op.copyAttempted)
      && !visibleDialogs().length && !visibleMasks().length && !visibleMenus().length)
      await navigator.clipboard.writeText('');
    delete op.clipboardText;
    return true;
  }
  if (stage==='port') {
    if (blocked||!graphReady) return null;
    need(!root&&!dialog&&!menu&&!opening,'Quiet variable graph required');
    const endpoint=parameters[side];
    const nodes=model.FDiagram.FNodes.FCollection;
    const node=one(nodes.filter(n=>n.FGuid===endpoint.node_id));
    const port=node&&one(node.FPorts.flatMap(group=>group.FCollection).filter(p=>p.FGuid===endpoint.port_guid));
    if (node?.FLocked===true) return {detail:'port_locked',refused:true};
    need(node?.FLocked===false&&port?.data&&[0,1,2].includes(port.FStatus)&&port.FSubType===3&&[0,1].includes(port.FType)
      &&port.parent===node&&port.FCell?.parent===node.FCell,'Editable local variables port required');
    const old=op.ports[side];
    const other=op.ports[side==='source'?'target':'source'];
    need((!old||old.port===port&&old.node===node&&old.data===port.data&&old.cell===port.FCell)
      && other?.port!==port,'Variable port identity changed');

    const locate = () => {
      const nodeDom=graph.view.getState(node.FCell)?.shape?.node;
      const nodeTid=nodeDom?.getAttribute('data-tid');
      if (!nodeTid||!canvas.contains(nodeDom)) return {detail:'port_tid_missing'};
      const prefix=nodeTid+';'+(port.FType===1?'Output':'Input')+'_Var-';
      const indexOf=e=>{
        const tid=e?.getAttribute('data-tid');
        if (!tid?.startsWith(prefix)) return;
        const suffix=tid.slice(prefix.length), index=Number(suffix);
        if (/^\d{1,2}$/.test(suffix) && (port.FPortIndex===undefined||port.FPortIndex===index)) return index;
      };
      const bounds=canvas.getBoundingClientRect();
      const cellAt=(x,y)=>graph.getCellAt(x-bounds.left+canvas.scrollLeft,y-bounds.top+canvas.scrollTop);
      const shape=graph.view.getState(port.FCell)?.shape?.node;
      const shapeTid=shape?.getAttribute('data-tid');
      const matches=indexOf(shape)!==undefined?exact(shapeTid).filter(e=>canvas.contains(e)):[];
      let drawing=matches.length===1 && matches[0]===shape?shape:null;
      if (!drawing) {
        // The submodel renderer can retain the TID on a different SVG than mxGraph's shape.
        drawing=one([...canvas.querySelectorAll('[data-tid^='+JSON.stringify(prefix)+']')].filter(e=>{
          if (!visible(e)||indexOf(e)===undefined) return false;
          const box=e.getBoundingClientRect();
          return cellAt(box.left+box.width/2,box.top+box.height/2)===port.FCell;
        }));
      }
      if (!drawing) return {detail:'port_tid_missing'};
      const box=drawing.getBoundingClientRect();
      for (const dy of [.5,.25,.75]) for (const dx of [.5,.25,.75]) {
        const x=box.left+box.width*dx,y=box.top+box.height*dy,hit=document.elementFromPoint(x,y);
        const sameSvg=drawing.ownerSVGElement && hit?.ownerSVGElement===drawing.ownerSVGElement && canvas.contains(hit);
        if (!hit?.closest('[data-tid$=";NodesControls"]') && (hit===drawing||drawing.contains(hit)||sameSvg)
          && cellAt(x,y)===port.FCell)
          return {point:{x,y},index:indexOf(drawing)};
      }
      return {detail:'port_hit_missing'};
    };
    let portTarget=locate();
    if (!portTarget.point && graph.getSelectionCells?.().length) {
      graph.clearSelection?.();
      portTarget=locate();
    }
    if (!portTarget.point && graph.scrollCellToVisible) {
      graph.scrollCellToVisible(port.FCell);
      portTarget=locate();
    }
    if (!portTarget.point) return {detail:portTarget.detail,refused:true};
    op.ports[side]??={port,node,data:port.data,cell:port.FCell};
    op.opening={...op.ports[side],side,index:portTarget.index,model,workflow:active};
    return portTarget.point;
  }
  if (stage==='port-menu'||stage==='configure') {
    if (!menu && stage==='port-menu') return null;
    need(menu && opening?.model===model && !opening.configure,'Original variable port menu unavailable');
    const el=control(menu,'mn;mniConfigurePort');
    if (handle) opening.configure=true;
    return handle?el:true;
  }
  if (stage==='opened'&&configureDialog) return 'deactivation';
  const emergencyClose=emergency&&(stage==='close'||stage==='abort-conflict');
  if (blocked&&!dialog&&!emergencyClose) return stage==='grid'?{detail:'masked'}:null;
  if ((stage==='opened'&&dialog) || !root) return null;
  const portTree=active?.ParentNode, group=portTree?.ParentNode, nodeTree=group?.ParentNode;
  const portCollection=group?.FSubNodes, portItems=portCollection?.FItems;
  const itemsInGroup=portItems??portTree?.FCollection?.FItems;
  const index=portTree?.FIndex??(Array.isArray(itemsInGroup)?itemsInGroup.indexOf(portTree):-1);
  // A lazy input index uses the owned tree slot, which can differ from its SVG suffix.
  const lazyInput=opening?.port.FType===0&&portTree?.FIndex==null;
  const indexOwned=(emergencyClose && sameWizard) || (lazyInput
    ? group===nodeTree?.FInputPortsRootNode && portCollection?.FParentNode===group && portTree?.FCollection===portCollection
      && Array.isArray(portItems) && portItems.length<=100 && index>=0 && portItems[index]===portTree
      && portItems.filter(p=>p===portTree||p?.FModelNodePort===opening.data).length===1
    : index===opening?.index);
  need(opening?.configure && active instanceof app.WizardTreeNode && model?.constructor?.name==='WizardModelComponentForm'
    && model.FView?.el?.dom===root && (model.FModelSocket||model.FModelEnginePort) && !model.FModelNode
    && nodeTree?.ParentNode===opening.workflow && nodeTree.FGuid===opening.node.FGuid && nodeTree.FModelNode===opening.node.data
    && portTree.FModelNodePort===opening.data && indexOwned
    && (!opening.wizard||sameWizard),'Opened variable editor owner differs');
  if (!opening.wizard) {
    opening.wizard=model;
    opening.wizardNode=active;
    opening.wizardRoot=root;
  }
  if (stage==='opened') return 'wizard';
  if (stage==='close') {
    need(!dialog,'Variables Close is blocked');
    const el=control(root,base+';btnClose');
    opening.closing=true;
    // Keep proof of the Close click even if its Playwright reply is lost.
    el.addEventListener('click',event=>{
      if (event.isTrusted) opening.closeClicked=true;
    },{capture:true,once:true});
    return el;
  }
  if (stage==='abort-conflict') {
    need(conflictDialog,'Owned variable conflict unavailable');
    return control(dialog,'msgbox;tlb;cancel','Прервать');
  }
  const editTid=base+';VariablesEditValuesWizard', tuneTid=base+';TuneVariablesMappingWizard';
  const gridElement=one([...root.querySelectorAll('[data-tid$=";grdTargetColumns"]')]
    .filter(e=>e.getAttribute('data-tid').startsWith(base+';')&&visible(e)&&native(e)));
  const form=one([inside(root,editTid),inside(root,tuneTid)].filter(e=>e&&(!gridElement||e.contains(gridElement))));
  const formTid=form?.getAttribute('data-tid');
  const editor=formTid?formTid+';':gridElement?.getAttribute('data-tid').slice(0,-'grdTargetColumns'.length);
  if (!gridElement && !dialog && formTid===tuneTid
    && ((stage==='grid'&&offerLinksMode)||stage==='grid-links-mode')) {
    const radio=inside(form,tuneTid+';rbLinks');
    const display=radio&&inside(radio,tuneTid+';rbLinks;DisplayEl');
    if (display && native(radio)?.getValue?.()===false) {
      if (stage==='grid') return 'links-mode';
      control(form,tuneTid+';rbLinks');
      return display;
    }
  }
  if (stage==='grid-links-mode') return null;
  const grid=native(gridElement), store=grid?.getStore?.();
  if (!grid || !store || store.isLoading?.()===true) {
    const missingGrid=formTid===editTid?'grid_missing_edit':formTid===tuneTid?'grid_missing_tune':'wizard_form_missing';
    return stage==='grid'?{detail:!grid?missingGrid:!store?'store_missing':'store_loading'}:null;
  }
  const collection=store.getData?.(), items=collection?.items, source=collection?.getSource?.();
  const complete=Array.isArray(items) && items.length<=128 && items.length===store.getCount();
  let matchesSource=false;
  if (complete && Array.isArray(source?.items) && source.items.length===items.length) {
    const records=new Set(source.items);
    matchesSource=items.every(record=>records.delete(record)) && records.size===0;
  }
  const filtered=store.isFiltered?.();
  const remoteFilter=store.getRemoteFilter?.();
  let completeInventory=filtered===false && remoteFilter!==true && (source==null || matchesSource);
  if (filtered===true && (formTid===tuneTid || formTid===editTid) && matchesSource
    && source!==collection && source.getSource?.()===null && remoteFilter===false) {
    const filters=store.getFilters?.()?.items, filter=filters?.[0], Filter=globalThis.Ext?.util?.Filter;
    if (Array.isArray(filters) && filters.length===1 && !!filter && typeof Filter==='function'
      && Object.getPrototypeOf(filter)===Filter.prototype && filter.getProperty?.()==='DisplayName'
      && filter.getRoot?.()==='data' && filter.getValue?.()==='' && filter.getConvert?.()===null) {
      const id=filter.getId?.(), operator=filter.getOperator?.();
      const inexact=filter.getExactMatch?.()===false;
      if (typeof id==='string' && /^filterfield_gridcolumn-\d+$/.test(id)) {
        completeInventory=operator==='like' && inexact && filter._filterFn==null && filter.generatedFilterFn===undefined;
      } else if (formTid===tuneTid && id==='DisplayName') {
        // Ext can cache the generated predicate for the legacy filter.
        completeInventory=(operator==='like' || operator===null && inexact)
          && (filter._filterFn==null || filter.generatedFilterFn===true);
      }
    }
  }
  if (stage==='grid' && !completeInventory) return {detail:'source_filtered',refused:true};
  need(root.contains(gridElement) && completeInventory && complete,
    'Complete variable inventory required');
  if (stage==='grid') return true;

  const nameKey=name=>name.toUpperCase();
  const rowKey=row=>nameKey(row.name);
  const scalar=value=>{
    if (value instanceof Date && Number.isFinite(value.getTime())) return ['date',value.getTime()];
    if (typeof value==='bigint'||['Int64','UInt64'].includes(value?.constructor?.name)) return ['integer',String(value)];
    if (typeof value==='number') return ['number',Object.is(value,-0)?'-0':String(value)];
    if (value===null||typeof value==='boolean'||typeof value==='string'&&value.length<=65536) return value;
    throw Error('Unverifiable variable value');
  };
  const clipboardTypes=['','boolean','datetime','float','integer','string','variant'];
  const clipboardValue=(type,value)=>{
    if (typeof value==='string' && (value.length>65536 || /[\r\n]/.test(value))) return;
    if (type===1 && [true,false,'true','false'].includes(value)) return String(value);
    if (type===2 && typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(value)) {
      const date=new Date(value+'Z');
      if (Number.isFinite(+date) && date.toISOString().slice(0,19)===value) return value;
    }
    if (type===3) {
      if (typeof value==='number') value=Object.is(value,-0)?'-0':String(value);
      if (typeof value==='string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value))) return value;
    }
    if (type===4) {
      if (['Int64','UInt64'].includes(value?.constructor?.name)) value=String(value);
      if (Number.isSafeInteger(value)||typeof value==='bigint') value=String(value);
      if (typeof value==='string' && /^-?(?:0|[1-9]\d*)$/.test(value)) return value;
    }
    if (typeof value==='string' && (type===5 || type===6 && value && globalThis.bg.GetValueType?.(value)===5)) {
      return value?'"'+value.replaceAll('"','""')+'"':'';
    }
  };
  const readRow=record=>{
    const d=record.data;
    need(record.isModel===true && /^[A-Za-z_][A-Za-z_0-9]{0,127}$/.test(d.Name)
      && Number.isInteger(d.DataType) && d.DataType>=1 && d.DataType<=6 && d.OriginType===1 && typeof d.ValueIsNull==='boolean'
      && typeof d.DisplayName==='string','Unsupported variable record');
    const raw=Object.hasOwn(d,'ValueVariant')?d.ValueVariant:d.DisplayValue;
    const value=scalar(d.ValueIsNull?null:raw);
    const encoded=d.ValueIsNull?'?':clipboardValue(d.DataType,raw);
    const verified=d.ValueIsNull || Object.is(raw,d.DisplayValue) || !Object.hasOwn(d,'DisplayValue')
      || clipboardValue(d.DataType,d.DisplayValue)===encoded;
    const metadata=['DisplayName','Description','Hidden','Readonly','UsageType'].filter(k=>Object.hasOwn(d,k))
      .map(k=>[k,scalar(d[k])]);
    return {name:d.Name,type:d.DataType,value,metadata,encoded:verified?encoded:undefined};
  };
  const rows=items.map(readRow);
  need(new Set(rows.map(rowKey)).size===rows.length,'Duplicate local variable names');
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const payload=(a,b)=>a?.type===b.type && a.encoded!==undefined && a.encoded===b.encoded;
  const byName=new Map(rows.map(row=>[rowKey(row),row]));

  if (stage==='baseline') {
    op.baseline=rows;
    return true;
  }
  if (stage==='plan') {
    const selection=grid.getSelectionModel?.();
    const selected=selection?.getSelection?.();
    need(Array.isArray(selected)&&selected.every(row=>items.includes(row)),'Native selection unavailable');
    const requested=parameters.variable_names?.map(nameKey);
    const picked=rows.filter((row,i)=>requested?requested.includes(rowKey(row)):!selected.length||selected.includes(items[i]));
    if (!picked.length || requested&&picked.length!==requested.length) return {conflicts:null};
    need(picked.every(row=>row.encoded!==undefined),'Selected variable values are unverifiable');
    op.source=picked;
    const existing=new Set(op.baseline.map(rowKey));
    op.conflicts=picked.filter(row=>existing.has(rowKey(row))).map(row=>row.name);
    return {conflicts:op.conflicts};
  }
  if (stage==='copy') {
    const wanted=new Map(op.source.map(row=>[rowKey(row),row]));
    const chosen=items.filter((record,i)=>wanted.has(rowKey(rows[i])));
    need(!dialog && opening.side==='source' && chosen.length===wanted.size
      && rows.filter(row=>wanted.has(rowKey(row))).every(row=>same(row,wanted.get(rowKey(row)))),'Source inventory changed');
    const selection=grid.getSelectionModel();
    selection.select(chosen,false);
    const selected=selection.getSelection();
    need(selected.length===chosen.length && chosen.every(record=>selected.includes(record)),'Selection could not be verified');
    const el=control(form??root,editor+'btnCopy');
    el.addEventListener('click',event=>{
      if (!event.isTrusted) return;
      op.copyAttempted=true;
      // Studio can show the Copy notification after the clipboard has already been written.
      const noticeDeadline=performance.now()+100;
      const copiedText='Скопировано '+chosen.length+' запись(и/ей)';
      let acceptedToast, acceptedComponent, toastGone=false, failure;
      const check=()=>{
        if (failure) return failure;
        const refuse=detail=>{
          observer.disconnect();
          failure={detail,refused:true};
          return failure;
        };
        if (op.opening!==opening || card!==main.Items.Workspace.getActiveTab() || card.Controller!==controller
          || controller.Node?.data?.node!==active || controller.FController!==model || model.FView?.el?.dom!==root
          || !visible(root) || exact(base).length!==1) return refuse('copy_owner_changed');
        const windows=visibleDialogs();
        const [popup]=windows;
        const waitingForNotice=performance.now()<noticeDeadline;
        const currentMasks=visibleMasks();
        if (windows.length>1 || visibleMenus().length) return refuse('copy_surface_blocked');
        if (currentMasks.length) {
          if (!popup && !acceptedToast && waitingForNotice && currentMasks.length===1 && wizardMessageMask(currentMasks[0])
            && native(root)?.$className==='bg.wizards.view.WizardForm')
            return {detail:'copy_mask'};
          return refuse('copy_surface_blocked');
        }
        if (!popup) {
          toastGone ||= !!acceptedToast;
          return waitingForNotice?{detail:'copy_notice_pending'}:null;
        }
        const toast=native(popup);
        const title=exact('toast;p.h;p.t').filter(e=>popup.contains(e));
        const message=exact('toast;cnt;cnt;cmp').filter(e=>popup.contains(e));
        if (!popup.matches('[data-tid="toast"].x-window.bg-notify-msg-color-info')
          || popup.matches('.x-message-box,.bg-dialog,.bg-notify-msg-color-error,[aria-modal="true"]')
          || toast?.$className!=='Ext.window.Toast' || toast.modal || toastGone
          || acceptedToast && (popup!==acceptedToast || toast!==acceptedComponent)
          || title.length!==1 || title[0].textContent!=='Информация'
          || message.length!==1 || !message[0].matches('.bg-notify-msg-text') || message[0].textContent!==copiedText)
          return refuse('copy_surface_blocked');
        acceptedToast=popup;
        acceptedComponent=toast;
        return {detail:'copy_toast'};
      };
      const observer=new MutationObserver(check);
      observer.observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,
        attributeFilter:['class','style','hidden','aria-modal','data-tid']});
      opening.copyWatch={check,stop:()=>observer.disconnect()};
    },{capture:true,once:true});
    return el;
  }
  if (stage==='clipboard') {
    const value=await navigator.clipboard.readText();
    const state=opening.copyWatch.check();
    if (state) return state;
    if (!value) return null;
    opening.copyWatch.stop();
    need(value.length<=1048576,'Variables clipboard exceeds the bound');
    const [header,...lines]=value.split('\n');
    const expected=new Map(op.source.map(row=>[
      [row.name,clipboardTypes[row.type],row.encoded].join('\t'),rowKey(row),
    ]));
    const order=lines.map(line=>expected.get(line));
    need(header==='Name\tDataType\tValue' && order.length===expected.size
      && !order.includes(undefined) && new Set(order).size===expected.size,'Unexpected variable clipboard format');
    op.clipboardText=value;
    op.clipboardOrder=order;
    return true;
  }
  if (stage==='paste') {
    need(!dialog && opening.side==='target' && same(rows,op.baseline) && !op.paste,'Target variable inventory changed');
    need(op.clipboardText && await navigator.clipboard.readText()===op.clipboardText,'Variable clipboard changed before Paste');
    need(!visibleDialogs().length && !visibleMenus().length && !visibleMasks().length && visible(root)
      && main.Items.Workspace.getActiveTab()===card && card.Controller===controller && controller.FController===model
      && controller.Node?.data?.node===active && store.getData()?.items===items && same(items.map(readRow),op.baseline),
      'Target variable surface changed before Paste');
    const el=control(form??root,editor+'btnPaste');
    el.addEventListener('click',event=>{
      if (event.isTrusted) opening.pasteClicked=true;
    },{capture:true,once:true});
    op.paste=true;
    return el;
  }
  const policy=parameters.conflict_policy;
  const conflicts=new Set((op.conflicts??[]).map(nameKey));
  const appliedAll=(parameters.apply_all??true)&&conflicts.size>1;
  if (conflictDialog) {
    const remaining=remainingConflicts;
    if (stage==='paste-result') {
      if (op.lastConflict===remaining) return null;
      need(policy && remaining===conflicts.size-op.decisions,'Unplanned variable conflict');
      return 'conflict';
    }
    const group='msgbox;cnt;cnt;cnt;';
    const [suffix,label]={
      unique:['','Добавить как новую запись с уникальным именем.'],
      replace:['-1','Изменить существующую запись.'],
      skip:['-2','Пропустить вставку записи.'],
    }[policy]??[];
    need(label && remaining===conflicts.size-op.decisions,'Conflict no longer matches the plan');
    const fieldTarget=(field,tid)=>{
      const display=one(exact(tid+';DisplayEl'));
      need(!display||field.contains(display),'Conflict field layout changed');
      return display??field;
    };
    const radioTid=group+'radiogroup;radiofield'+suffix, checkTid=group+'chb';
    const radio=control(dialog,radioTid,label);
    if (stage==='choose-policy') return fieldTarget(radio,radioTid);
    const checkbox=conflicts.size>1?control(dialog,checkTid,'Применить ко всем конфликтам'):null;
    const checked=checkbox?native(checkbox).getValue():false;
    if (stage==='apply-all') {
      need(typeof checked==='boolean','Unknown conflict checkbox state');
      return checked===appliedAll?null:fieldTarget(checkbox,checkTid);
    }
    if (stage==='resolve-conflict') {
      need(native(radio).getValue()===true&&checked===appliedAll,'Requested conflict choice was not selected');
      const el=control(dialog,'msgbox;tlb;ok','Разрешить конфликт');
      op.lastConflict=remaining;
      op.decisions+=appliedAll?remaining:1;
      return el;
    }
  }

  const checkPaste=()=>{
    if (op.decisions!==conflicts.size) return null;
    const oldKeys=new Set(op.baseline.map(rowKey));
    if (!same(rows.filter(row=>oldKeys.has(rowKey(row))).map(rowKey),[...oldKeys])) return null;
    const kept=op.baseline.filter(row=>policy!=='replace'||!conflicts.has(rowKey(row)));
    const keptKeys=new Set(kept.map(rowKey));
    if (!same(rows.filter(row=>keptKeys.has(rowKey(row))),kept)) return null;
    const unused=new Set(rows.filter(row=>!oldKeys.has(rowKey(row))));
    const copied=[];
    for (const original of op.source) {
      const key=rowKey(original);
      if (conflicts.has(key)&&policy==='skip') continue;
      if (conflicts.has(key)&&policy==='unique') continue;
      const actual=byName.get(key);
      if (!actual||!payload(actual,original)) return null;
      unused.delete(actual);
      copied.push(actual.name);
    }
    if (policy==='unique') {
      // Studio allocates the first free decimal suffix from 2 in paste order.
      const occupied=new Set([...oldKeys,...copied.map(nameKey)]);
      const sourceByName=new Map(op.source.map(row=>[rowKey(row),row]));
      for (const key of op.clipboardOrder) {
        if (!conflicts.has(key)) continue;
        let suffix=2;
        while (occupied.has(key+suffix)) suffix++;
        const actual=byName.get(key+suffix);
        if (!unused.has(actual)||!payload(actual,sourceByName.get(key))) return null;
        occupied.add(key+suffix);
        unused.delete(actual);
        copied.push(actual.name);
      }
    }
    return unused.size?null:{copied,conflicts:op.conflicts,applied:true,changed:!same(rows,op.baseline)};
  };
  if (stage==='paste-result') {
    const proof=checkPaste();
    if (!proof) return null;
    op.expected=rows;
    op.proof=proof;
    return 'ready';
  }
  if (stage==='no-change') return same(op.expected,op.baseline);
  if (stage==='done') {
    need(!dialog && opening.side==='target' && op.expected && !op.done && same(rows,op.expected),'Unverified Paste draft');
    const el=control(root,base+';btnDone');
    op.done=true;
    return el;
  }
  if (stage==='readback') {
    need(!dialog && opening.side==='target','Readback editor unavailable');
    if (op.expected && same(rows,op.expected)) return op.proof;
    if (recover && same(rows,op.baseline)) return {copied:[],conflicts:op.conflicts??[],applied:false};
    throw Error('Target variable readback differs');
  }
  throw Error('Unsupported variable editor stage');
}

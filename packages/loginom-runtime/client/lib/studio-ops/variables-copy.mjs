import {scenarioCloneNodeOp} from './scenario-clone-node.mjs';
import {studioBrowserRuntime} from './shared-browser.mjs';
import {matchVariableClipboard,packageCopyInventory} from './variables-copy-package.mjs';

const id = {type:'string',pattern:'^[A-Za-z0-9_.:{}-]{1,128}$'};
const variableName = {type:'string',pattern:'^[A-Za-z_][A-Za-z_0-9]{0,127}$'};
const shape = (properties,required=Object.keys(properties)) => ({type:'object',additionalProperties:false,properties,required});
const names = {type:'array',items:variableName,maxItems:128,uniqueItems:true};
const copyOutput = {document_id:id,workflow_id:id,copy_applied:{type:'boolean'},package_saved:{const:false}};
const nameCount = {type:'integer',minimum:0,maximum:128};
const copyStatus = {...copyOutput,conflict_aborted:{const:true}};
const decisions = {type:'array',minItems:1,maxItems:128,
  items:shape({name:variableName,policy:{enum:['unique','replace','skip']}})};
const port = shape({node_id:id,port_guid:id,submodel_path:{type:'array',items:id,maxItems:8}},['node_id','port_guid']);
const endpoint = {oneOf:[port,shape({package_variables:{const:true}})]};
const identity = {document_id:id,workflow_id:id,source:endpoint,target:endpoint};
const tool = 'dock_variables_copy';
const actionKey = 'variables.copy';
const uncertainCode = 'VARIABLES_COPY_UNCONFIRMED';
const inspectInstruction = 'Inspect the original operation, observe the same workspace, then use accept_observed_state to verify the copy.';

export const variablesCopyOp = {
  tool:{
    name:tool,
    description:'Copy local variables between editable ports or a port and the package Variables page. Use node_id, port_guid and optional submodel_path, or {package_variables:true} for one endpoint. Set variable_names for exact selection. Use conflict_policy unique/replace/skip/abort or conflict_decisions per name. Abort reports verified partial inserts.',
    inputSchema:shape({operation_id:id,...identity,variable_names:{...names,minItems:1},
      conflict_policy:{enum:['unique','replace','skip','abort']},conflict_decisions:decisions,apply_all:{type:'boolean'}},
      ['operation_id',...Object.keys(identity)]),
    annotations:{readOnlyHint:false,destructiveHint:true,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:60_000,
    output_schema:{oneOf:[
      shape({...copyStatus,copied_names:names,conflicting_names:names},[...Object.keys(copyOutput),'copied_names','conflicting_names']),
      shape({...copyStatus,truncated:{const:true},copied_count:nameCount,conflicting_count:nameCount},
        [...Object.keys(copyOutput),'truncated','copied_count','conflicting_count']),
    ]}},
  enabled:({userProfile,config})=>userProfile && config?.closeSavedPackageOnShutdown===true,
  connectionGuard:'in-receipt',
  prepare(request,context) {
    if (context.studioWorkspace.metadata.browserWindowMode!=='headless')
      throw Error('Copying variables requires an isolated headless CLI browser');
    const {parameters,checkpoint} = scenarioCloneNodeOp.prepare(request,context);
    if (request.variable_names && new Set(request.variable_names.map(name=>name.toUpperCase())).size!==request.variable_names.length)
      throw Error('Variable names must be distinct ignoring case');
    if (request.conflict_decisions && (request.conflict_policy!==undefined || request.apply_all!==undefined
      || new Set(request.conflict_decisions.map(({name})=>name.toUpperCase())).size!==request.conflict_decisions.length))
      throw Error('Supply one decision per distinct name, without conflict_policy or apply_all');
    if (request.source.node_id===request.target.node_id && request.source.port_guid===request.target.port_guid
      && (request.source.submodel_path??[]).join('/')===(request.target.submodel_path??[]).join('/'))
      throw Error('Choose two distinct variable endpoints');
    return {parameters,checkpoint:{...checkpoint,workflowRef:checkpoint.request.workflow_ref},
      browserTask:{...checkpoint,parameters,actionKey,uncertainCode,inspectInstruction}};
  },
  browserCode:task=>`(${copyVariables})(page,${JSON.stringify(task)},args=>(${variableSurface})(args,${studioBrowserRuntime},${packageCopyInventory},${matchVariableClipboard}))`,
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
  const {document_id,workflow_id,conflict_policy,conflict_decisions} = task.parameters;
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
      await element[extra.double?'dblclick':'click']({timeout:remaining()});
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
    if (task.parameters[side].package_variables) {
      await wait('open-package',{side});
      await wait('package-tile');
      await click('package-tile',{double:true});
      await wait('grid');
      return true;
    }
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
    if (state==='conflict') {
      await click('abort-conflict',{emergency});
      if (await inspect('package-opening')) state = await wait('surface',{emergency});
    }
    if (state==='package') {
      await wait('return-package');
      await wait('closed',{emergency});
      return;
    }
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
    'Use the writable package Variables page or editable local variable ports on inactive nodes.'+diagnostic);
  const success = proof => {
    pastePossible=proof.changed===true;
    const output={document_id,workflow_id,copy_applied:proof.applied,package_saved:false,
      ...(proof.aborted && {conflict_aborted:true})};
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
        'The source selection is empty or the source does not contain every requested variable.');
    }
    conflictingNames=planned.conflicts;
    const decisionKeys=conflict_decisions?.map(({name})=>name.toUpperCase());
    if ((!conflict_policy && !decisionKeys && conflictingNames.length)
      || (decisionKeys && (decisionKeys.length!==conflictingNames.length
        || conflictingNames.some(name=>!decisionKeys.includes(name.toUpperCase()))))) {
      await close();
      return result('NOT_APPLIED','VARIABLES_COPY_CONFLICT',
        'Specify conflict_policy (unique / replace / skip / abort), or provide a decision for each exact conflicting name.',
        {conflicting_names:conflictingNames});
    }
    if (!planned.fitsTarget) {
      await close();
      return result('NOT_APPLIED','VARIABLES_COPY_TARGET_LIMIT',
        'The resulting destination would exceed the 128-row verification limit. Select fewer variables or choose conflict decisions that add fewer rows.');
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
      if (conflict_policy==='abort') {
        await click('abort-conflict',{requestedAbort:true});
        continue;
      }
      await click('choose-policy');
      await click('apply-all');
      await click('resolve-conflict');
    }
    await inspect('clear-clipboard');
    clipboardUsed=false;
    if (task.parameters.target.package_variables || await inspect('no-change')) await close();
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
      try { await inspect('clear-clipboard'); } catch {}
    }
  }
}

// Values, row records and browser object identities stay inside the document.
async function variableSurface({task,stage,side,handle,recover,guid,emergency,offerLinksMode,requestedAbort},browserRuntime,packageCopyInventory,matchVariableClipboard) {
  const {request:binding,parameters} = task;
  const {prefix,tab_tid} = binding.workflow_ref;
  const base=prefix+';WizrdMCF';
  const {need,visible,all,exact,native,text,isInfoToast,isHiddenOwnedOpenDialog}=browserRuntime(task);
  const prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
  const prepare=prep?.receipts?.get(task.sourceOperation), owner=prepare?.stepSession;
  const pkg=prepare?.packageNode, file=pkg?.PackageFileName;
  const path=file?'/'+file.replaceAll('\\','/').replace(/^\/+/, ''):null;
  const original=prepare?.nodeTargetWorkflowNode??prepare?.stepWorkflowNode;
  const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
  const card=main?.Items?.Workspace?.getActiveTab(), controller=card?.Controller;
  const active=controller?.Node?.data?.node, model=controller?.FController;
  const one=list=>{need(list.length<=1,'Ambiguous variable control');return list[0];};
  const inside=(root,tid)=>one(exact(tid).filter(e=>root.contains(e)));
  const control=(root,tid,label)=>{
    const el=inside(root,tid);
    need(el && native(el) && !native(el).disabled
      && !el.closest('.x-item-disabled,.x-btn-disabled,.x-menu-item-disabled') && (!label||text(el)===label),
    'Owned variable control unavailable');
    return el;
  };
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

  const key=Symbol.for('loginom-dock.variables-copy.v1');
  const op=prep[key], opening=op?.opening;
  const copyBlockers='.x-message-box,.bg-dialog,.bg-notify-msg-color-error,[aria-modal="true"],[role="alertdialog"]';
  const isCopyBlocker=e=>e.matches(copyBlockers) || native(e)?.modal===true;
  const visibleDialogs=()=>all('[role="dialog"],.x-window,.x-toast,[data-tid="toast"],'+copyBlockers).filter(e=>{
    if (isHiddenOwnedOpenDialog(e,prep)) {
      const picker=e.closest('[data-tid="OpenDialogForm"]');
      if ([...prep.receipts.values()].some(entry=>entry.openDialogElement===picker && entry.openDialog===native(picker))) return false;
    }
    if (isCopyBlocker(e)) return true;
    const abortNotice=op?.id===task.operationId && op.abortObserved && native(e)
      && e.matches('.x-window.bg-notify-msg-color-warning');
    return !abortNotice && !isInfoToast(e);
  });
  if (stage!=='start') {
    need(op?.id===task.operationId && op.prepare===prepare && op.pkg===pkg && op.tab===tab && op.original===original,
      'Original variables copy proof unavailable');
  }
  const clipboardTypes=['','boolean','datetime','float','integer','string','variant'];
  if (stage==='clipboard') {
    const copyState=()=>{
      if (visibleDialogs().some(isCopyBlocker)) return {detail:'copy_modal',refused:true};
      const currentCard=main.Items.Workspace.getActiveTab(), current=currentCard?.Controller;
      const roots=exact(base);
      const sameSource = opening?.packagePage
        ? current?.Node?.data?.node?.ParentNode===pkg && current?.FController===opening.packageForm
          && current.FController.FView?.el?.dom===opening.packageRoot && visible(opening.packageRoot)
        : current?.Node?.data?.node===opening?.wizardNode && current?.FController===opening?.wizard
          && roots.length===1 && roots[0]===opening?.wizardRoot && opening?.wizard?.FView?.el?.dom===opening?.wizardRoot;
      if (!op.copyAttempted || opening?.side!=='source' || op.opening!==opening
        || currentCard!==card || current!==controller || !sameSource) {
        return {detail:'copy_owner_changed',refused:true};
      }
      return null;
    };
    const before=copyState();
    if (before) return before;
    const value=await navigator.clipboard.readText();
    const after=copyState();
    if (after || !value) return after;
    const maxBytes=1024*1024;
    if (value.length>maxBytes || new TextEncoder().encode(value).byteLength>maxBytes) {
      return {detail:'copy_clipboard_too_large'};
    }
    const order=matchVariableClipboard(value,op.source,clipboardTypes,
      parameters.source.package_variables || parameters.target.package_variables);
    if (!order) return {detail:'copy_clipboard_mismatch'};
    op.clipboardText=value;
    op.clipboardOrder=order;
    return true;
  }

  const visibleMenus=()=>all('.x-menu,[data-tid="mn"]');
  const wizardRoot=one(exact(base));
  const packageRoot=opening?.packagePage && typeof app.PackageVariablesForm==='function' && model instanceof app.PackageVariablesForm
    && active?.ParentNode===pkg && visible(model.FView?.el?.dom) ? model.FView.el.dom : null;
  const root=wizardRoot??packageRoot;
  const sameWizard=root && opening?.wizard && opening.wizard===model && opening.wizardNode===active
    && opening.wizardRoot===root && model.FView?.el?.dom===root;
  const dialogs=visibleDialogs();
  if (stage==='surface' && emergency && sameWizard && opening.side==='source'
    && op.copyAttempted && !opening.closing && dialogs.some(isCopyBlocker)) return null;
  const dialog=one(dialogs);
  const menu=one(visibleMenus());
  const graph=model?.FDiagram?.FmxGraph;
  const canvas=exact(prefix+';ModelForm;cmpDiagram').find(el=>el===graph?.container);
  const graphVisible=model instanceof app.ModelForm && canvas && graph?.container===canvas;
  // Ext also uses bare masks on disabled controls within the wizard.
  const maskOwners=[document.body,root,tab,card?.el?.dom,canvas];
  const visibleMasks=()=>all('.x-mask,.x-mask-msg,.bg-mask-message').filter(e=>!e.closest('[data-tid="OpenDialogForm"]')
    && (e.matches('.x-mask-msg,.bg-mask-message,[data-tid="MF"] > .x-mask') || maskOwners.includes(e.parentElement)));
  const masks=visibleMasks();
  const blocked=masks.length>0;
  if (stage==='start') {
    if (!globalThis.isSecureContext || !navigator.clipboard?.readText || !navigator.clipboard?.writeText)
      return 'clipboard-unavailable';
    need(active===original&&graphVisible&&!dialog&&!menu&&!root&&!blocked,'Quiet variable graph required');
    prep[key]={id:task.operationId,prepare,pkg,tab,original,ports:{},decisions:0,scopes:[{workflow:original}]};
    return true;
  }
  if (stage==='resume') return {baseline:!!op.baseline,paste:op.paste===true};

  const scope=op.scopes.at(-1), transition=op.transition;
  const graphReady=active===scope.workflow && graphVisible;
  const findPort=side=>{
    const endpoint=parameters[side];
    const node=one(model.FDiagram.FNodes.FCollection.filter(n=>n.FGuid===endpoint.node_id));
    const port=node&&one(node.FPorts.flatMap(group=>group.FCollection).filter(p=>p.FGuid===endpoint.port_guid));
    return {node,port};
  };
  const samePort=(saved,node,port)=>saved.node===node && saved.port===port
    && saved.nodeCell===node.FCell && saved.cell===port.FCell && saved.data===port.data
    && port.parent===node && port.FCell?.parent===node.FCell;
  const showNode=async node=>{
    const record=controller.FMapStore?.GetNodeByRef?.(node);
    need(record?.data?.node===node,'Prepared package navigation changed');
    await controller.DoShowNode(record);
    return true;
  };
  if (stage==='package-opening') return opening?.packagePage===true;
  if (stage==='open-package') {
    if (dialog || blocked) return null;
    need(graphReady && active===original && !opening && !menu && !root && parameters[side].package_variables,
      'Quiet prepared graph required for package variables');
    op.opening={side,packagePage:true};
    return showNode(pkg);
  }
  if (stage==='package-tile') {
    if (dialog || menu || blocked || active!==pkg) return null;
    need(opening?.packagePage && (!app.PackageListForm || model instanceof app.PackageListForm),
      'Prepared package list unavailable');
    const tile=one(exact(prefix+';PackageListForm;cntTile;ListView;headercontainer;title_Переменные'));
    return tile && model.FView?.el?.dom?.contains(tile) && text(tile)==='Переменные' ? (handle?tile:true) : null;
  }
  if (stage==='return-package') {
    if (blocked || dialog) return null;
    need(opening?.packagePage && !menu && (active===pkg || packageRoot && (!opening.packageForm || opening.packageForm===model)),
      'Package variable page owner changed');
    return showNode(original);
  }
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
    && dialog.innerText?.replace(/\s+/g,' ').trim()
      .includes('Настройка порта приведет к деактивации узла. Вы действительно хотите начать настраивать порт?');
  const closeDialog=dialog && sameWizard && opening.closing && text(dialog).includes('Вы действительно хотите закрыть мастер настройки?');
  const conflictComponent=native(dialog);
  // Ext renders the conflict counts with BR elements, which textContent joins without spaces.
  const conflictMessage=dialog && inside(dialog,'msgbox;cnt;cnt;cmp')?.innerText.replace(/\s+/g,' ').trim();
  const conflictMatch=/^Переменная с именем ([A-Za-z_][A-Za-z_0-9]*) уже существует\.(?: Всего конфликтов: ([1-9]\d*)\. Осталось решить: ([1-9]\d*)\.)?$/.exec(conflictMessage??'');
  const conflictCount=op.conflicts?.length ?? 0;
  const compactConflict=conflictMatch && !conflictMatch[2];
  const remainingConflicts=compactConflict ? 1 : Number(conflictMatch?.[3]);
  const conflictKey=conflictMatch?.[1].toUpperCase();
  const remainingExpected=conflictCount-op.decisions;
  const dialogMatchesPlan=conflictMatch && (compactConflict ? conflictCount===1 : Number(conflictMatch[2])===conflictCount)
    && (remainingConflicts===remainingExpected && !op.resolvedConflicts?.has(conflictKey)
      || remainingConflicts===op.lastConflict && conflictKey===op.lastConflictKey)
    && op.conflicts?.some(name=>name.toUpperCase()===conflictKey);
  const wizardMessageMask=e=>e===root&&e.matches('.bg-mask-message:not(.x-mask,.x-mask-msg)');
  const conflictModalMask=e=>e.matches('.x-mask:not(.x-mask-msg)') && !text(e)
    && e.parentElement?.getAttribute('data-tid')==='MF';
  const samePackage=packageRoot && opening.packageForm===model && opening.packageRoot===packageRoot;
  const conflictDialog=dialog && (sameWizard || samePackage) && opening.side==='target' && opening.pasteClicked
    && dialog.matches('.x-window.x-message-box:not([data-tid])')
    && conflictComponent?.$className==='Ext.window.MessageBox' && conflictComponent.xtype==='messagebox'
    && (samePackage
      ? masks.some(conflictModalMask) && masks.every(mask=>conflictModalMask(mask)||wizardMessageMask(mask))
      : native(root)?.$className==='bg.wizards.view.WizardForm'
        && masks.length===2 && masks.some(wizardMessageMask) && masks.some(conflictModalMask))
    && inside(dialog,'msgbox;p.h;p.t')?.textContent==='Конфликт переменных с одинаковыми именами'
    && native(inside(dialog,'msgbox;tlb;ok')) && native(inside(dialog,'msgbox;tlb;cancel'))
    && dialogMatchesPlan;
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
    if (opening?.packagePage && (active===pkg || packageRoot)) return blocked ? null : 'package';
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
    if (root||menu||dialog||blocked||pendingOpen) return null;
    if (opening?.closeClicked) {
      if (!graphVisible) return null;
      need(graphReady && active===opening.workflow,'Variable port workflow changed after Close');
      const {node,port}=findPort(opening.side);
      need(samePort(opening,node,port),'Variable port identity changed after Close');
      if (node.FLocked!==false) return {detail:'port_locked'};
    } else if (!emergency&&!graphReady) return null;
    op.opening=null;
    return 'graph';
  }
  if (stage==='confirm-close') {
    need(closeDialog,'Original wizard Close confirmation unavailable');
    return control(dialog,'msgbox;tlb;yes','Да');
  }
  if (stage==='clear-clipboard') {
    need(!task.verifyOnly && !dialog && !menu && !blocked && (root?sameWizard||samePackage:graphReady),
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
    const {node,port}=findPort(side);
    const old=op.ports[side];
    need(!old||samePort(old,node,port),'Variable port identity changed');
    if (node?.FLocked===true) {
      if (old||task.verifyOnly) return null;
      return {detail:'port_locked',refused:true};
    }
    const controlInput = port?.FType===0 && port.FSubType===4;
    need(node?.FLocked===false&&node.FRunning!==true&&port?.data&&[0,1,2].includes(port.FStatus)
      && (controlInput || port.FSubType===3&&[0,1].includes(port.FType))
      &&port.parent===node&&port.FCell?.parent===node.FCell,'Editable local variables port required');
    const other=op.ports[side==='source'?'target':'source'];
    need(other?.port!==port,'Variable port identity changed');

    const locate = () => {
      const nodeDom=graph.view.getState(node.FCell)?.shape?.node;
      const nodeTid=nodeDom?.getAttribute('data-tid');
      if (!nodeTid||!canvas.contains(nodeDom)) return {detail:'port_tid_missing'};
      const prefix=controlInput ? nodeTid+';Input_ControlVar' : nodeTid+';'+(port.FType===1?'Output':'Input')+'_Var-';
      const indexOf=e=>{
        const tid=e?.getAttribute('data-tid');
        if (controlInput) return tid===prefix ? 'control' : undefined;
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
    op.ports[side]??={port,node,data:port.data,cell:port.FCell,nodeCell:node.FCell};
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
  if (!packageRoot) {
    const portTree=active?.ParentNode, group=portTree?.ParentNode, nodeTree=group?.ParentNode;
    const portCollection=group?.FSubNodes, portItems=portCollection?.FItems;
    const itemsInGroup=portItems??portTree?.FCollection?.FItems;
    const index=portTree?.FIndex??(Array.isArray(itemsInGroup)?itemsInGroup.indexOf(portTree):-1);
    // A lazy input index uses the owned tree slot, which can differ from its SVG suffix.
    const ownedInputSlot=opening?.port.FType===0&&(portTree?.FIndex==null||opening.index==='control');
    const expectedInputGroup=opening?.index==='control'
      ? nodeTree?.FServiceInputPortsRootNode
      : nodeTree?.FInputPortsRootNode;
    const slot=Array.isArray(portItems)?portItems.indexOf(portTree):-1;
    const indexOwned=(emergencyClose && sameWizard) || (ownedInputSlot
      ? group===expectedInputGroup && portCollection?.FParentNode===group && portTree?.FCollection===portCollection
        && slot>=0 && portItems.length<=100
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
  }
  if (stage==='opened') return packageRoot?'package':'wizard';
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
    need(conflictDialog && !op.abortIssued,'Owned variable conflict unavailable or already interrupted');
    const button=control(dialog,'msgbox;tlb;cancel','Прервать');
    op.abortIssued=true;
    if (requestedAbort) {
      need(parameters.conflict_policy==='abort','Conflict abort was not requested');
      button.addEventListener('click',event=>{
        if (event.isTrusted) op.abortObserved=true;
      },{capture:true,once:true});
    }
    return button;
  }
  const editTid=base+';VariablesEditValuesWizard', tuneTid=base+';TuneVariablesMappingWizard';
  const packageData=packageRoot && packageCopyInventory({
    opening,pkg,active,model,app,root,proxyClass:globalThis.bg.ext.CollectionProxy,
  });
  const gridElement=packageRoot ? packageData?.element : one([...root.querySelectorAll('[data-tid$=";grdTargetColumns"]')]
    .filter(e=>e.getAttribute('data-tid').startsWith(base+';')&&visible(e)&&native(e)));
  const form=packageRoot ?? one([inside(root,editTid),inside(root,tuneTid)].filter(e=>e&&(!gridElement||e.contains(gridElement))));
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
  const grid=packageData?.grid ?? native(gridElement), store=grid?.getStore?.();
  if (!grid || !store || store.isLoading?.()===true) {
    const missingGrid=formTid===editTid?'grid_missing_edit':formTid===tuneTid?'grid_missing_tune':'wizard_form_missing';
    return stage==='grid'?{detail:!grid?missingGrid:!store?'store_missing':'store_loading'}:null;
  }
  const collection=store.getData?.(), items=collection?.items, source=collection?.getSource?.();
  // Match the full inventory limit enforced by packageCopyInventory.
  const maxInventoryRows=128;
  const completeInventory=Boolean(packageData) || Array.isArray(items) && items.length<=maxInventoryRows && items.length===store.getCount()
    && store.getRemoteFilter?.()!==true
    && (source==null || Array.isArray(source.items) && source.items.every(record=>items.includes(record)));
  if (stage==='grid' && !completeInventory) return {detail:'source_filtered',refused:true};
  need(root.contains(gridElement) && completeInventory,'Complete variable inventory required');
  need(opening.index!=='control' || formTid===tuneTid,'Unexpected control variable editor');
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
  const packageTransfer=parameters.source.package_variables || parameters.target.package_variables;
  const clipboardValue=(type,value)=>{
    if (typeof value==='string' && (value.length>65536 || !packageTransfer && /[\r\n]/.test(value))) return;
    if (packageTransfer && type===6)
      type=globalThis.bg.GetValueType?.(value)??type;
    if (type===1 && [true,false,'true','false'].includes(value)) return String(value);
    if (type===2) {
      if (value instanceof Date && Number.isFinite(value.getTime())) {
        const pad=(n,length=2)=>String(n).padStart(length,'0');
        value=[pad(value.getFullYear(),4),pad(value.getMonth()+1),pad(value.getDate())].join('-')+'T'
          +[pad(value.getHours()),pad(value.getMinutes()),pad(value.getSeconds())].join(':')+'.'+pad(value.getMilliseconds(),3);
      }
      if (typeof value==='string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/.test(value)) {
        const date=new Date(value+'Z');
        const exact=(value.length===19?value+'.000':value);
        if (Number.isFinite(+date) && date.toISOString()===exact+'Z') return exact.replace(/\.000$/,'');
      }
    }
    if (type===3) {
      if (typeof value==='number') value=Object.is(value,-0)?'-0':String(value);
      if (typeof value==='string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(value)
        && Number.isFinite(Number(value))) return value;
      if (value==='Infinity' || value==='-Infinity') return value;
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
    const isPackage=Boolean(packageData);
    const isNull=isPackage ? d.DataValue===null : d.ValueIsNull;
    need(record.isModel===true && /^[A-Za-z_][A-Za-z_0-9]{0,127}$/.test(d.Name)
      && Number.isInteger(d.DataType) && d.DataType>=1 && d.DataType<=6 && (isPackage || d.OriginType===1) && typeof isNull==='boolean'
      && typeof d.DisplayName==='string','Unsupported variable record');
    const raw=isPackage ? d.DataValue : Object.hasOwn(d,'ValueVariant')?d.ValueVariant:d.DisplayValue;
    const value=scalar(isNull?null:raw);
    const encoded=isNull?'?':clipboardValue(d.DataType,raw);
    const verified=isPackage || isNull || Object.is(raw,d.DisplayValue) || !Object.hasOwn(d,'DisplayValue')
      || encoded!==undefined && clipboardValue(d.DataType,d.DisplayValue)===encoded;
    const metadata=['DisplayName','Description','Hidden','Readonly','UsageType'].filter(k=>Object.hasOwn(d,k))
      .map(k=>[k,scalar(d[k])]);
    const rawText=typeof raw==='string' && (d.DataType===5 || d.DataType===6 && globalThis.bg.GetValueType?.(raw)===5)
      ? raw : undefined;
    const index=isPackage ? d.Index : undefined;
    need(!isPackage || Number.isInteger(index),'Package variable Index unavailable');
    let connection;
    if (opening.index==='control' && d.ConnectedRecord!=null) {
      const source=d.ConnectedRecord.data;
      need(Number.isSafeInteger(source?.ID) && typeof source.Name==='string','Control variable connection unavailable');
      connection=[source.ID,source.Name];
    }
    return {name:d.Name,type:d.DataType,value,metadata,encoded:verified?encoded:undefined,rawText,index,connection};
  };
  const rows=items.map(readRow);
  need(new Set(rows.map(rowKey)).size===rows.length,'Duplicate local variable names');
  const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
  const payload=(a,b,expectedDisplayName)=>{
    if (a?.type!==b.type || a.encoded===undefined || a.encoded!==b.encoded) return false;
    if (!packageTransfer) return true;
    const incoming=Object.fromEntries(b.metadata), stored=Object.fromEntries(a.metadata);
    return stored.DisplayName===(expectedDisplayName??incoming.DisplayName) && (stored.Description || '')===(incoming.Description || '')
      && (!packageData || ['Hidden','Readonly'].every(key=>(stored[key]??false)===(incoming[key]??false)));
  };
  // Match bg.GenerateUniqueName in Studio 7.4.2 (StrUtils.js).
  const uniqueName=(name,displayName,occupied)=>{
    const nameSuffix=/[0-9]+$/.exec(name);
    const nameIndex=nameSuffix?Number.parseInt(nameSuffix[0],10):undefined;
    const base=name.slice(0,nameSuffix?.index);
    let index=(nameIndex??1)+1;
    let candidate=base+index;
    while (occupied.has(nameKey(candidate))) {
      if (index+1===index) return null;
      index++;
      candidate=base+index;
    }
    if (displayName!=null) {
      const displaySuffix=/[0-9]+$/.exec(displayName);
      if (displaySuffix && Number.parseInt(displaySuffix[0],10)===nameIndex)
        displayName=displayName.slice(0,displaySuffix.index)+index;
      if (!nameSuffix && !displaySuffix) displayName+=index;
    }
    return {name:candidate,displayName};
  };
  const byName=new Map(rows.map(row=>[rowKey(row),row]));

  if (stage==='baseline') {
    op.baseline=rows;
    return true;
  }
  if (stage==='plan') {
    const selection=grid.getSelectionModel?.();
    const selected=selection?.getSelection?.();
    need(Array.isArray(selected)&&selected.every(row=>(packageData?.full??items).includes(row)),'Native selection unavailable');
    const visibleSelection=selected.filter(row=>items.includes(row));
    const requested=parameters.variable_names?.map(nameKey);
    const picked=rows.filter((row,i)=>requested?requested.includes(rowKey(row)):!selected.length||visibleSelection.includes(items[i]));
    if (!picked.length || requested&&picked.length!==requested.length) return {conflicts:null};
    need(picked.every(row=>row.encoded!==undefined),'Selected variable values are unverifiable');
    op.source=picked;
    const existing=new Set(op.baseline.map(rowKey));
    op.conflicts=picked.filter(row=>existing.has(rowKey(row))).map(row=>row.name);
  }
  const defaultPolicy=parameters.conflict_policy;
  const conflicts=new Set((op.conflicts??[]).map(nameKey));
  const byConflict=new Map(parameters.conflict_decisions?.map(({name,policy})=>[nameKey(name),policy]));
  const policyFor=key=>byConflict.get(key)??defaultPolicy;
  if (stage==='plan') {
    // Studio can insert every nonconflicting row even when the first conflict is aborted.
    const newNames=op.source.length-conflicts.size;
    const renamed=[...conflicts].filter(key=>policyFor(key)==='unique').length;
    return {conflicts:op.conflicts,fitsTarget:op.baseline.length+newNames+renamed<=maxInventoryRows};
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
    },{capture:true,once:true});
    return el;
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
  const appliedAll=!byConflict.size&&(parameters.apply_all??true)&&remainingConflicts>1;
  if (conflictDialog) {
    const remaining=remainingConflicts;
    const policy=policyFor(nameKey(conflictMatch[1]));
    if (stage==='paste-result') {
      if (op.lastConflict===remaining || op.abortIssued) return null;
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
    const checkbox=remaining>1 || inside(dialog,checkTid) ? control(dialog,checkTid,'Применить ко всем конфликтам') : null;
    const checked=checkbox?native(checkbox).getValue():false;
    if (stage==='apply-all') {
      need(typeof checked==='boolean','Unknown conflict checkbox state');
      return checked===appliedAll?null:fieldTarget(checkbox,checkTid);
    }
    if (stage==='resolve-conflict') {
      need(native(radio).getValue()===true&&checked===appliedAll,'Requested conflict choice was not selected');
      const el=control(dialog,'msgbox;tlb;ok','Разрешить конфликт');
      op.lastConflict=remaining;
      op.lastConflictKey=conflictKey;
      (op.resolvedConflicts??=new Set()).add(conflictKey);
      op.decisions+=appliedAll?remaining:1;
      return el;
    }
  }

  const checkPaste=()=>{
    const aborted = defaultPolicy==='abort' && conflicts.size>0;
    if (aborted ? !op.abortObserved : op.decisions!==conflicts.size) return null;
    const oldByName=new Map(op.baseline.map(row=>[rowKey(row),row]));
    // A replacement label can move the row in the package grid without changing its Index.
    if (!packageData && !same(rows.filter(row=>oldByName.has(rowKey(row))).map(rowKey),[...oldByName.keys()])) return null;
    const kept=op.baseline.filter(row=>!conflicts.has(rowKey(row))||policyFor(rowKey(row))!=='replace');
    const keptKeys=new Set(kept.map(rowKey));
    if (!same(rows.filter(row=>keptKeys.has(rowKey(row))),kept)) return null;
    const unused=new Set(rows.filter(row=>!oldByName.has(rowKey(row))));
    const copied=[];
    for (const original of op.source) {
      const key=rowKey(original);
      const policy=policyFor(key);
      if (conflicts.has(key)&&(policy==='skip'||aborted)) continue;
      if (conflicts.has(key)&&policy==='unique') continue;
      const actual=byName.get(key);
      const previous=oldByName.get(key);
      if (!actual||!payload(actual,original)||!same(actual.connection,previous?.connection)) return null;
      if (packageData && previous && previous.index!==actual.index) return null;
      unused.delete(actual);
      copied.push(actual.name);
    }
    if ([...conflicts].some(key=>policyFor(key)==='unique')) {
      const occupied=new Set([...oldByName.keys(),...copied.map(nameKey)]);
      const sourceByName=new Map(op.source.map(row=>[rowKey(row),row]));
      for (const key of op.clipboardOrder) {
        if (!conflicts.has(key)||policyFor(key)!=='unique') continue;
        const original=sourceByName.get(key);
        const incoming=Object.fromEntries(original.metadata);
        const unique=uniqueName(original.name,incoming.DisplayName,occupied);
        if (!unique) return null;
        const uniqueKey=nameKey(unique.name);
        const actual=byName.get(uniqueKey);
        if (actual?.name!==unique.name || !unused.has(actual) || actual.connection
          || !payload(actual,original,unique.displayName)) return null;
        occupied.add(uniqueKey);
        unused.delete(actual);
        copied.push(actual.name);
      }
    }
    return unused.size?null:{copied,conflicts:op.conflicts,applied:!aborted||copied.length>0,
      changed:!same(rows,op.baseline),aborted};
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

const name = {type:'string',minLength:1,maxLength:240};
const id = {type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'};
const moduleId = {type:'string',pattern:'^(?:Unit[0-9]+|[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$'};
const string = {type:'string',minLength:1};
// The native server breadcrumb is icon-only, so its label is empty after trimming.
const crumb = {type:'object',additionalProperties:false,required:['tid','label'],properties:{tid:string,label:{type:'string',maxLength:240}}};
const workflow = {type:'object',additionalProperties:false,required:['tab_tid','prefix','workflow_id','navigation_path'],
  properties:{tab_tid:string,prefix:string,workflow_id:string,navigation_path:{type:'array',minItems:3,maxItems:32,items:crumb}}};

export const moduleScenarioOp = {
  tool: {
    name: 'dock_module_scenario_open',
    description: 'Open a top-level module scenario from the prepared package page, a scenario or a submodel. Always call this tool when asked to open a module by exact label, even if the current module has that label. It checks the entire package and returns MODULE_LABEL_AMBIGUOUS with UnitN candidates for duplicates. Use module_id (UnitN or GUID) to select one. Use the returned document_id and workflow_ref. Inspect the original operation_id if navigation is uncertain.',
    inputSchema:{type:'object',additionalProperties:false,required:['operation_id','module_label'],properties:{operation_id:id,module_label:name,module_id:moduleId}},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action: {action_key:'module.scenario.open',revision:'1',capability:'module.scenario.open',timeout_ms:30_000,
    output_schema:{type:'object',additionalProperties:false,required:['document_id','workflow_ref'],properties:{document_id:string,workflow_ref:workflow,module_id:moduleId}}},
  enabled: ({userProfile}) => userProfile,
  // A known pre-gesture disconnect must be retained as a no-effect Page receipt.
  connectionGuard:'in-receipt',
  prepare(request, {studioWorkspace,getStorageBinding}) {
    const {metadata,loginomUrl} = studioWorkspace;
    const source = metadata.workspacePreparation;
    const state = source?.state;
    if (!metadata.workspaceReady || state?.status !== 'READY' || !state.document_id || !state.loginom_account
      || state.workflow_ref?.workflow_id !== metadata.workflowRef?.workflow_id) throw Error('A prepared workflow is required');
    const url = new URL(loginomUrl);
    const checkpoint = {sourceOperation:source.operation_id, documentId:state.document_id, workflowRef:state.workflow_ref,
      account:state.loginom_account, sessionId:metadata.sessionId, build:state.target.loginom_build, origin:url.origin, pathname:url.pathname};
    if (studioWorkspace.requireStorageBinding) {
      const storage=getStorageBinding();
      if (storage?.document_id!==checkpoint.documentId || storage.loginom_account!==checkpoint.account
        || storage.session_id!==checkpoint.sessionId || storage.origin!==checkpoint.origin || storage.loginom_build!==checkpoint.build)
        throw Error('The prepared storage binding differs from the module workspace');
    }
    const moduleId=request.module_id?.includes('-')?request.module_id.toLowerCase():request.module_id;
    return {parameters:{module_label:request.module_label,...(moduleId?{module_id:moduleId}:{})},checkpoint,
      browserTask:{...checkpoint,moduleLabel:request.module_label,moduleId}};
  },
  matchesPublished(previous, prepared) {
    const current=prepared.checkpoint;
    return current.sourceOperation===previous.id && prepared.parameters.module_label===previous.parameters.module_label
      && prepared.parameters.module_id===previous.parameters.module_id
      && current.documentId===previous.checkpoint.documentId && current.sessionId===previous.checkpoint.sessionId
      && current.account===previous.checkpoint.account && current.origin===previous.checkpoint.origin && current.build===previous.checkpoint.build
      && current.workflowRef.workflow_id===previous.outcome.output.workflow_ref?.workflow_id;
  },
  browserCode: task => `(${openModuleScenario.toString()})(page,${JSON.stringify(task)})`,
  verifyCode(task) {
    return `async page=>(${openModuleScenario.toString()})(page,${JSON.stringify({...task,verifyOnly:true})})`;
  },
  validateReceipt(operation,outcome) {
    if (outcome.status !== 'SUCCEEDED') return;
    const {documentId,workflowRef:source}=operation.checkpoint;
    const ref=outcome.output.workflow_ref, path=ref.navigation_path;
    const tabSuffix=ref.tab_tid.match(/^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(-\d+)?$/);
    if (outcome.output.document_id !== documentId || !tabSuffix || ref.prefix !== 'MF;TF'+(tabSuffix[1]??'')
      || outcome.output.module_id !== operation.parameters.module_id
      || path.length !== 5 || path.at(-1).label !== 'Сценарий'
      || path.at(-2).label !== operation.parameters.module_label
      || !path.slice(0,3).every((c,i)=>c.tid.startsWith(ref.prefix+';cnrNaviMode;b.s_')
        && source.prefix+c.tid.slice(ref.prefix.length)===source.navigation_path[i]?.tid && c.label===source.navigation_path[i]?.label)
      || !path[3].tid.startsWith(path[2].tid+'>') || !path[4].tid.startsWith(path[3].tid+'>')
      || (outcome.effect_possible ? ref.workflow_id===source.workflow_id
        : ref.workflow_id!==source.workflow_id || ref.tab_tid!==source.tab_tid || source.navigation_path.length!==path.length
          || !source.navigation_path.every((c,i)=>c.tid===path[i].tid && c.label===path[i].label)))
      throw Error('Module receipt differs from the admitted package, module or workflow');
  },
  async publish(operation,outcome,{metadata,remember,save}) {
    const previous=metadata.workspacePreparation;
    if (previous?.operation_id!==operation.checkpoint.sourceOperation || previous.state.document_id!==operation.checkpoint.documentId
      || metadata.workflowRef?.workflow_id!==operation.checkpoint.workflowRef.workflow_id) throw Error('The prepared module source changed');
    const workflow_ref=outcome.output.workflow_ref;
    const state={...previous.state,operation_id:operation.id,workflow_ref,effect_possible:true,replayed:false};
    const identity={...JSON.parse(previous.identity),operation_id:operation.id};
    if (identity.intent==='existing_workflow') {
      identity.workflow_ref={document_id:state.document_id,...workflow_ref};
      delete identity.graph_navigation;
    }
    metadata.workspacePreparation={identity:JSON.stringify(identity),operation_id:operation.id,attempted:true,effect_possible:true,state};
    metadata.workflowRef=workflow_ref;
    try { await save(); }
    catch (error) { metadata.workspacePreparation=previous; metadata.workflowRef=previous.state.workflow_ref; throw error; }
    remember({...state,previous_workflow_ref:previous.state.workflow_ref});
  },
  uncertainCode: 'MODULE_SWITCH_UNCONFIRMED',
  inspectInstruction: 'Inspect the original module operation. Further navigation waits for proof of the requested scenario.',
};

// Bind every gesture to the original native package and record its stage before
// dispatch. Studio may remount or switch tabs while navigating within that package.
async function openModuleScenario(page, task) {
  let effectPossible=task.verifyOnly===true && !task.verifyNoOp;
  const remaining=()=>{
    const ms=task.deadline-Date.now();
    if(ms<=0)throw Error('MODULE_SCENARIO_TIMEOUT');
    return ms;
  };
  const inspect=(phase,control=null)=>page.evaluate(async ({task,phase,control})=>{
    const ref=task.workflowRef, prep=globalThis.__loginomDockPreparationV1, app=globalThis.bg?.app;
    const main=app?.Application?.FInstance?.FMainForm, conn=main?.FMapTree?.FServerConnection;
    const source=prep?.receipts?.get(task.sourceOperation), attempt=prep?.receipts?.get(task.operationId);
    const owned=source?.stepSession;
    const visible=e=>e.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
      && getComputedStyle(e).visibility!=='hidden';
    const elements=selector=>[...document.querySelectorAll(selector)].filter(visible);
    const exact=tid=>elements('[data-tid='+JSON.stringify(tid)+']');
    const native=e=>{
      const c=e&&globalThis.Ext?.getCmp?.(e.id);
      return c && c.el?.dom===e?c._node?.data?.node:null;
    };
    const rowRecord=(element,root)=>{
      for(let e=element;e&&root.contains(e);e=e.parentElement){
        const view=globalThis.Ext?.getCmp?.(e.id);
        if(view?.el?.dom!==e || typeof view.getRecord!=='function')continue;
        const item=view.findItemByChild?.(element);
        const record=item&&view.getRecord(item);
        if(record?.data?.node)return record;
      }
    };
    const rowNode=(element,root)=>rowRecord(element,root)?.data.node??native(element);
    const navigatorTree=()=>{
      const trees=exact('MF;MapTreeForm;tree');
      if(trees.length>1)throw Error('MODULE_CONTROL_AMBIGUOUS');
      return trees[0];
    };
    const navigatorButton=()=>exact('MF;cntMain;tlbMainToolbar;btnNavigator');
    const navigatorRows=(tree,part)=>[...tree.querySelectorAll('[data-tid^="MF;MapTreeForm;colNavigation_"]')]
      .filter(e=>visible(e)&&e.getAttribute('data-tid').endsWith(';'+part));
    const workspaceReady=()=>{
      if (Date.now()>=task.deadline)throw Error('MODULE_SCENARIO_TIMEOUT');
      if (location.origin!==task.origin || location.pathname!==task.pathname
        || globalThis.bg?.app!==app || app?.Version!==task.build || prep!==globalThis.__loginomDockPreparationV1
        || prep?.document!==document || prep.id!==task.documentId
        || prep.receipts.get(task.sourceOperation)!==source || prep.receipts.get(task.operationId)!==attempt
        || source?.stepSession!==owned || app.Application?.FInstance?.FMainForm!==main || main?.FMapTree?.FServerConnection!==conn
        || prep.stepActivation || [...prep.receipts.values()].some(r=>r.restore?.pending||r.restore?.replaced)
        || prep.connectionGuard?.get(task.sessionId)?.pending || !owned || conn?.Connected!==true || !conn.Session || main.FReconnecting===true
        || conn.UserName!==task.account || owned.account!==task.account || owned.connection!==conn
        || owned.nativeSession!==conn.Session || owned.remote!==conn.FRemoteSession || owned.local!==conn.FSession
        || source.workflowId!==ref.workflow_id || JSON.parse(source.request).session!==task.sessionId
        || (source.phase!=='verified' && !(phase==='verify' && attempt?.phase==='verified' && source.phase==='superseded'))
        || (attempt && (attempt.navigationSource!==source || attempt.moduleLabel!==task.moduleLabel || attempt.moduleId!==task.moduleId
          || (phase==='package' && attempt.stage!=='navigator'))))
        throw Error('MODULE_WORKSPACE_CHANGED');
      const blockers=elements('[role="dialog"],.x-window,.bg-dialog,.x-message-box,.bg-mask-message,.x-mask-msg,.x-form-invalid-under').filter(e=>{
        // open_package retains its native-hidden picker (including children with layout).
        const picker=e.closest?.('[data-tid="OpenDialogForm"]')??e;
        if(picker.getAttribute('data-tid')!=='OpenDialogForm')return true;
        const component=globalThis.Ext?.getCmp?.(picker.id);
        return !(component?.$className==='bg.filedialog.view.OpenDialogForm' && component.el?.dom===picker && component.hidden===true
          && [...prep.receipts.values()].some(r=>r.openDialogElement===picker && r.openDialog===component));
      });
      if(!blockers.length)return true;
      if(blockers.every(e=>e.matches('.bg-mask-message,.x-mask-msg')))return false;
      throw Error('MODULE_UI_BLOCKED');
    };
    if(!workspaceReady())return null;
    const pkg=source.packageNode;
    if(!(pkg instanceof app.PackageTreeNode))throw Error('MODULE_PACKAGE_CHANGED');
    // Resolve the native inventory before any gesture, including the no-op path.
    const matchingNodes=()=>{
      const entries=pkg.FSubNodes?.FItems;
      if(!Array.isArray(entries))throw Error('MODULE_INVENTORY_UNVERIFIED');
      return entries.filter(node=>node.ParentNode===pkg && node.FWorkflowNode instanceof app.WorkFlowTreeNode
        && node.DisplayName?.trim()===task.moduleLabel);
    };
    const nodes=matchingNodes();
    let timer;
    const matching=await Promise.race([
      Promise.all(nodes.map(async node=>({node,ids:await Promise.resolve(node.GetNodeName?.())}))),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('MODULE_SCENARIO_TIMEOUT')),Math.max(0,task.deadline-Date.now()));}),
    ]).finally(()=>clearTimeout(timer));
    if(!workspaceReady())return null;
    const currentNodes=matchingNodes();
    if(source.packageNode!==pkg || currentNodes.length!==nodes.length || currentNodes.some((node,i)=>node!==nodes[i]))
      throw Error('MODULE_INVENTORY_UNVERIFIED');
    const card=main.Items.Workspace.getActiveTab(), tab=card?.tab?.el?.dom;
    const tabTid=tab?.getAttribute('data-tid');
    const tabSuffix=tabTid?.match(/^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(-\d+)?$/);
    const tabs=tabSuffix?exact(tabTid):[];
    if(tabs.length!==1 || tabs[0]!==tab || !tab.classList.contains('x-tab-active'))throw Error('MODULE_TAB_CHANGED');
    const prefix='MF;TF'+(tabSuffix[1]??'');
    const crumbPrefix=prefix+';cnrNaviMode;b.s_';
    const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(crumbPrefix)+']')];
    const path=crumbs.map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent.trim()}));
    const same=(c,d)=>c?.tid===d?.tid && c?.label===d?.label;
    const original=source.nodeTargetWorkflowNode??source.stepWorkflowNode;
    const packageIndex=2, packageCrumb=ref.navigation_path[packageIndex];
    const prefixMatches=()=>ref.navigation_path.slice(0,3).every((c,i)=>path[i]
      && c.tid===ref.prefix+path[i].tid.slice(prefix.length) && c.label===path[i].label) && native(crumbs[packageIndex])===pkg;
    if(!(original instanceof app.WorkFlowTreeNode)
      || !packageCrumb?.tid.startsWith(ref.prefix+';cnrNaviMode;b.s_') || ref.navigation_path.length!==source.crumbs?.length
      || !ref.navigation_path.every((c,i)=>same(c,source.crumbs[i])))
      throw Error('MODULE_PACKAGE_CHANGED');
    const controller=card.Controller, active=controller?.Node?.data?.node;
    const ancestorsOf=node=>{
      const ancestors=new Set();
      for(;node&&!ancestors.has(node);node=node.ParentNode){
        ancestors.add(node);
        if(node instanceof app.PackageTreeNode)break;
      }
      return ancestors;
    };
    const ancestors=ancestorsOf(active);
    if(!ancestors.has(pkg) || !ancestorsOf(original).has(pkg))throw Error('MODULE_PACKAGE_CHANGED');
    const atPackage=active===pkg && path.length===packageIndex+1 && prefixMatches();
    if(!attempt && (tab!==source.tab || tabTid!==ref.tab_tid)
      && !(atPackage && source.tab?.isConnected===false)
      && (!(active instanceof app.WorkFlowTreeNode) || active.ParentNode?.ParentNode===pkg || !ancestors.has(original)))
      throw Error('MODULE_TAB_CHANGED');
    const graph=()=>{
      const roots=exact(prefix+';ModelForm;cmpDiagram');
      return controller?.FController instanceof app.ModelForm && roots.length===1 && controller.FController.FDiagram?.FmxGraph?.container===roots[0];
    };
    const view=controller?.FController,root=view?.FView?.el?.dom;
    const inActiveForm=(selector,label)=>{
      if(!root || !visible(root) || (phase==='scenario' && view.constructor.name!=='ListViewForm'))
        throw Error('MODULE_FORM_CHANGED');
      const matches=e=>visible(e)&&e.textContent.trim()===label;
      const owned=[...root.querySelectorAll(selector)].filter(matches);
      if(!owned.length && elements(selector).some(matches))throw Error('MODULE_CONTROL_CHANGED');
      return owned;
    };
    if(matching.some(({ids})=>!Array.isArray(ids)||!/^Unit[0-9]+$/.test(ids[0])))throw Error('MODULE_INVENTORY_UNVERIFIED');
    const selected=task.moduleId?matching.filter(({ids})=>ids[0]===task.moduleId||ids[1]?.toLowerCase()===task.moduleId):matching;
    if(selected.length>1){
      if(attempt || task.moduleId)throw Error('MODULE_CONTROL_AMBIGUOUS');
      const candidates=selected.map(({ids})=>({module_id:ids[0],module_label:task.moduleLabel}));
      return {candidates};
    }
    if(!selected.length)throw Error('MODULE_NOT_FOUND');
    const [{node:target,ids}]=selected;
    if(attempt && attempt.module!==target)throw Error('MODULE_TARGET_UNVERIFIED');
    const result=workflow_ref=>({document_id:prep.id,workflow_ref,
      ...(task.moduleId?{module_id:ids[0]===task.moduleId?ids[0]:ids[1].toLowerCase()}:{})});
    let controls, controlRoot=root, repeatPhase=false, gesture=phase==='module'?'dblclick':'click';
    const navigateTo=node=>{
      gesture='click';
      controlRoot=navigatorTree();
      if(!controlRoot){
        repeatPhase=true;
        return navigatorButton();
      }
      const rows=navigatorRows(controlRoot,'TreeText').filter(e=>rowNode(e,controlRoot)===node);
      if(rows.length)return rows;
      repeatPhase=true;
      const parents=new Set();
      for(let parent=node.ParentNode;parent&&!parents.has(parent);parent=parent.ParentNode)parents.add(parent);
      return navigatorRows(controlRoot,'TreeExpander').filter(e=>{
        const record=rowRecord(e,controlRoot);
        return parents.has(record?.data.node)&&record.isExpanded?.()===false;
      });
    };
    if(phase==='package'){
      if(active===pkg && !attempt){
        if(!atPackage)throw Error('MODULE_PACKAGE_UNVERIFIED');
        return {atPackage:true};
      }
      if(!(active instanceof app.WorkFlowTreeNode) || !ancestors.has(original) || !graph()
        || (attempt && attempt.start!==active))
        throw Error('MODULE_SOURCE_UNVERIFIED');
      if(active.ParentNode?.ParentNode===pkg && !attempt){
        if(!prefixMatches() || path.length!==ref.navigation_path.length || !path.every((c,i)=>same(c,ref.navigation_path[i]))
          || native(crumbs.at(-2))!==active.ParentNode || native(crumbs.at(-1))!==active || path.at(-1).label!=='Сценарий')
          throw Error('MODULE_SOURCE_UNVERIFIED');
        if(active===target.FWorkflowNode && path.at(-2).label===task.moduleLabel)return result(ref);
        controls=exact(packageCrumb.tid);
      }
      if(!controls?.length){
        // The global Navigator stays available when Ext hides the package breadcrumb.
        controls=navigateTo(pkg);
      }
    }else if(phase==='module'){
      if(attempt && !['package','module_navigator'].includes(attempt.stage))throw Error('MODULE_STAGE_CHANGED');
      if(attempt && active===attempt.start)return null;
      if(!atPackage)throw Error('MODULE_PACKAGE_UNVERIFIED');
      controls=inActiveForm('[data-tid^='+JSON.stringify(prefix+';PackageListForm;cntTile;ListView;headercontainer;title_')+']',task.moduleLabel);
      controls=controls.filter(e=>{
        const node=rowNode(e,root);
        return node?node===target:matching.length===1&&controls.length===1;
      });
      if(matching.length>1 && (!controls.length || attempt?.stage==='module_navigator')){
        // Package tiles can lack native node records. Resolve the duplicate in
        // the Navigator by node identity, including when its branch is collapsed.
        controls=navigateTo(target);
      }
    }else if(phase==='scenario'){
      if(attempt?.stage!=='module')throw Error('MODULE_STAGE_CHANGED');
      if(active===pkg)return null;
      if(active!==target || !prefixMatches() || active.FWorkflowNode.ParentNode!==active
        || path.length!==packageIndex+2 || native(crumbs.at(-1))!==active || path.at(-1).label!==task.moduleLabel)
        throw Error('MODULE_TARGET_UNVERIFIED');
      const branch=path.at(-1).tid.slice(crumbPrefix.length);
      controls=inActiveForm('[data-tid='+JSON.stringify(prefix+';ListViewForm;MapTreeForm;colNavigation_'+branch+'>Сценарий')+']','Сценарий');
    }else{
      if(attempt?.stage!=='scenario')throw Error('MODULE_STAGE_CHANGED');
      if(active===attempt.module || !graph())return null;
      if(active!==attempt.workflow || !prefixMatches() || active!==attempt.module.FWorkflowNode || active.ParentNode!==attempt.module
        || attempt.module.ParentNode!==pkg || native(crumbs.at(-1))!==active || native(crumbs.at(-2))!==attempt.module
        || path.length!==packageIndex+3 || path.some(c=>c.tid.length>2048||c.label.length>240)
        || path.at(-2).label!==task.moduleLabel || path.at(-1).label!=='Сценарий')
        throw Error('MODULE_RESULT_UNVERIFIED');
      if(attempt.phase==='verified'){
        if(tab!==attempt.tab || tabTid!==attempt.navigationResult.workflow_ref.tab_tid || !path.every((c,i)=>same(c,attempt.crumbs[i])))
          throw Error('MODULE_RESULT_UNVERIFIED');
        return attempt.navigationResult;
      }
      const workflowId=prep.id+'-'+(prep.sequence=(prep.sequence??0)+1);
      const verified=result({tab_tid:tabTid,prefix,workflow_id:workflowId,navigation_path:path});
      for(const r of prep.receipts.values())if(r.workflowId===ref.workflow_id)r.phase='superseded';
      Object.assign(attempt,{phase:'verified',workflowId,tab,packageNode:pkg,boundPackagePath:source.boundPackagePath,crumbs:path,
        nodeTargetWorkflowNode:active,stepWorkflowNode:active,stepSession:owned,navigationResult:verified});
      return verified;
    }
    if(controls.length>1)throw Error('MODULE_CONTROL_AMBIGUOUS');
    if(controls.length!==1)return null;
    const tid=controls[0].getAttribute('data-tid');
    if(exact(tid).length!==1)throw Error('MODULE_CONTROL_AMBIGUOUS');
    const navigatorStep=phase+':'+tid;
    if(repeatPhase && attempt?.navigatorSteps?.has(navigatorStep))return null;
    if(phase!=='package' && attempt){
      if(control){
        const owner=attempt.controlOwner;
        if(owner?.tab!==tab || owner.controller!==controller || owner.view!==view || owner.root!==controlRoot || owner.active!==active
          || owner.element!==control || (controlRoot && !controlRoot.contains(control)))throw Error('MODULE_CONTROL_CHANGED');
        delete attempt.controlOwner;
      }else attempt.controlOwner={tab,controller,view,root:controlRoot,active,element:controls[0]};
    }
    if(control){
      if(control!==controls[0])throw Error('MODULE_CONTROL_CHANGED');
      const record=attempt??{request:source.request,phase:'effect_possible',navigationSource:source,moduleLabel:task.moduleLabel,moduleId:task.moduleId,module:target};
      record.stage=repeatPhase?(phase==='package'?'navigator':'module_navigator'):phase;
      if(repeatPhase)(record.navigatorSteps??=new Set()).add(navigatorStep);
      if(phase==='package')record.start=active;
      if(phase==='scenario')record.workflow=active.FWorkflowNode;
      prep.receipts.set(task.operationId,record);
    }
    return {tid,repeatPhase,gesture};
  },{task,phase,control});
  const wait=async phase=>{
    for(;;){
      remaining();
      const state=await inspect(phase);
      if(state)return state;
      if(task.verifyOnly)throw Error('MODULE_RESULT_UNVERIFIED');
      await page.waitForTimeout(Math.min(100,remaining()));
    }
  };
  const receipt=(status,output,error)=>({status,output,error,action_key:'module.scenario.open',action_revision:'1',
    operation_id:task.operationId,phase:status==='SUCCEEDED'?'verified':effectPossible?'verification':'preconditions',
    effect_possible:effectPossible,cleanup_complete:status!=='AMBIGUOUS',trace:[]});
  try {
    if(task.verifyNoOp){
      const current=await inspect('package');
      if(!current?.workflow_ref)throw Error('MODULE_SOURCE_UNVERIFIED');
      return receipt('SUCCEEDED',current,null);
    }
    if(!task.verifyOnly)for(const phase of ['package','module','scenario']){
      let observed;
      do{
        observed=await wait(phase);
        if(observed.workflow_ref)return receipt('SUCCEEDED',observed,null);
        if(observed.candidates)return receipt('NOT_APPLIED',{candidates:observed.candidates},{code:'MODULE_LABEL_AMBIGUOUS',
          message:'Несколько модулей с этой меткой. Уточните module_id и вызовите операцию с новым operation_id.'});
        if(observed.atPackage)break;
        const element=await page.locator('[data-tid='+JSON.stringify(observed.tid)+']').elementHandle({timeout:remaining()});
        const {gesture}=observed;
        try{
          await element[gesture]({trial:true,timeout:remaining()});
          const current=await inspect(phase,element);
          if(current?.tid!==observed.tid || current.gesture!==gesture)throw Error('MODULE_CONTROL_CHANGED');
          effectPossible=true;
          await element[gesture]({timeout:remaining()});
        }finally{await element.dispose();}
      }while(observed.repeatPhase);
    }
    return receipt('SUCCEEDED',await wait('verify'),null);
  }catch(error){
    const code=String(error?.message??'').match(/\bMODULE_[A-Z_]+\b/)?.[0]??'MODULE_SWITCH_UNCONFIRMED';
    return receipt(effectPossible?'AMBIGUOUS':'NOT_APPLIED',{}, {code,message:effectPossible
      ? 'Inspect the original module operation before further navigation.' : 'The requested scenario could not be verified in the prepared package.'});
  }
}

export const moduleScenarioTool = {
  name: 'dock_module_scenario_open',
  description: 'Open the top-level scenario of the exact named module in the currently prepared Loginom package. First observe the current graph with dock_workspace_observe. Supply a new operation_id and the module label as shown in Loginom. On success use the returned workflow_ref and observe the active graph again. This only changes navigation. If the result is AMBIGUOUS, inspect the active tab in Studio before any further navigation.',
  inputSchema: {type:'object',properties:{
    operation_id:{type:'string',minLength:1,maxLength:96,pattern:'^[a-zA-Z0-9_-]+$'},
    module_name:{type:'string',minLength:1,maxLength:240},
  },required:['operation_id','module_name'],additionalProperties:false},
  annotations:{readOnlyHint:false,destructiveHint:false,openWorldHint:false},
};

async function openModuleScenario(page, options) {
  const deadline=Date.now()+options.timeoutMs;
  let effectPossible=false;
  const remaining=()=>{
    const ms=deadline-Date.now();
    if(ms<=0)throw Error('MODULE_SCENARIO_TIMEOUT');
    return ms;
  };
  const inspect=(phase,expectedTid=null)=>page.evaluate(({options,phase,expectedTid})=>{
    const {workflowRef:ref,operationId,moduleName}=options;
    const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
    const source=prep?.receipts?.get(options.sourceOperation);
    const attempt=prep?.receipts?.get(operationId);
    const main=app?.Application?.FInstance?.FMainForm,connection=main?.FMapTree?.FServerConnection;
    const connected=source?.stepSession;
    if(location.origin!==options.origin||location.pathname!==options.pathname||app?.Version!==options.build
      ||prep?.document!==document||prep.id!==options.documentId||operationId===options.sourceOperation
      ||source?.phase!=='verified'||source.workflowId!==ref.workflow_id||JSON.parse(source.request).session!==options.sessionId
      ||!connection?.Connected||!connection.Session||main.FReconnecting===true||connected?.connection!==connection
      ||connected.nativeSession!==connection.Session||connected.account!==connection.UserName
      ||connected.remote!==connection.FRemoteSession||connected.local!==connection.FSession
      ||attempt&&(attempt.moduleSource!==source||attempt.moduleName!==moduleName||phase==='package')
      ||[...prep.receipts.values()].some(r=>r.restore?.pending||r.restore?.replaced))
      return {error:'MODULE_WORKSPACE_CHANGED'};
    const visible=e=>e?.isConnected&&e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0
      &&getComputedStyle(e).visibility!=='hidden';
    const elements=(selector)=>[...document.querySelectorAll(selector)].filter(visible);
    const exact=tid=>elements('[data-tid='+JSON.stringify(tid)+']');
    const crumbs=elements('[data-tid^='+JSON.stringify(ref.prefix+';cnrNaviMode;b.s_')+']');
    const path=crumbs.map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent.trim()}));
    const native=e=>{
      const c=e&&globalThis.Ext?.getCmp?.(e.id);
      return c?.el?.dom===e?c?._node?.data?.node:null;
    };
    const tabs=exact(ref.tab_tid);
    if(tabs.length!==1||tabs[0]!==source.tab||!source.tab.classList.contains('x-tab-active'))
      return {error:'MODULE_TAB_CHANGED'};
    const blockers=elements('[role="dialog"],.x-message-box,.bg-mask-message,.x-mask-msg');
    if(blockers.length)return blockers.every(e=>e.matches('.bg-mask-message,.x-mask-msg'))?null:{error:'MODULE_UI_BLOCKED'};

    const pkg=source.packageNode,controller=main.Items.Workspace.getActiveTab()?.Controller;
    const active=controller?.Node?.data?.node,original=source.nodeTargetWorkflowNode??source.stepWorkflowNode;
    const graph=()=>{
      const roots=exact(ref.prefix+';ModelForm;cmpDiagram');
      return controller.FController instanceof app.ModelForm&&roots.length===1
        &&controller.FController.FDiagram?.FmxGraph?.container===roots[0];
    };
    const packageIndex=crumbs.findIndex(e=>native(e)===pkg);
    if(packageIndex<0)return null;
    const packageCrumb=crumbs[packageIndex],packagePath=path.slice(0,packageIndex+1);
    const originalModule=original?.ParentNode;
    if(!(originalModule?.ParentNode===pkg&&originalModule?.FWorkflowNode===original))
      return {error:'MODULE_REQUIRES_TOP_LEVEL_SCENARIO'};

    let controls;
    if(phase==='package'){
      if(active!==original||!graph()||path.length!==packagePath.length+2||native(crumbs.at(-2))!==originalModule
        ||native(crumbs.at(-1))!==original||path.at(-1)?.label!=='Сценарий'
        ||JSON.stringify(path)!==JSON.stringify(ref.navigation_path)
        ||JSON.stringify(path)!==JSON.stringify(source.crumbs))return {error:'MODULE_SOURCE_UNVERIFIED'};
      if(path.at(-2).label===moduleName)return {workflow_ref:ref};
      controls=exact(packageCrumb.getAttribute('data-tid'));
    }else if(phase==='module'){
      if(!attempt||attempt.stage!=='package')return {error:'MODULE_OPERATION_CONFLICT'};
      if(active===original)return null;
      if(active!==pkg||path.length!==packagePath.length)return {error:'MODULE_PACKAGE_UNVERIFIED'};
      controls=elements('[data-tid^='+JSON.stringify(ref.prefix+';PackageListForm;')+']')
        .filter(e=>e.getAttribute('data-tid').includes(';headercontainer;title_')&&e.textContent.trim()===moduleName);
    }else if(phase==='scenario'){
      if(!attempt||attempt.stage!=='module')return {error:'MODULE_OPERATION_CONFLICT'};
      if(active===pkg)return null;
      if(active?.ParentNode!==pkg||!(active.FWorkflowNode instanceof app.WorkFlowTreeNode)
        ||active.FWorkflowNode.ParentNode!==active||path.length!==packagePath.length+1
        ||native(crumbs.at(-1))!==active||path.at(-1).label!==moduleName)
        return {error:'MODULE_TARGET_UNVERIFIED'};
      const branch=path.at(-1).tid.slice((ref.prefix+';cnrNaviMode;b.s_').length);
      controls=exact(ref.prefix+';ListViewForm;MapTreeForm;colNavigation_'+branch+'>Сценарий')
        .filter(e=>e.textContent.trim()==='Сценарий');
    }else{
      if(!attempt||attempt.stage!=='scenario')return {error:'MODULE_OPERATION_CONFLICT'};
      if(active===attempt.module||!graph())return null;
      if(active!==attempt.module.FWorkflowNode||native(crumbs.at(-1))!==active||native(crumbs.at(-2))!==attempt.module
        ||path.length!==packagePath.length+2||path.at(-2).label!==moduleName||path.at(-1).label!=='Сценарий')
        return {error:'MODULE_RESULT_UNVERIFIED'};
      for(const r of prep.receipts.values())if(r.workflowId===ref.workflow_id)r.phase='superseded';
      const workflowId=prep.id+'-'+(prep.sequence=(prep.sequence??0)+1);
      const old=JSON.parse(source.request);
      const verified={workflow_ref:{...ref,workflow_id:workflowId,navigation_path:path}};
      prep.receipts.set(operationId,{
        request:JSON.stringify({session:options.sessionId,intent:old.intent,packagePath:old.packagePath,workflowRef:old.workflowRef}),
        phase:'verified',workflowId,tab:source.tab,packageNode:pkg,crumbs:path,
        nodeTargetWorkflowNode:active,stepWorkflowNode:active,stepSession:connected,preserved:[],
        // Draft cleanup follows this chain back to the original package owner.
        navigationSource:source,navigationResult:verified,
      });
      return verified;
    }
    if(controls.length>1)return {error:'MODULE_CONTROL_AMBIGUOUS'};
    if(controls.length!==1)return null;
    const tid=controls[0].getAttribute('data-tid');
    if(expectedTid){
      if(tid!==expectedTid)return {error:'MODULE_CONTROL_CHANGED'};
      const receipt=attempt??{moduleSource:source,moduleName,phase:'effect_possible'};
      receipt.stage=phase;
      if(phase==='scenario')receipt.module=active;
      prep.receipts.set(operationId,receipt);
    }
    return {tid};
  },{options,phase,expectedTid});
  const wait=async phase=>{
    for(;;){
      remaining();
      const state=await inspect(phase);
      if(state?.error)throw Error(state.error);
      if(state)return state;
      await page.waitForTimeout(Math.min(100,remaining()));
    }
  };
  const result=(status,extra)=>({status,operation_id:options.operationId,action_key:'workspace.open_module_scenario',
    action_revision:'1',trace:[],effect_possible:effectPossible,cleanup_complete:status!=='AMBIGUOUS',output:{},...extra});
  try{
    for(const phase of ['package','module','scenario']){
      const observed=await wait(phase);
      if(observed.workflow_ref)return result('SUCCEEDED',{phase:'verified',error:null,output:observed});
      const control=page.locator('[data-tid='+JSON.stringify(observed.tid)+']');
      const gesture=phase==='module'?'dblclick':'click';
      await control[gesture]({trial:true,timeout:remaining()});
      remaining();
      const fresh=await inspect(phase,observed.tid);
      if(fresh?.tid!==observed.tid)throw Error(fresh?.error??'MODULE_CONTROL_CHANGED');
      effectPossible=true;
      await control[gesture]({timeout:remaining()});
    }
    return result('SUCCEEDED',{phase:'verified',error:null,output:await wait('verify')});
  }catch(error){
    const code=String(error?.message??'').match(/^MODULE_[A-Z_]+$/)?.[0]??'MODULE_SCENARIO_INTERRUPTED';
    return result(effectPossible?'AMBIGUOUS':'NOT_APPLIED',{phase:effectPossible?'verification':'preconditions',
      error:{code,message:effectPossible?'Inspect the active tab in Studio before further navigation.':'The scenario link could not be established.'}});
  }
}

export function makeModuleScenarioCode(options) {
  return `async page=>await (${openModuleScenario.toString()})(page,${JSON.stringify(options)})`;
}

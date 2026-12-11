const string = {type:'string',minLength:1};
const kinds = ['module','workflow','submodel','submodel_workflow','reports','report'];
const actionKey = 'package.open_url';
const crumb = {type:'object',additionalProperties:false,required:['tid','label'],properties:{tid:string,label:{type:'string'}}};
const workflow = {type:'object',additionalProperties:false,required:['workflow_id','tab_tid','prefix','navigation_path'],
  properties:{workflow_id:string,tab_tid:string,prefix:string,navigation_path:{type:'array',minItems:3,maxItems:32,items:crumb}}};

export const packageOpenUrlOp = {
  tool:{
    name:'dock_package_open_url',
    description:'Open an absolute or personal Studio Share URL in the prepared Loginom session. Returns the verified target, package read-only status, and a workflow reference when a scenario opens.',
    inputSchema:{type:'object',additionalProperties:false,required:['operation_id','url'],
      properties:{operation_id:{type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'},url:{...string,maxLength:8192}}},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,
    output_schema:{type:'object',additionalProperties:false,required:['document_id','target_kind','target_path','package_ref'],
      properties:{document_id:string,target_kind:{enum:kinds},target_path:string,
        package_ref:{type:'object',additionalProperties:false,required:['path','persisted','read_only'],
          properties:{path:string,persisted:{type:'boolean'},read_only:{type:'boolean'}}},
        workflow_ref:workflow,tab_tid:string}}},
  enabled:({userProfile})=>userProfile,
  connectionGuard:'in-receipt',
  prepare(request,{studioWorkspace,getStorageBinding}) {
    const {metadata,loginomUrl,requireStorageBinding}=studioWorkspace;
    const configured=new URL(loginomUrl);
    const previous=metadata.workspacePreparation;
    const state=previous?.state;
    const target=parseShareUrl(request.url,configured.origin,state?.loginom_account);
    if(!target)return {parameters:{},checkpoint:null,browserTask:{refusal:'INVALID_SHARE_URL'}};
    const checkpoint={sourceOperation:previous?.operation_id,documentId:state?.document_id,
      sessionId:metadata.sessionId,account:state?.loginom_account,build:state?.target?.loginom_build,
      origin:configured.origin,pathname:configured.pathname};
    const storage=requireStorageBinding?getStorageBinding():null;
    if(metadata.workspaceReady!==true || state?.status!=='READY' || !checkpoint.sourceOperation || !checkpoint.documentId
      || !checkpoint.sessionId || !checkpoint.account || !target.package_path || checkpoint.build!=='7.4.2'
      || requireStorageBinding && (storage?.document_id!==checkpoint.documentId || storage.session_id!==checkpoint.sessionId
        || storage.origin!==checkpoint.origin || storage.loginom_build!==checkpoint.build || storage.loginom_account!==checkpoint.account))
      return {parameters:target,checkpoint,browserTask:{refusal:'SHARE_WORKSPACE_CHANGED'}};
    return {parameters:target,checkpoint,browserTask:{...checkpoint,...target}};
  },
  browserCode:task=>`(${openShareTarget.toString()})(page,${JSON.stringify(task)})`,
  verifyCode:task=>`async page=>(${openShareTarget.toString()})(page,${JSON.stringify({...task,verifyOnly:true})})`,
  matchesPublished(previous,prepared) {
    return prepared.checkpoint?.sourceOperation===previous.id
      && prepared.checkpoint.documentId===previous.checkpoint?.documentId
      && prepared.checkpoint.account===previous.checkpoint.account
      && prepared.checkpoint.sessionId===previous.checkpoint.sessionId
      && prepared.checkpoint.origin===previous.checkpoint.origin
      && prepared.parameters.package_path===previous.parameters.package_path
      && prepared.parameters.target_path===previous.parameters.target_path;
  },
  validateReceipt(operation,outcome) {
    if(outcome.status!=='SUCCEEDED')return;
    const {target_kind,target_path,package_ref,document_id,workflow_ref,tab_tid}=outcome.output;
    if(document_id!==operation.checkpoint.documentId || target_kind!==operation.parameters.target_kind
      || target_path!==operation.parameters.target_path || package_ref.path!==operation.parameters.package_path
      || package_ref.persisted!==true || (['workflow','submodel_workflow'].includes(target_kind)!==!!workflow_ref)
      || (!workflow_ref && !tab_tid))
      throw Error('Share URL receipt differs from the admitted target');
  },
  async publish(operation,outcome,{metadata,remember,save}) {
    const previous=metadata.workspacePreparation;
    if(previous?.operation_id!==operation.checkpoint.sourceOperation
      || previous.state.document_id!==operation.checkpoint.documentId)
      throw Error('The prepared Share URL workspace changed');
    const {workflow_ref=null,package_ref,tab_tid=null}=outcome.output;
    const state={...previous.state,operation_id:operation.id,workflow_ref,package_ref,package_tab_tid:tab_tid,
      created_draft:false,ownership_verified:false,
      preserved_workflows:[],effect_possible:true,replayed:false,native_step_owner:!!workflow_ref};
    const identity=JSON.stringify({intent:'package_open_url',operation_id:operation.id});
    const previousRef=metadata.workflowRef;
    metadata.workspacePreparation={identity,operation_id:operation.id,attempted:true,effect_possible:true,state};
    metadata.workflowRef=workflow_ref;
    try { await save(); }
    catch(error) { metadata.workspacePreparation=previous; metadata.workflowRef=previousRef; throw error; }
    if(workflow_ref)remember({...state,previous_workflow_ref:previous.state.workflow_ref});
  },
  uncertainCode:'SHARE_OPEN_UNCONFIRMED',
  inspectInstruction:'Inspect the original Share URL operation before further navigation.',
};

function parseShareUrl(value,origin,account) {
  const guid='[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
  const unit='Unit[0-9]+';
  const safeSegment=part=>!!part && part!=='.' && part!=='..' && !/[\\/:\x00-\x1f\x7f]/.test(part);
  try {
    const url=new URL(value);
    if(!/^https?:\/\//i.test(value) || url.origin!==origin || url.username || url.password
      || !url.hash.startsWith('#packages/'))return null;
    const [folder,...segments]=url.hash.slice('#packages/'.length).split('/').map(decodeURIComponent);
    if((folder!=='.' && !safeSegment(folder)) || segments.some(part=>!safeSegment(part)))return null;
    const isPackageFile=part=>/\.lgp$/i.test(part);
    const fileIndex=segments.findIndex(isPackageFile);
    if(fileIndex<0 || fileIndex!==segments.findLastIndex(isPackageFile))return null;
    const target_path=segments.slice(fileIndex+1).join('/');
    const paths=[unit,unit+'/workflow',unit+'/workflow/'+guid,unit+'/workflow/'+guid+'/unit/workflow','reports','reports/'+guid];
    const index=paths.findIndex(path=>new RegExp('^'+path+'$','i').test(target_path));
    if(index<0)return null;
    const owner=folder==='.'?account:folder;
    const package_path=safeSegment(owner)?'/'+[owner,...segments.slice(0,fileIndex+1)].join('/'):null;
    return {package_path,target_path,target_kind:kinds[index]};
  } catch { return null; }
}

async function openShareTarget(page,task) {
  const receipt=(status,output,error,effect_possible=false)=>({status,output,error,effect_possible,
    action_key:'package.open_url',action_revision:'1',operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':effect_possible?'verification':'preconditions',cleanup_complete:status!=='AMBIGUOUS',trace:[]});
  if(task.refusal)return receipt('NOT_APPLIED',{}, {code:task.refusal,message:task.refusal==='INVALID_SHARE_URL'
    ? 'Supply a valid Studio Share URL from the configured Loginom origin.' : 'A prepared Studio connection is required.'});
  const result=await page.evaluate(async task=>{
    const app=globalThis.bg?.app, prep=globalThis.__loginomDockPreparationV1;
    const main=app?.Application?.FInstance?.FMainForm, map=main?.FMapTree, store=main?.FMapStore;
    const conn=map?.FServerConnection, source=prep?.receipts?.get(task.sourceOperation), owner=source?.stepSession;
    const attempt=prep?.receipts?.get(task.operationId);
    let effect=task.verifyOnly===true;
    const timeLeft=()=>{
      const ms=task.deadline-Date.now();
      if(ms<=0)throw Error('SHARE_TIMEOUT');
      return ms;
    };
    const active=()=>main.Items.Workspace.getActiveTab()?.Controller;
    const guard=()=>{
      timeLeft();
      if(location.origin!==task.origin || location.pathname!==task.pathname || globalThis.bg?.app!==app || app?.Version!==task.build
        || app.Application?.FInstance?.FMainForm!==main || main?.FMapTree!==map || main?.FMapStore!==store
        || prep!==globalThis.__loginomDockPreparationV1 || prep?.document!==document || prep.id!==task.documentId
        || prep.stepActivation || prep.connectionGuard?.get(task.sessionId)?.pending
        || [...prep.receipts.values()].some(r=>r.restore?.pending||r.restore?.replaced)
        || map.FServerConnection!==conn || conn?.Connected!==true || !conn.Session || main.FReconnecting===true
        || !owner || owner.connection!==conn || owner.account!==task.account || conn.UserName!==task.account
        || owner.nativeSession!==conn.Session || owner.remote!==conn.FRemoteSession || owner.local!==conn.FSession
        || prep.receipts.get(task.sourceOperation)!==source || JSON.parse(source.request).session!==task.sessionId
        || !(source.phase==='verified' || task.verifyOnly && attempt?.phase==='verified' && source.phase==='superseded'))
        throw Error('SHARE_WORKSPACE_CHANGED');
    };
    const visible=e=>e.isConnected && e.getBoundingClientRect().width>0 && e.getBoundingClientRect().height>0
      && getComputedStyle(e).visibility!=='hidden';
    const assertUnblocked=()=>{
      const blockers=[...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.x-message-box,.bg-mask-message,.x-mask-msg')];
      if(blockers.some(e=>{
        if(!visible(e))return false;
        const picker=e.closest('[data-tid="OpenDialogForm"]');
        const component=picker && globalThis.Ext?.getCmp?.(picker.id);
        return !(component?.el?.dom===picker && component?.hidden===true
          && [...prep.receipts.values()].some(r=>r.openDialogElement===picker && r.openDialog===component));
      }))throw Error('SHARE_UI_BLOCKED');
    };
    const bounded=async run=>{
      let timer;
      const left=timeLeft();
      try {
        return await Promise.race([
          Promise.resolve(run()),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('SHARE_TIMEOUT')),left);}),
        ]);
      } finally { clearTimeout(timer); }
    };
    const pathOf=pkg=>typeof pkg?.PackageFileName==='string' && pkg.PackageFileName
      ? '/'+pkg.PackageFileName.replaceAll('\\','/').replace(/^\/+/, '') : null;
    const packageNodes=()=>{
      const nodes=map.PackageNodes;
      if(!Number.isSafeInteger(nodes?.Count) || nodes.Count<0 || typeof nodes.Items!=='function')
        throw Error('SHARE_PACKAGE_UNVERIFIED');
      return Array.from({length:nodes.Count},(_,i)=>nodes.Items(i));
    };
    const inventory=(nodes=packageNodes())=>{
      const matches=nodes
        .filter(pkg=>pkg instanceof app.PackageTreeNode && pathOf(pkg)===task.package_path);
      if(matches.length>1)throw Error('SHARE_PACKAGE_UNVERIFIED');
      return matches[0];
    };
    const snapshot=record=>{
      guard();
      const {packageNode,targetNode}=record;
      const controller=active();
      if(inventory()!==packageNode || controller?.Node?.data?.node!==targetNode || typeof packageNode.ReadOnly!=='boolean')
        throw Error('SHARE_TARGET_UNVERIFIED');
      const tabs=[...document.querySelectorAll('[data-tid^="MF;cntMain;cntWorkspace;Workspace;t.br;tb"].x-tab-active')]
        .filter(e=>/^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(e.getAttribute('data-tid')));
      const tab=tabs[0];
      if(tabs.length!==1 || (record.phase==='verified' && record.tab!==tab))throw Error('SHARE_TARGET_UNVERIFIED');
      const tab_tid=tab.getAttribute('data-tid');
      const output={document_id:prep.id,target_kind:task.target_kind,target_path:task.target_path,
        package_ref:{path:task.package_path,persisted:true,read_only:packageNode.ReadOnly}};
      if(task.target_kind==='workflow'||task.target_kind==='submodel_workflow'){
        const prefix='MF;TF'+(tab_tid.match(/;tb(-\d+)?$/)[1]??'');
        const canvas=[...document.querySelectorAll('[data-tid='+JSON.stringify(prefix+';ModelForm;cmpDiagram')+']')];
        const model=controller.FController;
        if(!(targetNode instanceof app.WorkFlowTreeNode) || !(model instanceof app.ModelForm)
          || canvas.length!==1 || model.FDiagram?.FmxGraph?.container!==canvas[0])
          throw Error('SHARE_TARGET_UNVERIFIED');
        // Controller.Node proves the exact graph even when its breadcrumb trail is clipped.
        const crumbs=[...document.querySelectorAll('[data-tid^='+JSON.stringify(prefix+';cnrNaviMode;b.s_')+']')]
          .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent.trim()}));
        if(crumbs.length<3||crumbs.length>32||crumbs.some(c=>c.tid.length>2048||c.label.length>240))
          throw Error('SHARE_TARGET_UNVERIFIED');
        if(record.phase==='verified' && JSON.stringify(record.crumbs)!==JSON.stringify(crumbs))
          throw Error('SHARE_TARGET_UNVERIFIED');
        const workflowId=record.workflowId??prep.id+'-'+(prep.sequence=(prep.sequence??0)+1);
        Object.assign(record,{crumbs,workflowId,nodeTargetWorkflowNode:targetNode,stepWorkflowNode:targetNode});
        output.workflow_ref={tab_tid,prefix,navigation_path:crumbs,workflow_id:workflowId};
      }else output.tab_tid=tab_tid;
      record.tab=tab;
      if(source.workflowId)for(const r of prep.receipts.values())if(r!==record && r.workflowId===source.workflowId)r.phase='superseded';
      record.phase='verified';
      return output;
    };
    try {
      guard();
      assertUnblocked();
      if(task.verifyOnly){
        if(!attempt || attempt.source!==source || attempt.path!==task.target_path)throw Error('SHARE_TARGET_UNVERIFIED');
        return {output:snapshot(attempt),effect};
      }
      if(attempt || typeof main.DoOpenPackageFile!=='function' || typeof main.ShowNode!=='function')
        throw Error('SHARE_WORKSPACE_CHANGED');
      const workspace=main.Items.Workspace;
      const currentTab=workspace.getActiveTab();
      const current=currentTab?.Controller;
      const currentNode=current?.Node?.data?.node;
      const currentIsActive=()=>main.Items.Workspace===workspace && workspace.getActiveTab()===currentTab
        && currentTab?.Controller===current && current?.Node?.data?.node===currentNode;
      const packagesBefore=packageNodes();
      let pkg=inventory(packagesBefore);
      const openedByUs=!pkg;
      if(openedByUs){
        effect=true;
        const opened=await bounded(()=>main.DoOpenPackageFile(task.package_path));
        guard();
        pkg=inventory();
        if(!pkg || opened?.Node?.data?.node!==pkg)throw Error('SHARE_PACKAGE_UNVERIFIED');
      }
      let target=store.GetNodeByRef(pkg);
      if(target?.data?.node!==pkg)throw Error('SHARE_PACKAGE_UNVERIFIED');
      let targetMissing=false;
      for(const segment of task.target_path.split('/')){
        if(!target.isExpanded()){
          effect=true;
          await bounded(()=>target.expandAsync());
          guard();
        }
        const parent=target.data.node;
        const children=target.childNodes.filter(child=>child.data.node?.ParentNode===parent);
        const named=await bounded(()=>Promise.all(children.map(async child=>{
          const names=await Promise.resolve(child.data.node.GetNodeName());
          return {child,names:Array.isArray(names)?names:[names]};
        })));
        guard();
        const matches=named.filter(({names})=>names.some(name=>typeof name==='string' && name.toLowerCase()===segment.toLowerCase()));
        if(matches.length===0){
          targetMissing=true;
          break;
        }
        if(matches.length!==1 || !target.childNodes.includes(matches[0].child))throw Error('SHARE_TARGET_NOT_FOUND');
        target=matches[0].child;
      }
      assertUnblocked();
      if(inventory()!==pkg || !currentIsActive())throw Error('SHARE_WORKSPACE_CHANGED');
      if(targetMissing){
        if(openedByUs){
          const nativePackage=pkg.Package;
          const canClose=()=>nativePackage && !packagesBefore.includes(pkg) && pkg.Package===nativePackage
            && inventory()===pkg && currentIsActive()
            && pkg.HasRunningNodes?.()===false && map.HasRunningNodes?.()===false;
          if(!canClose() || typeof map.ClosePackage!=='function'
            || await bounded(()=>conn.Session.IsPackageModified(nativePackage))!==false)
            throw Error('SHARE_CLOSE_UNCONFIRMED');
          guard();
          assertUnblocked();
          if(!canClose())throw Error('SHARE_CLOSE_UNCONFIRMED');
          // Keep the native BeforeClose hook and its dirty/lock checks enabled.
          const closed=await bounded(()=>map.ClosePackage(pkg,false,true));
          guard();
          assertUnblocked();
          const inventoryRestored=()=>{
            const remaining=packageNodes();
            return !inventory(remaining) && remaining.length===packagesBefore.length
              && packagesBefore.every(node=>remaining.includes(node));
          };
          if(closed!==true || !inventoryRestored())throw Error('SHARE_CLOSE_UNCONFIRMED');
          if(!currentIsActive()){
            if(main.Items.Workspace!==workspace || !currentTab || !workspace.items?.contains?.(currentTab)
              || currentTab.Controller!==current || current?.Node?.data?.node!==currentNode)
              throw Error('SHARE_CLOSE_UNCONFIRMED');
            workspace.setActiveTab(currentTab);
            guard();
            assertUnblocked();
            if(!currentIsActive() || !inventoryRestored())throw Error('SHARE_CLOSE_UNCONFIRMED');
          }
        }
        return {targetMissing};
      }
      const record={source,path:task.target_path,phase:'effect_possible',targetNode:target.data.node,packageNode:pkg,
        boundPackagePath:task.package_path,stepSession:owner,request:JSON.stringify({session:task.sessionId})};
      prep.receipts.set(task.operationId,record);
      // Use the same native controller entry point as the navigator and the built-in share resolver.
      effect=true;
      await bounded(()=>main.ShowNode(target));
      return {output:snapshot(record),effect};
    } catch(error) {
      return {effect,code:/^SHARE_[A-Z_]+$/.test(error?.message)?error.message:'SHARE_OPEN_UNCONFIRMED'};
    }
  },task);
  if(result.output)return receipt('SUCCEEDED',result.output,null,result.effect);
  if(result.targetMissing)return receipt('NOT_APPLIED',{}, {
    code:'SHARE_TARGET_NOT_FOUND',message:'The requested target does not exist in the opened package.',
  });
  return receipt(result.effect?'AMBIGUOUS':'NOT_APPLIED',{}, {code:result.code,
    message:result.effect?'Inspect the original Share URL operation before further navigation.'
      : 'The requested target could not be verified in the prepared Studio session.'},result.effect);
}

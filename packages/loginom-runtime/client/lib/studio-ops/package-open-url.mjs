import {requireStorageDestination} from '../storage-policy.mjs';

const string = {type:'string',minLength:1};
const guid = '[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}';
const unit = 'Unit[0-9]+';
const submodel = `${unit}/workflow/${guid}(?:/unit/workflow/${guid}){0,7}`;
export const shareTargetPatterns = {
  package:'', variables:'variables', references:'references', reports:'reports', report:`reports/${guid}`,
  module:unit, workflow:`${unit}/workflow`, connections:`${unit}/connections`, vendors:`${unit}/vendors`,
  service_node:`${unit}/workflow/VariablesNode`, submodel, submodel_workflow:`${submodel}/unit/workflow`,
};
export const shareTargetKinds = Object.keys(shareTargetPatterns);
const actionKey = 'package.open_url';
const crumb = {type:'object',additionalProperties:false,required:['tid','label'],properties:{tid:string,label:{type:'string'}}};
const workflow = {type:'object',additionalProperties:false,required:['workflow_id','tab_tid','prefix','navigation_path'],
  properties:{workflow_id:string,tab_tid:string,prefix:string,navigation_path:{type:'array',minItems:3,maxItems:32,items:crumb}}};

export const packageOpenUrlOp = {
  tool:{
    name:'dock_package_open_url',
    description:'Open an absolute or personal Studio Share URL in the prepared Loginom session. If the session is not prepared, first call dock_prepare with intent="new_draft" (the empty draft closes automatically). Do not extract a path from the URL for open_package. Returns the verified target, package read-only status, and a workflow reference when a scenario opens.',
    inputSchema:{type:'object',additionalProperties:false,required:['operation_id','url'],
      properties:{operation_id:{type:'string',pattern:'^[A-Za-z0-9_.:-]{1,128}$'},url:{...string,maxLength:8192}}},
    annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:true,openWorldHint:false},
  },
  action:{action_key:actionKey,revision:'1',capability:actionKey,timeout_ms:30_000,
    output_schema:{type:'object',additionalProperties:false,required:['document_id','target_kind','target_path','package_ref'],
      properties:{document_id:string,target_kind:{enum:shareTargetKinds},target_path:{type:'string',minLength:0},
        package_ref:{type:'object',additionalProperties:false,required:['path','persisted','read_only'],
          properties:{path:string,persisted:{type:'boolean'},read_only:{type:'boolean'}}},
        workflow_ref:workflow,tab_tid:string,
        read_only_warning:{type:'object',additionalProperties:false,required:['heading','text','source'],
          properties:{heading:{type:'string'},text:string,source:{enum:['toast','msgbox']}}}}}},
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
    if(state?.created_draft===true && state.ownership_verified===true
      && state.package_ref?.persisted===false && state.package_ref.path===null)
      checkpoint.draftTabTid=state.workflow_ref?.tab_tid;
    const storage=requireStorageBinding?getStorageBinding():null;
    if(metadata.workspaceReady!==true || state?.status!=='READY' || !checkpoint.sourceOperation || !checkpoint.documentId
      || !checkpoint.sessionId || !checkpoint.account || !target.package_path || checkpoint.build!=='7.4.2'
      || requireStorageBinding && (storage?.document_id!==checkpoint.documentId || storage.session_id!==checkpoint.sessionId
        || storage.origin!==checkpoint.origin || storage.loginom_build!==checkpoint.build || storage.loginom_account!==checkpoint.account))
      return {parameters:target,checkpoint,browserTask:{refusal:'SHARE_WORKSPACE_CHANGED'}};
    if(requireStorageBinding){
      try { requireStorageDestination(target.package_path,storage.directories,'packages'); }
      catch { return {parameters:target,checkpoint,browserTask:{refusal:'SHARE_PACKAGE_PATH_REFUSED'}}; }
    }
    return {parameters:target,checkpoint,browserTask:{...checkpoint,...target}};
  },
  browserCode:task=>`(${openShareTarget.toString()})(page,${JSON.stringify(task)})`,
  verifyCode:task=>`async page=>(${openShareTarget.toString()})(page,${JSON.stringify({...task,verifyOnly:true})})`,
  matchesPublished(previous,prepared) {
    return !prepared.browserTask.refusal && prepared.checkpoint?.sourceOperation===previous.id
      && prepared.checkpoint.documentId===previous.checkpoint?.documentId
      && prepared.checkpoint.account===previous.checkpoint.account
      && prepared.checkpoint.sessionId===previous.checkpoint.sessionId
      && prepared.checkpoint.origin===previous.checkpoint.origin
      && prepared.parameters.package_path===previous.parameters.package_path
      && prepared.parameters.target_path===previous.parameters.target_path;
  },
  validateReceipt(operation,outcome) {
    if(outcome.status!=='SUCCEEDED')return;
    const {target_kind,target_path,package_ref,document_id,workflow_ref,tab_tid,read_only_warning}=outcome.output;
    if(document_id!==operation.checkpoint.documentId || target_kind!==operation.parameters.target_kind
      || target_path!==operation.parameters.target_path || package_ref.path!==operation.parameters.package_path
      || package_ref.persisted!==true || (['workflow','submodel_workflow'].includes(target_kind)!==!!workflow_ref)
      || (!workflow_ref && !tab_tid) || (read_only_warning && !package_ref.read_only)
      || (outcome.trace.some(step=>step.event==='draft_package_replaced') && !operation.checkpoint.draftTabTid))
      throw Error('Share URL receipt differs from the admitted target');
  },
  async publish(operation,outcome,{metadata,remember,save,onDraftPackageReplaced}) {
    const previous=metadata.workspacePreparation;
    if(previous?.operation_id!==operation.checkpoint.sourceOperation
      || previous.state.document_id!==operation.checkpoint.documentId)
      throw Error('The prepared Share URL workspace changed');
    const {workflow_ref=null,package_ref,tab_tid=null}=outcome.output;
    const state={...previous.state,operation_id:operation.id,workflow_ref,package_ref,package_tab_tid:tab_tid??workflow_ref?.tab_tid??null,
      created_draft:false,ownership_verified:false,
      preserved_workflows:[],effect_possible:true,replayed:false,native_step_owner:!!workflow_ref};
    const identity=JSON.stringify({intent:'package_open_url',operation_id:operation.id});
    const previousRef=metadata.workflowRef;
    metadata.workspacePreparation={identity,operation_id:operation.id,attempted:true,effect_possible:true,state};
    metadata.workflowRef=workflow_ref;
    try { await save(); }
    catch(error) { metadata.workspacePreparation=previous; metadata.workflowRef=previousRef; throw error; }
    if(outcome.trace.some(step=>step.event==='draft_package_replaced'))onDraftPackageReplaced?.(state);
    if(workflow_ref)remember({...state,previous_workflow_ref:previous.state.workflow_ref});
  },
  uncertainCode:'SHARE_OPEN_UNCONFIRMED',
  inspectInstruction:'Inspect the original Share URL operation before further navigation.',
};

export function parseShareUrl(value,origin,account,patterns=shareTargetPatterns) {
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
    const target_kind=Object.keys(patterns).find(kind=>new RegExp('^'+patterns[kind]+'$','i').test(target_path));
    if(!target_kind)return null;
    const owner=folder==='.'?account:folder;
    const package_path=safeSegment(owner)?'/'+[owner,...segments.slice(0,fileIndex+1)].join('/'):null;
    return {package_path,target_path,target_kind};
  } catch { return null; }
}

async function openShareTarget(page,task) {
  const receipt=(status,output,error,effect_possible=false,trace=[])=>({status,output,error,effect_possible,
    action_key:'package.open_url',action_revision:'1',operation_id:task.operationId,
    phase:status==='SUCCEEDED'?'verified':effect_possible?'verification':'preconditions',cleanup_complete:status!=='AMBIGUOUS',trace});
  if(task.refusal){
    const messages={
      INVALID_SHARE_URL:'Supply a valid Studio Share URL from the configured Loginom origin.',
      SHARE_PACKAGE_PATH_REFUSED:'The Share URL must point to a package in the selected Loginom package directory.',
      SHARE_WORKSPACE_CHANGED:'A prepared Studio connection is required.',
    };
    return receipt('NOT_APPLIED',{}, {code:task.refusal,message:messages[task.refusal]});
  }
  const result=await page.evaluate(async task=>{
    const app=globalThis.bg?.app, prep=globalThis.__loginomDockPreparationV1;
    const main=app?.Application?.FInstance?.FMainForm, map=main?.FMapTree, store=main?.FMapStore;
    const conn=map?.FServerConnection, source=prep?.receipts?.get(task.sourceOperation), owner=source?.stepSession;
    const attempt=prep?.receipts?.get(task.operationId);
    let effect=task.verifyOnly===true;
    let rollback, blocker;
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
    const isBlocking=e=>{
      if(!visible(e))return false;
      const picker=e.closest('[data-tid="OpenDialogForm"]');
      const component=picker && globalThis.Ext?.getCmp?.(picker.id);
      return !(component?.el?.dom===picker && component?.hidden===true
        && [...prep.receipts.values()].some(r=>r.openDialogElement===picker && r.openDialog===component));
    };
    const blockingMask=mask=>{
      if(!isBlocking(mask))return false;
      if(mask.matches('.x-mask-msg'))return true;
      if(mask.matches('.x-mask'))
        return !!mask.textContent?.trim() || mask.parentElement===document.body
          || mask.parentElement?.getAttribute('data-tid')==='MF';
      // The old tab can retain this class until its verified draft is closed.
      return !/^MF;TF(?:-\d+)?(?:;[A-Za-z]+Form)?$/.test(mask.getAttribute('data-tid')??'');
    };
    const blockingWindows=()=>[...document.querySelectorAll('[role="dialog"],.x-window,.bg-dialog,.x-message-box,.x-toast,[data-tid="toast"],[data-tid^="toast-"]')]
      .filter(e=>isBlocking(e) && (e.matches('[role="dialog"],.x-window,.bg-dialog,.x-message-box,.x-toast')
        || /^toast(?:-\d+)?$/.test(e.getAttribute('data-tid')??'')));
    const uiBlocked=box=>{
      const className=['x-message-box','x-window','bg-dialog','x-toast'].find(name=>box.classList.contains(name));
      const tid=box.getAttribute('data-tid');
      const safeTid=/^[A-Za-z][A-Za-z0-9;_.-]{0,95}$/.test(tid??'') && !/\.lgp\b/i.test(tid);
      blocker??=(className?'.'+className:'[role="dialog"]')+(safeTid?' data-tid='+tid:'');
      return Error('SHARE_UI_BLOCKED');
    };
    const dismissOpenWarning=box=>{
      const component=globalThis.Ext?.getCmp?.(box.id);
      if(component?.el?.dom!==box)return false;
      const toastTid=box.getAttribute('data-tid')??'';
      const toast=/^toast(?:-\d+)?$/.test(toastTid);
      if(toast ? component.$className!=='Ext.window.Toast' || box.matches('.bg-notify-msg-color-error')
        : !box.matches('.x-message-box') || component.$className!=='Ext.window.MessageBox')return false;
      const fields=[...box.querySelectorAll('input,textarea,select')];
      if(toast){
        if(fields.length)return false;
        const parts=suffix=>box.querySelectorAll(`[data-tid="${toastTid};${suffix}"]`);
        const [title,...otherTitles]=parts('p.h;p.t');
        const bodies=[...parts('cnt;cnt;cmp'),...parts('cnt;cnt;MessagesView')].filter(visible);
        const text=bodies.map(body=>body.innerText.trim()).find(Boolean);
        if(!title || otherTitles.length || !visible(title) || !text) return false;
        const heading=title.innerText.trim();
        const russian=`Пакет "${task.package_path}" открыт только на чтение, потому что он уже открыт другим пользователем, либо к файлу есть доступ только на чтение. Сохранение возможно только под другим именем.`;
        const english=`Package "${task.package_path}" was opened as read-only because it is already open by another user or the file is read-only. Saving is only possible under a different name.`;
        if(!(heading==='Предупреждение' && text===russian || heading==='Warning' && text===english))return false;
        if(box.innerText.replace(/\s+/g,' ').trim()!==`${heading} ${text}`.replace(/\s+/g,' '))return false;
        const [close,...duplicates]=parts('p.h;close');
        if(!close || duplicates.length || !visible(close)
          || close.closest(':disabled,[aria-disabled="true"],.x-item-disabled,.x-btn-disabled,.x-tool-disabled'))return false;
        if([...box.querySelectorAll('button,[role="button"],a[href],.x-btn,.x-tool')].some(control=>control!==close))return false;
        const dismissal={box,component,config:component.cfg,cancelled:false,warning:{heading,text,source:'toast'}};
        close.click();
        return dismissal;
      }
      const message=component.msg?.el?.dom??box.querySelector('.x-window-text,.x-message-box-text,.bg-error-messages')
        ??component.body?.dom;
      if(!message || !box.contains(message) || !visible(message))return false;
      const text=message.innerText.replace(/\s+/g,' ').trim();
      const readOnly=/только\s+(?:(?:для|на)\s+)?чтени[ея]|\bread[ -]?only\b/i.test(text);
      const locked=/заблокирован|занят|открыт\s+другим|\blocked\b/i.test(text);
      if(!/пакет|\bpackage\b/i.test(text) || !readOnly && !locked || /сохран|\bsav(?:e|ing)\b/i.test(box.innerText))return false;
      const question=text.endsWith('?');
      if(fields.some(visible))return false;
      const buttons=[...box.querySelectorAll('button,[role="button"],.x-btn,[data-tid^="msgbox;tlb;"]')]
        .filter(button=>visible(button) && !button.closest('.x-tool'));
      const ok='msgbox;tlb;ok', cancel='msgbox;tlb;cancel';
      const tid=question?cancel:ok;
      const button=buttons.find(button=>button.getAttribute('data-tid')===tid);
      if(!button || button.matches(':disabled,[aria-disabled="true"],.x-item-disabled,.x-btn-disabled'))return false;
      const otherButtons=buttons.filter(other=>other!==button);
      if(question ? !readOnly || otherButtons.length>1 || otherButtons.some(other=>other.getAttribute('data-tid')!==ok)
        : otherButtons.length>0)return false;
      const heading=box.querySelector('[data-tid="msgbox;p.h;p.t"],.x-title-text')?.innerText.trim()??'';
      const dismissal={box,component,config:component.cfg,cancelled:question,warning:{heading,text,source:'msgbox'}};
      button.click();
      return dismissal;
    };
    const waitUnblocked=async(opening,until=task.deadline)=>{
      while(true){
        guard();
        const windows=blockingWindows();
        if(windows.length){
          const [box]=windows;
          if(!opening || windows.length!==1)throw uiBlocked(box);
          const dismissed=opening.dismissed;
          if(dismissed){
            if(box!==dismissed.box || dismissed.component.cfg!==dismissed.config)throw uiBlocked(box);
          }else{
            opening.dismissed=dismissOpenWarning(box);
            if(!opening.dismissed)throw uiBlocked(box);
          }
        }else if(!opening?.pending && ![...document.querySelectorAll('.bg-mask-message,.x-mask,.x-mask-msg')].some(blockingMask))return;
        const remaining=until-Date.now();
        if(remaining<=0)throw Error('SHARE_TIMEOUT');
        await new Promise(resolve=>setTimeout(resolve,Math.min(25,remaining)));
      }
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
      const packages=packageNodes();
      if(inventory(packages)!==packageNode || record.draftReplaced && packages.length!==1
        || controller?.Node?.data?.node!==targetNode || typeof packageNode.ReadOnly!=='boolean')
        throw Error('SHARE_TARGET_UNVERIFIED');
      const tabs=[...document.querySelectorAll('[data-tid^="MF;cntMain;cntWorkspace;Workspace;t.br;tb"].x-tab-active')]
        .filter(e=>/^MF;cntMain;cntWorkspace;Workspace;t\.br;tb(?:-\d+)?$/.test(e.getAttribute('data-tid')));
      const tab=tabs[0];
      if(tabs.length!==1 || (record.tab && record.tab!==tab))throw Error('SHARE_TARGET_UNVERIFIED');
      const tab_tid=tab.getAttribute('data-tid');
      const output={document_id:prep.id,target_kind:task.target_kind,target_path:task.target_path,
        package_ref:{path:task.package_path,persisted:true,read_only:packageNode.ReadOnly}};
      if(packageNode.ReadOnly && record.readOnlyWarning)output.read_only_warning=record.readOnlyWarning;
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
      return output;
    };
    try {
      await waitUnblocked();
      if(task.verifyOnly){
        if(attempt?.phase!=='verified' || attempt.source!==source || attempt.path!==task.target_path)throw Error('SHARE_TARGET_UNVERIFIED');
        return {output:snapshot(attempt),effect,draftReplaced:attempt.draftReplaced};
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
      let nativePackage=pkg?.Package;
      const openedByUs=!pkg;
      let readOnlyWarning;
      const draft=source.packageNode, nativeDraft=draft?.Package;
      const draftIsSafe=()=>{
        const model=current?.FController, diagram=model?.FDiagram;
        const nodes=diagram?.FNodes?.FCollection, links=diagram?.FLinks?.FCollection;
        return main.Items.Workspace===workspace && currentTab?.Controller===current && current?.Node?.data?.node===currentNode
          && source.tab?.isConnected && source.tab.getAttribute('data-tid')===task.draftTabTid
          && draft instanceof app.PackageTreeNode && nativeDraft && draft.Package===nativeDraft && pathOf(draft)===null
          && currentNode===source.stepWorkflowNode && model instanceof app.ModelForm
          && Array.isArray(nodes) && (nodes.length===0 || nodes.length===1 && nodes[0]?.FIconCls==='bg-vendor-icon-modelvariables')
          && Array.isArray(links) && links.length===0
          && draft.HasRunningNodes?.()===false && map.HasRunningNodes?.()===false;
      };
      const openedInventoryMatches=()=>{
        const packages=packageNodes();
        return packages.length===2 && packages.includes(draft) && inventory(packages)===pkg;
      };
      const inventoryRestored=()=>{
        const remaining=packageNodes();
        return remaining.length===1 && remaining[0]===draft && draft.Package===nativeDraft && pathOf(draft)===null;
      };
      const closeOpenedPackage=async()=>{
        rollback=null;
        await waitUnblocked();
        const canClose=()=>nativePackage && !packagesBefore.includes(pkg) && pkg.Package===nativePackage
          && openedInventoryMatches() && main.Items.Workspace===workspace
          && draft.Package===nativeDraft && pathOf(draft)===null
          && pkg.HasRunningNodes?.()===false && map.HasRunningNodes?.()===false;
        if(!canClose() || await bounded(()=>conn.Session.IsPackageModified(nativePackage))!==false)
          throw Error('SHARE_CLOSE_UNCONFIRMED');
        await waitUnblocked();
        if(!canClose())throw Error('SHARE_CLOSE_UNCONFIRMED');
        // Keep the native BeforeClose hook and its dirty/lock checks enabled.
        const closed=await bounded(()=>map.ClosePackage(pkg,false,true));
        await waitUnblocked();
        if(closed!==true || !inventoryRestored())throw Error('SHARE_CLOSE_UNCONFIRMED');
        if(!currentIsActive()){
          if(main.Items.Workspace!==workspace || !currentTab || !workspace.items?.contains?.(currentTab)
            || currentTab.Controller!==current || current?.Node?.data?.node!==currentNode)
            throw Error('SHARE_CLOSE_UNCONFIRMED');
          workspace.setActiveTab(currentTab);
          await waitUnblocked();
        }
        if(!currentIsActive() || !inventoryRestored())throw Error('SHARE_CLOSE_UNCONFIRMED');
      };
      if(openedByUs){
        if(!task.draftTabTid || JSON.parse(source.request).intent!=='new_draft' || source.packageInventoryBefore!==0
          || packagesBefore.length!==1 || packagesBefore[0]!==draft || !draftIsSafe() || typeof map.ClosePackage!=='function'
          || await bounded(()=>conn.Session.IsPackageModified(nativeDraft))!==false)
          throw Error('SHARE_PACKAGE_SWITCH_REFUSED');
        await waitUnblocked();
        const packages=packageNodes();
        if(packages.length!==1 || packages[0]!==draft || !currentIsActive() || !draftIsSafe())
          throw Error('SHARE_PACKAGE_SWITCH_REFUSED');
        effect=true;
        // Native Open can wait for an answer before settling its promise.
        const opening={pending:true};
        Promise.resolve().then(()=>main.DoOpenPackageFile(task.package_path)).then(
          opened=>Object.assign(opening,{pending:false,opened}),
          error=>Object.assign(opening,{pending:false,error}),
        );
        try {
          await waitUnblocked(opening);
        } finally {
          if(opening.opened?.Node?.data?.node){
            pkg=inventory();
            if(pkg && opening.opened.Node.data.node===pkg && openedInventoryMatches()){
              nativePackage=pkg.Package;
              rollback=closeOpenedPackage;
            }
          }
        }
        if(opening.dismissed?.cancelled){
          if(rollback)await rollback();
          if(inventoryRestored() && currentIsActive())
            return {effect:false,code:'SHARE_OPEN_CANCELLED'};
        }
        if(opening.error)throw opening.error;
        readOnlyWarning=opening.dismissed?.warning;
        if(!rollback)throw Error('SHARE_PACKAGE_UNVERIFIED');
      }else if(pkg!==draft)throw Error('SHARE_PACKAGE_SWITCH_REFUSED');
      let target=store.GetNodeByRef(pkg);
      if(target?.data?.node!==pkg)throw Error('SHARE_PACKAGE_UNVERIFIED');
      let targetMissing=false;
      for(const segment of task.target_path ? task.target_path.split('/') : []){
        if(!target.isExpanded()){
          effect=true;
          await bounded(()=>target.expandAsync());
          await waitUnblocked();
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
      await waitUnblocked();
      if(inventory()!==pkg || main.Items.Workspace!==workspace || !openedByUs && !currentIsActive())
        throw Error('SHARE_WORKSPACE_CHANGED');
      if(targetMissing){
        if(openedByUs)await closeOpenedPackage();
        return {targetMissing};
      }
      const record={source,path:task.target_path,phase:'effect_possible',targetNode:target.data.node,packageNode:pkg,readOnlyWarning,
        boundPackagePath:task.package_path,stepSession:owner,request:JSON.stringify({session:task.sessionId})};
      prep.receipts.set(task.operationId,record);
      const showTarget=async()=>{
        effect=true;
        await bounded(()=>main.ShowNode(target));
        await waitUnblocked();
      };
      // PackageListForm's tree listener can throw if the draft is closed after showing the root.
      const closeDraftBeforeShow=openedByUs && !task.target_path;
      if(!closeDraftBeforeShow)await showTarget();
      if(openedByUs){
        const clean=draftIsSafe() && await bounded(()=>conn.Session.IsPackageModified(nativeDraft))===false;
        await waitUnblocked();
        if(!clean || !draftIsSafe()){
          await closeOpenedPackage();
          prep.receipts.delete(task.operationId);
          return {effect:false,code:'SHARE_PACKAGE_SWITCH_REFUSED'};
        }
        if(!nativePackage || pkg.Package!==nativePackage || !openedInventoryMatches())throw Error('SHARE_CLOSE_UNCONFIRMED');
        if(!closeDraftBeforeShow)snapshot(record);
        rollback=null;
        const closed=await bounded(()=>map.ClosePackage(draft,false,true));
        await waitUnblocked();
        if(closed!==true)throw Error('SHARE_CLOSE_UNCONFIRMED');
        record.draftReplaced=true;
      }
      if(closeDraftBeforeShow){
        target=store.GetNodeByRef(pkg);
        if(target?.data?.node!==pkg)throw Error('SHARE_TARGET_UNVERIFIED');
        await showTarget();
      }
      const settleUntil=Math.min(task.deadline,Date.now()+(closeDraftBeforeShow?500:0));
      let output;
      while(!output){
        try {
          output=snapshot(record);
        } catch(error) {
          const remaining=settleUntil-Date.now();
          if(remaining<=0 || error?.message!=='SHARE_TARGET_UNVERIFIED')throw error;
          await new Promise(resolve=>setTimeout(resolve,Math.min(25,remaining)));
          await waitUnblocked(undefined,settleUntil);
        }
      }
      if(source.workflowId)for(const r of prep.receipts.values())if(r!==record && r.workflowId===source.workflowId)r.phase='superseded';
      record.phase='verified';
      return {output,effect,draftReplaced:record.draftReplaced};
    } catch(error) {
      if(rollback){
        try {
          await rollback();
          prep.receipts.delete(task.operationId);
          effect=false;
        } catch { /* Cleanup is still unconfirmed. */ }
      }
      const code=blocker?'SHARE_UI_BLOCKED':/^SHARE_[A-Z_]+$/.test(error?.message)?error.message:'SHARE_OPEN_UNCONFIRMED';
      return {effect,code,blocker};
    }
  },task);
  if(result.output)return receipt('SUCCEEDED',result.output,null,result.effect,
    result.draftReplaced?[{event:'draft_package_replaced'}]:[]);
  if(result.targetMissing)return receipt('NOT_APPLIED',{}, {
    code:'SHARE_TARGET_NOT_FOUND',message:'The requested target does not exist in the opened package.',
  });
  return receipt(result.effect?'AMBIGUOUS':'NOT_APPLIED',{}, {code:result.code,
    message:result.blocker?'Studio UI is blocked by '+result.blocker+'.'
      :result.effect?'Inspect the original Share URL operation before further navigation.'
      :result.code==='SHARE_PACKAGE_SWITCH_REFUSED'?'Open the target package directly or close the current package after preserving your changes.'
      :result.code==='SHARE_OPEN_CANCELLED'?'Studio asked whether to open the package read-only. The prompt was cancelled.'
      : 'The requested target could not be verified in the prepared Studio session.'},result.effect);
}

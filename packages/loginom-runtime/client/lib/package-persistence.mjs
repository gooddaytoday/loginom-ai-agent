export function findSaveOutcome(result) {
 const key=result?.action_key;
 const outcome=key==='operation.inspect'?result.output?.outcome
  :key==='operation.recover'?result.output?.original_outcome:result;
 return ['package.save_as','package.save_checkpoint'].includes(outcome?.action_key)?outcome:undefined;
}

// Read-only follow-up to a confirmed save. Never alters the save receipt or
// discards changes; a reopened package can already be dirty in Loginom.
export function makeSavedPackageStateCode(options) {
 const {sessionId,documentId,account,packagePath,loginomUrl,loginomBuild}=options;
 if(![sessionId,documentId,account].every(v=>typeof v==='string'&&v.length>0&&v.length<=200)
  ||loginomBuild!=='7.4.2'||typeof packagePath!=='string'||!/^\/(?:[^/\\\x00-\x1f]+\/)*[^/\\\x00-\x1f]+\.lgp$/.test(packagePath)
  ||packagePath.split('/').some(p=>p==='.'||p==='..'))throw Error('Exact saved package identity required');
 const url=new URL(loginomUrl);if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Invalid saved package origin');
 return `async page=>page.evaluate(${readSavedPackageState.toString()},${JSON.stringify({sessionId,documentId,account,packagePath,origin:url.origin,loginomBuild})})`;
}
export function readSavedPackageState(o) {
 return (async()=>{
  const need=(v,message)=>{if(!v)throw Error(message);};
  const normalize=p=>typeof p==='string'&&p?'/'+p.replaceAll('\\','/').replace(/^\/+/, ''):null;
  const snapshot=()=>{
   const app=globalThis.bg?.app,f=app?.Application?.FInstance?.FMainForm,m=f?.FMapTree,prep=globalThis.__loginomDockPreparationV1;
   need(location.origin===o.origin&&app?.Version===o.loginomBuild&&prep?.document===document&&prep.id===o.documentId,'Saved package document changed');
   const connection=m?.FServerConnection;
   need(connection?.Connected===true&&connection.UserName===o.account,'Saved package account changed');
   const session=connection.Session;
   if(o.saveOwnerId!==undefined||o.checkSaveOwnerOnly){
    const pinned=prep.saveConnectionGuard,owner=pinned?.owner;
    need(typeof o.saveOwnerId==='string'&&pinned?.key===o.sessionId+'/'+o.saveOwnerId&&owner?.document===document&&owner.connection===connection
     &&owner.remote===connection.FRemoteSession&&owner.session===connection.FSession
     &&session&&session===pinned.readSession&&f.FReconnecting!==true,'Original Save native session changed');
   }
   if(o.checkSaveOwnerOnly)return;
   need(prep.receipts instanceof Map&&[...prep.receipts.values()].some(r=>{try{return JSON.parse(r.request).session===o.sessionId;}catch{return false;}}),'Saved package session changed');
   const card=f.Items.Workspace.getActiveTab();let n=card?.Controller?.Node?.data?.node,pack;const seen=new Set();
   for(let i=0;n&&i<32&&!seen.has(n);i++,n=n.ParentNode){seen.add(n);if(n instanceof app.PackageTreeNode){pack=n;break;}}
   const reload=o.reloadOperationId!==undefined;
   need(pack&&normalize(pack.PackageFileName)===o.packagePath
     &&pack.ReadOnly===(reload?o.expectedReadOnly:false),'Active saved package changed');
   if(reload){
    const receipt=prep.receipts.get(o.reloadOperationId);
    need(typeof o.expectedReadOnly==='boolean'&&f.FReconnecting!==true&&m.PackageNodes.Count===1
      &&receipt?.phase==='verified'&&JSON.parse(receipt.request).session===o.sessionId
      &&receipt.packageNode===pack&&pack.Package&&receipt.openConnection===connection
      &&receipt.openServerSession===session,'Reopened saved package identity changed');
   }
   let checkpointOwner;
   if(o.checkpointOwner){
    const {tabTid,workflowIds}=o.checkpointOwner;
    const tabs=document.querySelectorAll('[data-tid='+JSON.stringify(tabTid)+']');
    const tab=tabs[0];
    need(f.FReconnecting!==true&&tabs.length===1&&tab.isConnected&&tab.classList.contains('x-tab-active'),
      'Prepared checkpoint tab changed');
    checkpointOwner=[...prep.receipts.values()].find(r=>r.phase==='verified'&&workflowIds.includes(r.workflowId)
      &&r.packageNode===pack&&r.tab===tab&&r.nodeTargetWorkflowNode===card?.Controller?.Node?.data?.node
      &&r.stepSession?.connection===connection&&r.stepSession.nativeSession===session
      &&JSON.parse(r.request).session===o.sessionId);
    need(checkpointOwner,'Prepared checkpoint owner changed');
   }
   const matches=Array.from({length:m.PackageNodes.Count},(_,i)=>m.PackageNodes.Items(i)).filter(p=>p===pack);
   need(matches.length===1&&pack.HasRunningNodes()===false,'Saved package inventory or execution changed');
   return {prep,card,pack,proxy:pack.Package,connection,session,count:m.PackageNodes.Count,checkpointOwner};
  };
  const before=snapshot();
  if(o.checkSaveOwnerOnly)return;
  if(o.restNormalization){
   const saved=before.prep.savedPackageReopen;
   need(saved?.path===o.packagePath&&saved.packageNode===before.pack&&saved.connection===before.connection
    &&saved.serverSession===before.session,'Saved reopen native owner changed');
  }
  const checkOwner=()=>{
   const after=snapshot();
   need(Object.keys(before).every(k=>before[k]===after[k]),'Saved package changed during read');
  };
  const read=async()=>{
   const value=await before.session.IsPackageModified(before.proxy);
   checkOwner();
   need(typeof value==='boolean','Saved package modified state unavailable');
   return value;
  };
  let modified=await read();
  // The Save menu can disappear before the server clears the modified flag.
  while(modified&&o.cleanDeadline!==undefined&&Date.now()<o.cleanDeadline){
   await new Promise(resolve=>setTimeout(resolve,Math.min(100,o.cleanDeadline-Date.now())));
   if(Date.now()>=o.cleanDeadline)break;
   checkOwner();
   modified=await read();
  }
  // Confirm once after polling, while the original native owner can still be checked.
  if(modified&&o.cleanDeadline!==undefined&&Date.now()<o.confirmationDeadline){
   checkOwner();
   const remaining=o.confirmationDeadline-Date.now();
   if(remaining>0){
    let timer;
    try{
     const expired=new Promise(resolve=>{timer=setTimeout(()=>resolve(true),remaining);});
     const confirmed=await Promise.race([read(),expired]);
     if(Date.now()<o.confirmationDeadline)modified=confirmed;
    }finally{clearTimeout(timer);}
   }
  }
  return {version:1,session_id:o.sessionId,document_id:o.documentId,account:o.account,package_path:o.packagePath,
   modified,observation:'after_confirmed_save',read_only:true,persisted_content_verified:false};
 })();
}
export function parseSavedPackageState(response,expected) {
 if(response?.isError)throw Error('Saved package state read failed');
 for(const block of response?.content??[]){
  if(block.type!=='text')continue;let v;try{v=JSON.parse(block.text.match(/^### Result\n([\s\S]*?)(?:\n### |$)/)?.[1]??block.text);}catch{continue;}
  if(v?.version===1&&v.session_id===expected.sessionId&&v.document_id===expected.documentId&&v.account===expected.account
   &&v.package_path===expected.packagePath&&typeof v.modified==='boolean'&&v.observation==='after_confirmed_save'
   &&v.read_only===true&&v.persisted_content_verified===false)return v;
 }
 throw Error('Bound saved package state missing');
}
export function savedPackageStateAdvice(state,outcome) {
 const path=outcome.output?.package_ref?.path;
 if(outcome.status!=='SUCCEEDED'||!['package.save_as','package.save_checkpoint'].includes(outcome.action_key)
  ||state.package_path!==path||typeof state.modified!=='boolean')throw Error('Confirmed matching save required');
 return {kind:'dock_saved_package_state',save_operation_id:outcome.operation_id,package_path:path,modified:state.modified,
  persisted_content_verified:false,
  ...(state.modified?{next_step:{tool:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'}},
   instruction:'Loginom reports unsaved changes after this completed save/reopen. Before finishing, save this same owned package using the checkpoint operation with a NEW operation_id. Do not discard the changes or repeat save_as. This read does not audit persisted calculations.'}}
   :{instruction:'The saved package is clean. A save does not end the work: if steps of the request or the plan remain, continue with the next one in this workflow now. When all of them are done, report from the verified outcome receipts and exports. Reopening can clear active outputs. Execute again only for a requested fresh calculation.'})};
}

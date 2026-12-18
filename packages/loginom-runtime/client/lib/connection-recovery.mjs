// Restore only the original native session, through its observed 7.4.2 UI.
// Native references stay in the prepared document; none enter logs or receipts.
// This guard never retries the caller's code or clears an operation checkpoint.
// Passive diagnostics: reading cached flags does not call Loginom or keep its
// server session alive. Browser teardown owns the interval's lifetime.
export function connectionTimelineScript(url) {
 return `(${function(origin){
  if(location.origin!==origin||globalThis.__loginomConnectionTimelineV1)return;
  const timeline=globalThis.__loginomConnectionTimelineV1={samples:[],dropped:0};let previous;
  const sample=()=>{
   const form=globalThis.bg?.app?.Application?.FInstance?.FMainForm,c=form?.FMapTree?.FServerConnection;
   const flags={connected:typeof c?.Connected==='boolean'?c.Connected:null,reconnecting:form?.FReconnecting===true,
    remote_session:!!c?.FRemoteSession,local_session:!!c?.FSession,
    restore_prompt:[...document.querySelectorAll('[data-tid^="msgbox"]')].some(e=>/^msgbox(?:-\d+)?;p\.h;p\.t$/.test(e.getAttribute('data-tid')??'')&&e.checkVisibility({checkVisibilityCSS:true})&&e.textContent?.trim()==='Восстановление сессии')};
   const signature=JSON.stringify(flags);if(signature===previous)return;previous=signature;
   if(timeline.samples.length<128)timeline.samples.push({at:Date.now(),...flags});else timeline.dropped++;
  };
  sample();setInterval(sample,1000);
 }.toString()})(${JSON.stringify(new URL(url).origin)})`;
}

export async function guardLoginomConnection(page, binding, storage) {
 const storageSession=storage?.mode??storage, saveId=storage?.saveId;
 const inspect=mode=>page.evaluate(({b,mode,storageSession,saveId})=>{
  const prep=globalThis.__loginomDockPreparationV1,app=globalThis.bg?.app;
  const form=app?.Application?.FInstance?.FMainForm,map=form?.FMapTree,c=map?.FServerConnection;
  const same=location.origin===b.origin&&app?.Version===b.loginom_build
   &&prep?.id===b.document_id&&c?.UserName===b.loginom_account;
  if(!same)return {reason:'identity'};
  const connected=c.Connected===true;
  if(storageSession==='node-output-read'||storageSession==='save-cleanup-read')
   return connected&&form.FReconnecting!==true?{connected:true}:{reason:'disconnected'};
  const packages=map.PackageNodes;
  const proof=!!c.FRemoteSession&&!!c.FSession&&Number.isInteger(packages?.Count)&&packages.Count<=32;
  const current=proof?Array.from({length:packages.Count},(_,i)=>{const node=packages.Items(i);return {node,path:node.PackageFileName};}):null;
  // A download keeps its original native session through final verification.
  // Ordinary UI calls may refresh their baseline after legitimate graph edits.
  // Save As can change the package inventory before its reply is lost. Only
  // its reconciliation may cross that change; the caller must still prove the
  // exact destination, full graph and GUID/types before rebinding receipts.
  const originalSave=storageSession==='save-reconcile-original';
  const saveRecovery=originalSave||storageSession==='save-reconcile';
  const captureSave=storageSession==='save-apply';
  const store=storageSession&&!saveRecovery&&!captureSave?(prep.downloadConnectionGuard??=new Map()):(prep.connectionGuard??=new Map());
  const saveKey=saveId&&b.session_id+'/'+saveId;
  const pinned=saveKey&&prep.saveConnectionGuard?.key===saveKey?prep.saveConnectionGuard.owner:undefined;
  const keyedSave=saveRecovery&&!!saveKey;
  let a=keyedSave?pinned:store.get(b.session_id);
  const sameOwner=owner=>owner&&owner.document===document&&owner.connection===c&&owner.remote===c.FRemoteSession&&owner.session===c.FSession;
  const unchanged=()=>sameOwner(a)
   &&current&&(saveRecovery||a.packages.length===current.length&&a.packages.every((p,i)=>p.node===current[i].node&&p.path===current[i].path));
  const confirmConnection=()=>{
   if(captureSave&&saveKey&&proof&&!pinned)
    prep.saveConnectionGuard={key:saveKey,owner:a,readSession:c.Session};
   return {connected:true};
  };
  // Loginom 7.4.2 shows a new Ext.Msg configuration only after the previous
  // native reconnect has finished with an error. The same prompt (including a
  // lost click reply) cannot authorize another gesture.
  const prompt=globalThis.Ext?.Msg?.cfg;
  const retry=!!(a?.pending&&a.prompt&&prompt&&a.prompt!==prompt);
  if(captureSave&&pinned&&!sameOwner(pinned))return {reason:'owner'};
  if((storageSession==='verify'||originalSave||saveRecovery&&(a||keyedSave&&proof))&&!unchanged())return {reason:'owner'};
  if(a?.pending||mode==='verify'||mode==='reserve'){
   if(!unchanged())return {reason:'owner'};
   if(mode==='reserve'){
    if(a.pending&&!retry)return {reason:'attempted'};
    // dock_prepare may already have pressed this exact prompt.
    if(prompt&&typeof prep.receipts?.values==='function'&&[...prep.receipts.values()].some(r=>r?.restore?.prompt===prompt))return {reason:'attempted'};
    a.pending=true;a.prompt=prompt;return {reserved:true};
   }
   if(connected&&form.FReconnecting===false){a.pending=false;return confirmConnection();}
   if(mode==='observe')return {connected:false,pending:!retry,retry};
   return {reason:'attempted'};
  }
  if(connected){
   if(proof&&!keyedSave){
    if(!a&&store.size>=8)return {reason:'capacity'};
    // Keep an in-flight reconnect shared with the pinned Save for this same native owner.
    if(!sameOwner(a))a={document,connection:c,remote:c.FRemoteSession,session:c.FSession,pending:false};
    a.packages=current;
    store.set(b.session_id,a);
   }
   return confirmConnection();
  }
  if(!unchanged())return {reason:'owner'};
  return {connected:false};
 },{b:binding,mode,storageSession,saveId});
 const fail=reason=>{if(reason==='identity')throw Error('Loginom account or document changed; prepare the workspace again');
  const error=Error('Loginom connection is disconnected; original session recovery unverified ('+reason+'); inspect the pending operation before continuing');
  if(reason==='awaiting_original_attempt')error.code='LOGINOM_RECONNECT_PENDING';
  throw error;};
 const before=await inspect('observe');
 if(before.reason)fail(before.reason);
 if(before.connected)return;
 if(!before.pending){
  // The shared MessageBox is numbered (msgbox-1) once Loginom's native error box took the plain tid; only the visible one counts.
  const title=page.locator('[data-tid^="msgbox"][data-tid$=";p.h;p.t"]:visible');
  let button;
  try{
   await title.waitFor({state:'visible',timeout:3000});
   const titleTid=await title.getAttribute('data-tid');
   if(!/^msgbox(?:-\d+)?;p\.h;p\.t$/.test(titleTid??''))throw Error('dialog');
   const box=titleTid.split(';')[0];
   button=page.locator('[data-tid='+JSON.stringify(box+';tlb;yes')+']');
   const content=page.locator('[data-tid='+JSON.stringify(box+';cnt')+']');
   if(await title.count()!==1||await button.count()!==1||!await button.isVisible()
    ||(await title.innerText()).trim()!=='Восстановление сессии'
    ||(await button.innerText()).trim()!=='Восстановить'
    ||!(await content.innerText()).replace(/\s/g,'').endsWith(before.retry?'Восстановитьсессию?':'Обнаруженразрывсвязи.Восстановитьсессию?'))fail('dialog');
  }catch{fail('dialog');}
  const reserved=await inspect('reserve');if(!reserved.reserved)fail(reserved.reason);
  // Reserve before each observed prompt: timeout/lost reply never authorizes a repeat.
  await button.click({timeout:3000});
 }
 // A transport timeout does not finish the native reconnect. Later inspection
 // waits on that same attempt instead of immediately returning "attempted".
 try{await page.waitForFunction(()=>{
  const f=globalThis.bg?.app?.Application?.FInstance?.FMainForm;
  return f?.FMapTree?.FServerConnection?.Connected===true&&f.FReconnecting===false;
 },null,{timeout:10000});}catch{fail('awaiting_original_attempt');}
 const after=await inspect('verify');if(!after.connected)fail(after.reason);
}

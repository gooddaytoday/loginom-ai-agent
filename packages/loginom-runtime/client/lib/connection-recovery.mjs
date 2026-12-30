import {operationFailureDiagnostic} from './browser-failure.mjs';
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
  // Loginom makes a new connection only for a new sign-in: the session that this work belongs to is over.
  if(!keyedSave&&a&&a.connection!==c)return {reason:'identity'};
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

const quietMs=10000,probeMs=5000,checkEveryMs=5000;
// Long enough for an outage of five minutes. The deadline of the step still ends it earlier.
const patienceMs=6*60000;
// Asked from the window itself, so it goes the way of Loginom's own requests. The guard around every call restores the
// original session first: an answer means that both the server and the session are there.
const probeCode=`async page=>({status:'SUCCEEDED',action_key:'loginom.connection',action_revision:'1',phase:'observed',effect_possible:false,
 cleanup_complete:true,error:null,trace:[],output:{reachable:await page.evaluate(ms=>fetch(location.href,{method:'HEAD',cache:'no-store',
 credentials:'omit',redirect:'manual',signal:AbortSignal.timeout(ms)}).then(()=>true,()=>false),${probeMs})}})`;
const clock=at=>new Date(at).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
export const connectionLostText=since=>'Нет связи с Loginom с '+clock(since)+'. Ничего не сломано: всё сохранённое на месте, а несохранённая схема ждёт в окне Loginom, пока он держит сеанс. Работу можно продолжить, когда связь вернётся.';
export const connectionBackText=({from,to})=>'Связь с Loginom пропадала с '+clock(from)+' до '+clock(to)+', шаг прервался. Сохранённое на месте, а что успело примениться, видно по схеме в окне Loginom.';
export const sessionLostText='Loginom закрыл прежний сеанс этого окна: изменения после последнего сохранения пакета потеряны, сохранённый пакет на месте.';

// Whether the window has lost the session it was prepared in, and with it the scheme that was not saved. Asked past the guard,
// which waits for that very session. Two looks at the same state with a normal answer of the server in between: silence
// proves nothing, and Loginom 7.4.2 keeps FReconnecting from the break until the session is restored or given up.
// A connection closed in good order is final there: the client marks it finished and never asks the server for that session again.
// The proof only reads: it presses nothing and opens nothing.
export const sessionLossCode=binding=>`async page=>page.evaluate(${async function({origin,document_id}){
 const main=()=>globalThis.bg?.app?.Application?.FInstance?.FMainForm,connection=()=>main()?.FMapTree?.FServerConnection;
 const shown=element=>element?.checkVisibility()===true;
 const look=()=>{
  const form=main(),c=connection(),prep=globalThis.__loginomDockPreparationV1;
  if(location.origin!==origin)return null;
  if(prep?.id!==document_id)return performance.getEntriesByType('navigation')[0]?.type==='reload'?'reloaded':null;
  if(!form)return 'signed_out';
  if(c?.Connected===true)return [...prep.connectionGuard?.values()??[]].some(owner=>owner.connection!==c)?'signed_in_again':null;
  if(c?.Connected!==false||form.FReconnecting===true)return null;
  return form.FDisconnectedByLogin?'other_sign_in':form.FDisconnectedByDispatcher?'administrator':form.FDisconnectedByIdleTimeout?'idle':'closed';
 };
 const said=lost=>({lost,alive:connection()?.Connected===true}),first=look();if(!first)return said(null);
 const answered=await fetch(location.href,{method:'HEAD',cache:'no-store',credentials:'omit',redirect:'manual',signal:AbortSignal.timeout(5000)}).then(reply=>reply.ok,()=>false);
 if(!answered)return said(null);
 await new Promise(resolve=>setTimeout(resolve,4000));
 if(look()!==first||first==='signed_out'&&!shown(document.querySelector('[data-tid="LoginForm;Login;edtUsername"]')))return said(null);
 return said(first);
}},${JSON.stringify(binding)})`;

// Watches the connection of one conversation. `lastReply` tells when Loginom last sent anything to its window; while it
// keeps answering, nothing is asked. Without `lastReply` there is nothing to judge by, and calls go as before.
export function createConnectionWatch({execute,lastReply,provenLoss,now=Date.now,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}) {
 let since=null,outage=null;
 const back=()=>{if(since!==null)outage={from:since,to:now()};since=null;return 'here';};
 const lostError=cause=>Object.assign(Error(connectionLostText(since),{cause}),{code:'LOGINOM_CONNECTION_LOST'});
 // 'here', 'lost', 'gone' (the window no longer holds the original session) or null when the window itself did not answer.
 const look=async({from=0,force=false}={})=>{
  const heard=Math.max(from,lastReply()??0);
  // Once it was lost, only an answer behind the guard counts: the sign-in page answers too, without the session.
  if(!force&&since===null&&now()-heard<quietMs)return 'here';
  let reason;
  try{reason=(await execute(probeCode,{timeout:25000})).output?.reachable===true?'here':'lost';}
  catch(error){
   const {code}=operationFailureDiagnostic(error);
   if(code!=='LOGINOM_IDENTITY_CHANGED'&&code!=='LOGINOM_DISCONNECTED')return null;
   if(await provenLoss?.())return 'gone';
   if(code==='LOGINOM_IDENTITY_CHANGED')return provenLoss?null:'gone';
   reason='lost';
  }
  if(reason==='here')return back();
  since??=lastReply()??now();return reason;
 };
 return {
  since:()=>since,
  // The outage that ended after this moment, for a step that it broke off.
  outageSince:at=>outage&&outage.to>=at?outage:null,
  look:options=>lastReply?look(options):'here',
  // Runs one browser call. A call that waits for the server learns nothing of a broken connection, and only a further
  // call lets the guard restore the session, after which Loginom itself completes the request that waits.
  async during(call) {
   if(!lastReply)return call();
   const from=now();let done=false,timer;
   const pause=ms=>new Promise(resolve=>{timer=setTimeout(resolve,ms);timer.unref?.();});
   const watch=async()=>{
    for(let lostAt=null;;){
     await pause(lostAt===null?quietMs:checkEveryMs);if(done)return new Promise(()=>{});
     const state=await look({from});if(done)return new Promise(()=>{});
     if(state==='gone')throw Object.assign(Error(sessionLostText),{code:'LOGINOM_SESSION_LOST'});
     if(state==='lost'){lostAt??=now();if(now()-lostAt>=patienceMs)throw lostError();}else if(state==='here')lostAt=null;
    }
   };
   const pending=call();
   try{return await Promise.race([pending,watch()]);}
   catch(error){
    pending.catch(()=>{});
    // The guard refused before the call itself: nothing ran.
    if(operationFailureDiagnostic(error).code==='LOGINOM_DISCONNECTED'){since??=lastReply()??now();throw Object.assign(error,{notStarted:true});}
    throw since!==null&&!/^LOGINOM_(CONNECTION|SESSION)_LOST$/.test(error?.code)?lostError(error):error;
   }
   finally{done=true;clearTimeout(timer);}
  },
  // Before a stopped step is judged or released: the session is restored if it can be, and a short outage is waited out.
  async restored({waitMs=0,signal}={}) {
   if(!lastReply)return 'here';
   for(const until=now()+waitMs;;){
    signal?.throwIfAborted();const state=await look({force:true});
    if(state!=='lost'||now()+checkEveryMs>until)return state;
    await wait(checkEveryMs);
   }
  },
 };
}

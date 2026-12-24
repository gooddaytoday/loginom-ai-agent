import {storageTidSuffix} from './storage-policy.mjs';
import {findNativeStorageRow} from './text-export-output.mjs';
import {createHash} from 'node:crypto';
import {referenceUploadBudget} from './file-reference.mjs';
import {operationFailureDiagnostic} from './browser-failure.mjs';
import {DOWNLOAD_LOCAL_STORAGE_UNAVAILABLE} from './browser-downloads.mjs';
import {artifactDeliveryRequestTimeout,awaitDeliveryStep} from './artifact-delivery-timeout.mjs';
const requireValue=(value,message)=>{if(!value)throw Error(message);};
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const one=(values,message)=>{requireValue(values.length===1,message);return values[0];};
const synchronousReadinessBudget=90000;
// Reserve time for local verification bookkeeping and the MCP receipt.
const deliveryReplyAllowance=5000;
const requireDownloadStorage=error=>{
 if(error?.code===DOWNLOAD_LOCAL_STORAGE_UNAVAILABLE)throw Object.assign(Error(error.message),{code:error.code});
};
// Mirrors the executor's terminal answer for this upload state (LAB-2054).
const UPLOAD_CLEANUP_BLOCKER='The original upload browser cleanup is unconfirmed; uploads cannot be restored or abandoned. '
 +'Do not resume, deliver, upload or download it again; report it as a blocker.';

// Private orchestration over the existing upload/inspect/download verifiers.
// Never submits bytes itself and never repeats an uncertain child operation.
const uncertainHoldMs=60_000;
export function createArtifactDelivery({runtime,artifactStore,record,admit,admitResume=()=>{},now=Date.now}) {
 const jobs=new Map();let active=null;
 const acknowledge=async(job,phase,details={})=>{
  const saved=await record({phase,operation_id:job.id,internal_provenance:'artifact_delivery_v1',...details});
  requireValue(saved?.phase===phase&&saved.operation_id===job.id,'Delivery evidence was not durably acknowledged');
 };
 const outcomeForReply=job=>job.outcome?.upload_completion_verified===true&&job.artifact.originalName!==undefined
  ?{...job.outcome,source_name:job.artifact.originalName}:job.outcome??null;
 const snapshot=job=>structuredClone({operation_id:job.id,state:job.state,phase:job.phase,
  upload_operation_id:job.uploadId,outcome:outcomeForReply(job),error:job.error??null,...(job.largeUpload?{status:job.status,bytes:job.bytes??0,total_bytes:job.artifact.bytes,percent:job.artifact.bytes?Math.min(100,(job.bytes??0)/job.artifact.bytes*100):job.status==='ready'?100:0,elapsed_ms:now()-job.started,deadline_at:job.deadline,poll_after_ms:5000}: {})});
 const completionProof=(job,artifact,proof)=>{
  requireValue(proof?.bytes_verified===true&&proof.upload_completion_verified===true&&proof.destination===artifact.upload.destination
    &&proof.bytes===artifact.bytes&&proof.sha256===artifact.sha256,'Final transfer proof mismatch');
  return {upload_operation_id:job.uploadId,destination:proof.destination,bytes:proof.bytes,sha256:proof.sha256,
    verification_id:proof.verification_id,cleanup_complete:true};
 };
 const finish=async(job,artifact,final)=>{
  const outcome=final.output?.outcome;
  requireValue(final.output?.state==='resolved'&&final.output?.cleanup_confirmed===true&&outcome.status==='SUCCEEDED','Final transfer proof mismatch');
  const result={status:'SUCCEEDED',...completionProof(job,artifact,outcome.output?.server_copy_verification),upload_completion_verified:true,
    ...(outcome.output.existing_file_reused===true?{reused:true}:{})};
  await acknowledge(job,'artifact_delivery_completed',{result});
  job.outcome=result;job.phase='completed';job.error=null;
 };
 async function run(job,artifact,signal,{resumeId=null,shutdownDeadline,requestStartedAt=now()}={}) {
  let submitted=job.uploadStarted===true,effectPossible=submitted;
  const duringShutdown=shutdownDeadline!==undefined;
  const deadline=shutdownDeadline??job.deadline;
  const preUploadResume=!!resumeId&&job.preUploadResume===true;
  const synchronous=!job.packageUpload&&!job.largeUpload&&!duringShutdown;
  const replyDeadline=synchronous?requestStartedAt+artifactDeliveryRequestTimeout-deliveryReplyAllowance:undefined;
  const readinessDeadline=synchronous?Math.min(deadline,requestStartedAt+synchronousReadinessBudget):deadline;
  const transferDeadline=Math.min(deadline,replyDeadline??Infinity);
  const inspectUpload=()=>runtime.inspect({operationId:job.uploadId,deadlineAt:replyDeadline});
  // Keep the journal ordered even when a proven refusal can reply before the
  // append finishes. The transfer cutoff still gates any new browser work.
  const recordUpload=(phase,details)=>{
   const recorded=acknowledge(job,phase,details);
   return synchronous?awaitDeliveryStep(recorded,transferDeadline,now):recorded;
  };
  const deferredAudit=[];
  const deferAudit=write=>deferredAudit.push(write);
  const markUploadStarted=()=>{submitted=true;effectPossible=true;job.uploadStarted=true;};
  const navigationBounds={signal,deadlineAt:readinessDeadline};
  const check=(limit=deadline)=>{signal?.throwIfAborted();requireValue(now()<limit,'Artifact delivery deadline elapsed');};
  // The executor's settled refusal for an upload whose own cleanup is
  // unconfirmed. After verification started, an unreleased temporary file of
  // the comparison can still settle, so that state is never terminal here.
  const cleanupBlocked=r=>!job.verificationStarted&&r?.output?.operation_id===job.uploadId&&r.output.cleanup_confirmed===false
    &&r.output.outcome?.operation_id===job.uploadId&&r.output.outcome.action_key==='artifact.upload'
    &&r.output.outcome.error?.code==='CLEANUP_RECEIPT_MISSING';
  // The next_step instruction follows this run's latest inspection only.
  job.uploadCleanupBlocked=false;
  const readPages=async(options,bounds)=>{
   check(bounds.deadlineAt);const r=await runtime.observe({...options,...bounds});
   if(r.status!=='SUCCEEDED')throw Object.assign(Error('Delivery observation failed: '+(r.error?.code??r.status)),{code:r.error?.code});
   const output=structuredClone(r.output);let cursor=output.page?.next_cursor,pages=0;
   while(cursor) {
    check(bounds.deadlineAt);requireValue(++pages<=32,'Delivery observation page limit exceeded');
    const next=await runtime.observe({cursor,...bounds});
    requireValue(next.status==='SUCCEEDED'&&next.output.observation_id===output.observation_id
      &&JSON.stringify(next.output.dom_epoch)===JSON.stringify(output.dom_epoch),'Delivery observation changed during pagination');
    for(const key of ['elements','dialogs','masks'])output.ui[key]=[...(output.ui[key]??[]),...(next.output.ui[key]??[])];cursor=next.output.page?.next_cursor;
   }
   return output;
  };
  const observe=async(options,bounds=navigationBounds)=>{
   for(let attempt=0;attempt<3;attempt++) {
    try{return await readPages(options,bounds);}
    catch(error){
     if(attempt===2||!String(error.message).startsWith('Workspace changed between observation pages;'))throw error;
     // Only an invalidated read is repeated. No old references escape this call.
     check(bounds.deadlineAt);await new Promise(resolve=>setTimeout(resolve,Math.min(100,bounds.deadlineAt-now())));
    }
   }
  };
  const roots=bounds=>observe({scope:'roots',whole:true},bounds);
  const click=async(s,element,verb='click',extra={},allowStaleFolder=false)=>{
   check(readinessDeadline);const id=job.id+':nav'+(job.navigationStep=(job.navigationStep??0)+1);
   const previousEffect=effectPossible,previousUncertain=job.navigationUncertain===true;
   job.navigationUncertain=true;
   effectPossible=true;const r=await runtime.uiAct({verb,ref:element.ref,...extra},{operationId:id,observationId:s.observation_id,...navigationBounds});
   // Only a matched, cleaned-up precondition refusal permits a fresh folder lookup.
   // Never reuse its ref/observation or repeat an uncertain child operation.
   // The proven no-effect gesture leaves navigation certain, so the pre-upload
   // checkpoint remains available if the bounded retry stops.
   if(!previousUncertain&&r.operation_id===id&&r.action_key==='ui.act'&&r.status==='NOT_APPLIED'
     &&['preconditions','observing'].includes(r.phase)&&r.effect_possible===false&&r.cleanup_complete===true
     &&r.error?.code!=='BROWSER_CALL_UNCERTAIN'&&Array.isArray(r.trace)
     &&!r.trace.some(e=>['ui_preconditions_verified','ui_gesture_applied','ui_scroll_applied'].includes(e.event))){
    job.navigationUncertain=false;effectPossible=previousEffect;
    if(allowStaleFolder&&r.phase==='preconditions'&&r.error?.code==='UI_EPOCH_CHANGED')return false;
    throw Error('Delivery navigation refused before effect: '+id+' ('+(r.error?.code??'NOT_APPLIED')+')');
   }
   requireValue(!previousUncertain&&r.operation_id===id&&r.action_key==='ui.act'&&r.status==='SUCCEEDED'
     &&r.cleanup_complete===true,'Delivery navigation requires inspection: '+id);
   job.navigationUncertain=false;
   return true;
  };
  const detail=async(r,element,bounds)=>{
   const original=r,tid=element.tid;
   for(let attempt=0;attempt<3;attempt++){
    try{return await observe({rootRef:element.ref,observationId:r.observation_id},bounds);}
    catch(error){
     if(error.code!=='UI_ROOT_STALE'||attempt===2)throw error;
     // A detached read target is not a failed gesture. Rebind the exact region
     // in the same document/workspace; never repeat its preceding click.
     r=await roots(bounds);
     requireValue(r.dom_epoch?.document===original.dom_epoch?.document
       &&JSON.stringify(r.workflow_ref)===JSON.stringify(original.workflow_ref),'Delivery detail owner changed');
     element=one(r.ui.elements.filter(e=>e.tid===tid),'Delivery detail region unavailable');
    }
   }
  };
  const ready=async(condition,read,predicate,{timeout=15000,samples=80,deadlineAt=readinessDeadline}={})=>{
   const readyDeadline=Math.min(deadlineAt,now()+timeout);
   const bounds={signal,deadlineAt:readyDeadline};
   for(let sample=0;sample<samples&&now()<readyDeadline;sample++) {
    let s;
    try{s=await read(bounds);}
    catch(error){if(now()<readyDeadline||signal?.aborted)throw error;break;}
    if(now()>=readyDeadline)break;
    if(s&&!(s.ui.masks??[]).length&&!(s.ui.dialogs??[]).length&&predicate(s))return s;
    await new Promise(resolve=>setTimeout(resolve,Math.min(100,readyDeadline-now())));
   }
   throw Error('Delivery readiness timeout: '+condition);
  };
  const directory=(expected,deadlineAt)=>{
   const beforeUpload=job.phase==='destination';
   // A confirmed Files gesture can precede mounting the table or settling its breadcrumbs.
   return ready('storage navigation loaded',async bounds=>{
    const r=await roots(bounds),prefix=r.workflow_ref?.prefix;
    const bars=r.ui.elements.filter(e=>e.tid===prefix+';NavigationBar;NavigationPanel');
    requireValue(bars.length<=1,'Storage navigation is ambiguous');
    // Home can temporarily expose its own navigation panel during Files opening.
    const storage=r.ui.elements.some(e=>e.tid===prefix+';FileStorageForm;pnlFileStorage;tbl');
    return storage&&bars.length&&now()<bounds.deadlineAt?detail(r,bars[0],bounds):null;
   },s=>s.file_storage?.status==='observed'&&(expected===undefined||s.file_storage.directory===expected),
   beforeUpload?{timeout:30000,samples:300}:{deadlineAt});
  };
  const readRow=async(name,parent)=>{
   const owner=JSON.stringify({document:parent.dom_epoch?.document,workflow:parent.workflow_ref});
   let last=null;
   const read=async options=>{
    const s=await observe(options.root_ref
     ? {rootRef:options.root_ref,observationId:last?.observation_id}
     : {scope:'roots',...(options.storage_name===undefined?{}:{storageName:options.storage_name})});
    requireValue(JSON.stringify({document:s.dom_epoch?.document,workflow:s.workflow_ref})===owner,'Delivery search owner changed');
    if(s.file_storage?.status==='observed')requireValue(s.file_storage.directory===parent.file_storage.directory
     &&s.active_tab_ref===parent.active_tab_ref,'Delivery search folder or tab changed');
    last=s;return s;
   };
   return findNativeStorageRow({name,read,roots:()=>read({discover_roots:true}),
    ready:(read,predicate)=>ready('authorized storage entry '+name,read,predicate),act:click,guard:check});
  };
  try {
   let upload,inspected,preparationExpired=false,preparationCleaned=false;
   if(!resumeId||preUploadResume)check();job.phase='preflight';
   if(job.packageUpload)requireValue(/\.lgp$/i.test(artifact.name)&&artifact.upload.overwrite==='reject','Private package upload requires an admitted .lgp with reject policy');
   else runtime.preflightDeliveredArtifact(artifact);
   if(duringShutdown) {
    await acknowledge(job,'artifact_delivery_shutdown_verification',{upload_operation_id:job.uploadId,deadline_at:deadline});
    inspected=await inspectUpload();
    upload=inspected.output?.outcome;
   } else if(resumeId&&!preUploadResume) {
    await acknowledge(job,'artifact_delivery_resume_started',{resume_id:resumeId,upload_operation_id:job.uploadId,
      verification_started:job.verificationStarted===true,deadline_at:job.deadline});
    inspected=await inspectUpload();
    await acknowledge(job,'artifact_delivery_resume_inspected',{resume_id:resumeId,inspection:inspected});
    requireDownloadStorage(inspected.output?.outcome?.output?.server_copy_verification?.error);
    // Only the executor's settled verification without confirmed cleanup is
    // terminal (LAB-2054); a lost verification reply may still reconcile.
    job.uploadCleanupBlocked=cleanupBlocked(inspected);
    requireValue(inspected.output?.operation_id===job.uploadId&&inspected.output?.cleanup_confirmed===true
      &&inspected.output?.outcome?.operation_id===job.uploadId,job.verificationStarted
      &&inspected.output?.outcome?.error?.code==='TRANSFER_VERIFICATION_UNRESOLVED'
      ? 'The existing verification remains unresolved; no repeated download allowed'
      : job.uploadCleanupBlocked?UPLOAD_CLEANUP_BLOCKER:'Original delivery receipt remains uncertain');
    if(inspected.output?.state==='resolved'&&inspected.output.outcome.status==='SUCCEEDED') {
     await finish(job,artifact,inspected);job.state='settled';return snapshot(job);
    }
    requireValue(!job.verificationStarted,'The existing verification remains unresolved; no repeated download allowed');
    upload=inspected.output.outcome;
   } else {
   await acknowledge(job,'artifact_delivery_prepared',{artifact_id:artifact.artifact_id,destination:artifact.upload.destination,
    bytes:artifact.bytes,sha256:artifact.sha256,overwrite:artifact.upload.overwrite,deadline_at:job.deadline});
   job.phase='destination';
   let r=await roots();
   requireValue(typeof r.dom_epoch?.document==='string','Delivery document identity is unavailable');
   if(preUploadResume)requireValue(r.dom_epoch.document===job.navigationDocument,'Delivery document changed before upload resume');
   job.navigationDocument??=r.dom_epoch.document;
   job.preUploadResume=false;
   if(!r.ui.elements.some(e=>e.tid?.includes(';FileStorageForm;'))) {
    // Global all-scope scans can fall back to roots on a populated graph.
    // Read the already observed toolbar directly to retain complete controls.
    let toolbarTab;
    const readToolbar=async(root,bounds)=>{
     const sameOwner=s=>s.dom_epoch?.document===r.dom_epoch.document
       &&JSON.stringify(s.workflow_ref)===JSON.stringify(r.workflow_ref);
     requireValue(sameOwner(root),'Delivery toolbar owner changed');
     const toolbar=one(root.ui.elements.filter(e=>e.tid==='MF;cntMain;tlbMainToolbar'),'Main toolbar root unavailable');
     const full=await detail(root,toolbar,bounds);
     // Initial roots can precede creation of the first native tab. Confirm
     // its newly observed owner with fresh roots before authorizing Files.
     if(r.workflow_ref===null&&full.workflow_ref!=null){
      const fresh=await roots(bounds);
      requireValue(fresh.dom_epoch?.document===r.dom_epoch.document
        &&JSON.stringify(fresh.workflow_ref)===JSON.stringify(full.workflow_ref),'Delivery toolbar owner changed');
      r=fresh;
     }
     requireValue(sameOwner(full),'Delivery toolbar owner changed');
     // An empty workspace has no tab, even when Files is already reachable.
     // Only detail reads issue tab refs; pin the first one and refuse its loss.
     requireValue(typeof full.active_tab_ref==='string'
       ? toolbarTab===undefined||full.active_tab_ref===toolbarTab
       : full.active_tab_ref===null&&full.workflow_ref===null&&toolbarTab===undefined,'Delivery toolbar tab changed');
     if(typeof full.active_tab_ref==='string')toolbarTab??=full.active_tab_ref;
     return full;
    };
    const reachable=s=>s.ui.elements.filter(e=>e.tid==='MF;cntMain;tlbMainToolbar;btnFilestorage'
      &&e.enabled===true&&e.visible===true&&e.allowed_actions.includes('click')&&e.interaction?.state==='point_observed').length===1;
    for(let attempt=0;;attempt++){
     let full=await readToolbar(attempt===0?r:await roots());
     // Preparation can return while the toolbar is still outside the viewport.
     // Wait for a fresh owned hit point; never send the known offscreen click.
     if(!reachable(full))full=await ready('Files workspace control reachable',async bounds=>readToolbar(await roots(bounds),bounds),reachable);
     const files=one(full.ui.elements.filter(e=>e.tid==='MF;cntMain;tlbMainToolbar;btnFilestorage'&&e.allowed_actions.includes('click')),'Files workspace control unavailable');
     // Reuse folder navigation's matched, no-effect stale-epoch proof.
     // An uncertain click never reaches a second attempt.
     if(await click(full,files,'click',{},true))break;
     requireValue(attempt<2,'Delivery toolbar navigation remained stale; inspection required');
    }
   }
   let s=await directory();
   requireValue(s.file_storage?.status==='observed','Storage path is not observed');
   if(s.file_storage.directory!==artifact.upload.directory) {
    const prefix=s.workflow_ref.prefix;
    if(s.file_storage.directory!=='/'&&!artifact.upload.directory.startsWith(s.file_storage.directory+'/')) {
    const root=one(s.ui.elements.filter(e=>e.tid===prefix+';cnrNaviMode;b.s_Сервер>Файлы'&&e.allowed_actions.includes('click')),'Files root breadcrumb unavailable');
    await click(s,root);s=await directory('/');
    }
    let current=s.file_storage.directory==='/'?'':s.file_storage.directory;
    requireValue(artifact.upload.directory.startsWith(current+'/'),'Files root did not open');
    for(const part of artifact.upload.directory.slice(current.length).split('/').filter(Boolean)) {
     for(let attempt=0;;attempt++) {
      check();const rowRead=await readRow(part,s),folder=one(rowRead.ui.elements.filter(e=>e.tid===rowRead.workflow_ref.prefix+';FileStorageForm;colName_'+storageTidSuffix(part)&&e.label===part
        &&e.storage_entry?.kind==='folder'&&e.allowed_actions.includes('double_click')),'Destination segment is not a verified folder');
      requireValue(rowRead.file_storage?.directory===(current||'/'),'Storage parent changed');
      if(await click(rowRead,folder,'double_click',{},true))break;
      requireValue(attempt<2,'Delivery folder navigation remained stale; inspection required');
      await new Promise(resolve=>setTimeout(resolve,100));
     }
     current+='/'+part;s=await directory(current);
     requireValue(s.file_storage?.directory===current,'Opened folder differs from authorized path');
    }
   }
   requireValue(s.file_storage?.directory===artifact.upload.directory,'Authorized destination mismatch');
   check(readinessDeadline);if(!job.packageUpload)runtime.preflightDeliveredArtifact(artifact,s);job.phase='upload';
   if(!synchronous)markUploadStarted();
   if(job.largeUpload){
    job.status='authorizing';await acknowledge(job,'large_upload_source_check');
    const completed=await runtime.uploadLargeArtifact({artifactId:artifact.artifact_id,grantId:artifact.upload.grant_id,observationId:s.observation_id,operationId:job.uploadId,deliveryOperationId:job.id,deadline:job.deadline,signal,
     onProgress:progress=>{job.bytes=progress.bytes;job.status=progress.phase;}});
    requireValue(completed.status==='SUCCEEDED'&&completed.cleanup_complete===true&&completed.upload_completion_verified===true
     &&completed.destination===artifact.upload.destination&&completed.bytes===artifact.bytes&&completed.source_sha256===artifact.sha256,'Native large-file completion proof mismatch');
    await acknowledge(job,'large_upload_ready',{result:completed});
    job.outcome=completed;job.status='ready';job.phase='completed';job.bytes=artifact.bytes;job.error=null;return snapshot(job);
   }
   job.binding={document:s.dom_epoch?.document,workflow_ref:s.workflow_ref,active_tab_ref:s.active_tab_ref};
   const uploadOptions={artifactId:artifact.artifact_id,grantId:artifact.upload.grant_id,
    observationId:s.observation_id,operationId:job.uploadId,deliveryOperationId:job.id,signal};
   upload=job.packageUpload?await runtime.uploadPackageArtifact({...uploadOptions,deadline:job.deadline})
    :await runtime.uploadDeliveredArtifact({...uploadOptions,deadlineAt:transferDeadline,onDispatched:markUploadStarted,deferAudit,
      onPreparationCleanup:()=>{
       preparationCleaned=true;
       if(job.outcome?.code==='UPLOAD_DEADLINE')job.outcome.cleanup_complete=true;
      }});
   preparationExpired=synchronous&&job.uploadStarted===undefined&&upload.error?.code==='UPLOAD_DEADLINE';
   if(preparationExpired)deferAudit(()=>acknowledge(job,'artifact_delivery_upload_receipt',{upload}));
   else {
    markUploadStarted();
    await recordUpload('artifact_delivery_upload_receipt',{upload});
   }
   if(upload.error?.code==='BROWSER_CALL_UNCERTAIN') {
    check(transferDeadline);inspected=await inspectUpload();
    job.uploadCleanupBlocked=cleanupBlocked(inspected);
    requireValue(inspected.output?.operation_id===job.uploadId&&inspected.output?.cleanup_confirmed===true
      &&inspected.output?.outcome?.operation_id===job.uploadId,job.uploadCleanupBlocked?UPLOAD_CLEANUP_BLOCKER:'Original upload receipt remains uncertain');
    upload=inspected.output.outcome;
    await recordUpload('artifact_delivery_upload_reconciled',{inspection:inspected});
   }

   }
   // The same matched refusal can arrive directly, through inspection, or on
   // explicit resume. None authorizes a second submission or byte download.
   if(upload.operation_id===job.uploadId&&upload.action_key==='artifact.upload'
     &&upload.status==='NOT_APPLIED'&&upload.effect_possible===false&&(upload.cleanup_complete===true||preparationExpired)
     &&upload.phase==='preconditions'&&upload.output?.upload_submitted!==true
     &&upload.error?.code!=='BROWSER_CALL_UNCERTAIN'&&Array.isArray(upload.trace)
     &&!upload.trace.some(e=>['upload_preconditions_verified','upload_input_submitted'].includes(e.event))) {
    submitted=false;effectPossible=false;job.uploadStarted=false;
    const refused={status:'NOT_APPLIED',effect_possible:false,upload_submitted_or_unknown:false,
      upload_operation_id:job.uploadId,cleanup_complete:upload.cleanup_complete===true||preparationCleaned,code:upload.error?.code??'UPLOAD_NOT_APPLIED'};
    if(preparationExpired)deferAudit(()=>acknowledge(job,'artifact_delivery_not_applied',{result:refused}));
    else await recordUpload('artifact_delivery_not_applied',{result:refused});
    job.outcome=refused;job.phase='not_applied';job.state='settled';job.error=null;
    return snapshot(job);
   }
   requireValue(upload.status!=='NOT_APPLIED','Upload refusal requires inspection');
   if(!job.packageUpload)check();
   if(job.packageUpload&&upload.status==='FAILED'&&upload.output?.conflict_rejected===true&&upload.cleanup_complete===true) {
    const refused={status:'FAILED',code:'UPLOAD_PATH_CONFLICT',destination:artifact.upload.destination,
      upload_operation_id:job.uploadId,upload_completion_verified:false,cleanup_complete:true};
    await acknowledge(job,'artifact_delivery_rejected',{result:refused});job.outcome=refused;job.phase='rejected';job.state='settled';return snapshot(job);
   }
   if(job.packageUpload){
    const completed=await runtime.completePackageArtifact({operationId:job.uploadId});
    requireValue(completed.status==='SUCCEEDED'&&completed.cleanup_complete===true&&completed.upload_completion_verified===true
      &&completed.destination===artifact.upload.destination&&completed.bytes===artifact.bytes&&completed.source_sha256===artifact.sha256,
      'Native package completion proof mismatch');
    await acknowledge(job,'artifact_delivery_completed',{result:completed});
    job.outcome=completed;job.phase='completed';job.error=null;return snapshot(job);
   }
   job.conflictRejected=artifact.upload.overwrite==='reject'&&upload.status==='FAILED'
     &&upload.output?.conflict_rejected===true&&upload.output.upload_submitted===false&&upload.cleanup_complete===true;
   if(!job.conflictRejected){
    requireValue(upload.output?.upload_submitted===true&&upload.cleanup_complete===true,'Upload submission requires inspection');
    inspected??=await inspectUpload();
    requireValue(inspected.output?.cleanup_confirmed===true&&inspected.output?.outcome?.output?.upload_submitted===true,'Upload cleanup is not confirmed');
   }
   job.phase='verify';
   const destination=await directory(undefined,transferDeadline);
   requireValue(destination.file_storage.directory===artifact.upload.directory,'Verification directory changed');
   if(resumeId||duringShutdown)requireValue(typeof job.binding?.document==='string'&&job.binding.document.length>0
     &&destination.dom_epoch?.document===job.binding.document
     &&JSON.stringify(destination.workflow_ref)===JSON.stringify(job.binding.workflow_ref)
     &&destination.active_tab_ref===job.binding.active_tab_ref,'Delivery browser context changed; no verification dispatched');
   check(transferDeadline);job.verificationState='preflight';
   const verification=await runtime.verifyDeliveredArtifact({operationId:job.uploadId,verificationId:job.id+(duringShutdown?':shutdown-verify':':verify'),
    observationId:destination.observation_id,signal,deadlineAt:synchronous?transferDeadline:undefined,onDispatched:()=>{job.verificationStarted=true;job.verificationState='dispatched';},
    ...(duringShutdown?{shutdownDeadline,acknowledgeShutdown:async proof=>{
     const evidence=completionProof(job,artifact,proof);
     await acknowledge(job,'artifact_delivery_verification_proof',{proof:evidence,deadline_at:deadline});
     return async terminalRecords=>{
      const result={status:'SUCCEEDED',...evidence,upload_completion_verified:true};
      job.outcome=result;job.phase='completed';job.error=null;
      job.shutdownAuditPending=true;
      await Promise.all([...terminalRecords,['artifact_delivery_completed',()=>acknowledge(job,'artifact_delivery_completed',{result})]]
       .map(async ([phase,write])=>{
        try{await write();}
        catch(error){job.shutdownAuditError??={code:'ARTIFACT_DELIVERY_AUDIT_WRITE_FAILED',phase};throw error;}
       }));
      check();job.shutdownAuditPending=false;
     };
    }}:{})});
   if(job.conflictRejected&&verification.status!=='SUCCEEDED'&&verification.cleanup_complete===true)job.verificationState='settled';
    requireDownloadStorage(verification.error);
   const lostVerification=!duringShutdown&&verification.error?.code==='BROWSER_CALL_UNCERTAIN';
   if(lostVerification&&synchronous&&now()>=transferDeadline)
    throw Object.assign(Error('Artifact verification deadline elapsed'),{code:verification.error.code});
   requireValue(lostVerification||verification.status==='SUCCEEDED'&&verification.cleanup_complete===true&&verification.output?.bytes_verified===true,'Destination bytes require inspection');
   if(duringShutdown)return snapshot(job);
   // Verification owns its dispatched work through cleanup. Cancellation or
   // deadline expiry cannot discard its committed proof; only inspect it here.
   const final=await inspectUpload();
   if(lostVerification)await acknowledge(job,'artifact_delivery_verification_reconciled',{inspection:final});
   requireDownloadStorage(final.output?.outcome?.output?.server_copy_verification?.error);
   await finish(job,artifact,final);
  } catch(error) {
   if(duringShutdown&&job.shutdownAuditPending)return snapshot(job);
   if(!(error instanceof Error))error=Object.assign(Error(String(error?.message??error?.code
     ??(typeof error==='string'&&error?error:'Artifact delivery failed without an error message'))),{code:error?.code});
   if(job.largeUpload){
    try{await acknowledge(job,'large_upload_failed',{failed_phase:job.phase,upload_started:job.uploadStarted===true,
     cause:operationFailureDiagnostic(error)});}catch{ /* Diagnostics cannot prevent native cleanup. */ }
    job.status='cancelling';
    let cleanup=false;
    try{cleanup=!job.uploadStarted?job.navigationUncertain!==true:await runtime.cancelLargeArtifact({operationId:job.uploadId,deadline:now()+30000});}
    catch(cleanupError){try{await acknowledge(job,'large_upload_cleanup_failed',{cause:operationFailureDiagnostic(cleanupError)});}catch{}}
    const cancelled=signal?.aborted===true&&cleanup;
    job.status=!cleanup?'uncertain':cancelled?'cancelled':'failed';job.phase=job.status;
    if(!cleanup)job.uncertainSince=now();
    const code=!cleanup?'LOGINOM_UPLOAD_UNCERTAIN':cancelled?'LOGINOM_UPLOAD_CANCELLED':error.code==='UPLOAD_PATH_CONFLICT'?'UPLOAD_PATH_CONFLICT':error.message==='LOGINOM_FILE_CHANGED'?'LOGINOM_FILE_CHANGED':'LOGINOM_UPLOAD_FAILED';
    job.error={code,message:code};job.outcome={status:cleanup?'FAILED':'AMBIGUOUS',code,cleanup_complete:cleanup,effect_possible:!cleanup,upload_completion_verified:false};
    if(code==='UPLOAD_PATH_CONFLICT'){
     const localHash=typeof artifact.sha256==='string'&&/^[a-f0-9]{64}$/.test(artifact.sha256);
     Object.assign(job.outcome,{destination:artifact.upload.destination,upload_operation_id:job.uploadId,upload_submitted:false,...(localHash?{sha256:artifact.sha256}:{}),
      next_step:{tool:'loginom_dock_storage_source',instruction:'Call loginom_dock_storage_source with this destination path, then loginom_dock_storage_download_start with its server_source_ref and loginom_dock_storage_download_wait with the same operation_id. Run loginom_file_profile on the returned output.path, then loginom_file_scan with that profile_id for the sha256 of the downloaded copy'
       +(localHash?', and compare it with sha256 of the local artifact in this outcome.':', and compare it with the sha256 of the local artifact file from loginom_file_profile and loginom_file_scan.')
       +' Only if the hashes match, use the verified server file as the import source. If they differ, stop and tell the user. Never overwrite or delete the server file.'}});
    }
    try{await acknowledge(job,'large_upload_'+job.status,{result:job.outcome});}catch{job.status='uncertain';job.phase='uncertain';job.error={code:'LOGINOM_UPLOAD_UNCERTAIN',message:'LOGINOM_UPLOAD_UNCERTAIN'};
     const {next_step:_,...retained}=job.outcome;job.outcome={...retained,status:'AMBIGUOUS',code:'LOGINOM_UPLOAD_UNCERTAIN',cleanup_complete:false,effect_possible:true};}
    return snapshot(job);
   }
   // A known Skip wrote nothing. If its current bytes cannot be compared,
   // retain the original conflict. Unknown download cleanup stays uncertain.
   if(job.conflictRejected&&(!job.verificationStarted||job.verificationState==='settled')){
    const refused={status:'FAILED',code:'UPLOAD_PATH_CONFLICT',destination:artifact.upload.destination,
      upload_operation_id:job.uploadId,upload_completion_verified:false,cleanup_complete:true};
    await recordUpload('artifact_delivery_rejected',{result:refused});job.outcome=refused;job.phase='rejected';job.state='settled';job.error=null;
    return snapshot(job);
   }
   if(job.verificationStarted)job.verificationState='uncertain';
   // A completed navigation followed by a failed read has no unknown gesture
   // and no upload to repeat. Retain the attachment and continue the same job
   // from fresh UI in the same document; navigation receipt IDs stay monotonic.
   const navigationResumable=job.uploadStarted===undefined&&job.navigationUncertain!==true
     &&typeof job.navigationDocument==='string';
   if(navigationResumable){
    await acknowledge(job,'artifact_delivery_preupload_checkpoint',{document:job.navigationDocument,navigation_step:job.navigationStep??0,upload_started:false});
    job.preUploadResume=true;
   }
   job.error=error.code==='STORAGE_ENTRY_UNAVAILABLE'&&!submitted
    ? {code:'ARTIFACT_DESTINATION_UNAVAILABLE',message:String(error.message).slice(0,1000),
      artifact_id:artifact.artifact_id,input_artifact_admitted:true,directory:artifact.upload.directory,
      storage_entry:error.storage_entry,recovery:'Check the selected input directory and the signed-in Loginom account. The attachment was received; do not ask to attach it again.'}
    : {code:['ARTIFACT_VERIFICATION_UNSUPPORTED',DOWNLOAD_LOCAL_STORAGE_UNAVAILABLE].includes(error.code)?error.code:'ARTIFACT_DELIVERY_INCOMPLETE',
      message:String(error.message).slice(0,1000),...(error.code!=null?{cause_code:String(error.code)}:{})};
   // Known navigation effects remain recorded, but an undelivered attachment
   // with no unknown child is a settled refusal, not an ambiguous transfer.
   job.outcome={status:navigationResumable?'NOT_APPLIED':effectPossible?'AMBIGUOUS':'NOT_APPLIED',effect_possible:effectPossible,upload_submitted_or_unknown:submitted,upload_operation_id:job.uploadId,inspection_required:submitted||effectPossible&&!navigationResumable,
    ...(!submitted&&!effectPossible?{cleanup_complete:true}:{}),
    ...(submitted?{next_step:{tool:'dock_artifact_delivery_resume',original_operation_id:job.id,
      instruction:job.uploadCleanupBlocked?UPLOAD_CLEANUP_BLOCKER:job.verificationStarted
       ? 'Inspect and finalize the original upload with its original operation_id, a new resume_id and budget_ms; do not upload or download again. '
        +'If resume answers that the existing verification remains unresolved, the delivery stays unconfirmed: do not call deliver or resume again; report it as a blocker.'
       : 'Continue verification of the original upload with a new resume_id within its original deadline; do not upload again.'}}:{}),
    ...(navigationResumable?{cleanup_complete:true,next_step:{tool:'dock_artifact_delivery_resume',original_operation_id:job.id,
     instruction:'Continue this delivery with its original operation_id, a new resume_id and budget_ms. The admitted attachment is retained; no upload has started.'}}:{})};
  } finally {
   job.state='settled';active=null;
   // Enqueue after the delivery records so diagnostics cannot hold the same
   // serialized journal open ahead of the tool receipt.
   if(deferredAudit.length)setImmediate(async()=>{
    for(const write of deferredAudit)try{await write();}catch{}
   });
  }
  return snapshot(job);
 }
 const uncertainHold=job=>job.largeUpload&&job.status==='uncertain'&&now()-(job.uncertainSince??=now())<uncertainHoldMs;
 return Object.freeze({
  get busy(){return active!==null;},
  // The browser was told to stop the transfer; after the hold nothing of it is left to wait for.
  get blocksMutations(){return [...jobs.values()].some(uncertainHold);},
  // Confirmed navigation remains an effect, but its acknowledged pre-upload
  // checkpoint can resume without putting the managed host into recovery.
  get unsettled(){return active!==null || [...jobs.values()].some(job=>job.phase!=='completed' && job.outcome?.effect_possible===true
    && !(job.largeUpload && job.status==='uncertain' && !uncertainHold(job))
    && !(job.preUploadResume===true && job.outcome.inspection_required===false && job.outcome.cleanup_complete===true));},
  deliver(request,{signal,packageUpload=false,requestStartedAt}={}) {
   requireValue(request&&Object.keys(request).sort().join(',')==='artifact_id,budget_ms,operation_id,upload_grant_id','Exact delivery request required');
   requireValue(typeof request.operation_id==='string'&&/^[A-Za-z0-9_.:-]{1,80}$/.test(request.operation_id),'Bounded delivery ID required');
   requireValue(Number.isInteger(request.budget_ms)&&request.budget_ms>=1000&&request.budget_ms<=1800000,'Delivery budget must be 1000..1800000 ms');
   const signature=hash([request.artifact_id,request.upload_grant_id,request.budget_ms,...(packageUpload?['local-package']:[])]),previous=jobs.get(request.operation_id);
   if(previous){requireValue(previous.signature===signature,'Delivery ID has different parameters');return previous.largeUpload?snapshot(previous):previous.promise;}
   requireValue(!active&&![...jobs.values()].some(uncertainHold),'Another artifact delivery is in progress or uncertain');signal?.throwIfAborted();
   requireValue(artifactStore,'Artifact delivery requires an admitted artifact store');
   const artifact=artifactStore.getUploadGrant(request.artifact_id,request.upload_grant_id);
   requireValue(['replace','reject'].includes(artifact.upload.overwrite),'Unsupported upload conflict policy');
   admit(request.operation_id,signature);
   const largeUpload=!packageUpload&&artifact.bytes>16*1024*1024,controller=new AbortController();
   const job={artifact:structuredClone(artifact),resumeRequests:new Map(),id:request.operation_id,uploadId:request.operation_id+':upload',signature,state:'running',phase:'prepared',deadline:now()+(largeUpload?referenceUploadBudget(artifact.bytes):packageUpload?request.budget_ms:Math.max(request.budget_ms,referenceUploadBudget(artifact.bytes))),packageUpload,largeUpload,controller,started:now(),status:'authorizing',bytes:0};
   jobs.set(job.id,job);active=job;
   // The worker owns cancellation after admission; a completed start request's
   // transport signal must not end a background transfer. Shutdown drains it.
   job.promise=largeUpload?Promise.resolve().then(()=>run(job,artifact,controller.signal)):run(job,artifact,signal,{requestStartedAt});
   return largeUpload?snapshot(job):job.promise;
  },
  resume(request,{signal,requestStartedAt}={}) {
   requireValue(request&&Object.keys(request).sort().join(',')==='budget_ms,operation_id,resume_id','Exact delivery resume request required');
   requireValue(typeof request.resume_id==='string'&&/^[A-Za-z0-9_.:-]{1,80}$/.test(request.resume_id),'Bounded resume ID required');
   requireValue(Number.isInteger(request.budget_ms)&&request.budget_ms>=1000&&request.budget_ms<=1800000,'Delivery resume budget must be 1000..1800000 ms');
   const job=jobs.get(request.operation_id);requireValue(job,'Unknown delivery operation in this session');
   requireValue(!job.largeUpload,'Large uploads use status/cancel; unresolved bytes cannot be resent');
   const signature=hash(request),prior=job.resumeRequests.get(request.resume_id);
   if(prior){requireValue(prior.signature===signature,'Resume ID has different parameters');return prior.promise;}
   requireValue(!active,'Another delivery or resume is in progress');signal?.throwIfAborted();
   if(['completed','rejected'].includes(job.phase))return Promise.resolve(snapshot(job));
   requireValue(job.uploadStarted===true||job.preUploadResume===true,'Delivery stopped before upload; inspect navigation before a new request');
   const artifact=artifactStore.getUploadGrant(job.artifact.artifact_id,job.artifact.upload.grant_id);
   requireValue(JSON.stringify(artifact)===JSON.stringify(job.artifact),'Admitted artifact changed');
   const renew=!job.packageUpload&&job.preUploadResume===true&&job.uploadStarted===undefined
     &&job.outcome?.cleanup_complete===true&&job.outcome.inspection_required===false&&!job.deadlineRenewed;
   // An expired dispatched verification can only reconcile its original receipt.
   requireValue(renew||job.verificationStarted||now()<job.deadline,'Artifact delivery deadline elapsed');
   admitResume(job.uploadId,request.resume_id,signature,{preUpload:job.preUploadResume===true,deliveryId:job.id});
   const deadline=now()+(job.packageUpload?request.budget_ms:Math.max(request.budget_ms,referenceUploadBudget(artifact.bytes)));
   job.deadline=renew?Math.max(job.deadline,deadline):Math.min(job.deadline,deadline);
   if(renew)job.deadlineRenewed=true;
   job.state='running';job.error=null;active=job;
   const promise=run(job,artifact,signal,{resumeId:request.resume_id,requestStartedAt});
   job.resumeRequests.set(request.resume_id,{signature,promise});return promise;
  },
  status(id){const job=jobs.get(id);requireValue(job,'Unknown delivery operation');return snapshot(job);},
  cancel(id){const job=jobs.get(id);requireValue(job?.largeUpload,'Unknown asynchronous upload');if(job.state==='running'){job.status='cancelling';job.controller.abort();}return snapshot(job);},
  interrupt(){for(const job of jobs.values())if(job.largeUpload&&job.state==='running'){job.status='cancelling';job.controller.abort();}},
  async drain(){await Promise.all([...jobs.values()].map(job=>job.promise));},
  async close({verifyCancelled=false,closeDeadline=Infinity}={}) {
   for(const job of jobs.values())if(job.largeUpload&&job.state==='running'){job.status='cancelling';job.controller.abort();}
   await Promise.all([...jobs.values()].map(job=>job.promise));
   requireValue(![...jobs.values()].some(job=>job.largeUpload&&job.status==='uncertain'),'LOGINOM_UPLOAD_UNCERTAIN');
   if(!verifyCancelled)return;
   const job=[...jobs.values()].find(job=>job.verificationStarted
     &&runtime.canVerifyCancelledDelivery(job.uploadId,job.id));
   if(!job)return;
   // Reserve the native package cleanup's 30 s within the host close budget.
   const deadline=Math.min(job.deadline,now()+Math.min(8000,Math.floor(closeDeadline-performance.now())));
   if(now()>=deadline)return;
   const artifact=artifactStore.getUploadGrant(job.artifact.artifact_id,job.artifact.upload.grant_id);
   if(JSON.stringify(artifact)!==JSON.stringify(job.artifact))return;
   const controller=new AbortController();
   const remaining=Math.max(0,deadline-now()),auditDeadline=performance.now()+remaining;
   let timer;
   const expired=new Promise(resolve=>{
    timer=setTimeout(()=>{
     controller.abort(Error('Artifact verification deadline elapsed'));
     resolve(true);
    },remaining);
   });
   active=job;job.state='running';
   try {
    job.promise=run(job,artifact,controller.signal,{shutdownDeadline:deadline});
    const deadlineElapsed=await Promise.race([job.promise.then(()=>now()>=deadline),expired]);
    const auditError=job.shutdownAuditError??(deadlineElapsed&&job.shutdownAuditPending?{code:'ARTIFACT_DELIVERY_AUDIT_DEADLINE'}:null);
    return {verificationDeadlineElapsed:deadlineElapsed&&job.phase!=='completed',auditError,auditDeadline};
   } finally {clearTimeout(timer);}
  },
 });
}

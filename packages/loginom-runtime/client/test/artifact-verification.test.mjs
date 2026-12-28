import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {Page,runtime} from './support/executor-fixture.mjs';

async function fixture({submissionFailure=false,name='sales.csv',bytes=Buffer.from('abc'),conflict=false,uncleanUpload=false,now,captureDownload=false,downloadReceiptState=null,deliver=false}={}) {
  const directory=await mkdtemp(join(tmpdir(),'dock-verify-'));
  const sourcePath=join(directory,'source');await writeFile(sourcePath,bytes);
  const store=await createArtifactStore({directory:join(directory,'store')});
  const artifact=await store.admit({sourcePath,name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
    upload:{directory:'/test',overwrite:conflict?'reject':'replace'}});
  const page=new Page(),elements=page.elements.bind(page),snapshot=page.uiSnapshot.bind(page),locator=page.locator.bind(page);
  const tid=page.prefix+';FileStorageForm;colName_'+name;
  page.elements=()=>[...elements(),page.element(tid,{label:name,kind:'file'}),
    ...(deliver?[page.element(page.prefix+';NavigationBar;NavigationPanel',{label:'NavigationPanel',kind:'panel'}),
      page.element(page.prefix+';FileStorageForm;pnlFileStorage;tbl',{label:'tbl',kind:'table'})]:[])];
  page.uiSnapshot=()=>({...snapshot(),file_storage:{status:'observed',directory:'/test',listing_complete:false},
    ...(deliver?{observation_root:{ref:'ui-nav',identity:{anchor_tid:page.prefix+';NavigationBar;NavigationPanel',path:[]}}}:{})});
  const counts={uploads:0,downloads:0,verifications:0};
  const leaseReleases={upload:0,download:0};
  let capturedDownloadCode=null;
  let receiptReads=0;
  const input={count:async()=>1,isEnabled:async()=>true,elementHandle:async()=>input,dispose:async()=>{},
    evaluate:async fn=>{
      if(deliver){
        const source=fn.toString();
        if(source.includes("return 'foreign'"))return 'settled';
        if(source.includes('FFileSenderManager'))return true;
      }
      return fn({isConnected:true,tagName:'INPUT',type:'file'});
    },setInputFiles:async path=>{
      assert.deepEqual(await readFile(path),bytes);counts.uploads++;
      if(submissionFailure)throw new Error('input completion not confirmed');
    }};
  page.locator=selector=>selector.includes('FileStorageForm;tbrActions') ? {
    count:async()=>1,isVisible:async()=>true,isEnabled:async()=>true,locator:()=>input} : locator(selector);
  let event;page.downloadBytes=bytes;page.dropReply=false;
  const download={url:()=> 'https://loginom.invalid/download',suggestedFilename:()=>name,failure:async()=>null,cancel:async()=>{},
    saveAs:async path=>{counts.downloads++;await writeFile(path,page.downloadBytes);}};
  page.waitForEvent=async()=>new Promise(resolve=>{event=resolve;});
  const click=page.mouse.click;page.mouse.click=async(...args)=>{await click(...args);event(download);};
  const stageUpload=store.stageUpload;store.stageUpload=async id=>{
    const lease=await stageUpload(id);return {...lease,release:async()=>{leaseReleases.upload++;return lease.release();}};
  };
  const stage=store.stageDownload;store.stageDownload=async id=>{
    const lease=await stage(id);return {...lease,verify:async name=>{counts.verifications++;return lease.verify(name);},
      release:async()=>{if(page.failDownloadRelease)throw new Error('cleanup failed');leaseReleases.download++;return lease.release();}};
  };
  const events=[];
  const rt=runtime(page,{artifactStore:store,...(now?{now}:{}),onRecord:async record=>{
    if(page.failJournalPhase===record.phase){page.failJournalPhase=null;throw new Error('journal unavailable');}
    events.push(record);
    return record;
  },execute:async code=>{
    if(code.includes('"receipt_read":true')) {
      receiptReads++;
      if(downloadReceiptState)return {status:'SUCCEEDED',action_key:'operation.inspect',action_revision:'1',
        operation_id:'upload',phase:'observed',effect_possible:false,output:{state:downloadReceiptState},error:null,trace:[]};
    }
    if(captureDownload&&code.includes('async function browserArtifactDownload(')&&!capturedDownloadCode) {
      capturedDownloadCode=code;
      throw new Error('download reply lost before receipt');
    }
    if(conflict&&code.includes('async function browserArtifactUpload'))return {
      status:'FAILED',action_key:'artifact.upload',action_revision:'1',operation_id:'upload',phase:'submitted',
      effect_possible:true,cleanup_complete:true,error:{code:'UPLOAD_PATH_CONFLICT',message:'UPLOAD_PATH_CONFLICT'},trace:[],
      output:{upload_submitted:false,conflict_rejected:true,destination:'/test/'+name}};
    const result=await page.execute(code);
    if(uncleanUpload&&result.action_key==='artifact.upload')result.cleanup_complete=false;
    if(page.dropReply && result.action_key==='artifact.download'){page.dropReply=false;throw new Error('response lost');}
    return result;
  }});
  const observed=await rt.observe();
  const uploadRequest={artifactId:artifact.artifact_id,grantId:artifact.upload.grant_id,
    observationId:observed.output.observation_id,operationId:'upload',...(conflict?{deliveryOperationId:'delivery'}:{})};
  if(!deliver)await rt[conflict?'uploadDeliveredArtifact':'upload'](uploadRequest);
  const request=async()=>{
    const row=await rt.observe();return {operationId:'upload',verificationId:'verify',observationId:row.output.observation_id,
      fileRef:row.output.ui.elements.find(item=>item.tid===tid).ref};
  };
  return {rt,page,events,counts,leaseReleases,uploadRequest,request,artifact,
    capturedDownloadCode:()=>capturedDownloadCode,receiptReads:()=>receiptReads,
    cleanup:async()=>{await store.releaseUploads();await rm(directory,{recursive:true,force:true});}};
}

for(const content of ['abc','bad','longer'])test('current server bytes settle an owned reject conflict: '+content,async()=>{
 const f=await fixture({conflict:true});
 try {
  const request=await f.request();f.page.downloadBytes=content;
  await assert.rejects(()=>f.rt.verifyArtifact(request),/pending upload browser/);
  const result=await f.rt.verifyArtifact({...request,compareExisting:true});
  const inspected=await f.rt.inspect({operationId:'upload'});
  assert.equal(inspected.output.state,'resolved');assert.equal(inspected.output.outcome.output.upload_submitted,false);
  assert.equal(inspected.output.outcome.status,content==='abc'?'SUCCEEDED':'FAILED');
  assert.equal(result.output.bytes_verified,content==='abc');
  assert.deepEqual(f.counts,{uploads:0,downloads:1,verifications:1});
  if(content==='abc'){
   const {verifyTextImportSource}=await import('../lib/text-import-node.mjs');
   const outcome=inspected.output.outcome;
   const source=verifyTextImportSource({source:{artifact_id:f.artifact.artifact_id,upload_operation_id:'upload'},settings:{}},
    [{operation_id:'upload',artifact:f.artifact,outcome}],{complete:true,records:[{sequence:0,operation_id:'upload',
     destination:f.artifact.upload.destination,artifact:f.artifact,outcome,cleanup_confirmed:true}]}).source;
   assert.equal(source.destination,'/test/sales.csv');assert.equal(source.bytes,3);assert.equal(source.sha256,f.artifact.sha256);
  }
  assert.doesNotThrow(()=>f.rt.assertPreparationAllowed());
  assert.deepEqual(await f.rt.verifyArtifact({...request,compareExisting:true}),result);
 }finally{await f.cleanup();}
});

test('lost response during an existing-file comparison reconciles without another download',async()=>{
 const f=await fixture({conflict:true});
 try{
  const request={...await f.request(),compareExisting:true};f.page.dropReply=true;
  assert.equal((await f.rt.verifyArtifact(request)).error.code,'BROWSER_CALL_UNCERTAIN');
  assert.throws(()=>f.rt.assertPreparationAllowed(),/action/);
  const inspected=await f.rt.inspect({operationId:'upload'});
  assert.equal(inspected.output.state,'resolved');assert.equal(inspected.output.outcome.status,'SUCCEEDED');
  assert.deepEqual(f.counts,{uploads:0,downloads:1,verifications:1});
  assert.equal((await f.rt.verifyArtifact(request)).status,'SUCCEEDED');
 }finally{await f.cleanup();}
});

test('failed comparison with unconfirmed local cleanup keeps the runtime blocked',async()=>{
 const f=await fixture({conflict:true});
 try{
  const request={...await f.request(),compareExisting:true};f.page.downloadBytes='bad';f.page.failDownloadRelease=true;
  const result=await f.rt.verifyArtifact(request);
  assert.equal(result.status,'AMBIGUOUS');assert.equal(result.cleanup_complete,false);
  assert.equal(result.error.code,'TRANSFER_CLEANUP_FAILED');
  assert.throws(()=>f.rt.assertPreparationAllowed(),/action/);
  f.page.failDownloadRelease=false;
  assert.equal((await f.rt.inspect({operationId:'upload'})).output.state,'resolved');
  assert.deepEqual(f.counts,{uploads:0,downloads:1,verifications:1});
 }finally{f.page.failDownloadRelease=false;await f.cleanup();}
});

test('verification hashes downloaded bytes once and completes the confirmed transfer',async()=>{
  const f=await fixture();
  try {
    const request=await f.request(),result=await f.rt.verifyArtifact(request);
    assert.equal(result.status,'SUCCEEDED');assert.equal(result.action_key,'artifact.verify');
    assert.equal(result.output.bytes_verified,true);assert.equal(result.output.upload_completion_verified,true);
    assert.equal(result.output.sha256,createHash('sha256').update('abc').digest('hex'));
    assert.deepEqual(await f.rt.verifyArtifact(request),result);
    assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
    const inspected=await f.rt.inspect({operationId:'upload'});
    assert.equal(inspected.output.state,'resolved');
    assert.equal(inspected.output.outcome.output.server_copy_verification.bytes_verified,true);
    assert.equal(inspected.output.outcome.status,'SUCCEEDED');
    assert.doesNotThrow(()=>f.rt.assertPreparationAllowed());
    assert.ok(!JSON.stringify(f.events).includes('dock-verify-'));
    assert.equal(f.events.filter(e=>e.phase==='download_completed').length,1);
    assert.equal(f.events.filter(e=>e.phase==='download_verified').length,1);
    assert.equal(f.events.filter(e=>e.phase==='transfer_completed').length,1);
    assert.equal(f.events.filter(e=>e.phase==='verification_completed').length,1);
    await assert.rejects(()=>f.rt.verifyArtifact({...request,fileRef:'other'}),/different/);
  } finally {await f.cleanup();}
});

test('completion journal failure retains byte proof and retries only finalization after files were released',async()=>{
  for(const phase of ['transfer_completed','verification_completed']) {
    const f=await fixture();
    try {
      const request=await f.request();f.page.failJournalPhase=phase;
      await assert.rejects(()=>f.rt.verifyArtifact(request),/journal unavailable/);
      assert.throws(()=>f.rt.assertPreparationAllowed(),/action/);
      assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
      const inspected=await f.rt.inspect({operationId:'upload'});
      assert.equal(inspected.output.state,'resolved');
      assert.equal((await f.rt.verifyArtifact(request)).output.upload_completion_verified,true);
      assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
      assert.equal(f.events.filter(e=>e.phase==='transfer_completed').length,1);
      assert.equal(f.events.filter(e=>e.phase==='verification_completed').length,1);
    } finally {await f.cleanup();}
  }
});

test('matching bytes without confirmed native submission do not complete the upload',async()=>{
  const f=await fixture({submissionFailure:true});
  try {
    const result=await f.rt.verifyArtifact(await f.request());
    assert.equal(result.output.bytes_verified,true);assert.equal(result.output.upload_completion_verified,false);
    assert.equal((await f.rt.inspect({operationId:'upload'})).output.state,'pending');
    assert.equal(f.events.filter(e=>e.phase==='transfer_completed').length,0);
  } finally {await f.cleanup();}
});

test('unconfirmed cleanup preserves the pending gate despite matching bytes',async()=>{
  const f=await fixture();
  try {
    const request=await f.request();f.page.failDownloadRelease=true;
    const result=await f.rt.verifyArtifact(request);
    assert.equal(result.status,'AMBIGUOUS');assert.equal(result.error.code,'TRANSFER_CLEANUP_FAILED');
    assert.equal(result.output.bytes_verified,true);assert.equal(result.output.upload_completion_verified,false);
    assert.throws(()=>f.rt.assertPreparationAllowed(),/action/);
    assert.equal((await f.rt.inspect({operationId:'upload'})).output.state,'pending');
    assert.equal(f.events.filter(e=>e.phase==='transfer_completed').length,0);
    assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
  } finally {await f.cleanup();}
});

// LAB-2054: inspect advised restore_control, recover refused it for uploads,
// and the model cycled. Both now name one terminal step and stay fail-closed.
test('verification without a download event leaves one terminal blocker, not a recovery cycle',async()=>{
  const f=await fixture();
  try {
    const request=await f.request();
    // The gesture lands; Loginom emits no download event inside the window.
    let expire;const clicked=f.page.mouse.click;
    f.page.waitForEvent=async()=>new Promise((_,reject)=>{expire=()=>reject(Object.assign(new Error('Timeout 15000ms exceeded'),{name:'TimeoutError'}));});
    f.page.mouse.click=async(...args)=>{await clicked(...args).catch(()=>{});expire();};
    const result=await f.rt.verifyArtifact(request);
    assert.equal(result.status,'AMBIGUOUS');assert.equal(result.error.code,'DOWNLOAD_EVENT_MISSING');
    const inspected=await f.rt.inspect({operationId:'upload'});
    assert.equal(inspected.output.state,'pending');
    const refusal=inspected.output.outcome.error;
    assert.equal(refusal.code,'TRANSFER_VERIFICATION_UNRESOLVED');
    assert.doesNotMatch(refusal.message,/restore_control/);assert.match(refusal.message,/report it as a blocker/);
    for(const strategy of ['restore_control','abandon_operation'])
      await assert.rejects(f.rt.recover('upload',{recoveryOperationId:'recover-'+strategy,strategy}),/report it as a blocker/);
    assert.throws(()=>f.rt.assertPreparationAllowed(),/action/);
    assert.deepEqual(f.counts,{uploads:1,downloads:0,verifications:0});
  } finally {await f.cleanup();}
});

// LAB-2054 review: an upload with unconfirmed own cleanup and no verification
// got restore_control from inspect while recover refused it. Both now agree.
test('upload with unconfirmed cleanup and no verification gets one consistent refusal',async()=>{
  const f=await fixture({uncleanUpload:true});
  try {
    const inspected=await f.rt.inspect({operationId:'upload'});
    assert.equal(inspected.output.state,'pending');
    const refusal=inspected.output.outcome.error;
    assert.equal(refusal.code,'CLEANUP_RECEIPT_MISSING');
    assert.doesNotMatch(refusal.message,/restore_control/);assert.match(refusal.message,/report it as a blocker/);
    assert.doesNotMatch(refusal.message,/verification/);
    for(const strategy of ['restore_control','abandon_operation']){
      const error=await f.rt.recover('upload',{recoveryOperationId:'recover-'+strategy,strategy}).then(()=>null,e=>e);
      assert.equal(error?.message,refusal.message);
    }
    assert.throws(()=>f.rt.assertPreparationAllowed(),/action/);
  } finally {await f.cleanup();}
});

test('recover of a confirmed upload awaiting verification keeps the non-terminal refusal',async()=>{
  const f=await fixture();
  try {
    const error=await f.rt.recover('upload',{recoveryOperationId:'recover-early',strategy:'abandon_operation'}).then(()=>null,e=>e);
    assert.match(error?.message??'',/requires server transfer verification/);assert.doesNotMatch(error.message,/report it as a blocker/);
    assert.equal((await f.rt.verifyArtifact(await f.request())).status,'SUCCEEDED');
  } finally {await f.cleanup();}
});

test('same-sized wrong downloaded content fails SHA without repeating upload',async()=>{
  const f=await fixture();
  try {
    f.page.downloadBytes='bad';const result=await f.rt.verifyArtifact(await f.request());
    assert.equal(result.status,'FAILED');assert.equal(result.error.code,'DOWNLOADED_ARTIFACT_MISMATCH');
    assert.equal(result.output.bytes_verified,false);
    assert.equal((await f.rt.inspect({operationId:'upload'})).output.state,'pending');
    assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
  } finally {await f.cleanup();}
});

test('lost download response is recovered and hashed from the existing private copy',async()=>{
  const f=await fixture();
  try {
    const request=await f.request();f.page.dropReply=true;
    assert.equal((await f.rt.verifyArtifact(request)).error.code,'BROWSER_CALL_UNCERTAIN');
    assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:0});
    assert.equal((await f.rt.verifyArtifact(request)).error.code,'BROWSER_CALL_UNCERTAIN');
    await assert.rejects(()=>f.rt.verifyArtifact({...request,verificationId:'other'}),/pending upload browser/);
    const inspected=await f.rt.inspect({operationId:'upload'});
    assert.equal(inspected.output.state,'resolved');
    assert.equal(inspected.output.outcome.output.server_copy_verification.bytes_verified,true);
    assert.equal((await f.rt.verifyArtifact(request)).status,'SUCCEEDED');
    assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
  } finally {await f.cleanup();}
});

test('verification rejects unissued file refs, wrong operation and ID collisions before download',async()=>{
  const f=await fixture();
  try {
    const request=await f.request();
    for(const change of [{fileRef:'ui-unissued'},{operationId:'unknown'},{verificationId:'upload'},{observationId:'expired'}])
      await assert.rejects(()=>f.rt.verifyArtifact({...request,...change}));
    assert.deepEqual(f.counts,{uploads:1,downloads:0,verifications:0});
  } finally {await f.cleanup();}
});

test('local validation or staging failure never marks verification as dispatched and permits safe continuation',async()=>{
 const f=await fixture();let dispatched=0;
 try{
  const initial=await f.request();
  await assert.rejects(()=>f.rt.verifyArtifact({...initial,fileRef:'unissued',onDispatched:()=>dispatched++}));
  assert.equal(dispatched,0);assert.equal(f.counts.downloads,0);
  f.page.failJournalPhase='download_prepared';
  await assert.rejects(()=>f.rt.verifyArtifact({...initial,onDispatched:()=>dispatched++}),/journal unavailable/);
  assert.equal(dispatched,0);assert.equal(f.counts.downloads,0);
  const request=await f.request();
  const result=await f.rt.verifyArtifact({...request,onDispatched:()=>dispatched++});
  assert.equal(result.status,'SUCCEEDED');assert.equal(dispatched,1);assert.equal(f.counts.uploads,1);assert.equal(f.counts.downloads,1);
 }finally{await f.cleanup();}
});


test('Excel preflight and download retain exact byte/hash verification and format refusals',async()=>{
 const bytes=Buffer.from([0x50,0x4b,0xff,0x00]);
 for(const extension of ['XLSX','XLS']){
 const f=await fixture({name:'sales.'+extension,bytes});
 try {
  for(const name of ['sales.xlsx','sales.XLSX','sales.xls','sales.XLS','sales.csv','sales.tsv','sales.txt','response.json','response.JSON'])assert.doesNotThrow(()=>f.rt.preflightDeliveredArtifact({name}));
  for(const name of ['sales.xlsm','file.lgp','sales.xlsx.exe','file.json.exe'])assert.throws(()=>f.rt.preflightDeliveredArtifact({name}),e=>e.code==='ARTIFACT_VERIFICATION_UNSUPPORTED');
  const result=await f.rt.verifyArtifact(await f.request());
  assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.bytes_verified,true);
  assert.equal(result.output.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
 }finally{await f.cleanup();}
 }
 const wrong=await fixture({name:'wrong.xlsx',bytes});
 try {
  wrong.page.downloadBytes=Buffer.from([0x50,0x4b,0xfe,0x00]);
  const r=await wrong.rt.verifyArtifact(await wrong.request());
  assert.equal(r.status,'FAILED');assert.equal(r.error.code,'DOWNLOADED_ARTIFACT_MISMATCH');
  assert.equal(r.output.bytes_verified,false);
 }finally{await wrong.cleanup();}
});

test('LGD delivery verifies original binary bytes and refuses a changed server copy',async()=>{
 const bytes=Buffer.from([0x42,0x47,0x44,0x41,0x54,0x41,0,0xff]);
 for(const changed of [false,true]){
  const f=await fixture({name:'source.LGD',bytes});
  try{
   assert.doesNotThrow(()=>f.rt.preflightDeliveredArtifact({name:'source.LGD'}));
   if(changed)f.page.downloadBytes=Buffer.from([...bytes.subarray(0,-1),0xfe]);
   const r=await f.rt.verifyArtifact(await f.request());
   assert.equal(r.status,changed?'FAILED':'SUCCEEDED');
   assert.equal(r.output.bytes_verified,!changed);
   if(changed)assert.equal(r.error.code,'DOWNLOADED_ARTIFACT_MISMATCH');
   else assert.equal(r.output.sha256,createHash('sha256').update(bytes).digest('hex'));
   assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
  }finally{await f.cleanup();}
 }
});

test('C8 JSON uses the existing exact server-copy byte and hash verification',async()=>{
 const bytes=Buffer.from('{"message":"REST offline fixture","amount":17,"ok":true}'),f=await fixture({name:'response.json',bytes});
 try{
  assert.doesNotThrow(()=>f.rt.preflightDeliveredArtifact({name:'response.json'}));
  const result=await f.rt.verifyArtifact(await f.request());
  assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.bytes_verified,true);
  assert.equal(result.output.sha256,createHash('sha256').update(bytes).digest('hex'));
  assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
 }finally{await f.cleanup();}
});

test('lost download receipt rechecks missing state, preserves upload receipt, and releases both leases after byte verification',async()=>{
 let clock=1_000_000;
 const f=await fixture({now:()=>clock,captureDownload:true});
 try{
  const request=await f.request();
  assert.equal((await f.rt.verifyArtifact(request)).error.code,'BROWSER_CALL_UNCERTAIN');
  assert.ok(f.capturedDownloadCode());
  assert.equal(f.leaseReleases.upload,0);
  assert.equal(f.leaseReleases.download,0);

  const firstInspect=await f.rt.inspect({operationId:'upload'});
  assert.equal(firstInspect.output.state,'pending');
  assert.equal(firstInspect.output.outcome.error.code,'OPERATION_STILL_PENDING');

  const replayedUpload=await f.rt.upload(f.uploadRequest);
  assert.equal(replayedUpload.output.upload_submitted,true);
  assert.equal(replayedUpload.cleanup_complete,true);

  await f.page.execute(f.capturedDownloadCode());
  clock+=500;
  const secondInspect=await f.rt.inspect({operationId:'upload'});
  assert.equal(secondInspect.output.state,'resolved');
  assert.equal(secondInspect.output.cleanup_confirmed,true);
  assert.equal(secondInspect.output.outcome.status,'SUCCEEDED');
  assert.equal(secondInspect.output.outcome.output.upload_submitted,true);
  assert.equal(secondInspect.output.outcome.output.server_copy_verification.bytes_verified,true);
  assert.equal(secondInspect.output.outcome.output.server_copy_verification.upload_completion_verified,true);
  assert.equal(f.leaseReleases.upload,1);
  assert.equal(f.leaseReleases.download,1);
  assert.equal(f.rt.hasUnsettledWork(),false);
 }finally{await f.cleanup();}
});

test('terminal download receipt loss records failure on artifact.verify and preserves the original upload receipt',async()=>{
 const f=await fixture({downloadReceiptState:'unknown'});
 try{
  const request=await f.request();
  f.page.dropReply=true;
  assert.equal((await f.rt.verifyArtifact(request)).error.code,'BROWSER_CALL_UNCERTAIN');

  const firstInspect=await f.rt.inspect({operationId:'upload'});
  assert.equal(firstInspect.output.state,'pending');
  assert.equal(firstInspect.output.effect_state,'unknown');
  assert.equal(firstInspect.output.cleanup_confirmed,false);
  assert.equal(firstInspect.output.outcome.action_key,'artifact.verify');
  assert.equal(firstInspect.output.outcome.operation_id,'verify');
  assert.equal(firstInspect.output.outcome.error.code,'BROWSER_OPERATION_UNKNOWN');
  assert.equal(firstInspect.output.outcome.cleanup_complete,false);
  assert.equal(firstInspect.output.next_steps.some(s=>s.tool==='dock_operation_inspect'||s.tool==='dock_artifact_verify'),false);
  assert.ok(f.events.some(e=>e.phase==='download_receipt_failed'&&e.action_key==='artifact.verify'&&e.operation_id==='verify'));
  assert.equal(f.receiptReads(),1);

  const replayedUpload=await f.rt.upload(f.uploadRequest);
  assert.equal(replayedUpload.action_key,'artifact.upload');
  assert.equal(replayedUpload.output.upload_submitted,true);
  assert.equal(replayedUpload.cleanup_complete,true);

  assert.equal((await f.rt.verifyArtifact(request)).error.code,'BROWSER_OPERATION_UNKNOWN');

  const secondInspect=await f.rt.inspect({operationId:'upload'});
  assert.equal(secondInspect.output.outcome.error.code,'BROWSER_OPERATION_UNKNOWN');
  assert.equal(f.receiptReads(),1);
 }finally{await f.cleanup();}
});

test('delivery resume stops proposing dock_artifact_delivery_resume after missing download receipt expires',async()=>{
 let clock=1_000_000;
 const f=await fixture({now:()=>clock,captureDownload:true,deliver:true});
 try{
  const deliveryReq={operation_id:'delivery',artifact_id:f.artifact.artifact_id,upload_grant_id:f.artifact.upload.grant_id,budget_ms:120000};
  const first=await f.rt.deliverArtifact(deliveryReq);
  assert.equal(first.outcome.status,'AMBIGUOUS');
  assert.equal(f.receiptReads(),1);
  assert.equal(f.counts.uploads,1);
  assert.equal(f.counts.downloads,0);
  assert.equal(first.outcome.next_step.tool,'dock_artifact_delivery_resume');
  assert.equal(first.outcome.next_step.original_operation_id,'delivery');

  clock=1_005_000;
  const inWindow=await f.rt.resumeArtifactDelivery({operation_id:'delivery',resume_id:'resume-in-window',budget_ms:120000});
  assert.equal(inWindow.outcome.status,'AMBIGUOUS');
  assert.equal(inWindow.error.message,'Original delivery receipt remains uncertain');
  assert.equal(f.receiptReads(),2);
  assert.equal(inWindow.outcome.next_step.tool,'dock_artifact_delivery_resume');

  clock=1_010_000;
  const expired1=await f.rt.resumeArtifactDelivery({operation_id:'delivery',resume_id:'resume-expired-1',budget_ms:120000});
  assert.equal(f.receiptReads(),3);
  assert.equal(expired1.outcome.status,'AMBIGUOUS');
  assert.equal(expired1.error.message,'The existing verification remains unresolved; no repeated download allowed');
  assert.equal(expired1.outcome.next_step.tool,undefined);
  assert.equal(expired1.outcome.next_step.original_operation_id,undefined);
  assert.match(expired1.outcome.next_step.instruction,/existing verification remains unresolved/);
  assert.match(expired1.outcome.next_step.instruction,/do not call deliver or resume again; report it as a blocker/);
  assert.equal(JSON.stringify(expired1.outcome.next_step).includes('dock_artifact_delivery_resume'),false);

  clock=1_015_000;
  const expired2=await f.rt.resumeArtifactDelivery({operation_id:'delivery',resume_id:'resume-expired-2',budget_ms:120000});
  assert.equal(f.receiptReads(),3);
  assert.equal(expired2.outcome.status,'AMBIGUOUS');
  assert.equal(expired2.error.message,'The existing verification remains unresolved; no repeated download allowed');
  assert.equal(expired2.outcome.next_step.tool,undefined);
  assert.equal(expired2.outcome.next_step.original_operation_id,undefined);
  assert.equal(JSON.stringify(expired2.outcome.next_step).includes('dock_artifact_delivery_resume'),false);

  assert.equal(f.rt.artifactDeliveryStatus('delivery').outcome.next_step.tool,undefined);
  assert.equal(f.rt.hasUnsettledWork(),true);
  await assert.rejects(()=>f.rt.recover('delivery:upload',{strategy:'restore_control',recoveryOperationId:'rec-1'}),
    /Server-copy verification of this upload ended without a confirmed download.*report it as a blocker/);
  assert.equal(f.counts.uploads,1);
  assert.equal(f.counts.downloads,0);
 }finally{await f.cleanup();}
});

test('delivery stops proposing dock_artifact_delivery_resume immediately when download receipt state is unknown',async()=>{
 const f=await fixture({downloadReceiptState:'unknown',captureDownload:true,deliver:true});
 try{
  const deliveryReq={operation_id:'delivery',artifact_id:f.artifact.artifact_id,upload_grant_id:f.artifact.upload.grant_id,budget_ms:120000};
  const first=await f.rt.deliverArtifact(deliveryReq);
  assert.equal(f.receiptReads(),1);
  assert.equal(first.outcome.status,'AMBIGUOUS');
  assert.equal(first.error.message,'The existing verification remains unresolved; no repeated download allowed');
  assert.equal(first.outcome.next_step.tool,undefined);
  assert.equal(first.outcome.next_step.original_operation_id,undefined);
  assert.equal(JSON.stringify(first.outcome.next_step).includes('dock_artifact_delivery_resume'),false);

  const second=await f.rt.resumeArtifactDelivery({operation_id:'delivery',resume_id:'resume-after-unknown',budget_ms:120000});
  assert.equal(f.receiptReads(),1);
  assert.equal(second.outcome.status,'AMBIGUOUS');
  assert.equal(second.error.message,'The existing verification remains unresolved; no repeated download allowed');
  assert.equal(second.outcome.next_step.tool,undefined);
  assert.equal(second.outcome.next_step.original_operation_id,undefined);
  assert.equal(JSON.stringify(second.outcome.next_step).includes('dock_artifact_delivery_resume'),false);
 }finally{await f.cleanup();}
});

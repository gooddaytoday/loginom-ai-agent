import test from 'node:test';
import assert from 'node:assert/strict';
import {createArtifactDelivery} from '../lib/artifact-delivery.mjs';
import {fixture} from './support/artifact-delivery-fixture.mjs';
const request={operation_id:'delivery',artifact_id:'artifact',upload_grant_id:'grant',budget_ms:120000};
const noEffect=(id,changes={})=>({operation_id:id,action_key:'ui.act',status:'NOT_APPLIED',phase:'preconditions',
 effect_possible:false,cleanup_complete:true,trace:[],error:{code:'UI_REFERENCE_OFFSCREEN'},...changes});

test('folder navigation reobserves after a proven no-effect stale epoch with a new action ID',async()=>{
 const f=fixture(),observe=f.runtime.observe,act=f.runtime.uiAct;let stale=true,reads=0;const attempts=[];
 f.runtime.observe=async options=>{reads++;const r=await observe(options);r.output.observation_id='obs-'+reads;r.output.ui.elements.forEach(e=>{e.ref+=':read-'+reads;});return r;};
 f.runtime.uiAct=async(a,o)=>{
  attempts.push({id:o.operationId,observation:o.observationId,ref:a.ref});
  if(stale){stale=false;return noEffect(o.operationId,{error:{code:'UI_EPOCH_CHANGED'}});}
  return act({...a,ref:a.ref.replace(/:read-\d+$/,'')},o);
 };
 const result=await f.service.deliver(request);
 assert.equal(result.outcome.status,'SUCCEEDED');assert.equal(f.calls.filter(x=>x==='upload').length,1);
 assert.equal(result.outcome.reused,undefined);
 assert.equal(attempts.length,3);assert.notEqual(attempts[0].id,attempts[1].id);
 assert.notEqual(attempts[0].observation,attempts[1].observation);assert.notEqual(attempts[0].ref,attempts[1].ref);
});

for(const fault of ['ambiguous','effect','missing_effect','cleanup','foreign','phase','code','throw','owner','tab','directory','kind','persistent'])test('stale folder navigation refuses unsafe or unbounded continuation: '+fault,async()=>{
 const f=fixture(),observe=f.runtime.observe;let attempts=0;
 f.runtime.observe=async options=>{const r=await observe(options);if(attempts&&fault==='owner')r.output.dom_epoch.document='foreign';if(attempts&&fault==='tab')r.output.active_tab_ref='foreign';if(attempts&&fault==='directory')r.output.file_storage.directory='/foreign';if(attempts&&fault==='kind')r.output.ui.elements.forEach(e=>{if(e.storage_entry)e.storage_entry.kind='file';});return r;};
 f.runtime.uiAct=async(a,o)=>{
  attempts++;if(fault==='throw')throw Error('Browser reply lost');
  return {...noEffect(o.operationId),operation_id:fault==='foreign'?'foreign':o.operationId,status:fault==='ambiguous'?'AMBIGUOUS':'NOT_APPLIED',
   phase:fault==='phase'?'execution':'preconditions',effect_possible:fault==='missing_effect'?undefined:fault==='effect',cleanup_complete:fault!=='cleanup',
   error:{code:fault==='code'?'BROWSER_CALL_UNCERTAIN':'UI_EPOCH_CHANGED'}};
 };
 const result=await f.service.deliver(request);
 assert.equal(result.outcome.status,['owner','tab','directory','kind','persistent'].includes(fault)?'NOT_APPLIED':'AMBIGUOUS');assert.equal(result.outcome.upload_submitted_or_unknown,false);
 assert.equal(attempts,fault==='persistent'?3:1);assert.ok(!f.calls.includes('upload'));
});

test('cancellation after a no-effect stale refusal prevents the next navigation attempt',async()=>{
 const f=fixture(),controller=new AbortController();let attempts=0;
 f.runtime.uiAct=async(a,o)=>{attempts++;controller.abort();return noEffect(o.operationId,{error:{code:'UI_EPOCH_CHANGED'}});};
 const result=await f.service.deliver(request,{signal:controller.signal});
 assert.equal(attempts,1);assert.equal(result.outcome.status,'NOT_APPLIED');assert.ok(!f.calls.includes('upload'));
});
for(const interruption of ['cancel','deadline','both'])test('confirmed verification completes despite '+interruption,async()=>{
 let clock=0;
 const f=fixture(undefined,'/',{now:()=>clock}),verify=f.runtime.verifyDeliveredArtifact,controller=new AbortController();
 f.runtime.verifyDeliveredArtifact=async options=>{
  const result=await verify(options);
  if(interruption!=='deadline')controller.abort('Request timed out');if(interruption!=='cancel')clock=200000;
  return result;
 };
 const result=await f.service.deliver(request,{signal:controller.signal});
 assert.equal(result.outcome.status,'SUCCEEDED',JSON.stringify(result));
 assert.equal(f.events.at(-1).phase,'artifact_delivery_completed');assert.equal(f.service.unsettled,false);
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,1);
});
test('a failed completion acknowledgement resumes from committed proof without another transfer',async()=>{
 let failed=false;
 const f=fixture(undefined,'/',{record:async event=>{
  if(event.phase==='artifact_delivery_completed'&&!failed){failed=true;throw Object.assign(Error('Disk unavailable'),{code:'EIO'});}
  return event;
 }}),inspect=f.runtime.inspect;
 f.runtime.inspect=async options=>{const result=await inspect(options);result.output.operation_id='delivery:upload';result.output.outcome.operation_id='delivery:upload';return result;};
 const first=await f.service.deliver(request);
 assert.equal(first.error.code,'ARTIFACT_DELIVERY_INCOMPLETE');assert.equal(first.error.cause_code,'EIO');assert.equal(first.error.message,'Disk unavailable');
 assert.equal(first.outcome.next_step.tool,'dock_artifact_delivery_resume');
 const result=await f.service.resume({operation_id:'delivery',resume_id:'ack-completed',budget_ms:1000});
 assert.equal(result.outcome.status,'SUCCEEDED');assert.equal(f.service.unsettled,false);
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,1);
});
for(const error of ['Request timed out',{code:'RECEIPT_READ_FAILED',message:'Original receipt temporarily unavailable'},
 {code:-32001,message:'Request timed out'},null,undefined,
 ...['ABORT_ERR','ERR_ASSERTION','BROWSER_CLOSED'].map(code=>Object.assign(Error('Internal failure '+code),{code}))])test('post-verification failure exposes an executable inspection-only resume: '+JSON.stringify(error),async()=>{
 let clock=0,failed=false;
 const f=fixture(undefined,'/',{now:()=>clock}),inspect=f.runtime.inspect;
 f.runtime.inspect=async options=>{
  assert.equal(options.operationId,'delivery:upload');
  if(f.calls.includes('verify')&&!failed){failed=true;throw error;}
  const result=await inspect(options);
  result.output.operation_id='delivery:upload';result.output.outcome.operation_id='delivery:upload';
  return result;
 };
 const first=await f.service.deliver(request);
 assert.equal(first.outcome.status,'AMBIGUOUS');assert.equal(f.service.unsettled,true);
 assert.equal(first.error.message,error?.message??error??'Artifact delivery failed without an error message');
 assert.equal(first.error.code,'ARTIFACT_DELIVERY_INCOMPLETE');
 assert.equal(first.error.cause_code,error?.code==null?undefined:String(error.code));
 assert.equal(first.outcome.next_step.tool,'dock_artifact_delivery_resume');
 assert.equal(first.outcome.next_step.original_operation_id,request.operation_id);
 // The resume refusal of an unresolved verification is final: the hint must not invite another deliver/resume.
 assert.match(first.outcome.next_step.instruction,/remains unresolved, the delivery stays unconfirmed: do not call deliver or resume again/);
 clock=200000;
 const retry={operation_id:request.operation_id,resume_id:'inspect-completed',budget_ms:1000};
 const promise=f.service.resume(retry),result=await promise;
 assert.equal(f.service.resume(retry),promise);assert.equal(result.outcome.status,'SUCCEEDED');
 assert.equal(f.service.unsettled,false);assert.equal(f.events.at(-1).phase,'artifact_delivery_completed');
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,1);
});
test('a 1000 ms request still delivers a small attachment after slower navigation',async()=>{
 let clock=0;
 const f=fixture(undefined,'/',{now:()=>clock}),observe=f.runtime.observe;
 f.runtime.observe=async options=>{clock+=500;return observe(options);};
 const result=await f.service.deliver({...request,budget_ms:1000});
 assert.equal(result.outcome.status,'SUCCEEDED',JSON.stringify(result));
 assert.equal(f.calls.filter(c=>c==='upload').length,1);
 assert.equal(f.calls.filter(c=>c==='verify').length,1);
 assert.equal(f.events.find(e=>e.phase==='artifact_delivery_prepared').deadline_at,121000);
});
async function callManagedDelivery(t,deliverArtifact,args,gateWait=0){
 const {Client}=await import('@modelcontextprotocol/sdk/client/index.js');
 const {Server}=await import('@modelcontextprotocol/sdk/server/index.js');
 const {InMemoryTransport}=await import('@modelcontextprotocol/sdk/inMemory.js');
 const {CallToolRequestSchema}=await import('@modelcontextprotocol/sdk/types.js');
 const {runtimeCallTimeout}=await import('../../src/call-timeout.mjs');
 const {deliveryApiTools,dispatchNodeApi}=await import('../lib/node-api.mjs');
 const {nodeResultReply}=await import('../lib/node-result-reply.mjs');
 const server=new Server({name:'delivery-runtime',version:'1'},{capabilities:{tools:{}}});
 const client=new Client({name:'delivery-owner',version:'1'});
 server.setRequestHandler(CallToolRequestSchema,async({params},{signal})=>{
  const requestStartedAt=Date.now();
  t.mock.timers.tick(gateWait);
  const result=await dispatchNodeApi({tools:deliveryApiTools,deliverArtifact},
   params.name,params.arguments,{signal,requestStartedAt});
  return nodeResultReply(result,{userProfile:true,tool:params.name});
 });
 const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
 await server.connect(serverTransport);
 await client.connect(clientTransport);
 t.after(async()=>{await client.close();await server.close();});
 t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
 const name='dock_artifact_deliver',timeout=runtimeCallTimeout(name,args);
 const reply=await client.callTool({name,arguments:args},undefined,{timeout});
 return {receipt:JSON.parse(reply.content[0].text),timeout};
}
test('slow folder transitions return a resumable delivery receipt before the managed MCP timeout',async t=>{
 const f=fixture(undefined,'/',{now:()=>Date.now()}),observe=f.runtime.observe;
 const folders=['user','dock-p3','archive','incoming','samples'],readDirectories=new Set();
 f.artifact.upload.directory='/'+folders.join('/');
 f.artifact.upload.destination=f.artifact.upload.directory+'/input.csv';
 f.runtime.observe=async options=>{
  const result=await observe(options),state=result.output,directory=state.file_storage.directory;
  const folder=folders[directory.split('/').filter(Boolean).length];
  if(folder){
   const row=state.ui.elements.find(e=>e.tid.includes(';colName_'));
   const tid=state.workflow_ref.prefix+';FileStorageForm;colName_'+folder;
   Object.assign(row,{tid,ref:'ui-'+tid,label:folder,storage_entry:{kind:'folder'}});
  }
  if(options.rootRef?.endsWith(';NavigationBar;NavigationPanel')&&!readDirectories.has(directory)){
   // Each directory settles within its own 30 s limit. Their combined waits
   // would exhaust the transport while the operation budget still has time.
   readDirectories.add(directory);
   t.mock.timers.tick(Math.min(24000,(options.deadlineAt??Infinity)-Date.now()));
  }
  return result;
 };
 const {receipt,timeout}=await callManagedDelivery(t,f.service.deliver,{...request,budget_ms:300000},5000);
 assert.equal(receipt.error?.code,'ARTIFACT_DELIVERY_INCOMPLETE');
 assert.match(receipt.error.message,/readiness timeout: storage navigation loaded/);
 assert.equal(receipt.state,'settled');
 assert.equal(receipt.status,'NOT_APPLIED');
 assert.equal(receipt.cleanup_complete,true);
 assert.equal(receipt.output.upload_submitted_or_unknown,false);
 assert.equal(receipt.next_step.tool,'dock_artifact_delivery_resume');
 assert.ok(Date.now()>=72000&&Date.now()<=timeout-15000,`elapsed ${Date.now()} ms, MCP timeout ${timeout} ms`);
 assert.ok(!f.calls.includes('upload'));
});
for(const {uploadMs,verifyMs} of [{uploadMs:24000,verifyMs:0},{uploadMs:18000,verifyMs:20000}]){
 test(`managed delivery ${uploadMs===24000?'verifies after the navigation limit':'returns a receipt when verification outlives the request'}`,async t=>{
  const f=fixture(undefined,'/',{now:()=>Date.now()}),observe=f.runtime.observe;
  const upload=f.runtime.uploadDeliveredArtifact,verify=f.runtime.verifyDeliveredArtifact;
  f.artifact.upload.directory='/user';
  f.artifact.upload.destination='/user/input.csv';
  let initial=true,uploaded=false;
  f.runtime.observe=async options=>{
   if(initial){initial=false;t.mock.timers.tick(10000);}
   if(!uploaded&&options.rootRef?.endsWith(';NavigationBar;NavigationPanel'))t.mock.timers.tick(29000);
   return observe(options);
  };
  f.runtime.uploadDeliveredArtifact=async options=>{
   t.mock.timers.tick(uploadMs);uploaded=true;return upload(options);
  };
  f.runtime.verifyDeliveredArtifact=async options=>{
   const remaining=(options.deadlineAt??Infinity)-Date.now();
   if(remaining<verifyMs){
    options.onDispatched();f.calls.push('verify');
    t.mock.timers.tick(remaining);
    return {error:{code:'BROWSER_CALL_UNCERTAIN'}};
   }
   t.mock.timers.tick(verifyMs);
   return verify(options);
  };
  const {receipt,timeout}=await callManagedDelivery(t,f.service.deliver,{...request,budget_ms:300000});
  assert.equal(receipt.state,'settled');
  assert.equal(receipt.status,verifyMs===0?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(receipt));
  assert.equal(f.calls.filter(call=>call==='upload').length,1);
  assert.equal(f.calls.filter(call=>call==='verify').length,1);
  if(verifyMs===0){
   assert.equal(receipt.output.sha256,f.artifact.sha256);
   assert.equal(Date.now(),92000);
  }else{
   assert.equal(receipt.error.code,'ARTIFACT_DELIVERY_INCOMPLETE');
   assert.equal(receipt.output.upload_submitted_or_unknown,true);
   assert.equal(receipt.output.inspection_required,true);
   assert.equal(receipt.next_step.original_operation_id,request.operation_id);
   assert.equal(f.calls.filter(call=>call==='inspect').length,1,'return the receipt before starting another browser request');
   assert.ok(Date.now()>=86000&&Date.now()<timeout,`elapsed ${Date.now()} ms, MCP timeout ${timeout} ms`);
  }
 });
}
async function managedUploadRuntime({artifactStore,onRecord,execute}){
 const vm=await import('node:vm');
 const {createActionRuntime}=await import('../lib/executor.mjs');
 const {Page,origin,build}=await import('./support/workspace-ui-fixture.mjs');
 const page=new Page(),prefix='MF;TF-1';
 page.add('div',prefix+';FileStorageForm;pnlFileStorage;tbl');
 const nav=page.add('div',prefix+';NavigationBar;NavigationPanel');
 for(const [index,name] of ['Файлы','user'].entries()){
  const button=page.add('div',prefix+';cnrNaviMode;b.s-'+index,'',undefined,nav);
  page.add('span',null,name,undefined,button).attrs.class='x-btn-inner-default-toolbar-small';
 }
 return createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,
  targetOrigin:origin,targetBuild:build,now:()=>Date.now(),artifactStore,onRecord,
  execute:(code,options)=>execute(code,options,()=>vm.runInContext(`(${code})`,page.context)(page))});
}
for(const debugDialog of [false,true])test('delivery resumes after one unavailable journal append: '+(debugDialog?'recovered browser refusal':'direct browser refusal'),{timeout:10000},async t=>{
 const {access,mkdir,mkdtemp,readFile,rename,rm,rmdir,writeFile}=await import('node:fs/promises');
 const {join}=await import('node:path');
 const {tmpdir}=await import('node:os');
 const {createHash}=await import('node:crypto');
 const {createArtifactStore}=await import('../lib/artifacts.mjs');
 const {createExecutionJournal}=await import('../lib/execution-journal.mjs');
 const root=await mkdtemp(join(tmpdir(),'delivery-retry-journal-'));
 const removalGate=Promise.withResolvers();
 t.after(async()=>{removalGate.resolve();await rm(root,{recursive:true,force:true});});
 if(!debugDialog)removalGate.resolve();
 const csv='id\n1\n',sourcePath=join(root,'input.csv');
 await writeFile(sourcePath,csv);
 const store=await createArtifactStore({directory:join(root,'store')});
 const artifact=await store.admit({sourcePath,name:'input.csv',bytes:Buffer.byteLength(csv),
  sha256:createHash('sha256').update(csv).digest('hex'),upload:{directory:'/user',overwrite:'replace'}});
 const args={...request,artifact_id:artifact.artifact_id,upload_grant_id:artifact.upload.grant_id};
 const uploadId=args.operation_id+':upload';
 const refusal=noEffect(uploadId,{action_key:'artifact.upload',action_revision:'1',output:{upload_submitted:false},
  error:{code:'UPLOAD_DESTINATION_UNAVAILABLE',message:'Destination unavailable'}});
 const journal=createExecutionJournal({directory:root,metadata:{sessionId:'delivery-retry'}});
 const journalPath=join(root,'execution-events.jsonl'),backupPath=join(root,'execution-events.backup');
 let copy,failedWrites=0,submissions=0,reads=0,releases=0;
 const runtime=await managedUploadRuntime({
  artifactStore:{getUploadGrant:store.getUploadGrant,async stageUpload(id){
   const lease=await store.stageUpload(id);
   copy=lease.path;
   return {...lease,async release(){releases++;await removalGate.promise;await lease.release();}};
  }},
  async onRecord(event,options){
   if(debugDialog&&event.phase==='artifact_delivery_resume_started'){
    await access(copy);
    removalGate.resolve();
   }
   if(event.operation_id!==uploadId||event.phase!=='completed'||failedWrites)return journal(event,options);
   await rename(journalPath,backupPath);
   await mkdir(journalPath);
   try{return await journal(event,options);}
   catch(error){failedWrites++;throw error;}
   finally{await rmdir(journalPath);await rename(backupPath,journalPath);}
  },
  async execute(code,options,run){
   if(code.includes('async function browserArtifactUpload(')){
    submissions++;
    if(debugDialog)throw Object.assign(Error('Owned upload dialog interrupted the reply'),{code:'UPLOAD_DEBUG_DIALOG'});
    return refusal;
   }
   if(code.includes('"receipt_read":true')){
    reads++;
    return {operation_id:uploadId,action_key:'operation.inspect',action_revision:'1',status:'SUCCEEDED',phase:'observed',
     effect_possible:false,output:{state:'completed',receipt:refusal},error:null,trace:[]};
   }
   return run();
  }
 });
 const initial=await runtime.deliverArtifact(args);
 assert.equal(initial.outcome.status,'AMBIGUOUS');
 assert.equal(initial.error.code,'ARTIFACT_DELIVERY_INCOMPLETE');
 assert.equal(failedWrites,1);
 const resumed=await runtime.resumeArtifactDelivery({operation_id:args.operation_id,resume_id:'journal-restored',budget_ms:120000});
 const inspected=await runtime.inspect({operationId:uploadId});
 assert.equal(resumed.operation_id,args.operation_id);
 assert.equal(resumed.upload_operation_id,uploadId);
 assert.equal(resumed.outcome.status,'NOT_APPLIED');
 assert.equal(resumed.outcome.code,'UPLOAD_DESTINATION_UNAVAILABLE');
 assert.equal(inspected.output.state,'resolved');
 assert.equal(inspected.output.cleanup_confirmed,true);
 assert.equal(runtime.hasUnsettledWork(),false);
 assert.deepEqual({submissions,reads,releases},{submissions:1,reads:Number(debugDialog),releases:1});
 await assert.rejects(access(copy),{code:'ENOENT'});
 const rows=(await readFile(journalPath,'utf8')).trimEnd().split('\n').map(line=>JSON.parse(line));
 const reconciled=rows.filter(row=>row.operation_id===uploadId&&row.phase==='reconciled');
 assert.equal(reconciled.length,1);
 assert.equal(reconciled[0].outcome.status,'NOT_APPLIED');
});
for(const slow of ['upload','original receipt','staging'])test('managed delivery bounds a late '+slow,async t=>{
 const {artifact}=fixture();
 artifact.upload={...artifact.upload,directory:'/user',destination:'/user/input.csv'};
 const uploads=[],receipts=[],records=[];let released=0;
 const advance=(timeout,delay)=>{
  t.mock.timers.tick(Math.min(timeout,delay));
  if(timeout<delay)throw Error('Browser transport timed out');
 };
 const runtime=await managedUploadRuntime({
  artifactStore:{getUploadGrant:()=>artifact,stageUpload:async()=>({
   path:'/fixture/staged.csv',
   verify:async()=>{if(slow==='staging')t.mock.timers.tick(15000);},
   release:async()=>{released++;}
  })},
  onRecord:async event=>{records.push(event);return event;},
  execute:async(code,{timeout},run)=>{
   if(code.includes('async function browserArtifactUpload(')){
    uploads.push(Date.now());
    if(slow==='upload')advance(timeout,24000);
    else{
     advance(timeout,15000);
     setImmediate(()=>t.mock.timers.tick(100));
     throw Object.assign(Error('Owned upload dialog interrupted the reply'),{code:'UPLOAD_DEBUG_DIALOG'});
    }
    throw Error('Browser upload reply was lost');
   }
   if(code.includes('"receipt_read":true')){
    receipts.push(Date.now());
    advance(timeout,9000);
    throw Error('Original upload receipt was unavailable');
   }
   return run();
  }});
 const {receipt,timeout}=await callManagedDelivery(t,runtime.deliverArtifact,request,84000);
 assert.equal(receipt.state,'settled');
 assert.ok(Date.now()<=timeout-5000,`elapsed ${Date.now()} ms, MCP timeout ${timeout} ms`);
 if(slow==='staging'){
  assert.deepEqual(uploads,[]);
  assert.equal(receipt.status,'NOT_APPLIED');
  assert.equal(receipt.output.code,'UPLOAD_DEADLINE');
  assert.equal(receipt.cleanup_complete,true);
  assert.equal(receipt.output.upload_submitted_or_unknown,false);
  assert.equal(released,1);
  return;
 }
 assert.equal(released,0);
 assert.deepEqual(uploads,[84000]);
 assert.equal(receipts.length,slow==='upload'?0:1);
 assert.equal(receipt.status,'AMBIGUOUS');
 assert.equal(receipt.error.code,'ARTIFACT_DELIVERY_INCOMPLETE');
 assert.equal(receipt.output.upload_operation_id,'delivery:upload');
 assert.equal(receipt.output.upload_submitted_or_unknown,true);
 assert.equal(receipt.output.inspection_required,true);
 assert.equal(receipt.next_step.original_operation_id,request.operation_id);
 assert.equal(runtime.artifactDeliveryStatus('delivery').upload_operation_id,'delivery:upload');
 assert.ok(records.some(event=>event.phase==='artifact_delivery_upload_receipt'));
});
const stalledUploadRecords={
 'transport diagnostics':'artifact_upload_transport_failed',
 'executor completion':'completed',
 'delivery upload receipt':'artifact_delivery_upload_receipt',
 'executor completion after a 99 s transport failure':'completed',
};
for(const slow of ['local copy','verification of the copy','preparation journal',...Object.keys(stalledUploadRecords)]){
 test('managed delivery replies during stalled '+slow,async t=>{
  const {mkdtemp,writeFile,access,unlink,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {artifact}=fixture();
  artifact.upload={...artifact.upload,directory:'/user',destination:'/user/input.csv'};
  const directory=await mkdtemp(join(tmpdir(),'late-upload-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const path=join(directory,artifact.name);
  const started=Promise.withResolvers(),finished=Promise.withResolvers(),uploadReceipt=Promise.withResolvers();
  const uploadId=request.operation_id+':upload',writtenPhases=[];
  let uploads=0,releases=0,journal=Promise.resolve();
  const stalledRecord=stalledUploadRecords[slow];
  const earlyFailure=slow==='executor completion after a 99 s transport failure';
  const stall=ms=>new Promise(resolve=>{setTimeout(resolve,ms);started.resolve();});
  const runtime=await managedUploadRuntime({
   artifactStore:{getUploadGrant:()=>artifact,stageUpload:async()=>{
    await writeFile(path,'abc');
    if(slow==='local copy')await stall(22000);
    return {path,verify:async()=>{if(slow==='verification of the copy')await stall(22000);},
     release:async()=>{releases++;await unlink(path);finished.resolve();}};
   }},
   // The production execution journal serializes appends, including terminal
   // records. Removing only the await on an early diagnostic still blocks.
   onRecord:event=>{
    const written=journal.then(async()=>{
     if(slow==='preparation journal'&&event.phase==='prepared')await stall(22000);
     if(stalledRecord===event.phase&&[request.operation_id,uploadId].includes(event.operation_id)){
      await stall(6000);
      finished.resolve();
     }
     if(event.operation_id===uploadId&&event.phase==='completed')writtenPhases.push(event.phase);
     if(event.operation_id===request.operation_id&&event.phase==='artifact_delivery_upload_receipt'){
      writtenPhases.push(event.phase);
      uploadReceipt.resolve(event.upload);
     }
     return event;
    });
    journal=written.catch(()=>{});
    return written;
   },
   execute:async(code,{timeout},run)=>{
    if(!code.includes('async function browserArtifactUpload('))return run();
    uploads++;
    t.mock.timers.tick(timeout-(earlyFailure?1000:0));
    throw Error('Browser transport timed out');
   }
  });
  const reply=callManagedDelivery(t,runtime.deliverArtifact,request,84000);
  await started.promise;
  if(!stalledRecord)t.mock.timers.tick(15000);
  if(earlyFailure)t.mock.timers.tick(1000);
  const flush=new Promise(resolve=>setImmediate(()=>resolve(null)));
  const early=await Promise.race([reply,flush]);
  // Ensure the red test reaches the actual MCP timeout even when no work
  // is bounded before it.
  if(!early)t.mock.timers.tick(stalledRecord?6000:7000);
  const {receipt,timeout}=early??await reply;
  assert.ok(Date.now()<=timeout-5000);
  assert.equal(receipt.state,'settled');
  assert.equal(receipt.status,stalledRecord?'AMBIGUOUS':'NOT_APPLIED');
  assert.equal(receipt.output.upload_submitted_or_unknown,!!stalledRecord);
  assert.equal(uploads,stalledRecord?1:0);
  if(stalledRecord){
   assert.equal(receipt.error.code,'ARTIFACT_DELIVERY_INCOMPLETE');
   assert.equal(receipt.next_step.original_operation_id,request.operation_id);
   assert.equal(receipt.output.upload_operation_id,uploadId);
   assert.equal(receipt.output.inspection_required,true);
   assert.equal(runtime.hasUnsettledWork(),true);
  }else{
   assert.equal(receipt.output.code,'UPLOAD_DEADLINE');
   assert.notEqual(receipt.output.inspection_required,true);
   assert.equal(receipt.cleanup_complete,false);
  }
  t.mock.timers.tick(stalledRecord?6000:7000);
  await finished.promise;
  if(stalledRecord){
   const recorded=await uploadReceipt.promise;
   assert.equal(recorded.operation_id,uploadId);
   assert.equal(recorded.error.code,'BROWSER_CALL_UNCERTAIN');
   assert.deepEqual(writtenPhases,['completed','artifact_delivery_upload_receipt']);
   assert.equal(releases,0);
  }else{
   assert.equal(releases,1);
   await assert.rejects(access(path),{code:'ENOENT'});
   assert.equal(runtime.artifactDeliveryStatus('delivery').outcome.cleanup_complete,true);
  }
 });
}
for (const [mode, slowPhase, conflict=false] of [
  ['transport timeout', null],
  ['transport timeout', 'receipt_recovered'],
  ['transport timeout', 'artifact_delivery_upload_reconciled'],
  ['owned debug dialog', null],
  ['owned debug dialog', 'upload_receipt_recovered'],
  ['owned debug dialog', 'completed'],
  ['owned debug dialog', 'artifact_delivery_upload_receipt'],
  ['owned debug dialog', 'artifact_delivery_not_applied'],
  ['transport timeout', 'receipt_recovered', true],
]) {
  const scenario=[mode,slowPhase??'fast journal',...(conflict?['path conflict']:[])].join(', ');
  test('managed delivery recovers the original refusal: '+scenario, {timeout: 5000}, async t=>{
    const {artifact}=fixture();
    artifact.upload={...artifact.upload,directory:'/user',destination:'/user/input.csv'};
    if(conflict)artifact.upload.overwrite='reject';
    const uploadId=request.operation_id+':upload';
    const blocked=Promise.withResolvers();
    const events=[];
    const terminalPhase=conflict?'artifact_delivery_rejected':'artifact_delivery_not_applied';
    const expectedPhases=mode==='owned debug dialog'
      ? ['upload_receipt_recovered','completed','artifact_delivery_upload_receipt',terminalPhase]
      : ['completed','artifact_delivery_upload_receipt','receipt_recovered','artifact_delivery_upload_reconciled',terminalPhase];
    let submissions=0, reads=0, releases=0, journal=Promise.resolve();
    const code=conflict?'UPLOAD_PATH_CONFLICT':'UPLOAD_DESTINATION_UNAVAILABLE';
    const refusal={
      operation_id:uploadId,action_key:'artifact.upload',action_revision:'1',
      status:conflict?'FAILED':'NOT_APPLIED',phase:'preconditions',effect_possible:false,cleanup_complete:true,
      output:{upload_submitted:false,...(conflict?{conflict_rejected:true}:{})},error:{code,message:code},trace:[]
    };
    const runtime=await managedUploadRuntime({
      artifactStore:{getUploadGrant:()=>artifact,stageUpload:async()=>({
        path:'/fixture/staged.csv',verify:async()=>{},release:async()=>{releases++;}
      })},
      onRecord:event=>{
        const written=journal.then(async()=>{
          if(event.phase===slowPhase){
            await new Promise(resolve=>{setTimeout(resolve,6500);blocked.resolve();});
          }
          if(expectedPhases.includes(event.phase)||event.phase==='artifact_upload_transport_failed')events.push(event.phase);
          return event;
        });
        journal=written.catch(()=>{});
        return written;
      },
      execute:async(code,{timeout},run)=>{
        if(code.includes('async function browserArtifactUpload(')){
          submissions++;
          if(mode==='owned debug dialog'){
            t.mock.timers.tick(timeout-1100);
            setImmediate(()=>t.mock.timers.tick(100));
            throw Object.assign(Error('Owned upload dialog interrupted the reply'),{code:'UPLOAD_DEBUG_DIALOG'});
          }
          t.mock.timers.tick(timeout);
          throw Error('Browser transport timed out');
        }
        if(code.includes('"receipt_read":true')){
          reads++;
          return {
            operation_id:uploadId,action_key:'operation.inspect',action_revision:'1',
            status:'SUCCEEDED',phase:'observed',effect_possible:false,
            output:{state:'completed',receipt:refusal},error:null,trace:[]
          };
        }
        return run();
      }
    });
    const gateWait=mode==='owned debug dialog'?84000:64000;
    const reply=callManagedDelivery(t,runtime.deliverArtifact,request,gateWait);
    if(slowPhase){
      // Drive the actual SDK timeout on a broken implementation so the test
      // reports a missing receipt without waiting on the real clock.
      void reply.catch(()=>{});
      await Promise.race([blocked.promise,reply]);
      t.mock.timers.tick(1000);
      if(!await Promise.race([reply.then(()=>true),new Promise(resolve=>setImmediate(resolve,false))])){
        t.mock.timers.tick(5000);
      }
    }
    const {receipt,timeout}=await reply;
    assert.equal(Date.now(),slowPhase?100000:99000);
    assert.equal(timeout,105000);
    assert.equal(receipt.operation_id,request.operation_id);
    assert.equal(receipt.output.upload_operation_id,uploadId);
    assert.equal(receipt.status,refusal.status);
    assert.equal(receipt.output.code,code);
    assert.equal(receipt.cleanup_complete,true);
    if(!conflict)assert.equal(receipt.output.upload_submitted_or_unknown,false);
    assert.equal(submissions,1);
    assert.equal(reads,1);
    assert.equal(releases,1);
    if(slowPhase){
      assert.deepEqual(events,expectedPhases.slice(0,expectedPhases.indexOf(slowPhase)));
      t.mock.timers.tick(5500);
    }
    await new Promise(setImmediate);
    await journal;
    assert.deepEqual(events,[...expectedPhases,'artifact_upload_transport_failed']);
  });
}
test('an expired pre-upload checkpoint resumes successfully without repeating an upload',async()=>{
 let clock=0,failed=false;
 const f=fixture(undefined,'/',{now:()=>clock}),observe=f.runtime.observe;
 f.runtime.observe=async options=>{if(f.calls.length&&!failed){failed=true;clock=200000;throw Error('Read transport failed');}return observe(options);};
 await f.service.deliver({...request,budget_ms:1000});
 const retry={operation_id:'delivery',resume_id:'renew-and-deliver',budget_ms:1000};
 const promise=f.service.resume(retry),result=await promise;
 assert.equal(result.outcome.status,'SUCCEEDED');assert.equal(f.service.resume(retry),promise);
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,1);
 assert.equal(f.events.filter(e=>e.phase==='artifact_delivery_prepared').at(-1).deadline_at,321000);
});
test('a settled pre-upload pause can renew its expired deadline only once',async()=>{
 let clock=0,fail=true;
 const f=fixture(undefined,'/',{now:()=>clock}),observe=f.runtime.observe;
 f.runtime.observe=async options=>{if(fail&&f.calls.length){clock+=200000;throw Error('Read transport failed');}return observe(options);};
 const first=await f.service.deliver({...request,budget_ms:1000});
 assert.equal(first.outcome.status,'NOT_APPLIED');assert.equal(first.outcome.cleanup_complete,true);
 assert.equal(first.outcome.inspection_required,false);assert.ok(!f.calls.includes('upload'));
 const retry={operation_id:'delivery',resume_id:'renew-once',budget_ms:1000};
 const second=await f.service.resume(retry);
 assert.equal(second.outcome.status,'NOT_APPLIED');assert.ok(!f.calls.includes('upload'));
 clock+=200000;fail=false;
 assert.throws(()=>f.service.resume({...retry,resume_id:'no-second-renewal'}),/deadline elapsed/);
});
for(const fault of [null,'document','workflow','tab','offscreen','disabled','masked'])test('Files navigation waits for an owned reachable toolbar before delivery: '+fault,async()=>{
 let clock=0,opened=false,reads=0;
 const f=fixture(undefined,'/',{now:()=>clock}),observe=f.runtime.observe,act=f.runtime.uiAct;
 f.runtime.observe=async options=>{
  const result=await observe(options);
  if(opened)return result;
  const s=result.output;s.file_storage={status:'unobserved'};
  const narrow=!!options.rootRef;
  if(!narrow)delete s.active_tab_ref;
  if(narrow)reads++;
  if(reads>=2){
   if(fault==='document')s.dom_epoch.document='foreign';
   if(fault==='workflow')s.workflow_ref={prefix:'foreign'};
   if(fault==='tab')s.active_tab_ref='foreign';
   if(fault==='masked')s.ui.masks=[{ref:'mask'}];
   if(['offscreen','disabled','masked'].includes(fault))clock+=16000;
  }
  s.observation_id='toolbar-observation-'+reads;
  s.ui.elements=[{tid:'MF;cntMain;tlbMainToolbar',ref:'toolbar'},
   ...(narrow?[{tid:'MF;cntMain;tlbMainToolbar;btnFilestorage',ref:'files-'+reads,enabled:fault!=='disabled',visible:true,
    allowed_actions:['click'],interaction:{state:reads>=2&&fault!=='offscreen'?'point_observed':'outside_viewport'}}]:[])];
  return result;
 };
 f.runtime.uiAct=async(a,o)=>{
  if(!opened){
   assert.equal(a.ref,'files-2');assert.equal(o.observationId,'toolbar-observation-2');
   opened=true;f.calls.push('Files');return {operation_id:o.operationId,action_key:'ui.act',status:'SUCCEEDED',cleanup_complete:true};
  }
  return act(a,o);
 };
 const result=await f.service.deliver(request);
 assert.ok(reads>=2);
 if(fault){
  assert.equal(result.outcome.status,'NOT_APPLIED');assert.equal(result.outcome.upload_submitted_or_unknown,false);
  assert.equal(f.calls.length,0);assert.equal(f.service.unsettled,false);
 }else{
  assert.equal(result.outcome.status,'SUCCEEDED');assert.equal(f.calls[0],'Files');
  assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,1);
 }
});
for(const tabs of [[null,null],[null,'tab','tab'],[null,'tab','foreign'],[null,'tab',null],[undefined],['tab',null]])test('Files toolbar pins the first tab after an empty workspace: '+JSON.stringify(tabs),async()=>{
 const f=fixture(),observe=f.runtime.observe,act=f.runtime.uiAct;let reads=0,opened=false;
 f.runtime.observe=async options=>{
  const result=await observe(options);if(opened)return result;
  const s=result.output;s.workflow_ref=null;s.file_storage={status:'unobserved'};
  s.ui.elements=[{tid:'MF;cntMain;tlbMainToolbar',ref:'toolbar'}];
  if(options.rootRef){
   s.active_tab_ref=tabs[Math.min(reads++,tabs.length-1)];
   s.observation_id='toolbar-'+reads;
   s.ui.elements.push({tid:'MF;cntMain;tlbMainToolbar;btnFilestorage',ref:'files-'+reads,enabled:true,visible:true,
    allowed_actions:['click'],interaction:{state:reads>=tabs.length?'point_observed':'outside_viewport'}});
  }else delete s.active_tab_ref;
  return result;
 };
 f.runtime.uiAct=async(a,o)=>{
  if(!opened){assert.equal(a.ref,'files-'+tabs.length);assert.equal(o.observationId,'toolbar-'+tabs.length);
   opened=true;f.calls.push('Files');return {operation_id:o.operationId,action_key:'ui.act',status:'SUCCEEDED',cleanup_complete:true};}
  return act(a,o);
 };
 const result=await f.service.deliver(request),safe=tabs.every(t=>t===null)||tabs.join(',')===',tab,tab';
 assert.equal(result.outcome.status,safe?'SUCCEEDED':'NOT_APPLIED',JSON.stringify(result));
 assert.equal(opened,safe);assert.equal(f.calls.filter(c=>c==='upload').length,safe?1:0);
 if(!safe)assert.match(result.error.message,/toolbar tab changed/);
});
test('delivery navigates exact authorized folders and reuses upload and byte verification once',async()=>{
 const f=fixture();f.artifact.originalName='sales#2025.csv';
 const first=f.service.deliver(request),second=f.service.deliver(request);assert.equal(first,second);assert.equal(f.service.busy,true);
 const result=await first;assert.equal(result.outcome.status,'SUCCEEDED');assert.equal(result.outcome.destination,'/user/dock-p3/input.csv');
 assert.equal(result.outcome.source_name,'sales#2025.csv');assert.equal(f.service.status('delivery').outcome.source_name,'sales#2025.csv');
 assert.deepEqual(f.calls,['double_click','double_click','upload','inspect','verify','inspect']);assert.equal(f.service.busy,false);
 assert.equal(f.service.deliver(request),first);assert.equal(f.events.at(-1).phase,'artifact_delivery_completed');
 result.outcome.sha256='forged';assert.equal(f.service.status('delivery').outcome.sha256,'a'.repeat(64));
 assert.throws(()=>f.service.deliver({...request,budget_ms:1000}),/different parameters/);
});
test('private package delivery reuses folder navigation and native completion while ordinary delivery keeps byte verification',async()=>{
 const f=fixture();f.artifact.name='source.lgp';f.artifact.upload.destination='/user/dock-p3/source.lgp';f.artifact.upload.overwrite='reject';
 const signal=new AbortController().signal,observe=f.runtime.observe,act=f.runtime.uiAct;
 f.runtime.observe=async options=>{assert.equal(options.signal,signal);assert.ok(options.deadlineAt>Date.now()&&options.deadlineAt<=Date.now()+120000);return observe(options);};
 f.runtime.uiAct=async(a,options)=>{assert.equal(options.signal,signal);assert.ok(options.deadlineAt>Date.now()&&options.deadlineAt<=Date.now()+120000);return act(a,options);};
 f.runtime.preflightDeliveredArtifact=()=>{throw Error('LGP is not a data verification format');};
 f.runtime.uploadPackageArtifact=async options=>{
  assert.ok(options.deadline>Date.now());f.calls.push('package-upload');
  return {status:'AMBIGUOUS',cleanup_complete:true,output:{upload_submitted:true},error:{code:'UPLOAD_SERVER_VERIFICATION_REQUIRED'}};
 };
 f.runtime.completePackageArtifact=async()=>{
  f.calls.push('package-complete');return {status:'SUCCEEDED',destination:f.artifact.upload.destination,bytes:f.artifact.bytes,
   source_sha256:f.artifact.sha256,upload_completion_verified:true,cleanup_complete:true};
 };
 const result=await f.service.deliver(request,{packageUpload:true,signal});
 assert.equal(result.outcome.status,'SUCCEEDED');assert.equal(result.outcome.source_sha256,f.artifact.sha256);
 assert.equal(Object.hasOwn(result.outcome,'sha256'),false);
 assert.deepEqual(f.calls,['double_click','double_click','package-upload','package-complete']);
 assert.equal(f.service.unsettled,false);
 assert.equal(f.events.find(e=>e.phase==='artifact_delivery_upload_receipt').upload.status,'AMBIGUOUS');
 const ordinary=await f.service.deliver({...request,operation_id:'ordinary'});
 assert.equal(ordinary.outcome.status,'NOT_APPLIED');assert.deepEqual(f.calls,['double_click','double_click','package-upload','package-complete']);
});
test('pre-upload read failure resumes the same attachment with fresh navigation IDs',async()=>{
 const f=fixture(),observe=f.runtime.observe,act=f.runtime.uiAct;let clicks=0,failed=false;const ids=[];
 f.runtime.uiAct=async(a,options)=>{ids.push(options.operationId);clicks++;return act(a,options);};
 f.runtime.observe=async options=>{
  if(clicks===1&&!failed){failed=true;throw Error('Transient read transport failed');}
  return observe(options);
 };
 const first=await f.service.deliver(request);
 assert.equal(first.outcome.upload_submitted_or_unknown,false);assert.equal(first.outcome.next_step.tool,'dock_artifact_delivery_resume');
 assert.equal(first.outcome.effect_possible,true);assert.equal(first.outcome.cleanup_complete,true);
 assert.equal(first.outcome.status,'NOT_APPLIED');
 assert.equal(f.service.busy,false);assert.equal(f.service.unsettled,false);
 assert.equal(f.calls.includes('upload'),false);
 const retry={operation_id:'delivery',resume_id:'resume-navigation',budget_ms:120000};
 const promise=f.service.resume(retry),result=await promise;
 assert.equal(result.outcome.status,'SUCCEEDED');assert.equal(f.service.resume(retry),promise);
 assert.deepEqual(ids,['delivery:nav1','delivery:nav2']);assert.equal(f.calls.filter(c=>c==='upload').length,1);
 assert.equal(f.service.unsettled,false);
});
test('a safe pre-upload pause cannot hide uncertainty from a later navigation reply',async()=>{
 const f=fixture(),observe=f.runtime.observe,act=f.runtime.uiAct;let clicks=0,failed=false;
 f.runtime.uiAct=async(...args)=>{clicks++;return act(...args);};
 f.runtime.observe=async options=>{if(clicks===1&&!failed){failed=true;throw Error('Transient read failed');}return observe(options);};
 await f.service.deliver(request);assert.equal(f.service.unsettled,false);
 f.runtime.uiAct=async()=>{throw Error('Navigation reply lost');};
 const resumed=f.service.resume({operation_id:'delivery',resume_id:'lost-navigation',budget_ms:120000});
 assert.equal(f.service.busy,true);assert.equal(f.service.unsettled,true);
 const result=await resumed;
 assert.equal(result.outcome.inspection_required,true);assert.equal(f.service.busy,false);assert.equal(f.service.unsettled,true);
 assert.ok(!f.calls.includes('upload'));
});
test('pre-upload continuation refuses changed document and unknown navigation effects',async()=>{
 for(const uncertain of [false,true]){
  const f=fixture(),observe=f.runtime.observe,act=f.runtime.uiAct;let started=false;
  f.runtime.uiAct=async(a,options)=>{started=true;if(uncertain)throw Error('Reply lost');return act(a,options);};
  f.runtime.observe=async options=>{if(started)throw Error('Read failed');return observe(options);};
  await f.service.deliver(request);
  const retry={operation_id:'delivery',resume_id:'resume-check',budget_ms:120000};
  if(uncertain)assert.throws(()=>f.service.resume(retry),/inspect navigation/);
  else{
   f.runtime.observe=async options=>{const r=await observe(options);r.output.dom_epoch.document='foreign';return r;};
   const result=await f.service.resume(retry);assert.match(result.error.message,/document changed/);
  }
  assert.equal(f.calls.includes('upload'),false);
 }
});
for(const changed of [false,true])test('stale navigation detail is rebound only in its original workspace: '+changed,async()=>{
 const f=fixture(),observe=f.runtime.observe;let stale=false;
 f.runtime.observe=async options=>{
  if(options.rootRef?.endsWith(';NavigationBar;NavigationPanel')&&!stale){stale=true;return {status:'NOT_APPLIED',error:{code:'UI_ROOT_STALE'}};}
  const result=await observe(options);
  if(stale&&changed)result.output.dom_epoch.document='foreign';
  return result;
 };
 const result=await f.service.deliver(request);assert.equal(stale,true);
 assert.equal(result.outcome.status,changed?'NOT_APPLIED':'SUCCEEDED');
 assert.equal(f.calls.filter(c=>c==='upload').length,changed?0:1);
 assert.equal(f.calls.filter(c=>c==='double_click').length,changed?0:2);
});
for(const change of [null,'document','tab','directory'])test('delivery scrolls a virtual folder and refuses changed '+(change??'nothing'),async()=>{
 const f=fixture(),observe=f.runtime.observe,act=f.runtime.uiAct;let scrolled=false;
 f.runtime.observe=async options=>{
  const r=await observe(options),s=r.output,prefix=s.workflow_ref.prefix;
  if(s.file_storage.directory==='/'&&!scrolled){
   s.ui.elements=s.ui.elements.filter(e=>!e.tid.endsWith(';colName_user'));
   if(!options.storageName)s.ui.elements.push({tid:prefix+';FileStorageForm;colName_anchor',ref:'anchor',label:'anchor',
    scroll:{ref:'table-owner',top:0,max_top:2000},allowed_actions:['scroll'],interaction:{state:'point_observed'}});
  }
  if(scrolled&&change==='document')s.dom_epoch.document='foreign';
  if(scrolled&&change==='tab')s.active_tab_ref='foreign';
  if(scrolled&&change==='directory')s.file_storage.directory='/foreign';
  return r;
 };
 f.runtime.uiAct=async(a,options)=>{
  if(a.verb==='scroll'){assert.equal(a.delta_y,1000);assert.equal(options.observationId,'obs');scrolled=true;}
  return act(a,options);
 };
 const result=await f.service.deliver(request);
 assert.equal(f.calls.filter(c=>c==='scroll').length,1);
 assert.equal(result.outcome.status,change?'NOT_APPLIED':'SUCCEEDED');
 assert.equal(f.calls.filter(c=>c==='upload').length,change?0:1);
 if(change)assert.equal(result.outcome.upload_submitted_or_unknown,false);
});
for(const fault of ['upload','verify','digest','journal'])test('delivery preserves '+fault+' uncertainty without resubmission',async()=>{
 const f=fixture(fault),promise=f.service.deliver(request),result=await promise;assert.equal(result.outcome.status,'AMBIGUOUS');assert.equal(result.outcome.inspection_required,true);
 assert.equal(f.service.deliver(request),promise);assert.equal(f.calls.filter(c=>c==='upload').length,1);
 assert.ok(f.calls.filter(c=>c==='verify').length<=1);assert.equal(result.upload_operation_id,'delivery:upload');
});
test('confirmed no-effect upload refusal remains NOT_APPLIED and never downloads or resubmits',async()=>{
 const f=fixture();f.runtime.uploadDeliveredArtifact=async()=>{f.calls.push('upload');return noEffect('delivery:upload',{action_key:'artifact.upload',error:{code:'UPLOAD_CONTEXT_CHANGED'}});};
 const promise=f.service.deliver(request),result=await promise;
 assert.equal(result.state,'settled');assert.equal(result.phase,'not_applied');assert.equal(result.outcome.status,'NOT_APPLIED');
 assert.equal(result.outcome.effect_possible,false);assert.equal(result.outcome.upload_submitted_or_unknown,false);
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.ok(!f.calls.includes('verify'));assert.equal(f.service.busy,false);
 assert.equal(f.service.deliver(request),promise);
 assert.throws(()=>f.service.resume({operation_id:'delivery',resume_id:'retry',budget_ms:1000}),/upload|Upload/);
});
test('a no-effect claim without cleanup does not authorize another transfer',async()=>{
 const f=fixture();f.runtime.uploadDeliveredArtifact=async()=>({status:'NOT_APPLIED',effect_possible:false,cleanup_complete:false,error:{code:'UPLOAD_CONTEXT_CHANGED'}});
 const r=await f.service.deliver(request);assert.equal(r.outcome.status,'AMBIGUOUS');assert.equal(r.outcome.inspection_required,true);
 assert.ok(!f.calls.includes('verify'));
});
test('delivery refuses unsupported policy and extra recipe fields before navigation',()=>{
 const f=fixture();f.artifact.upload.overwrite='invalid';assert.throws(()=>f.service.deliver(request),/Unsupported upload conflict policy/);assert.deepEqual(f.calls,[]);
 assert.throws(()=>f.service.deliver({...request,steps:[]}),/Exact delivery/);
});
test('delivery rejects concurrent jobs while retaining the first operation identity',async()=>{
 const f=fixture();let release;f.runtime.uploadDeliveredArtifact=async()=>{await new Promise(r=>{release=r});return {status:'AMBIGUOUS',cleanup_complete:true,output:{upload_submitted:true}};};
 const promise=f.service.deliver(request);for(let i=0;!release&&i<100;i++)await new Promise(r=>setImmediate(r));assert.ok(release);
 assert.throws(()=>f.service.deliver({...request,operation_id:'other'}),/in progress/);assert.equal(f.service.status('delivery').phase,'upload');
 release();await promise;
});

test('delivery combines only pages of the same retained observation',async()=>{
 for(const changed of [false,true]) {
  const f=fixture(),original=f.runtime.observe;let tail;
  f.runtime.observe=async options=>{
   if(options.cursor)return {status:'SUCCEEDED',output:{...tail,...(changed?{observation_id:'foreign'}:{})}};
   const r=await original(options),elements=r.output.ui.elements;
   tail={...structuredClone(r.output),ui:{elements:elements.slice(2)},page:{next_cursor:null}};
   r.output.ui.elements=elements.slice(0,2);r.output.page={next_cursor:'next'};return r;
  };
  const result=await f.service.deliver(request);
  assert.equal(result.outcome.status,changed?'NOT_APPLIED':'SUCCEEDED');
  if(changed)assert.deepEqual(f.calls,[]);
 }
});

test('delivery reaches the authorized upload while a populated Files view settles',async()=>{
 const vm=await import('node:vm');
 const {createActionRuntime}=await import('../lib/executor.mjs');
 const {Page,origin,build}=await import('./support/workspace-ui-fixture.mjs');
 const page=new Page(),prefix='MF;TF-1';
 page.add('div',prefix+';FileStorageForm;pnlFileStorage;tbl');
 for(let i=0;i<40;i++)page.add('table',prefix+';FileStorageForm;list-'+i);
 const nav=page.add('div',prefix+';NavigationBar;NavigationPanel');
 for(const [index,name] of ['Файлы','user','devices'].entries()){
  const button=page.add('div',prefix+';cnrNaviMode;b.s-'+index,'',undefined,nav);
  page.add('span',null,name,undefined,button).attrs.class='x-btn-inner-default-toolbar-small';
 }
 const mask=page.add('div',null,'Загрузка');mask.attrs.class='x-mask-msg';
 const {artifact}=fixture(),staged=[],revisions=[];
 artifact.upload={...artifact.upload,directory:'/user/devices',destination:'/user/devices/input.csv',overwrite:'reject'};
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,
  targetOrigin:origin,targetBuild:build,artifactStore:{getUploadGrant:()=>artifact,stageUpload:async id=>{
   staged.push(id);throw Error('End of destination probe at local staging');
  }},onRecord:async event=>{
   const state=event.outcome?.output;
   if(event.phase==='observation_completed'&&state?.observation_kind==='roots'&&revisions.length<6){
    revisions.push(state.dom_epoch.revision);
    mask.style.display=mask.style.display==='none'?'':'none';
    page.mutationObserver.pending.push({type:'attributes',attributeName:'style',target:mask});
   }
   return event;
  },execute:code=>vm.runInContext(`(${code})`,page.context)(page)});
 const result=await runtime.deliverArtifact(request);
 assert.deepEqual(staged,[artifact.artifact_id],JSON.stringify({result,revisions}));
 assert.equal(result.phase,'upload');
});

test('delivery reaches the upload when a narrow window overflows the personal folder crumb (LAB-3742)',async()=>{
 const vm=await import('node:vm');
 const {createActionRuntime}=await import('../lib/executor.mjs');
 const {Page,origin,build}=await import('./support/workspace-ui-fixture.mjs');
 const page=new Page(),prefix='MF;TF-1',folder='analyst-with-a-very-long-personal-folder-name-0123456';
 page.add('div',prefix+';FileStorageForm;pnlFileStorage;tbl');
 const nav=page.add('div',prefix+';NavigationBar;NavigationPanel');
 for(const [index,name] of ['','Файлы',folder].entries()){
  const button=page.add('div',prefix+';cnrNaviMode;b.s-'+index,'',undefined,nav);
  const label=page.add('span',null,name,undefined,button);label.attrs.class='x-btn-inner-default-toolbar-small';
  if(!name)label.style.display='none';
  // Ext hides the crumb that does not fit the 452 px panel of a 648 px window.
  if(name===folder)button.style.display='none';
 }
 const {artifact}=fixture(),staged=[];
 artifact.upload={...artifact.upload,directory:'/'+folder,destination:'/'+folder+'/input.csv',overwrite:'reject'};
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,
  targetOrigin:origin,targetBuild:build,artifactStore:{getUploadGrant:()=>artifact,stageUpload:async id=>{
   staged.push(id);throw Error('End of destination probe at local staging');
  }},onRecord:async event=>event,execute:code=>vm.runInContext(`(${code})`,page.context)(page)});
 const result=await runtime.deliverArtifact(request);
 assert.deepEqual(staged,[artifact.artifact_id],JSON.stringify(result));
 assert.equal(result.phase,'upload');
});

test('runtime delivery gate blocks competing UI and preparation until the operation settles',async()=>{
 const {createActionRuntime}=await import('../lib/executor.mjs');
 const f=fixture();let release;
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,
  artifactStore:{getUploadGrant:()=>f.artifact},execute:async()=>{throw Error('Diagnostic end before navigation')},
  onRecord:e=>new Promise(resolve=>{release=()=>resolve(e);})});
 const p=runtime.deliverArtifact(request);assert.ok(release);
 assert.equal(runtime.deliverArtifact(request),p);
 assert.equal(runtime.artifactDeliveryStatus('delivery').state,'running');
 assert.throws(()=>runtime.assertPreparationAllowed(),/delivery is in progress/);
 await assert.rejects(runtime.observe(),/delivery is in progress/);
 await assert.rejects(runtime.runNodeApply({}),/delivery is in progress/);
 release();await p;runtime.assertPreparationAllowed();
});


test('delivery returns from a different storage branch before entering the granted directory',async()=>{
 const f=fixture(undefined,'/user/another-folder');
 const result=await f.service.deliver(request);
 assert.equal(result.outcome.status,'SUCCEEDED');
 assert.deepEqual(f.calls,['click','double_click','double_click','upload','inspect','verify','inspect']);
 assert.equal(result.outcome.destination,'/user/dock-p3/input.csv');
});


for(const comparison of ['equal','different','unreadable','uncertain'])test('reject delivery compares the existing file without overwriting: '+comparison,async()=>{
 const f=fixture();f.artifact.upload.overwrite='reject';
 f.runtime.uploadDeliveredArtifact=async()=>{f.calls.push('upload');return {status:'FAILED',cleanup_complete:true,output:{upload_submitted:false,conflict_rejected:true}};};
 const inspect=f.runtime.inspect;
 f.runtime.inspect=async options=>{
  const receipt=await inspect(options);
  receipt.output.outcome.output.upload_submitted=false;
  receipt.output.outcome.output.existing_file_reused=true;
  return receipt;
 };
 const verify=f.runtime.verifyDeliveredArtifact;
 f.runtime.verifyDeliveredArtifact=async options=>{
  if(comparison==='equal')return verify(options);
  if(comparison==='unreadable')throw Error('No readable row');
  options.onDispatched();f.calls.push('verify');
  return {status:'FAILED',cleanup_complete:comparison!=='uncertain',output:{bytes_verified:false}};
 };
 const first=f.service.deliver(request),result=await first;
 assert.equal(result.state,'settled');assert.equal(f.service.busy,false);assert.equal(f.service.deliver(request),first);
 assert.equal(f.calls.filter(c=>c==='upload').length,1);
 if(comparison==='equal'){
  assert.equal(result.outcome.status,'SUCCEEDED');
  assert.equal(result.outcome.reused,true);
  assert.equal(f.service.status(request.operation_id).outcome.reused,true);
 }
 else if(comparison==='uncertain'){assert.equal(result.outcome.status,'AMBIGUOUS');assert.equal(f.service.unsettled,true);}
 else {
  assert.equal(result.phase,'rejected');assert.equal(result.outcome.code,'UPLOAD_PATH_CONFLICT');
  assert.equal(result.outcome.upload_completion_verified,false);assert.equal(f.service.unsettled,false);
  assert.equal(f.events.at(-1).phase,'artifact_delivery_rejected');
 }
});


for(const stage of ['upload','verify'])test('delivery reconciles lost '+stage+' reply from the original receipt without repeating it',async()=>{
 const f=fixture(),originalInspect=f.runtime.inspect;
 if(stage==='upload')f.runtime.uploadDeliveredArtifact=async()=>{f.calls.push('upload');return {status:'AMBIGUOUS',cleanup_complete:false,error:{code:'BROWSER_CALL_UNCERTAIN'}};};
 else {const verify=f.runtime.verifyDeliveredArtifact;f.runtime.verifyDeliveredArtifact=async options=>{await verify(options);return {status:'FAILED',error:{code:'BROWSER_CALL_UNCERTAIN'}};};}
 f.runtime.inspect=async options=>{assert.equal(options.operationId,'delivery:upload');const r=await originalInspect();r.output.operation_id='delivery:upload';r.output.outcome.operation_id='delivery:upload';r.output.outcome.cleanup_complete=true;return r;};
 const p=f.service.deliver(request),r=await p;assert.equal(r.outcome.status,'SUCCEEDED');
 assert.deepEqual(f.calls,['double_click','double_click','upload','inspect','verify','inspect']);
 assert.ok(f.events.some(e=>e.phase==='artifact_delivery_'+(stage==='upload'?'upload':'verification')+'_reconciled'));
 assert.equal(f.service.deliver(request),p);
});

for(const fault of ['running','foreign'])test('delivery never proceeds from '+fault+' upload recovery evidence',async()=>{
 const f=fixture();f.runtime.uploadDeliveredArtifact=async()=>({status:'AMBIGUOUS',error:{code:'BROWSER_CALL_UNCERTAIN'}});
 f.runtime.inspect=async()=>({output:{operation_id:fault==='foreign'?'foreign':'delivery:upload',cleanup_confirmed:fault!=='running',outcome:{operation_id:'delivery:upload',output:{upload_submitted:true}}}});
 const r=await f.service.deliver(request);assert.equal(r.outcome.status,'AMBIGUOUS');assert.ok(!f.calls.includes('verify'));
});


function resumeFixture(stage,options={}) {
 const f=fixture(undefined,'/',options),inspect=f.runtime.inspect;
 f.runtime.inspect=async()=>{const r=await inspect();r.output.operation_id='delivery:upload';r.output.outcome.operation_id='delivery:upload';r.output.outcome.cleanup_complete=true;return r;};
 if(stage==='upload') {
  f.runtime.uploadDeliveredArtifact=async()=>{f.calls.push('upload');return {status:'AMBIGUOUS',error:{code:'BROWSER_CALL_UNCERTAIN'}};};
  let first=true;const normal=f.runtime.inspect;
  f.runtime.inspect=async()=>{if(first){first=false;return {output:{operation_id:'delivery:upload',cleanup_confirmed:false}};}return normal();};
 } else {
  const verify=f.runtime.verifyDeliveredArtifact;
  f.runtime.verifyDeliveredArtifact=async options=>{await verify(options);throw Error('Verification return lost after commit');};
 }
 return f;
}
for(const stage of ['upload','verify'])test('explicit resume after '+stage+' keeps original transfer IDs and skips completed effects',async()=>{
 const f=resumeFixture(stage),initial=await f.service.deliver(request);assert.equal(initial.outcome.status,'AMBIGUOUS');
 assert.equal(f.service.busy,false);assert.equal(f.service.unsettled,true);
 const resume={operation_id:'delivery',resume_id:'resume-1',budget_ms:120000};
 const p=f.service.resume(resume);assert.equal(f.service.resume(resume),p);
 const r=await p;assert.equal(r.state,'settled');assert.equal(r.outcome.status,'SUCCEEDED');
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,1);
 assert.equal(f.calls.filter(c=>c==='double_click').length,2);assert.equal(f.service.resume(resume),p);
 assert.throws(()=>f.service.resume({...resume,budget_ms:2000}),/different parameters/);
});
for(const fault of ['document','tab','missing_receipt','changed_artifact'])test('resume refuses '+fault+' without another transfer',async()=>{
 const f=resumeFixture('upload');await f.service.deliver(request);
 const original=f.runtime.observe;
 if(fault==='document'||fault==='tab')f.runtime.observe=async(...args)=>{const r=await original(...args);if(fault==='document')r.output.dom_epoch.document='foreign';else r.output.active_tab_ref='foreign';return r;};
 if(fault==='missing_receipt')f.runtime.inspect=async()=>{throw Error('Browser receipt missing');};
 if(fault==='changed_artifact')f.artifact.sha256='foreign';
 const resume={operation_id:'delivery',resume_id:'resume-refused',budget_ms:120000};
 if(fault==='changed_artifact')assert.throws(()=>f.service.resume(resume),/artifact changed/);
 else assert.equal((await f.service.resume(resume)).outcome.status,'AMBIGUOUS');
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,0);
});

test('an unresolved started download is never dispatched again on resume',async()=>{
 let clock=0;
 const f=fixture('verify','/',{now:()=>clock}),inspect=f.runtime.inspect;
 f.runtime.inspect=async()=>{const r=await inspect();r.output.operation_id='delivery:upload';r.output.outcome.operation_id='delivery:upload';return r;};
 await f.service.deliver(request);
 clock=200000;
 const result=await f.service.resume({operation_id:'delivery',resume_id:'resume-pending',budget_ms:120000});
 assert.equal(result.outcome.status,'AMBIGUOUS');assert.match(result.error.message,/no repeated download/);
 assert.equal(f.calls.filter(c=>c==='verify').length,1);assert.equal(f.calls.filter(c=>c==='upload').length,1);
});

// LAB-2054 follow-up (#1391): the executor answers an upload with
// unconfirmed own cleanup (receipt cleanup_complete:false, no verification)
// with a terminal blocker; delivery gives the same answer. Receipts below are
// the ones the executor can produce; a started verification is never blocked.
for(const variant of ['receipt','lost-receipt','transient','verification-started'])test('delivery of an upload with unconfirmed own cleanup: '+variant,async()=>{
 const f=fixture(),inspect=f.runtime.inspect,upload=f.runtime.uploadDeliveredArtifact,verify=f.runtime.verifyDeliveredArtifact;
 let unconfirmed=variant!=='verification-started';
 const code=variant==='transient'?'OPERATION_STILL_PENDING':'CLEANUP_RECEIPT_MISSING';
 f.runtime.uploadDeliveredArtifact=async options=>{const r=await upload(options);
  return variant==='verification-started'?r:{...r,cleanup_complete:false,...(variant==='lost-receipt'?{error:{code:'BROWSER_CALL_UNCERTAIN'}}:{})};};
 // A compared server copy whose temporary file was not released (executor.mjs:2522).
 if(variant==='verification-started')f.runtime.verifyDeliveredArtifact=async options=>{await verify(options);unconfirmed=true;
  return {status:'AMBIGUOUS',cleanup_complete:false,error:{code:'TRANSFER_CLEANUP_FAILED'},output:{bytes_verified:true}};};
 f.runtime.inspect=async()=>{const r=await inspect();r.output.operation_id='delivery:upload';r.output.outcome.operation_id='delivery:upload';
  if(unconfirmed){r.output.cleanup_confirmed=false;r.output.state='pending';
   r.output.outcome={...r.output.outcome,status:'AMBIGUOUS',action_key:'artifact.upload',error:{code,message:'unconfirmed'}};}
  else r.output.outcome.cleanup_complete=true;
  return r;};
 const resume=id=>f.service.resume({operation_id:'delivery',resume_id:id,budget_ms:120000});
 const blocker=result=>{assert.match(result.error.message,/cleanup is unconfirmed.*report it as a blocker/);
  assert.match(result.outcome.next_step.instruction,/report it as a blocker/);assert.doesNotMatch(result.outcome.next_step.instruction,/Continue verification/);};
 const open=result=>{assert.equal(result.outcome.status,'AMBIGUOUS');assert.doesNotMatch(result.error.message,/report it as a blocker/);
  assert.doesNotMatch(result.outcome.next_step.instruction,/cleanup is unconfirmed/);};
 const first=await f.service.deliver(request);
 if(variant==='lost-receipt')blocker(first);
 else {open(first);if(variant==='receipt')assert.match(first.error.message,/Upload submission requires inspection/);}
 const second=await resume('resume-1');
 if(['receipt','lost-receipt'].includes(variant)){blocker(second);assert.equal(f.calls.filter(c=>c==='verify').length,0);}
 else {
  open(second);assert.match(second.error.message,/Original delivery receipt remains uncertain/);
  unconfirmed=false;
  const third=await resume('resume-2');assert.equal(third.outcome.status,'SUCCEEDED',JSON.stringify(third.error));
 }
 assert.equal(f.calls.filter(c=>c==='upload').length,1);
});

// LAB-2054: only the executor's settled verification without confirmed
// cleanup is terminal. A lost verification reply may still reconcile.
for(const variant of ['unresolved','lost'])test('resume after a dispatched verification with unconfirmed cleanup: '+variant,async()=>{
 const f=fixture(variant==='unresolved'?'verify':undefined),inspect=f.runtime.inspect,verify=f.runtime.verifyDeliveredArtifact;
 let lost=false;
 if(variant==='lost')f.runtime.verifyDeliveredArtifact=async options=>{await verify(options);lost=true;
  return {status:'AMBIGUOUS',cleanup_complete:false,error:{code:'BROWSER_CALL_UNCERTAIN'}};};
 f.runtime.inspect=async()=>{const r=await inspect();r.output.operation_id='delivery:upload';r.output.outcome.operation_id='delivery:upload';
  if(variant==='unresolved'&&f.calls.includes('verify')){r.output.cleanup_confirmed=false;r.output.outcome.error={code:'TRANSFER_VERIFICATION_UNRESOLVED'};}
  if(lost){r.output.cleanup_confirmed=false;r.output.state='pending';r.output.outcome={...r.output.outcome,status:'AMBIGUOUS',error:{code:'BROWSER_CALL_UNCERTAIN'}};}
  return r;};
 assert.equal((await f.service.deliver(request)).outcome.status,'AMBIGUOUS');
 const result=await f.service.resume({operation_id:'delivery',resume_id:'resume-1',budget_ms:120000});
 assert.equal(result.outcome.status,'AMBIGUOUS');
 if(variant==='unresolved'){
  assert.match(result.error.message,/existing verification remains unresolved/);
  assert.match(result.outcome.next_step.instruction,/existing verification remains unresolved/);
 }else{
  assert.doesNotMatch(result.error.message,/existing verification remains unresolved/);
  assert.match(result.error.message,/Original delivery receipt remains uncertain/);
  lost=false;
  assert.equal((await f.service.resume({operation_id:'delivery',resume_id:'resume-2',budget_ms:120000})).outcome.status,'SUCCEEDED');
 }
 assert.equal(f.calls.filter(c=>c==='verify').length,1);assert.equal(f.calls.filter(c=>c==='upload').length,1);
});

test('folder navigation waits for the requested breadcrumb without repeating its gesture',async()=>{
 const f=fixture(undefined,'/user/another-folder'),observe=f.runtime.observe,act=f.runtime.uiAct;
 let stale,remaining=0;
 f.runtime.observe=async(...args)=>remaining-->0?structuredClone(stale):observe(...args);
 f.runtime.uiAct=async(action,options)=>{stale=await observe();const result=await act(action,options);remaining=4;return result;};
 const result=await f.service.deliver(request);
 assert.equal(result.outcome.status,'SUCCEEDED');
 assert.deepEqual(f.calls,['click','double_click','double_click','upload','inspect','verify','inspect']);
});

test('Files readiness waits for its storage root instead of binding a transient home navigation panel',async()=>{
 const f=fixture(),observe=f.runtime.observe;let roots=0,wrongDetail=0;
 f.runtime.observe=async options=>{
  if(options.scope==='roots')roots++;
  const result=await observe(options),s=result.output;
  // LAB-955 seed-2 :6-14: Home/Files tabs change while native Files loads.
  if(roots>=2&&roots<=4){
   if(options.rootRef){wrongDetail++;throw Error('Transient home navigation detached');}
   s.workflow_ref={prefix:'MF;TF-home'};s.file_storage={status:'unobserved'};
   s.ui.elements=[{ref:'home-navigation',tid:'MF;TF-home;NavigationBar;NavigationPanel'}];
  }
  return result;
 };
 const result=await f.service.deliver(request);
 assert.equal(result.outcome.status,'SUCCEEDED',JSON.stringify(result));
 assert.equal(wrongDetail,0);assert.ok(roots>=5);
 assert.equal(f.calls.filter(c=>c==='upload').length,1);
});

test('delivery reads the observed toolbar when a populated graph only yields roots',async()=>{
 const f=fixture(),observe=f.runtime.observe,act=f.runtime.uiAct;let opened=false;
 f.runtime.observe=async options=>{
  if(opened)return observe(options);
  assert.notEqual(options?.scope,'all','a global scan can fall back to roots');
  const root=options?.scope==='roots';
  if(!root){
   assert.equal(options.rootRef,'toolbar');
   assert.equal(options.observationId,'graph-observation');
  }
  return {status:'SUCCEEDED',output:{observation_id:root?'graph-observation':'toolbar-observation',dom_epoch:{document:'doc',revision:1},...(root?{}:{active_tab_ref:'tab'}),
   ui:{elements:root?[{ref:'toolbar',tid:'MF;cntMain;tlbMainToolbar',allowed_actions:[]}]:[{ref:'files',tid:'MF;cntMain;tlbMainToolbar;btnFilestorage',enabled:true,visible:true,interaction:{state:'point_observed'},allowed_actions:['click']}],dialogs:[],masks:[]}}};
 };
 f.runtime.uiAct=async(a,o)=>{if(a.ref==='files'){assert.equal(o.observationId,'toolbar-observation');opened=true;return {operation_id:o.operationId,action_key:'ui.act',status:'SUCCEEDED',cleanup_complete:true};}return act(a,o);};
 const result=await f.service.deliver(request);assert.equal(result.outcome.status,'SUCCEEDED');assert.equal(opened,true);
});

for(const fault of [null,'persistent','owner','tab','uncertain'])test('Files stale-epoch retry retains owner and a bounded gesture proof: '+fault,async()=>{
 const f=fixture(),observe=f.runtime.observe,act=f.runtime.uiAct,attempts=[];let opened=false,reads=0;
 f.runtime.observe=async options=>{
  const result=await observe(options);if(opened)return result;
  const s=result.output;s.file_storage={status:'unobserved'};s.observation_id='toolbar-'+(++reads);
  if(attempts.length&&fault==='owner')s.dom_epoch.document='foreign';
  if(attempts.length&&fault==='tab')s.active_tab_ref='foreign';
  if(!options.rootRef){delete s.active_tab_ref;s.ui.elements=[{ref:'toolbar',tid:'MF;cntMain;tlbMainToolbar'}];}
  else s.ui.elements=[{ref:'files-'+reads,tid:'MF;cntMain;tlbMainToolbar;btnFilestorage',enabled:true,visible:true,
   allowed_actions:['click'],interaction:{state:'point_observed'}}];
  return result;
 };
 f.runtime.uiAct=async(a,o)=>{
  if(opened)return act(a,o);
  attempts.push({id:o.operationId,ref:a.ref,observation:o.observationId});
  if(fault==='uncertain')return {...noEffect(o.operationId),status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false};
  if(attempts.length===1||fault==='persistent')return noEffect(o.operationId,{error:{code:'UI_EPOCH_CHANGED'}});
  opened=true;return {operation_id:o.operationId,action_key:'ui.act',status:'SUCCEEDED',cleanup_complete:true};
 };
 const result=await f.service.deliver(request);
 assert.equal(result.outcome.status,fault==='uncertain'?'AMBIGUOUS':fault?'NOT_APPLIED':'SUCCEEDED');
 assert.equal(attempts.length,fault==='persistent'?3:fault?1:2);
 assert.equal(f.calls.filter(c=>c==='upload').length,fault?0:1);
 assert.equal(new Set(attempts.map(a=>a.id)).size,attempts.length);
 assert.equal(new Set(attempts.map(a=>a.ref)).size,attempts.length);
 assert.equal(new Set(attempts.map(a=>a.observation)).size,attempts.length);
});

for(const fault of [null,'document','workflow'])test('empty workspace toolbar discovery is confirmed by fresh roots: '+fault,async()=>{
 const f=fixture(),observe=f.runtime.observe,act=f.runtime.uiAct;let roots=0,opened=false;
 f.runtime.observe=async options=>{
  const result=await observe(options);if(opened)return result;
  const s=result.output;
  s.file_storage={status:'unobserved'};
  const root=!options.rootRef;
  if(root){
   roots++;delete s.active_tab_ref;
   if(roots===1)s.workflow_ref=null;
   if(roots>1&&fault==='document')s.dom_epoch.document='foreign';
   if(roots>1&&fault==='workflow')s.workflow_ref={prefix:'MF;TF-foreign'};
  }
  s.ui.elements=root?[{ref:'toolbar',tid:'MF;cntMain;tlbMainToolbar'}]:[
   {ref:'files',tid:'MF;cntMain;tlbMainToolbar;btnFilestorage',enabled:true,visible:true,
    allowed_actions:['click'],interaction:{state:'point_observed'}}];
  return result;
 };
 f.runtime.uiAct=async(a,o)=>{
  if(!opened){assert.equal(a.ref,'files');assert.equal(roots,2);opened=true;
   return {operation_id:o.operationId,action_key:'ui.act',status:'SUCCEEDED',cleanup_complete:true};}
  return act(a,o);
 };
 const result=await f.service.deliver(request);
 assert.equal(result.outcome.status,fault?'NOT_APPLIED':'SUCCEEDED',JSON.stringify(result));
 assert.equal(opened,!fault);assert.equal(f.calls.filter(c=>c==='upload').length,fault?0:1);
 if(fault)assert.match(result.error.message,/toolbar owner changed/);
});

test('an inaccessible input folder reports an admitted artifact and never uploads',async()=>{
 const f=fixture(),observe=f.runtime.observe;
 f.runtime.observe=async options=>{
  const r=await observe(options),s=r.output;
  if(s.file_storage.directory==='/')s.ui.elements=s.ui.elements.filter(e=>!e.tid.endsWith(';colName_user'));
  return r;
 };
 const result=await f.service.deliver(request);
 assert.equal(result.error.code,'ARTIFACT_DESTINATION_UNAVAILABLE');
 assert.equal(result.error.input_artifact_admitted,true);
 assert.equal(result.error.artifact_id,'artifact');
 assert.equal(result.error.directory,'/user/dock-p3');
 assert.deepEqual(result.error.storage_entry,{name:'user',directory:'/',reason:'no_scroll_owner'});
 assert.equal(result.outcome.upload_submitted_or_unknown,false);
 assert.ok(!f.calls.includes('upload'));assert.ok(!f.calls.includes('verify'));
 assert.equal(await f.service.deliver(request),result);
});

test('unsupported verification route refuses before navigation or upload',async()=>{
 const f=fixture();f.runtime.preflightDeliveredArtifact=()=>{throw Object.assign(Error('Unsupported verification route'),{code:'ARTIFACT_VERIFICATION_UNSUPPORTED'});};
 const r=await f.service.deliver(request);
 assert.equal(r.outcome.status,'NOT_APPLIED');assert.equal(r.error.code,'ARTIFACT_VERIFICATION_UNSUPPORTED');
 assert.equal(r.outcome.cleanup_complete,true);assert.equal(r.outcome.inspection_required,false);
 assert.deepEqual(f.calls,[]);assert.equal(f.service.unsettled,false);
});

test('local verification refusal resumes the original upload without another submission',async()=>{
 const f=fixture(),verify=f.runtime.verifyDeliveredArtifact,inspect=f.runtime.inspect;let refused=false;
 f.runtime.inspect=async()=>{const r=await inspect();r.output.operation_id='delivery:upload';r.output.outcome.operation_id='delivery:upload';r.output.outcome.cleanup_complete=true;return r;};
 f.runtime.verifyDeliveredArtifact=async options=>{if(!refused){refused=true;throw Error('Local observation missing before dispatch');}return verify(options);};
 const initial=await f.service.deliver(request);assert.equal(initial.outcome.status,'AMBIGUOUS');
 assert.equal(initial.outcome.next_step.tool,'dock_artifact_delivery_resume');
 const result=await f.service.resume({operation_id:'delivery',resume_id:'local-refusal',budget_ms:120000});
 assert.equal(result.outcome.status,'SUCCEEDED',JSON.stringify(result));assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,1);
});

test('resume never extends the original delivery deadline',async()=>{
 let clock=0;
 const f=resumeFixture('upload',{now:()=>clock});await f.service.deliver({...request,budget_ms:1000});
 clock=121000;
 assert.throws(()=>f.service.resume({operation_id:'delivery',resume_id:'expired',budget_ms:120000}),/deadline elapsed/);
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.ok(!f.calls.includes('verify'));
});

for(const completed of [0,1])test('matched offscreen refusal settles delivery after '+completed+' completed navigations',async()=>{
 const f=fixture(),act=f.runtime.uiAct,ids=[];let refused=false;
 f.runtime.uiAct=async(a,o)=>{
  ids.push(o.operationId);
  if(!refused&&ids.length===completed+1){refused=true;return noEffect(o.operationId);}
  return act(a,o);
 };
 const r=await f.service.deliver(request);
 assert.equal(r.outcome.status,'NOT_APPLIED');assert.equal(r.outcome.effect_possible,completed>0);
 assert.equal(r.outcome.inspection_required,false);assert.equal(r.outcome.cleanup_complete,true);
 assert.equal(r.outcome.upload_submitted_or_unknown,false);assert.equal(f.service.unsettled,false);
 assert.equal(ids.length,completed+1);assert.ok(!f.calls.includes('upload'));
 assert.deepEqual(await f.service.deliver(request),r);assert.equal(ids.length,completed+1);
 const resumed=await f.service.resume({operation_id:'delivery',resume_id:'fresh-navigation',budget_ms:120000});
 assert.equal(resumed.outcome.status,'SUCCEEDED');assert.equal(ids[completed+1],'delivery:nav'+(completed+2));
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,1);
});

for(const fault of ['foreign','key','effect','cleanup','phase','trace_missing','gesture','verified','uncertain','success_foreign'])test('navigation keeps an unconfirmed receipt unsettled: '+fault,async()=>{
 const f=fixture();f.runtime.uiAct=async(a,o)=>noEffect(o.operationId,{
  ...(fault==='foreign'||fault==='success_foreign'?{operation_id:'foreign'}:{}),
  ...(fault==='key'?{action_key:'artifact.upload'}:{}),...(fault==='effect'?{effect_possible:true}:{}),
  ...(fault==='cleanup'?{cleanup_complete:false}:{}),...(fault==='phase'?{phase:'applying'}:{}),
  ...(fault==='trace_missing'?{trace:undefined}:{}),...(fault==='gesture'?{trace:[{event:'ui_gesture_applied'}]}:{}),
  ...(fault==='verified'?{trace:[{event:'ui_preconditions_verified'}]}:{}),
  ...(fault==='uncertain'?{error:{code:'BROWSER_CALL_UNCERTAIN'}}:{}),...(fault==='success_foreign'?{status:'SUCCEEDED'}:{})});
 const r=await f.service.deliver(request);
 assert.equal(r.outcome.status,'AMBIGUOUS');assert.equal(r.outcome.inspection_required,true);
 assert.equal(f.service.unsettled,true);assert.ok(!f.calls.includes('upload'));
});

for(const mode of ['direct','inspect','resume'])test('matched no-effect upload settles via '+mode+' without resubmission',async()=>{
 const f=fixture();let inspections=0;
 const refusal=noEffect('delivery:upload',{action_key:'artifact.upload'});
 f.runtime.uploadDeliveredArtifact=async()=>{f.calls.push('upload');return mode==='direct'?refusal:
  {operation_id:'delivery:upload',status:'AMBIGUOUS',error:{code:'BROWSER_CALL_UNCERTAIN'}};};
 f.runtime.inspect=async()=>{inspections++;return {output:{operation_id:'delivery:upload',
  cleanup_confirmed:mode!=='resume'||inspections>1,outcome:refusal}};};
 let r=await f.service.deliver(request);
 if(mode==='resume'){
  assert.equal(r.outcome.status,'AMBIGUOUS');assert.equal(f.service.unsettled,true);
  r=await f.service.resume({operation_id:'delivery',resume_id:'inspect-original',budget_ms:120000});
 }
 assert.equal(r.outcome.status,'NOT_APPLIED');assert.equal(r.outcome.effect_possible,false);
 assert.equal(r.outcome.cleanup_complete,true);assert.equal(r.outcome.upload_submitted_or_unknown,false);
 assert.equal(f.service.unsettled,false);assert.deepEqual(f.calls,['double_click','double_click','upload']);
});

for(const fault of ['foreign','key','phase','cleanup','effect','trace','submitted','uncertain'])test('inconsistent no-effect upload cannot release delivery: '+fault,async()=>{
 const f=fixture();f.runtime.uploadDeliveredArtifact=async()=>noEffect('delivery:upload',{action_key:'artifact.upload',
  ...(fault==='foreign'?{operation_id:'foreign'}:{}),...(fault==='key'?{action_key:'ui.act'}:{}),
  ...(fault==='phase'?{phase:'submitted'}:{}),...(fault==='cleanup'?{cleanup_complete:false}:{}),
  ...(fault==='effect'?{effect_possible:true}:{}),...(fault==='trace'?{trace:[{event:'upload_input_submitted'}]}:{}),
  ...(fault==='submitted'?{output:{upload_submitted:true}}:{}),...(fault==='uncertain'?{error:{code:'BROWSER_CALL_UNCERTAIN'}}:{})});
 const r=await f.service.deliver(request);
 assert.equal(r.outcome.status,'AMBIGUOUS');assert.equal(f.service.unsettled,true);assert.ok(!f.calls.includes('verify'));
});

test('no-effect verification cannot erase an already submitted upload',async()=>{
 const f=fixture();f.runtime.verifyDeliveredArtifact=async({onDispatched})=>{
  onDispatched();f.calls.push('verify');return noEffect('delivery:verify',{action_key:'artifact.download'});
 };
 const r=await f.service.deliver(request);
 assert.equal(r.outcome.status,'AMBIGUOUS');assert.equal(r.outcome.upload_submitted_or_unknown,true);
 assert.equal(r.outcome.inspection_required,true);assert.equal(f.service.unsettled,true);
 assert.equal(f.calls.filter(c=>c==='upload').length,1);assert.equal(f.calls.filter(c=>c==='verify').length,1);
});

test('delivery reports an unavailable local download directory without resubmitting the upload',async()=>{
 const f=fixture();
 f.runtime.verifyDeliveredArtifact=async()=>({status:'NOT_APPLIED',cleanup_complete:true,
  error:{code:'DOWNLOAD_LOCAL_STORAGE_UNAVAILABLE',message:'The disk quota for downloads is exhausted.'}});
 const result=await f.service.deliver(request);
 assert.equal(result.error.code,'DOWNLOAD_LOCAL_STORAGE_UNAVAILABLE');
 assert.match(result.error.message,/quota/);
 assert.equal(result.outcome.upload_submitted_or_unknown,true);
 assert.equal(result.outcome.inspection_required,true);
 assert.equal(f.calls.filter(call=>call==='upload').length,1);
});

for(const stale of [false,true])test('native delivery adapter rebinds the first tab before its single Files gesture; stale='+stale,async()=>{
 const vm=await import('node:vm');
 const {createActionRuntime}=await import('../lib/executor.mjs');
 const {Page,origin,build}=await import('./support/workspace-ui-fixture.mjs');
 const page=new Page(),toolbar=page.add('div','MF;cntMain;tlbMainToolbar','',{x:0,y:40,width:48,height:700});
 page.context.innerWidth=1000;page.context.innerHeight=800;page.tab.remove();
 page.add('button','MF;cntMain;tlbMainToolbar;btnFilestorage','Файлы',{x:0,y:240,width:48,height:48},toolbar);
 const f=fixture(),events=[];let invalidated=false;
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,
  targetOrigin:origin,targetBuild:build,artifactStore:{getUploadGrant:()=>f.artifact},onRecord:async e=>{
   events.push(e);
   // LAB-950 :2 has no tab; :3 discovers the first native tab during detail.
   if(e.phase==='observation_completed'&&e.outcome.output.workflow_ref===null)page.document.body.append(page.tab);
   if(stale&&!invalidated&&e.phase==='observation_completed'
     &&e.outcome.output.ui.elements.some(c=>c.tid==='MF;cntMain;tlbMainToolbar;btnFilestorage')){
    invalidated=true;page.mutationObserver.pending.push({type:'childList',target:toolbar,addedNodes:[],removedNodes:[]});
   }
   return e;
  },execute:code=>{
   // The upload is outside this regression: stop after the real Files gesture.
   if(page.events.includes('click'))throw Error('End of toolbar regression boundary');
   return vm.runInContext(`(${code})`,page.context)(page);
  }});
 await runtime.deliverArtifact(request);
 const navigation=events.filter(e=>e.operation_id==='delivery:nav'+(stale?2:1)&&e.outcome?.status==='SUCCEEDED');
 assert.equal(navigation.length,1,JSON.stringify(events));
 if(stale){
  const refusal=events.find(e=>e.operation_id==='delivery:nav1'&&e.outcome?.status==='NOT_APPLIED')?.outcome;
  assert.equal(refusal?.error?.code,'UI_EPOCH_CHANGED');
  assert.equal(refusal.effect_possible,false);assert.equal(refusal.cleanup_complete,true);
 }
 assert.equal(page.events.filter(e=>e==='click').length,1);
 assert.equal(events.some(e=>e.phase==='artifact_delivery_upload_receipt'),false);
});

for(const mode of ['still_offscreen','offscreen_after_ready'])test('owned Files readiness and safe refusal clear the runtime delivery gate: '+mode,async()=>{
 const vm=await import('node:vm');
 const {createActionRuntime}=await import('../lib/executor.mjs');
 const {Page,origin,build}=await import('./support/workspace-ui-fixture.mjs');
 const page=new Page(),toolbar=page.add('div','MF;cntMain;tlbMainToolbar');
 page.context.innerWidth=1000;page.context.innerHeight=800;
 const files=page.add('button','MF;cntMain;tlbMainToolbar;btnFilestorage','Файлы',{x:2000,y:100,width:40,height:20},toolbar);
 const f=fixture(),events=[];let clock=0,offscreenReads=0,reachableReads=0;
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,
  targetOrigin:origin,targetBuild:build,artifactStore:{getUploadGrant:()=>f.artifact},
  now:()=>clock,onRecord:async e=>{
   events.push(e);
   if(e.phase==='observation_completed'){
    const control=e.outcome?.output?.ui?.elements.find(item=>item.tid===files.getAttribute('data-tid'));
    if(control?.interaction?.state==='outside_viewport'){
     offscreenReads++;
     // The next owned observation can become reachable; the action must use it.
     if(mode==='offscreen_after_ready')files.box.x=40;
    }
    if(control?.interaction?.state==='point_observed'){
     reachableReads++;
     // Layout changes after the readiness read but before native uiAct preflight.
     files.box.x=2000;
    }
    if(mode==='still_offscreen')clock+=16000;
   }
   return e;
  },execute:code=>vm.runInContext(`(${code})`,page.context)(page)});
 const r=await runtime.deliverArtifact(request);
 assert.equal(r.outcome.status,'NOT_APPLIED',JSON.stringify(r));assert.equal(r.outcome.effect_possible,false);
 assert.equal(r.outcome.cleanup_complete,true);assert.equal(r.outcome.inspection_required,false);
 assert.equal(r.outcome.upload_submitted_or_unknown,false);assert.ok(offscreenReads>=1);
 const refusals=events.filter(e=>e.outcome?.error?.code==='UI_REFERENCE_OFFSCREEN');
 if(mode==='offscreen_after_ready'){
  assert.equal(reachableReads,1);assert.equal(refusals.length,1);
  const refusal=refusals[0].outcome;
  assert.equal(refusal.operation_id,'delivery:nav1');assert.equal(refusal.effect_possible,false);
  assert.equal(refusal.cleanup_complete,true);assert.equal(refusal.status,'NOT_APPLIED');
  assert.ok(!refusal.trace.some(e=>['ui_preconditions_verified','ui_gesture_applied','ui_scroll_applied'].includes(e.event)));
 }else{
  assert.equal(reachableReads,0);assert.equal(refusals.length,0);
  assert.match(r.error.message,/readiness timeout: Files workspace control reachable/);
  assert.equal(events.some(e=>e.operation_id?.startsWith('delivery:nav')),false);
 }
 assert.equal(events.some(e=>e.phase==='artifact_delivery_upload_receipt'),false);
 assert.equal(runtime.hasUnsettledWork(),false);assert.equal(runtime.hasActiveWork(),false);
 assert.doesNotThrow(()=>runtime.assertPreparationAllowed());assert.equal(page.events.includes('click'),false);
});


for(const cleanup of [true,false])test('large conflict offers byte verification only after confirmed cleanup: '+cleanup,async()=>{
 const f=fixture();f.artifact.bytes=17*1024*1024;f.artifact.upload.overwrite='reject';
 f.runtime.uploadLargeArtifact=async()=>{throw Object.assign(Error('UPLOAD_PATH_CONFLICT'),{code:'UPLOAD_PATH_CONFLICT'});};
 f.runtime.cancelLargeArtifact=async()=>cleanup;
 await f.service.deliver(request);await f.service.drain();
 const result=f.service.status(request.operation_id);
 assert.equal(result.error.code,cleanup?'UPLOAD_PATH_CONFLICT':'LOGINOM_UPLOAD_UNCERTAIN');
 assert.equal(result.outcome.cleanup_complete,cleanup);assert.equal(result.outcome.effect_possible,!cleanup);
 assert.equal(f.service.unsettled,!cleanup);
 if(cleanup){
  assert.equal(result.outcome.destination,f.artifact.upload.destination);
  assert.equal(result.outcome.sha256,f.artifact.sha256);
  assert.equal(result.outcome.next_step.tool,'loginom_dock_storage_source');
  const steps=['loginom_dock_storage_source','loginom_dock_storage_download_start','loginom_dock_storage_download_wait','loginom_file_profile','loginom_file_scan'];
  const at=steps.map(name=>result.outcome.next_step.instruction.indexOf(name));
  assert.ok(at.every((i,n)=>i>=0&&(n===0||i>at[n-1])),'chain names model-visible tools in order');
  assert.match(result.outcome.next_step.instruction,/sha256 of the local artifact in this outcome/);
  assert.match(result.outcome.next_step.instruction,/differ, stop and tell the user/);
  assert.match(result.outcome.next_step.instruction,/Never overwrite or delete the server file/);
 }else assert.equal(result.outcome.next_step,undefined);
 assert.ok(!f.calls.includes('upload'));assert.ok(!f.calls.includes('verify'));
});

test('large conflict without a durable outcome receipt withdraws the server-file next step',async()=>{
 const f=fixture(undefined,'/',{record:async e=>{if(e.phase==='large_upload_failed'&&e.result)throw Error('Disk unavailable');return e;}});
 f.artifact.bytes=17*1024*1024;f.artifact.upload.overwrite='reject';
 f.runtime.uploadLargeArtifact=async()=>{throw Object.assign(Error('UPLOAD_PATH_CONFLICT'),{code:'UPLOAD_PATH_CONFLICT'});};
 f.runtime.cancelLargeArtifact=async()=>true;
 await f.service.deliver(request);await f.service.drain();
 const result=f.service.status(request.operation_id);
 assert.equal(result.status,'uncertain');assert.equal(result.error.code,'LOGINOM_UPLOAD_UNCERTAIN');
 assert.equal(result.outcome.code,'LOGINOM_UPLOAD_UNCERTAIN');assert.equal(result.outcome.effect_possible,true);
 assert.equal(result.outcome.next_step,undefined);
 assert.ok(!f.calls.includes('upload'));assert.ok(!f.calls.includes('verify'));
});

test('large delivery journals the first browser failure before failed cancellation replaces it',async()=>{
 const f=fixture();f.artifact.bytes=1024**3;f.artifact.upload.overwrite='reject';
 f.runtime.uploadLargeArtifact=async()=>{throw Error('Pinned browser capability call failed [LOGINOM_DISCONNECTED] (reason=owner)');};
 f.runtime.cancelLargeArtifact=async()=>{throw Error('LOGINOM_UPLOAD_DEADLINE');};
 await f.service.deliver(request);await f.service.drain();
 assert.equal(f.service.status(request.operation_id).error.code,'LOGINOM_UPLOAD_UNCERTAIN');
 const primary=f.events.findIndex(e=>e.phase==='large_upload_failed');
 const cleanup=f.events.findIndex(e=>e.phase==='large_upload_cleanup_failed');
 assert.ok(primary>=0&&cleanup>primary);
 assert.equal(f.events[primary].cause.code,'LOGINOM_DISCONNECTED');
 assert.equal(f.events[primary].cause.detail,'reason=owner');
 assert.equal(f.events[cleanup].cause.code,'LOGINOM_UPLOAD_DEADLINE');
});

test('large delivery starts asynchronously, reports progress and never downloads its bytes',async()=>{
 const f=fixture();f.artifact.bytes=2**32+1048576;f.artifact.upload.overwrite='reject';
 let done;const gate=new Promise(resolve=>{done=resolve;});
 f.runtime.uploadLargeArtifact=async options=>{await gate;options.onProgress({bytes:f.artifact.bytes,phase:'verifying_size'});return {status:'SUCCEEDED',destination:f.artifact.upload.destination,bytes:f.artifact.bytes,source_sha256:f.artifact.sha256,cleanup_complete:true,upload_completion_verified:true};};
 const first=await f.service.deliver(request);assert.equal(first.state,'running');assert.equal(first.status,'authorizing');
 assert.equal((await f.service.deliver(request)).operation_id,first.operation_id);
 done();await f.service.drain();const ready=f.service.status(request.operation_id);
 assert.equal(ready.status,'ready');assert.equal(ready.percent,100);assert.equal(ready.bytes,f.artifact.bytes);
 assert.ok(!f.calls.includes('verify'));assert.ok(!f.calls.includes('upload'));
});

for(const confirmed of [true,false])test('large cancellation retains ID, confirmed cleanup and uncertainty: '+confirmed,async()=>{
 const f=fixture();f.artifact.bytes=1024**3;f.artifact.upload.overwrite='reject';
 let entered;const started=new Promise(resolve=>{entered=resolve;});let sends=0,cancels=0;
 f.runtime.uploadLargeArtifact=async options=>{sends++;entered();await new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}));options.signal.throwIfAborted();};
 f.runtime.cancelLargeArtifact=async()=>{cancels++;return confirmed;};
 const first=await f.service.deliver(request);await started;
 assert.equal(f.service.cancel(first.operation_id).status,'cancelling');
 await f.service.drain();const settled=f.service.status(first.operation_id);
 assert.equal(settled.status,confirmed?'cancelled':'uncertain');assert.equal(settled.error.code,confirmed?'LOGINOM_UPLOAD_CANCELLED':'LOGINOM_UPLOAD_UNCERTAIN');
 assert.equal(settled.outcome.cleanup_complete,confirmed);assert.equal(f.service.unsettled,!confirmed);
 assert.equal((await f.service.deliver(request)).status,settled.status);assert.equal(sends,1);assert.equal(cancels,1);
 if(!confirmed)assert.throws(()=>f.service.deliver({...request,operation_id:'another'}),/uncertain/);
});

test('large-file shutdown cancels the worker and awaits native cleanup',async()=>{
 const f=fixture();f.artifact.bytes=1024**3;f.artifact.upload.overwrite='reject';
 let entered,clean;const started=new Promise(resolve=>{entered=resolve;}),cleanup=new Promise(resolve=>{clean=resolve;});
 f.runtime.uploadLargeArtifact=async options=>{entered();await new Promise(resolve=>options.signal.addEventListener('abort',resolve,{once:true}));throw Error('cancelled');};
 f.runtime.cancelLargeArtifact=async()=>{await cleanup;return true;};
 await f.service.deliver(request);await started;
 let closed=false;const close=f.service.close().then(()=>{closed=true;});
 await Promise.resolve();assert.equal(closed,false);clean();await close;assert.equal(closed,true);
 assert.equal(f.service.status(request.operation_id).status,'cancelled');
});

test('large-file deadline is derived from safe size arithmetic, independently of legacy request budget',async()=>{
 const f=fixture(undefined,'/',{now:()=>20000});f.artifact.bytes=2**32+1048576;
 f.runtime.uploadLargeArtifact=async()=>{throw Error('LOGINOM_FILE_CHANGED');};f.runtime.cancelLargeArtifact=async()=>true;
 const started=await f.service.deliver({...request,budget_ms:1000});
 assert.equal(started.deadline_at,20000+120000+Math.ceil(f.artifact.bytes/5242880)*1000);
 await f.service.drain();assert.equal(f.service.status(request.operation_id).error.code,'LOGINOM_FILE_CHANGED');
});

for (const mode of ['transport timeout', 'owned debug dialog']) {
  for (const slowJournal of [false, true]) {
    const scenario = mode + (slowJournal ? ', slow journal' : ', fast journal');
    test('LAB-3871 probe: confirmed refusal with slow local cleanup: ' + scenario, {timeout: 5000}, async t => {
      const {mkdtemp, writeFile, access, rm} = await import('node:fs/promises');
      const {join} = await import('node:path');
      const {tmpdir} = await import('node:os');
      const {createHash} = await import('node:crypto');
      const {createArtifactStore} = await import('../lib/artifacts.mjs');
      const directory = await mkdtemp(join(tmpdir(), 'delivery-r3-lease-'));
      t.after(() => rm(directory, {force: true, recursive: true}));
      const payload = 'id\n1\n';
      const sourcePath = join(directory, 'input.csv');
      await writeFile(sourcePath, payload);
      const store = await createArtifactStore({directory: join(directory, 'store')});
      const artifact = await store.admit({
        sourcePath, name: 'input.csv', bytes: Buffer.byteLength(payload),
        sha256: createHash('sha256').update(payload).digest('hex'),
        upload: {directory: '/user', overwrite: 'replace'}
      });
      const args = {...request, artifact_id: artifact.artifact_id, upload_grant_id: artifact.upload.grant_id};
      const uploadId = args.operation_id + ':upload';
      const leaseStarted = Promise.withResolvers();
      const leaseReleased = Promise.withResolvers();
      const journalStalled = Promise.withResolvers();
      const heldPhase = mode === 'owned debug dialog' ? 'upload_receipt_recovered' : 'receipt_recovered';
      const refusal = {
        operation_id: uploadId, action_key: 'artifact.upload', action_revision: '1',
        status: 'NOT_APPLIED', phase: 'preconditions', effect_possible: false, cleanup_complete: true,
        output: {upload_submitted: false},
        error: {code: 'UPLOAD_DESTINATION_UNAVAILABLE', message: 'Destination unavailable'},
        trace: []
      };
      let submissions = 0, reads = 0, releases = 0, journal = Promise.resolve();
      const runtime = await managedUploadRuntime({
        artifactStore: {
          getUploadGrant: store.getUploadGrant,
          async stageUpload(id) {
            const lease = await store.stageUpload(id);
            return {
              ...lease,
              async release() {
                releases++;
                const delay = new Promise(resolve => setTimeout(resolve, 6500));
                leaseStarted.resolve({path: lease.path, time: Date.now()});
                await delay;
                await lease.release();
                leaseReleased.resolve();
              }
            };
          }
        },
        onRecord(event) {
          const written = journal.then(async () => {
            if (slowJournal && event.phase === heldPhase) {
              const delay = new Promise(resolve => setTimeout(resolve, 6500));
              journalStalled.resolve();
              await delay;
            }
            return event;
          });
          journal = written.catch(() => {});
          return written;
        },
        async execute(code, {timeout}, run) {
          if (code.includes('async function browserArtifactUpload(')) {
            submissions++;
            if (mode === 'owned debug dialog') {
              t.mock.timers.tick(timeout - 1100);
              setImmediate(() => t.mock.timers.tick(100));
              throw Object.assign(Error('Owned upload dialog interrupted the reply'), {code: 'UPLOAD_DEBUG_DIALOG'});
            }
            t.mock.timers.tick(timeout);
            throw Error('Browser transport timed out');
          }
          if (code.includes('"receipt_read":true')) {
            reads++;
            return {
              operation_id: uploadId, action_key: 'operation.inspect', action_revision: '1',
              status: 'SUCCEEDED', phase: 'observed', effect_possible: false,
              output: {state: 'completed', receipt: refusal}, error: null, trace: []
            };
          }
          return run();
        }
      });
      const gateWait = mode === 'owned debug dialog' ? 84000 : 64000;
      const reply = callManagedDelivery(t, runtime.deliverArtifact, args, gateWait).then(({receipt}) => ({
        id: receipt.operation_id, uploadId: receipt.output.upload_operation_id,
        status: receipt.status, code: receipt.error?.code ?? receipt.output.code, time: Date.now(),
        cleanupComplete: receipt.cleanup_complete === true,
        resumeOperationId: receipt.next_step?.original_operation_id
      }), error => ({code: error.code, time: Date.now()}));
      if (slowJournal) {
        await Promise.race([journalStalled.promise, reply]);
        t.mock.timers.tick(1000);
      }
      const first = await Promise.race([leaseStarted.promise, reply]);
      if (first.path) await access(first.path);
      if (Date.now() < 100000) t.mock.timers.tick(100000 - Date.now());
      await new Promise(setImmediate);
      t.mock.timers.tick(5000);
      const result = await reply;
      const cleanup = await leaseStarted.promise;
      let pendingCleanup;
      if(result.status==='AMBIGUOUS'){
        pendingCleanup = await runtime.inspect({operationId:uploadId,deadlineAt:Date.now()});
        await access(cleanup.path);
        await assert.rejects(store.discardUnpublished([artifact.artifact_id]), /during transfer/);
      }
      if (Date.now() < cleanup.time + 6500) t.mock.timers.tick(cleanup.time + 6500 - Date.now());
      await leaseReleased.promise;
      await assert.rejects(access(cleanup.path), {code: 'ENOENT'});
      assert.deepEqual(result,{
        id:args.operation_id,uploadId,status:'AMBIGUOUS',code:'ARTIFACT_DELIVERY_INCOMPLETE',
        time:100000,cleanupComplete:false,resumeOperationId:args.operation_id
      });
      assert.equal(pendingCleanup.output.state,'pending');
      assert.equal(pendingCleanup.output.cleanup_confirmed,false);
      assert.equal(pendingCleanup.output.outcome.error.code,'OPERATION_STILL_PENDING');
      const resumed=await runtime.resumeArtifactDelivery({operation_id:args.operation_id,resume_id:'after-cleanup',budget_ms:120000});
      assert.equal(resumed.operation_id,args.operation_id);
      assert.equal(resumed.upload_operation_id,uploadId);
      assert.equal(resumed.outcome.status,'NOT_APPLIED');
      assert.equal(resumed.outcome.code,'UPLOAD_DESTINATION_UNAVAILABLE');
      assert.equal(resumed.outcome.cleanup_complete,true);
      assert.equal(runtime.hasUnsettledWork(),false);
      assert.deepEqual({submissions,reads,releases},{submissions:1,reads:1,releases:1});
    });
  }
}

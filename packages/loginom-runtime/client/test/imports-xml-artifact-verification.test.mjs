import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {Page,runtime} from './support/executor-fixture.mjs';

async function fixture({name,bytes=Buffer.from('abc')}) {
  const directory=await mkdtemp(join(tmpdir(),'dock-verify-'));
  const sourcePath=join(directory,'source');
  await writeFile(sourcePath,bytes);
  const store=await createArtifactStore({directory:join(directory,'store')});
  const artifact=await store.admit({
    sourcePath,name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
    upload:{directory:'/test',overwrite:'replace'},
  });
  const page=new Page(),elements=page.elements.bind(page),snapshot=page.uiSnapshot.bind(page),locator=page.locator.bind(page);
  const tid=page.prefix+';FileStorageForm;colName_'+name;
  page.elements=()=>[...elements(),page.element(tid,{label:name,kind:'file'})];
  page.serverEntry={kind:'file',bytes_source:'native_file_store',path:artifact.upload.destination,bytes:artifact.bytes};
  page.uiSnapshot=()=>{
    const observed=snapshot();
    observed.ui.elements.find(item=>item.tid===tid).storage_entry={...page.serverEntry};
    return {...observed,file_storage:{status:'observed',directory:'/test',listing_complete:false}};
  };

  const counts={uploads:0,downloads:0,verifications:0};
  const input={
    count:async()=>1,isEnabled:async()=>true,elementHandle:async()=>input,dispose:async()=>{},
    evaluate:async fn=>fn({isConnected:true,tagName:'INPUT',type:'file'}),
    setInputFiles:async path=>{
      assert.deepEqual(await readFile(path),bytes);
      counts.uploads++;
    },
  };
  page.locator=selector=>selector.includes('FileStorageForm;tbrActions')
    ? {count:async()=>1,isVisible:async()=>true,isEnabled:async()=>true,locator:()=>input}
    : locator(selector);

  page.downloadBytes=bytes;
  const download={
    url:()=> 'https://loginom.invalid/download',suggestedFilename:()=>name,failure:async()=>null,cancel:async()=>{},
    saveAs:async path=>{
      counts.downloads++;
      await writeFile(path,page.downloadBytes);
    },
  };
  let resolveDownload;
  page.waitForEvent=async()=>new Promise(resolve=>{resolveDownload=resolve;});
  const click=page.mouse.click;
  page.mouse.click=async(...args)=>{
    await click(...args);
    resolveDownload(download);
  };
  const stage=store.stageDownload;
  store.stageDownload=async id=>{
    const lease=await stage(id);
    return {...lease,verify:async name=>{
      counts.verifications++;
      return lease.verify(name);
    }};
  };

  const rt=runtime(page,{artifactStore:store});
  const observed=await rt.observe();
  await rt.upload({artifactId:artifact.artifact_id,grantId:artifact.upload.grant_id,
    observationId:observed.output.observation_id,operationId:'upload'});
  const request=async()=>{
    const row=await rt.observe();
    return {operationId:'upload',verificationId:'verify',observationId:row.output.observation_id,
      fileRef:row.output.ui.elements.find(item=>item.tid===tid).ref};
  };
  const cleanup=async()=>{
    await store.releaseUploads();
    await rm(directory,{recursive:true,force:true});
  };
  return {rt,page,counts,request,artifact,cleanup};
}

test('XML and XSD delivery verify the exact admitted server copy',async()=>{
 for(const [name,source] of [['orders.xml','<Order/>'],['schema.XSD','<schema/>']]){
  const bytes=Buffer.from(source),f=await fixture({name,bytes});
  try {
   const snapshot={observation_root:{ref:'nav'},file_storage:{status:'observed',directory:'/test'},
    workflow_ref:{prefix:f.page.prefix}};
   f.rt.preflightDeliveredArtifact(f.artifact,snapshot);
   const request=await f.request();
   const result=await f.rt.verifyArtifact(request);
   assert.equal(result.status,'SUCCEEDED');
   assert.equal(result.output.artifact_id,f.artifact.artifact_id);
   assert.equal(result.output.upload_operation_id,request.operationId);
   assert.deepEqual((await f.rt.inspect({operationId:request.operationId})).output.outcome.output.server_copy_verification,{
    verification_id:request.verificationId,status:'SUCCEEDED',bytes_verified:true,upload_completion_verified:true,
    destination:'/test/'+name,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex'),
   });
   assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
  }finally{await f.cleanup();}
 }
});

test('XSD verification refuses a fresh observation from a different document',async()=>{
 const f=await fixture({name:'schema.xsd'});
 try {
  const snapshot=f.page.uiSnapshot.bind(f.page);
  f.page.uiSnapshot=()=>{const observed=snapshot();return {...observed,dom_epoch:{...observed.dom_epoch,document:'foreign-document'}};};
  await assert.rejects(()=>f.request().then(request=>f.rt.verifyArtifact(request)),/XML\/XSD delivery owner changed/);
  assert.deepEqual(f.counts,{uploads:1,downloads:0,verifications:0});
 }finally{await f.cleanup();}
});

test('XML verification never downloads a same-name native row at a different path',async()=>{
 const f=await fixture({name:'orders.xml'});
 try {
  f.page.serverEntry.path='/foreign/orders.xml';
  const result=await f.rt.verifyArtifact(await f.request());
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'LOGINOM_FILE_CHANGED');
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.counts,{uploads:1,downloads:0,verifications:0});
 }finally{await f.cleanup();}
});

test('XML and XSD preflight refuses absent grants, foreign paths and anything outside exact byte verification',async()=>{
 const f=await fixture({name:'orders.xml'});
 try {
  for(const name of ['orders.xml','schema.xsd']){
   const upload={...f.artifact.upload,destination:'/test/'+name};
   const artifact={...f.artifact,name,upload};
   for(const change of [{upload:undefined},{upload:{...upload,grant_id:undefined}},
    {upload:{...upload,destination:'/foreign/'+name}},{bytes:16*1024*1024+1},{sha256:null},{name:name+'.exe'}])
    assert.throws(()=>f.rt.preflightDeliveredArtifact({...artifact,...change}),{code:'ARTIFACT_VERIFICATION_UNSUPPORTED'});
  }
 }finally{await f.cleanup();}
});

test('server copy of an admitted XML or XSD must match both length and digest',async()=>{
 for(const [name,server] of [['orders.xml','abd'],['schema.xsd','abcd']]){
  const f=await fixture({name,bytes:Buffer.from('abc')});
  try {
   // Native metadata still describes the admitted length. Confirm the saved
   // download itself against the admission even when the file row matched.
   f.page.downloadBytes=Buffer.from(server);
   const result=await f.rt.verifyArtifact(await f.request());
   assert.equal(result.status,'FAILED');
   assert.equal(result.error.code,'DOWNLOADED_ARTIFACT_MISMATCH');
   assert.equal(result.output.bytes_verified,false);
   assert.equal(result.output.upload_completion_verified,false);
   assert.deepEqual(f.counts,{uploads:1,downloads:1,verifications:1});
  }finally{await f.cleanup();}
 }
});

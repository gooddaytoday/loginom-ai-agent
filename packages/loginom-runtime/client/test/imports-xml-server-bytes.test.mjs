import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {build,Page,runtime} from './support/executor-fixture.mjs';

const origin='https://loginom.invalid';
const node={document_id:'document',workflow_id:'workflow',node_id:'xml-node'};
const directory='/inputs';
const documents={'orders.xml':'<Order>1</Order>','schema.xsd':'<schema>1</schema>'};
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const stop=Object.assign(Error('Byte check reached without Execute'),{
 nodePhaseRefusal:{phase:'source',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true},
});

async function fixture(contents=documents,{betweenChecks}={}) {
 const page=new Page(),visible=page.elements.bind(page),observe=page.uiSnapshot.bind(page);
 const files=new Map(),artifacts=new Map(),reads=[],released=[],journal=[];
 const binding={document_id:node.document_id,session_id:'session',origin,loginom_build:build,loginom_account:'test-owner',
  directories:{inputs:directory,packages:'/packages',exports:'/exports'}};
 const workflow={workflow_id:node.workflow_id,prefix:page.prefix,tab_tid:page.tabTid,
  navigation_path:[{tid:page.prefix+';cnrNaviMode;b.s_Draft',label:'Draft'}]};
 const permissions={binding,activeGrant:true};
 for(const [name,value] of Object.entries(contents)){
  const content=Buffer.from(value),destination=directory+'/'+name;
  files.set(destination,content);
  artifacts.set(name,{name,artifact_id:name,bytes:content.length,sha256:sha256(content),
   upload:{directory,destination,grant_id:name+'-grant',overwrite:'replace'}});
 }
 const tid=name=>page.prefix+';FileStorageForm;colName_'+name;
 page.elements=()=>[...visible(),...[...artifacts.keys()].map(name=>page.element(tid(name),{label:name,kind:'file'}))];
 page.uiSnapshot=()=>{
  const state=observe();
  for(const artifact of artifacts.values()){
   state.ui.elements.find(e=>e.tid===tid(artifact.name)).storage_entry={
    kind:'file',path:artifact.upload.destination,bytes:artifact.bytes,bytes_source:'native_file_store'};
  }
  return {...state,file_storage:{status:'observed',directory,listing_complete:false}};
 };
 const storage={
  async GetFileInfo(path){return {path,kind:'info',Size:files.get(path).length,Time:new Date(0)};},
  async OpenFile(path,mode,share){
   assert.equal(mode,1);
   assert.equal(share,2);
   reads.push(path);
   let offset=0;
   return {path,kind:'stream',ReadBuffer(buffer){
    const bytes=files.get(path).subarray(offset,offset+buffer.length);
    if(bytes.length!==buffer.length)throw Error('short native read');
    buffer.set(bytes);
    offset+=bytes.length;
   }};
  },
 };
 const native={get_FileStorage:async()=>storage};
 const conn={Connected:true,UserName:binding.loginom_account,Session:native,FSession:{},FRemoteSession:{}};
 const owner={account:conn.UserName,connection:conn,nativeSession:native,local:conn.FSession,remote:conn.FRemoteSession};
 const tab={Controller:{Node:{data:{node:{}}}}};
 const main={FMapTree:{FServerConnection:conn},Items:{Workspace:{getActiveTab:()=>tab}}};
 const document={};
 const browser=vm.createContext({document,location:{origin,pathname:'/'},crypto:webcrypto,
  bg:{app:{Version:build,Application:{FInstance:{FMainForm:main}}},TBGFileOpenMode:{fomRead:1},TBGShareFileMode:{sfmShareDenyWrite:2}},
  __loginomDockPreparationV1:{document,id:node.document_id,receipts:new Map([['prepare',{phase:'verified',stepSession:owner}]])},
  ReleaseObject:async object=>{released.push([object.kind,object.path]);},
 });
 const browserPage={evaluate:script=>vm.runInContext(script,browser)};
 const lease={path:'fixture',verify:async()=>{},release:async()=>{}};
 const getUploadGrant=(id,grant)=>{
  const artifact=artifacts.get(id);
  if(!permissions.activeGrant||artifact?.upload.grant_id!==grant)throw Error('Unavailable grant');
  return structuredClone(artifact);
 };
 let delivery;
 const input=name=>({kind:'verified_delivery',artifact_id:name,upload_operation_id:name+'-upload'});
 const support=createCandidateNodeSupport({targetOrigin:origin,targetBuild:build});
 const metadata={workspaceReady:true,sessionId:binding.session_id,
  workspacePreparation:{operation_id:'prepare',state:{status:'READY',document_id:node.document_id,
   loginom_account:binding.loginom_account,target:{loginom_build:build}}}};
 const engine=runtime(page,{now:Date.now,getStorageBinding:()=>permissions.binding,
  studioWorkspace:{loginomUrl:origin+'/',metadata},
  onRecord:async event=>{journal.push(structuredClone(event));return structuredClone(event);},
  artifactStore:{getUploadGrant,stageUpload:async()=>lease,stageDownload:async()=>lease},
  nodeApplyHandlers:support.nodeApplyHandlers,
  nodeTargetAdapterFactory:()=>({verifyWorkflow:async()=>({
   status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id:node.document_id,workflow_ref:workflow,
  })}),
  // Drive the executor's private capability independently of the active XSD observer.
  nodeApplyDriverFactory:options=>({
   async verifySource(parameters,ctx){
    await options.verifyXmlServerBytes(parameters,ctx);
    if(betweenChecks){
     betweenChecks(files);
     await options.verifyXmlServerBytes(parameters,ctx);
    }
    throw stop;
   },
   ...Object.fromEntries(['mapPorts','openWizard','finish','finishGraph','waitExecution','readOutput','verifyContinuation']
    .map(name=>[name,()=>assert.fail('unexpected '+name)])),
  }),
  async execute(code){
   if(code.includes('async function browserArtifactUpload')){
    return {action_key:'artifact.upload',action_revision:'1',operation_id:delivery.name+'-upload',phase:'submitted',
     status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,error:null,trace:[],
     output:{artifact_id:delivery.artifact_id,upload_grant_id:delivery.upload.grant_id,upload_submitted:true,
      bytes:delivery.bytes,sha256:delivery.sha256,destination:delivery.upload.destination}};
   }
   if(code.includes('async function browserArtifactDownload')){
    return {action_key:'artifact.download',action_revision:'1',operation_id:delivery.name+'-verify',phase:'downloaded',
     status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,error:null,trace:[],
     output:{artifact_id:delivery.artifact_id,upload_grant_id:delivery.upload.grant_id,
      upload_operation_id:delivery.name+'-upload',destination:delivery.upload.destination,suggested_name:delivery.name,
      download_completed:true,bytes_verification_required:true,file_ref:delivery.fileRef,observation_id:delivery.observationId}};
   }
   if(code.includes('node.apply.transport'))return structuredClone(await vm.runInContext('('+code+')',browser)(browserPage));
   return page.execute(code);
  },
 });
 for(const artifact of artifacts.values()){
  delivery={...artifact};
  const observed=await engine.observe();
  await engine.upload({artifactId:artifact.artifact_id,grantId:artifact.upload.grant_id,
   observationId:observed.output.observation_id,operationId:artifact.name+'-upload'});
  const seen=await engine.observe();
  delivery.fileRef=seen.output.ui.elements.find(e=>e.tid===tid(artifact.name)).ref;
  delivery.observationId=seen.output.observation_id;
  const result=await engine.verifyArtifact({operationId:artifact.name+'-upload',verificationId:artifact.name+'-verify',
   observationId:delivery.observationId,fileRef:delivery.fileRef});
  assert.equal(result.status,'SUCCEEDED');
 }
 const request=operation_id=>({operation_id,contract_revision:'1.0.0',document_id:node.document_id,workflow_ref:workflow,
  target:{kind:'existing',type:'imports.xml',ref:node},mode:'xsd',inputs:[],mappings:[],finish:'execute',
  parameters:{source:input('orders.xml'),xml_import:{xsd:{source_node_id:'xsd-node',connection_id:'xsd-card',
   read_operation_id:'xsd-read',source:input('schema.xsd')},namespace:'urn:orders',root:'Order',fields:[{path:['Order','Id']}]}},
  read:{ports:[0],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:10000}});
 return {engine,request,files,reads,released,journal,conn,permissions,metadata,storage,browser,artifacts};
}

test('XML file verification reads the authorized bytes again and rejects a different digest of the same size',async()=>{
 const f=await fixture(),xml=directory+'/orders.xml',xsd=directory+'/schema.xsd';
 const first=await f.engine.runNodeApply(f.request('first'));
 assert.equal(first.error.message,stop.message);
 assert.deepEqual(f.reads,[xml,xsd]);
 f.files.set(xsd,Buffer.from('<schema>2</schema>'));
 const second=await f.engine.runNodeApply(f.request('second'));
 assert.match(second.error.message,/server bytes differ/);
 assert.equal(second.status,'NOT_APPLIED');
 assert.equal(second.cleanup_complete,true);
 assert.deepEqual(f.reads,[xml,xsd,xml,xsd]);
 assert.deepEqual(f.released.filter(([kind])=>kind==='stream').map(([,path])=>path),f.reads);
 assert.doesNotMatch(JSON.stringify(f.journal),/<(?:Order|schema)>/);
});

test('XML file verification refuses an equal-length change between checks within one operation',async()=>{
 const xsd=directory+'/schema.xsd',xml=directory+'/orders.xml';
 const f=await fixture(documents,{betweenChecks:files=>files.set(xsd,Buffer.from('<schema>2</schema>'))});
 const outcome=await f.engine.runNodeApply(f.request('changed-xsd'));
 assert.match(outcome.error.message,/server bytes differ/);
 assert.equal(outcome.status,'NOT_APPLIED');
 assert.equal(outcome.effect_possible,false);
 assert.equal(outcome.cleanup_complete,true);
 assert.deepEqual(f.reads,[xml,xsd,xml,xsd]);
});

test('XML file verification refuses a delivery from a different host session before opening files',async()=>{
 const f=await fixture();
 f.permissions.binding={...f.permissions.binding,session_id:'other-session'};
 const result=await f.engine.runNodeApply(f.request('stale'));
 assert.match(result.error.message,/current prepared storage owner required/);
 assert.equal(result.status,'NOT_APPLIED');
 assert.equal(result.cleanup_complete,true);
 assert.deepEqual(f.reads,[]);
 f.metadata.sessionId='other-session';
 const current=await f.engine.runNodeApply(f.request('new-session'));
 assert.match(current.error.message,/current XML\/XSD delivery required/);
 assert.equal(current.cleanup_complete,true);
 assert.deepEqual(f.reads,[]);
});

test('XML file verification reads through the final block',async()=>{
 const prefix='<Order>'+('x'.repeat(16384));
 const f=await fixture({...documents,'orders.xml':prefix+'1</Order>'});
 const first=await f.engine.runNodeApply(f.request('all-blocks'));
 assert.equal(first.error.message,stop.message);
 f.files.set(directory+'/orders.xml',Buffer.from(prefix+'2</Order>'));
 const result=await f.engine.runNodeApply(f.request('last-block-change'));
 assert.match(result.error.message,/server bytes differ/);
 assert.equal(result.cleanup_complete,true);
 assert.deepEqual(f.reads,[directory+'/orders.xml',directory+'/schema.xsd',directory+'/orders.xml']);
});

for(const [name,change,error] of [
 ['revoked grant',f=>{f.permissions.activeGrant=false;},/current XML\/XSD delivery required/],
 ['foreign path',f=>{f.artifacts.get('orders.xml').upload.destination='/other/orders.xml';},/current XML\/XSD delivery required/],
 ['foreign native owner',f=>{f.conn.UserName='other-owner';},/server bytes differ or could not be verified/],
 ['truncated file',f=>{f.files.set(directory+'/orders.xml',Buffer.from('<Order/>'));},/server bytes differ or could not be verified/],
])test('XML file verification refuses '+name+' before opening the stream',async()=>{
 const f=await fixture();
 change(f);
 const result=await f.engine.runNodeApply(f.request('refused'));
 assert.match(result.error.message,error);
 assert.equal(result.status,'NOT_APPLIED');
 assert.equal(result.cleanup_complete,true);
 assert.deepEqual(f.reads,[]);
});

test('XML file verification closes the stream after a short native read',async()=>{
 const f=await fixture(),open=f.storage.OpenFile;
 f.storage.OpenFile=async(...args)=>({...await open(...args),ReadBuffer:block=>block.length-1});
 const result=await f.engine.runNodeApply(f.request('short-read'));
 assert.match(result.error.message,/server bytes differ/);
 assert.equal(result.cleanup_complete,true);
 assert.deepEqual(f.released,[['info',directory+'/orders.xml'],['stream',directory+'/orders.xml']]);
});

test('XML file verification leaves a lost closure unconfirmed',async()=>{
 const f=await fixture();
 const release=f.browser.ReleaseObject;
 f.browser.ReleaseObject=async object=>{
  await release(object);
  if(object.kind==='stream')throw Error('lost release acknowledgement');
 };
 const result=await f.engine.runNodeApply(f.request('unconfirmed'));
 assert.match(result.error.message,/server file read and closure are unconfirmed/);
 assert.equal(result.cleanup_complete,false);
 assert.equal(result.output.pending_phase,'source');
 assert.deepEqual(f.reads,[directory+'/orders.xml']);
 assert.deepEqual(f.released.at(-1),['stream',directory+'/orders.xml']);
 await assert.rejects(f.engine.recover('unconfirmed',{strategy:'abandon_operation',recoveryOperationId:'abandon'}),
  /last browser call is unconfirmed/);
});

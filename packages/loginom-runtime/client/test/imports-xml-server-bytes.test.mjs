import assert from 'node:assert/strict';
import {createHash,webcrypto} from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {build,Page,runtime} from './support/executor-fixture.mjs';

const origin='https://loginom.invalid';
const node={document_id:'document',workflow_id:'workflow',node_id:'xml-node'};
const directory='/inputs';
const connectionId='d0000000-0000-4000-8000-000000000001';
const edge={source:'xsd-node',target:node.node_id,output:'Output_Connection-0',input:'Input_Connection-2',
 source_port_guid:'xsd-out',target_port_guid:'xml-in',native_link_guid:'xsd-link'};
const schema=[{index:0,name:'Id',label:'Id',type:'string',data_kind:'Дискретный'}];
const verified=value=>({verified:true,cleanup_complete:true,effect_possible:false,...value});

const documents={'orders.xml':'<Order>1</Order>','schema.xsd':'<schema>1</schema>'};
const sha256=bytes=>createHash('sha256').update(bytes).digest('hex');
const stop=Object.assign(Error('Byte check reached without Execute'),{
 nodePhaseRefusal:{phase:'source',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true},
});

async function fixture(contents=documents,{betweenChecks,executionFixture=false,reuse=false,reuseGrantId}={}) {
 const page=new Page(),visible=page.elements.bind(page),observe=page.uiSnapshot.bind(page);
 const fixtureBuild=executionFixture?'7.4.2':build;
 page.app.Version=fixtureBuild;
 const files=new Map(),artifacts=new Map(),reads=[],released=[],journal=[],deliveries=new Map();
 const binding={document_id:node.document_id,session_id:'session',origin,loginom_build:fixtureBuild,loginom_account:'test-owner',
  directories:{inputs:directory,packages:'/packages',exports:'/exports'}};
 const workflow={workflow_id:node.workflow_id,prefix:page.prefix,tab_tid:page.tabTid,
  navigation_path:[{tid:page.prefix+';cnrNaviMode;b.s_Draft',label:'Draft'}]};
 const permissions={binding,activeGrant:true};
 for(const [name,value] of Object.entries(contents)){
  const content=Buffer.from(value),destination=directory+'/'+name;
  files.set(destination,content);
  artifacts.set(name,{name,artifact_id:name,bytes:content.length,sha256:sha256(content),
   upload:{directory,destination,grant_id:name+'-grant',overwrite:reuse?'reject':'replace'}});
 }
 const tid=name=>page.prefix+';FileStorageForm;colName_'+name;
 page.elements=()=>[...visible(),...[...artifacts.keys()].map(name=>page.element(tid(name),{label:name,kind:'file'}))];
 page.uiSnapshot=()=>{
  const state=observe();
  for(const artifact of artifacts.values()){
   state.ui.elements.find(e=>e.tid===tid(artifact.name)).storage_entry={
    kind:'file',path:artifact.upload.destination,bytes:artifact.bytes,bytes_source:'native_file_store'};
  }
  if(reuse){
   const region=tid=>({ref:page.uiReference(tid),tid,kind:'region',identity:{anchor_tid:tid,path:[]},allowed_actions:[]});
   const navigation=region(page.prefix+';NavigationBar;NavigationPanel');
   state.ui.elements.push(navigation,region(page.prefix+';FileStorageForm;pnlFileStorage;tbl'));
   state.observation_root=navigation;
   state.active_tab_ref=page.uiReference(page.tabTid);
  }
  return {...state,loginom_build:fixtureBuild,file_storage:{status:'observed',directory,listing_complete:false}};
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
  bg:{app:{Version:fixtureBuild,Application:{FInstance:{FMainForm:main}}},TBGFileOpenMode:{fomRead:1},TBGShareFileMode:{sfmShareDenyWrite:2}},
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
 let delivery,studioAction;
 const readRace={};
 const runs=[];
 const processEntries=run=>['group','child'].map((kind,index)=>({
  process_id:index?run.id+'.1':run.id,record_id:kind+run.id,parent_id:index?run.id:null,
  error:false,children_loaded:true,progress_state:{verified:true,source:'native_progress_record',state:'completed'},
  ...(index?{owner:{verified:true,node_id:node.node_id,source:'native_process_model_identity'}}:{}),
 }));
 const executionId=run=>node.document_id+':root:'+run.id;
 const port=run=>({port:0,port_guid:'xml-output',fresh:true,freshness_basis:'completed_execution_port_source',
  execution_id:executionId(run),schema,sample:[[run.value]],row_count:1,sample_rows:1,sample_complete:true});
 const workflowReceipt={status:'SUCCEEDED',document_id:node.document_id,workflow_ref:workflow};
 const graph={complete:true,document_id:node.document_id,workflow_ref:workflow,foreign_links:[],xsd_connection_link:edge,
  nodes:[{ref:node,type:'imports.xml',inputs:[],outputs:[0]}],links:[]};
 const input=name=>({kind:'verified_delivery',artifact_id:name,
  upload_operation_id:deliveries.get(name)??name+'-upload'});
 const support=createCandidateNodeSupport({targetOrigin:origin,targetBuild:fixtureBuild});
 const metadata={workspaceReady:true,sessionId:binding.session_id,workflowRef:workflow,
  workspacePreparation:{operation_id:'prepare',state:{status:'READY',document_id:node.document_id,
   loginom_account:binding.loginom_account,target:{loginom_build:fixtureBuild},workflow_ref:workflow,
   package_ref:{read_only:false}}}};
 const engine=runtime(page,{now:Date.now,targetBuild:fixtureBuild,getStorageBinding:()=>permissions.binding,
  studioWorkspace:{loginomUrl:origin+'/',metadata},
  onRecord:async event=>{journal.push(structuredClone(event));return structuredClone(event);},
  artifactStore:{getUploadGrant,stageUpload:async()=>lease,async stageDownload(){
   const artifact=delivery;
   return {...lease,async verify(){
    const content=files.get(artifact.upload.destination);
    assert.equal(content.length,artifact.bytes);
    assert.equal(sha256(content),artifact.sha256);
   }};
  }},
  nodeApplyHandlers:support.nodeApplyHandlers,
  nodeTargetAdapterFactory:()=>({
   verifyWorkflow:async()=>verified(workflowReceipt),
   observe:async()=>graph,
   preflight:async()=>{},
  }),
  // Drive the executor's private capability independently of the active XSD observer.
  nodeApplyDriverFactory:options=>{
   if(executionFixture){
    const drivers=support.nodeApplyDriverFactory(options);
    if(options.operation.parameters.mode==='read_existing_output')return drivers;
    // Keep source admission and graph preflight real. Stand in for the wizard
    // and Execute with two completed native runs over their respective files.
    return {...drivers,
     openWizard:async()=>verified({}),
     configureCalculator:async()=>verified({configuration:{connection_id:connectionId,xsd_connection_link:edge}}),
     finish:async()=>verified({mode:'done',settings_applied:true,execution_started:false,bindings:{reopen_verified:true}}),
     mapPorts:async()=>verified({native_mapping:{source_identity_verified:true,target_fields:[{...schema[0],source:{name:'Id'}}]}}),
     async finishGraph(mode,ctx){
      const params=options.operation.parameters.parameters;
      await options.verifyXmlServerBytes(params,ctx);
      const content=files.get(directory+'/'+params.source.artifact_id).toString();
      const run={id:String(runs.length+1),value:content.match(/<Order>(.+)<\/Order>/)[1]};
      runs.push(run);
      return verified({mode,settings_applied:true,execution_started:true,execution_id:executionId(run)});
     },
     waitExecution:async()=>verified({status:'completed',execution_id:executionId(runs.at(-1))}),
     readOutput:async(_,ctx)=>verified({status:'complete',execution_id:ctx.execution.execution_id,
      evidence_ref:ctx.receipt_id,ports:[port(runs.at(-1))]}),
    };
   }
   return {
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
   };
  },
  async execute(code){
   if(studioAction){
    const {action,operation_id}=studioAction;
    const active=action==='connect';
    return {action_key:'connection.xsd',action_revision:'1',operation_id,phase:'verified',
     status:'SUCCEEDED',effect_possible:active,cleanup_complete:true,error:null,trace:[],
     output:{document_id:node.document_id,workflow_id:node.workflow_id,action,provider:'xsd',package_saved:false,
      connection_id:connectionId,active,status:active?'on':'off',
      ...(active?{cards:[{connection_id:connectionId,active,status:'on'}]}:
       {enabled:Object.fromEntries(['add','edit','up','down','clear_all','refresh_title','connect','finish'].map(k=>[k,false])),
        settings:{label_mode:'auto',title:'',comment:'',files:[directory+'/schema.xsd'],use_base_file_storage_icon:false}})}};
   }
   if(code.includes('async function readLinkedCard('))
    return {status:'SUCCEEDED',output:{value:connectionId}};
   if(code.includes('async function readActiveXsdConnection('))
    return {status:'SUCCEEDED',output:{value:{identity_confirmed:true,connection_id:connectionId,
     active:true,use_base_file_storage_icon:false,files:[directory+'/schema.xsd']}}};
   if(code.includes('async function readNodeProcesses('))
    return {status:'SUCCEEDED',output:{value:{verified:true,show_completed:true,inventory_complete:true,root_id:'root',
     node_context:{...node,verified:true,surface:'graph'},native_state:{active:true,running:false,locked:false},
     processes:[...runs.flatMap(processEntries),...(readRace.duplicate?[{
      ...processEntries(runs.at(-1))[1],process_id:runs.at(-1).id+'.2',record_id:'duplicate',
     }]:[])]}}};
   if(code.includes('async function readNodePortOutput(')){
    readRace.beforePort?.();
    const run=runs.at(-1);
    const current=code.includes(JSON.stringify(executionId(run)));
    return {status:'SUCCEEDED',output:{value:current
     ?{...verified({output:port(run)}),node_context:{...node,verified:true,surface:'graph'}}
     :{verified:false,cleanup_complete:true,reason:'stale_execution'}}};
   }
   if(code.includes('async function browserArtifactUpload')){
    if(reuse)return {action_key:'artifact.upload',action_revision:'1',operation_id:delivery.name+':upload',phase:'submitted',
     status:'FAILED',effect_possible:true,cleanup_complete:true,error:{code:'UPLOAD_PATH_CONFLICT',message:'Existing file'},
     trace:[],output:{destination:delivery.upload.destination,conflict_rejected:true,upload_submitted:false,
      ...(reuseGrantId===undefined?{}:{upload_grant_id:reuseGrantId})}};
    return {action_key:'artifact.upload',action_revision:'1',operation_id:delivery.name+'-upload',phase:'submitted',
     status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,error:null,trace:[],
     output:{artifact_id:delivery.artifact_id,upload_grant_id:delivery.upload.grant_id,upload_submitted:true,
      bytes:delivery.bytes,sha256:delivery.sha256,destination:delivery.upload.destination}};
   }
   if(code.includes('async function browserArtifactDownload')){
    const state=page.uiSnapshot(),fileRef=reuse?'ui-discovered-file':delivery.fileRef;
    return {action_key:'artifact.download',action_revision:'1',operation_id:delivery.name+(reuse?':verify':'-verify'),phase:'downloaded',
     status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,error:null,
     trace:reuse?[{event:'artifact_file_discovered',file_ref:fileRef,file_tid:tid(delivery.name),directory,
      document:state.dom_epoch.document,active_tab_ref:state.active_tab_ref,workflow_ref:state.workflow_ref}]:[],
     output:{artifact_id:delivery.artifact_id,upload_grant_id:delivery.upload.grant_id,
      upload_operation_id:delivery.name+(reuse?':upload':'-upload'),destination:delivery.upload.destination,suggested_name:delivery.name,
      download_completed:true,bytes_verification_required:true,file_ref:fileRef,
      observation_id:reuse?code.match(/"observation_id":"([^"]+)"/)?.[1]:delivery.observationId}};
   }
   if(code.includes('node.apply.transport'))return structuredClone(await vm.runInContext('('+code+')',browser)(browserPage));
   return page.execute(code);
  },
 });
 for(const artifact of artifacts.values()){
  delivery={...artifact};
  if(reuse){
   const result=await engine.deliverArtifact({operation_id:artifact.name,artifact_id:artifact.artifact_id,
    upload_grant_id:artifact.upload.grant_id,budget_ms:10000});
   assert.equal(result.outcome.status,'SUCCEEDED',JSON.stringify(result.error));
   deliveries.set(artifact.name,result.upload_operation_id);
   const completed=(await engine.inspect({operationId:result.upload_operation_id})).output.outcome;
   assert.equal(completed.output.existing_file_reused,true);
   assert.equal(completed.output.upload_submitted,false);
   assert.equal(completed.output.upload_grant_id,reuseGrantId);
   continue;
  }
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
 if(executionFixture)for(const action of ['read','connect']){
  studioAction={...node,operation_id:'xsd-'+action,action,connection_id:connectionId};
  delete studioAction.node_id;
  const result=await engine.runStudioOp(findStudioOp('dock_connection_xsd'),studioAction);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  studioAction=null;
 }
 const request=(operation_id,name='orders.xml')=>({operation_id,contract_revision:'1.0.0',document_id:node.document_id,workflow_ref:workflow,
  target:{kind:'existing',type:'imports.xml',ref:node},mode:'xsd',inputs:[],mappings:[],finish:'execute',
  parameters:{source:input(name),xml_import:{xsd:{source_node_id:'xsd-node',connection_id:connectionId,
   read_operation_id:'xsd-read',source:input('schema.xsd')},namespace:'urn:orders',root:'Order',fields:[{path:['Order','Id']}]}},
  read:{ports:[0],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:10000}});
 return {engine,request,files,reads,released,journal,conn,permissions,metadata,storage,browser,artifacts,runs,readRace};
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

async function completedXmlRuns(){
 const f=await fixture({...documents,'second.xml':'<Order>2</Order>'},{executionFixture:true});
 for(const [id,file] of [['first','orders.xml'],['second','second.xml']]){
  const applied=await f.engine.runNodeApply(f.request(id,file));
  assert.equal(applied.status,'SUCCEEDED',JSON.stringify(applied.error));
 }
 const read=async(source_operation_id,operation_id='read-'+source_operation_id)=>{
  await f.engine.startNodeRead({operation_id,source_operation_id});
  return (await f.engine.waitNodeApply(operation_id,{timeoutMs:1000})).outcome.output;
 };
 return {...f,read};
}

test('XML reread binds file verification to the requested completed execution',async()=>{
 const f=await completedXmlRuns();
 const initialReads=f.reads.length;
 const stale=await f.read('first');
 assert.equal(stale.error.code,'NODE_OUTPUT_NOT_FRESH');
 assert.deepEqual(stale.output.ports,[]);
 assert.equal(f.reads.length,initialReads);
 const fresh=await f.read('second');
 assert.equal(fresh.status,'SUCCEEDED',JSON.stringify(fresh.error));
 assert.equal(fresh.execution.execution_id,'document:root:2');
 assert.deepEqual(fresh.output.ports[0].sample,[['2']]);
 assert.deepEqual(f.reads.slice(initialReads),[directory+'/second.xml',directory+'/schema.xsd']);
 const chained=await f.read('read-second');
 assert.equal(chained.status,'SUCCEEDED',JSON.stringify(chained.error));
 assert.deepEqual(chained.output.ports[0].sample,[['2']]);
 assert.equal(f.runs.length,2,'reread must not Execute');
});

for(const race of ['ambiguous before verification','ambiguous after verification','replaced after verification'])
 test('XML reread refuses execution '+race,async()=>{
  const f=await completedXmlRuns();
  const initialReads=f.reads.length;
  if(race==='ambiguous before verification')f.readRace.duplicate=true;
  else f.readRace.beforePort=()=>{
   assert.deepEqual(f.reads.slice(initialReads),[directory+'/second.xml',directory+'/schema.xsd']);
   if(race==='ambiguous after verification')f.readRace.duplicate=true;
   else f.runs.push({id:'3',value:'3'});
  };
  const reread=await f.read('second');
  assert.notEqual(reread.status,'SUCCEEDED');
  assert.deepEqual(reread.output.ports,[]);
 });

test('XML and XSD server checks accept an exact reject-policy delivery reused without writing',async()=>{
 const f=await fixture(documents,{reuse:true});
 const outcome=await f.engine.runNodeApply(f.request('reused-files'));
 assert.equal(outcome.error.message,stop.message);
 assert.deepEqual(f.reads,[directory+'/orders.xml',directory+'/schema.xsd']);
});

for(const [name,change,error,readFile] of [
 ['a receipt with another grant',()=>{},/current XML\/XSD delivery required/,false],
 ['a revoked grant',f=>{f.permissions.activeGrant=false;},/current XML\/XSD delivery required/,false],
 ['a different session',f=>{
  f.metadata.sessionId='other-session';
  f.permissions.binding={...f.permissions.binding,session_id:'other-session'};
 },/current XML\/XSD delivery required/,false],
 ['changed XML bytes',f=>{f.files.set(directory+'/orders.xml',Buffer.from('<Order>2</Order>'));},/server bytes differ/,true],
 ['changed XSD bytes',f=>{f.files.set(directory+'/schema.xsd',Buffer.from('<schema>2</schema>'));},/server bytes differ/,true],
])test('reused XML/XSD delivery refuses '+name,async()=>{
 const f=await fixture(documents,{reuse:true,...(name==='a receipt with another grant'?{reuseGrantId:'other-grant'}:{})});
 change(f);
 const outcome=await f.engine.runNodeApply(f.request('refused-reuse'));
 assert.equal(outcome.status,'NOT_APPLIED');
 assert.match(outcome.error.message,error);
 assert.equal(f.reads.length>0,readFile);
});

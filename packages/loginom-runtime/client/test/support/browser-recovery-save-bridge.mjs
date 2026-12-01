import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client as AgentClient} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import * as executor from '../../lib/executor.mjs';
import * as workspace from '../../lib/workspace.mjs';
import {withLoginomMetadata} from '../../lib/loginom-feed-metadata.mjs';
import {createBundledSkillFixture} from './bundled-skill-fixture.mjs';
import {createActionCatalogFixture} from './action-catalog-fixture.mjs';

// T4 for saves: the action executor and external services are fixtures; the
// bridge owns the save-state reread, the lease and the recovery receipt.
const target={profile_id:'test',loginom_build:'7.4.2',platform:'macos',browser:'chromium'};
const path='/test-2/packages/result.lgp';
const f={stateReads:0,modified:false,saveCalls:0,reopened:false,cleanupCalls:0};
let reopenSavedPackage;
class ExternalClient {
  constructor(identity){this.browser=identity.name==='loginom-dock-browser';}
  async connect(t){this.transport=t;}
  async close(){this.transport?.onclose?.();}
  async listTools(){return {tools:[{name:this.browser?'browser_run_code_unsafe':'read',inputSchema:{type:'object'}}]};}
  async callTool(request){
    if(!this.browser)return {content:[{type:'text',text:f.catalog.files.get(request.arguments.uris[0])}]};
    const code=request.arguments.code;
    let value;
    if(code.includes('"recoveryAccount":"test-2"')){
      const {operationId,packagePath}=JSON.parse(code.slice(code.lastIndexOf('(page, {')+7,-1));
      assert.equal(packagePath,path);
      value={status:'READY',authenticated:true,target_verified:true,target,loginom_account:'test-2',
        document_id:'reopened-doc',operation_id:operationId,created_draft:false,effect_possible:true,
        workflow_ref:{tab_tid:'reopened-tab',prefix:'own',workflow_id:'reopened-workflow',navigation_path:[]},
        package_ref:{path,persisted:true,read_only:false}};
    } else if(code.includes("action_key:'workspace.reload_graph'"))
      value={status:'SUCCEEDED',action_key:'workspace.reload_graph',action_revision:'1',operation_id:'reload',
        phase:'observed',effect_possible:false,error:null,trace:[],output:{package_modified:false}};
    else if(code.includes('"bindOpenOnly":true')){
      const {operationId}=JSON.parse(code.slice(code.lastIndexOf('(page, {')+7,-1));
      value={status:'READY',authenticated:true,target_verified:true,target,loginom_account:'test-2',
        document_id:'own-doc',operation_id:operationId,created_draft:false,effect_possible:false,
        workflow_ref:{tab_tid:f.boundTab??'saved-tab',prefix:'own',workflow_id:'own-workflow',navigation_path:[]},
        package_ref:{path,persisted:true,read_only:false}};
    }
    else if(code.includes('async function prepareWorkspace'))value={status:'READY',authenticated:true,target_verified:true,
      target,loginom_account:'test-2',document_id:'own-doc',created_draft:true,effect_possible:true,workflow_ref:{tab_tid:'own-tab',prefix:'own',workflow_id:'own-workflow',navigation_path:[]},package_ref:{path:null}};
    else if(code.includes('async function observeGeometry'))value={version:1,source:'prepare_same_browser_page',observed:{document_id:'own-doc'}};
    else if(code.includes('browser_recovery_page'))
      return {content:[{type:'text',text:JSON.stringify(JSON.stringify({kind:'browser_recovery_page',pages:1,origin:'http://loginom.invalid',document_id:'own-doc',tab_present:true}))}]};
    else if(code.includes('function readSavedPackageState')){
      // The first read after Save is lost; the recovery reread succeeds.
      if(f.stateReads++===0)throw Error('Read response lost');
      f.onSavedState?.();
      value={version:1,session_id:'own-session',document_id:'own-doc',account:'test-2',package_path:f.saved.output.package_ref.path,
        modified:f.modified,observation:'after_confirmed_save',read_only:true,persisted_content_verified:false};
    } else if (f.cleanups && code.includes('async function closeOwnedPackage')) {
      const [options]=JSON.parse('['+code.slice(code.lastIndexOf(')(page,')+7,-1)+']');
      f.cleanups.push(options);
      value={version:1,session_id:'own-session',document_id:'own-doc',account:'test-2',package_path:options.packagePath,
        status:'SUCCEEDED',package_closed:true,logged_out:true,unsaved_changes_discarded:options.userDecision==='discard',
        packages_before:1,packages_after:0,reason:null};
    } else {
      f.cleanupCalls++;
      throw Error('Unexpected browser code');
    }
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  }
}
class ExternalTransport{}
mock.module('@modelcontextprotocol/sdk/client/index.js',{namedExports:{Client:ExternalClient}});
mock.module('@modelcontextprotocol/sdk/client/stdio.js',{namedExports:{StdioClientTransport:ExternalTransport,getDefaultEnvironment:()=>({})}});
mock.module('@modelcontextprotocol/sdk/client/streamableHttp.js',{namedExports:{StreamableHTTPClientTransport:ExternalTransport}});
mock.module(new URL('../../lib/workspace.mjs',import.meta.url).href,{namedExports:{...workspace,
  makeWorkspacePrepareCode:options=>workspace.makeWorkspacePrepareCode({...options,platform:'darwin'})}});
mock.module(new URL('../../lib/executor.mjs',import.meta.url).href,{namedExports:{...executor,createActionRuntime:options=>{
  reopenSavedPackage=options.reopenNodePackage;
  return {
    tools:executor.executorTools,describe:()=>({actions:[],node_types:[],available_node_types:[]}),assertPreparationAllowed(){},hasUnsettledWork:()=>false,hasActiveWork:()=>false,async cleanupServerCache(){},closeArtifactDeliveries:async()=>{},
    run:async(key,parameters,{operationId,quitPackage})=>{
      f.saveCalls++;
      f.saved={status:'SUCCEEDED',action_key:key,operation_id:operationId,cleanup_complete:true,
        output:{package_ref:{path:parameters.path,active_identity:parameters.path},...(f.reopened&&{reopened:true})},
        trace:f.reopened?[{event:'reopened_package_observed',actual_path:parameters.path,path_matches:true,
          graph_matches:true,graph:{nodes:[{},{}]}}]:[]};
      if(f.verifiedReopen)f.saved.trace.push({event:'save_continuations_observed',reopened:true,native_identity_verified:true,
        continuations:[{document_id:'own-doc',previous_workflow_ref:{tab_tid:'own-tab',workflow_id:'own-workflow'},
          workflow_ref:{tab_tid:'saved-tab',workflow_id:'own-workflow'}}]});
      if(!f.lost) f.afterSave?.(parameters,quitPackage);
      return f.lost?{...f.saved,status:'AMBIGUOUS',effect_possible:true,output:{}}:f.saved;
    },
    inspect:async({operationId})=>({status:'SUCCEEDED',action_key:'operation.inspect',operation_id:operationId,
      output:{state:'resolved',cleanup_confirmed:true,outcome:f.saved}}),
    browserRecoveryBasis(){throw Error('No browser recovery trigger for this operation');},
  };
}}});
const {createBridge}=await import('../../lib/bridge.mjs');

for(const modified of [false,true])
test('a confirmed Save with an unreadable package state is recovered by a runtime reread: modified='+modified,async t=>{
  f.stateReads=0;f.modified=modified;f.lost=false;
  const directory=await mkdtemp(join(tmpdir(),'recovery-save-bridge-'));
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null,browserRecovery:true},session,{browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'recovery-save',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    await client.callTool({name:'dock_prepare',arguments:{}});
    const saved=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'},operation_id:'own-save'}});
    const advice=saved.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}}).find(v=>v.kind==='dock_saved_package_state');
    assert.equal(advice.state,'unavailable');
    assert.deepEqual(advice.next_step.arguments,{action:'start',operation_id:'own-save'});
    const started=await client.callTool({name:'dock_browser_recovery',arguments:{action:'start',operation_id:'own-save'}});
    assert.equal(started.structuredContent.phase,'browser',JSON.stringify(started));
    assert.equal(started.structuredContent.reason,'SAVE_STATE_UNCONFIRMED');
    const refused=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'},operation_id:'other-save'}});
    assert.equal(refused.isError,true);
    const finished=await client.callTool({name:'dock_browser_recovery',arguments:{action:'finish',operation_id:'own-save',
      actions_performed:['Closed a notification over the scenario']}});
    const verification=finished.structuredContent.verification;
    assert.equal(finished.structuredContent.phase,'dock');
    assert.equal(verification.status,modified?'continuable':'completed');
    assert.equal(verification.state.modified,modified);
    assert.ok(verification.facts.includes(modified?'package_modified_after_save':'package_unmodified_after_save'));
    assert.deepEqual(verification.attested_by_model.actions_performed,['Closed a notification over the scenario']);
    const journal=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.ok(journal.some(e=>e.phase==='browser_recovery_receipt'&&e.receipt.id==='own-save:br-save'));
    const again=await client.callTool({name:'dock_browser_recovery',arguments:{action:'start',operation_id:'own-save'}});
    assert.equal(again.isError,true);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

test('inspection of an ambiguous Save delivers the original saved-package follow-up',async t=>{
  f.stateReads=1;f.modified=false;f.lost=true;
  const directory=await mkdtemp(join(tmpdir(),'reconciled-save-bridge-'));
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null,browserRecovery:true,
    storageDirectories:{inputs:'/test-2/inputs',packages:'/test-2/packages',exports:'/test-2/exports'}},session,
  {browserTransport:new ExternalTransport(),reauthenticateReload:async()=>true,
    presentNodeReply:(reply,project)=>withLoginomMetadata(reply,{receipt:project({})})});
  const client=new AgentClient({name:'reconciled-save',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    await client.callTool({name:'dock_prepare',arguments:{}});
    const saved=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'},operation_id:'own-save'}});
    assert.equal((await bridge.packageState(undefined, false)).lastSave, null);
    const beforeConfirmation = Date.now();
    const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'own-save'}});
    const blocks=inspected.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}});
    assert.equal(blocks[0].action_key,'operation.inspect');
    const state=blocks.find(v=>v.kind==='dock_saved_package_state');
    assert.equal(state?.save_operation_id,'own-save',JSON.stringify(inspected));
    const { lastSave } = await bridge.packageState(undefined, false);
    assert.equal(lastSave?.path, path);
    assert.ok(lastSave.confirmedAt >= beforeConfirmation && lastSave.confirmedAt <= Date.now());
    assert.equal(state.package_path,path);assert.equal(state.modified,false);assert.equal(f.stateReads,2);
    const original=saved._meta?.loginom, confirmed=inspected._meta?.loginom;
    assert.equal(original?.operationId,'own-save');
    assert.equal(original.status,'AMBIGUOUS');
    assert.equal(original.evidence,undefined);
    assert.equal(confirmed.operationId,original.operationId);
    assert.deepEqual(confirmed.evidence,[{kind:'saved',path}]);
    const {confirmedSequence,...admission}=confirmed.receiptWindow;
    assert.deepEqual(original.verificationRequest,{kind:'save',original:true,...admission});
    assert.deepEqual(confirmed.verificationRequest,{kind:'save',original:false,...admission});
    assert.ok(confirmedSequence>admission.startSequence);
    await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'own-save'}});
    assert.deepEqual((await bridge.packageState(undefined, false)).lastSave, lastSave);

    const reopened=await reopenSavedPackage({documentId:'own-doc',deadline:Date.now()+5000});
    assert.equal(reopened.ref?.document_id,'reopened-doc',JSON.stringify(reopened));
    await reopened.publish(async()=>{});
    assert.equal(session.metadata.workspacePreparation.state.package_ref.path,path);
    assert.equal(session.metadata.workspacePreparation.state.document_id,'reopened-doc');
    assert.deepEqual((await bridge.packageState(undefined, false)).lastSave,lastSave);
    f.saved={...f.saved,operation_id:'unadmitted-save'};
    const unadmitted=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'unadmitted-save'}});
    assert.equal(unadmitted._meta?.loginom,undefined);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

test('closing Save dispatches only for the pinned package and publishes only a verified executor receipt',async t=>{
  f.stateReads=1;f.modified=false;f.lost=false;f.saveCalls=0;
  const directory=await mkdtemp(join(tmpdir(),'quit-save-bridge-'));
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null},session,{browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'quit-save',version:'1'});
  let observed={open:true,path,modified:true,packageId:1,packageCount:1};
  let foregrounded=false;
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,
    evaluate:async()=>observed,bringToFront:async()=>{foregrounded=true;}};
  const save=(requested,targetId,close=false)=>bridge.packageAction(page,{decision:'save',path:requested,close,targetId});
  const discard=targetId=>bridge.packageAction(page,{decision:'discard',path,close:true,targetId});
  const targetId=async()=> (await bridge.packageState(page,false,true)).targetId;
  try{
    const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
    await bridge.server.connect(serverTransport);await client.connect(clientTransport);
    await client.callTool({name:'dock_prepare',arguments:{}});
    const original=await targetId();
    assert.deepEqual(await save(path),{status:'not_attempted'});
    assert.deepEqual(await save('/test-2/foreign.lgp',original),{status:'not_attempted'});
    observed.packageId=2;
    const cleanupCalls=f.cleanupCalls;
    assert.deepEqual(await discard(original),{status:'blocked'});
    assert.deepEqual(await discard(),{status:'blocked'});
    assert.equal(f.cleanupCalls,cleanupCalls);
    assert.deepEqual(await save(path,original),{status:'not_attempted'});
    assert.deepEqual(await save(path,original,true),{status:'not_attempted'});
    observed.path=null;
    assert.deepEqual(await save(null,await targetId()),{status:'needs_destination'});
    assert.equal(foregrounded,true);
    Object.assign(observed,{path,modified:false});
    const replacement=await targetId();
    assert.deepEqual(await save(path,replacement),{status:'clean'});
    assert.equal(f.saveCalls,0);

    observed.modified=true;
    const confirmed=await save(path,replacement);
    assert.equal(confirmed.status,'saved');
    assert.equal(confirmed.lastSave.path,path);
    const fields=confirmed._meta.loginom;
    assert.equal(fields.operationId,f.saved.operation_id);
    assert.deepEqual(fields.evidence,[{kind:'saved',path}]);
    assert.equal(fields.kind,'save');
    assert.equal(fields.receiptWindow.documentId,'own-doc');
    assert.ok(fields.receiptWindow.confirmedSequence>fields.receiptWindow.startSequence);
    const {confirmedSequence,...admission}=fields.receiptWindow;
    assert.deepEqual(fields.verificationRequest,{kind:'save',original:true,...admission});
    assert.ok(confirmedSequence>admission.startSequence);
    const next=(await save(path,replacement))._meta.loginom.receiptWindow;
    assert.equal(next.runtimeId,fields.receiptWindow.runtimeId);
    assert.ok(next.startSequence>fields.receiptWindow.confirmedSequence);

    f.lost=true;
    const unknown=await save(path,replacement);
    assert.equal(unknown.status,'unknown');
    assert.equal(unknown._meta.loginom.status,'AMBIGUOUS');
    assert.equal(unknown._meta.loginom.verificationRequest.original,true);
    assert.equal(unknown._meta.loginom.evidence,undefined);
    f.lost=false;f.reopened=true;
    assert.deepEqual((await save(path,replacement))._meta.loginom.evidence,[
      {kind:'saved',path},{kind:'reopenedGraphRead',nodeCount:2,scope:'activeWorkflow'},
    ]);
    assert.equal(f.saveCalls,4);

    f.reopened=false;f.cleanups=[];
    f.afterSave=()=>{observed.modified=false;};
    const closed=await save(path,replacement,true);
    assert.equal(closed.status,'closed');
    assert.equal(closed.lastSave.path,path);
    assert.equal(closed._meta.loginom.receiptWindow.runtimeId,next.runtimeId);
    assert.ok(closed._meta.loginom.receiptWindow.startSequence>next.confirmedSequence);
    assert.deepEqual(f.cleanups.map(({packageIdentity,userDecision})=>({packageIdentity,userDecision})),[
      {packageIdentity:2,userDecision:'save'},
    ]);
  }finally{
    delete f.afterSave;delete f.cleanups;
    await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});
  }
});

test('Save and close gives the bound draft a new destination and closes it after confirmation',async t=>{
  Object.assign(f,{stateReads:1,modified:false,lost:false,cleanups:[]});
  const directory=await mkdtemp(join(tmpdir(),'conversation-draft-save-'));
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null,
    storageDirectories:{packages:'/test-2/packages',inputs:'/test-2/inputs',exports:'/test-2/exports'}},session,
    {browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'conversation-draft-save',version:'1'});
  const observed={open:true,path:null,modified:true,packageId:1,packageCount:1};
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,evaluate:async()=>({...observed}),async bringToFront(){}};
  const admitted=[];
  f.afterSave=(parameters,owner)=>{
    admitted.push({parameters,owner});
    Object.assign(observed,{path:parameters.path,modified:false});
  };
  try{
    const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
    await bridge.server.connect(serverTransport);await client.connect(clientTransport);
    await client.callTool({name:'dock_prepare',arguments:{}});
    const {targetId}=await bridge.packageState(page,false,true);
    assert.ok(targetId);
    const result=await bridge.packageAction(page,{decision:'save',path:null,close:true,targetId});
    assert.equal(result.status,'closed',JSON.stringify(result));
    assert.match(result.lastSave.path,/^\/test-2\/packages\/package-[a-f0-9-]+\.lgp$/);
    assert.deepEqual(admitted,[{parameters:{path:result.lastSave.path,conflict_policy:'fail'},
      owner:{documentId:'own-doc',packageId:1,path:null}}]);
    assert.deepEqual(f.cleanups.map(({packagePath,packageIdentity,userDecision})=>({packagePath,packageIdentity,userDecision})),
      [{packagePath:result.lastSave.path,packageIdentity:1,userDecision:'save'}]);
  }finally{
    delete f.afterSave;delete f.cleanups;
    await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});
  }
});

for (const reopen of ['verified','unverified','different tab','replaced again','dirty']) {
  test('closing Save with a '+reopen+' same-path reopen',async t=>{
    Object.assign(f,{stateReads:1,modified:false,lost:false,reopened:true,verifiedReopen:reopen!=='unverified',
      boundTab:reopen==='different tab'?'foreign-tab':undefined,cleanups:[]});
    const directory=await mkdtemp(join(tmpdir(),'conversation-reopen-'));
    const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
    const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
      metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
      artifactStore:{list:()=>[],async releaseUploads(){}}};
    const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
      mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
      loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null},session,{browserTransport:new ExternalTransport()});
    const client=new AgentClient({name:'conversation-reopen',version:'1'});
    const observed={open:true,path,modified:true,packageId:1,packageCount:1};
    const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,evaluate:async()=>({...observed})};
    f.afterSave=()=>Object.assign(observed,{packageId:2,modified:reopen==='dirty'});
    if(reopen==='replaced again')f.onSavedState=()=>{observed.packageId=3;};
    try{
      const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
      await bridge.server.connect(serverTransport);await client.connect(clientTransport);
      await client.callTool({name:'dock_prepare',arguments:{}});
      const {targetId}=await bridge.packageState(page,false,true);
      assert.ok(targetId);
      const result=await bridge.packageAction(page,{decision:'save',path,close:true,targetId});
      assert.equal(result.lastSave?.path,path);
      const verified=reopen==='verified';
      assert.equal(result.status,verified?'closed':'blocked',JSON.stringify(result));
      assert.deepEqual(f.cleanups.map(({packageIdentity,tabTid})=>({packageIdentity,tabTid})),
        verified?[{packageIdentity:2,tabTid:'saved-tab'}]:[]);
    }finally{
      delete f.afterSave;delete f.cleanups;delete f.verifiedReopen;delete f.boundTab;delete f.onSavedState;f.reopened=false;
      await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});
    }
  });
}

test('discard from a snapshot cannot close a replacement package at the same path',async t=>{
  f.cleanups=[];
  const directory=await mkdtemp(join(tmpdir(),'conversation-discard-bridge-'));
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null},session,{browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'conversation-discard',version:'1'});
  const observed={open:true,path,modified:true,packageId:1,packageCount:1};
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,evaluate:async()=>({...observed})};
  const discard=snapshot=>bridge.packageAction(page,{decision:'discard',path:snapshot.path,close:true,targetId:snapshot.targetId});
  try{
    const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
    await bridge.server.connect(serverTransport);await client.connect(clientTransport);
    await client.callTool({name:'dock_prepare',arguments:{}});
    const original=await bridge.packageState(page,false);
    assert.ok(original.targetId);

    observed.packageId=2;
    session.metadata.workspacePreparation.state.workflow_ref.tab_tid='replacement-tab';
    assert.deepEqual(await discard(original),{status:'blocked'});
    assert.equal(f.cleanups.length,0);

    const replacement=await bridge.packageState(page,false);
    assert.equal(replacement.path,original.path);
    assert.notEqual(replacement.targetId,original.targetId);
    assert.deepEqual(await discard(replacement),{status:'closed'});
    assert.deepEqual(f.cleanups.map(({packageIdentity,tabTid})=>({packageIdentity,tabTid})),
      [{packageIdentity:2,tabTid:'replacement-tab'}]);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

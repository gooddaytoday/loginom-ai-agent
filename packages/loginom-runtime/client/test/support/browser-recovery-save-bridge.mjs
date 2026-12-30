import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client as AgentClient} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import * as executor from '../../lib/executor.mjs';
import { nodeApiTools } from '../../lib/node-api.mjs';
import * as workspace from '../../lib/workspace.mjs';
import {withLoginomMetadata} from '../../lib/loginom-feed-metadata.mjs';
import {PackageCopyError} from '../../lib/package-copy.mjs';
import {createBundledSkillFixture} from './bundled-skill-fixture.mjs';
import {createActionCatalogFixture} from './action-catalog-fixture.mjs';
import {build,linkPage} from './executor-fixture.mjs';
import { packagePublication, replacementFingerprint } from '../../../src/package-copy-source.mjs';
import { runtimeCallTimeout } from '../../../src/call-timeout.mjs';
import {packageSwitchAnswer} from './package-switch-answer.mjs';

// T4 for saves: the action executor and external services are fixtures; the
// bridge owns the save-state reread, the lease and the recovery receipt.
const target={profile_id:'test',loginom_build:'7.4.2',platform:'macos',browser:'chromium'};
const path='/test-2/packages/result.lgp';
const reopenedWorkflow={tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2',prefix:'MF;TF-2',
  workflow_id:'own-workflow',navigation_path:[{tid:'MF;TF-2',label:'Workflow'}]};
const f={stateReads:0,modified:false,saveCalls:0,reopened:false,cleanupCalls:0,cleanups:[]};
let reopenSavedPackage,runtimeOptions;
class ExternalClient {
  constructor(identity){this.browser=identity.name==='loginom-dock-browser';}
  async connect(t){this.transport=t;}
  async close(){this.transport?.onclose?.();}
  async listTools(){return {tools:[{name:this.browser?'browser_run_code_unsafe':'read',inputSchema:{type:'object'}}]};}
  async callTool(request){
    if(!this.browser)return {content:[{type:'text',text:f.catalog.files.get(request.arguments.uris[0])}]};
    if(f.copyBlock)f.copyBlock.browserCalls++;
    const code=request.arguments.code;
    if(code.includes('other_sign_in'))return {content:[{type:'text',text:'### Result\n'+JSON.stringify({lost:f.sessionLost??null,alive:f.signedInAgain===true})+'\n### Ran Playwright code\n'}]};
    let value=packageSwitchAnswer(code,{modified:f.switchModified===true});
    if(value){(f.switches??=[]).push([value.reason,value.closed]);}
    else if(code.includes('"recoveryAccount":"test-2"')){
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
      value={status:f.bindingLost?'NOT_READY':'READY',authenticated:true,target_verified:true,target,loginom_account:'test-2',
        document_id:'own-doc',operation_id:operationId,created_draft:false,effect_possible:false,
        workflow_ref:f.boundWorkflow??reopenedWorkflow,
        package_ref:{path:f.copy?.active??path,persisted:true,read_only:false}};
    }
    else if(code.includes('async function prepareWorkspace')){
      const {operationId,packagePath,intent,workflowRef,identityOnly}=JSON.parse(/\(page, (\{.*\})\)(?:\)\(page\);\s*\})?$/s.exec(code.slice(code.lastIndexOf('(page, {')))[1]);
      if(identityOnly)return {content:[{type:'text',text:JSON.stringify({status:'BOUND',authenticated:true,target_verified:true,target:f.catalog.compatibility,
        loginom_account:'test-2',document_id:'own-doc',operation_id:operationId,created_draft:false,effect_possible:false,trace:[]})}]};
      // The page answers an ID for good with the preparation that first came under it (inspectPage in workspace.mjs).
      const asked=JSON.stringify([intent,packagePath,workflowRef]),known=f.receipts?.get(operationId);
      f.receipts?.set(operationId,known??asked);
      if(known&&known!==asked)return {content:[{type:'text',text:JSON.stringify({status:'NOT_READY',reason:'OPERATION_CONFLICT',
        phase:'login_or_workspace',authenticated:true,target:f.catalog.compatibility,operation_id:operationId,created_draft:false,effect_possible:false,trace:[]})}]};
      const file=f.receipts&&intent==='existing_workflow'?f.copy.active:packagePath;
      if(f.copy){
        assert.equal(packagePath,f.copy.opening ?? null);
        f.copy.active=file;
        f.copy.opened.push(packagePath);
      }
      value={status:'READY',authenticated:true,target_verified:true,target:f.catalog.compatibility,loginom_account:'test-2',
        operation_id:operationId,document_id:!f.copy&&packagePath?'replacement-doc':'own-doc',created_draft:!packagePath,effect_possible:true,
        workflow_ref:f.receipts?reopenedWorkflow:{tab_tid:'own-tab',prefix:'own',workflow_id:'own-workflow',navigation_path:[]},
        package_ref:{path:file,persisted:file!==null,...(f.copy&&{read_only:false})}};
    } else if(code.includes('async function observeGeometry'))value={version:1,source:'prepare_same_browser_page',observed:{document_id:'own-doc'}};
    else if(f.copyBlock&&code.includes("action_key:'workspace.step'"))
      value={status:'SUCCEEDED',action_key:'workspace.step',action_revision:'1',phase:'observed',
        effect_possible:false,output:{status:'NOT_READY',reason:'RETAINED_DRAFT_CHANGED'},error:null,trace:[]};
    else if(f.recoveryPage) {
      if(code.includes('"mode":"reconcile"'))throw Error('Saved graph reread is unavailable');
      value=await f.recoveryPage.execute(code);
    }
    else if(code.includes('browser_recovery_page'))
      return {content:[{type:'text',text:JSON.stringify(JSON.stringify({kind:'browser_recovery_page',pages:1,origin:'http://loginom.invalid',document_id:'own-doc',tab_present:true}))}]};
    else if(code.includes('function readSavedPackageState')){
      // The first read after Save is lost; the recovery reread succeeds.
      if(f.stateReads++===0)throw Error('Read response lost');
      f.onSavedState?.();
      value={version:1,session_id:'own-session',document_id:'own-doc',account:'test-2',package_path:f.saved?.output?.package_ref?.path??path,
        modified:f.modified,observation:'after_confirmed_save',read_only:true,persisted_content_verified:false};
    } else if(code.includes('async function closeOwnedPackage')){
      // Native cleanup answers for the exact identity the bridge requested.
      f.cleanupCalls++;
      const call=code.slice(code.lastIndexOf(')(page,{')+7);
      const options=JSON.parse(call.slice(0,call.lastIndexOf(',')));
      f.cleanups.push(options);
      f.onCleanup?.();
      value={version:1,status:'SUCCEEDED',session_id:options.sessionId,document_id:options.documentId,account:options.account,
        package_path:options.packagePath,unsaved_changes_discarded:options.userDecision==='discard',package_closed:true,logged_out:true,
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
  makeWorkspacePrepareCode:options=>{
    if(f.copy)f.copy.opening=options.packagePath;
    return workspace.makeWorkspacePrepareCode({...options,platform:'darwin'});
  }}});
mock.module(new URL('../../lib/executor.mjs',import.meta.url).href,{namedExports:{...executor,createActionRuntime:options=>{
  if(f.recoveryPage)return executor.createActionRuntime(options);
  reopenSavedPackage=options.reopenNodePackage;runtimeOptions=options;
  return {
    tools:[...executor.executorTools,...nodeApiTools],describe:()=>({actions:[],node_types:[],available_node_types:[]}),assertPreparationAllowed(){},hasUnsettledWork:()=>false,hasActiveWork:()=>false,async cleanupServerCache(){},closeArtifactDeliveries:async()=>{},
    nodeFeedFacts:()=>undefined,stoppedOperation:()=>undefined,
    deliverPackageArtifact:async()=>({outcome:{status:'SUCCEEDED',cleanup_complete:true,upload_completion_verified:true,...f.uploaded}}),
    stepCheckBusy:()=>false,stepReceipt:()=>undefined,stepContinuationWindow:()=>undefined,
    requestFailure:error=>({status:'FAILED',action_key:'request.validate',action_revision:'1',phase:'request_rejected',
      operation_id:null,effect_possible:false,request_rejected:true,output:{},
      error:{code:'REQUEST_REJECTED',message:error.message},trace:[]}),
    run:async(key,parameters,{operationId,quitPackage,sharedPackageDestination})=>{
      if(f.copy){
        if(key==='package.save_checkpoint'){
          const destination=parameters.path;
          if(f.copy.content){
            assert.equal(f.copy.files.has(destination),parameters.conflict_policy==='replace');
            f.copy.files.set(destination,f.copy.content);
            f.copy.active=destination;
          }
          assert.equal(f.copy.active,destination);
          f.copy.submitSave?.();
          f.saved={status:'SUCCEEDED',action_key:key,action_revision:'1',operation_id:operationId,phase:'verified',
            effect_possible:true,cleanup_complete:true,error:null,
            trace:[{event:'save_flow_completed'},{event:'open_saved_package_observed'},
              {event:'postcondition_verified',proof:'awaited_save_flow_same_open_workflow'}],
            output:{package_ref:{kind:'package',path:destination,active_identity:destination},reopened:false,workflow_preserved:true,
              save_completed:true,persisted_content_verified:false}};
          if(f.copy.content)f.saved.output.workflow_continuations=[{document_id:'own-doc',
            previous_workflow_ref:f.boundWorkflow,workflow_ref:f.boundWorkflow}];
          return f.lost?{...f.saved,status:'AMBIGUOUS',output:{}}:f.saved;
        }
        assert.equal(key,'package.save_as');
        const destination=parameters.path;
        if (destination.startsWith('/common/')) assert.equal(sharedPackageDestination,destination);
        const previous=f.copy.files.get(destination);
        f.copy.files.set(destination.slice(0,-4)+'.~lgp',previous);
        f.copy.files.set(destination,f.copy.files.get(f.copy.active));
        f.copy.active=destination;
        return {status:'SUCCEEDED',action_key:key,action_revision:'1',operation_id:operationId,phase:'verified',
          effect_possible:true,cleanup_complete:true,error:null,
          trace:[{event:'reopened_package_observed'},{event:'postcondition_verified'}],
          output:{package_ref:{kind:'package',path:destination,active_identity:destination},reopened:true}};
      }
      f.saveCalls++;
      f.saved={status:'SUCCEEDED',action_key:key,operation_id:operationId,cleanup_complete:true,
        output:{package_ref:{path:parameters.path,active_identity:parameters.path},...(f.reopened&&{reopened:true})},
        trace:f.reopened?[{event:'reopened_package_observed',actual_path:parameters.path,path_matches:true,
          graph_matches:true,graph:{nodes:[{},{}]}}]:[]};
      if(f.savedGraph)f.saved.trace=[
        {event:key==='package.save_as'?'reopened_package_observed':'open_saved_package_observed',graph:f.savedGraph},
        {event:'postcondition_verified',graph:f.savedGraph},
      ];
      if(f.verifiedReopen)f.saved.trace.push({event:'save_continuations_observed',reopened:true,native_identity_verified:true,
        continuations:[{document_id:'own-doc',previous_workflow_ref:{tab_tid:'own-tab',workflow_id:'own-workflow'},
          workflow_ref:reopenedWorkflow}]});
      if(!f.lost) f.afterSave?.(parameters,quitPackage);
      return f.lost?{...f.saved,status:'AMBIGUOUS',effect_possible:true,output:{}}:f.saved;
    },
    inspect:async({operationId})=>({status:'SUCCEEDED',action_key:'operation.inspect',operation_id:operationId,
      output:{state:'resolved',cleanup_confirmed:true,outcome:f.saved}}),
    browserRecoveryBasis(id){
      if(id!==f.recoverable)throw Error('No browser recovery trigger for this operation');
      return {reason:'STEP_FAILED',step:{key:'stuck',kind:'node'},goal:{}};
    },
    browserRecoveryHandoff:()=>({stopped:true}),stopBrowserRecovery:()=>({state:'released'}),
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

// Seen live: Loginom calls a renamed or copied package modified as soon as it opens for writing. The agent cannot save a
// package that is not its copy, so the refusal of the switch ended in asking the person to close it.
// `touches`: when the person last touched the window. `modified`: Loginom's answer right after the opening, then later.
const ownChange=['dock_action_run',{action_key:'package.save_checkpoint',operation_id:'own-change',parameters:{path:'/test-2/packages/Отчёт — копия.lgp',conflict_policy:'replace'}}];
// `uploaded`: the agent uploaded the person's package itself, so it may edit it. `step`: a call of the agent after the opening.
for(const [label,{closes=false,touches=()=>0,adopted=false,modified=[true,true],recovery=false,uploaded=false,again=false,step,says}] of [
  ['nobody touched its window',{closes:true}],
  // Hunt run p1a, 2026-12-27: the correction of an attached package ended here before it began.
  ['the agent uploaded it itself and only looked at it',{closes:true,uploaded:true,step:['dock_workspace_observe',{scope:'graph'}]}],
  ['the agent uploaded it itself and then sent a file',{closes:true,uploaded:true,step:['dock_artifact_deliver',{operation_id:'data'}]}],
  // Hunt run 03b, 2026-12-27: a copy saved under a new name was opened twice in a row, and the second time forgot the first.
  ['the agent opened it twice',{closes:true,again:true}],
  ['the agent opened it twice and its change was refused before any effect',{closes:true,again:true,step:['dock_node_apply',{operation_id:'refused'}]}],
  ['the agent changed it and opened it again',{uploaded:true,again:true,step:ownChange,says:/dock_action_run own-change/}],
  ['the agent opened it twice and the person touched its window between',{again:true,touches:later=>later?Date.now():0,says:/the user worked in the Loginom window/}],
  ['the agent uploaded it and changed it',{uploaded:true,step:ownChange,says:/dock_action_run own-change/}],
  ['the agent uploaded it and the person touched its window later',{uploaded:true,touches:later=>later?Date.now():0,says:/the user worked in the Loginom window/}],
  ['the agent uploaded it and the window guard has no answer later',{uploaded:true,touches:later=>later?undefined:0,says:/cannot tell whether the user/}],
  ['the agent uploaded it and it changed later',{uploaded:true,modified:[false,true]}],
  ['the person touched its window after it opened',{touches:()=>Date.now()}],
  ['the person touched its window later',{touches:later=>later?Date.now():0,says:/the user worked in the Loginom window/}],
  ['the window guard has no answer',{touches:()=>undefined}],
  ['the person had it open with edits before the agent came',{adopted:true}],
  ['it opened unmodified and changed later',{modified:[false,true]}],
  ['Loginom did not answer right after the opening',{modified:[undefined,true]}],
  ['the agent worked in it by hand in browser recovery',{recovery:true}],
])
test('a package that opens as modified '+(closes?'closes':'stays open')+' for a switch when '+label,async t=>{
  const root='/test-2/packages',renamed=root+'/Отчёт — копия.lgp',next=root+'/Next.lgp';
  const files=new Map([[renamed,'renamed'],[next,'next']]),closed=[],answers=[...modified];
  let later=false;
  f.copy={files,opened:[],active:adopted?renamed:null,opening:null};f.switches=[];f.switchModified=true;
  const directory=await mkdtemp(join(tmpdir(),'switch-untouched-'));
  t.after(async()=>{delete f.copy;delete f.switches;delete f.switchModified;await rm(directory,{recursive:true,force:true});});
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){},
      getUploadGrant:()=>({artifact_id:'package',name:'Отчёт — копия.lgp',bytes:7,sha256:'c'.repeat(64),upload:{grant_id:'grant',destination:renamed,overwrite:'reject'}})}};
  if(uploaded){f.uploaded={destination:renamed,bytes:7,source_sha256:'c'.repeat(64)};t.after(()=>{delete f.uploaded;});}
  const storage={
    digest:async file=>files.get(file)??null,ensureDirectory:async()=>{},busy:async file=>f.copy.active===file,
    workspace:async file=>{
      if(f.copy.active!==file)return null;
      const value=answers.length>1?answers.shift():answers[0];
      if(value===undefined)throw Error('Package identity changed');
      return {modified:value,running:false,readOnly:false};
    },
    names:async folder=>[...files.keys()].filter(file=>file.startsWith(folder+'/')).map(file=>file.slice(folder.length+1)),
    copy:async(source,destination)=>{files.set(destination,files.get(source));},verifiedVersion:async()=>null,
    close:async(file,discard)=>{closed.push([file,discard]);f.copy.active=null;},
  };
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,
    actionManifestSha256:f.catalog.manifestSha256,mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',
    endpoint:'https://dock.invalid/mcp',stateDir:directory,loginomUrl:'http://loginom.invalid/app',
    browserRecovery:recovery,storageDirectories:{inputs:'/test-2/inputs',packages:root,exports:'/test-2/exports'}},session,{
    browserTransport:new ExternalTransport(),packageCopy:{file:join(directory,'package-copy.json'),root,storage},
    personTouched:async since=>{const at=touches(later);return at===undefined?undefined:at>=since;},
  });
  const client=new AgentClient({name:'switch-untouched',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const prepare=async args=>JSON.parse((await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',...args}})).content[0].text);
    const opened=uploaded?JSON.parse((await bridge.prepareLocalPackage({intent:'open_package',operation_id:'read-it'},{artifactID:'package',uploadGrantID:'grant'},
      {signal:new AbortController().signal})).content[0].text):await prepare({package_path:renamed,operation_id:'read-it'});
    assert.equal(opened.prepared,true,JSON.stringify(opened));
    later=true;
    if(step)await client.callTool({name:step[0],arguments:step[1]}).catch(()=>{});
    if(again)assert.equal((await prepare({package_path:renamed,operation_id:'read-again'})).prepared,true);
    if(recovery){
      const recover=async args=>(await client.callTool({name:'dock_browser_recovery',arguments:{operation_id:'stuck-read',...args}})).structuredContent;
      f.recoverable='stuck-read';t.after(()=>{delete f.recoverable;});
      assert.equal((await recover({action:'start'})).phase,'browser');
      assert.equal((await recover({action:'stop',reason:'done'})).phase,'stopped');
    }
    const copy=await prepare({package_path:renamed,operation_id:'edit-it',copy_for_edit:true});
    if(!closes){
      assert.deepEqual([copy.status,copy.code,copy.effect_possible],['NOT_APPLIED','PREVIOUS_PACKAGE_UNSAVED',false]);
      // The refusal sends the agent to Save only for a package it may save.
      if(uploaded)assert.match(copy.message,/save_checkpoint/);else assert.doesNotMatch(copy.message,/save_checkpoint/);
      if(says)assert.match(copy.message,says);
      assert.match(copy.message,/ask the user/);
      assert.deepEqual(closed,[]);
      assert.deepEqual([...files.keys()],[renamed,next]);
      return;
    }
    assert.equal(copy.prepared,true,JSON.stringify(copy));
    const {path:previous,discarded,instruction}=copy.workspace.previous_package;
    assert.deepEqual([previous,discarded],[renamed,true]);
    assert.match(instruction,/without saving/);
    const switches=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.equal(switches.find(event=>event.phase==='package_switch_close').discarded,true);
    assert.deepEqual(closed,[[renamed,true]]);
    assert.equal(files.get(renamed),'renamed');
    // The agent's own copy can hold unsaved steps and can be saved: it is never closed this way.
    const journal=join(directory,'package-copy.json'),state=JSON.parse(await readFile(journal,'utf8'));
    await writeFile(journal,JSON.stringify({...state,versions:{[next]:{named:true,original:renamed}}}));
    const refused=await prepare({package_path:next,operation_id:'another'});
    assert.equal(refused.code,'PREVIOUS_PACKAGE_UNSAVED',JSON.stringify(refused));
    assert.deepEqual(closed,[[renamed,true]]);
  }finally{await client.close();await bridge.close();}
});

// Finding 103: Loginom ended the session of the window, so its unsaved scheme and every reference to it are gone.
for(const [label,{file='/test-2/packages/Отчёт.lgp',touched=false,save,window='replaced',says,alive}] of [
  ['a saved package',{says:/^This is the last saved file of this work\. All earlier document_id/}],
  ['a draft that was never saved',{file:null,says:/^This work was never saved, so its draft is gone/}],
  ['a save under way',{save:'/test-2/packages/Новый.lgp',says:/^The save to this file was under way .* read its scheme first.* If the file does not exist, open \/test-2\/packages\/Отчёт\.lgp\./}],
  ['a window the person works in',{touched:true,window:'kept',says:/^The user may be working in the Loginom window, so it stays open/}],
  ['a window the person signed in to again',{alive:true,window:'kept',says:/^This is the last saved file/}],
  ['a window nobody can answer for',{touched:null,window:'kept',says:/^The user may be working in the Loginom window/}],
])test('a lost session names the file to open: '+label,async t=>{
  f.lost=save!==undefined;f.sessionLost=undefined;let person=touched;
  const directory=await mkdtemp(join(tmpdir(),'lost-session-'));
  t.after(async()=>{delete f.sessionLost;delete f.signedInAgain;f.lost=false;await rm(directory,{recursive:true,force:true});});
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,loginomUrl:'http://loginom.invalid/app',
    storageDirectories:{inputs:'/test-2/inputs',packages:'/test-2/packages',exports:'/test-2/exports'}},session,
    {browserTransport:new ExternalTransport(),personTouched:async()=>person});
  const client=new AgentClient({name:'lost-session',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const call=async(name,args)=>JSON.parse((await client.callTool({name,arguments:args})).content[0].text);
    const open=operation_id=>call('dock_prepare',file?{intent:'open_package',package_path:file,operation_id}:{intent:'new_draft',operation_id});
    const opened=await open('open-it');assert.equal(opened.prepared,true,JSON.stringify(opened));
    if(save)await call('dock_action_run',{action_key:'package.save_checkpoint',parameters:{path:save,conflict_policy:'fail'},operation_id:'cut-save'});
    assert.equal(await runtimeOptions.provenLoss(),false);assert.equal(bridge.workspaceLost(),false);
    f.sessionLost=alive?'signed_in_again':'signed_out';f.signedInAgain=alive;
    let next;
    // Without an operation of its own the loss is met by the next preparation, which opens nothing in the dead window.
    if(label==='a saved package'){
      const refused=await open('open-again');assert.deepEqual([refused.code,refused.prepared,refused.effect_possible],['LOGINOM_SESSION_LOST',false,false]);next=refused.next_step;
    }else{assert.equal(await runtimeOptions.provenLoss(),true);next=await runtimeOptions.closeLostWorkspace({operationId:save&&'cut-save',since:Date.now()});}
    assert.deepEqual([next.tool,next.arguments],['dock_prepare',save||file?{intent:'open_package',package_path:save??file}:{intent:'new_draft'}]);
    assert.match(next.instruction,says);assert.match(next.instruction,/tell the user which file you opened/);
    assert.equal(bridge.workspaceLost(),window==='replaced');
    if(alive){
      // The live session stays, and the work goes on in the same window.
      const again=await open('go-on');assert.equal(again.prepared,true,JSON.stringify(again));assert.equal(bridge.workspaceLost(),false);return;
    }
    if(window==='kept'){
      // The person has finished: the same file is named, and now the window can go.
      person=false;const again=await open('later');assert.deepEqual([again.code,again.next_step.arguments],['LOGINOM_SESSION_LOST',next.arguments]);
      assert.match(again.next_step.instruction,/^This is the last saved file/);assert.equal(bridge.workspaceLost(),true);
    }
    const {document_id,workflow_ref}=opened.workspace;
    const old=await call('dock_workspace_observe',{scope:'graph'});assert.notEqual(old.status,'SUCCEEDED',JSON.stringify(old));
    assert.equal(session.metadata.workspacePreparation,undefined);assert.ok(document_id&&workflow_ref);
  }finally{await client.close();await bridge.close();}
});

// Live 24.12: the refusal used to drop readiness, so the advised Save was refused too, and the repeated
// preparation then opened a second package beside the unsaved one.
test('a switch refused for unsaved changes keeps the package prepared until its Save',async t=>{
  f.stateReads=1;f.modified=false;f.lost=false;f.saveCalls=0;f.switches=[];f.switchModified=true;
  const directory=await mkdtemp(join(tmpdir(),'switch-unsaved-'));
  t.after(async()=>{delete f.switches;delete f.switchModified;await rm(directory,{recursive:true,force:true});});
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null},session,{browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'switch-unsaved',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const prepare=arguments_=>client.callTool({name:'dock_prepare',arguments:arguments_});
    await prepare({});
    const next={intent:'open_package',package_path:'/test-2/packages/Next.lgp',operation_id:'next'};
    for(const request of [next,{intent:'new_draft',operation_id:'another-draft'}]){
      const refused=await prepare(request),reply=JSON.parse(refused.content[0].text);
      assert.equal(refused.isError,true);
      assert.deepEqual([reply.status,reply.code,reply.effect_possible],['NOT_APPLIED','PREVIOUS_PACKAGE_UNSAVED',false]);
      assert.match(reply.message,/Save them with dock_action_run package\.save_checkpoint/);
      assert.equal(session.metadata.workspaceReady,true);
    }
    const saved=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',
      parameters:{path,conflict_policy:'replace'},operation_id:'advised-save'}});
    assert.equal(JSON.parse(saved.content[0].text).status,'SUCCEEDED',JSON.stringify(saved));
    f.switchModified=false;
    const opened=JSON.parse((await prepare(next)).content[0].text);
    assert.equal(opened.prepared,true,JSON.stringify(opened));
    assert.equal(opened.workspace.previous_package.status,'closed');
    assert.deepEqual(f.switches,[['UNSAVED_CHANGES',false],['UNSAVED_CHANGES',false],['WOULD_CLOSE',false],[null,true]]);
  }finally{await client.close();await bridge.close();}
});

// Live 26.12: a model that sends no operation_id built a scenario, saved it and was asked to improve it. Every preparation
// went under one default ID, so the page refused the copy for good, and the person could not go on.
test('preparations without an operation_id open one package after another, and a repeated one is the same',async t=>{
  f.stateReads=1;f.modified=false;f.lost=false;f.saveCalls=0;f.switches=[];f.receipts=new Map();
  const root='/test-2/packages',other=root+'/Other.lgp',files=new Map([[path,'saved'],[other,'other']]);
  f.copy={files,opened:[],active:null,opening:null};
  const directory=await mkdtemp(join(tmpdir(),'prepare-unnamed-'));
  t.after(async()=>{delete f.copy;delete f.switches;delete f.receipts;await rm(directory,{recursive:true,force:true});});
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const storage={digest:async file=>files.get(file)??null,ensureDirectory:async()=>{},busy:async()=>false,workspace:async()=>null,
    names:async folder=>[...files.keys()].filter(file=>file.startsWith(folder+'/')).map(file=>file.slice(folder.length+1)),
    copy:async(source,destination)=>{files.set(destination,files.get(source));},verifiedVersion:async()=>null};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',storageDirectories:{inputs:'/test-2/inputs',packages:root,exports:'/test-2/exports'}},session,{
    browserTransport:new ExternalTransport(),packageCopy:{file:join(directory,'package-copy.json'),root,storage}});
  const client=new AgentClient({name:'prepare-unnamed',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const prepare=async args=>{
      const {isError,content}=await client.callTool({name:'dock_prepare',arguments:args});
      assert.equal(isError,undefined,content[0].text);
      const reply=JSON.parse(content[0].text);
      assert.equal(reply.prepared,true,JSON.stringify(reply.workspace));
      return reply.workspace;
    };
    const draft=await prepare({intent:'new_draft'});
    assert.equal((await prepare({intent:'new_draft'})).operation_id,draft.operation_id);
    f.copy.active=path;
    const saved=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',
      parameters:{path,conflict_policy:'fail'},operation_id:'save-draft'}});
    assert.equal(JSON.parse(saved.content[0].text).status,'SUCCEEDED',JSON.stringify(saved));

    // As after a Save that reopened the package: the last preparation has a name of its own.
    await prepare({intent:'existing_workflow',operation_id:'named',workflow_ref:{document_id:draft.document_id,...draft.workflow_ref}});

    const copyRequest={intent:'open_package',package_path:path,copy_for_edit:true};
    const copy=await prepare(copyRequest);
    assert.notEqual(copy.package_ref.path,path);
    assert.notEqual(copy.operation_id,draft.operation_id);
    // The same request again, and the copy by its own path, are the preparation that is there already.
    assert.equal((await prepare(copyRequest)).operation_id,copy.operation_id);
    assert.equal((await prepare({intent:'open_package',package_path:copy.package_ref.path})).operation_id,copy.operation_id);
    const {document_id,workflow_ref}=copy;
    const inside=await prepare({intent:'existing_workflow',workflow_ref:{document_id,...workflow_ref}});
    assert.notEqual(inside.operation_id,copy.operation_id);
    assert.equal(f.receipts.size,4);
  }finally{await client.close();await bridge.close();}
});

for (const actionKey of ['package.save_as','package.save_checkpoint'])
test(`full diagnostics mask encoded captions for ${actionKey}`,async t=>{
  const secret='fixture-save-diagnostic-value-2604';
  const graph=token=>{
    const node='@caption-guid:'+encodeURIComponent(`https://example.invalid/data?token=${token}&view=table`);
    return {nodes:[node,'Sink'],ports:[{node_label:node,tids:[node+';Output_Data[0]']}],
      links:[node+'|Output_Data[0]|Sink|Input_Data[0]']};
  };
  const directory=await mkdtemp(join(tmpdir(),'save-diagnostics-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const stateDir=process.env.LOGINOM_TEST_SAVE_DIAGNOSTICS_DIR??directory;
  const resources=await createBundledSkillFixture(t);
  f.catalog=await createActionCatalogFixture(target);
  f.stateReads=1;f.modified=false;f.lost=false;f.savedGraph=graph(secret);
  t.after(()=>{delete f.savedGraph;});
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null,browserRecovery:true},session,
  {browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'save-diagnostics',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const prepared=await client.callTool({name:'dock_prepare',arguments:{}});
    assert.notEqual(prepared.isError,true);
    const operationId=actionKey+'-diagnostics';
    const saved=await client.callTool({name:'dock_action_run',arguments:{action_key:actionKey,
      parameters:{path,conflict_policy:'replace'},operation_id:operationId}});
    assert.notEqual(saved.isError,true);
    const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:operationId}});
    assert.notEqual(inspected.isError,true);
    const scope=createHash('sha256').update('dock:own-session').digest('hex');
    const journal=(await readFile(join(stateDir,'diagnostics',scope,'events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    const entries=journal.filter(e=>e.event==='tool.full_result'&&e.result?.operation_id===operationId);
    assert.deepEqual(entries.map(e=>e.tool_name),['dock_action_run','dock_operation_inspect']);
    assert.equal(JSON.stringify(entries).includes(secret),false,'encoded token leaked into full diagnostics');
    for (const receipt of [entries[0].result,entries[1].result.output.outcome]) {
      assert.equal(receipt.status,'SUCCEEDED');
      assert.equal(receipt.action_key,actionKey);
      assert.equal(receipt.output.package_ref.path,path);
      assert.deepEqual(receipt.trace.map(e=>e.graph),[graph('%5Bredacted%5D'),graph('%5Bredacted%5D')]);
    }
    assert.deepEqual(f.saved.trace.map(e=>e.graph),[graph(secret),graph(secret)]);
  }finally{await client.close();await bridge.close();}
});

test('abandoning a Save As graph mismatch masks its original receipt in MCP and diagnostics',async t=>{
  const syntheticValue='fixture-save-abandon-caption-2604';
  const caption='https://example.invalid/data?token='+syntheticValue+'&view=table';
  const packagePath='/user/data/packages/caption-abandon.lgp';
  const page=linkPage();
  page.addNode(caption,256,256,['Output_Data-0']);
  const diagram=page.model.FDiagram;
  const node={FGuid:'caption-guid',FIconCls:'source',FCell:{}};
  node.FLabel={FRawValue:caption,parent:node,FCell:{parent:node.FCell}};
  diagram.FNodes={FCollection:[node]};
  diagram.FmxGraph.view.getState=()=>({shape:{node:diagram.FmxGraph.container.children
    .find(element=>element.tid===page.prefix+';Graph;'+caption)}});
  page.onReopen=()=>page.edges.push('Источник|Output_Data-0|Приёмник|Input_Data-0');
  let writes=0;
  const save=page.save.bind(page);
  page.save=()=>{writes++;save();};
  f.recoveryPage=page;
  t.after(()=>{delete f.recoveryPage;});
  const directory=await mkdtemp(join(tmpdir(),'abandoned-save-diagnostics-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const stateDir=process.env.LOGINOM_TEST_SAVE_DIAGNOSTICS_DIR??directory;
  const resources=await createBundledSkillFixture(t);
  f.catalog=await createActionCatalogFixture({...target,loginom_build:build});
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir,
    loginomUrl:'https://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null,browserRecovery:true},session,
  {browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'abandoned-save',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const call=async(name,args)=>{
      const reply=await client.callTool({name,arguments:args});
      assert.notEqual(reply.isError,true,JSON.stringify(reply));
      return {reply,result:JSON.parse(reply.content[0].text)};
    };
    await call('dock_prepare',{});
    const operationId='caption-save-abandoned';
    const {result:saved}=await call('dock_action_run',{action_key:'package.save_as',operation_id:operationId,
      parameters:{path:packagePath,conflict_policy:'fail'}});
    assert.equal(saved.status,'AMBIGUOUS',JSON.stringify(saved));
    assert.equal(saved.output.graph_matches,false);
    assert.ok(page.storage.has(packagePath));
    const {result:inspected}=await call('dock_operation_inspect',{operation_id:operationId});
    assert.equal(inspected.output.state,'pending');
    assert.equal(inspected.output.outcome.error.code,'RECONCILIATION_FAILED');
    const {result:observed}=await call('dock_workspace_observe',{scope:'graph'});
    assert.ok(observed.output.observation_id);
    const {reply,result:recovered}=await call('dock_operation_recover',{operation_id:operationId,
      recovery_operation_id:'abandon-caption-save',strategy:'abandon_operation',observation_id:observed.output.observation_id});
    assert.equal(recovered.status,'SUCCEEDED');
    assert.equal(recovered.output.resolution,'abandoned_after_observation');
    assert.equal(recovered.output.goal_verified,false);
    assert.equal(recovered.output.original_outcome.action_key,'package.save_as');
    assert.equal(recovered.output.original_outcome.status,'AMBIGUOUS');
    assert.equal(recovered.output.original_outcome.effect_possible,true);
    assert.equal(writes,1);
    const scope=createHash('sha256').update('dock:own-session').digest('hex');
    const journal=(await readFile(join(stateDir,'diagnostics',scope,'events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    const entry=journal.find(e=>e.event==='tool.full_result'&&e.tool_name==='dock_operation_recover'&&e.result?.operation_id===operationId);
    assert.ok(entry,'full recovery receipt is missing');
    const receipt=entry.result.output.original_outcome;
    for(const graph of [receipt.output.expected_graph,receipt.output.actual_graph])
      assert.ok(graph?.nodes.length,'diagnostics must retain both mismatch graphs');
    await t.test('MCP returns the outcome without encoded graph evidence',()=>{
      assert.equal(JSON.stringify(reply).includes(syntheticValue),false,'encoded token leaked into the MCP reply');
      assert.equal(recovered.output.original_outcome.trace,undefined);
      assert.equal(recovered.output.original_outcome.output.expected_graph,undefined);
      assert.equal(recovered.output.original_outcome.output.actual_graph,undefined);
    });
    await t.test('full diagnostics retain the graphs with masked captions',()=>{
      assert.equal(JSON.stringify(entry).includes(syntheticValue),false,'encoded token leaked into full diagnostics');
      const key='@caption-guid:'+encodeURIComponent('https://example.invalid/data?token=%5Bredacted%5D&view=table');
      for(const graph of [receipt.output.expected_graph,receipt.output.actual_graph]){
        assert.ok(graph.nodes.includes(key));
        assert.deepEqual(graph.ports.find(port=>port.node_label===key)?.tids,[key+';Output_Data[0]']);
      }
      assert.ok(receipt.trace.find(event=>event.event==='reopened_package_observed')?.graph.nodes.includes(key));
    });
  }finally{await client.close();await bridge.close();}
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
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page]}),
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
    delete f.afterSave;f.cleanups=[];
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
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page]}),evaluate:async()=>({...observed}),async bringToFront(){}};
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
    delete f.afterSave;f.cleanups=[];
    await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});
  }
});

for (const reopen of ['verified','unverified','different tab','replaced again','dirty','already clean']) {
  const alreadyClean=reopen==='already clean';
  test(alreadyClean?'Save keeps the window open if no write was confirmed':'closing Save with a '+reopen+' same-path reopen',async t=>{
    Object.assign(f,{stateReads:1,modified:false,lost:false,reopened:true,verifiedReopen:reopen!=='unverified',
      boundWorkflow:reopen==='different tab'?{...reopenedWorkflow,tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-3',
        prefix:'MF;TF-3',navigation_path:[{tid:'MF;TF-3',label:'Workflow'}]}:undefined,cleanups:[]});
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
    const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page]}),evaluate:async()=>({...observed})};
    f.afterSave=()=>Object.assign(observed,{packageId:2,modified:reopen==='dirty'});
    if(reopen==='replaced again')f.onSavedState=()=>{observed.packageId=3;};
    try{
      const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
      await bridge.server.connect(serverTransport);await client.connect(clientTransport);
      await client.callTool({name:'dock_prepare',arguments:{}});
      const {targetId}=await bridge.packageState(page,false,true);
      assert.ok(targetId);
      if(alreadyClean)observed.modified=false;
      const result=await bridge.packageAction(page,{decision:'save',path,close:true,targetId});
      if(alreadyClean){
        assert.deepEqual(result,{status:'clean'});
        assert.deepEqual(f.cleanups,[]);
        return;
      }
      const verified=reopen==='verified';
      assert.equal(result.lastSave?.path,path);
      assert.equal(result.status,verified?'closed':'blocked',JSON.stringify(result));
      assert.deepEqual(f.cleanups.map(({packageIdentity,tabTid})=>({packageIdentity,tabTid})),
        verified?[{packageIdentity:2,tabTid:reopenedWorkflow.tab_tid}]:[]);
    }finally{
      delete f.afterSave;f.cleanups=[];delete f.verifiedReopen;delete f.boundWorkflow;delete f.onSavedState;f.reopened=false;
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
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page]}),evaluate:async()=>({...observed})};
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

// A quit Save is the user's decision for one exact package. Shutdown cleanup
// closes that package even when this runtime saved other paths before, and
// the decision expires after a later Save or another prepared document.
for(const scenario of ['no earlier save','earlier checkpoint at another path','earlier Save As to another path',
  'later Save after a cancelled quit','another document after a cancelled quit'])
test('shutdown after a quit Save closes the package the user saved: '+scenario,async t=>{
  Object.assign(f,{stateReads:1,modified:false,lost:false,reopened:false,saveCalls:0,cleanups:[]});
  const directory=await mkdtemp(join(tmpdir(),'quit-save-cleanup-'));
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null},session,{browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'quit-save-cleanup',version:'1'});
  const observed={open:true,path,modified:true,packageId:1,packageCount:1};
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page]}),
    evaluate:async()=>observed,bringToFront:async()=>{}};
  const otherPath='/test-2/packages/earlier.lgp';
  const modelSave=(action_key,operation_id)=>client.callTool({name:'dock_action_run',
    arguments:{action_key,parameters:{path:otherPath,...(action_key==='package.save_checkpoint'&&{conflict_policy:'replace'})},operation_id}});
  try{
    const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
    await bridge.server.connect(serverTransport);await client.connect(clientTransport);
    await client.callTool({name:'dock_prepare',arguments:{}});
    if(scenario==='earlier checkpoint at another path'||scenario==='another document after a cancelled quit')
      assert.notEqual((await modelSave('package.save_checkpoint','earlier-save')).isError,true);
    if(scenario==='earlier Save As to another path')assert.notEqual((await modelSave('package.save_as','earlier-save')).isError,true);
    const targetId=(await bridge.packageState(page,false,true)).targetId;
    const saved=await bridge.packageAction(page,{decision:'save',path,close:false,targetId});
    assert.equal(saved.status,'saved',JSON.stringify(saved));
    if(scenario==='later Save after a cancelled quit')assert.notEqual((await modelSave('package.save_checkpoint','later-save')).isError,true);
    if(scenario==='another document after a cancelled quit')session.metadata.workspacePreparation.state.document_id='other-doc';
    const result=await bridge.close({inputLocked:true});
    if(scenario.endsWith('cancelled quit')){
      // Two saved paths remain ambiguous for an ordinary shutdown.
      assert.deepEqual(f.cleanups,[]);
      assert.equal(result.package_cleanup,undefined);
      return;
    }
    assert.equal(f.cleanups.length,1);
    assert.equal(f.cleanups[0].packagePath,path);
    assert.equal(f.cleanups[0].inputLocked,true);
    assert.equal(result.package_cleanup.status,'SUCCEEDED');
    assert.equal(result.package_cleanup.save_operation_id,saved._meta.loginom.operationId);
    assert.deepEqual(JSON.parse(await readFile(join(directory,'package-cleanup.json'),'utf8')),result.package_cleanup);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

// Close speaks for the whole managed Chromium: the Host closes the Runtime
// after it, so another tab must keep both, whenever that tab appeared.
for(const [when,retry] of [
  ['no other tab'],['another tab before the question'],['another tab during the question'],['another tab during Close'],
  ['another tab during Close','save'],['another tab during Close','discard'],['another tab during Close','quit'],
])
test('Discard closes the Runtime only when its window is the only tab: '+when+(retry==='quit'?' then quit while logged out':retry?' then '+retry+' another package':''),async t=>{
  Object.assign(f,{stateReads:1,modified:false,lost:false,reopened:false,saveCalls:0,cleanups:[],onCleanup:undefined});
  const directory=await mkdtemp(join(tmpdir(),'quit-discard-tabs-'));
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null},session,{browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'quit-discard-tabs',version:'1'});
  let observed={open:true,path,modified:true,packageId:1,packageCount:1};
  let signedOut=false;
  const tabs=[];
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page,...tabs]}),
    evaluate:async(_read,{confirmedLogout}={})=>signedOut&&!confirmedLogout?null:observed,bringToFront:async()=>{}};
  try{
    const [serverTransport,clientTransport]=InMemoryTransport.createLinkedPair();
    await bridge.server.connect(serverTransport);await client.connect(clientTransport);
    await client.callTool({name:'dock_prepare',arguments:{}});
    const targetId=(await bridge.packageState(page,false,true)).targetId;
    assert.ok(targetId);
    if(when==='another tab before the question'){
      tabs.push({});
      assert.equal(await bridge.packageState(page,false,true),null);
    }
    if(when==='another tab during the question')tabs.push({});
    if(when==='another tab during Close')f.onCleanup=()=>{
      observed={open:false,path:null,modified:null,packageCount:0};
      signedOut=retry==='quit';
      tabs.push({});
    };
    const result=await bridge.packageAction(page,{decision:'discard',path,close:true,targetId});
    assert.equal(result.status,when==='no other tab'?'closed':'blocked');
    assert.equal(f.cleanups.length,['no other tab','another tab during Close'].includes(when)?1:0);
    if(!retry)return;

    assert.equal(await bridge.packageState(page,false,true),null);
    tabs.pop();
    f.onCleanup=undefined;
    if(retry==='quit'){
      const anotherPage={...page,context:()=>({pages:()=>[anotherPage]})};
      assert.equal(await bridge.packageState(anotherPage,false,true),null);
      assert.deepEqual(await bridge.packageState(page,false,true),{open:false,path:null,modified:null,targetId:null});
      const shutdown=await bridge.close({inputLocked:true});
      assert.equal(shutdown.package_cleanup?.package_path,path);
      assert.equal(shutdown.package_cleanup?.logged_out,true);
      assert.equal(f.cleanups.length,1);
      return;
    }
    const replacementPath='/test-2/packages/replacement.lgp';
    const prepared=await client.callTool({name:'dock_prepare',
      arguments:{intent:'open_package',package_path:replacementPath,operation_id:'prepare-replacement'}});
    assert.equal(JSON.parse(prepared.content[0].text).prepared,true);
    observed={open:true,path:replacementPath,modified:true,packageId:2,packageCount:1};
    const inventory=await bridge.packageState(page,false,true);
    assert.equal(inventory.modified,true);
    assert.ok(inventory.targetId);
    assert.notEqual(inventory.targetId,targetId);
    const retried=await bridge.packageAction(page,{decision:retry,path:replacementPath,close:retry==='discard',targetId:inventory.targetId});
    assert.equal(retried.status,retry==='save'?'saved':'closed');
    assert.equal(f.saveCalls,retry==='save'?1:0);
    const shutdown=await bridge.close({inputLocked:true});
    assert.equal(shutdown.package_cleanup?.package_path,replacementPath);
    assert.deepEqual(f.cleanups.map(cleanup=>cleanup.packagePath),[path,replacementPath]);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

// An unprepared conversation has no package of its own, but its window can
// still hold one the user opened by hand.
test('Close of an unprepared conversation keeps a window that still holds a package',async t=>{
  Object.assign(f,{stateReads:1,modified:false,lost:false,reopened:false,saveCalls:0,cleanups:[],onCleanup:undefined});
  const directory=await mkdtemp(join(tmpdir(),'unprepared-close-'));
  const resources=await createBundledSkillFixture(t);f.catalog=await createActionCatalogFixture(target);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,actionManifestSha256:f.catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null},session,{browserTransport:new ExternalTransport()});
  // The page reports nothing for an unprepared window that holds a package.
  let observed=null;
  const tabs=[];
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page,...tabs]}),
    evaluate:async()=>observed,bringToFront:async()=>{}};
  const close=()=>bridge.packageAction(page,{decision:'clean',path:null,close:true});
  try{
    assert.deepEqual(await close(),{status:'blocked'});
    observed={open:false,path:null,modified:null,packageCount:0};
    tabs.push({});
    assert.deepEqual(await close(),{status:'blocked'});
    tabs.pop();
    assert.deepEqual(await close(),{status:'closed'});
    assert.equal(f.cleanups.length,0);
  }finally{await bridge.close();await rm(directory,{recursive:true,force:true});}
});

const comparisonNotices = reply => reply.content.filter(block => block.text?.includes('dock_saved_package_comparison'))
  .map(block => JSON.parse(block.text));
const comparisonRecords = async audit => (await readFile(audit, 'utf8')).trim().split('\n').map(line => JSON.parse(line))
  .filter(row => row.phase === 'saved_package_comparison');

for (const releaseAt of [449_999, 450_000, 'storage error']) {
  const failsOnce = releaseAt === 'storage error';
  test(`confirmed Save and inspection survive copy review interrupted at ${releaseAt}`, {timeout: 6000}, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'save-review-deadline-'));
    const original = '/test-2/packages/Plan.lgp';
    const draft = '/test-2/packages/Копии агента/Plan.lgp';
    const file = join(directory, 'package-copy.json');
    const readStarted = Promise.withResolvers();
    const releaseRead = Promise.withResolvers();
    const reads = [];
    const reviews = [];
    let submissions = 0;
    f.lost = false;
    f.stateReads = 1;
    f.copy = {opened: [], submitSave() { submissions++; t.mock.timers.tick(350_000); }};
    t.after(async () => { delete f.copy; await rm(directory, {recursive:true, force:true}); });
    const resources = await createBundledSkillFixture(t);
    f.catalog = await createActionCatalogFixture(target);
    await writeFile(file, JSON.stringify({copy: {original, path: draft, baseline: 'original-hash'}, versions: {}, backups: {}}));
    const storage = {
      async read(candidate) {
        reads.push(candidate);
        if (candidate === original) {
          readStarted.resolve();
          await releaseRead.promise;
          if (failsOnce && reads.length === 1) throw Error('FileStorage read failed');
          return {hash: 'original-hash', data: 'b3JpZ2luYWw='};
        }
        return {hash: 'draft-hash', data: 'ZHJhZnQ='};
      },
      workspace: async () => ({modified: false}),
    };
    const session = {directory, metadata:{client:'test', sessionId:'own-session', clientRevision:'a'.repeat(64)}, async save(){},
      artifactStore:{list:()=>[], async releaseUploads(){}}};
    const bridge = await createBridge({resources:resources.resources, actionManifestUri:f.catalog.manifestUri,
      actionManifestSha256:f.catalog.manifestSha256, mode:'executor-replay', resultProfile:'user-v1', apiKey:'test-only',
      endpoint:'https://dock.invalid/mcp', stateDir:directory, loginomUrl:'http://loginom.invalid/app',
      storageDirectories:{inputs:'/test-2/inputs', packages:'/test-2/packages', exports:'/test-2/exports'}}, session, {
      browserTransport:new ExternalTransport(), packageCopy:{file, root:'/test-2/packages', storage},
      presentCopyReview: value => reviews.push(value),
    });
    const client = new AgentClient({name:'save-review-deadline', version:'1'});
    const call = (name, args) => client.callTool({name, arguments:args}, undefined, {timeout:runtimeCallTimeout(name, args)});
    try {
      const [a,b] = InMemoryTransport.createLinkedPair();
      await bridge.server.connect(b);
      await client.connect(a);
      const prepared = await call('dock_prepare', {intent:'open_package', package_path:draft, operation_id:'prepare-copy'});
      assert.equal(JSON.parse(prepared.content[0].text).workspace?.status, 'READY', JSON.stringify(prepared));
      t.mock.timers.enable({apis:['Date','setTimeout'], now:0});
      const operation_id = 'review-deadline-save';
      let saveResult;
      const save = call('dock_action_run', {action_key:'package.save_checkpoint', operation_id,
        parameters:{path:draft, conflict_policy:'replace'}}).then(reply => saveResult = {reply}, error => saveResult = {error});
      await Promise.race([readStarted.promise, save]);
      let concurrentInspection;
      const inspect = call('dock_operation_inspect', {operation_id}).then(reply => concurrentInspection = reply, () => undefined);
      await new Promise(setImmediate);
      const inspectionBeforeRelease = concurrentInspection;
      assert.equal(await bridge.inspectReviewingSave('another-save'), undefined);
      assert.deepEqual(await bridge.inspectReviewingSave(operation_id), inspectionBeforeRelease);

      if (failsOnce) releaseRead.resolve();
      else t.mock.timers.tick(449_999 - Date.now());
      await new Promise(setImmediate);
      const saveBeforeRelease = saveResult;
      if (releaseAt === 450_000) t.mock.timers.tick(1);
      releaseRead.resolve();
      const {reply, error} = await save;
      assert.equal(error?.message, undefined);
      const receipt = JSON.parse(reply.content[0].text);
      assert.equal(receipt.status, 'SUCCEEDED');
      assert.equal(receipt.phase, 'verified');
      assert.equal(receipt.operation_id, operation_id);
      assert.ok(inspectionBeforeRelease, 'inspect must reply while FileStorage is still reading');
      if (!failsOnce) assert.ok(saveBeforeRelease?.reply, 'Save must reply while FileStorage is still reading');
      const initial = JSON.parse(inspectionBeforeRelease.content[0].text).output;
      assert.equal(initial.state, 'resolved');
      assert.equal(initial.outcome.operation_id, operation_id);
      assert.equal(initial.outcome.status, 'SUCCEEDED');
      assert.equal(reply._meta?.loginomCopyReviewDeferred, true);
      assert.equal(await bridge.inspectReviewingSave(operation_id), undefined);
      const [notice] = comparisonNotices(reply);
      assert.equal(notice.reason, failsOnce ? 'comparison_failed' : 'deadline');
      assert.equal(notice.next_step.tool, 'dock_operation_inspect');
      assert.deepEqual(notice.next_step.arguments, {operation_id});
      await inspect;
      assert.deepEqual(reads, [original]);
      assert.deepEqual(reviews, []);

      const retried = await call(notice.next_step.tool, notice.next_step.arguments);
      const inspected = JSON.parse(retried.content[0].text).output;
      assert.equal(inspected.state, 'resolved');
      assert.equal(inspected.cleanup_confirmed, true);
      assert.deepEqual(inspected.outcome, initial.outcome);
      assert.equal(retried._meta?.loginomCopyReviewDeferred, undefined);
      assert.deepEqual(reads, [original, original, draft]);
      assert.equal(reviews.length, 1);
      assert.equal(reviews[0].copyPath, draft);
      assert.equal(submissions, 1);
      await bridge.close();
      assert.deepEqual((await comparisonRecords(join(directory, 'execution-events.jsonl'))).map(({status, reason}) => ({status, reason})),
        [{status: 'deferred', reason: notice.reason}, {status: 'delivered', reason: undefined}]);
    } finally {
      releaseRead.resolve();
      await client.close();
      await bridge.close();
    }
  });
}

// Runs one test in the opened agent copy. `files` is what Loginom answers; a test changes it between the calls.
async function withAgentCopy(t, run) {
  const directory = await mkdtemp(join(tmpdir(), 'save-review-reason-'));
  const original = '/test-2/packages/Plan.lgp';
  const draft = '/test-2/packages/Копии агента/Plan.lgp';
  const file = join(directory, 'package-copy.json');
  const audit = join(directory, 'execution-events.jsonl');
  const reviews = [];
  const files = {original: 'original-hash', copy: 'draft-hash', modified: false, kept: []};
  const record = change => writeFileSync(file, JSON.stringify({versions: {}, backups: {}, ...change,
    copy: change?.copy === null ? undefined : {original, path: draft, baseline: 'original-hash', ...change?.copy}}));
  f.lost = false;
  f.stateReads = 1;
  f.copy = {opened: [], submitSave() {}};
  t.after(async () => { delete f.copy; await rm(directory, {recursive:true, force:true}); });
  const resources = await createBundledSkillFixture(t);
  f.catalog = await createActionCatalogFixture(target);
  record();
  const storage = {
    async read(path) {
      files.onRead?.();
      const hash = path === original ? files.original : files.copy;
      return hash && {hash, data: 'b3JpZ2luYWw='};
    },
    workspace: async () => ({modified: files.modified}),
    digest: async () => files.copy,
    names: async () => ['Plan.lgp'],
    busy: async () => false,
  };
  const session = {directory, metadata:{client:'test', sessionId:'own-session', clientRevision:'a'.repeat(64)}, async save(){},
    artifactStore:{list:()=>[], async releaseUploads(){}}};
  const bridge = await createBridge({resources:resources.resources, actionManifestUri:f.catalog.manifestUri,
    actionManifestSha256:f.catalog.manifestSha256, mode:'executor-replay', resultProfile:'user-v1', apiKey:'test-only',
    endpoint:'https://dock.invalid/mcp', stateDir:directory, loginomUrl:'http://loginom.invalid/app',
    storageDirectories:{inputs:'/test-2/inputs', packages:'/test-2/packages', exports:'/test-2/exports'}}, session, {
    browserTransport:new ExternalTransport(), packageCopy:{file, root:'/test-2/packages', storage,
      keptResults: () => files.kept}, presentCopyReview: value => reviews.push(value),
  });
  const client = new AgentClient({name:'save-review-reason', version:'1'});
  const call = async (name, args, options) => {
    const reply = await client.callTool({name, arguments:args}, undefined, options);
    return {receipt: JSON.parse(reply.content[0].text), meta: reply._meta ?? {}, notices: comparisonNotices(reply),
      text: JSON.stringify(reply.content)};
  };
  try {
    const [a,b] = InMemoryTransport.createLinkedPair();
    await bridge.server.connect(b);
    await client.connect(a);
    await call('dock_prepare', {intent:'open_package', package_path:draft, operation_id:'prepare-copy'});
    await run({files, record, reviews, original, draft, audit, file, bridge, call, close: () => bridge.close(),
      save: (operation_id, options, parameters = {path:draft, conflict_policy:'replace'}) =>
        call('dock_action_run', {action_key:'package.save_checkpoint', operation_id, parameters}, options)});
  } finally {
    await client.close();
    await bridge.close();
  }
}

for (const [reason, arrange] of [
  ['original_changed', ({files}) => { files.original = 'changed-hash'; }],
  ['original_missing', ({files}) => { files.original = null; }],
  ['copy_missing', ({files}) => { files.copy = null; }],
  ['copy_unsaved', ({files}) => { files.modified = true; }],
  ['unchanged', ({files}) => { files.copy = 'original-hash'; }],
  ['too_large', ({files}) => { files.onRead = () => { throw new PackageCopyError('package_too_large'); }; }],
  // These two can only begin while Loginom is saving: before it, the Save itself is refused.
  ['busy', ({record}) => { f.copy.submitSave = () => record({pending: {action: 'save-version', paths: []}}); }],
  ['closed', ({record}) => { f.copy.submitSave = () => record({copy: {discarded: true}}); }],
])
test(`a confirmed Save says why its copy was not compared: ${reason}`, {timeout: 6000}, t => withAgentCopy(t, async copy => {
  arrange(copy);
  const {receipt, meta, notices: [notice, ...others]} = await copy.save('skipped-review');
  assert.equal(receipt.status, 'SUCCEEDED');
  assert.equal(meta.loginomCopyReviewSkipped, reason);
  assert.equal(meta.loginomCopyReviewDeferred, undefined);
  assert.deepEqual(others, []);
  assert.equal(notice.status, 'skipped');
  assert.equal(notice.reason, reason);
  // Only another Save helps an unsaved copy. For the rest it would change nothing, so the person hears the reason.
  if (reason === 'copy_unsaved') {
    assert.equal(notice.next_step.tool, 'dock_action_run');
    assert.deepEqual(notice.next_step.arguments,
      {action_key: 'package.save_checkpoint', parameters: {path: copy.draft, conflict_policy: 'replace'}});
    assert.match(notice.next_step.instruction, /NEW operation_id/);
  } else {
    assert.equal(notice.next_step, undefined);
    assert.match(notice.instruction, /not compared with the original: \w.*Do not repeat Save/);
    assert.doesNotMatch(notice.instruction, /undefined/);
  }
  assert.deepEqual(copy.reviews, []);
  await copy.close();
  const rows = await comparisonRecords(copy.audit);
  assert.deepEqual(rows.map(({operation_id, status, reason}) => ({operation_id, status, reason})),
    [{operation_id: 'skipped-review', status: 'skipped', reason}]);
  assert.doesNotMatch(JSON.stringify(rows), /Plan|-hash/);
}));

test('a confirmed Save says why its copy was not compared: control, nothing is in the way', {timeout: 6000}, t => withAgentCopy(t,
  async ({reviews, audit, close, save}) => {
    const {meta, notices} = await save('compared');
    assert.deepEqual([meta.loginomCopyReviewSkipped, meta.loginomCopyReviewDeferred, notices], [undefined, undefined, []]);
    assert.equal(reviews.length, 1);
    await close();
    assert.deepEqual((await comparisonRecords(audit)).map(row => row.status), ['delivered']);
  }));

// The save itself went through; only the window lost its binding to the new file. A new package is saved the same way.
for (const owned of [true, false])
test(owned ? 'a confirmed Save says why its copy was not compared: copy_not_open'
  : 'a new package saved without a bound window is no copy and gets no comparison label', {timeout: 6000}, t => withAgentCopy(t,
  async ({files, record, reviews, draft, audit, call, close, save}) => {
    const path = '/test-2/packages/Plan — правка агента.lgp';
    f.copy.files = new Map([[draft, 'first turn']]);
    f.copy.content = 'second turn';
    f.boundWorkflow = {...reopenedWorkflow, navigation_path: ['Server', 'Packages', 'Plan', 'Module', 'Workflow']
      .map((label, index) => ({tid: 'MF;TF-2;b.s_' + index, label}))};
    f.receipts = new Map();
    f.bindingLost = true;
    t.after(() => { delete f.boundWorkflow; delete f.receipts; delete f.bindingLost; });
    files.modified = true;
    f.copy.submitSave = () => { files.modified = false; };
    if (owned) files.kept.push(draft);
    else {
      record({copy: null});
      assert.equal((await call('dock_prepare', {intent: 'new_draft', operation_id: 'new-package'})).receipt.prepared, true);
    }
    const {receipt, meta, text, notices: [notice]} = await save('unbound-save', undefined, {path, conflict_policy: 'fail'});
    assert.equal(receipt.status, 'SUCCEEDED', JSON.stringify(receipt));
    assert.match(text, /unbound/);
    assert.equal(meta.loginomCopyReviewSkipped, owned ? 'copy_not_open' : undefined);
    if (!owned) {
      assert.equal(notice, undefined);
      await close();
      assert.deepEqual(await comparisonRecords(audit), []);
      return;
    }
    assert.equal(notice.reason, 'copy_not_open');
    assert.match(notice.next_step.instruction, /NEW operation_id/);
    // The advice leads to the comparison.
    f.bindingLost = false;
    assert.equal((await call(notice.next_step.tool, notice.next_step.arguments)).receipt.prepared, true);
    assert.deepEqual((await save('bound-save', undefined, {path, conflict_policy: 'replace'})).notices, []);
    assert.deepEqual(reviews.map(review => review.copyPath), [path]);
    await close();
    assert.deepEqual((await comparisonRecords(audit)).map(({status, reason}) => reason ?? status), ['copy_not_open', 'delivered']);
  }));

test('a copy whose first Save was not compared is reviewed at the person’s request, though it cannot be saved again', {timeout: 6000},
  t => withAgentCopy(t, async ({files, file, draft, bridge, save}) => {
    const reviewed = async () => JSON.parse(await readFile(file, 'utf8')).copy.review;
    const review = () => bridge.packageCopy('review', {path: draft, deadlineAt: Date.now() + 5_000}, new AbortController().signal);
    files.onRead = () => { throw Error('FileStorage read failed'); };
    assert.equal((await save('uncompared')).meta.loginomCopyReviewDeferred, true);
    delete files.onRead;
    // The next turn: the file is a result that the person has read about, and nothing has changed since.
    files.kept.push(draft);
    assert.equal((await save('once-more')).receipt.error?.code, 'RESULT_KEPT');
    assert.equal(await reviewed(), undefined);

    files.modified = true;
    assert.deepEqual(await review(), {skipped: 'copy_unsaved'});
    assert.equal(await reviewed(), undefined);
    files.modified = false;
    const {revision} = await review();
    assert.match(revision, /^[a-f0-9]{64}$/);
    assert.equal(await reviewed(), revision);
  }));

// The Save reply was lost. The executor then proves the Save by the unmodified package, without the events of the save flow.
test('a Save that only its inspection confirmed compares the copy too', {timeout: 6000}, t => withAgentCopy(t,
  async ({reviews, audit, call, close, save}) => {
    f.lost = true;
    assert.equal((await save('lost-reply')).receipt.status, 'AMBIGUOUS');
    f.lost = false;
    f.saved = {...f.saved, trace: [{event: 'save_result_observed'},
      {event: 'save_continuations_observed', continuations: [], reopened: false, native_identity_verified: true},
      {event: 'postcondition_verified', proof: 'save_receipt_and_unmodified_native_package'}]};
    const {notices} = await call('dock_operation_inspect', {operation_id: 'lost-reply'});
    assert.deepEqual(notices, []);
    assert.equal(reviews.length, 1);
    await close();
    assert.deepEqual((await comparisonRecords(audit)).map(row => row.status), ['delivered']);
  }));

test('inspecting a Save compares its copy once Loginom no longer calls it modified', {timeout: 6000}, t => withAgentCopy(t,
  async ({files, reviews, audit, call, close, save}) => {
    files.modified = true;
    assert.equal((await save('unsaved-copy')).meta.loginomCopyReviewSkipped, 'copy_unsaved');
    files.modified = false;
    const {meta, notices} = await call('dock_operation_inspect', {operation_id: 'unsaved-copy'});
    assert.equal(meta.loginomCopyReviewSkipped, undefined);
    assert.deepEqual(notices, []);
    assert.equal(reviews.length, 1);
    await close();
    assert.deepEqual((await comparisonRecords(audit)).map(row => row.status), ['skipped', 'delivered']);
  }));

test('a Save of unchanged files after an undo leaves the card it already has and reports nothing missing', {timeout: 6000}, t => withAgentCopy(t,
  async ({record, reviews, original, draft, audit, close, save}) => {
    const review = replacementFingerprint({originalPath: original, copyPath: draft, originalHash: 'original-hash',
      copyHash: 'draft-hash', reviewID: 'card'});
    record({copy: {reviewID: 'card', review}, versions: {'/test-2/packages/Plan — v2.lgp': {review, undone: true}}});
    const {meta, notices} = await save('same-files');
    assert.deepEqual([meta.loginomCopyReviewSkipped, meta.loginomCopyReviewDeferred, notices, reviews], [undefined, undefined, [], []]);
    await close();
    assert.deepEqual((await comparisonRecords(audit)).map(row => row.status), ['card_kept']);
  }));

test('a comparison stopped by the user is recorded as cancelled, not as late', {timeout: 6000}, t => withAgentCopy(t,
  async ({files, reviews, audit, close, save}) => {
    const stop = new AbortController();
    files.onRead = () => stop.abort();
    await assert.rejects(save('stopped-review', {signal: stop.signal}));
    await close();
    assert.deepEqual(reviews, []);
    assert.deepEqual((await comparisonRecords(audit)).map(({status, reason}) => ({status, reason})), [{status: 'cancelled', reason: undefined}]);
  }));

test('a comparison that the audit journal cannot record still reaches the Save reply', {timeout: 6000}, t => withAgentCopy(t,
  async ({files, reviews, audit, save}) => {
    files.onRead = () => {
      rmSync(audit, {recursive:true, force:true});
      mkdirSync(audit);
    };
    const {receipt, meta, notices} = await save('unrecorded-review');
    assert.equal(receipt.status, 'SUCCEEDED');
    assert.equal(meta.loginomCopyReviewSkipped, undefined);
    assert.deepEqual(notices, []);
    assert.equal(reviews.length, 1);
  }));

for (const source of ['draft', 'saved version'])
test(`the bridge replaces from a ${source} and restores the previous package`,{timeout:6000},async t=>{
  f.lost=false;
  f.stateReads=1;
  const original='/test-2/packages/Plan.lgp';
  const draft='/test-2/packages/Копии агента/Plan.lgp';
  const originalArchive=await readFile(new URL('../../../../../evals/tasks/analytic-detailed/weighted-latency-quantiles-detailed/reference.lgp',import.meta.url));
  const editedArchive=await readFile(new URL('../../../../../evals/tasks/analytic/zscore-anomaly-check/reference.lgp',import.meta.url));
  assert.equal(originalArchive.length,22078);
  assert.equal(editedArchive.length,20830);
  const files=new Map([[original,originalArchive],[draft,editedArchive]]);
  f.copy={files,opened:[],active:null,opening:null};
  const directory=await mkdtemp(join(tmpdir(),'package-copy-save-bridge-'));
  t.after(async()=>{delete f.copy;await rm(directory,{recursive:true,force:true});});
  const resources=await createBundledSkillFixture(t);
  f.catalog=await createActionCatalogFixture(target);
  const file=join(directory,'package-copy.json');
  const session={directory,metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const digest=async candidate=>files.has(candidate)?createHash('sha256').update(files.get(candidate)).digest('hex'):null;
  const storage={
    digest,
    read:async candidate=>files.has(candidate)?{hash:await digest(candidate),data:Buffer.from(files.get(candidate)).toString('base64')}:null,
    workspace:async candidate=>f.copy.active===candidate?{
      // Loginom marks renamed packages dirty on writable open, even before user edits.
      modified:/ — (?:v2|до правки)\.lgp$/u.test(candidate),
    }:null,
    checkReplacementIdentity:async()=>{},
    replaceFile:async ({source,path},hash,previous)=>{
      assert.equal(await digest(source),hash);
      assert.equal(await digest(path),previous);
      files.set(path,files.get(source));
    },
    busy:async candidate=>f.copy.active===candidate,
    close:async candidate=>{if(f.copy.active===candidate)f.copy.active=null;},
    ensureDirectory:async()=>{},busy:async()=>false,
    names:async directory=>[...files.keys()].filter(candidate=>candidate.startsWith(directory+'/'))
      .map(candidate=>candidate.slice(directory.length+1)).filter(name=>!name.includes('/')),
    copy:async(source,destination)=>{files.set(destination,files.get(source));},
    preparePublication:async (source, expected, recordID) => {
      assert.equal(await digest(source), expected);
      const published = packagePublication(files.get(source), recordID);
      return {hash:published.hash, publish:async destination=>{files.set(destination,published.bytes);}};
    },
    remove:async candidate=>{files.delete(candidate);},
  };
  let review;
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,
    actionManifestSha256:f.catalog.manifestSha256,mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',
    endpoint:'https://dock.invalid/mcp',stateDir:directory,loginomUrl:'http://loginom.invalid/app',
    storageDirectories:{inputs:'/test-2/inputs',packages:'/test-2/packages',exports:'/test-2/exports'}},session,{
    browserTransport:new ExternalTransport(),packageCopy:{file,root:'/test-2/packages',storage},
    presentCopyReview:value=>{review=value;},
    presentNodeReply:(reply,project)=>withLoginomMetadata(reply,{receipt:project({})}),
  });
  const client=new AgentClient({name:'package-copy-review',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const denied=await client.callTool({name:'dock_prepare',arguments:{
      intent:'open_package',package_path:'/foreign/Plan.lgp',operation_id:'refused-copy',copy_for_edit:true,
    }});
    assert.equal(JSON.parse(denied.content[0].text).status,'NOT_APPLIED');
    const opened=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:original,operation_id:'ordinary-open'}});
    assert.notEqual(opened.isError,true,JSON.stringify(opened));
    for (const action_key of ['package.save_checkpoint','package.save_as']) {
      const result=await client.callTool({name:'dock_action_run',arguments:{
        action_key,operation_id:'direct-'+action_key,parameters:{path:original,conflict_policy:'replace'},
      }});
      assert.equal(JSON.parse(result.content[0].text).effect_possible,false,JSON.stringify(result));
      assert.match(result.content[0].text,/owned agent copy/);
      assert.equal(files.get(original),originalArchive);
    }
    const edit=await client.callTool({name:'dock_node_delete',arguments:{}});
    assert.match(edit.content[0].text,/copy_for_edit/);
    const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page]}),
      evaluate:async()=>({open:true,path:f.copy.active,modified:true,packageId:1,packageCount:1})};
    const saveAtQuit=async path=>{
      const {targetId}=await bridge.packageState(page,false,true);
      return bridge.packageAction(page,{decision:'save',path,close:false,targetId});
    };
    const manualSave=await saveAtQuit(original);
    assert.equal(manualSave.status,'saved');
    assert.equal(manualSave.lastSave.path,original);
    const journal={createdPackages:{[original]:await digest(original)},versions:{},backups:{}};
    await writeFile(file,JSON.stringify(journal));
    const owned=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:original,operation_id:'owned-original'}});
    assert.equal(JSON.parse(owned.content[0].text).workspace?.status,'READY');
    await writeFile(file,JSON.stringify({...journal,copy:{original,path:draft,baseline:await digest(original)}}));
    const signal=new AbortController().signal;
    const draftOpened=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:draft,operation_id:'draft-open'}});
    assert.notEqual(draftOpened.isError,true,JSON.stringify(draftOpened));
    const guard={path:original,sha256:await digest(original)};
    const saveDraft=operation_id=>{
      const args={action_key:'package.save_checkpoint',operation_id,parameters:{path:draft,conflict_policy:'replace'}};
      return bridge.trackedStep('dock_action_run',args,()=>client.callTool({name:'dock_action_run',arguments:args}),signal,guard);
    };
    const savedReview=await saveDraft('review-save');
    assert.equal(JSON.parse(savedReview.content[0].text).status,'SUCCEEDED',JSON.stringify(savedReview));
    assert.ok(Buffer.byteLength(JSON.stringify(savedReview))<46000);
    assert.equal(savedReview._meta?.packageCopyReview,undefined);
    const receipt=savedReview._meta?.loginom;
    assert.equal(receipt?.operationId,'review-save');
    assert.deepEqual(receipt.evidence,[{kind:'saved',path:draft}]);
    const {confirmedSequence,...admission}=receipt.receiptWindow;
    assert.ok(confirmedSequence>admission.startSequence);
    assert.deepEqual(receipt.verificationRequest,{kind:'save',original:true,...admission});
    assert.ok(Buffer.byteLength(JSON.stringify(review))>46000);
    assert.deepEqual(Buffer.from(review.original,'base64'),originalArchive);
    assert.deepEqual(Buffer.from(review.copy,'base64'),editedArchive);

    let confirmedReview=review;
    const savedDigest=await digest(draft);
    files.set(original,editedArchive);
    const stale=await saveDraft('stale-review-save');
    const staleReviewRefusal=JSON.parse(stale.content[0].text);
    assert.equal(staleReviewRefusal.status,'NOT_APPLIED',JSON.stringify(stale));
    assert.equal(staleReviewRefusal.error.code,'checked_source_changed');
    assert.equal(await digest(draft),savedDigest);
    assert.equal(review,confirmedReview);
    files.set(original,originalArchive);
    const retried=await saveDraft('retry-after-refusal');
    assert.equal(JSON.parse(retried.content[0].text).status,'SUCCEEDED',JSON.stringify(retried));
    assert.equal(retried._meta?.loginom?.operationId,'retry-after-refusal');
    confirmedReview=review;
    review=undefined;
    f.lost=true;
    const interrupted=await client.callTool({name:'dock_action_run',arguments:{
      action_key:'package.save_checkpoint',operation_id:'lost-review-save',parameters:{path:draft,conflict_policy:'replace'},
    }});
    f.lost=false;
    assert.equal(interrupted._meta?.loginom?.status,'AMBIGUOUS');
    assert.equal(review,undefined);
    const reconciled=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'lost-review-save'}});
    assert.equal(reconciled._meta?.loginom?.operationId,'lost-review-save');
    assert.deepEqual(reconciled._meta?.loginom?.evidence,[{kind:'saved',path:draft}]);
    assert.equal(reconciled._meta?.loginom?.verificationRequest?.original,false);
    assert.equal(reconciled._meta?.packageCopyReview,undefined);
    assert.match(review?.revision,/^[a-f0-9]{64}$/);
    assert.deepEqual(review,confirmedReview);

    const version=await bridge.packageCopy('save-version',{revision:review.revision},signal);
    const {withSavedPackage}=await import('../../lib/saved-package-reader.mjs');
    const readUnits=bytes=>withSavedPackage(bytes,16*1024*1024,async ({units,xml})=>
      Promise.all((await units()).map(async unit=>String(await xml(unit+'/Unit.xml')))));
    assert.deepEqual(await readUnits(files.get(version.path)),await readUnits(editedArchive));
    assert.deepEqual(await bridge.packageCopy('open',{path:version.path},signal),{path:version.path});
    assert.equal(f.copy.active,version.path);
    let replaced;
    if (source==='draft') {
      await bridge.packageCopy('undo-save',{path:version.path,recordID:version.recordID},signal);
      assert.equal(files.has(version.path),false);
      replaced=await bridge.packageCopy('replace-original',{confirmed:true,sourcePath:draft,fingerprint:review.revision},signal);
    } else {
      // The working draft is active when the user confirms the new version.
      const saved=await digest(version.path);
      await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:draft,operation_id:'back-to-draft'}});
      assert.equal(f.copy.active,draft);
      replaced=await bridge.packageCopy('replace-original',{
        confirmed:true,sourcePath:version.path,fingerprint:version.fingerprint,recordID:version.recordID,
      },signal);
      assert.equal(await digest(version.path),saved);
    }
    assert.equal(replaced.path,original);
    assert.deepEqual(await readUnits(files.get(original)),await readUnits(editedArchive));
    assert.equal(files.get(replaced.backupPath),originalArchive);
    assert.deepEqual(await bridge.packageCopy('restore-previous',{backupPath:replaced.backupPath,recordID:replaced.recordID},signal),{path:original});
    assert.equal(files.get(original),originalArchive);
    if (source==='saved version') assert.equal(f.copy.active,draft);
    const shared='/common/Team/Shared.lgp';
    files.set(shared,'shared original');
    const prepared=await client.callTool({name:'dock_prepare',arguments:{
      intent:'open_package',package_path:shared,operation_id:'common-copy',copy_for_edit:true,
    }});
    assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
    const agentCopy=prepared._meta?.loginomFields?.agentCopy;
    assert.match(agentCopy?.revision,/^[0-9a-f]{64}$/);
    assert.deepEqual(agentCopy,{revision:agentCopy.revision,
      originalPath:shared,path:'/test-2/packages/Копии агента/Shared — правка агента.lgp',
    });
    const ownPath=agentCopy.path;
    const trackedSave=(path,operation_id)=>{
      const name='dock_action_run';
      const args={action_key:'package.save_checkpoint',operation_id,parameters:{path,conflict_policy:'replace'}};
      return bridge.trackedStep(name,args,()=>client.callTool({name,arguments:args}),signal);
    };
    const previousSave=f.saved;
    const refused=await trackedSave(shared,'shared-original-save');
    assert.equal(f.saved,previousSave);
    assert.equal(refused._meta.loginomFields.step.outcome,'not_applied',JSON.stringify(refused));
    const refusal=JSON.parse(refused.content[0].text);
    assert.equal(refusal.effect_possible,false);
    assert.equal(refusal.cleanup_complete,true);
    assert.equal(refusal.operation_id,null);
    assert.equal(refusal.next_step.arguments.parameters.path,ownPath);
    const saved=await trackedSave(ownPath,'shared-copy-save');
    assert.equal(JSON.parse(saved.content[0].text).status,'SUCCEEDED',JSON.stringify(saved));
    assert.equal(saved._meta.loginomFields.step.save.path,ownPath);
    assert.equal(saved._meta.loginom.operationId,'shared-copy-save');
    assert.equal(saved._meta.loginomCopyReviewSkipped,'unchanged');
    assert.equal(files.get(shared),'shared original');
    const quitCopySave=await saveAtQuit(ownPath);
    assert.equal(quitCopySave.status,'saved');
    assert.equal(quitCopySave.lastSave.path,ownPath);
    // Three saves of the edited copy, then two of one still equal to its original. The first quit Save was no copy.
    await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'shared-copy-save'}});
    assert.deepEqual((await comparisonRecords(join(directory,'execution-events.jsonl'))).map(({status,reason})=>reason??status),
      ['delivered','delivered','delivered','unchanged','unchanged']);
    files.set(ownPath,'shared edited');
    const changed=await bridge.packageCopy('replace-original',{confirmed:true,sourcePath:ownPath},signal);
    assert.equal(changed.path,shared);
    assert.equal(files.get(changed.backupPath),'shared original');
    assert.equal(files.get(shared),'shared edited');
  }finally{await client.close();await bridge.close();}
});

for(const kept of [false,true])
test(kept?'the result of an earlier turn stays: the first save after it goes to the next copy'
  :'an agent copy with unsaved changes is saved in place before it gets a new name',{timeout:6000},async t=>{
  f.lost=false;
  f.stateReads=1;
  const shared='/common/Team/Shared.lgp';
  const renamed='/test-2/packages/Shared result.lgp';
  const files=new Map([[shared,'shared original']]);
  f.copy={files,opened:[],active:null,opening:null};
  let modified=true;
  const results=[];
  const directory=await mkdtemp(join(tmpdir(),'package-copy-rename-bridge-'));
  t.after(async()=>{delete f.copy;await rm(directory,{recursive:true,force:true});});
  const resources=await createBundledSkillFixture(t);
  f.catalog=await createActionCatalogFixture(target);
  const session={directory,metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const digest=async candidate=>files.has(candidate)?createHash('sha256').update(files.get(candidate)).digest('hex'):null;
  const storage={
    digest,
    read:async candidate=>files.has(candidate)?{hash:await digest(candidate),data:Buffer.from(files.get(candidate)).toString('base64')}:null,
    workspace:async candidate=>f.copy.active===candidate?{modified}:null,
    busy:async candidate=>f.copy.active===candidate,
    close:async candidate=>{if(f.copy.active===candidate)f.copy.active=null;},
    ensureDirectory:async()=>{},busy:async()=>false,
    names:async folder=>[...files.keys()].filter(candidate=>candidate.startsWith(folder+'/'))
      .map(candidate=>candidate.slice(folder.length+1)).filter(name=>!name.includes('/')),
    copy:async(source,destination)=>{files.set(destination,files.get(source));},
    remove:async candidate=>{files.delete(candidate);},
    preparePublication:async source=>{
      const data=files.get(source);
      return {hash:await digest(source),publish:async target=>{files.set(target,data);},close(){}};
    },
  };
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,
    actionManifestSha256:f.catalog.manifestSha256,mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',
    endpoint:'https://dock.invalid/mcp',stateDir:directory,loginomUrl:'http://loginom.invalid/app',
    storageDirectories:{inputs:'/test-2/inputs',packages:'/test-2/packages',exports:'/test-2/exports'}},session,{
    browserTransport:new ExternalTransport(),packageCopy:{file:join(directory,'package-copy.json'),root:'/test-2/packages',storage,keptResults:()=>results},
    presentCopyReview:()=>{},
    presentNodeReply:(reply,project)=>withLoginomMetadata(reply,{receipt:project({})}),
  });
  const client=new AgentClient({name:'package-copy-rename',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const prepared=await client.callTool({name:'dock_prepare',arguments:{
      intent:'open_package',package_path:shared,operation_id:'common-copy',copy_for_edit:true,
    }});
    assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
    const ownPath=prepared._meta?.loginomFields?.agentCopy?.path;
    assert.ok(ownPath&&ownPath!==shared,JSON.stringify(prepared._meta?.loginomFields));
    const signal=new AbortController().signal;
    const run=args=>bridge.trackedStep('dock_action_run',args,()=>client.callTool({name:'dock_action_run',arguments:args}),signal);
    if(kept){
      const save=async(action_key,path,conflict_policy)=>
        JSON.parse((await run({action_key,operation_id:randomUUID(),parameters:{path,conflict_policy}})).content[0].text);
      // The first turn saves its result, the person accepts it, and the second turn has changed the open scenario.
      assert.equal((await save('package.save_checkpoint',ownPath,'replace')).status,'SUCCEEDED');
      const accepted=files.get(ownPath);
      results.push(ownPath);
      f.copy.content='second turn';
      f.boundWorkflow={...reopenedWorkflow,navigation_path:['Server','Packages','Shared','Module','Workflow']
        .map((label,index)=>({tid:'MF;TF-2;b.s_'+index,label}))};
      t.after(()=>delete f.boundWorkflow);
      const next=ownPath.replace('.lgp',' 2.lgp');
      for(const [action,path,policy,then] of [['package.save_checkpoint',ownPath,'replace',/^((?!repeat).)*$/s],['package.save_as',renamed,'fail',/Then repeat/]]) {
        const refusal=await save(action,path,policy);
        assert.equal(refusal.error?.code,'RESULT_KEPT',JSON.stringify(refusal));
        assert.equal(refusal.effect_possible,false);
        assert.deepEqual(refusal.next_step.arguments,{action_key:'package.save_checkpoint',parameters:{path:next,conflict_policy:'fail'}});
        assert.match(refusal.next_step.instruction,then);
      }
      const saved=await save('package.save_checkpoint',next,'fail');
      assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));
      assert.equal(files.get(ownPath),accepted);
      assert.equal(files.get(next),'second turn');
      // The rest of the turn is saved there in place, and only then gets the name the person asked for.
      f.copy.content='second turn, more';
      assert.equal((await save('package.save_checkpoint',next,'replace')).status,'SUCCEEDED');
      modified=false;
      assert.equal((await save('package.save_as',renamed,'fail')).output.saved_copy?.path,renamed);
      assert.deepEqual([ownPath,next,renamed].map(file=>files.get(file)),[accepted,'second turn, more','second turn, more']);
      assert.equal(files.get(shared),'shared original');
      // With nothing changed there is nothing to save. A save that went through would make the file work of this turn.
      results.push(next);
      f.copy.content='nothing may write this';
      const idle=await save('package.save_checkpoint',next,'replace');
      assert.deepEqual([idle.error?.code,idle.next_step],['RESULT_KEPT',undefined],JSON.stringify(idle));
      assert.equal((await save('package.save_as',renamed.replace('.lgp',' 2.lgp'),'fail')).status,'SUCCEEDED');
      assert.equal(files.get(next),'second turn, more');
      return;
    }
    const previousSave=f.saved;
    // The user keeps the original and asks for the result under a new name.
    const refused=await run({action_key:'package.save_as',operation_id:'shared-new-name',
      parameters:{path:renamed,conflict_policy:'fail'}});
    assert.equal(f.saved,previousSave);
    assert.equal(files.has(renamed),false);
    const refusal=JSON.parse(refused.content[0].text);
    assert.equal(refusal.error.code,'SAVE_REQUIRED',JSON.stringify(refusal));
    assert.equal(refusal.effect_possible,false);
    // Save As with conflict_policy fail onto the existing copy is a certain conflict; the copy is saved in place.
    assert.deepEqual(refusal.next_step.arguments,
      {action_key:'package.save_checkpoint',parameters:{path:ownPath,conflict_policy:'replace'}});
    assert.match(refusal.next_step.instruction,/then repeat this package\.save_as/);
    const next={...refusal.next_step.arguments,operation_id:'shared-copy-save'};
    const saved=await run(next);
    assert.equal(JSON.parse(saved.content[0].text).status,'SUCCEEDED',JSON.stringify(saved));
    assert.equal(saved._meta.loginomFields.step.save.path,ownPath);
    assert.equal(files.has(renamed),false);
    modified=false;
    const named=JSON.parse((await run({action_key:'package.save_as',operation_id:'shared-new-name-again',
      parameters:{path:renamed,conflict_policy:'fail'}})).content[0].text);
    assert.equal(named.status,'SUCCEEDED',JSON.stringify(named));
    assert.equal(named.output.saved_copy.path,renamed);
    assert.equal(files.get(renamed),files.get(ownPath));
    assert.equal(files.get(shared),'shared original');
    assert.equal(f.copy.active,ownPath);
  }finally{await client.close();await bridge.close();}
});

for(const refresh of ['none','before block','after block'])
test('a blocked step allows only the exact preparation replay of its existing agent copy: '+refresh,async t=>{
  const root='/test-2/packages',original=root+'/Original.lgp',other=root+'/Other.lgp';
  const files=new Map([[original,'original'],[other,'other']]);
  f.copy={files,opened:[],active:null,opening:null};
  f.copyBlock={browserCalls:0};
  const directory=await mkdtemp(join(tmpdir(),'blocked-copy-prepare-'));
  t.after(async()=>{delete f.copy;delete f.copyBlock;await rm(directory,{recursive:true,force:true});});
  const resources=await createBundledSkillFixture(t);
  f.catalog=await createActionCatalogFixture(target);
  const session={directory,metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const storage={
    digest:async candidate=>files.get(candidate)??null,
    ensureDirectory:async()=>{},busy:async()=>false,workspace:async()=>null,
    names:async directory=>[...files.keys()].filter(candidate=>candidate.startsWith(directory+'/'))
      .map(candidate=>candidate.slice(directory.length+1)),
    copy:async(source,destination)=>{files.set(destination,files.get(source));},
  };
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:f.catalog.manifestUri,
    actionManifestSha256:f.catalog.manifestSha256,mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',
    endpoint:'https://dock.invalid/mcp',stateDir:directory,loginomUrl:'http://loginom.invalid/app',
    storageDirectories:{inputs:'/test-2/inputs',packages:root,exports:'/test-2/exports'}},session,{
    browserTransport:new ExternalTransport(),packageCopy:{file:join(directory,'package-copy.json'),root,storage},
  });
  const client=new AgentClient({name:'blocked-copy-prepare',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const args={intent:'open_package',package_path:original,operation_id:'prepare-copy',copy_for_edit:true};
    const prepare=arguments_=>client.callTool({name:'dock_prepare',arguments:arguments_});
    const source=await prepare({intent:'open_package',package_path:original,operation_id:'prepare-original'});
    assert.equal(JSON.parse(source.content[0].text).workspace.package_ref.path,original);
    const opened=await prepare(args);
    assert.equal(JSON.parse(opened.content[0].text).prepared,true);
    const copy=opened._meta.loginomFields.agentCopy;
    assert.equal(copy.originalPath,original);
    assert.equal(f.copy.active,copy.path);
    const pathRequest={intent:'open_package',package_path:copy.path,operation_id:args.operation_id};
    const prepareByPath=async()=>{
      const byPath=await prepare(pathRequest);
      assert.equal(JSON.parse(byPath.content[0].text).prepared,true,JSON.stringify(byPath));
      assert.deepEqual(byPath._meta.loginomFields.agentCopy,copy);
    };
    if(refresh==='before block')await prepareByPath();
    files.set(copy.path,'edited');
    const signal=AbortSignal.timeout(8000),step={operation_id:'edited-step'};
    const tracked=(name,dispatch)=>bridge.trackedStep(name,step,dispatch,signal);
    const stopped=await tracked('dock_node_apply',async()=>({content:[],structuredContent:{...step,
      status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:{code:'NODE_GRAPH_CONFLICT'}}}));
    assert.equal(stopped._meta.loginomFields.step.outcome,'check_required');
    await bridge.checkStepState(step.operation_id,signal);
    if(refresh==='after block')await prepareByPath();

    const replay=await prepare(args);
    assert.equal(replay.isError,undefined,JSON.stringify(replay));
    assert.equal(JSON.parse(replay.content[0].text).workspace.package_ref.path,copy.path);
    assert.deepEqual(replay._meta.loginomFields.agentCopy,copy);
    const browserCalls=f.copyBlock.browserCalls;
    for(const changed of [{...args,operation_id:'new-copy'}, {...args,package_path:other}, {...pathRequest,operation_id:'new-path'}]){
      const refused=await prepare(changed);
      assert.equal(refused.isError,true);
      const result=JSON.parse(refused.content[0].text);
      assert.equal(result.status,'NOT_APPLIED');
      assert.equal(result.code,'RETAINED_DRAFT_CHANGED');
      assert.deepEqual(result.next_step.arguments,step);
    }
    assert.equal(f.copyBlock.browserCalls,browserCalls);
    assert.deepEqual([...files],[[original,'original'],[other,'other'],[copy.path,'edited']]);
    const resume=await tracked('dock_node_resume',()=>assert.fail('preparation released the edited step'));
    assert.equal(resume.isError,true);
    assert.match(resume.content[0].text,/save or discard.*Loginom wizard/);
  }finally{await client.close();await bridge.close();}
});

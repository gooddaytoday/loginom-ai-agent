import vm from 'node:vm';
import {makePackageCleanupCode} from '../../lib/package-cleanup.mjs';
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import fsPromises,{mkdtemp,readFile,writeFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client as AgentClient} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import * as executor from '../../lib/executor.mjs';
import * as workspace from '../../lib/workspace.mjs';
import {nodeApiTools} from '../../lib/node-api.mjs';
import {serverDownloadTools} from '../../lib/storage-policy.mjs';
import {withLoginomMetadata} from '../../lib/loginom-feed-metadata.mjs';
import {createBundledSkillFixture} from './bundled-skill-fixture.mjs';
import {createActionCatalogFixture} from './action-catalog-fixture.mjs';
import {Page,runtime} from './executor-fixture.mjs';
import {createHash} from 'node:crypto';
import {createArtifactStore} from '../../lib/artifacts.mjs';
import {closeManagedResources} from '../../../src/managed-resources-close.mjs';
import {createServer} from 'node:http';
import {spawnSync} from 'node:child_process';
import {constants} from 'node:fs';
import {chromium} from 'playwright-core';
import {TextReader, Uint8ArrayWriter, ZipWriter} from '@zip.js/zip.js';
import {chromiumSandbox} from './chromium-fixture.mjs';
import {stoppedImportOpen} from './stopped-import-open.mjs';

// Bridge lifecycle test: external services and the action executor are fixtures.
// The serialized Loginom close body is exercised separately in package-cleanup.test.
let current;
const renameFile=fsPromises.rename;
const openFile=fsPromises.open;
const target={profile_id:'test',loginom_build:'7.4.2',platform:'macos',browser:'chromium'};
const path='/test-2/packages/result.lgp';
const secondPath='/test-2/packages/other.lgp';
const isCleanupReceipt=(file,path)=>typeof file==='string'&&(file===path||file.startsWith(path+'.'));
class ExternalClient {
  constructor(identity){this.browser=identity.name==='loginom-dock-browser';this.f=current;}
  async connect(t){this.transport=t;}
  async close(){this.f.events.push(this.browser?'browser-close':'remote-close');this.transport?.onclose?.();}
  async listTools(){return {tools:[{name:this.browser?'browser_run_code_unsafe':'read',inputSchema:{type:'object'}}]};}
  async callTool(request,_schema,options){
    if(!this.browser){
      assert.equal(request.name,'read');
      const text=this.f.catalog.files.get(request.arguments.uris[0]);assert.equal(typeof text,'string');
      return {content:[{type:'text',text}]};
    }
    const code=request.arguments.code;
    let value;
    if(this.f.connectionTimeline && code.includes('__loginomConnectionTimelineV1')){
      this.f.events.push('connection-timeline');
      const read=vm.runInNewContext('('+code+')');
      value=await read({evaluate:fn=>vm.runInNewContext('('+fn.toString()+')()',{
        __loginomConnectionTimelineV1:this.f.connectionTimeline,
      })});
    }
    else if(this.f.native && !code.includes('async function prepareWorkspace')){
      this.f.events.push('failed-open-browser');
      value=await this.f.native.runCode(code);
    }
    else if(code.includes('async function prepareWorkspace')){
      this.f.preparing?.resolve();
      await this.f.finishPreparation?.promise;
      value={status:'READY',authenticated:true,target_verified:true,
      target,loginom_account:'test-2',document_id:'own-doc',created_draft:!this.f.scenario.startsWith('opened-'),ownership_verified:!this.f.scenario.startsWith('opened-'),effect_possible:true,workflow_ref:{tab_tid:'own-tab',prefix:'own',workflow_id:'own-workflow',navigation_path:[]},package_ref:this.f.scenario.startsWith('opened-')?{path,persisted:true}:{path:null,...(this.f.finishPreparation?{persisted:false}:{})}};
      if(this.f.manualGraph){
        const {graph,...observation}=this.f.manualGraph;
        value={...value,...observation,native_step_owner:true};
      }
      if(this.f.scenario==='opened-read-only')value.package_ref.read_only=true;
      if(this.f.saveAsInPlace)Object.assign(value.workflow_ref,{
        tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-5',prefix:'MF;TF-5'});
      if(this.f.openNavigationPath)value.workflow_ref.navigation_path=this.f.openNavigationPath;
      if(['draft-navigated','draft-nav-refused','draft-nav-exit'].some(p=>this.f.scenario.startsWith(p)))value.package_ref={path:null,persisted:false};
      if(this.f.native)value={status:'NOT_READY',reason:'PACKAGE_OPEN_REJECTED',phase:'exact_workflow_ready',
        target,authenticated:true,created_draft:false,effect_possible:true,operation_id:'prepare',session_id:'own-session'};
      if(this.f.failedDraft)value={...value,reason:'NATIVE_MESSAGE_BOX_BLOCKED',created_draft:true};
      if(this.f.activeTab){
        // After Save As reopened the package, only an Open binding of that
        // already active package can issue a receipt for its new tab.
        const o=JSON.parse(code.slice(code.lastIndexOf('(page, ')+7,-1));
        if(o.bindOpenOnly)this.f.bindAttempts=(this.f.bindAttempts??0)+1;
        if(o.bindOpenOnly&&this.f.bindingError)throw Error('Binding response lost');
        this.f.events.push('prepare:'+o.intent+(o.bindOpenOnly?':bind':''));
        if(o.bindOpenOnly)this.f.bindBudget={timeoutMs:o.timeoutMs,timeout:options?.timeout};
        value={...value,operation_id:o.operationId,created_draft:false,ownership_verified:false,effect_possible:false,
          workflow_ref:{...value.workflow_ref,tab_tid:this.f.activeTab,prefix:'MF;TF-5',
            navigation_path:o.workflowRef?.navigation_path??(o.bindOpenOnly?this.f.checkpointCrumbs:undefined)??value.workflow_ref.navigation_path},
          package_ref:{path:o.intent==='existing_workflow'?this.f.path:o.packagePath,persisted:true},
          ...(o.bindOpenOnly?this.f.rebind:{})};
      }
      if(this.f.drafts){
        // Browser receipt semantics of prepareWorkspace: a known operation ID
        // replays its own draft, an unknown one creates another package tab.
        const o=JSON.parse(code.slice(code.lastIndexOf('(page, ')+7,-1)),known=this.f.drafts.has(o.operationId);
        if(!known)this.f.drafts.set(o.operationId,'own-tab'+(this.f.drafts.size?'-'+(this.f.drafts.size+1):''));
        value={...value,operation_id:o.operationId,session_id:'own-session',replayed:known,package_ref:{path:null,persisted:false},
          workflow_ref:{...value.workflow_ref,tab_tid:this.f.drafts.get(o.operationId)}};
      }
    }
    else if(this.f.manualGraph&&code.includes("action_key:'workspace.step'"))value={
      status:'SUCCEEDED',phase:'observed',action_key:'workspace.step',action_revision:'1',
      effect_possible:false,error:null,trace:[],output:this.f.manualGraph,
    };
    else if(code.includes('async function observeGeometry'))value={version:1,source:'prepare_same_browser_page',observed:{
      document_id:this.f.manualGraph?.document_id??'own-doc'}};
    else if(code.includes('function readSavedPackageState')){
      this.f.events.push('saved-state');
      if(this.f.scenario==='state-unavailable')throw Error('Read response lost');
      this.f.onSavedState?.();
      value={version:1,session_id:'own-session',document_id:'own-doc',account:'test-2',package_path:this.f.path,
        modified:this.f.packageModified??((this.f.scenario==='dirty-after-save'||this.f.dirtyAfterSaveAs===true)&&this.f.saves===1),
        observation:'after_confirmed_save',read_only:true,persisted_content_verified:false};
    }
    else if(this.f.savedFixture && code.includes('function inSavedFileTab')){
      this.f.events.push('saved-file');
      if(this.f.refuseSavedRead){
        this.f.refuseSavedRead=false;
        return {isError:true,content:[{type:'text',text:'### Error\nTool "browser_run_code_unsafe" not found'}]};
      }
      if(this.f.savedReadRejected)return {isError:true,content:[{type:'text',
        text:'### Error\nError: Tool "browser_run_code_unsafe" does not handle the modal state.'}]};
      if(this.f.savedReadLost)throw Error('Read timed out with native stream cleanup pending');
      if(this.f.savedReadRequiresSave) value={saveRequired:true};
      else value=this.f.fileMissing?{fileExists:false}:this.f.unknownPresence?{fileExists:null}:{fileExists:true,
        mtime:this.f.savedFileMtime??'2026-11-27T15:00:00.000Z',size:this.f.savedFixture.length,base64:this.f.savedFixture.toString('base64')};
    } else if(this.f.savedFixture && code.includes('__loginomDockSavedFileReadV1')){
      value={state:this.f.savedReadDocumentLost?'unavailable':this.f.savedReadReleased?'released':'pending'};
    }
    else if(code.includes('async function closeOwnedPackage')){
      this.f.events.push('package-cleanup');
      if(this.f.page){
        this.f.cleanup=await Function('return ('+code+')')()(this.f.page);
        return {content:[{type:'text',text:JSON.stringify(this.f.cleanup)}]};
      }
      if(this.f.scenario==='product-native-error')throw Error('native response lost');
      if(this.f.scenario==='product-native-malformed')return {content:[{type:'text',text:'invalid native receipt'}]};
      const [options,deadline]=JSON.parse('['+code.slice(code.lastIndexOf(')(page,')+7,-1)+']');
      assert.ok(deadline>Date.now() && deadline<=Date.now()+30000);
      this.f.cleanupOptions=options;
      value={version:1,session_id:'own-session',document_id:'own-doc',status:this.f.scenario.endsWith('native-blocked')?'BLOCKED':'SUCCEEDED',package_closed:!this.f.scenario.endsWith('native-blocked'),
        logged_out:!this.f.scenario.endsWith('native-blocked'),account:'test-2',package_path:this.f.path,unsaved_changes_discarded:false,packages_before:1,packages_after:0,reason:null};
      if(this.f.nativeAuditError)value.audit_error=this.f.nativeAuditError;
      // Mirrors the native tab guard (package-cleanup.mjs: no own receipt for this node and tab).
      if(this.f.activeTab&&options.tabTid!==this.f.activeTab)value={...value,status:'BLOCKED',package_closed:false,logged_out:false,
        packages_after:1,reason:'TAB_IDENTITY_CHANGED'};
      if(this.f.scenario==='foreign-path')value.package_path=secondPath;
      if(this.f.scenario==='foreign-account')value.account='foreign';
      if(this.f.scenario==='discard-receipt')value.unsaved_changes_discarded=true;
      if(['mutated-after-save','opened-dirty','draft-dirty','draft-nav-refused-dirty'].includes(this.f.scenario))value={...value,status:'BLOCKED',package_closed:false,logged_out:false,reason:'UNSAVED_CHANGES'};
      // Mirrors the native close guard (package-cleanup.mjs: PackageNodes.Count !== 1).
      if(this.f.drafts&&this.f.drafts.size!==1)value={...value,status:'BLOCKED',package_closed:false,logged_out:false,
        packages_before:this.f.drafts.size,packages_after:this.f.drafts.size,reason:'PACKAGE_INVENTORY_CHANGED'};
    } else throw Error('Unexpected browser code');
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  }
}
class ExternalTransport{}
const lstatFile=fsPromises.lstat, unlinkFile=fsPromises.unlink;
mock.module('node:fs/promises',{exports:{...fsPromises,default:fsPromises,
  rename:(from,to)=>current?.renameCleanupReceipt?.(from,to)??renameFile(from,to),
  lstat:(file,options)=>current?.observeCleanupJournal?.(file)??lstatFile(file,options),
  unlink:file=>current?.revokeCleanupDraft?.(file)??unlinkFile(file),
}});
const auditWriter=await import('../../lib/audit-file-writer.mjs');
mock.module(new URL('../../lib/audit-file-writer.mjs',import.meta.url).href,{exports:{...auditWriter,writeAuditFile:options=>{
  const {operation,paths,data}=options;
  if(operation==='stage-receipt'){
    const fault=current?.writeCleanupReceipt?.(paths[1],data,options);
    if(fault)return fault;
  }
  const fault=operation==='stage-journal'&&current?.beforeStageJournal?.(paths[0],data);
  return fault?Promise.resolve(fault).then(()=>auditWriter.writeAuditFile(options)):auditWriter.writeAuditFile(options);
}}});
mock.module('@modelcontextprotocol/sdk/client/index.js',{namedExports:{Client:ExternalClient}});
mock.module('@modelcontextprotocol/sdk/client/stdio.js',{namedExports:{StdioClientTransport:ExternalTransport,getDefaultEnvironment:()=>({})}});
mock.module('@modelcontextprotocol/sdk/client/streamableHttp.js',{namedExports:{StreamableHTTPClientTransport:ExternalTransport}});
mock.module(new URL('../../lib/workspace.mjs',import.meta.url).href,{namedExports:{...workspace,
  makeWorkspacePrepareCode:options=>workspace.makeWorkspacePrepareCode({...options,platform:'darwin'})}});
// Load the real journal after replacing the filesystem boundary.
const journal=await import('../../lib/execution-journal.mjs?mock-filesystem');
mock.module(new URL('../../lib/execution-journal.mjs',import.meta.url).href,{namedExports:{...journal,createExecutionJournal:options=>{
  const f=current,record=journal.createExecutionJournal(options);
  if(!f.afterArtifactRecord)return record;
  let pending=Promise.resolve();
  return (event,options)=>{
    const next=pending.then(async()=>{
      f.beforeArtifactRecord?.(event);
      if(options?.terminal)await f.afterArtifactRecord(event);
      const saved=await record(event,options);
      if(!options?.terminal)await f.afterArtifactRecord(event);
      return saved;
    });
    pending=next.catch(()=>{});
    return next;
  };
}}});
mock.module(new URL('../../lib/executor.mjs',import.meta.url).href,{namedExports:{...executor,createActionRuntime:options=>{
  const f=current;
  if(f.artifactBrowser){
    f.artifactRuntime=executor.createActionRuntime({...options,execute:f.artifactBrowser,now:f.artifactNow});
    return f.artifactRuntime;
  }
  if(f.stoppedImport){
    const node={document_id:'own-doc',workflow_id:'own-workflow',node_id:'source'};
    const graph={complete:true,document_id:'own-doc',nodes:[],links:[],foreign_links:[]};
    const adapter={observe:async request=>({...structuredClone(graph),workflow_ref:request.workflow_ref}),preflight:async()=>{},
      positionMatches:(n,p)=>JSON.stringify(n.position)===JSON.stringify(p),reconcile:async()=>({verified:true,cleanup_complete:true}),
      mutate:async e=>{assert.equal(e.kind,'create');graph.nodes.push({ref:node,type:'imports.text',label:'Source',position:e.parameters.position,inputs:[],outputs:[0]});return {status:'SUCCEEDED',cleanup_complete:true};}};
    f.runtime=executor.createActionRuntime({...options,nodeTargetAdapterFactory:()=>adapter,
      nodeApplyHandlers:new Map([['imports.text',{revision:'1',modes:['delimited'],validate(){},configure(){throw Error('Late configure');}}]]),
      nodeApplyDriverFactory:({operation})=>({verifySource:async()=>({verified:true,cleanup_complete:true}),
        finish:async()=>{throw Error('Late finish');},waitExecution:async()=>{throw Error('Late execute');},
        readOutput:async()=>{throw Error('Late read');},verifyContinuation:async()=>true,
        mapPorts:async()=>({verified:true,cleanup_complete:true}),openWizard:async()=>{
          f.opening=stoppedImportOpen(operation);throw Error('WIZARD_CONTEXT_CHANGED');
        },releasePending:()=>f.opening.run()})});
    return f.runtime;
  }
  if(f.realExecutor){
    // Only the external node driver is controlled. Keep the production facade,
    // job runner, cache cleanup and bridge close path intact for this regression.
    f.runtime=executor.createActionRuntime({...options,
      nodeApplyHandlers:new Map([['imports.text',{revision:'1',modes:['delimited'],validate(){},configure(){}}]]),
      nodeApplyDriverFactory:()=>({mapPorts:async()=>{},openWizard:async()=>{},finish:async()=>{},
        waitExecution:async()=>{},readOutput:async()=>{},verifyContinuation:async()=>true,verifySource:async()=>{
        f.entered.resolve();await f.finish.promise;
        f.events.push('node-drained');
        if(f.scenario==='opened-uncertain')throw Error('Browser reply lost');
        return {verified:true,cleanup_complete:true,effect_possible:false};
      }})});
    return f.runtime;
  }
  return {tools:[...executor.executorTools,...(f.confirmation||f.restartConfirmation?nodeApiTools:[]),...(f.storageReturn?serverDownloadTools:[])],
    nodeApplyWorkflow:()=>undefined,
    startNodeApply:({operation_id,document_id,workflow_ref})=>{
      const node={document_id,workflow_id:workflow_ref.workflow_id,node_id:'added-node'};
      return {operation_id,attempt:1,state:'settled',outcome:{status:'SUCCEEDED',action_key:'node.apply',
        phase:'verified',effect_possible:true,cleanup_complete:true,output:{node}}};
    },
    saveNodeLabels:()=>new Map(),
    stepReceipt:id=>f.receipts.get(id),stepReboundScope:()=>undefined,stepContinuationWindow:()=>undefined,stepCheckBusy:()=>false,settleUnappliedStep:async()=>false,
    savedVersion:operationId=>f.nativeSavedVersions?.get(operationId),
    savedGraphBefore:()=>f.saveGraph ?? (f.savedFixture ? {
      workflowPath:['27cb94a9-f6e9-35ff-80b7-bc7d01ba6aa7'],
      nodes:[{id:'770a65bc-5ea0-47f2-80f8-ab900e5e43c2',label:f.previousLabel??'Сортировка',sorting:true}],links:[],
    } : undefined),
    serverDownload:async(_args,_name,{onWorkflowReturn})=>{onWorkflowReturn?.(f.storageReturn);return f.storageReceipt;},
    describe:()=>({available_node_types:[],actions:[],node_types:[],available_node_types:[]}),assertPreparationAllowed(){if(f.busy)throw Error('busy');},hasActiveWork:()=>false,hasUnsettledWork:()=>f.unsettled || (f.scenario==='product-gate-unsettled' && ++f.workChecks>1),async cleanupServerCache(){},closeArtifactDeliveries:async()=>{},
    requestFailure:error=>{
      f.failureMessages??=[];f.failureMessages.push(error.message);
      return {status:'NOT_APPLIED',operation_id:'refused-save',effect_possible:false,cleanup_complete:true,
        error:{code:'REQUEST_REJECTED',message:error.message},output:{}};
    },
    run:async(key,parameters,{operationId})=>{
      // Keep the real executor's explicit-null validation authoritative.
      if(operationId===null)return runtime(new Page()).run(key,parameters,{operationId});
      operationId??='generated-save-id';
      if(f.throwOnce===operationId){f.throwOnce=null;throw Error('Invalid Save parameters');}
      if(f.returnOlderOnce===operationId){f.returnOlderOnce=null;return f.receipts.get('own-save');}
      if(f.refuseOnce===operationId){f.refuseOnce=null;return {status:f.refusedStatus??'NOT_APPLIED',action_key:key,operation_id:operationId,
        effect_possible:false,cleanup_complete:true,output:{}};}
      if(f.receipts.has(operationId)){
        const retained=f.receipts.get(operationId);
        return f.loseId===operationId?{...retained,status:'AMBIGUOUS'}:retained;
      }
      if(f.scenario==='failed-new-save'&&operationId==='failed-save')return {status:'NOT_APPLIED',action_key:key,operation_id:operationId,effect_possible:false,output:{}};
      f.saves++;f.path=parameters.path;
      f.onSave?.();
      if (f.nativeSavedVersions && (f.loseId!==operationId || f.versionInOriginalReceipt))
        f.nativeSavedVersions.set(operationId,{hash:createHash('sha256').update(f.savedFixture).digest('hex'),
          size:f.savedFixture.length,mtime:'2026-11-27T15:00:00.000Z'});
      f.afterNativeSave?.();
      const result={status:'SUCCEEDED',action_key:key,operation_id:operationId,
        output:{package_ref:{path:parameters.path,active_identity:parameters.path}}};
      if((f.reopen&&key==='package.save_as')||f.normalized||f.verifiedReopen||f.recovered){result.output.reopened=true;f.activeTab='MF;cntMain;cntWorkspace;Workspace;t.br;tb-5';}
      const checkpoint=f.checkpointInPlace&&key==='package.save_checkpoint'&&operationId==='first-save';
      const saveAsInPlace=f.saveAsInPlace&&key==='package.save_as'&&operationId==='first-save';
      if(checkpoint||saveAsInPlace)f.activeTab='MF;cntMain;cntWorkspace;Workspace;t.br;tb-5';
      if(f.normalized||f.verifiedReopen||f.recovered&&f.saves>1||checkpoint||saveAsInPlace){
        const continuations=[{document_id:'own-doc',workflow_ref:{workflow_id:'own-workflow',tab_tid:f.activeTab,prefix:'MF;TF-5',
          navigation_path:['Server','Packages','Saved','Module','Workflow'].map((label,index,labels)=>({
            tid:'MF;TF-5;cnrNaviMode;b.s_'+labels.slice(0,index+1).join('>'),label:index===0?'':label}))}}];
        result.trace=[...(f.normalized?[{event:'rest_package_normalization',modified_after:false}]:[]),
          {event:'save_continuations_observed',continuations,...(f.recovered?{recovered_reopen:true}:{reopened:!checkpoint&&!saveAsInPlace}),native_identity_verified:!checkpoint}];
        if(checkpoint||saveAsInPlace)f.checkpointCrumbs=continuations[0].workflow_ref.navigation_path;
        if(key==='package.save_checkpoint')result.output.workflow_continuations=continuations;
        if(saveAsInPlace)result.output.reopened=false;
        if(checkpoint)Object.assign(result.output,{reopened:false,workflow_preserved:true});
      }
      if(f.recovered){result.output.reopened=false;if(f.saves===1){result.status='AMBIGUOUS';result.output={};}}
      if(f.savedFixture){
        result.cleanup_complete=true;
        result.output.package_ref.active_identity=parameters.path;
        result.output.persisted_content_verified=false;
      }
      f.receipts.set(operationId,result);return f.loseId===operationId
        ?{...result,status:'AMBIGUOUS',effect_possible:true}:result;
    },
    inspect:async({operationId})=>f.inspection??{status:'SUCCEEDED',action_key:'operation.inspect',operation_id:operationId,
      output:{state:'resolved',cleanup_confirmed:true,outcome:f.receipts.get(operationId)}},
  };
}}});
const {createBridge}=await import('../../lib/bridge.mjs');

test('saved workflow snapshot identity survives replacement document and tab IDs',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'manual-graph-snapshot-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario:'opened-clean',events:[],saves:0,path,catalog};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',
    stateDir:directory,loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2'},session);
  const client=new AgentClient({name:'manual-graph-snapshot',version:'1'});
  t.after(async()=>{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});});
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  const snapshot=async(document_id,packagePath=path,module='Module',account='test-2',modified=false)=>{
    const prefix='MF;TF-'+document_id;
    const workflow_ref={tab_tid:'tab-'+document_id,prefix,workflow_id:'workflow-'+document_id,
      navigation_path:['Server','Packages','Sales',module,'Workflow'].map((label,index)=>({tid:prefix+';b.s_'+index,label}))};
    f.manualGraph={status:'READY',document_id,loginom_account:account,workflow_ref,modified,
      package_ref:{name:'Sales',path:packagePath,persisted:packagePath!==null},
      graph:{document_id,workflow_ref,complete:true,interaction_ready:true,native_links:[],
        nodes:[{ref:{node_id:'import-guid'},type:'imports.text',label:'Import',position:{x:1,y:2}}]}};
    const prepared=await client.callTool({name:'dock_prepare',arguments:{operation_id:'prepare-'+document_id,
      ...(packagePath?{intent:'open_package',package_path:packagePath}:{intent:'new_draft'})}});
    assert.equal(JSON.parse(prepared.content[0].text).prepared,true);
    return bridge.graphSnapshot();
  };
  const original=await snapshot('one');
  const reopened=await snapshot('two');
  assert.notEqual(original.document,reopened.document);
  assert.notEqual(original.workflow,reopened.workflow);
  assert.match(original.savedWorkflow,/^[a-f0-9]{64}$/);
  assert.equal(reopened.savedWorkflow,original.savedWorkflow);
  assert.equal(original.matchesSaved,true);
  assert.equal(reopened.name,'Sales');
  assert.deepEqual(reopened.navigation_path,['Module','Workflow']);
  assert.notEqual((await snapshot('three',secondPath)).savedWorkflow,original.savedWorkflow);
  assert.notEqual((await snapshot('four',path,'Other module')).savedWorkflow,original.savedWorkflow);
  assert.notEqual((await snapshot('five',path,'Module','other-account')).savedWorkflow,original.savedWorkflow);
  assert.equal((await snapshot('six',null)).savedWorkflow,undefined);
  assert.equal((await snapshot('seven',path,'Module','test-2',true)).matchesSaved,false);
  assert.equal((await snapshot('eight',path,'Module','test-2',null)).matchesSaved,false);
});

// External Loginom fixture only: a synchronous first menu fetch stalls the real
// renderer just like lazy menu loading. The bridge serializes production cleanup
// and the ordinary managed resource closer decides whether it can acknowledge.
if(process.env.LOGINOM_DOCK_TEST_BROWSER)for(const [fault,delay] of [
  ['slow18',18000],['slow22',22000],['disconnect',9000],['session',9000],
  ['account',9000],['mask',9000],['expired',32000],['extra-tab',0],
])test(fault==='extra-tab'?'Chromium conversation Close after confirmed Logout':'Chromium managed cleanup with lazy menu: '+fault,
{timeout:45000},async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-chromium-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  let timer;
  const http=createServer((request,response)=>{
    if(request.url==='/menu'){
      timer=setTimeout(()=>response.end('loaded'),delay);return;
    }
    response.setHeader('content-type','text/html; charset=utf-8');
    response.end(`<!doctype html><style>[hidden]{display:none}button,section{width:160px;height:40px}</style>
      <div data-tid="own-tab">owned</div>
      <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">test-2</button>
      <section data-tid="MF;AppMenuForm" hidden>
        <span data-tid="MF;AppMenuForm;p.h;p.t">test-2</span>
        <button data-tid="MF;AppMenuForm;btnLogOut">logout</button>
      </section>
      <div data-tid="LoginForm;Login;edtUsername" hidden><input></div>
      <script>
        const fault=${JSON.stringify(fault)},at=tid=>document.querySelector('[data-tid="'+tid+'"]');
        window.gestures={close:0,avatar:0,logout:0};
        const tab=at('own-tab'),node={DisplayName:'result',PackageFileName:${JSON.stringify(path)},ReadOnly:false,Package:{},HasRunningNodes:()=>false};
        const dirty=fault==='extra-tab';
        const map={PackageNodes:{Count:1,Items:()=>node},HasRunningNodes:()=>false,
          FServerConnection:{UserName:'test-2',Connected:true,Session:{IsPackageModified:async()=>dirty}},
          async ClosePackage(){
            gestures.close++;
            if(dirty){
              await new Promise(resolve=>{window.continueClose=resolve;});
              const prompt=document.createElement('section');
              prompt.setAttribute('role','dialog');
              prompt.innerHTML='<p data-tid="msgbox;cnt;cnt;cmp">Сохранить изменения в пакете «result»?</p><button data-tid="msgbox;tlb;no">Нет</button>';
              document.body.append(prompt);
              await new Promise(resolve=>{prompt.querySelector('button').onclick=resolve;});
              prompt.remove();
            }
            map.PackageNodes.Count=0;tab.remove();return true;
          }};
        window.bg={app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{FMapTree:map}}}}};
        window.__loginomDockPreparationV1={document,id:'own-doc',receipts:new Map([
          ['prepare',{phase:'verified',request:JSON.stringify({session:'own-session'}),packageNode:node,tab,
            stepSession:{connection:map.FServerConnection,nativeSession:map.FServerConnection.Session}}]])};
        at('MF;cntMain;tlbMainToolbar;btnAvatar').onclick=()=>{
          gestures.avatar++;
          const xhr=new XMLHttpRequest();xhr.open('GET','/menu',false);xhr.send();
          if(fault==='disconnect')map.FServerConnection.Connected=false;
          if(fault==='session')map.FServerConnection.Session={};
          if(fault==='account')map.FServerConnection.UserName='foreign';
          if(fault==='mask'){
            const mask=document.createElement('div');mask.className='x-mask-msg';
            mask.style='position:fixed;inset:0;background:white';document.body.append(mask);
          }
          at('MF;AppMenuForm').hidden=false;
        };
        at('MF;AppMenuForm;btnLogOut').onclick=()=>{
          gestures.logout++;at('MF;AppMenuForm').hidden=true;
          at('MF;cntMain;tlbMainToolbar;btnAvatar').hidden=true;
          at('LoginForm;Login;edtUsername').hidden=false;
          if(dirty)map.FServerConnection.Connected=false;
        };
      </script>`);
  });
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${http.address().port}/app`;
  let browser,client,bridge;
  t.after(async()=>{
    try{await client?.close();}finally{
      try{await browser?.close();}finally{
        clearTimeout(timer);
        http.closeAllConnections();await new Promise(resolve=>http.close(resolve));
        await rm(directory,{recursive:true,force:true});
      }
    }
  });
  browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,
    headless:true,chromiumSandbox,args:['--no-proxy-server']});
  const context=await browser.newContext(),page=await context.newPage();
  await page.goto(url);
  const f=current={scenario:'opened-clean',events:[],saves:0,path,catalog,page};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',
    stateDir:directory,loginomUrl:url,replayBootstrap:false,replayLoginUser:null,closeSavedPackageOnShutdown:true},session);
  client=new AgentClient({name:'chromium-cleanup',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  const prepared=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:path}});
  assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
  if(fault==='extra-tab'){
    const inventory=await bridge.packageState(page,false,true);
    assert.equal(inventory?.modified,true);
    assert.equal(inventory.path,path);
    assert.ok(inventory.targetId);
    const closing=bridge.packageAction(page,{decision:'discard',path,close:true,targetId:inventory.targetId});
    await page.waitForFunction(()=>typeof window.continueClose==='function');
    const extra=await context.newPage();
    await extra.goto(url);
    await page.evaluate(()=>window.continueClose());
    assert.equal((await closing).status,'blocked');
    assert.equal(f.cleanup.status,'SUCCEEDED',JSON.stringify(f.cleanup));
    assert.equal(f.cleanup.package_closed,true);
    assert.equal(f.cleanup.logged_out,true);
    const clean=()=>bridge.packageAction(page,{decision:'clean',path:null,close:true});
    assert.equal((await bridge.packageState(page,false)).open,null);
    assert.equal((await clean()).status,'blocked');
    await extra.close();
    assert.equal((await bridge.packageState(page,false,true))?.open,false);
    const snapshot=await bridge.packageState(page,false);
    assert.deepEqual(snapshot,{open:false,path:null,modified:null,modifiedDetectedAt:null,lastSave:null,staleForSeconds:null,targetId:null});

    // Close must verify the page again after a successful snapshot.
    const signIn=page.locator('[data-tid="LoginForm;Login;edtUsername"]');
    await signIn.evaluate(element=>{element.hidden=true;});
    assert.equal((await bridge.packageState(page,false)).open,null);
    assert.equal((await clean()).status,'blocked');
    await signIn.evaluate(element=>{element.hidden=false;});
    assert.equal((await bridge.packageAction(page,{decision:'clean',path:secondPath,close:true})).status,'blocked');
    assert.equal((await clean()).status,'closed');
    const shutdown=await bridge.close({inputLocked:true});
    assert.equal(shutdown.package_cleanup?.logged_out,true);
    assert.deepEqual(await page.evaluate(()=>gestures),{close:1,avatar:1,logout:1});
    assert.equal(f.events.filter(event=>event==='package-cleanup').length,1);
    return;
  }
  let ackAt;
  const closing=closeManagedResources({bridge},[]).then(()=>{ackAt=Date.now();return null;},error=>error);
  const error=await closing;
  const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
  const success=fault.startsWith('slow');
  assert.equal(cleanup.status,success?'SUCCEEDED':'BLOCKED',JSON.stringify(cleanup));
  assert.equal(cleanup.package_closed,true);
  assert.equal(cleanup.logged_out,success);
  assert.equal(cleanup.logout_menu_step,'observe_after_timeout');
  assert.equal(Date.parse(cleanup.deadline_at)-Date.parse(cleanup.started_at)<=30000,true);
  assert.ok(Date.parse(cleanup.completed_at)<=Date.parse(cleanup.deadline_at)+250);
  if(success){
    assert.ifError(error);assert.ok(ackAt<Date.parse(cleanup.deadline_at));
    assert.equal(await page.locator('[data-tid="LoginForm;Login;edtUsername"] input').isVisible(),true);
  }else{
    assert.match(error?.message??'',/LOGINOM_RUNTIME_CLEANUP_FAILED/);assert.equal(ackAt,undefined);
  }
  // Expiry returns while the renderer is still blocked; wait only to inspect
  // the fixture's gesture counters, never to promote the cleanup decision.
  assert.deepEqual(await page.evaluate(()=>gestures),{close:1,avatar:1,logout:success?1:0});
  assert.equal(f.events.filter(e=>e==='package-cleanup').length,1);
});

test('LAB-666 stopped Import opening releases before package close/logout and managed ACK',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'cleanup-import-open-'));
 const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
 const f=current={scenario:'opened-clean',stoppedImport:true,events:[],saves:0,path,catalog};
 const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
  metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
  artifactStore:{list:()=>[],async releaseUploads(){}}};
 const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
  mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
  loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
 const client=new AgentClient({name:'stopped-import-cleanup',version:'1'});
 try{
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  assert.notEqual((await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:path}})).isError,true);
  f.runtime.startNodeApply({operation_id:'import-update',contract_revision:'1.0.0',document_id:'own-doc',
   workflow_ref:{workflow_id:'own-workflow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
   target:{kind:'new',type:'imports.text',label:'Source',position:{x:320,y:280}},inputs:[],mode:'delimited',parameters:{},mappings:[],
   finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
  const stopped=await f.runtime.waitNodeApply('import-update',{timeoutMs:10000});
  assert.ok(stopped.outcome,JSON.stringify(stopped));
  assert.equal(stopped.outcome.error.code,'NODE_APPLY_STOPPED');assert.equal(stopped.outcome.output.pending_phase,'open');
  assert.equal(f.runtime.hasUnsettledWork(),true);
  const released=await f.runtime.recover('import-update',{strategy:'abandon_operation',recoveryOperationId:'release-import-update'});
  const closed=await closeManagedResources({bridge,session},[]).then(()=>({ok:true}),error=>({ok:false,error:error.message}));
  assert.equal(closed.ok,true,JSON.stringify({released,closed}));
  assert.equal(released.status,'SUCCEEDED',JSON.stringify(released));assert.equal(f.runtime.hasUnsettledWork(),false);
  const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
  assert.equal(cleanup.status,'SUCCEEDED');assert.equal(cleanup.package_closed,true);assert.equal(cleanup.logged_out,true);
  const stages=(await readFile(join(directory,'resource-close.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.equal(stages.at(-1).stage,'complete');assert.equal(stages.at(-1).status,'fulfilled');
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(f.opening.gestures,[{verb:'click',ref:'ui-cancel'}]);
  assert.deepEqual(f.events.filter(e=>['package-cleanup','browser-close','remote-close'].includes(e)),['package-cleanup','remote-close','browser-close']);
 }finally{await client.close().catch(()=>{});await bridge.close().catch(()=>{});await rm(directory,{recursive:true,force:true});}
});

for(const scenario of ['opened-clean','opened-dirty','opened-uncertain'])
 test('real executor shutdown drains an owned node job: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-node-job-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario,realExecutor:true,events:[],saves:0,path,catalog,
    entered:Promise.withResolvers(),finish:Promise.withResolvers()};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
  const client=new AgentClient({name:'node-job-cleanup',version:'1'});
  let closing;
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const prepared=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:path}});
    assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
    f.runtime.startNodeApply({operation_id:'apply',contract_revision:'1.0.0',document_id:'own-doc',
      workflow_ref:{workflow_id:'own-workflow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
      target:{kind:'new',type:'imports.text',label:'Source',position:{x:320,y:280}},inputs:[],mode:'delimited',
      parameters:{},mappings:[],finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false},
      budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
    await f.entered.promise;
    assert.equal(f.runtime.nodeApplyStatus('apply').state,'running');
    await assert.rejects(f.runtime.run('package.save_checkpoint',{}),/background node operation/);
    // Observe rejection immediately too, so the red case has no unhandled error.
    closing=bridge.close().then(value=>({value}),error=>({error}));
    await new Promise(resolve=>setImmediate(resolve));
    assert.ifError((await Promise.race([closing,Promise.resolve(null)]))?.error);
    assert.equal(f.runtime.nodeApplyStatus('apply').cancel_requested,true);
    assert.equal(f.events.includes('package-cleanup'),false);
    assert.equal(f.events.includes('browser-close'),false);
    f.finish.resolve();
    const closed=await closing;
    assert.ifError(closed.error);
    const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
    assert.equal(f.runtime.nodeApplyStatus('apply').state,'settled');
    assert.equal(closed.value.browser_transport_closed,true);
    assert.equal(cleanup.status,scenario==='opened-clean'?'SUCCEEDED':'BLOCKED');
    assert.equal(f.events.filter(e=>e==='package-cleanup').length,scenario==='opened-uncertain'?0:1);
    if(scenario==='opened-clean'){
      assert.equal(cleanup.package_closed,true);assert.equal(cleanup.logged_out,true);
      assert.ok(f.events.indexOf('node-drained')<f.events.indexOf('package-cleanup'));
      await closeManagedResources({bridge},[]);
    }else{
      assert.notEqual(cleanup.package_closed,true);assert.notEqual(cleanup.logged_out,true);
      assert.equal(cleanup.reason,scenario==='opened-dirty'?'UNSAVED_CHANGES':'CLEANUP_OR_OPERATION_UNCONFIRMED');
      await assert.rejects(closeManagedResources({bridge},[]),/LOGINOM_RUNTIME_CLEANUP_FAILED/);
    }
  }finally{
    f.finish.resolve();await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
    await closing;await client.close();await bridge.close().catch(()=>{});
    await rm(directory,{recursive:true,force:true});
  }
 });

test('managed shutdown captures the native connection timeline before closing the browser',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'connection-timeline-'));
 const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
 const samples=[{at:1000,connected:true,reconnecting:false,remote_session:true,local_session:true,restore_prompt:false},
   {at:2000,connected:false,reconnecting:true,remote_session:true,local_session:true,restore_prompt:true}];
 const f=current={events:[],catalog,connectionTimeline:{samples,dropped:1}};
 const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
   metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
   artifactStore:{list:()=>[],async releaseUploads(){}}};
 const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',storageDirectories:{packages:'/test-2',inputs:'/test-2',exports:'/test-2'}},session);
 try{
   await bridge.close();
   assert.deepEqual(f.events.filter(event=>['connection-timeline','browser-close'].includes(event)),['connection-timeline','browser-close']);
   const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
   const entry=journal.trim().split('\n').map(line=>JSON.parse(line)).find(event=>event.phase==='native_connection_timeline');
   assert.deepEqual(entry?.timeline,{resolution_ms:1000,dropped:1,samples});
 }finally{await bridge.close();await rm(directory,{recursive:true,force:true});}
});

test('normal shutdown leaves no stalled journal append behind after the audit deadline',{skip:process.platform==='win32'&&'POSIX FIFO'},async t=>{
 const directory=await mkdtemp(join(tmpdir(),'cleanup-journal-fifo-'));
 const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
 const f=current={scenario:'opened-clean',events:[],busy:false,saves:0,path,receipts:new Map(),catalog,
   connectionTimeline:{samples:[{at:1000,connected:true}],dropped:0}};
 const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
   metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
   artifactStore:{list:()=>[],async releaseUploads(){}}};
 const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true,
   storageDirectories:{packages:'/test-2',inputs:'/test-2',exports:'/test-2'}},session);
 const client=new AgentClient({name:'journal-fifo',version:'1'});
 const journalPath=join(directory,'execution-events.jsonl');
 try{
   const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
   const prepared=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:path}});
   assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
   // A FIFO without a reader blocks open() like an unresponsive disk. A request
   // still waiting in this process would also hold its exit after the reply.
   const result=await bridge.close({deadline:Date.now()+1000,closeOuterBrowser:async()=>{
     f.events.push('outer-browser-close');
     await renameFile(journalPath,journalPath+'.original');
     assert.equal(spawnSync('mkfifo',[journalPath]).status,0);
   }});
   assert.deepEqual(f.events.filter(event=>['connection-timeline','package-cleanup','browser-close','outer-browser-close'].includes(event)),
     ['connection-timeline','package-cleanup','browser-close','outer-browser-close']);
   assert.equal(result.browser_transport_closed,true);
   assert.equal(result.package_cleanup.package_closed,true);assert.equal(result.package_cleanup.logged_out,true);
   assert.equal(result.package_cleanup.status,'BLOCKED');
   assert.deepEqual(result.package_cleanup.audit_error,{code:'CLEANUP_AUDIT_DEADLINE'});
   // A writer still blocked in open() completes once a reader appears.
   const reader=await openFile(journalPath,constants.O_RDONLY|constants.O_NONBLOCK),buffer=Buffer.alloc(65536);
   let late='';
   try{
     for(const started=performance.now();performance.now()-started<300;await new Promise(resolve=>setTimeout(resolve,20))){
       const read=await reader.read(buffer,0,buffer.length,null).catch(error=>{
         if(error.code!=='EAGAIN')throw error;
         return {bytesRead:0};
       });
       late+=buffer.toString('utf8',0,read.bytesRead);
     }
   }finally{await reader.close();}
   assert.equal(late,'');
 }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

for(const scenario of ['opened-clean','opened-read-only','opened-dirty','opened-path-mismatch','opened-busy','opened-unsettled','opened-not-persisted'])
 test('normal shutdown of an opened package without Save: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-opened-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario,events:[],busy:false,saves:0,path,receipts:new Map(),catalog};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
  const client=new AgentClient({name:'opened-cleanup',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const prepared=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:scenario==='opened-path-mismatch'?secondPath:path}});
    assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
    if(scenario==='opened-not-persisted')session.metadata.workspacePreparation.state.package_ref.persisted=false;
    f.busy=scenario==='opened-busy';f.unsettled=scenario==='opened-unsettled';
    const result=await bridge.close();
    const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
    assert.equal(result.browser_transport_closed,true);assert.equal(f.saves,0);
    assert.equal(cleanup.save_operation_id,null);
    const closed=['opened-clean','opened-read-only'].includes(scenario);
    assert.equal(cleanup.status,closed?'SUCCEEDED':'BLOCKED');
    assert.equal(f.events.includes('package-cleanup'),closed||scenario==='opened-dirty');
    if(scenario==='opened-dirty')assert.equal(cleanup.reason,'UNSAVED_CHANGES');
    if(closed){
      assert.equal(cleanup.package_closed,true);assert.equal(cleanup.logged_out,true);
      assert.equal(cleanup.policy,'opened_saved_package');assert.equal(cleanup.package_path,path);
      assert.equal(f.cleanupOptions.diagnosticDiscard,false);assert.equal(f.cleanupOptions.diagnosticReadOnly,scenario==='opened-read-only');
      assert.equal(f.cleanupOptions.documentId,'own-doc');assert.equal(f.cleanupOptions.tabTid,'own-tab');
    }
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
 });

for(const fault of ['cancelled','unknown','wrong-bytes','changed-mtime','late-hash','late-ack','stalled-ack','stalled-terminal','terminal-error','stalled-close-audit','stalled-close-audit-and-receipt'])test('CLI shutdown after pending upload verification: '+fault,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-upload-'));
  // A real session creates its private browser download directory (`session.mjs`).
  await mkdir(join(directory,'d'),{recursive:true,mode:0o700});
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario:'opened-clean',events:[],saves:0,path,catalog};
  const store=await createArtifactStore({directory:join(directory,'input')});
  if(fault==='cancelled')f.nativeAuditError={code:'ARTIFACT_DELIVERY_AUDIT_DEADLINE',detail:'browser-only-marker'};
  const sourcePath=join(directory,'input.csv'),contents='value\n42\n';
  await writeFile(sourcePath,contents);
  const artifact=await store.admit({sourcePath,name:'input.csv',bytes:Buffer.byteLength(contents),
    sha256:createHash('sha256').update(contents).digest('hex'),upload:{directory:'/test-2',overwrite:'replace'}});
  const page=new Page(),prefix=page.prefix,nav=prefix+';NavigationBar;NavigationPanel';
  const fileTid=prefix+';FileStorageForm;colName_input.csv';
  const addedControls=[nav,prefix+';FileStorageForm;pnlFileStorage;tbl'].map(tid=>({tid,ref:page.uiReference(tid),kind:'region'}));
  let downloads=0,uploads=0,cancelledReceipt,shutdownDeadline,clock=Date.now();
  const initialVersion={bytes:artifact.bytes,mtime:'2026-11-28T00:00:00.000Z'};
  const ack=Promise.withResolvers();
  const closeAuditReached=Promise.withResolvers();
  let reachedAck=false;
  let eventsAtCloseAudit;
  const stalledReceipt=fault==='stalled-close-audit-and-receipt';
  const stalledCloseAudit=fault==='stalled-close-audit'||stalledReceipt;
  const stalled=stalledCloseAudit||['stalled-ack','stalled-terminal'].includes(fault);
  const receiptRelease=Promise.withResolvers();
  const blockedReceiptReached=Promise.withResolvers();
  let attemptedBlockedReceipt=false;
  const receiptPath=join(directory,'saved-package-cleanup.json');
  if(stalledReceipt)f.writeCleanupReceipt=(file,data)=>{
    if(!isCleanupReceipt(file,receiptPath)||JSON.parse(data).audit_error?.code!=='CLEANUP_AUDIT_DEADLINE')return;
    attemptedBlockedReceipt=true;
    blockedReceiptReached.resolve();
    return receiptRelease.promise;
  };
  const auditError=fault==='stalled-terminal'?{code:'ARTIFACT_DELIVERY_AUDIT_DEADLINE'}:
    fault==='terminal-error'?{code:'ARTIFACT_DELIVERY_AUDIT_WRITE_FAILED',phase:'verification_completed'}:
    stalledCloseAudit?{code:'CLEANUP_AUDIT_DEADLINE'}:null;
  f.artifactNow=stalled?()=>Date.now():()=>clock;
  f.beforeArtifactRecord=event=>{
    if(fault==='terminal-error'&&event.phase==='verification_completed')throw Object.assign(Error('Private journal write failed'),{code:'EIO'});
  };
  f.afterArtifactRecord=async event=>{
    const heldPhase=fault==='stalled-terminal'?'artifact_delivery_completed':'artifact_delivery_verification_proof';
    if(stalledCloseAudit?event.event!=='managed_saved_package_cleanup':
      event.phase!==heldPhase&&!(fault==='late-ack'&&event.phase==='artifact_delivery_completed'))return;
    reachedAck=true;
    if(stalledCloseAudit){
      eventsAtCloseAudit=[...f.events];
      closeAuditReached.resolve();
    }
    if(fault==='late-ack')clock=shutdownDeadline+1;
    if(stalled)await ack.promise;
  };
  const stageDownload=store.stageDownload;
  store.stageDownload=async id=>{
    const lease=await stageDownload(id);
    return {...lease,verify:async name=>{
      const proof=await lease.verify(name);
      if(fault==='late-hash')clock=shutdownDeadline+1;
      return proof;
    }};
  };
  const receipt=(action_key,operation_id,fields)=>({action_key,operation_id,action_revision:'1',phase:'observed',
    status:'SUCCEEDED',effect_possible:false,cleanup_complete:true,output:{},trace:[],error:null,...fields});
  f.artifactBrowser=async code=>{
    if(code.includes('"receipt_read":true'))return receipt('operation.inspect','delivery:upload',
      {output:{state:'completed',receipt:cancelledReceipt}});
    if(code.includes('function browserArtifactUpload')){
      uploads++;
      return receipt('artifact.upload','delivery:upload',{phase:'submitted',status:'AMBIGUOUS',effect_possible:true,
        error:{code:'UPLOAD_SERVER_VERIFICATION_REQUIRED',message:'Pending verification'},output:{upload_submitted:true}});
    }
    if(code.includes('function discoverArtifactAndDownload')){
      downloads++;
      const id=downloads===1?'delivery:verify':'delivery:shutdown-verify';
      if(downloads===1){
        cancelledReceipt=receipt('artifact.download',id,{status:'AMBIGUOUS',phase:'downloading',
          effect_possible:true,cleanup_complete:fault!=='unknown',error:{code:'DOWNLOAD_BROWSER_CALL_FAILED',message:'Download unavailable'},
          trace:fault==='unknown'?[]:[{event:'download_cancelled_confirmed'}]});
        if(fault==='cancelled')throw Error('Original download reply lost');
        return cancelledReceipt;
      }
      shutdownDeadline=Number(code.match(/"deadline_at":(\d+)/)[1]);
      const downloadPath=JSON.parse(code.match(/"download_path":("(?:[^"\\]|\\.)*")/)[1]);
      const observationId=JSON.parse(code.match(/"observation_id":("[^"]+")/)[1]);
      const fileRef=page.uiReference(fileTid);
      await writeFile(downloadPath,fault==='wrong-bytes'?'value\n43\n':contents);
      return receipt('artifact.download',id,{phase:'downloaded',effect_possible:true,
        output:{artifact_id:artifact.artifact_id,upload_grant_id:artifact.upload.grant_id,upload_operation_id:'delivery:upload',
          destination:artifact.upload.destination,suggested_name:'input.csv',download_completed:true,
          bytes_verification_required:true,file_ref:fileRef,observation_id:observationId},
        trace:[{event:'artifact_file_discovered',file_ref:fileRef,file_tid:fileTid,directory:artifact.upload.directory,
          document:'fixture-document',active_tab_ref:'storage-tab',workflow_ref:page.uiSnapshot().workflow_ref},
          {event:'artifact_file_version_verified',before:initialVersion,
            after:fault==='changed-mtime'?{...initialVersion,mtime:'2026-11-28T00:00:01.000Z'}:initialVersion}]});
    }
    const output={...page.uiSnapshot(),active_tab_ref:'storage-tab',file_storage:{status:'observed',directory:artifact.upload.directory},
      observation_root:{ref:page.uiReference(nav)}};
    output.ui.elements=addedControls;
    return receipt('workspace.ui','observe',{output});
  };
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},artifactStore:store};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
  const client=new AgentClient({name:'upload-cleanup',version:'1'});
  t.after(async()=>{ack.resolve();try{await client.close();await bridge.close();}finally{await rm(directory,{recursive:true,force:true});}});
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  const prepared=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:path}});
  assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
  const delivery=await client.callTool({name:'dock_artifact_deliver',arguments:{operation_id:'delivery',
    artifact_id:artifact.artifact_id,upload_grant_id:artifact.upload.grant_id,budget_ms:120000}});
  assert.equal(delivery.structuredContent?.status,'AMBIGUOUS',JSON.stringify(delivery));
  const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'delivery:upload'}});
  assert.equal(JSON.parse(inspected.content[0].text).output.state,'pending');
  const managed={bridge,client,session,browser:{async close(){f.events.push('window-close');}}};
  const expectAuditFailure=error=>{
    assert.equal(error.code,'LOGINOM_RUNTIME_CLEANUP_FAILED');
    assert.deepEqual(error.audit_error,auditError);
    return true;
  };
  if(fault==='cancelled')await closeManagedResources(managed,[]);
  else if(stalled){
    const wallClock={setTimeout,clearTimeout};
    if(stalledCloseAudit){
      t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
      t.mock.method(performance,'now',()=>Date.now());
    }
    const started=performance.now();
    const closing=closeManagedResources(managed,[],stalledCloseAudit?{deadline:Date.now()+2000}:undefined);
    const rejected=assert.rejects(closing,auditError?expectAuditFailure:/LOGINOM_RUNTIME_CLEANUP_FAILED/);
    let timer;
    try{
      const settle=async()=>{
        if(stalledCloseAudit){
          // Upload verification and filesystem I/O must finish before the test expires the close audit.
          await Promise.race([closeAuditReached.promise,rejected.then(()=>assert.fail('Close skipped the terminal audit'))]);
          t.mock.timers.tick(1600);
          if(stalledReceipt){
            await Promise.race([blockedReceiptReached.promise,rejected.then(()=>assert.fail('Close skipped the failure receipt'))]);
            t.mock.timers.tick(400);
          }
        }
        await rejected;
      };
      await Promise.race([settle(),new Promise((_,reject)=>{
        timer=wallClock.setTimeout(()=>reject(Error('Close still waits for the journal after its budget')),stalledCloseAudit?30000:9000);
      })]);
      assert.equal(reachedAck,true);
      t.diagnostic(`Close refused after ${Math.round(performance.now()-started)} ${stalledCloseAudit?'virtual ':''}ms with journal acknowledgement still blocked`);
      if(stalledReceipt){
        assert.equal(attemptedBlockedReceipt,true);
        assert.deepEqual(eventsAtCloseAudit.filter(event=>['package-cleanup','browser-close','window-close'].includes(event)),
          ['package-cleanup','browser-close','window-close']);
        const receipt=await readFile(receiptPath,'utf8').then(JSON.parse,error=>{
          if(error.code!=='ENOENT')throw error;
        });
        assert.notEqual(receipt?.status,'SUCCEEDED');
      }
      if(!stalledCloseAudit)assert.equal(bridge.hasUnsettledWork(),true);
    }finally{
      wallClock.clearTimeout(timer);
      receiptRelease.resolve();
      ack.resolve();
      if(stalledCloseAudit)t.mock.timers.tick(2000);
      await closing.catch(()=>{});
      await f.artifactRuntime.closeArtifactDeliveries();
    }
  }
  else await assert.rejects(closeManagedResources(managed,[]),auditError?expectAuditFailure:/LOGINOM_RUNTIME_CLEANUP_FAILED/);
  if(stalledReceipt)return;
  const cleanup=JSON.parse(await readFile(receiptPath,'utf8'));
  assert.equal(cleanup.status,fault==='cancelled'?'SUCCEEDED':'BLOCKED');
  assert.equal(cleanup.reason,fault==='cancelled'?null:auditError?'CLEANUP_EVIDENCE_UNCONFIRMED':'CLEANUP_OR_OPERATION_UNCONFIRMED');
  assert.equal(cleanup.package_closed===true,fault==='cancelled'||stalledCloseAudit);
  assert.equal(cleanup.logged_out===true,fault==='cancelled'||stalledCloseAudit);
  assert.deepEqual(cleanup.audit_error,auditError??undefined);
  if(stalledCloseAudit)assert.deepEqual(eventsAtCloseAudit.filter(event=>
    ['package-cleanup','browser-close','window-close'].includes(event)),['package-cleanup','browser-close','window-close']);
  if(auditError){
    const resourceRecords=(await readFile(join(directory,'resource-close.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    const completion=resourceRecords.find(event=>event.stage==='complete');
    assert.equal(completion?.status,'rejected');
    assert.equal(completion?.code,'LOGINOM_RUNTIME_CLEANUP_FAILED');
    assert.deepEqual(completion?.audit_error,auditError);
  }
  if(auditError||['cancelled','late-ack','stalled-ack'].includes(fault)){
    const journalText=await readFile(join(directory,'execution-events.jsonl'),'utf8');
    assert.doesNotMatch(journalText,/browser-only-marker/);
    const records=journalText.trim().split('\n').map(JSON.parse);
    const terminal=records.filter(event=>['transfer_completed','verification_completed','artifact_delivery_completed'].includes(event.phase)
      &&['delivery','delivery:upload','delivery:shutdown-verify'].includes(event.operation_id));
    const completed=['transfer_completed','verification_completed','artifact_delivery_completed'];
    const expected=fault==='cancelled'||fault==='stalled-terminal'||stalledCloseAudit?completed:fault==='terminal-error'?completed.filter(phase=>phase!=='verification_completed'):[];
    assert.deepEqual(terminal.map(event=>[event.phase,(event.outcome??event.result)?.status]),expected.map(phase=>[phase,'SUCCEEDED']));
    if(fault==='terminal-error'){
      const closeAudit=records.find(event=>event.event==='managed_saved_package_cleanup');
      assert.deepEqual(closeAudit?.cleanup?.audit_error,auditError);
      assert.equal(closeAudit?.cleanup?.status,'BLOCKED');
    }
    const proof=records.find(event=>event.phase==='artifact_delivery_verification_proof'&&event.operation_id==='delivery');
    assert.equal(proof?.proof?.verification_id,'delivery:shutdown-verify');
    assert.equal(proof.deadline_at,shutdownDeadline);
    assert.equal(proof.proof.status,undefined);
    assert.ok(terminal.every(event=>records.indexOf(event)>records.indexOf(proof)));
  }
  const final=await f.artifactRuntime.inspect({operationId:'delivery:upload'});
  assert.equal(final.output.state,fault==='cancelled'||auditError?'resolved':'pending');
  assert.equal(uploads,1);
  assert.equal(downloads,fault==='unknown'?1:2);
});

test('unknown prepared workflow advises only the last confirmed Save of its own bridge',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'prepared-workflow-hint-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario:'success',events:[],busy:false,saves:0,path,receipts:new Map(),catalog};
  const makeSession=()=>({directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}});
  const config={resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2'};
  const bridge=await createBridge(config,makeSession(),{
    presentNodeReply:(reply,project)=>{
      const receipt=project({});
      if(!receipt)return reply;
      const pending=withLoginomMetadata(reply,{operationId:receipt.operationId,state:'running',verificationStale:true});
      return withLoginomMetadata(pending,{receipt});
    },
  });
  const client=new AgentClient({name:'prepared-workflow-hint',version:'1'});
  const stale={intent:'existing_workflow',workflow_ref:{document_id:'old-doc',workflow_id:'old-workflow',
    tab_tid:'old-tab',prefix:'old',navigation_path:[{tid:'not-a-package-path',label:'guessed.lgp'}]}};
  const save=(operation_id,action_key,savePath)=>client.callTool({name:'dock_action_run',arguments:{operation_id,action_key,parameters:{path:savePath}}});
  const refusal=async(c=client)=>{
    const before=[...f.events],saves=f.saves;
    const reply=await c.callTool({name:'dock_prepare',arguments:stale});
    assert.equal(reply.isError,true);
    assert.deepEqual(f.events,before);assert.equal(f.saves,saves);
    const value=JSON.parse(reply.content[0].text);
    assert.equal(value.code,'UNKNOWN_PREPARED_WORKFLOW');
    assert.match(value.message,/reference issued in this session/);
    assert.equal(value.next_step.tool,'dock_prepare');assert.equal(value.next_step.arguments.intent,'open_package');
    return value.next_step;
  };
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const unknown=await refusal();
    assert.deepEqual(unknown.arguments,{intent:'open_package'});assert.match(unknown.instruction,/does not know/);
    await client.callTool({name:'dock_prepare',arguments:{}});
    const first=(await save('first-save','package.save_checkpoint',path))._meta.loginom;
    assert.equal(first.kind,'save');
    assert.deepEqual(first.evidence,[{kind:'saved',path}]);
    assert.equal(first.verificationStale,true);
    assert.equal(first.state,'settled');
    assert.ok(first.receiptWindow.startSequence<first.receiptWindow.confirmedSequence);
    assert.equal(first.verificationRequest.original,true);
    assert.deepEqual((await refusal()).arguments,{intent:'open_package',package_path:path});
    const newer=(await save('newer-save','package.save_as',secondPath))._meta.loginom;
    assert.equal(newer.receiptWindow.runtimeId,first.receiptWindow.runtimeId);
    assert.ok(newer.receiptWindow.startSequence>first.receiptWindow.confirmedSequence);
    assert.equal((await refusal()).arguments.package_path,secondPath);
    const replay=(await save('first-save','package.save_checkpoint',path))._meta.loginom;
    assert.deepEqual(replay.receiptWindow,first.receiptWindow);
    assert.deepEqual(replay.verificationRequest,{...first.verificationRequest,original:false});
    assert.equal((await refusal()).arguments.package_path,secondPath);
    for(const status of ['NOT_APPLIED','FAILED']){
      const operationId='refused-'+status.toLowerCase();
      f.refuseOnce=operationId;f.refusedStatus=status;
      const refused=(await save(operationId,'package.save_checkpoint',path))._meta.loginom;
      assert.equal(refused.operationId,operationId);
      assert.equal(refused.status,status);
      assert.equal(refused.evidence,undefined);
      assert.equal(refused.verificationRequest,undefined);
      assert.equal((await refusal()).arguments.package_path,secondPath);
    }
    f.loseId='ambiguous-save';
    const ambiguous=(await save('ambiguous-save','package.save_checkpoint',path))._meta.loginom;
    assert.equal(ambiguous.operationId,'ambiguous-save');
    assert.equal(ambiguous.status,'AMBIGUOUS');
    assert.equal(ambiguous.kind,'save');
    assert.equal(ambiguous.evidence,undefined);
    assert.equal(ambiguous.receiptWindow,undefined);
    const retry=(await save('ambiguous-save','package.save_checkpoint',path))._meta.loginom;
    assert.equal(retry.status,'AMBIGUOUS');assert.equal(retry.evidence,undefined);
    assert.equal(retry.operationId,ambiguous.operationId);
    assert.deepEqual(retry.verificationRequest,{...ambiguous.verificationRequest,original:false});
    assert.equal((await refusal()).arguments.package_path,secondPath);
    const otherSave=structuredClone(f.receipts.get('ambiguous-save'));
    otherSave.output.package_ref={...otherSave.output.package_ref,path:secondPath,active_identity:secondPath};
    f.inspection={status:'SUCCEEDED',action_key:'operation.inspect',operation_id:'ambiguous-save',
      output:{state:'resolved',cleanup_confirmed:true,outcome:otherSave}};
    const otherInspection=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'ambiguous-save'}});
    assert.equal(otherInspection._meta?.loginom?.receiptWindow,undefined);
    assert.equal(otherInspection._meta?.loginom?.evidence,undefined);
    f.inspection=undefined;
    const reconciled=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'ambiguous-save'}});
    assert.deepEqual(reconciled._meta.loginom.evidence,[{kind:'saved',path}]);
    assert.equal(reconciled._meta.loginom.operationId,'ambiguous-save');
    const {confirmedSequence,...admission}=reconciled._meta.loginom.receiptWindow;
    assert.deepEqual(ambiguous.verificationRequest,{kind:'save',original:true,...admission});
    assert.deepEqual(reconciled._meta.loginom.verificationRequest,retry.verificationRequest);
    assert.ok(confirmedSequence>admission.startSequence);
    assert.equal(f.saves,3);
    assert.equal((await refusal()).arguments.package_path,path);
    f.unsettled=true;
    const pending=await client.callTool({name:'dock_prepare',arguments:stale});
    assert.equal(pending.isError,true);assert.match(pending.content[0].text,/^UNKNOWN_PREPARED_WORKFLOW:/);
    assert.doesNotMatch(pending.content[0].text,/next_step|open_package/);
    f.unsettled=false;
    const fresh=await createBridge(config,makeSession()),other=new AgentClient({name:'new-runtime',version:'1'});
    try{
      const [x,y]=InMemoryTransport.createLinkedPair();await fresh.server.connect(y);await other.connect(x);
      assert.deepEqual((await refusal(other)).arguments,{intent:'open_package'});
    }finally{await other.close();await fresh.close();}
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

test('CLI shutdown publishes the receipt for an already confirmed user close',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'quit-close-evidence-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario:'opened-clean',events:[],busy:false,saves:0,path,receipts:new Map(),catalog};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',
    loginomUrl:'http://loginom.invalid/app',stateDir:directory,replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
  const client=new AgentClient({name:'quit-close-evidence',version:'1'});
  t.after(async()=>{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});});
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  const prepared=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:path}});
  assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
  const observed={open:true,path,modified:false,packageId:1,packageCount:1};
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page]}),evaluate:async()=>observed};
  const {targetId}=await bridge.packageState(page,false,true);
  assert.ok(targetId);
  assert.equal((await bridge.packageAction(page,{decision:'clean',path,close:true,targetId})).status,'closed');

  const result=await bridge.close();
  assert.equal(result.browser_transport_closed,true);
  const receipt=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
  assert.deepEqual(receipt,result.package_cleanup);
  assert.equal(receipt.status,'SUCCEEDED');
  assert.equal(receipt.package_closed,true);
  assert.equal(receipt.logged_out,true);
  assert.equal(receipt.unsaved_changes_discarded,false);
  assert.equal(receipt.package_path,path);
  assert.equal(receipt.save_operation_id,null);
  assert.equal(receipt.policy,'user_confirmed_close');
  const terminal=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trimEnd().split('\n').map(JSON.parse).at(-1);
  assert.equal(terminal.event,'managed_saved_package_cleanup');
  assert.deepEqual(terminal.cleanup,receipt);
  assert.equal(f.events.filter(event=>event==='package-cleanup').length,1);
});

// The Desktop quit Save goes through the same executor and projection as a
// model Save, so its receipt carries the same saved-file facts.
test('quit Save from the package state RPC reads file evidence like a model Save',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'quit-save-evidence-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const savedFixture=await readFile(new URL('../../../../../evals/fixtures/calibration/sales-by-category/reference.lgp',import.meta.url));
  const f=current={scenario:'success',events:[],busy:false,saves:0,path,receipts:new Map(),catalog,savedFixture};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
   metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
   artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2'},session,{
   presentNodeReply:(reply,project)=>withLoginomMetadata(reply,{receipt:project({})}),
  });
  const client=new AgentClient({name:'quit-save-evidence',version:'1'});
  const observed={open:true,path,modified:true,packageId:1,packageCount:1};
  const page={url:()=> 'http://loginom.invalid/app',isClosed:()=>false,context:()=>({pages:()=>[page]}),evaluate:async()=>observed,bringToFront:async()=>{}};
  try{
   const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
   await client.callTool({name:'dock_prepare',arguments:{}});
   const targetId=(await bridge.packageState(page,false,true)).targetId;
   const saved=await bridge.packageAction(page,{decision:'save',path,close:false,targetId});
   assert.equal(saved.status,'saved',JSON.stringify(saved));
   assert.deepEqual(saved._meta.loginom.evidence,[{kind:'saved',path},{kind:'savedFilePresence',fileExists:true},
     {kind:'savedFileRead',scope:'package',nodeCount:4,workflowGuidMatch:false,
       file:{mtime:'2026-11-27T15:00:00.000Z',size:10157,hash:'ad9e8e3b8e63597d724a26fc88f1fa17dc0c9b396ada0624a2756d13238b3790'}}]);
   assert.equal(saved._meta.loginom.verificationRequest.original,true);
   assert.equal(f.events.filter(event=>event==='saved-file').length,1);
   assert.equal(bridge.hasReadCleanupPending(),false);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

for(const {action_key,fileMissing,unknownPresence,refuseSavedRead} of [{action_key:'package.save_checkpoint'},{action_key:'package.save_as'},
  {action_key:'package.save_checkpoint',fileMissing:true},{action_key:'package.save_checkpoint',unknownPresence:true},
  {action_key:'package.save_checkpoint',refuseSavedRead:true}])
 test('Save retains its receipt '+(refuseSavedRead?'after a browser refusal before the read: '
   :fileMissing?'when listing confirms the file is absent: ':unknownPresence?'when file presence could not be established: '
    :'and reads file evidence: ')+action_key,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-null-save-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const savedFixture=await readFile(new URL('../../../../../evals/fixtures/calibration/sales-by-category/reference.lgp',import.meta.url));
  const f=current={scenario:'success',events:[],busy:false,saves:0,path,receipts:new Map(),catalog,savedFixture,fileMissing,unknownPresence,refuseSavedRead};
  const password='~z!';
  if(action_key==='package.save_as') f.previousLabel='Я'.repeat(98)+password;
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
   metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
   artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session,{
   browserSecrets:[password],
   presentNodeReply:(reply,project)=>withLoginomMetadata(reply,{receipt:project({})}),
  });
  const client=new AgentClient({name:'null-save',version:'1'});
  try{
   const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
   await client.callTool({name:'dock_prepare',arguments:{}});
   for(let attempt=0;attempt<2;attempt++){
    const response=await client.callTool({name:'dock_action_run',arguments:{action_key,parameters:{path,conflict_policy:'replace'},operation_id:null}});
    const refusal=JSON.parse(response.content[0].text);
    assert.equal(refusal.status,'NOT_APPLIED');assert.equal(refusal.effect_possible,false);
    assert.match(f.failureMessages.at(-1),/operation_id must be a stable identifier/);
    assert.equal(f.saves,0);assert.equal(f.receipts.size,0);assert.equal(f.events.includes('saved-state'),false);
   }
   const response=await client.callTool({name:'dock_action_run',arguments:{action_key,parameters:{path,conflict_policy:'replace'}}});
   const saved=JSON.parse(response.content[0].text);
   assert.equal(saved.status,'SUCCEEDED');assert.match(saved.operation_id,/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
   const {v,operationId,evidence,receiptWindow,verificationRequest}=response._meta.loginom;
   assert.equal(v,1);
   assert.equal(Number.isSafeInteger(receiptWindow.confirmedSequence),true);
   assert.equal(verificationRequest.original,true);
   const {savedPackageGraph:report}=response._meta.loginomFields;
   assert.equal(response._meta.loginom.savedPackageGraph,undefined);
   assert.equal(saved.output.persisted_content_verified,false);
   const readUnavailable=fileMissing||unknownPresence||refuseSavedRead;
   assert.equal(report.status,readUnavailable?'unavailable':'compared');
   assert.equal(bridge.hasReadCleanupPending(),false);
   assert.equal(operationId,saved.operation_id);
   assert.deepEqual(evidence,[{kind:'saved',path},
     {kind:'savedFilePresence',fileExists:refuseSavedRead||unknownPresence?null:!fileMissing},
     ...(readUnavailable?[]:[{kind:'savedFileRead',scope:'package',nodeCount:4,workflowGuidMatch:false,
       file:{mtime:'2026-11-27T15:00:00.000Z',size:10157,hash:'ad9e8e3b8e63597d724a26fc88f1fa17dc0c9b396ada0624a2756d13238b3790'}}])]);
   assert.equal(receiptWindow.documentId,'own-doc');
   assert.ok(receiptWindow.startSequence<receiptWindow.confirmedSequence);
   assert.equal(report.saveOperationId,saved.operation_id);
   assert.equal(report.packagePath,path);
   if(fileMissing)assert.ok(response.content.some(block=>block.text.includes('Квитанция Save остаётся')));
   else if(refuseSavedRead||unknownPresence){
     assert.ok(response.content.some(block=>block.text.includes('Пакет сохранён, но')));
     assert.ok(response.content.every(block=>!block.text.includes('SAVED_PACKAGE_READ_CLEANUP_PENDING')));
     assert.equal(bridge.hasUnsettledWork(),false);
   }
   else {
     assert.equal(report.renameAttribution,'unconfirmed');
     assert.equal(report.scope,'activeWorkflow');
     assert.deepEqual(report.savedLabels,[{nodeId:'770a65bc-5ea0-47f2-80f8-ab900e5e43c2',label:'По убыванию выручки'}]);
     assert.ok(report.changes.some(change=>change.kind==='node_added'));
     const message=response.content.find(block=>block.text.startsWith('В сохранённом пакете имя узла отличается:'));
     assert.ok(message.text.includes('» → «По убыванию выручки»'));
     if(f.previousLabel){
       assert.ok(!JSON.stringify(response).includes(password));
       assert.ok(!message.text.includes(password.slice(0,2)));
       assert.ok(report.changes.some(change=>change.before?.endsWith('[redacted]')));
     }
   }
   const replay=await client.callTool({name:'dock_action_run',arguments:{action_key,parameters:{path,conflict_policy:'replace'},operation_id:saved.operation_id}});
   assert.deepEqual(replay._meta.loginomFields.savedPackageGraph,report);
   assert.deepEqual(replay._meta.loginom.evidence,evidence);
   assert.deepEqual(replay._meta.loginom.receiptWindow,receiptWindow);
   const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:saved.operation_id}});
   assert.equal(inspected._meta.loginom.operationId,saved.operation_id);
   assert.deepEqual(inspected._meta.loginomFields.savedPackageGraph,report);
   assert.deepEqual(inspected._meta.loginom.evidence,evidence);
   assert.deepEqual(inspected._meta.loginom.receiptWindow,receiptWindow);
   assert.equal(f.events.filter(event=>event==='saved-file').length,1);
   assert.equal(f.saves,1);
   let lastSave=saved;
   if(refuseSavedRead){
    const next=await client.callTool({name:'dock_action_run',arguments:{action_key,parameters:{path,conflict_policy:'replace'},operation_id:'after-refusal'}});
    lastSave=JSON.parse(next.content[0].text);
    assert.equal(lastSave.status,'SUCCEEDED');
    assert.equal(next._meta.loginomFields.savedPackageGraph.status,'compared');
    const earlier=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:saved.operation_id}});
    assert.equal(earlier._meta.loginom.operationId,saved.operation_id);
    assert.deepEqual(earlier._meta.loginomFields.savedPackageGraph,report);
    assert.deepEqual(earlier._meta.loginom.evidence,evidence);
    assert.deepEqual(earlier._meta.loginom.receiptWindow,receiptWindow);
    assert.equal(f.saves,2);
    assert.equal(f.events.filter(event=>event==='saved-file').length,2);
   }
   if(action_key==='package.save_as'){
    const save=operation_id=>client.callTool({name:'dock_action_run',arguments:{action_key,parameters:{path,conflict_policy:'replace'},operation_id}});
    f.savedReadLost=true;
    const pending=await save('second-save');
    assert.equal(JSON.parse(pending.content[0].text).status,'SUCCEEDED');
    assert.deepEqual(pending._meta.loginom.evidence,[{kind:'saved',path},{kind:'savedFilePresence',fileExists:null}]);
    assert.ok(pending.content.some(block=>block.text.includes('SAVED_PACKAGE_READ_CLEANUP_PENDING')));
    assert.equal(bridge.hasReadCleanupPending(),true);
    assert.equal(bridge.hasUnsettledWork(),false);
    const repeated=await save('second-save');
    assert.equal(JSON.parse(repeated.content[0].text).status,'SUCCEEDED');
    assert.equal(f.events.filter(event=>event==='saved-file').length,2);
    const blocked=JSON.parse((await save('third-save')).content[0].text);
    assert.equal(blocked.status,'NOT_APPLIED');
    assert.equal(blocked.effect_possible,false);
    assert.equal(blocked.cleanup_complete,true);
    assert.equal(blocked.error.code,'SAVED_PACKAGE_READ_CLEANUP_PENDING');
    assert.equal(f.saves,2);
    f.savedReadReleased=true;
    f.savedReadLost=false;
    lastSave=JSON.parse((await save('third-save')).content[0].text);
    assert.equal(lastSave.status,'SUCCEEDED');
    assert.equal(f.saves,3);
   }
   assert.equal((await bridge.close()).browser_transport_closed,true);
   const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
   assert.equal(cleanup.status,'SUCCEEDED');assert.equal(cleanup.save_operation_id,lastSave.operation_id);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
 });

test('Desktop Save step distinguishes release pending, known preflight rejection and a lost document',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-pending-read-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const savedFixture=await readFile(new URL('../../../../../evals/fixtures/calibration/sales-by-category/reference.lgp',import.meta.url));
  const f=current={scenario:'success',events:[],busy:false,saves:0,path,receipts:new Map(),catalog,savedFixture};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
   metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
   artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2'},session,{browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'pending-read',version:'1'});
  try{
   const [local,remote]=InMemoryTransport.createLinkedPair();await bridge.server.connect(remote);await client.connect(local);
   await client.callTool({name:'dock_prepare',arguments:{}});
   const save=operation_id=>{
    const args={action_key:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'},operation_id};
    return bridge.trackedStep('dock_action_run',args,()=>client.callTool({name:'dock_action_run',arguments:args}));
   };
   f.savedReadLost=true;
   assert.equal((await save('first-save'))._meta.loginomFields.step.outcome,'completed');
   f.savedReadLost=false;
   // Only a recovery binding published for the operation itself can replace its window.
   const prepared=session.metadata.workspacePreparation;
   session.metadata.workspacePreparation={...prepared,state:{...prepared.state,document_id:'replaced-document'}};
   assert.deepEqual(await bridge.checkStepState('first-save',AbortSignal.timeout(5000)),{state:'unavailable',retryAvailable:false});
   session.metadata.workspacePreparation=prepared;
   const refused=await save('refused-save');
   assert.equal(JSON.parse(refused.content[0].text).error.code,'SAVED_PACKAGE_READ_CLEANUP_PENDING');
   assert.equal(refused._meta.loginomFields.step.outcome,'not_applied');
   assert.equal(refused._meta.loginomFields.step.retryAvailable,true);
   assert.equal(refused._meta.loginomFields.step.persistence,'step_unsaved');
   f.savedReadReleased=true;
   f.savedReadRejected=true;
   const settled=await save('refused-read');
   assert.equal(JSON.parse(settled.content[0].text).status,'SUCCEEDED');
   assert.equal(settled._meta.loginomFields.step.outcome,'completed');
   assert.equal(settled._meta.loginomFields.savedPackageGraph.status,'unavailable');
   assert.equal(bridge.hasReadCleanupPending(),false);
   assert.equal(bridge.hasUnsettledWork(),false);
   assert.equal(f.saves,2);
   f.savedReadRejected=false;
   f.savedReadReleased=false;
   f.savedReadLost=true;
   assert.equal((await save('released-save'))._meta.loginomFields.step.outcome,'completed');
   f.savedReadDocumentLost=true;
   const restart=await save('restart-save');
   assert.equal(JSON.parse(restart.content[0].text).error.code,'SAVED_PACKAGE_READ_RESTART_REQUIRED');
   assert.equal(restart._meta.loginomFields.step.outcome,'not_applied');
   assert.equal(bridge.hasReadCleanupPending(),true);
   assert.equal(bridge.hasUnsettledWork(),false);
   assert.equal(f.saves,3);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

test('storage return refusal is only an extra MCP text block',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'storage-return-bridge-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario:'storage-return',events:[],catalog,storageReturn:'refused'};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2'},session);
  const client=new AgentClient({name:'test',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  try{
    await bridge.server.connect(b);await client.connect(a);
    assert.notEqual((await client.callTool({name:'dock_prepare',arguments:{}})).isError,true);
    for(const [name,action_key,output,args] of [
      ['dock_storage_source','storage.source',{source:{server_source_ref:'file-ref'}},{path:'/test-2/full.csv'}],
      ['dock_storage_list','storage.list',{entries:[{server_source_ref:'file-ref'}]},{path:'/test-2'}],
      ['dock_storage_download_wait','storage.download',{path:'/cache/full.csv'},{timeout_ms:1000}],
    ]){
      f.storageReceipt={result_version:'user-v1',operation_id:'storage',status:'SUCCEEDED',action_key,
        effect_possible:false,cleanup_complete:true,output};
      const reply=await client.callTool({name,arguments:{operation_id:'storage',...args}});
      assert.deepEqual(reply.structuredContent,f.storageReceipt);
      assert.deepEqual(reply.content,[{type:'text',text:JSON.stringify(f.storageReceipt)},
        {type:'text',text:'The original workflow tab was not restored, so call dock_prepare(intent="existing_workflow") before Save.'}]);
    }
  }finally{await client.close();await bridge.close();}
});

const cases=['success','unprepared','no-save','native-blocked','busy','dirty-after-save','state-unavailable'];
const productCases=['product-success','product-unsettled','product-gate-unsettled','product-native-blocked','product-evidence-directory','product-journal-directory','product-no-save','product-multiple-paths','product-busy','product-native-error','product-native-malformed'];
for(const mode of ['isolated','product','normal'])for(const scenario of mode==='isolated'?cases:mode==='product'?productCases:[...cases,
  'latest-same-path','older-save-retry','inspected-older-save','failed-new-save','mutated-after-save',
  'foreign-path','foreign-account','discard-receipt','changed-document','normal-evidence-directory','normal-journal-directory','normal-slow-receipt',
  'normal-receipt-rename-error','normal-receipt-rename-stalled','probe-terminal-stage-error','probe-terminal-stage-stalled',
  'terminal-rename-ack-delayed','terminal-rename-ack-failed','terminal-rename-stalled','terminal-rename-error',
  'terminal-rename-witness-eio','terminal-rename-witness-stalled','terminal-rename-both-witnesses-stalled','terminal-rename-ack-after-deadline','terminal-rename-commit-after-deadline',
  'terminal-final-journal-eio','terminal-final-receipt-eio','terminal-final-files-stalled',
  'terminal-final-journal-stalled','terminal-final-journal-ack-stalled','terminal-final-journal-revocation-stalled'])test(mode+' shutdown lifecycle: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-bridge-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario,events:[],busy:false,saves:0,path,receipts:new Map(),catalog};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){f.events.push('release-uploads');}}};
  let bridge,client;
  try{
    bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
      mode:'executor-replay',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
      loginomUrl:'http://loginom.invalid/app',replayBootstrap:mode!=='product',replayLoginUser:mode==='product'?null:'test-2',
      ...(mode==='product'?{resultProfile:'user-v1'}:mode==='normal'?{closeSavedPackageOnShutdown:true}:{acceptanceCleanupPackage:path})},session);
    client=new AgentClient({name:'test',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    if(scenario!=='unprepared'){
      const prep=await client.callTool({name:'dock_prepare',arguments:{}});assert.notEqual(prep.isError,true,JSON.stringify(prep));
      if(!scenario.endsWith('no-save')){
        const saved=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path},operation_id:'own-save'}});
        const values=saved.content.filter(c=>c.type==='text').map(c=>{try{return JSON.parse(c.text);}catch{return {};}});
        assert.equal(values[0].status,'SUCCEEDED');if(!scenario.startsWith('product-'))assert.deepEqual(values[0].output,{package_ref:{path,active_identity:path}});
        const advice=values.find(v=>v.kind==='dock_saved_package_state');assert.ok(advice);
        assert.equal(advice.modified,scenario==='state-unavailable'?null:scenario==='dirty-after-save');
        if(scenario==='dirty-after-save'){
          assert.equal(advice.next_step.arguments.action_key,'package.save_checkpoint');assert.equal(advice.next_step.arguments.parameters.path,path);
          const second=await client.callTool({name:advice.next_step.tool,arguments:{...advice.next_step.arguments,operation_id:'own-save-2'}});
          const clean=second.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}}).find(v=>v.kind==='dock_saved_package_state');
          assert.equal(clean.modified,false);assert.equal(clean.next_step,undefined);assert.equal(f.saves,2);
        }
      }
    }
    let expectedSave=scenario==='dirty-after-save'?'own-save-2':'own-save';
    if(['latest-same-path','older-save-retry','inspected-older-save'].includes(scenario)){
      const newer=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_as',parameters:{path:secondPath},operation_id:'newer-save'}});
      assert.notEqual(newer.isError,true,JSON.stringify(newer));expectedSave='newer-save';
      if(scenario==='latest-same-path'){
        await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path},operation_id:'latest-save'}});expectedSave='latest-save';
      }
      if(scenario==='older-save-retry')await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path},operation_id:'own-save'}});
      if(scenario==='inspected-older-save')await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'own-save'}});
    }
    if(scenario==='failed-new-save')await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_as',parameters:{path:secondPath},operation_id:'failed-save'}});
    if(scenario==='changed-document')session.metadata.workspacePreparation.state.document_id='other-doc';
    if(scenario==='product-multiple-paths'){
      const second=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path:'/test-2/packages/second.lgp'},operation_id:'own-save-2'}});
      assert.notEqual(second.isError,true,JSON.stringify(second));
    }
    f.busy=scenario.endsWith('busy');f.unsettled=scenario==='product-unsettled';f.workChecks=0;
    if(scenario.endsWith('evidence-directory'))await mkdir(join(directory,mode==='normal'?'saved-package-cleanup.json':'package-cleanup.json'));
    if(scenario.endsWith('journal-directory')){
      await rm(join(directory,'execution-events.jsonl'));await mkdir(join(directory,'execution-events.jsonl'));
    }
    const receiptPath=join(directory,mode==='normal'?'saved-package-cleanup.json':'package-cleanup.json');
    if(scenario==='normal-slow-receipt'){
      const release=Promise.withResolvers(), written=Promise.withResolvers();
      let writeStarted=false;
      f.writeCleanupReceipt=(file,data)=>{
        if(!isCleanupReceipt(file,receiptPath)||JSON.parse(data).status!=='SUCCEEDED')return;
        writeStarted=true;
        const lateWrite=release.promise.then(()=>writeFile(file,data,{mode:0o600}));
        lateWrite.then(written.resolve,written.reject);
        return lateWrite;
      };
      const closing=bridge.close({deadline:Date.now()+1000});
      let timer;
      try{
        const result=await Promise.race([closing,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('Close waits for a slow receipt after its deadline')),2000);
        })]);
        assert.equal(writeStarted,true);
        assert.equal(result.browser_transport_closed,true);
        assert.equal(result.package_cleanup.status,'BLOCKED');
        assert.equal(result.package_cleanup.audit_error?.code,'CLEANUP_AUDIT_DEADLINE');
      }finally{
        clearTimeout(timer);
        release.resolve();
        if(writeStarted)await written.promise;
        await closing;
      }
      const receipt=await readFile(receiptPath,'utf8').then(JSON.parse,error=>{if(error.code!=='ENOENT')throw error;});
      assert.notEqual(receipt?.status,'SUCCEEDED');
      const journal=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(journal.some(row=>row.event==='managed_saved_package_cleanup'&&row.cleanup?.status==='SUCCEEDED'),false);
      return;
    }
    if(scenario.startsWith('terminal-rename-')){
      const journalPath=join(directory,'execution-events.jsonl');
      const original=await readFile(journalPath,'utf8');
      let preparationPath;
      const renameReached=Promise.withResolvers(), release=Promise.withResolvers();
      const stalled=scenario==='terminal-rename-stalled';
      const failed=scenario==='terminal-rename-error';
      const ackFailed=scenario==='terminal-rename-ack-failed';
      const lateCommit=scenario==='terminal-rename-commit-after-deadline';
      const committed=!failed&&!stalled&&!lateCommit;
      const revokeReached=Promise.withResolvers(), resumeRevoke=Promise.withResolvers();
      let revocation;
      if(lateCommit){
        f.revokeCleanupDraft=file=>{
          if(!file.startsWith(journalPath+'.'))return;
          revokeReached.resolve();
          revocation=resumeRevoke.promise.then(()=>unlinkFile(file));
          return revocation;
        };
      }
      if(scenario==='terminal-rename-witness-eio'){
        f.observeCleanupJournal=file=>file===preparationPath?
          Promise.reject(Object.assign(Error('Journal observation failed'),{code:'EIO'})):undefined;
      }
      if(scenario==='terminal-rename-witness-stalled'){
        f.revokeCleanupDraft=file=>file.startsWith(journalPath+'.')?release.promise.then(()=>unlinkFile(file)):undefined;
      }
      const lateAck=scenario==='terminal-rename-ack-after-deadline';
      const bothStalled=lateAck||scenario==='terminal-rename-both-witnesses-stalled';
      const metadataStarted=Promise.withResolvers(), unlinkStarted=Promise.withResolvers();
      if(bothStalled){
        f.observeCleanupJournal=file=>{
          if(file!==preparationPath)return;
          metadataStarted.resolve();
          return new Promise(()=>{});
        };
        f.revokeCleanupDraft=file=>{
          if(!file.startsWith(journalPath+'.'))return;
          unlinkStarted.resolve();
          return new Promise(()=>{});
        };
      }
      let publication, settledJournal;
      f.renameCleanupReceipt=(from,to)=>{
        if(from.endsWith('.ready') || (to!==journalPath && !to.startsWith(journalPath+'.')))return;
        preparationPath=to;
        publication=(async()=>{
          if(committed)await renameFile(from,to);
          renameReached.resolve();
          await release.promise;
          if(stalled||lateCommit)await renameFile(from,to);
          if(ackFailed||failed)throw Object.assign(Error('Journal publication reply failed'),{code:'EIO'});
        })();
        return publication;
      };
      t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
      t.mock.method(performance,'now',()=>Date.now());
      const closing=bridge.close({deadline:Date.now()+1000,closeOuterBrowser:async()=>{f.events.push('outer-browser-close');}});
      try{
        await Promise.race([renameReached.promise,closing.then(()=>assert.fail('Close skipped terminal publication'))]);
        assert.deepEqual(f.events.filter(event=>['package-cleanup','browser-close','outer-browser-close'].includes(event)),
          ['package-cleanup','browser-close','outer-browser-close']);
        if(ackFailed||failed)release.resolve();
        else t.mock.timers.tick(900);
        if(bothStalled){
          await Promise.race([Promise.all([metadataStarted.promise,unlinkStarted.promise]),
            closing.then(()=>assert.fail('Close skipped publication checks'))]);
          if(lateAck)t.mock.timers.tick(101);
          else{
            t.mock.timers.tick(40);
            release.resolve();
            await publication;
          }
        }
        if(lateCommit){
          await Promise.race([revokeReached.promise,closing.then(()=>assert.fail('Close skipped draft revocation'))]);
          t.mock.timers.tick(101);
        }
        const result=await closing;
        const cleanup=result.package_cleanup;
        if(lateAck||lateCommit){
          assert.equal(result.browser_transport_closed,true);
          assert.equal(cleanup.status,'BLOCKED');
          assert.equal(cleanup.audit_error?.code,'CLEANUP_AUDIT_DEADLINE');
          const journalBefore=await readFile(journalPath,'utf8');
          const receipt=await readFile(receiptPath,'utf8').then(JSON.parse,error=>{if(error.code!=='ENOENT')throw error;});
          assert.notEqual(receipt?.status,'SUCCEEDED');
          release.resolve();
          await publication;
          await new Promise(resolve=>setImmediate(resolve));
          const journalAfter=await readFile(journalPath,'utf8');
          t.diagnostic(JSON.stringify({reply:cleanup.status,audit:cleanup.audit_error?.code,receipt:receipt?.status??'missing',
            journalBefore:journalBefore===original?'unchanged':'changed',journalAfter:journalAfter===original?'unchanged':'changed'}));
          assert.equal(journalBefore,original,'an unconfirmed audit changed the journal before the reply');
          assert.equal(journalAfter,original,'an unconfirmed audit changed the journal after the reply');
          return;
        }
        assert.equal(result.browser_transport_closed,true);
        assert.equal(cleanup.status,committed?'SUCCEEDED':'BLOCKED');
        assert.equal(cleanup.audit_error?.code,committed?undefined:failed?'CLEANUP_AUDIT_WRITE_FAILED':'CLEANUP_AUDIT_DEADLINE');
        assert.deepEqual(JSON.parse(await readFile(receiptPath,'utf8')),cleanup);
        settledJournal=await readFile(journalPath,'utf8');
        if(committed){
          assert.ok(settledJournal.startsWith(original),'publication changed earlier evidence');
          const terminal=settledJournal.slice(original.length).trim().split('\n').map(JSON.parse);
          assert.equal(terminal.length,1);
          assert.equal(terminal[0].event,'managed_saved_package_cleanup');
          assert.deepEqual(terminal[0].cleanup,cleanup);
        }else assert.equal(settledJournal,original,'an unpublished result changed the journal');
      }finally{
        release.resolve();
        await publication?.catch(()=>{});
        resumeRevoke.resolve();
        await revocation?.catch(()=>{});
        await closing;
      }
      assert.equal(await readFile(journalPath,'utf8'),settledJournal,'late acknowledgement changed the journal after the reply');
      return;
    }
    if(scenario.startsWith('terminal-final-')){
      const journalPath=join(directory,'execution-events.jsonl');
      const original=await readFile(journalPath,'utf8');
      const stalled=scenario.endsWith('-stalled');
      const revocationStalled=scenario.endsWith('-revocation-stalled');
      const acknowledgementStalled=scenario.endsWith('-ack-stalled')||revocationStalled;
      const failing=scenario.includes('-journal-')?journalPath:receiptPath;
      const reached=Promise.withResolvers(), release=Promise.withResolvers();
      const pending=[], writes=[];
      if(revocationStalled)f.revokeCleanupDraft=file=>file.startsWith(journalPath+'.')&&file.endsWith('.ready')?
        new Promise(()=>{}):undefined;
      f.renameCleanupReceipt=(from,to)=>{
        if(!from.endsWith('.ready')||![journalPath,receiptPath].includes(to))return;
        writes.push(to);
        if(!stalled&&to===failing){
          reached.resolve();
          return Promise.reject(Object.assign(Error('Final audit rename failed'),{code:'EIO'}));
        }
        if(!stalled||(to!==failing&&scenario!=='terminal-final-files-stalled'))return;
        const write=(async()=>{
          if(acknowledgementStalled)await renameFile(from,to);
          reached.resolve();
          await release.promise;
          if(!acknowledgementStalled)await renameFile(from,to);
        })();
        pending.push(write);
        return write;
      };
      t.mock.timers.enable({apis:['Date','setTimeout'],now:Date.now()});
      t.mock.method(performance,'now',()=>Date.now());
      const closing=closeManagedResources({bridge,browser:{
        close:async()=>{f.events.push('outer-browser-close');},
      }},new Set(),{deadline:Date.now()+1000}).then(()=>'ACK',error=>error.audit_error?.code??error.message);
      try{
        await Promise.race([reached.promise,closing.then(()=>assert.fail('Close skipped the affected write'))]);
        assert.deepEqual(f.events.filter(event=>['package-cleanup','browser-close','outer-browser-close'].includes(event)),
          ['package-cleanup','browser-close','outer-browser-close']);
        if(stalled)t.mock.timers.tick(980);
        const ipc=await closing;
        const journal=await readFile(journalPath,'utf8');
        const receipt=await readFile(receiptPath,'utf8').then(JSON.parse,error=>{if(error.code!=='ENOENT')throw error;});
        const {package_cleanup:cleanup}=await bridge.close();
        t.diagnostic(JSON.stringify({ipc,status:cleanup.status,journal:journal===original?'unchanged':'changed',
          receipt:receipt?.status??'missing'}));
        assert.equal(ipc,stalled?'CLEANUP_AUDIT_DEADLINE':'CLEANUP_AUDIT_WRITE_FAILED');
        assert.equal(cleanup.status,'BLOCKED');
        assert.deepEqual(receipt,cleanup);
        assert.equal(journal,original);
        assert.deepEqual(writes,failing===receiptPath?[receiptPath]:[receiptPath,journalPath]);
      }finally{
        release.resolve();
        await Promise.allSettled(pending);
        await closing;
      }
      assert.equal(await readFile(journalPath,'utf8'),original,'late rename changed the journal after the reply');
      assert.equal(JSON.parse(await readFile(receiptPath,'utf8')).status,'BLOCKED','late rename changed the receipt after the reply');
      return;
    }
    if(scenario.startsWith('probe-terminal-stage-')){
      const stalled=scenario.endsWith('-stalled'), release=Promise.withResolvers();
      const journalPath=join(directory,'execution-events.jsonl');
      const original=await readFile(journalPath,'utf8');
      let observed, lateStage;
      f.beforeStageJournal=async file=>{
        assert.equal(file,journalPath);
        observed=await readFile(journalPath,'utf8');
        if(!stalled)throw Object.assign(Error('Terminal journal staging failed'),{code:'EIO'});
        lateStage=release.promise;
        return lateStage;
      };
      if(stalled)f.writeCleanupReceipt=(_file,data,options)=>{
        if(JSON.parse(data).audit_error?.code!=='CLEANUP_AUDIT_DEADLINE')return;
        // Reserve time for starting the separate writer even under load.
        return new Promise(resolve=>setTimeout(resolve,150)).then(()=>auditWriter.writeAuditFile(options));
      };
      const started=performance.now();
      const closing=bridge.close({deadline:Date.now()+1000});
      let timer;
      try{
        const result=await Promise.race([closing,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('Close waits for journal staging after its deadline')),2000);
        })]);
        const code=stalled?'CLEANUP_AUDIT_DEADLINE':'CLEANUP_AUDIT_WRITE_FAILED';
        assert.equal(result.browser_transport_closed,true);
        assert.equal(result.package_cleanup.status,'BLOCKED');
        assert.equal(result.package_cleanup.audit_error?.code,code);
        assert.deepEqual(JSON.parse(await readFile(receiptPath,'utf8')),result.package_cleanup);
        t.diagnostic('Close refused after '+Math.round(performance.now()-started)+' ms');
        assert.equal(await readFile(journalPath,'utf8'),original,'a refused terminal event changed the journal');
        assert.equal(observed,original,'terminal success was visible before staging completed');
      }finally{
        clearTimeout(timer);
        release.resolve();
        await lateStage;
        await closing;
      }
      assert.equal(await readFile(journalPath,'utf8'),original,'late journal staging published a refused terminal event');
      return;
    }
    if(scenario.startsWith('normal-receipt-rename-')){
      const stalled=scenario.endsWith('-stalled'), release=Promise.withResolvers();
      let attempted=false, lateRename;
      f.renameCleanupReceipt=(from,to)=>{
        if(attempted||from.endsWith('.ready')||(to!==receiptPath&&!to.startsWith(receiptPath+'.')))return;
        attempted=true;
        if(!stalled)return Promise.reject(Object.assign(Error('Receipt publication failed'),{code:'EIO'}));
        lateRename=release.promise.then(()=>renameFile(from,to));
        return lateRename;
      };
      const started=performance.now();
      const closing=bridge.close({deadline:Date.now()+1000});
      let timer;
      try{
        const result=await Promise.race([closing,new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error('Close waits for receipt publication after its deadline')),2000);
        })]);
        assert.equal(attempted,true);
        assert.equal(result.browser_transport_closed,true);
        assert.equal(result.package_cleanup.status,'BLOCKED');
        assert.equal(result.package_cleanup.audit_error?.code,stalled?'CLEANUP_AUDIT_DEADLINE':'CLEANUP_AUDIT_WRITE_FAILED');
        t.diagnostic('Close refused after '+Math.round(performance.now()-started)+' ms');
      }finally{
        clearTimeout(timer);
        release.resolve();
        await lateRename?.catch(()=>{});
        await closing;
      }
      const records=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(records.some(row=>row.event==='managed_saved_package_cleanup'&&row.cleanup?.status==='SUCCEEDED'),false);
      const receipt=JSON.parse(await readFile(receiptPath,'utf8'));
      assert.equal(receipt.status,'BLOCKED');
      assert.equal(receipt.audit_error?.code,stalled?'CLEANUP_AUDIT_DEADLINE':'CLEANUP_AUDIT_WRITE_FAILED');
      return;
    }
    const first=bridge.close();assert.equal(bridge.close(),first);const result=await first;
    if(scenario==='normal-evidence-directory'){
      const journal=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(journal.some(row=>row.event==='managed_saved_package_cleanup'&&row.cleanup?.status==='SUCCEEDED'),false);
    }
    if(scenario.endsWith('evidence-directory')||scenario.endsWith('journal-directory')){
      assert.equal(result.package_cleanup.status,'BLOCKED');assert.equal(result.package_cleanup.reason,'CLEANUP_EVIDENCE_UNCONFIRMED');
      assert.equal(result.browser_transport_closed,true);assert.equal(f.events.includes('browser-close'),true);return;
    }
    if(['product-no-save','product-multiple-paths'].includes(scenario)){
      assert.equal(result.package_cleanup,undefined);assert.equal(result.browser_transport_closed,true);
      assert.equal(f.events.includes('package-cleanup'),false);
      await assert.rejects(readFile(join(directory,'package-cleanup.json'),'utf8'),{code:'ENOENT'});return;
    }
    const receipt=JSON.parse(await readFile(join(directory,mode==='normal'?'saved-package-cleanup.json':'package-cleanup.json'),'utf8'));
    if(['product-native-blocked','product-native-error','product-native-malformed'].includes(scenario)){
      assert.equal(receipt.status,'BLOCKED');assert.equal(result.package_cleanup.status,'BLOCKED');
      assert.equal(result.browser_transport_closed,true);assert.equal(f.events.includes('package-cleanup'),true);return;
    }
    if(['product-unsettled','product-gate-unsettled','product-busy'].includes(scenario)){
      assert.equal(receipt.status,'BLOCKED');assert.equal(result.browser_transport_closed,true);
      assert.equal(f.events.includes('package-cleanup'),false);return;
    }
    if(mode==='normal'){
      assert.equal(receipt.policy,'last_confirmed_own_save');
      assert.equal(receipt.package_path,scenario==='unprepared'||scenario==='no-save'?null:f.path);
      assert.equal(receipt.save_operation_id,scenario==='unprepared'||scenario==='no-save'?null:expectedSave);
      await assert.rejects(readFile(join(directory,'package-cleanup.json')),{code:'ENOENT'});
      const journal=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
      assert.equal(journal.filter(row=>row.event==='managed_saved_package_cleanup').length,1);
      assert.equal(journal.some(row=>row.event==='isolated_package_cleanup'),false);
    }
    if(['success','unprepared','dirty-after-save','state-unavailable','product-success','latest-same-path','older-save-retry','inspected-older-save','failed-new-save'].includes(scenario)){
      assert.equal(result.browser_transport_closed,true);assert.equal(result.clipboard_leases_retained,0);
      assert.equal(receipt.status,scenario!=='unprepared'?'SUCCEEDED':'SKIPPED_UNPREPARED');
      if(scenario!=='unprepared')assert.ok(f.events.indexOf('package-cleanup')<f.events.indexOf('browser-close'));
      else assert.equal(f.events.includes('package-cleanup'),false);
      assert.ok(f.events.indexOf('browser-close')<f.events.indexOf('release-uploads'));
    }else{
      assert.equal(result.browser_transport_closed,mode==='normal');assert.equal(receipt.status,'BLOCKED');
      assert.equal(f.events.includes('browser-close'),mode==='normal');assert.equal(f.events.includes('release-uploads'),mode==='normal');
      assert.equal(f.events.includes('package-cleanup'),!['no-save','busy','changed-document'].includes(scenario));
    }
    assert.equal(f.events.filter(e=>e==='package-cleanup').length,['unprepared','no-save','busy','changed-document'].includes(scenario)?0:1);
    if(f.cleanupOptions){
      assert.equal(f.cleanupOptions.packagePath,f.path);assert.equal(f.cleanupOptions.diagnosticDiscard,false);
      assert.equal(f.cleanupOptions.diagnosticReadOnly,false);assert.equal(f.cleanupOptions.sessionId,'own-session');
      assert.equal(f.cleanupOptions.documentId,'own-doc');assert.equal(f.cleanupOptions.account,'test-2');
    }
  }finally{try{await client?.close();await bridge?.close();}finally{await rm(directory,{recursive:true,force:true});}}
});

test('user-v1 Save inspection keeps its pending receipt through both delivery routes',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'save-inspect-delivery-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
 const operation_id='pending-save',nodes=Array.from({length:117},(_,i)=>'Узел_'+i+'_'+ 'Данные'.repeat(60));
 const outcome={operation_id,status:'AMBIGUOUS',action_key:'package.save_as',effect_possible:true,cleanup_complete:true,output:{},
  trace:[{event:'saved_graph_mismatch',expected_graph:{nodes,ports:[],links:[]},actual_graph:{nodes,ports:[],links:[]}}]};
 const f=current={scenario:'success',events:[],saves:0,path,receipts:new Map(),catalog,
  inspection:{operation_id,status:'SUCCEEDED',action_key:'operation.inspect',output:{state:'pending',outcome}}};
 const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
  metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},artifactStore:{list:()=>[],async releaseUploads(){}}};
 const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
  mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
  loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2'},session);
 const client=new AgentClient({name:'save-inspect-delivery',version:'1'});
 try{
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  await client.callTool({name:'dock_prepare',arguments:{}});
  const args={operation_id};
  for(const reply of [await client.callTool({name:'dock_operation_inspect',arguments:args}),
   await bridge.inspectWithoutRecovery(args,{signal:AbortSignal.timeout(10000)})]){
   assert.ok(!reply.isError,reply.content[0].text);
   assert.ok(Buffer.byteLength(JSON.stringify(reply),'utf8')<=46000);
   const value=JSON.parse(reply.content[0].text);
   assert.equal(value.output.state,'pending');
   const {trace,...receipt}=outcome;
   assert.deepEqual(value.output.outcome,receipt);
  }
  assert.equal(f.saves,0);
 }finally{try{await client.close();}finally{await bridge.close();}}
});

for(const profile of ['executor','user-v1'])for(const action of ['package.save_checkpoint','package.save_as'])for(const fault of ['none','transport','identity'])for(const normalized of [true,false])
test('verified reopened Save keeps its successful receipt when workspace binding fails: '+profile+' '+action+' '+fault+' '+normalized,async t=>{
 const directory=await mkdtemp(join(tmpdir(),'normalized-save-bind-'));
 const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
 const f=current={scenario:'normalized',events:[],saves:0,path,receipts:new Map(),catalog,normalized,verifiedReopen:true,
  bindingError:fault==='transport',rebind:fault==='identity'?{workflow_ref:{workflow_id:'foreign-workflow'}}:{}};
 const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
  metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},artifactStore:{list:()=>[],async releaseUploads(){}}};
 const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
  mode:'executor-replay',...(profile==='user-v1'?{resultProfile:profile}:{}),apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
  loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2'},session);
 const client=new AgentClient({name:'normalized-save-bind',version:'1'});
 try{
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  await client.callTool({name:'dock_prepare',arguments:{}});
  const originalOperation = session.metadata.workspacePreparation.operation_id;
  const document = {};
  const originalPackage = {PackageFileName:secondPath,Package:{}};
  const savedPackage = {PackageFileName:path,Package:{}};
  const nativeSession = {IsPackageModified:async proxy=>proxy===originalPackage.Package};
  const connection = {Connected:true,UserName:'test-2',Session:nativeSession};
  const snapshot = busy => bridge.packageState({
    url:()=> 'http://loginom.invalid/app',
    isClosed:()=>false,
    evaluate:(read,input)=>{
      // The old receipt can still find the original package in the inventory.
      const packageNode = input.operationId===originalOperation ? originalPackage : savedPackage;
      const receipt = {phase:'verified',request:JSON.stringify({session:'own-session'}),
        packageNode,stepSession:{connection,nativeSession}};
      const FMapTree = {FServerConnection:connection,PackageNodes:{Count:2,Items:i=>[originalPackage,savedPackage][i]}};
      return vm.runInNewContext(`(${read})(input)`, {
        document,input,setTimeout,clearTimeout,location:{origin:'http://loginom.invalid'},
        bg:{app:{Version:target.loginom_build,Application:{FInstance:{FMainForm:{FMapTree}}}}},
        __loginomDockPreparationV1:{document,id:'own-doc',receipts:new Map([[input.operationId,receipt]])},
      });
    },
  },busy);
  if(action==='package.save_as'){
    const before = await snapshot(false);
    assert.equal(before.path,secondPath);
    assert.equal(before.modified,true);
    assert.equal(before.lastSave,null);
  }
  const reply=await client.callTool({name:'dock_action_run',arguments:{action_key:action,parameters:{path},operation_id:'own-save'}});
  assert.notEqual(reply.isError,true,JSON.stringify(reply));
  const parts=reply.content.filter(c=>c.type==='text'&&c.text.startsWith('{')).map(c=>JSON.parse(c.text));
  assert.equal(parts[0].status,'SUCCEEDED');assert.equal(parts[0].operation_id,'own-save');assert.equal(f.saves,1);
  const advice=parts.find(p=>p.kind==='dock_saved_package_workspace');assert.ok(advice);
  if(fault==='none'){
   assert.equal(advice.workflow_ref.workflow_id,'own-workflow');
   assert.equal(session.metadata.workflowRef.tab_tid,f.activeTab);
   assert.equal(session.metadata.workspacePreparation.state.workflow_ref.tab_tid,f.activeTab);
  }
  else{
   assert.equal(advice.state,'unbound');assert.match(advice.instruction,/do not repeat.*Save/i);
   assert.equal(advice.next_step.tool,'dock_prepare');assert.equal(advice.next_step.arguments.intent,'existing_workflow');
   assert.equal(advice.next_step.arguments.workflow_ref.document_id,'own-doc');
   assert.equal(advice.next_step.arguments.workflow_ref.tab_tid,f.activeTab);
   if(action==='package.save_as'){
    const busy = await snapshot(true);
    assert.equal(busy.lastSave?.path,path);
    assert.ok(Number.isFinite(busy.lastSave?.confirmedAt));
    assert.deepEqual(busy,{open:null,path:null,modified:null,modifiedDetectedAt:null,
      lastSave:busy.lastSave,staleForSeconds:null,targetId:null});
    assert.deepEqual(await snapshot(false),busy);
   }
   f.bindingError=false;f.rebind={};
   const prepared=await client.callTool({name:advice.next_step.tool,arguments:advice.next_step.arguments});
   assert.notEqual(prepared.isError,true,JSON.stringify(prepared));assert.equal(f.saves,1);
  }
  if(action==='package.save_as'){
   const rebound = await snapshot(false);
   assert.equal(rebound.path,path);
   assert.equal(rebound.modified,false);
   assert.equal(rebound.lastSave?.path,path);
  }
 }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

for(const fault of ['none','transport'])test('ambiguous reopen then confirmed overwrite rebinds workspace and shutdown: '+fault,async t=>{
 const directory=await mkdtemp(join(tmpdir(),'ambiguous-reopen-cleanup-'));
 const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
 const f=current={scenario:'ambiguous-reopen',events:[],saves:0,path,receipts:new Map(),catalog,recovered:true,bindingError:fault==='transport'};
 const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
  metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},artifactStore:{list:()=>[],async releaseUploads(){}}};
 const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
  mode:'executor-replay',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
  loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
 const client=new AgentClient({name:'ambiguous-reopen-cleanup',version:'1'});
 try{
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  await client.callTool({name:'dock_prepare',arguments:{}});
  const first=JSON.parse((await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path},operation_id:'ambiguous-save'}})).content[0].text);
  assert.equal(first.status,'AMBIGUOUS');assert.equal(session.metadata.workflowRef.tab_tid,'own-tab');
  const second=JSON.parse((await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'},operation_id:'confirmed-save'}})).content[0].text);
  assert.equal(second.status,'SUCCEEDED');assert.equal(second.output.reopened,false);
  assert.equal(f.bindAttempts,1,'a confirmed recovery must attempt bindOpenOnly');
  assert.equal(session.metadata.workflowRef.tab_tid,fault==='none'?f.activeTab:'own-tab');
  f.bindingError=false;
  await bridge.close();
  const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
  assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify(cleanup));
  assert.equal(cleanup.package_closed,true);assert.equal(cleanup.logged_out,true);
  assert.equal(cleanup.save_operation_id,'confirmed-save');assert.equal(f.cleanupOptions.tabTid,f.activeTab);
 }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

for(const scenario of ['different graph','matching graph','matching graph with replacement',
  'checkpoint control','checkpoint replaced before reread','Save As replaced before reread','inspect after replacement','replay after replacement',
  'replay with an mtime change','replay with unsaved edits','replay becomes dirty during readback',
  'replay dirty draft file changed before replay','replay dirty draft file changed after replay',
  'replay dirty draft file version unavailable','replay dirty draft file unchanged',
  'replay dirty created package file changed during replay readback','separate copy','separate copy after lost binding',
  'separate copy after lost binding with replacement','P4a inspect confirms first checkpoint',
  'P4b replay confirms first checkpoint','P6 inspect confirms first checkpoint after replacement','dirty after verified Save As',
  'dirty after replacing saved bytes','dirty after unverified Save As','dirty after preparing again','dirty across runtime restart',
  'PROBE2 direct','PROBE2 inspect','PROBE2 replay',
  'restart after recovering first checkpoint binding','restart after inspected first checkpoint',
  'restart after inspected Save As in place','replacement after restart requires a copy',
  'Save As from a verified reopened tab','Save As from a verified reopened tab after a disk change',
  'legacy unverified Save requires a copy','legacy unbound file version requires a copy',
  'Save As inspect with different bytes at the first observation',
  'Save As inspect with different bytes at confirmation','Save As inspect without version evidence',
  'what to do after an unverified replacement refusal'])
test('checkpoint access for an agent-created package: '+scenario,async t=>{
  const confirmation=scenario.startsWith('P4b')?'replay':scenario.startsWith('P4a')||scenario.startsWith('P6')?'inspect':null;
  const restartConfirmation=scenario.startsWith('PROBE2 ')?scenario.slice('PROBE2 '.length):null;
  const restartAfterBinding=scenario==='restart after recovering first checkpoint binding';
  const differentBytesAtFirstObservation=scenario==='Save As inspect with different bytes at the first observation';
  const differentBytesAtConfirmation=scenario==='Save As inspect with different bytes at confirmation';
  const missingSaveVersion=scenario==='Save As inspect without version evidence';
  const inspectUnverifiedSaveAs=missingSaveVersion||differentBytesAtFirstObservation||differentBytesAtConfirmation;
  const inspectSaveAs=scenario==='restart after inspected Save As in place'||inspectUnverifiedSaveAs;
  const inspectCheckpoint=scenario==='restart after inspected first checkpoint';
  const inspectAfterSave=inspectSaveAs||inspectCheckpoint;
  const firstCheckpointControl=scenario==='separate copy';
  const legacyFileVersion=scenario==='legacy unbound file version requires a copy';
  const legacyRecord=legacyFileVersion||scenario==='legacy unverified Save requires a copy';
  const replacementAfterRestart=scenario==='replacement after restart requires a copy';
  const saveFromReopenedTab=scenario.startsWith('Save As from a verified reopened tab');
  const diskChangeWithOpenTab=scenario==='Save As from a verified reopened tab after a disk change';
  const saveAsAdvice=scenario==='what to do after an unverified replacement refusal';
  const replacedBeforeInspection=scenario.startsWith('P6');
  const replacedBeforeDirtyCheckpoint=scenario==='dirty after replacing saved bytes';
  const mismatch=scenario==='different graph', dirty=scenario.startsWith('dirty'), separate=scenario.startsWith('separate copy')||!!confirmation;
  const replayAfterReplacement=scenario==='replay after replacement';
  const replayMtime=scenario==='replay with an mtime change';
  const replayDirty=scenario==='replay with unsaved edits'||scenario==='replay becomes dirty during readback';
  const dirtyDraftReplay=scenario.startsWith('replay dirty draft file');
  const dirtyCreatedReplacement=scenario==='replay dirty created package file changed during replay readback';
  const dirtyReplayConflict=dirtyDraftReplay||dirtyCreatedReplacement;
  const checkpointProbe=replayAfterReplacement||replayMtime||replayDirty||dirtyReplayConflict
    ||['checkpoint control','checkpoint replaced before reread','inspect after replacement'].includes(scenario);
  const replaceBeforeSaveAsRead=scenario==='Save As replaced before reread';
  const graphReadback=checkpointProbe||replaceBeforeSaveAsRead
    ||['different graph','matching graph','matching graph with replacement'].includes(scenario);
  const replacedAfterConfirmation=scenario==='matching graph with replacement';
  const lostBinding=restartAfterBinding||saveAsAdvice||scenario.startsWith('separate copy after lost binding');
  const replacedBeforeBinding=scenario==='separate copy after lost binding with replacement';
  const directory=await mkdtemp(join(tmpdir(),'own-save-restart-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const moduleId='27cb94a9-f6e9-35ff-80b7-bc7d01ba6aa7';
  const calculatorId='9cfc49f4-987a-43bf-920f-5f2b81f0b893';
  const calculator={id:calculatorId,label:'Calculator'};
  async function packageBytes(editor) {
    const archive=new ZipWriter(new Uint8ArrayWriter(),{useWebWorkers:false});
    await archive.add('PackageIndex.xml',new TextReader('<PackageIndex><Units><Item BasePath="Unit_0"><Unit XMLFile="Unit_0/Unit.xml"/><Info XMLFile="Unit_0/Info.xml"/></Item></Units></PackageIndex>'));
    await archive.add('Unit_0/Info.xml',new TextReader(`<Info Guid="${moduleId}" Name="Unit1" DisplayName="Module"/>`));
    const formula=editor==='other'?'amount * 2':editor==='agent'?'amount * 3':'amount * 4';
    await archive.add('Unit_0/Unit.xml',new TextReader(`<Unit xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><WorkFlow>
      <Nodes><Item Guid="${calculatorId}" DisplayName="Calculator"><Component>
      <Engine xsi:type="TBGCalcData"><Expressions><Item Name="amount_double" DataType="dtFloat" Expression="${formula}"/></Expressions></Engine>
      </Component></Item></Nodes></WorkFlow></Unit>`),{level:0});
    return Buffer.from(await archive.close());
  }
  const savedFixture=await packageBytes('agent');
  const differentBytes=differentBytesAtFirstObservation||differentBytesAtConfirmation?await packageBytes('other'):null;
  if(differentBytes)assert.equal(differentBytes.length,savedFixture.length);
  const saveGraph={workflowPath:[moduleId],nodes:[calculator],links:[],modules:[{id:moduleId,name:mismatch?'Unrelated':'Unit1',label:'Module',
    workflow:{nodes:[calculator],serviceNodes:[],links:[],serviceLinks:[]}}]};
  const f=current={scenario:'draft-navigated',events:[],busy:false,saves:0,path,receipts:new Map(),catalog,savedFixture,saveGraph,
    confirmation,restartConfirmation:restartConfirmation||restartAfterBinding||inspectAfterSave||replacementAfterRestart
      ||legacyRecord||firstCheckpointControl||saveFromReopenedTab,
    saveAsInPlace:inspectSaveAs,nativeSavedVersions:new Map(),
    versionInOriginalReceipt:(inspectAfterSave&&!missingSaveVersion)||replacedBeforeInspection,
    loseId:confirmation||inspectAfterSave?'first-save':undefined,
    reopen:dirty||graphReadback,verifiedReopen:dirty||graphReadback,dirtyAfterSaveAs:dirty,
    bindingError:lostBinding||confirmation==='replay'||scenario==='dirty after unverified Save As',
    checkpointInPlace:separate||restartAfterBinding||inspectCheckpoint||saveAsAdvice};
  const config={resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true};
  let serverBytes=savedFixture;
  const serverHash=()=>createHash('sha256').update(serverBytes).digest('hex');
  if(differentBytesAtFirstObservation)
    f.afterNativeSave=()=>{if(f.saves===1)serverBytes=f.savedFixture=differentBytes;};
  if(replacedBeforeBinding||replacedBeforeInspection||replacedBeforeDirtyCheckpoint)
    f.onSave=()=>{serverBytes=f.savedFixture=savedFixture;};
  const packageCopy={file:join(directory,'chat','package-copy.json'),root:'/test-2',storage:{
    digest:async file=>file===path?serverHash():null,
    verifiedVersion:async file=>file===path?{hash:serverHash(),size:serverBytes.length,mtime:'2026-11-27T15:00:00.000Z'}:null,
  }};
  if (replaceBeforeSaveAsRead || scenario==='checkpoint replaced before reread') {
    const replacement=await packageBytes('other');
    assert.equal(replacement.length,savedFixture.length);
    let armed=false;
    const push=f.events.push.bind(f.events);
    const replace=()=>{armed=false;serverBytes=f.savedFixture=replacement;};
    f.onSave=()=>{armed=replaceBeforeSaveAsRead||f.scenario==='opened-clean';};
    f.events.push=(...items)=>{
      if (armed && items[0]==='saved-file') replace();
      return push(...items);
    };
    const storageVersion=packageCopy.storage.verifiedVersion;
    packageCopy.storage.verifiedVersion=async file=>{
      if (armed && replaceBeforeSaveAsRead && file===path) replace();
      return storageVersion(file);
    };
  }
  if (replacedAfterConfirmation) {
    const replacement=await packageBytes('other');
    assert.equal(replacement.length,savedFixture.length);
    assert.notDeepEqual(replacement,savedFixture);
    f.onSavedState=()=>{serverBytes=f.savedFixture=replacement;};
  }
  async function runRuntime(prepare,action,operationId,copy=packageCopy,afterOpen,afterSave,parameters={path}){
    const attempt=await mkdtemp(join(directory,'attempt-'));
    const session={directory:attempt,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
      metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},artifactStore:{list:()=>[],async releaseUploads(){}}};
    const bridge=await createBridge(config,session,{packageCopy:copy});
    const client=new AgentClient({name:'own-save-restart',version:'1'});
    try{
      const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
      const opened=await client.callTool({name:'dock_prepare',arguments:prepare});
      const {workspace}=JSON.parse(opened.content[0].text);
      assert.equal(workspace?.status,'READY',opened.content[0].text);
      await afterOpen?.(client,workspace);
      const reply=await client.callTool({name:'dock_action_run',arguments:{action_key:action,parameters,operation_id:operationId}});
      await afterSave?.(client,reply);
      return JSON.parse(reply.content[0].text);
    }finally{await client.close();await bridge.close();}
  }
  function editNode(client,{document_id,workflow_ref},operation_id){
    return client.callTool({name:'dock_node_apply',arguments:{operation_id,contract_revision:'1.0.0',document_id,
      workflow_ref:{workflow_id:workflow_ref.workflow_id},target:{kind:'new',type:'imports.text'},
      inputs:[],mode:'add_only',parameters:{},finish:'done'}});
  }
  function assertCopyRequired(reply){
    assert.equal(reply.structuredContent?.status,'NOT_APPLIED',JSON.stringify(reply));
    assert.equal(reply.structuredContent.effect_possible,false);
    assert.match(reply.structuredContent.error?.message??'',/copy_for_edit:true/);
  }
  const followupAllowed=scenario==='dirty after verified Save As';
  const open={intent:'open_package',package_path:path};
  const finishSave=dirty&&scenario!=='dirty across runtime restart'?async(client,reply)=>{
    const advice=JSON.parse(reply.content.find(block=>block.text?.startsWith('{"kind":"dock_saved_package_state"')).text);
    assert.equal(advice.modified,true);
    assert.equal(advice.next_step.arguments.action_key,'package.save_checkpoint');
    f.verifiedReopen=false;
    if(scenario==='dirty after preparing again'){
      const prepared=await client.callTool({name:'dock_prepare',arguments:{...open,operation_id:'new-package-binding'}});
      assert.equal(JSON.parse(prepared.content[0].text).workspace?.status,'READY');
    }
    if(followupAllowed){
      for(const [operationId,actionKey,destination] of [['wrong-action','package.save_as',path],
        ['wrong-path','package.save_checkpoint',secondPath]]){
        const refused=await client.callTool({name:'dock_action_run',arguments:{
          action_key:actionKey,parameters:{path:destination},operation_id:operationId}});
        assert.equal(JSON.parse(refused.content[0].text).status,'NOT_APPLIED');
      }
    }
    const replacement=replacedBeforeDirtyCheckpoint?await packageBytes('other'):null;
    if(replacement)serverBytes=f.savedFixture=replacement;
    const finished=await client.callTool({name:advice.next_step.tool,arguments:{
      ...advice.next_step.arguments,operation_id:'finishing-checkpoint'}});
    const result=JSON.parse(finished.content[0].text);
    assert.equal(result.status,followupAllowed?'SUCCEEDED':'NOT_APPLIED',finished.content[0].text);
    if(replacement){
      assert.equal(result.error?.code,'SAVED_PACKAGE_VERSION_UNVERIFIED',finished.content[0].text);
      assert.ok(serverBytes.equals(replacement));
    }
  }:undefined;
  const destination={path:secondPath,conflict_policy:'fail'};
  const copyInSameRuntime=async (client,reply)=>{
    if(firstCheckpointControl){
      const binding=reply.content.find(block=>block.text?.startsWith('{"kind":"dock_saved_package_workspace"'));
      const workspace=JSON.parse(binding?.text??'null');
      assert.equal(workspace?.package_ref?.path,path);
      const edited=await editNode(client,workspace,'edit-after-first-checkpoint');
      assert.equal(edited.structuredContent?.node?.node_id,'added-node',JSON.stringify(edited));
    }
    const replacement=replacedBeforeBinding?await packageBytes('other'):null;
    if(lostBinding){
      assert.equal(JSON.parse(reply.content[0].text).status,'SUCCEEDED');
      const advice=JSON.parse(reply.content.find(block=>block.text?.startsWith('{"kind":"dock_saved_package_workspace"')).text);
      assert.equal(advice.state,'unbound');
      assert.equal(advice.next_step.arguments.intent,'existing_workflow');
      if(replacement) serverBytes=f.savedFixture=replacement;
      f.bindingError=false;
      const prepared=JSON.parse((await client.callTool({name:advice.next_step.tool,arguments:advice.next_step.arguments})).content[0].text);
      assert.equal(prepared.workspace?.status,'READY');
      assert.equal(prepared.workspace.package_ref.path,path);
    }
    const save=async(operation_id,action_key,parameters)=>{
      const reply=await client.callTool({name:'dock_action_run',arguments:{operation_id,action_key,parameters}});
      return JSON.parse(reply.content[0].text);
    };
    if(saveAsAdvice){
      // A replacement appeared on disk while the saved edit tab stayed bound.
      serverBytes=f.savedFixture=await packageBytes('other');
      const refused=await save('replace-checkpoint','package.save_checkpoint',{path,conflict_policy:'replace'});
      assert.equal(refused.error?.code,'SAVED_PACKAGE_VERSION_UNVERIFIED',JSON.stringify(refused));
      assert.equal(refused.next_step?.tool,'dock_action_run');
      const {action_key,parameters}=refused.next_step.arguments;
      assert.equal(action_key,'package.save_as');
      assert.equal(parameters.conflict_policy,'fail');
      const copied=await save('save-new-path',action_key,{...parameters,path:secondPath});
      assert.equal(copied.status,'SUCCEEDED',JSON.stringify(copied));
      assert.equal(copied.output.package_ref.path,secondPath);
      return;
    }
    if(restartAfterBinding)return;
    if(replacement){
      for(const [operationId,actionKey,parameters] of [
        ['replace-save-as','package.save_as',{path,conflict_policy:'replace'}],
        ['plain-checkpoint','package.save_checkpoint',{path}],
        ['replace-checkpoint','package.save_checkpoint',{path,conflict_policy:'replace'}],
      ]){
        const refused=await save(operationId,actionKey,parameters);
        assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
        assert.equal(refused.effect_possible,false);
        assert.equal(refused.error?.code,'SAVED_PACKAGE_VERSION_UNVERIFIED');
      }
      assert.equal(f.saves,1);
      assert.ok(serverBytes.equals(replacement));
      return;
    }
    if(confirmation){
      assert.equal(JSON.parse(reply.content[0].text).status,'AMBIGUOUS');
      const foreignBytes=replacedBeforeInspection?await packageBytes('other'):null;
      if(foreignBytes)serverBytes=f.savedFixture=foreignBytes;
      f.loseId=undefined;
      const settledReply=await client.callTool(confirmation==='inspect'
        ?{name:'dock_operation_inspect',arguments:{operation_id:'first-save'}}
        :{name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path},operation_id:'first-save'}});
      const settled=JSON.parse(settledReply.content[0].text);
      assert.equal((confirmation==='inspect'?settled.output?.outcome:settled)?.status,'SUCCEEDED',settledReply.content[0].text);
      assert.equal(f.saves,1,'confirmation must not dispatch another Save');

      const binding=settledReply.content.map(block=>block.text).find(text=>text?.startsWith('{"kind":"dock_saved_package_workspace"'));
      assert.ok(binding,JSON.stringify(settledReply));
      const workspaceAdvice=JSON.parse(binding);
      async function replace(){
        for(const action of ['package.save_checkpoint','package.save_as']){
          const refused=await save('replace-'+action,action,{path,conflict_policy:'replace'});
          assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
          assert.equal(refused.effect_possible,false);
          assert.equal(refused.error?.code,'SAVED_PACKAGE_VERSION_UNVERIFIED',JSON.stringify(refused));
          assert.match(refused.error.message,/содержимому.*отдельной копией.*проверьте файл/);
        }
      }
      if(foreignBytes){
        assert.equal(settled.output.outcome.output.persisted_content_verified,false);
        await replace();
        assert.ok(serverBytes.equals(foreignBytes));
        assert.equal(f.saves,1);
        return;
      }

      if(confirmation==='replay')assert.equal(workspaceAdvice.state,'unbound');
      f.bindingError=false;
      const prepared=await client.callTool({name:'dock_prepare',arguments:workspaceAdvice.next_step?.arguments??{
        intent:'existing_workflow',operation_id:'prepare-confirmed',
        workflow_ref:{document_id:workspaceAdvice.document_id,...workspaceAdvice.workflow_ref}}});
      const {workspace}=JSON.parse(prepared.content[0].text);
      assert.equal(workspace?.status,'READY',prepared.content[0].text);
      const edited=await editNode(client,workspace,'edit-confirmed');
      assert.equal(edited.structuredContent?.status,'SUCCEEDED',JSON.stringify(edited));
      assert.equal(edited.structuredContent?.node?.node_id,'added-node');
      await replace();
      assert.equal(f.saves,1);
    }
    for(const [operationId,actionKey,parameters] of [
      ['checkpoint-other-path','package.save_checkpoint',destination],
      ['overwrite-other-path','package.save_as',{path:secondPath,conflict_policy:'replace'}],
      ['copy-outside-personal-folder','package.save_as',{path:'/common/other.lgp',conflict_policy:'fail'}],
    ]){
      const rejected=await save(operationId,actionKey,parameters);
      assert.equal(rejected.status,'NOT_APPLIED',JSON.stringify(rejected));
    }
    const copied=await save('save-copy','package.save_as',destination);
    assert.equal(copied.status,'SUCCEEDED',JSON.stringify(copied));
    assert.equal(copied.output.package_ref.path,secondPath);
  };
  const inspectSave=async(client,reply)=>{
    assert.equal(JSON.parse(reply.content[0].text).status,'AMBIGUOUS');
    if(differentBytesAtConfirmation)serverBytes=f.savedFixture=differentBytes;
    f.loseId=undefined;
    const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'first-save'}});
    assert.equal(JSON.parse(inspected.content[0].text).output?.outcome?.status,'SUCCEEDED',inspected.content[0].text);
    const binding=inspected.content.find(block=>block.text?.startsWith('{"kind":"dock_saved_package_workspace"'));
    const workspace=JSON.parse(binding?.text??'null');
    assert.equal(workspace?.package_ref?.path,path,JSON.stringify(inspected));
    const edited=await editNode(client,workspace,'edit-after-inspect');
    assert.equal(edited.structuredContent?.node?.node_id,'added-node',JSON.stringify(edited));
    assert.equal(f.saves,1);
    if(inspectUnverifiedSaveAs){
      for(const action_key of ['package.save_checkpoint','package.save_as']){
        const overwrite=await client.callTool({name:'dock_action_run',arguments:{
          operation_id:'overwrite-'+action_key,action_key,parameters:{path,conflict_policy:'replace'}}});
        const result=JSON.parse(overwrite.content[0].text);
        assert.equal(result.status,'NOT_APPLIED',overwrite.content[0].text);
        assert.equal(result.error?.code,'SAVED_PACKAGE_VERSION_UNVERIFIED',overwrite.content[0].text);
        assert.equal(result.effect_possible,false);
      }
      assert.equal(f.saves,1);
      const copy=await client.callTool({name:'dock_action_run',arguments:{
        operation_id:'save-separate-copy',action_key:'package.save_as',parameters:destination}});
      const copied=JSON.parse(copy.content[0].text);
      assert.equal(copied.status,'SUCCEEDED',copy.content[0].text);
      assert.equal(copied.output.package_ref.path,secondPath);
      assert.equal(f.saves,2);
      assert.ok(serverBytes.equals(differentBytes??savedFixture));
    }
  };
  const checkpointFirst=separate||restartAfterBinding||inspectCheckpoint||saveAsAdvice;
  const afterFirstSave=inspectAfterSave?inspectSave:checkpointFirst?copyInSameRuntime:finishSave;
  const created=await runRuntime({intent:'new_draft'},checkpointFirst?'package.save_checkpoint':'package.save_as',
    checkpointProbe?'create-save':'first-save',undefined,undefined,afterFirstSave);
  assert.equal(created.status,confirmation||inspectAfterSave?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(created));
  if (graphReadback) {
    assert.equal(created.output.persisted_content_verified,!mismatch&&!replacedAfterConfirmation&&!replaceBeforeSaveAsRead);
    if (replacedAfterConfirmation || replaceBeforeSaveAsRead) return;
    f.reopen=f.verifiedReopen=false;
  }
  if(replacedBeforeBinding||confirmation||saveAsAdvice) return;
  f.scenario='opened-clean';
  if(saveFromReopenedTab){
    f.openNavigationPath=[{tid:'own;module',label:'Module'},{tid:'own;workflow',label:'Workflow'}];
    const changedFile=diskChangeWithOpenTab?await packageBytes('other'):null;
    if(changedFile)assert.equal(changedFile.length,savedFixture.length);
    let nextEdit, overwrite;
    const copied=await runRuntime(open,'package.save_as','save-reopened-copy',packageCopy,async(client,workspace)=>{
      const firstEdit=await editNode(client,workspace,'edit-verified-version');
      assert.equal(firstEdit.structuredContent?.status,'SUCCEEDED',JSON.stringify(firstEdit));
      if(changedFile)serverBytes=f.savedFixture=changedFile;
      nextEdit=await editNode(client,workspace,'edit-same-tab-again');
      if(changedFile){
        const reply=await client.callTool({name:'dock_action_run',arguments:{
          operation_id:'replace-changed-file',action_key:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'}}});
        overwrite=JSON.parse(reply.content[0].text);
      }
    },undefined,destination);
    assert.deepEqual({edit:nextEdit.structuredContent?.status,saveAs:copied.status,
      overwrite:overwrite?.error?.code},{edit:'SUCCEEDED',saveAs:'SUCCEEDED',
      overwrite:changedFile?'SAVED_PACKAGE_VERSION_UNVERIFIED':undefined});
    if(changedFile){
      assert.equal(overwrite.effect_possible,false);
      assert.equal(overwrite.next_step?.arguments.action_key,'package.save_as');
      assert.equal(overwrite.next_step?.arguments.parameters.conflict_policy,'fail');
    }
    assert.equal(copied.output.package_ref.path,secondPath);
    assert.equal(f.saves,2);
    assert.deepEqual(serverBytes,changedFile??savedFixture);
    return;
  }
  if(restartAfterBinding||inspectAfterSave||replacementAfterRestart||legacyRecord){
    f.openNavigationPath=[{tid:'own;module',label:'Module'},{tid:'own;workflow',label:'Workflow'}];
    const replacement=replacementAfterRestart?await packageBytes('other'):null;
    if(replacement)serverBytes=f.savedFixture=replacement;
    if(legacyRecord){
      const recorded=legacyFileVersion?await packageCopy.storage.verifiedVersion(path):true;
      await writeFile(packageCopy.file,JSON.stringify({createdPackages:{[path]:recorded}}));
    }
    const copyRequired=replacementAfterRestart||legacyRecord||inspectUnverifiedSaveAs;
    const savesBeforeRestart=f.saves;
    const saved=await runRuntime(open,'package.save_checkpoint','continued-save',packageCopy,async(client,workspace)=>{
      const edited=await editNode(client,workspace,'edit-after-restart');
      if(copyRequired)assertCopyRequired(edited);
      else assert.equal(edited.structuredContent?.node?.node_id,'added-node',JSON.stringify(edited));
    });
    assert.equal(saved.status,copyRequired?'NOT_APPLIED':'SUCCEEDED',JSON.stringify(saved));
    assert.equal(f.saves,savesBeforeRestart+(copyRequired?0:1));
    if(replacement)assert.ok(serverBytes.equals(replacement));
    return;
  }
  if (checkpointProbe) {
    if (dirtyDraftReplay) {
      const journal=JSON.parse(await readFile(packageCopy.file,'utf8'));
      await writeFile(packageCopy.file,JSON.stringify({...journal,copy:{
        original:secondPath,path,baseline:serverHash(),reviewID:'a'.repeat(64),revision:'b'.repeat(64),
      }}));
    }
    f.checkpointInPlace=true;
    const parameters={path,conflict_policy:'replace'};
    const save={name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters,operation_id:'first-save'}};
    const checkpoint=await runRuntime(open,save.arguments.action_key,save.arguments.operation_id,packageCopy,undefined,async(client,reply)=>{
      if (!replayAfterReplacement && !replayMtime && !replayDirty && !dirtyReplayConflict && scenario!=='inspect after replacement') return;
      assert.equal(JSON.parse(reply.content[0].text).output.persisted_content_verified,true,JSON.stringify(reply));
      const saves=f.saves;
      if (dirtyReplayConflict) {
        const replacement=await packageBytes('other');
        assert.equal(replacement.length,savedFixture.length);
        const changeAfterReplay=scenario.endsWith('changed after replay');
        const versionUnavailable=scenario.endsWith('version unavailable');
        const unchanged=scenario.endsWith('file unchanged');
        f.packageModified=dirtyDraftReplay;
        f.savedReadRequiresSave=f.savedReadReleased=true;
        if (versionUnavailable) packageCopy.storage.verifiedVersion=async()=>{throw Error('Storage read unavailable');};
        else if (!changeAfterReplay && !unchanged) serverBytes=f.savedFixture=replacement;
        // A dispatched overwrite would persist the edits and erase the replacement.
        f.onSave=()=>{
          if (f.path===path) serverBytes=f.savedFixture=savedFixture;
        };
        const repeated=await client.callTool(save);
        const [receipt,...notes]=repeated.content.filter(block=>block.text?.startsWith('{')).map(block=>JSON.parse(block.text));
        assert.equal(receipt.status,'SUCCEEDED');
        assert.equal(receipt.output.persisted_content_verified,false);
        const state=notes.find(block=>block.kind==='dock_saved_package_state');
        assert.equal(state.modified,true);
        const steps=[receipt,...notes].flatMap(block=>block.next_step?[block.next_step]:[]);
        if (changeAfterReplay || unchanged) {
          assert.deepEqual(steps.map(step=>step.arguments),[{action_key:'package.save_checkpoint',parameters}]);
          if (unchanged) {
            const [step]=steps;
            const checkpoint=await client.callTool({name:step.tool,arguments:{...step.arguments,operation_id:'save-verified-draft'}});
            assert.equal(JSON.parse(checkpoint.content[0].text).status,'SUCCEEDED',checkpoint.content[0].text);
            assert.equal(f.saves,saves+1);
            return;
          }
          serverBytes=f.savedFixture=replacement;
        } else if (dirtyDraftReplay) {
          assert.deepEqual(steps,[]);
          assert.match(state.instruction,/Сохранить как/);
        } else {
          assert.deepEqual(steps.map(step=>step.arguments),
            [{action_key:'package.save_as',parameters:{conflict_policy:'fail'}}]);
        }
        assert.equal(f.saves,saves);
        for (const action_key of ['package.save_checkpoint','package.save_as']) {
          const attempt=await client.callTool({name:'dock_action_run',arguments:{
            operation_id:'overwrite-after-replay-'+action_key,action_key,parameters}});
          const refused=JSON.parse(attempt.content[0].text);
          assert.equal(refused.status,'NOT_APPLIED',attempt.content[0].text);
          assert.equal(refused.effect_possible,false);
          assert.equal(refused.error?.code,'SAVED_PACKAGE_VERSION_UNVERIFIED');
          if (dirtyDraftReplay) assert.match(refused.error.message,/Сохранить как/);
        }
        assert.equal(f.saves,saves);
        assert.deepEqual(serverBytes,versionUnavailable?savedFixture:replacement);
        if (dirtyCreatedReplacement) {
          const [step]=steps;
          const copied=await client.callTool({name:step.tool,arguments:{...step.arguments,operation_id:'save-other-path',
            parameters:{...step.arguments.parameters,path:secondPath}}});
          const result=JSON.parse(copied.content[0].text);
          assert.equal(result.status,'SUCCEEDED',copied.content[0].text);
          assert.equal(result.output.package_ref.path,secondPath);
          assert.deepEqual(serverBytes,replacement);
        }
        return;
      }
      if (replayMtime) {
        f.savedFileMtime='2026-11-27T15:00:01.000Z';
        const replay=JSON.parse((await client.callTool(save)).content[0].text);
        assert.equal(replay.status,'SUCCEEDED');
        assert.equal(replay.output.persisted_content_verified,true);
        assert.equal(replay.next_step,undefined);
        assert.equal(f.saves,saves);
        return;
      }
      if (replayDirty) {
        f.packageModified=scenario==='replay with unsaved edits';
        f.savedReadRequiresSave=true;
        f.savedReadReleased=true;
        const reads=f.events.filter(event=>event==='saved-file').length;
        const replay=await client.callTool(save);
        const [receipt,...notes]=replay.content.filter(block=>block.text?.startsWith('{')).map(block=>JSON.parse(block.text));
        assert.equal(receipt.status,'SUCCEEDED');
        assert.equal(receipt.output.persisted_content_verified,false);
        const steps=[receipt,...notes].flatMap(block=>block.next_step?[block.next_step]:[]);
        assert.deepEqual(steps.map(step=>({tool:step.tool,...step.arguments})),
          [{tool:'dock_action_run',action_key:'package.save_checkpoint',parameters}]);
        assert.equal(f.events.filter(event=>event==='saved-file').length,reads+(f.packageModified?0:1));
        assert.equal(f.saves,saves);
        assert.deepEqual(serverBytes,savedFixture);
        return;
      }
      if (replayAfterReplacement) {
        const unchanged=JSON.parse((await client.callTool(save)).content[0].text);
        assert.equal(unchanged.output.persisted_content_verified,true);
      }
      const replacement=await packageBytes('other');
      assert.equal(replacement.length,savedFixture.length);
      assert.notDeepEqual(replacement,savedFixture);
      serverBytes=f.savedFixture=replacement;
      const checked=await client.callTool(replayAfterReplacement?save:{name:'dock_operation_inspect',arguments:{operation_id:'first-save'}});
      const result=JSON.parse(checked.content[0].text);
      const outcome=replayAfterReplacement?result:result.output.outcome;
      assert.equal(outcome.status,'SUCCEEDED');
      assert.equal(outcome.output.persisted_content_verified,false,'the replacement cannot be verified by the old Save receipt');
      if (replayAfterReplacement) {
        assert.equal(outcome.next_step?.tool,'dock_action_run');
        assert.equal(outcome.next_step?.arguments.action_key,'package.save_as');
        assert.equal(outcome.next_step?.arguments.parameters.conflict_policy,'fail');
      }
      assert.equal(f.saves,saves);
      assert.deepEqual(serverBytes,replacement);
    },parameters);
    assert.equal(checkpoint.action_key,'package.save_checkpoint');
    assert.equal(checkpoint.status,'SUCCEEDED');
    assert.equal(checkpoint.output.persisted_content_verified,scenario!=='checkpoint replaced before reread');
    return;
  }
  if(restartConfirmation){
    f.openNavigationPath=[{tid:'own;module',label:'Module'},{tid:'own;workflow',label:'Workflow'}];
    const operation_id='reopened-checkpoint';
    const parameters={path,conflict_policy:'replace'};
    const save={name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters,operation_id}};
    const newBytes=await packageBytes('updated');
    f.onSave=()=>{
      serverBytes=f.savedFixture=newBytes;
      if(restartConfirmation==='direct') f.saveGraph={...saveGraph,modules:[]};
    };
    if(restartConfirmation!=='direct') f.loseId=operation_id;
    const checkpoint=await runRuntime(open,save.arguments.action_key,operation_id,packageCopy,undefined,async(client,reply)=>{
      if(!f.loseId) return;
      assert.equal(JSON.parse(reply.content[0].text).status,'AMBIGUOUS',reply.content[0].text);
      f.loseId=undefined;
      const inspect=restartConfirmation==='inspect';
      const confirmed=await client.callTool(inspect?{name:'dock_operation_inspect',arguments:{operation_id}}:save);
      const result=JSON.parse(confirmed.content[0].text);
      assert.equal((inspect?result.output?.outcome:result)?.status,'SUCCEEDED',confirmed.content[0].text);
    },parameters);
    assert.equal(checkpoint.status,restartConfirmation==='direct'?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(checkpoint));
    assert.equal(f.saves,2);
    f.onSave=undefined;
    const copy=await runRuntime(open,'package.save_as','copy-after-restart',packageCopy,async(client,workspace)=>{
      const reply=await client.callTool({name:'dock_action_run',arguments:{
        action_key:'package.save_checkpoint',parameters,operation_id:'overwrite-after-restart'}});
      const result=JSON.parse(reply.content[0].text);
      assert.equal(result.status,'NOT_APPLIED',reply.content[0].text);
      assert.equal(result.effect_possible,false);
      assertCopyRequired(await editNode(client,workspace,'edit-after-restart'));
    },undefined,destination);
    assert.equal(copy.status,'NOT_APPLIED',JSON.stringify(copy));
    assert.equal(f.saves,2);
    return;
  }
  if(separate){
    const unaffiliated={...packageCopy,file:join(directory,'other-chat','package-copy.json')};
    const refused=await runRuntime(open,'package.save_as','foreign-copy',unaffiliated,undefined,undefined,destination);
    assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
    assert.equal(f.saves,2);
    return;
  }
  const continued=await runRuntime(open,'package.save_checkpoint','continued-save');
  if(mismatch||dirty&&!followupAllowed){
    assert.equal(continued.status,'NOT_APPLIED',JSON.stringify(continued));
    assert.equal(f.saves,1);
    return;
  }
  assert.equal(continued.status,'SUCCEEDED',JSON.stringify(continued));
  if(followupAllowed){
    assert.equal(f.saves,3);
    return;
  }
  const differentChat={...packageCopy,file:join(directory,'other-chat','package-copy.json')};
  const foreign=await runRuntime(open,'package.save_checkpoint','foreign-save',differentChat);
  assert.equal(foreign.status,'NOT_APPLIED',JSON.stringify(foreign));
  const replaced=await runRuntime(open,'package.save_checkpoint','replaced-save',packageCopy,async client=>{
    serverBytes=Buffer.from('an external replacement');
    const reopened=await client.callTool({name:'dock_prepare',arguments:{...open,operation_id:'reopen-in-the-same-document'}});
    assert.equal(JSON.parse(reopened.content[0].text).workspace?.status,'READY');
  });
  assert.equal(replaced.status,'NOT_APPLIED',JSON.stringify(replaced));
  assert.equal(f.saves,2);
});

// LAB-1331: Save As closes the package and reopens it in a new tab. Cleanup
// rebinds only that already active package; the tab guard stays native.
const rebindFaults={'reopened-rebind-effect':{effect_possible:true},'reopened-rebind-path':{package_ref:{path:secondPath,persisted:true}},
 'reopened-rebind-document':{document_id:'other-doc'},'reopened-rebind-account':{loginom_account:'foreign'},'reopened-rebind-not-ready':{status:'NOT_READY'}};
const stalledRebindAudits={'reopened-stalled-timeline':'native_connection_timeline','reopened-stalled-binding':'reopened_package_cleanup_binding'};
for(const scenario of ['reopened','reopened-then-checkpoint','reopened-reprepared',...Object.keys(rebindFaults),...Object.keys(stalledRebindAudits)])
 test('normal shutdown after Save As reopened the package: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-reopened-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const stalledPhase=stalledRebindAudits[scenario];
  const journalRelease=Promise.withResolvers();
  let eventsAtBlockedAudit;
  const f=current={scenario,events:[],busy:false,saves:0,path,receipts:new Map(),catalog,reopen:true,
    rebind:rebindFaults[scenario]??{},
    ...(stalledPhase?{connectionTimeline:{samples:[{at:1000,connected:true}]},
      async afterArtifactRecord(event){
        if(event.phase!==stalledPhase)return;
        eventsAtBlockedAudit=[...f.events];
        await journalRelease.promise;
      }}:{})};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
   metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true,
   ...(stalledPhase==='native_connection_timeline'
     ?{storageDirectories:{packages:'/test-2',inputs:'/test-2',exports:'/test-2'}}:{})},session);
  const client=new AgentClient({name:'reopened-cleanup',version:'1'});
  try{
   const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
   assert.notEqual((await client.callTool({name:'dock_prepare',arguments:{}})).isError,true);
   const saved=JSON.parse((await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_as',parameters:{path},operation_id:'own-save'}})).content[0].text);
   assert.equal(saved.status,'SUCCEEDED');assert.equal(saved.output.reopened,true);
   let expectedSave='own-save';
   if(scenario==='reopened-then-checkpoint'){
    await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path},operation_id:'later-save'}});
    expectedSave='later-save';
   }
   if(scenario==='reopened-reprepared'){
    const again=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:path,operation_id:'prepare-reopened'}});
    assert.notEqual(again.isError,true,JSON.stringify(again));
   }
   if(stalledPhase){
    const browser={async close(){f.events.push('window-close');}};
    const outcome=await closeManagedResources({bridge,client,session,browser},[],{deadline:Date.now()+2000})
      .then(()=>null,error=>error);
    const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
    assert.deepEqual(eventsAtBlockedAudit?.filter(event=>['package-cleanup','browser-close','window-close'].includes(event)),
      ['package-cleanup','browser-close','window-close']);
    assert.equal(f.cleanupOptions.tabTid,f.activeTab);
    assert.equal(cleanup.package_closed,true);assert.equal(cleanup.logged_out,true);
    assert.equal(outcome?.code,'LOGINOM_RUNTIME_CLEANUP_FAILED');
    assert.deepEqual(outcome.audit_error,{code:'CLEANUP_AUDIT_DEADLINE'});
    assert.deepEqual(cleanup.audit_error,outcome.audit_error);
    return;
   }
   const closed=await bridge.close();
   const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
   const accepted=['reopened','reopened-then-checkpoint','reopened-reprepared'].includes(scenario);
   assert.equal(closed.browser_transport_closed,true);
   assert.equal(cleanup.status,accepted?'SUCCEEDED':'BLOCKED',JSON.stringify(cleanup));
   assert.equal(cleanup.package_closed===true,accepted);assert.equal(cleanup.logged_out===true,accepted);
   assert.equal(cleanup.save_operation_id,expectedSave);assert.equal(cleanup.package_path,path);
   assert.equal(cleanup.policy,'last_confirmed_own_save');
   // A model preparation after the reopen already owns the new tab: no extra binding.
   assert.deepEqual(f.events.filter(e=>e.startsWith('prepare:')),
    scenario==='reopened-reprepared'?['prepare:open_package']:['prepare:open_package:bind']);
   // The package is already active: the binding must not spend the host close budget (45 s) waiting for readiness.
   if(scenario!=='reopened-reprepared'){
    assert.ok(f.bindBudget.timeoutMs<=5000,JSON.stringify(f.bindBudget));assert.ok(f.bindBudget.timeout<=6000,JSON.stringify(f.bindBudget));
   }
   assert.equal(f.events.filter(e=>e==='package-cleanup').length,accepted?1:0);
   if(accepted){
    assert.equal(f.cleanupOptions.tabTid,f.activeTab);assert.equal(f.cleanupOptions.packagePath,path);
    assert.equal(f.cleanupOptions.documentId,'own-doc');assert.equal(f.cleanupOptions.account,'test-2');
   }else assert.equal(cleanup.reason,'REOPENED_PACKAGE_UNBOUND');
   const journal=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
   const binding=journal.filter(row=>row.phase==='reopened_package_cleanup_binding');
   assert.equal(binding.length,scenario==='reopened-reprepared'?0:1);
   if(binding.length)assert.equal(binding[0].accepted,accepted);
  }finally{journalRelease.resolve();await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
 });

for(const scenario of ['generated-id','reconciled-own','reconciled-older','reconciled-not-admitted','noeffect-retry','validation-retry','changed-document-reconciled',
 'foreign-id','wrong-path','wrong-action','unresolved-inspection','unclean-inspection','unknown-inspection'])
 test('normal shutdown binds only an admitted confirmed Save: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-save-admission-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario,events:[],busy:false,saves:0,path,receipts:new Map(),loseId:scenario==='generated-id'?null:'own-save',catalog};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
   metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
  const client=new AgentClient({name:'save-admission',version:'1'});
  try{
   const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
   await client.callTool({name:'dock_prepare',arguments:{}});
   const response=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path},
    ...(scenario==='generated-id'?{}:{operation_id:'own-save'})}});
   const save=JSON.parse(response.content[0].text);
   assert.equal(save.status,scenario==='generated-id'?'SUCCEEDED':'AMBIGUOUS');
   assert.equal(typeof save.operation_id,'string');
   if(scenario==='reconciled-older')
    await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_as',parameters:{path:secondPath},operation_id:'newer-save'}});
   if(['reconciled-not-admitted','noeffect-retry','validation-retry'].includes(scenario)){
    if(scenario==='reconciled-not-admitted')f.returnOlderOnce='deferred-save';
    if(scenario==='noeffect-retry')f.refuseOnce='deferred-save';
    if(scenario==='validation-retry')f.throwOnce='deferred-save';
    const args={action_key:'package.save_checkpoint',parameters:{path},operation_id:'deferred-save'};
    await client.callTool({name:'dock_action_run',arguments:args});
    await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_as',parameters:{path:secondPath},operation_id:'newer-save'}});
    await client.callTool({name:'dock_action_run',arguments:args});
   }
   if(scenario==='changed-document-reconciled')session.metadata.workspacePreparation.state.document_id='foreign-doc';
   if(scenario!=='generated-id'){
    const outcome=structuredClone(f.receipts.get('own-save'));
    if(['foreign-id','unknown-inspection'].includes(scenario))outcome.operation_id='foreign-save';
    if(scenario==='wrong-path')outcome.output.package_ref.path=secondPath;
    if(scenario==='wrong-action')outcome.action_key='package.save_as';
    f.inspection={status:'SUCCEEDED',action_key:'operation.inspect',operation_id:scenario==='unknown-inspection'?'foreign-save':'own-save',
     output:{state:scenario==='unresolved-inspection'?'pending':'resolved',cleanup_confirmed:scenario!=='unclean-inspection',outcome}};
    await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:scenario==='unknown-inspection'?'foreign-save':'own-save'}});
   }
   const closed=await bridge.close();
   const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
   const accepted=['generated-id','reconciled-own','reconciled-older','reconciled-not-admitted','noeffect-retry','validation-retry'].includes(scenario);
   assert.equal(closed.browser_transport_closed,true);
   assert.equal(cleanup.status,accepted?'SUCCEEDED':'BLOCKED');
   assert.equal(cleanup.save_operation_id,accepted?(scenario==='reconciled-older'?'newer-save'
    :['reconciled-not-admitted','noeffect-retry','validation-retry'].includes(scenario)?'deferred-save':save.operation_id):null);
   assert.equal(cleanup.package_path,accepted?(scenario==='reconciled-older'?secondPath:path):null);
   assert.equal(f.events.filter(event=>event==='package-cleanup').length,accepted?1:0);
   if(!accepted)assert.equal(closed.package_cleanup.reason,'CONFIRMED_SAVE_REQUIRED');
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
 });

for(const scenario of ['draft-clean','draft-navigated','draft-navigated-ordinary','draft-nav-exit','draft-nav-exit-foreign','draft-navigated-foreign','draft-nav-refused','draft-nav-refused-effect','draft-nav-refused-foreign','draft-nav-refused-dirty','draft-dirty','draft-busy','draft-unsettled','draft-not-owned','draft-persisted','draft-cancelled-unverified','draft-cancelled-not-owned','draft-cancelled-no-tab','draft-cancelled-persisted'])
 test('normal shutdown of an unsaved draft without Save: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-draft-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario,events:[],busy:false,saves:0,path:null,receipts:new Map(),catalog};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
  const client=new AgentClient({name:'draft-cleanup',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    await client.callTool({name:'dock_prepare',arguments:{intent:'new_draft'}});
    const state=session.metadata.workspacePreparation.state;
    state.package_ref={path:null,persisted:scenario==='draft-persisted'};
    if(scenario.startsWith('draft-navigated')){
      session.metadata.workspacePreparation.identity=JSON.stringify({operation_id:'navigation',intent:'existing_workflow',workflow_ref:state.workflow_ref,
        ...(scenario==='draft-navigated-ordinary'?{}:{graph_navigation:{direction:'leave'}})});
      state.created_draft=false;
      if(scenario==='draft-navigated-foreign')state.document_id='foreign-document';
    }
    // LAB-2054: the NEW existing_workflow admitted after a no-effect Submodel
    // refusal keeps that refusal's owned-draft cleanup; ordinary ones do not.
    if(scenario.startsWith('draft-nav-exit')){
      session.metadata.workspacePreparation.identity=JSON.stringify({operation_id:'parent',intent:'existing_workflow',workflow_ref:state.workflow_ref});
      session.metadata.workspacePreparation.after_refused_navigation=true;state.created_draft=false;
      if(scenario==='draft-nav-exit-foreign')state.document_id='foreign-document';
    }
    if(scenario.startsWith('draft-nav-refused')){
      const ref={document_id:state.document_id,...structuredClone(state.workflow_ref)};
      if(scenario==='draft-nav-refused-foreign')ref.document_id='foreign-document';
      session.metadata.workspacePreparation={attempted:true,operation_id:'navigation',
        identity:JSON.stringify({operation_id:'navigation',intent:'existing_workflow',workflow_ref:ref,graph_navigation:{direction:'enter',node_ref:{document_id:ref.document_id,workflow_id:ref.workflow_id,node_id:'supernode'}}}),
        effect_possible:scenario==='draft-nav-refused-effect',state:{status:'NOT_READY',reason:'Graph navigation control unavailable',phase:'graph_navigation',
          operation_id:'navigation',session_id:'own-session',authenticated:true,created_draft:false,effect_possible:scenario==='draft-nav-refused-effect',verification_required:scenario==='draft-nav-refused-effect',target}};
      session.metadata.workspaceReady=false;session.metadata.targetIdentity=null;session.metadata.workflowRef=null;
    }
    if(scenario==='draft-not-owned')state.created_draft=false;
    if(scenario.startsWith('draft-cancelled-')){
      session.metadata.workspaceReady=false;session.metadata.targetIdentity=null;
      state.status='NOT_READY';state.reason='CANCELLED';
      if(scenario==='draft-cancelled-unverified')state.target_verified=false;
      if(scenario==='draft-cancelled-not-owned')state.ownership_verified=false;
      if(scenario==='draft-cancelled-no-tab')delete state.workflow_ref;
      if(scenario==='draft-cancelled-persisted')state.package_ref.persisted=true;
    }
    f.busy=scenario==='draft-busy';f.unsettled=scenario==='draft-unsettled';
    const result=await bridge.close();
    assert.equal(result.browser_transport_closed,true);assert.equal(f.saves,0);
    assert.equal(result.package_cleanup.status,['draft-clean','draft-navigated','draft-nav-refused','draft-nav-exit'].includes(scenario)?'SUCCEEDED':'BLOCKED');
    assert.equal(f.events.includes('package-cleanup'),['draft-clean','draft-navigated','draft-dirty','draft-nav-refused','draft-nav-refused-dirty','draft-nav-exit'].includes(scenario));
    if(scenario==='draft-navigated-ordinary')assert.equal(result.package_cleanup.reason,'CONFIRMED_SAVE_REQUIRED');
    if(f.cleanupOptions){
      assert.equal(f.cleanupOptions.unsavedDraft,true);assert.equal(f.cleanupOptions.packagePath,null);
      assert.equal(f.cleanupOptions.diagnosticDiscard,false);
    }
    if(scenario==='draft-clean'){
      assert.equal(result.package_cleanup.package_closed,true);assert.equal(result.package_cleanup.logged_out,true);
      assert.equal(result.package_cleanup.policy,'unsaved_draft');
    }
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
 });

// LAB-1216 s4: the first dock_prepare reply was refused by USER_RESPONSE_BUDGET
// after its draft existed; the model retried with a new operation_id.
test('refused prepare reply: a new-ID retry reuses the same draft and cleanup closes it',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-refused-prepare-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario:'draft-clean',events:[],busy:false,saves:0,path:null,receipts:new Map(),catalog,drafts:new Map()};
  // Substitute an oversized first reply: these entries exceed the user-v1 wire budget.
  let oversized=true;
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>oversized?Array.from({length:128},(_,i)=>({artifact_id:'input-'+i,name:'x'.repeat(400)+'.csv'})):[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
  const client=new AgentClient({name:'refused-prepare',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const refused=await client.callTool({name:'dock_prepare',arguments:{intent:'new_draft'}});
    assert.equal(refused.isError,true);
    assert.equal(JSON.parse(refused.content[0].text).error.code,'USER_RESPONSE_BUDGET');
    assert.equal(f.drafts.size,1);
    oversized=false;
    const retried=await client.callTool({name:'dock_prepare',arguments:{intent:'new_draft',operation_id:'prepare-branches'}});
    assert.notEqual(retried.isError,true,retried.content[0].text);
    const delivered=JSON.parse(retried.content[0].text);
    assert.equal(delivered.prepared,true);
    assert.equal(f.drafts.size,1,'the retry must not create a second draft');
    assert.equal(delivered.workspace.workflow_ref.tab_tid,'own-tab');
    const result=await bridge.close();
    assert.equal(result.package_cleanup.status,'SUCCEEDED',JSON.stringify(result.package_cleanup));
    assert.equal(result.package_cleanup.package_closed,true);assert.equal(result.package_cleanup.logged_out,true);
    assert.equal(result.package_cleanup.policy,'unsaved_draft');
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

for(const dirty of [false,true])test('SIGINT shutdown waits for admitted prepare and protects dirty draft: '+dirty,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-interrupt-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario:dirty?'draft-dirty':'draft-clean',events:[],busy:false,saves:0,path:null,receipts:new Map(),catalog,
    preparing:Promise.withResolvers(),finishPreparation:Promise.withResolvers()};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
  const client=new AgentClient({name:'interrupt-cleanup',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const controller=new AbortController();
    const pending=client.callTool({name:'dock_prepare',arguments:{intent:'new_draft'}},undefined,{signal:controller.signal}).catch(()=>null);
    await f.preparing.promise;
    assert.equal(session.metadata.workspaceReady,false);
    assert.equal(session.metadata.workspacePreparation.state,undefined);
    controller.abort();await pending;
    await new Promise(resolve=>setImmediate(resolve));
    await client.close();
    const closing=bridge.close();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(f.events.includes('browser-close'),false);
    f.finishPreparation.resolve();
    const result=await closing;
    assert.equal(session.metadata.workspacePreparation.state.reason,'CANCELLED');
    assert.equal(session.metadata.workspaceReady,false);
    assert.equal(result.browser_transport_closed,true);
    assert.equal(result.package_cleanup.status,dirty?'BLOCKED':'SUCCEEDED');
    assert.equal(result.package_cleanup.policy,'unsaved_draft');
    assert.equal(result.package_cleanup.unsaved_changes_discarded,false);
    assert.equal(f.saves,0);
  }finally{f.finishPreparation.resolve();await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

// Execute the actual failed-Open binding, OK and native Close in the managed
// bridge regression. Only external Loginom/DOM and its clock are fixtures.
{
const options={sessionId:'own-session',documentId:'own-doc',account:'test-2',
 packagePath:path,loginomUrl:'http://loginom.invalid/app',loginomBuild:'7.4.2',tabTid:'own-tab',timeoutMs:100};
function fixture(overrides = {}) {
  const events = [], state = {clock:Date.now(), avatarClicks:0, avatarBudgets:[], menu:false, account:'test-2', path:options.packagePath, modified:false, running:false,
    count:1, tab:true, dialog:false, loggedOut:false, readonly:false, closeResult:true, ...overrides};
  const fail = stage => {if(state.failStage===stage)throw Error('private upstream failure: do not persist');};
  const timed = (stage, settings) => {
    (state.apiBudgets??=[]).push({stage,timeout:settings.timeout,at:state.clock});
    const elapsed=state.apiElapsed?.[stage]??0;
    state.clock+=Math.min(elapsed,settings.timeout);
    if(elapsed>0&&elapsed>=settings.timeout)throw Object.assign(Error('simulated bounded UI timeout'),{name:'TimeoutError'});
  };
  const node = {DisplayName:'result',get PackageFileName(){return state.path;}, get ReadOnly(){return state.readonly;},
    Package:{}, HasRunningNodes:() => state.running};
  const m = {PackageNodes:{get Count(){return state.count;}, Items:() => node}, HasRunningNodes:() => state.running,
    FServerConnection:{get UserName(){return state.account;}, Connected:true, Session:{IsPackageModified:async () => {
      events.push('modified-read'); if (state.racePath) state.path = state.racePath; if(state.raceReadOnly!==undefined)state.readonly=state.raceReadOnly;
      if(state.raceTab)state.tab=false; if(state.raceTabTid)state.tabTid=state.raceTabTid;
      if(state.maskOnModifiedRead){state.mask=true;state.maskOnModifiedRead=false;}
      state.clock+=state.modifiedReadElapsed??0;
      return state.modified;
    }}}, async ClosePackage(target, suppressEvents, processAfterCall) {
      events.push('close'); assert.equal(target,node); assert.equal(suppressEvents,false); assert.equal(processAfterCall,true);
      if ((state.closePrompt || state.modified)&&!state.closeWithoutPrompt) { state.dialog=true; return new Promise(resolve => {
        state.confirm=()=>{state.count=0;state.tab=false;state.dialog=false;resolve(true);};
      }); }
      if (state.closeThrows) throw Error('upstream private failure');
      if (state.closeResult) { state.count=0; state.tab=false; }
      return state.closeResult;
    }};
  const dialog = {getBoundingClientRect:() => ({x:0,y:0,width:10,height:10}),getAttribute:()=>'fixture-mask',closest:()=>dialog};
  const tab = {getAttribute:() => state.tabTid ?? options.tabTid};
  const doc = {querySelectorAll:query => {
    if(query.includes('MF;AppMenuForm'))return state.menu ? Array(state.menuCount??1).fill(dialog) : [];
    if(query.includes('btnAvatar'))return state.avatarAbsent ? [] : [dialog];
    // Timeout adds a plain backdrop; initial masks also expose busy markers.
    return state.dialog || state.mask && (query.split(',').includes('.x-mask') || !state.maskAfterTimeout) ? [dialog] : [];
  }, contains:value => value === tab && state.tab,elementFromPoint:()=>dialog};
  const context = vm.createContext({document:doc, location:{origin:'http://loginom.invalid'},
    ownedPackage:state.foreignPreparedPackage ? {} : node, ownedTab:tab,
    getComputedStyle:() => ({visibility:'visible'}), bg:{app:{Version:'7.4.2', Application:{FInstance:{FMainForm:{FMapTree:m}}}}}});
  vm.runInContext(`globalThis.__loginomDockPreparationV1={document,id:'own-doc',receipts:new Map([['prepare',{request:JSON.stringify({session:'owned-session'}),packageNode:ownedPackage,tab:ownedTab}]])}`,context);
  const locator = query => ({
    locator:() => locator(query+' input'),
    async waitFor(settings) {
      assert.ok(settings.timeout > 0 && settings.timeout <= (state.timeoutMs??options.timeoutMs));
      timed(query.includes('LoginForm')?'login_form_wait':'tab_detach',settings);
      fail(query.includes('LoginForm')?'login_form_wait':'tab_detach');
      events.push(query.includes('LoginForm') ? 'login-visible' : 'tab-detached');
      if (query.includes('LoginForm') ? !state.loggedOut : state.tab) throw Error('UI wait failed');
    }, async click(settings) {
      assert.ok(settings.timeout > 0 && settings.timeout <= (state.timeoutMs??options.timeoutMs));
      timed(query.includes('tlb;no')?'discard_click':query.includes('btnLogOut')?'logout_click':'logout_menu_open',settings);
      fail(query.includes('tlb;no')?'discard_click':query.includes('btnLogOut')?'logout_click':'logout_menu_open');
      if (query.includes('tlb;no')) {events.push('discard');state.confirm();}
      else if (query.includes('btnLogOut')) { events.push('logout'); state.loggedOut=true; }
      else {
        state.avatarClicks++; state.avatarBudgets.push(settings.timeout); events.push('avatar');
        if(state.avatarTimeouts >= state.avatarClicks){
          state.clock += state.avatarElapsed??(state.timeoutMs??options.timeoutMs);
          if(state.menuAfterTimeout)state.menu=true;
          if(state.maskAfterTimeout)state.mask=true;
          if(state.dialogAfterTimeout)state.dialog=true;
          if(state.accountAfterTimeout)state.account=state.accountAfterTimeout;
          throw Object.assign(Error('private click timeout'),{name:'TimeoutError'});
        }
        state.menu=true;
      }
    }, async count(){return state.dialog?1:0;},
    async innerText(){fail('logout_account_readback');return query.includes('cnt;cnt;cmp')?(state.prompt??'Сохранить изменения в пакете "result"?'):state.account;},
    async isVisible(){fail('logout_readback');return !state.loggedOut;},
  });
  const page = {locator,
    async waitForTimeout(ms){
      if(events.includes('close')){
        (state.diagnosticWaitBudgets??=[]).push(ms);
        return new Promise(resolve=>{const timer=setTimeout(resolve,ms);timer.unref?.();});
      }
      assert.ok(ms>0&&ms<=100);events.push('idle-wait');state.clock+=state.idleElapsed??ms;
      if(state.clearBlocker){state.mask=false;state.dialog=false;}
      Object.assign(state,state.idleChange??{});
      if(state.changePreparation)context.__loginomDockPreparationV1.id='foreign-document';
    },
    async evaluate(fn,arg){
      if(state.failDiagnostic&&fn.toString().includes("s?.document!==document"))throw Error('Diagnostic transport unavailable');
      if(state.diagnosticDelay&&fn.toString().includes("s?.document!==document"))await new Promise(resolve=>setTimeout(resolve,state.diagnosticDelay));
      if(fn.toString().includes('m.ClosePackage(node, false, true)'))fail('close_request');
      if(fn.toString().includes('remaining:globalThis'))fail('close_readback');
      if(fn.toString().includes('m?.PackageNodes?.Count === 0'))fail('logout_inventory_readback');
      return vm.runInContext('('+fn.toString()+')',context)(arg);
    },
    async waitForFunction(fn,arg,settings){
      assert.ok(settings.timeout > 0 && settings.timeout <= (state.timeoutMs??options.timeoutMs));
      timed(fn.toString().includes('const menu =')?'logout_observe':fn.toString().includes('globalThis.__loginomDockCleanupV1?.done === true')?'discard_close_wait':'close_wait',settings);
      if(fn.toString().includes('const menu =')){
        events.push('logout-observe'); state.observeTimeout=settings.timeout;
        for(let i=0;i<2;i++){
          const value=await this.evaluate(fn,arg);
          if(value)return {jsonValue:async()=>value,dispose:async()=>{}};
          if(state.clearMask){state.mask=false;state.clock+=state.maskElapsed??10;}
        }
        throw Error('observation timeout');
      }
      fail('close_wait');for(let i=0;i<8;i++){if(await this.evaluate(fn,arg))return;await Promise.resolve();}throw Error('timeout');
    },
  };
  const Clock = class extends Date {static now(){return state.clock;}};
  return {state,events,context,page, run:changed => {
    const code=makePackageCleanupCode({...options,timeoutMs:state.timeoutMs??options.timeoutMs,...changed});
    state.deadline=Number(code.match(/,(\d+)\)$/)[1]);
    state.clock=state.deadline-30000;
    context.Date=Clock;
    return vm.runInNewContext('('+code+')',{Date:Clock})(page);
  }};
}
function failedOpenFixture(fault='none') {
 const f=fixture(),c=f.context,m=c.bg.app.Application.FInstance.FMainForm.FMapTree;
 const node=m.PackageNodes.Items(0),tab=c.ownedTab,r=c.__loginomDockPreparationV1.receipts.get('prepare');
 f.state.tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';tab.classList={contains:()=>true};
 const element=(tid,text='')=>({id:tid,isConnected:true,textContent:text,innerText:text,getAttribute:()=>tid,
  contains(e){return e===this;},closest(){return null;},matches:()=>false,
  getBoundingClientRect:()=>({x:100,y:100,width:200,height:100})});
 const root=element('MF;TF-1'),error=element('msgbox'),body=element('messages',"Cannot read properties of undefined (reading 'TestableCellRenderer')"),ok=element('msgbox;tlb;ok','OK');
 f.state.mask=true;f.state.openError=true;f.state.dismissals=0;
 root.matches=()=>f.state.mask;root.contains=e=>e===root;
 error.contains=e=>[error,body,ok].includes(e);
 for(const e of [error,body,ok])e.getBoundingClientRect=()=>({x:100,y:100,width:f.state.openError?200:0,height:f.state.openError?100:0});
 const native={$className:'bg.app.view.TabForm',el:{dom:root},hidden:false,closable:true,Controller:{Node:{data:{node}}}};
 const message={el:{dom:error}},messages={el:{dom:body}},info={};
 const instance={FMessageBox:message,FMessages:messages,FErrorMessageInfo:info};
 const button={el:{dom:ok},disabled:false,ownerCt:message};
 c.bg.ext={errormessage:{ErrorMsg:{FInstance:instance}}};
 c.Ext={getCmp:id=>id===root.id?native:id===error.id?message:id===ok.id?button:null};
 c.innerWidth=1280;c.innerHeight=800;
 c.bg.app.Application.FInstance.FMainForm.Items={Workspace:{getActiveTab:()=>native}};
 const query=c.document.querySelectorAll;
 c.document.querySelectorAll=q=>q.startsWith('[data-tid^="MF;cntMain;cntWorkspace')?[tab]:
  q==='[data-tid="MF;TF-1"]'?[root]:q==='.bg-error-messages'?[body]:q==='[data-tid="msgbox;tlb;ok"]'?[ok]:
  q==='[data-tid^="msgbox;tlb;"]'?(fault==='confirmation'?[ok,element('msgbox;tlb;yes')]:[ok]):
  q.startsWith('[role="dialog"]')?[...(f.state.mask?[root]:[]),...(f.state.openError?[error]:[]),...(fault==='foreign dialog'?[element('foreign')]:[])]:query(q);
 c.document.elementFromPoint=()=>fault==='covered'?element('cover'):ok;
 Object.assign(r,{request:JSON.stringify({session:options.sessionId,intent:'open_package',packagePath:options.packagePath}),phase:'effect_possible',before:[],openSubmitted:true,
  openAccount:options.account,openConnection:m.FServerConnection,openServerSession:m.FServerConnection.Session,packageInventoryBefore:0,
  openError:{instance,message,root:error,messages,info,element:body}});
 delete r.tab;delete r.packageNode;
 if(fault==='unknown error')body.textContent='Unknown error';
 if(fault==='unbound error')delete r.openError;
 if(fault==='changed native')instance.FErrorMessageInfo={};
 if(fault==='foreign account')f.state.account='foreign';
 if(fault==='dirty')f.state.modified=true;
 if(fault==='running')f.state.running=true;
 const wait=f.page.waitForTimeout;
 f.page.waitForTimeout=async ms=>{
  if(ms>100)return new Promise(()=>{});
  await wait(ms);
  if(!['permanent mask','late modal'].includes(fault))f.state.mask=false;
  if(fault==='late modal'){f.state.openError=false;f.state.mask=false;}
  if(fault==='session after wait')m.FServerConnection.Session={};
  if(fault==='late wait')f.state.clock+=30000;
 };
 ok.click=()=>{f.state.dismissals++;f.events.push('error-ok');if(fault!=='late modal')f.state.openError=false;
  if(fault==='lost click')throw Error('lost OK reply');
  if(fault==='late click')f.state.clock+=30000;
 };
 f.page.mouse={async click(){return ok.click();}};
 return {...f,runCode:async code=>{
  const deadline=code.match(/deadline=(\d+)/)?.[1];
  if(deadline){f.state.deadline=Number(deadline);f.state.clock=f.state.deadline-30000;}
  c.Date=class extends Date {static now(){return f.state.clock;}};
  return vm.runInContext('('+code+')',c)(f.page);
 }};
}

for(const intent of ['open_package','new_draft'])for(const scenario of ['clean','sole-tab','foreign-account','replacement-session','foreign-operation','wrong-path','dirty','persistent-window','unknown-error','replacement-after-binding','document-after-binding','busy','unsettled'])
test('managed shutdown reconciles its rejected preparation: '+intent+' '+scenario,async t=>{
 const directory=await mkdtemp(join(tmpdir(),'cleanup-rejected-open-'));
 const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
 const native=failedOpenFixture('late modal'),c=native.context;
 native.state.timeoutMs=8000;
 const receipt=c.__loginomDockPreparationV1.receipts.get('prepare'),error=receipt.openError;
 if(intent==='new_draft'){
  receipt.request=JSON.stringify({session:'own-session',intent});
  receipt.draftSubmitted=true;delete receipt.openSubmitted;
  native.state.path=null;
 }
 // LAB-591 native-messagebox.json: four controls, exactly one OK response.
 const extras=[['DetailPanel;btnDetais','Технические подробности'],['DetailPanel;btnMailto','Сообщить об ошибке'],['b','']]
  .map(([tid,label])=>({getAttribute:()=>tid,innerText:label,getBoundingClientRect:()=>({width:20,height:10})}));
 const query=c.document.querySelectorAll,contains=error.root.contains;
 error.root.contains=e=>extras.includes(e)||contains(e);
 c.document.querySelectorAll=q=>q==='[data-tid^="DetailPanel;"]'?extras.slice(0,2):q==='[data-tid="b"]'?[extras[2]]:query(q);
 const wait=native.page.waitForTimeout;
 native.page.waitForTimeout=async ms=>{
  await wait(ms);
  if(ms<=100&&scenario==='persistent-window')native.state.openError=true;
 };
 // Missing Package must settle. A sole tab stays nonclosable even when ready.
 const rootComponent=c.Ext.getCmp('MF;TF-1');
 const packageNode=c.bg.app.Application.FInstance.FMainForm.FMapTree.PackageNodes.Items(0),modelPackage=packageNode.Package;
 if(['clean','sole-tab'].includes(scenario))rootComponent.closable=false;
 if(scenario==='clean')packageNode.Package=undefined;
 const settle=native.page.waitForTimeout;let settlementReads=0;
 native.page.waitForTimeout=async ms=>{
  await settle(ms);
  if(ms<=100){
   settlementReads++;
   if(scenario==='clean'&&settlementReads>=2){rootComponent.closable=true;packageNode.Package=modelPackage;}
  }
 };
 if(scenario==='foreign-account')native.state.account='foreign';
 if(scenario==='replacement-session')c.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session={};
 if(scenario==='foreign-operation')receipt.request=JSON.stringify({session:'foreign-session',intent:'open_package',packagePath:path});
 if(scenario==='wrong-path')receipt.request=JSON.stringify({session:'own-session',intent:'open_package',packagePath:secondPath});
 if(scenario==='dirty')native.state.modified=true;
 if(scenario==='unknown-error')error.element.textContent='Unknown error';
 const runCode=native.runCode;
 native.runCode=async code=>{
  const result=await runCode(code);
  if(result?.operation_id==='prepare'){
   if(scenario==='replacement-after-binding')c.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session={};
   if(scenario==='document-after-binding')c.__loginomDockPreparationV1.id='replacement-document';
  }
  return result;
 };
 const f=current={scenario,events:[],busy:false,saves:0,path,receipts:new Map(),catalog,native,failedDraft:intent==='new_draft'};
 const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
  metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
  artifactStore:{list:()=>[],async releaseUploads(){}}};
 const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
  mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
  loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null,closeSavedPackageOnShutdown:true},session);
 const client=new AgentClient({name:'failed-open-cleanup',version:'1'});
 try{
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  const response=await client.callTool({name:'dock_prepare',arguments:{intent,...(intent==='open_package'?{package_path:path}:{}),operation_id:'prepare'}});
  assert.ok(session.metadata.workspacePreparation,JSON.stringify(response));
  const prepared=session.metadata.workspacePreparation.state;
  assert.equal(prepared.status,'NOT_READY');assert.equal(prepared.document_id,undefined);assert.equal(prepared.loginom_account,undefined);
  f.busy=scenario==='busy';f.unsettled=scenario==='unsettled';
  const result=await bridge.close(),success=['clean','sole-tab'].includes(scenario);
  assert.equal(result.package_cleanup.status,success?'SUCCEEDED':'BLOCKED',JSON.stringify(result.package_cleanup));
  assert.equal(session.metadata.workspaceReady,false);assert.equal(f.saves,0);
  assert.equal(native.state.dismissals,success||['dirty','persistent-window'].includes(scenario)?1:0);
  assert.equal(native.events.filter(e=>e==='close').length,success?1:0);
  assert.equal(native.events.filter(e=>e==='logout').length,success?1:0);
  assert.equal(result.package_cleanup.unsaved_changes_discarded??false,false);
  if(success){
   assert.ok(settlementReads>=(scenario==='clean'?2:1));
   if(scenario==='sole-tab')assert.equal(rootComponent.closable,false);
   assert.equal(result.package_cleanup.package_path,intent==='new_draft'?null:path);assert.equal(result.package_cleanup.document_id,'own-doc');
   assert.equal(result.package_cleanup.account,'test-2');assert.equal(result.package_cleanup.package_closed,true);
   assert.equal(result.package_cleanup.logged_out,true);assert.equal(result.package_cleanup.policy,intent==='new_draft'?'unsaved_draft':'opened_saved_package');
   assert.ok(native.events.indexOf('error-ok')<native.events.indexOf('idle-wait'));
   assert.ok(native.events.indexOf('idle-wait')<native.events.indexOf('close'));
   assert.ok(native.events.indexOf('close')<native.events.indexOf('logout'));
   await closeManagedResources({bridge},[]);
  }else await assert.rejects(closeManagedResources({bridge},[]),/LOGINOM_RUNTIME_CLEANUP_FAILED/);
 }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});
}

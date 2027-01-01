import vm from 'node:vm';
import {makePackageCleanupCode} from '../../lib/package-cleanup.mjs';
import {packageOpenUrlOp} from '../../lib/studio-ops/package-open-url.mjs';
import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client as AgentClient} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import * as executor from '../../lib/executor.mjs';
import * as workspace from '../../lib/workspace.mjs';
import {serverDownloadTools} from '../../lib/storage-policy.mjs';
import {nodeApiTools} from '../../lib/node-api.mjs';
import {createBundledSkillFixture} from './bundled-skill-fixture.mjs';
import {createActionCatalogFixture} from './action-catalog-fixture.mjs';
import {Page,runtime} from './executor-fixture.mjs';
import {closeManagedResources} from '../../../src/managed-resources-close.mjs';
import {createServer} from 'node:http';
import {chromium} from 'playwright-core';
import {stoppedImportOpen} from './stopped-import-open.mjs';

// Bridge lifecycle test: external services and the action executor are fixtures.
// The serialized Loginom close body is exercised separately in package-cleanup.test.
let current;
const target={profile_id:'test',loginom_build:'7.4.2',platform:'macos',browser:'chromium'};
const path='/test-2/packages/result.lgp';
const secondPath='/test-2/packages/other.lgp';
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
    else if(this.f.ctrlEnter&&code.includes('async function prepareWorkspace')&&code.includes('"intent":"existing_workflow"'))
      value=await Function('return ('+code+')')()(this.f.page);
    else if(this.f.refusedNavigation&&code.includes('async function navigatePreparedGraph')){
      const {scenario}=this.f;
      const clickTimesOut=scenario==='opened-nav-refused-real-click'
        ||scenario==='opened-nav-refused-after-uncertain'&&!this.f.events.includes('navigation-trial');
      value=await Function('return ('+code+')')()({
        evaluate:(_callback,{mode})=>{
          if(mode==='lookup')return {exists:false};
          if(mode==='reserve'&&scenario==='opened-nav-refused-trace')return {control_tid:'MF;TF-1;Graph;Box;GenericEnterLabel;Label'};
          assert.equal(mode,'selection');
          return scenario==='opened-nav-refused-trace'?{}:{control_tid:'own-submodel;NodesControls'};
        },
        locator:()=>({click:({trial})=>{
          this.f.events.push(trial?'navigation-trial':'navigation-click');
          if(trial&&clickTimesOut)return;
          throw Error('locator.click: Timeout 1000ms exceeded.\nCall log:\n\x1b[2m  - attempting click action'+(trial?' (trial run)':'')+'\x1b[22m');
        }}),
      });
      if(scenario==='opened-nav-refused-operation')value.operation_id='different-operation';
      if(scenario==='opened-nav-refused-session')value.session_id='different-session';
      if(scenario==='opened-nav-refused-effect')value.effect_possible=value.verification_required=true;
      if(scenario==='opened-nav-refused-unverified')delete value.verification_required;
    }
    else if(this.f.preparedEntry&&code.includes('async function navigatePreparedGraph')){
      value=await Function('return ('+code+')')()(this.f.page);
    }
    else if((this.f.refusedNavigation||this.f.preparedEntry)&&code.includes('function executeScenario')){
      this.f.events.push('scenario-execution');
      value={status:'SUCCEEDED',action_key:'scenario.execution',action_revision:'1',operation_id:'deactivate-box',
        phase:'verified',effect_possible:true,cleanup_complete:true,error:null,trace:[],output:{document_id:'own-doc',
          workflow_id:'own-workflow',mode:'deactivate_subnodes',node_id:'own-submodel',result:'completed',nodes:[]}};
    }
    else if(code.includes('async function prepareWorkspace')||
      this.f.scenario==='opened-navigated'&&code.includes('async function navigatePreparedGraph')){
      this.f.preparing?.resolve();
      await this.f.finishPreparation?.promise;
      value={status:'READY',authenticated:true,target_verified:true,
      target,loginom_account:'test-2',document_id:'own-doc',created_draft:!this.f.scenario.startsWith('opened-'),ownership_verified:!this.f.scenario.startsWith('opened-'),effect_possible:true,workflow_ref:{tab_tid:'own-tab',prefix:'own',workflow_id:'own-workflow',navigation_path:[]},package_ref:this.f.scenario.startsWith('opened-')?{path,persisted:true}:{path:null,...(this.f.finishPreparation?{persisted:false}:{})}};
      value.session_id='own-session';
      if(this.f.scenario==='opened-multi'){
        const {operationId,packagePath}=JSON.parse(code.slice(code.lastIndexOf('(page, ')+7,-1));
        value.operation_id=operationId;
        value.document_id=this.f.documentId??'own-doc';
        value.package_ref={path:packagePath,persisted:true,read_only:false};
        const tab=packagePath===path?'own-tab':'other-tab';
        value.workflow_ref={...value.workflow_ref,tab_tid:tab,workflow_id:tab,
          navigation_path:[{tid:'own-scenario',label:'Scenario'}]};
      }
      if(this.f.preparedEntry){
        value.operation_id='prepare';
        value.workflow_ref=this.f.preparedEntry;
        value.package_ref.read_only=false;
      }
      if(this.f.refusedNavigation){
        value.operation_id=JSON.parse(code.slice(code.lastIndexOf('(page, ')+7,-1)).operationId;
        this.f.openOperation=value.operation_id;
        value.package_ref.read_only=false;
        value.workflow_ref={tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',
          workflow_id:'own-workflow',navigation_path:[{tid:'own-scenario',label:'Scenario'}]};
      }
      if(this.f.scenario==='opened-navigated'){
        const {operationId,graphNavigation}=JSON.parse(code.slice(code.lastIndexOf('(page, ')+7,-1));
        const inside=graphNavigation?.direction==='enter';
        const navigation_path=[{tid:'own-scenario',label:'Scenario'}];
        if(inside)navigation_path.push({tid:'own-submodel',label:'Submodel'});
        value.operation_id=operationId;
        value.effect_possible=!!graphNavigation;
        value.workflow_ref={tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',
          workflow_id:inside?'own-submodel-workflow':'own-workflow',navigation_path};
      }
      if(this.f.scenario==='opened-read-only')value.package_ref.read_only=true;
      if(this.f.draftShare){
        await this.f.page.evaluate(()=>createDraft());
        value.package_ref={path:null,persisted:false};
        value.workflow_ref.tab_tid='own-tab';
      }else if(this.f.share)value.package_ref={path:this.f.path,persisted:true,read_only:false};
      if(this.f.ctrlEnter)value.workflow_ref=await this.f.page.evaluate(()=>initialWorkflow);
      if(this.f.scenario.includes('edited'))value.workflow_ref.navigation_path=[{tid:'own-scenario',label:'Scenario'}];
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
          workflow_ref:{...value.workflow_ref,tab_tid:this.f.activeTab,prefix:'MF;TF-5'},package_ref:{path:o.packagePath,persisted:true},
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
    else if(code.includes('async function observeGeometry'))value={version:1,source:'prepare_same_browser_page',observed:{document_id:'own-doc'}};
    else if(this.f.ctrlEnter&&code.includes('async function navigatePreparedGraph'))
      value=await Function('return ('+code+')')()(this.f.page);
    else if(this.f.share && code.includes('function openShareTarget'))
      value=await Function('return ('+code+')')()(this.f.page);
    else if(this.f.scenario==='opened-multi'&&code.includes("action_key:'workspace.reload_graph'")){
      value={status:'SUCCEEDED',action_key:'workspace.reload_graph',action_revision:'1',
        phase:'observed',effect_possible:false,error:null,trace:[],
        output:{complete:true,document_id:this.f.documentId,package_modified:false}};
    }
    else if(code.includes('function readSavedPackageState')){
      this.f.events.push('saved-state');
      if(this.f.scenario==='state-unavailable')throw Error('Read response lost');
      value={version:1,session_id:'own-session',document_id:'own-doc',account:'test-2',package_path:this.f.path,
        modified:this.f.savedStateModified??(this.f.scenario==='dirty-after-save'&&this.f.saves===1),
        observation:'after_confirmed_save',read_only:true,persisted_content_verified:false};
    }
    else if(code.includes('async function closeOwnedPackage')){
      if(this.f.refusedNavigation){
        const {scenario}=this.f;
        const packageNode={PackageFileName:path,ReadOnly:false,Package:{},HasRunningNodes:()=>scenario==='opened-nav-refused-native-running'};
        const tab={getAttribute:()=>scenario==='opened-nav-refused-native-tab'?'another-tab':'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1'};
        const document={contains:element=>element===tab,querySelectorAll:()=>[]};
        const connection={Connected:true,UserName:scenario==='opened-nav-refused-native-account'?'another-account':'test-2',
          Session:{async IsPackageModified(){
            if(scenario==='opened-nav-refused-native-session-during-close')connection.Session={};
            return false;
          }}};
        const original={phase:'verified',request:JSON.stringify({session:'own-session',intent:'open_package',packagePath:path}),packageNode,tab,
          stepSession:{account:'test-2',connection,nativeSession:scenario==='opened-nav-refused-native-session'?{}:connection.Session}};
        let closeStarted=false;
        const map={FServerConnection:connection,HasRunningNodes:()=>false,PackageNodes:{Count:1,
          Items:()=>scenario==='opened-nav-refused-native-package'?{}:packageNode},
          ClosePackage:(node,save,checked)=>{
            assert.deepEqual([node,save,checked],[packageNode,false,true]);
            closeStarted=true;
            return true;
          }};
        const browser={Map,document,location:{origin:'http://loginom.invalid'},
          __loginomDockPreparationV1:{document,id:'own-doc',receipts:new Map([[this.f.openOperation,original]])},
          bg:{app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{FMapTree:map}}}}}};
        let checks=0;
        const guarded=await Function('return ('+code+')')()({
          locator:()=>({}),waitForTimeout:()=>{},waitForFunction:()=>{throw Error('Fixture stops after native close admission');},
          evaluate:(callback,args)=>++checks===1?vm.runInNewContext('('+callback.toString()+')',browser)(args):{},
        });
        if(!closeStarted){
          assert.equal(checks,1);
          assert.equal(guarded.reason,scenario==='opened-nav-refused-native-session-during-close'?'CLEANUP_SESSION_CHANGED'
            :scenario==='opened-nav-refused-trace'?'NAVIGATION_RESERVATION_UNCONFIRMED':'ORIGINAL_OPEN_SESSION_UNCONFIRMED');
          return {content:[{type:'text',text:JSON.stringify(guarded)}]};
        }
      }
      this.f.events.push('package-cleanup');
      if(this.f.page){
        this.f.cleanup=await Function('return ('+code+')')()(this.f.page);
        return {content:[{type:'text',text:JSON.stringify(this.f.cleanup)}]};
      }
      if(this.f.scenario==='product-native-error')throw Error('native response lost');
      if(this.f.scenario==='product-native-malformed')return {content:[{type:'text',text:'invalid native receipt'}]};
      const [options,deadline]=JSON.parse('['+code.match(/\)\(page,(\{[^\n]+\},\d+)\)/)[1]+']');
      assert.ok(deadline>Date.now() && deadline<=Date.now()+30000);
      this.f.cleanupOptions=options;
      value={version:1,session_id:'own-session',document_id:'own-doc',status:this.f.scenario.endsWith('native-blocked')?'BLOCKED':'SUCCEEDED',package_closed:!this.f.scenario.endsWith('native-blocked'),
        logged_out:!this.f.scenario.endsWith('native-blocked'),account:'test-2',package_path:this.f.path,unsaved_changes_discarded:false,packages_before:1,packages_after:0,reason:null};
      // Mirrors the native tab guard (package-cleanup.mjs: no own receipt for this node and tab).
      if(this.f.activeTab&&options.tabTid!==this.f.activeTab)value={...value,status:'BLOCKED',package_closed:false,logged_out:false,
        packages_after:1,reason:'TAB_IDENTITY_CHANGED'};
      if(this.f.scenario==='foreign-path')value.package_path=secondPath;
      if(this.f.scenario==='foreign-account')value.account='foreign';
      if(this.f.scenario==='discard-receipt')value.unsaved_changes_discarded=true;
      if(options.cliDiscard)value.unsaved_mutations_discarded=false;
      if(this.f.scenario==='opened-multi'){
        value.document_id=this.f.documentId??'own-doc';
        const packagesBefore=this.f.packageCount??2;
        if((options.ownedPackages?.length??1)===packagesBefore)value.packages_before=packagesBefore;
        else value={...value,status:'BLOCKED',package_closed:false,logged_out:false,reason:'PACKAGE_INVENTORY_CHANGED'};
      }
      if(['mutated-after-save','opened-dirty','opened-edited','opened-saved-edited','opened-saved-manual-edit-share-url',
        'opened-export-unknown','opened-nav-refused-dirty','draft-dirty','draft-edited','draft-nav-refused-dirty'].includes(this.f.scenario)
        || this.f.scenario.startsWith('draft-postgres-') || this.f.modifiedBeforeClose){
        value.modified_before_close=true;
        if(['no_mutations','unsaved_mutations'].includes(options.cliDiscard)){
          value.unsaved_changes_discarded=true;
          value.unsaved_mutations_discarded=options.cliDiscard==='unsaved_mutations';
        }else value={...value,status:'BLOCKED',package_closed:false,logged_out:false,reason:'UNSAVED_CHANGES'};
      }
      // Mirrors the native close guard (package-cleanup.mjs: PackageNodes.Count !== 1).
      if(this.f.drafts&&this.f.drafts.size!==1)value={...value,status:'BLOCKED',package_closed:false,logged_out:false,
        packages_before:this.f.drafts.size,packages_after:this.f.drafts.size,reason:'PACKAGE_INVENTORY_CHANGED'};
    } else throw Error('Unexpected browser code');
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
  const f=current;
  if(f.scenario==='opened-multi'){
    f.reopenNodePackage=options.reopenNodePackage;
    f.studioWorkspace=options.studioWorkspace;
  }
  if(f.stoppedNodeType){
    const type=f.stoppedNodeType, imported=type==='imports.text';
    const node={document_id:'own-doc',workflow_id:'own-workflow',node_id:'source'};
    const graph={complete:true,document_id:'own-doc',nodes:imported?[]:[{ref:node,type,label:'Source',inputs:[0],outputs:[]}],links:[],foreign_links:[]};
    const adapter={observe:async request=>({...structuredClone(graph),workflow_ref:request.workflow_ref}),preflight:async()=>{},
      positionMatches:(n,p)=>JSON.stringify(n.position)===JSON.stringify(p),reconcile:async()=>({verified:true,cleanup_complete:true}),
      mutate:async e=>{assert.equal(e.kind,'create');graph.nodes.push({ref:node,type:'imports.text',label:'Source',position:e.parameters.position,inputs:[],outputs:[0]});return {status:'SUCCEEDED',cleanup_complete:true};}};
    f.runtime=executor.createActionRuntime({...options,nodeTargetAdapterFactory:()=>adapter,
      nodeApplyHandlers:new Map([[type,{revision:'1',modes:['delimited'],validate(){},configure(){throw Error('Late configure');}}]]),
      nodeApplyDriverFactory:({operation})=>({verifySource:async()=>({verified:true,cleanup_complete:true}),
        finish:async()=>{throw Error('Late finish');},waitExecution:async()=>{throw Error('Late execute');},
        readOutput:async()=>{throw Error('Late read');},verifyContinuation:async()=>true,
        mapPorts:async()=>({verified:true,cleanup_complete:true}),openWizard:async()=>{
          if(imported)f.opening=stoppedImportOpen(operation);
          throw Error('WIZARD_CONTEXT_CHANGED');
        },releasePending:()=>imported?f.opening.run():{verified:true,cleanup_complete:true,node_context:node,cleanup:{}}})});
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
  f.recordAction=options.onRecord;
  const studioRuntime=f.share||f.refusedNavigation||f.preparedEntry?executor.createActionRuntime(options):null;
  const recordUiAct=async(operation_id,{status='SUCCEEDED',cleanup_complete=true}={})=>{
    const outcome={action_key:'ui.act',operation_id,status,effect_possible:true,cleanup_complete,output:{}};
    await options.onRecord({action_key:'ui.act',operation_id,phase:'completed',outcome});
    return outcome;
  };
  return {tools:[...executor.executorTools,...nodeApiTools.filter(tool=>tool.name==='dock_node_delete'),
    ...(f.storageReturn||f.storageNavigation?serverDownloadTools:[])],
    runStudioOp:studioRuntime?.runStudioOp,
    uiAct:async(_action,{operationId})=>recordUiAct(operationId),
    async serverDownload(args,name,{onWorkflowReturn}){
      if(f.storageNavigation){
        f.storageEntered?.resolve();
        await f.finishStorage?.promise;
        const {steps,status,cleanup_complete,result,error}=f.storageNavigation;
        for(let step=1;step<=steps;step++)
          await recordUiAct(args.operation_id+':nav'+step,{status,cleanup_complete});
        if(error)throw error;
        return {action_key:name==='dock_storage_list'?'storage.list':'storage.source',operation_id:args.operation_id,
          status,effect_possible:cleanup_complete,cleanup_complete,output:{},...result};
      }
      onWorkflowReturn?.(f.storageReturn);
      return f.storageReceipt;
    },
    describe:()=>({available_node_types:[],actions:[],node_types:[],available_node_types:[]}),assertPreparationAllowed(){if(f.busy)throw Error('busy');},hasUnsettledWork:()=>f.unsettled || (f.scenario==='product-gate-unsettled' && ++f.workChecks>1),async cleanupServerCache(){},closeArtifactDeliveries:async()=>{},
    requestFailure:error=>{
      f.failureMessages??=[];f.failureMessages.push(error.message);
      return {status:'NOT_APPLIED',operation_id:'refused-save',effect_possible:false,cleanup_complete:true,output:{}};
    },
    async deleteNode(args){
      const outcome={status:'SUCCEEDED',action_key:'node.delete',operation_id:args.operation_id,
        effect_possible:true,cleanup_complete:true,output:{}};
      await options.onRecord({action_key:'node.delete',operation_id:args.operation_id,phase:'completed',parameters:args,outcome});
      return {state:'settled',operation_id:args.operation_id,outcome};
    },
    run:async(key,parameters,{operationId})=>{
      // Keep the real executor's explicit-null validation authoritative.
      if(operationId===null)return runtime(new Page()).run(key,parameters,{operationId});
      operationId??='generated-save-id';
      if(f.throwOnce===operationId){f.throwOnce=null;throw Error('Invalid Save parameters');}
      if(f.returnOlderOnce===operationId){f.returnOlderOnce=null;return f.receipts.get('own-save');}
      if(f.refuseOnce===operationId){f.refuseOnce=null;return {status:'NOT_APPLIED',action_key:key,operation_id:operationId,effect_possible:false,cleanup_complete:true,output:{}};}
      if(f.receipts.has(operationId))return f.receipts.get(operationId);
      if(f.scenario==='failed-new-save'&&operationId==='failed-save')return {status:'NOT_APPLIED',action_key:key,operation_id:operationId,effect_possible:false,output:{}};
      f.saves++;f.path=parameters.path;
      const result={status:'SUCCEEDED',action_key:key,operation_id:operationId,output:{package_ref:{path:parameters.path}}};
      if((f.reopen&&key==='package.save_as')||f.normalized||f.verifiedReopen||f.recovered){result.output.reopened=true;f.activeTab='MF;cntMain;cntWorkspace;Workspace;t.br;tb-5';}
      if(f.normalized||f.verifiedReopen||f.recovered&&f.saves>1){
        const continuations=[{document_id:'own-doc',workflow_ref:{workflow_id:'own-workflow',tab_tid:f.activeTab,prefix:'MF;TF-5',
          navigation_path:['Server','Packages','Saved','Module','Workflow'].map((label,index,labels)=>({
            tid:'MF;TF-5;cnrNaviMode;b.s_'+labels.slice(0,index+1).join('>'),label:index===0?'':label}))}}];
        result.trace=[...(f.normalized?[{event:'rest_package_normalization',modified_after:false}]:[]),
          {event:'save_continuations_observed',continuations,...(f.recovered?{recovered_reopen:true}:{reopened:true}),native_identity_verified:true}];
        if(key==='package.save_checkpoint')result.output.workflow_continuations=continuations;
      }
      if(f.recovered){result.output.reopened=false;if(f.saves===1){result.status='AMBIGUOUS';result.output={};}}
      f.receipts.set(operationId,result);return f.loseId===operationId?{...result,status:'AMBIGUOUS'}:result;
    },
    inspect:async({operationId})=>f.inspection??{status:'SUCCEEDED',action_key:'operation.inspect',operation_id:operationId,
      output:{state:'resolved',cleanup_confirmed:true,outcome:f.receipts.get(operationId)}},
  };
}}});
const {createBridge}=await import('../../lib/bridge.mjs');

// External Loginom fixture only: a synchronous first menu fetch stalls the real
// renderer just like lazy menu loading. The bridge serializes production cleanup
// and the ordinary managed resource closer decides whether it can acknowledge.
if(process.env.LOGINOM_DOCK_TEST_BROWSER)for(const [fault,delay] of [
  ['slow18',18000],['slow22',22000],['disconnect',9000],['session',9000],
  ['account',9000],['mask',9000],['expired',32000],
  ['share-clean:Unit2',0],['share-clean:reports',0],['share-dirty:Unit2',0],['share-dirty:reports',0],
  ['share-missing:Unit999/workflow',0],
  ['share-draft:absolute',0],['share-draft:personal',0],['ctrl-enter',0],['ctrl-enter-draft',0],
  ['ctrl-enter-draft-reprepare',0],['ctrl-enter-draft-reprepare-replay',0],['ctrl-enter-draft-reprepare-without-refusal',0],
  ['ctrl-enter-draft-reprepare-without-refusal-session-changed',0],
  ['ctrl-enter-return',0],['ctrl-enter-draft-return',0],
  ['prepared-entry',0],['prepared-entry-repeated',0],['prepared-entry-downgrade',0],['prepared-entry-started',0],
  ['prepared-entry-other-pending',0],['prepared-entry-request',0],['prepared-entry-source',0],['prepared-entry-owner',0],
])test('Chromium managed cleanup: '+fault,{timeout:45000},async t=>{
  const [,share]=fault.split(':');
  const dirty=fault.startsWith('share-dirty');
  const replaceDraft=fault.startsWith('share-draft');
  const ctrlEnter=fault.startsWith('ctrl-enter');
  const ctrlEnterDraft=fault.startsWith('ctrl-enter-draft');
  const draftShare=ctrlEnterDraft||replaceDraft||fault.startsWith('share-missing');
  const packagePath=draftShare?'/test-2/team/result.lgp':share?'/test-2/result.lgp':path;
  const directory=await mkdtemp(join(tmpdir(),'cleanup-chromium-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  let timer;
  const http=createServer((request,response)=>{
    if(request.url==='/menu'){
      timer=setTimeout(()=>response.end('loaded'),delay);return;
    }
    response.end(`<!doctype html><style>[hidden]{display:none}button,section{width:160px;height:40px}</style>
      <div data-tid="own-tab">owned</div><main></main>
      <button data-tid="MF;cntMain;tlbMainToolbar;btnAvatar">test-2</button>
      <section data-tid="MF;AppMenuForm" hidden>
        <span data-tid="MF;AppMenuForm;p.h;p.t">test-2</span>
        <button data-tid="MF;AppMenuForm;btnLogOut">logout</button>
      </section>
      <div data-tid="LoginForm;Login;edtUsername" hidden><input></div>
      <script>
        const fault=${JSON.stringify(fault)},at=tid=>document.querySelector('[data-tid="'+tid+'"]');
        window.gestures={close:0,avatar:0,logout:0};
        window.shareCalls={opened:[],closed:[],save:0,saveAs:0};
        let tab=at('own-tab'),locked=false;
        class PackageTreeNode {}
        class WorkFlowTreeNode {}
        class ModelForm {}
        const makeNode=PackageFileName=>Object.assign(new PackageTreeNode(),{PackageFileName,ReadOnly:false,Package:{},HasRunningNodes:()=>false});
        const draftShare=${draftShare},ctrlEnter=${ctrlEnter},node=makeNode(draftShare?null:${JSON.stringify(packagePath)});
        const packages=draftShare?[]:[node];
        const map={PackageNodes:{get Count(){return packages.length;},Items:i=>packages[i]},HasRunningNodes:()=>false,
          FServerConnection:{UserName:'test-2',Connected:true,Session:{IsPackageModified:async()=>window.modified===true}},
          async ClosePackage(target,suppressEvents,processAfterCall){
            if(!packages.includes(target)||suppressEvents!==false||processAfterCall!==true)return false;
            gestures.close++;
            shareCalls.closed.push(target.PackageFileName);
            packages.splice(packages.indexOf(target),1);
            if(target===node){
              originalTab.remove();
              if(ctrlEnter)for(const el of navigationTabs)el.remove();
            }
            if(target!==node||!draftShare){locked=false;if(tab!==originalTab||!draftShare)tab.remove();}
            if(target===activeTab?.Controller.packageNode)activeTab=null;
            return true;
          }};
        const originalTab=tab,draftCard={Controller:{packageNode:node}};
        let activeTab=draftCard;
        const tree=(name,parent,Class=Object)=>{
          const native=Object.assign(new Class(),{name,ParentNode:parent,GetNodeName:()=>name});
          return {data:{node:native},isExpanded:()=>true,childNodes:[]};
        };
        const record=pkg=>{
          const root={data:{node:pkg},isExpanded:()=>true};
          const unit=tree('Unit2',pkg),workflow=tree('workflow',unit.data.node,WorkFlowTreeNode);
          const submodel=tree('00000000-0000-4000-8000-000000000001',workflow.data.node);
          const reports=tree('reports',pkg);
          reports.childNodes.push(tree('00000000-0000-4000-8000-000000000002',reports.data.node));
          workflow.childNodes.push(submodel);unit.childNodes.push(workflow);
          root.childNodes=[unit,reports];
          return root;
        };
        const main={FMapTree:map,FMapStore:{GetNodeByRef:record},
          Items:{Workspace:{getActiveTab:()=>activeTab,items:{contains:card=>card===draftCard&&originalTab.isConnected},
            setActiveTab:card=>{activeTab=card;}}},
          DoOpenPackageFile(path){
            if((!draftShare&&!ctrlEnter)||path!==${JSON.stringify(packagePath)})throw Error('Unexpected Open');
            shareCalls.opened.push(path);
            const pkg=makeNode(path);
            pkg.ReadOnly=locked;locked=true;
            packages.push(pkg);
            const opened=record(pkg);
            activeTab={Controller:{Node:opened,packageNode:pkg}};
            return {Node:opened,Tab:activeTab};
          },
          DoSavePackage(){shareCalls.save++;throw Error('Unexpected Save');},
          DoSavePackageAs(){shareCalls.saveAs++;throw Error('Unexpected Save As');},
          ShowNode(record){
            activeTab.Controller.Node=record;
            const next=document.createElement('button');
            next.dataset.tid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';
            next.className='x-tab-active';
            if(draftShare&&tab===originalTab)document.body.append(next);
            else tab.replaceWith(next);
            tab=next;
            const area=document.querySelector('main');area.replaceChildren();
            if(record.data.node instanceof WorkFlowTreeNode){
              const model=activeTab.Controller.FController=new ModelForm();
              const canvas=document.createElement('section');canvas.dataset.tid='MF;TF-2;ModelForm;cmpDiagram';area.append(canvas);
              model.FDiagram={FmxGraph:{container:canvas}};
              for(const [index,label] of ['Packages','Result','Unit2','Workflow'].entries()){
                const crumb=document.createElement('span');crumb.dataset.tid='MF;TF-2;cnrNaviMode;b.s_'+index;
                crumb.textContent=label;area.append(crumb);
              }
            }else activeTab.Controller.FController=null;
          }};
        window.bg={app:{Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,Application:{FInstance:{FMainForm:main}}}};
        window.packageCount=()=>packages.length;
        const connection=map.FServerConnection;
        window.__loginomDockPreparationV1={document,id:'own-doc',receipts:new Map()};
        const prepare=(intent,packageInventoryBefore)=>__loginomDockPreparationV1.receipts.set('prepare',{
          phase:'verified',workflowId:'own-workflow',request:JSON.stringify({session:'own-session',intent}),
          packageNode:node,tab,packageInventoryBefore,stepWorkflowNode:intent==='new_draft'?activeTab.Controller.Node.data.node:null,
          ...(ctrlEnter?{nodeTargetWorkflowNode:activeTab.Controller.Node.data.node,crumbs:initialWorkflow.navigation_path}:{}),
          stepSession:{connection,nativeSession:connection.Session,account:connection.UserName}});
        const navigationTabs=[];
        if(ctrlEnter){
          locked=!draftShare;
          window.navigationKeys=0;
          const tabBase='MF;cntMain;cntWorkspace;Workspace;t.br;tb-';
          const tid=(parent,name,tag='div')=>{
            const el=document.createElement(tag);el.dataset.tid=name;parent.append(el);return el;
          };
          const render=(header,workflow,level)=>{
            const prefix='MF;TF-'+level;
            header.dataset.tid=tabBase+level;
            header.classList.add('x-tab-active');
            const card=tid(document.querySelector('main'),prefix);
            navigationTabs.push(card);
            const workarea=tid(card,prefix+';ModelForm;pnlWorkarea');
            const canvas=tid(workarea,prefix+';ModelForm;cmpDiagram','section');
            canvas.tabIndex=0;
            const crumbs=['Packages','Result','Workflow'].map((label,i)=>{
              const el=tid(card,prefix+';cnrNaviMode;b.s_'+i);el.textContent=label;
              return {tid:el.dataset.tid,label};
            });
            const model=new ModelForm();
            const nodes=[],states=new Map();
            let selected=[];
            model.FDiagram={FNodes:{FCollection:nodes},FmxGraph:{container:canvas,getSelectionCells:()=>selected,
              view:{getState:cell=>states.get(cell)}}};
            activeTab={el:{dom:card},Controller:{Node:{data:{node:workflow}},FController:model,packageNode:node}};
            document.title='Scenario '+level;
            const parent=workflow.ParentNode?.ParentNode;
            if(parent instanceof WorkFlowTreeNode){
              const leave=tid(canvas,prefix+';Graph;LeaveSubmodelLabel;Label','button');
              leave.textContent='Leave';
              leave.onclick=()=>{
                card.remove();
                render(header,parent,level);
              };
            }
            if(level<3){
              const body=tid(canvas,prefix+';Graph;Submodel','button');
              body.textContent='Submodel';
              const shape={FGuid:'submodel-'+level,FIconCls:'bg-vendor-icon-modelgeneric',FCell:{},data:{}};
              nodes.push(shape);states.set(shape.FCell,{shape:{node:body}});
              body.onclick=()=>{selected=[shape.FCell];canvas.focus();};
              const enter=tid(canvas,body.dataset.tid+';GenericEnterLabel;Label');
              const entryCell={parent:shape.FCell};
              shape.FEnterLabel={parent:shape,FCell:entryCell};
              states.set(entryCell,{text:{node:enter}});
              // An unrelated inactive card can contain a duplicate node data-tid.
              tid(document.body,body.dataset.tid,'button');
              canvas.onkeydown=event=>{
                if(!event.isTrusted||event.key!=='Enter'||!event.ctrlKey||selected[0]!==shape.FCell)return;
                event.preventDefault();
                navigationKeys++;
                header.classList.remove('x-tab-active');
                card.hidden=true;
                const next=tid(document.body,tabBase+(level+1),'button');
                navigationTabs.push(next);
                const owner={FGuid:shape.FGuid,FModelNode:shape.data,ParentNode:workflow};
                render(next,Object.assign(new WorkFlowTreeNode(),{ParentNode:owner}),level+1);
              };
            }
            return {tab_tid:header.dataset.tid,prefix,navigation_path:crumbs};
          };
          const workflow=Object.assign(new WorkFlowTreeNode(),{ParentNode:node});
          window.initialWorkflow={workflow_id:'own-workflow',...render(originalTab,workflow,1)};
        }
        if(!draftShare)prepare('open_package',1);
        window.createDraft=()=>{
          const before=packages.length;
          packages.push(node);
          if(ctrlEnter){prepare('new_draft',before);return;}
          activeTab.Controller.Node=tree('workflow',node,WorkFlowTreeNode);
          const model=activeTab.Controller.FController=new ModelForm();
          model.FDiagram={FNodes:{FCollection:[{FIconCls:'bg-vendor-icon-modelvariables',FRunning:false}]},
            FLinks:{FCollection:[]}};
          prepare('new_draft',before);
        };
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
        };
      </script>`);
  });
  await new Promise(resolve=>http.listen(0,'127.0.0.1',resolve));
  const url=`http://127.0.0.1:${http.address().port}/app`;
  const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,
    headless:true,chromiumSandbox:true,args:['--no-proxy-server']});
  let client,bridge;
  t.after(async()=>{
    await client?.close();await browser.close();clearTimeout(timer);
    http.closeAllConnections();await new Promise(resolve=>http.close(resolve));
    await rm(directory,{recursive:true,force:true});
  });
  const page=await browser.newPage();await page.goto(url);
  const f=current={scenario:draftShare?'draft-clean':'opened-clean',events:[],saves:0,path:packagePath,catalog,page,share,draftShare,ctrlEnter,receipts:new Map()};
  if(fault.startsWith('prepared-entry'))f.preparedEntry=await page.evaluate(packagePath=>{
    const app=bg.app, main=app.Application.FInstance.FMainForm;
    const source=__loginomDockPreparationV1.receipts.get('prepare');
    const prefix='MF;TF-1', tab_tid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
    const workflow=new app.WorkFlowTreeNode();
    workflow.ParentNode=source.packageNode;
    source.tab.dataset.tid=tab_tid;
    source.tab.classList.add('x-tab-active');
    source.request=JSON.stringify({session:'own-session',intent:'open_package',packagePath});
    source.stepWorkflowNode=workflow;
    const element=(parent,tid,label)=>{
      const el=document.createElement('section');el.dataset.tid=tid;el.textContent=label;parent.append(el);return el;
    };
    const canvas=element(document.querySelector('main'),prefix+';ModelForm;cmpDiagram','');
    const crumb=element(canvas,prefix+';cnrNaviMode;b.s_1','Scenario');
    source.crumbs=[{tid:crumb.dataset.tid,label:crumb.textContent}];
    const body=element(canvas,prefix+';Graph;Box','Box');
    const entry=element(canvas,body.dataset.tid+';GenericEnterLabel;Label','Enter');
    entry.style.pointerEvents='none';
    gestures.navigation=0;
    entry.onclick=()=>gestures.navigation++;
    const owner={FGuid:'own-submodel',FIconCls:'bg-vendor-icon-modelgeneric',FCell:{},data:{}};
    owner.FEnterLabel={parent:owner,FCell:{parent:owner.FCell}};
    const states=new Map([[owner.FCell,{shape:{node:body}}],[owner.FEnterLabel.FCell,{text:{node:entry}}]]);
    const controller=main.Items.Workspace.getActiveTab().Controller;
    controller.Node={data:{node:workflow}};
    controller.FController=Object.assign(new app.ModelForm(),{FDiagram:{
      FmxGraph:{container:canvas,view:{getState:cell=>states.get(cell)}},FNodes:{FCollection:[owner]},
    }});
    return {prefix,tab_tid,workflow_id:source.workflowId,navigation_path:source.crumbs};
  },packagePath);
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',
    stateDir:directory,loginomUrl:url,replayBootstrap:false,replayLoginUser:null,closeSavedPackageOnShutdown:true},session);
  client=new AgentClient({name:'chromium-cleanup',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  const prepared=await client.callTool({name:'dock_prepare',arguments:draftShare
    ?{intent:'new_draft'}:{intent:'open_package',package_path:packagePath}});
  assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
  if(ctrlEnter){
    let ref={document_id:'own-doc',...session.metadata.workspacePreparation.state.workflow_ref};
    const openingTab=ref.tab_tid;
    for(let depth=1;depth<=2;depth++){
      const request={operation_id:'ctrl-enter-'+depth,intent:'existing_workflow',workflow_ref:ref,timeout_ms:5000,
        graph_navigation:{direction:'enter',open_in_new_tab:true,node_ref:{
          document_id:ref.document_id,workflow_id:ref.workflow_id,node_id:'submodel-'+depth,
        }}};
      const entered=await client.callTool({name:'dock_prepare',arguments:request});
      assert.notEqual(entered.isError,true,JSON.stringify(entered));
      const state=session.metadata.workspacePreparation.state;
      assert.equal(state.status,'READY',state.reason);
      assert.equal(state.workflow_ref.tab_tid,'MF;cntMain;cntWorkspace;Workspace;t.br;tb-'+(depth+1));
      assert.equal(state.navigation_origin_tab_tid,openingTab);
      assert.notEqual(state.workflow_ref.workflow_id,ref.workflow_id);
      assert.deepEqual(state.workflow_ref.navigation_path.map(part=>part.label),ref.navigation_path.map(part=>part.label));
      ref={document_id:state.document_id,...state.workflow_ref};
      const replayed=await client.callTool({name:'dock_prepare',arguments:request});
      assert.notEqual(replayed.isError,true,JSON.stringify(replayed));
      assert.equal(session.metadata.workspacePreparation.state.workflow_ref.workflow_id,ref.workflow_id);
    }
    if(fault.endsWith('-return')){
      const childTab=ref.tab_tid;
      for(let depth=2;depth>0;depth--){
        const request={operation_id:'leave-'+depth,intent:'existing_workflow',workflow_ref:ref,
          timeout_ms:5000,graph_navigation:{direction:'leave'}};
        const reply=await client.callTool({name:'dock_prepare',arguments:request});
        assert.notEqual(reply.isError,true,JSON.stringify(reply));
        const state=session.metadata.workspacePreparation.state;
        assert.equal(state.status,'READY',state.reason);
        assert.equal(state.workflow_ref.tab_tid,childTab);
        assert.notEqual(state.workflow_ref.workflow_id,ref.workflow_id);
        assert.equal(state.navigation_origin_tab_tid,openingTab);
        ref={document_id:state.document_id,...state.workflow_ref};
      }
    }
    if(fault.startsWith('ctrl-enter-draft-reprepare')){
      const current={intent:'existing_workflow',workflow_ref:ref,timeout_ms:5000};
      const withoutRefusal=fault.startsWith('ctrl-enter-draft-reprepare-without-refusal');
      if(!withoutRefusal){
        const refused=await client.callTool({name:'dock_prepare',arguments:{...current,operation_id:'refused-entry',
          graph_navigation:{direction:'enter',open_in_new_tab:true,node_ref:{
            document_id:ref.document_id,workflow_id:ref.workflow_id,node_id:'missing-submodel',
          }}}});
        assert.notEqual(refused.isError,true,JSON.stringify(refused));
        const refusal=session.metadata.workspacePreparation.state;
        assert.equal(refusal.status,'NOT_READY');
        assert.equal(refusal.phase,'graph_navigation');
        assert.equal(refusal.effect_possible,false);
        assert.deepEqual(refusal.trace,[]);
      }
      const request={...current,operation_id:'reprepare-child'};
      const reprepared=await client.callTool({name:'dock_prepare',arguments:request});
      assert.notEqual(reprepared.isError,true,JSON.stringify(reprepared));
      const state=session.metadata.workspacePreparation.state;
      assert.equal(state.status,'READY',JSON.stringify(state));
      assert.deepEqual(state.workflow_ref,{tab_tid:ref.tab_tid,prefix:ref.prefix,
        workflow_id:ref.workflow_id,navigation_path:ref.navigation_path});
      if(withoutRefusal){
        assert.equal(state.navigation_origin_tab_tid,openingTab);
        assert.notEqual(session.metadata.workspacePreparation.after_refused_navigation,true);
        await page.evaluate(()=>{
          window.replayGestures=[];
          for(const event of ['click','keydown'])document.addEventListener(event,()=>replayGestures.push(event),true);
        });
      }
      if(withoutRefusal||fault==='ctrl-enter-draft-reprepare-replay'){
        // The first preparation completed, but its reply never reached the caller.
        const replay=await client.callTool({name:'dock_prepare',arguments:request});
        assert.notEqual(replay.isError,true,JSON.stringify(replay));
        const {workspace}=JSON.parse(replay.content[0].text);
        assert.equal(workspace.status,'READY',workspace.reason);
        assert.equal(workspace.replayed,true);
        assert.deepEqual(workspace.workflow_ref,state.workflow_ref);
        if(withoutRefusal)assert.deepEqual(await page.evaluate(()=>replayGestures),[]);
      }
    }
    assert.equal(await page.evaluate(()=>navigationKeys),2);
    const sessionChanged=fault==='ctrl-enter-draft-reprepare-without-refusal-session-changed';
    if(sessionChanged)await page.evaluate(()=>{
      const connection=bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
      connection.Session={...connection.Session};
    });
    const error=await closeManagedResources({bridge,session,client},[]).then(()=>null,error=>error);
    const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
    if(sessionChanged){
      assert.equal(cleanup.status,'BLOCKED',JSON.stringify(cleanup));
      assert.equal(cleanup.reason,'DRAFT_PREPARATION_UNCONFIRMED');
      assert.equal(error?.message,'LOGINOM_RUNTIME_CLEANUP_FAILED');
      assert.deepEqual(await page.evaluate(()=>gestures),{close:0,avatar:0,logout:0});
      assert.deepEqual(await page.evaluate(()=>shareCalls),{opened:[],closed:[],save:0,saveAs:0});
      assert.equal(await page.evaluate(()=>packageCount()),1);
      return;
    }
    assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify({error:error?.message,cleanup,native:f.cleanup,events:f.events}));
    assert.ifError(error);
    assert.equal(cleanup.package_closed,true);
    assert.equal(cleanup.logged_out,true);
    assert.equal(await page.evaluate(()=>__loginomDockCleanupV1.tab.dataset.tid),openingTab);
    assert.equal(cleanup.policy,ctrlEnterDraft?'unsaved_draft':'opened_saved_package');
    assert.deepEqual(await page.evaluate(()=>shareCalls),{opened:[],closed:[ctrlEnterDraft?null:packagePath],save:0,saveAs:0});
    assert.equal(f.saves,0);
    assert.equal(await page.evaluate(()=>packageCount()),0);
    if(!ctrlEnterDraft){
      const reopened=await page.evaluate(path=>bg.app.Application.FInstance.FMainForm.DoOpenPackageFile(path).Node.data.node.ReadOnly,packagePath);
      assert.equal(reopened,false);
    }
    return;
  }
  if(f.preparedEntry){
    const opened=JSON.parse(prepared.content[0].text).workspace;
    const executed=await client.callTool({name:'dock_scenario_execution',arguments:{operation_id:'deactivate-box',
      document_id:opened.document_id,workflow_id:opened.workflow_ref.workflow_id,mode:'deactivate_subnodes',node_id:'own-submodel'}});
    assert.equal(executed.structuredContent?.status,'SUCCEEDED',JSON.stringify(executed));
    const workflow_ref={...opened.workflow_ref,document_id:opened.document_id};
    const operation_id='refused-entry';
    const control_tid='MF;TF-1;Graph;Box;GenericEnterLabel;Label';
    const request={intent:'existing_workflow',operation_id,timeout_ms:1000,workflow_ref,
      graph_navigation:{direction:'enter',node_ref:{document_id:opened.document_id,
        workflow_id:opened.workflow_ref.workflow_id,node_id:'own-submodel'}}};
    const downgrade=fault==='prepared-entry-downgrade';
    const attempts=fault==='prepared-entry-repeated'?3:downgrade?2:1;
    for(let i=0;i<attempts;i++){
      const selectionTrial=downgrade&&i===1;
      if(selectionTrial)await page.evaluate(id=>{
        const receipts=__loginomDockPreparationV1.receipts, receipt=receipts.get(id);
        const {navigationOwner:owner,navigationGraph:graph}=receipt;
        const body=graph.view.getState(owner.FCell).shape.node;
        graph.view.getState(owner.FEnterLabel.FCell).text.node.remove();
        owner.FEnterLabel.FCell.visible=false;
        const selection=document.createElement('section');
        selection.dataset.tid=body.dataset.tid+';NodesControls';
        selection.style.pointerEvents='none';
        selection.onclick=()=>gestures.navigation++;
        graph.container.append(selection);
        owner.FControls={parent:owner,FCell:{parent:owner.FCell}};
        const read=graph.view.getState;
        graph.view.getState=cell=>cell===owner.FEnterLabel.FCell?null
          :cell===owner.FControls.FCell?{shape:{node:selection}}:read(cell);
        receipts.delete(id);
      },operation_id);
      const reply=await client.callTool({name:'dock_prepare',arguments:request});
      assert.equal(JSON.parse(reply.content[0].text).workspace?.status,'NOT_READY',reply.content[0].text);
      const {state}=session.metadata.workspacePreparation;
      assert.match(state.reason,/attempting click action \(trial run\)/);
      assert.equal(state.effect_possible,false);
      assert.equal(state.verification_required,false);
      assert.deepEqual(state.trace,selectionTrial?[]:[{event:'graph_navigation_prepared',direction:'enter',control_tid}]);
      assert.deepEqual(await page.evaluate(id=>{
        const receipt=__loginomDockPreparationV1.receipts.get(id);
        return receipt?{phase:receipt.phase,started:receipt.navigationStarted??null}:null;
      },operation_id),selectionTrial?null:{phase:'reserved',started:null});
      assert.equal(session.metadata.workspaceReady,false);
    }
    const rejected=await client.callTool({name:'dock_scenario_execution',arguments:{operation_id:'second-deactivate',
      document_id:opened.document_id,workflow_id:opened.workflow_ref.workflow_id,mode:'deactivate_subnodes',node_id:'own-submodel'}});
    assert.equal(rejected.isError,true,JSON.stringify(rejected));
    assert.equal(f.events.filter(event=>event==='scenario-execution').length,1);
    await page.evaluate(({operation_id,fault})=>{
      const receipts=__loginomDockPreparationV1.receipts, receipt=receipts.get(operation_id);
      if(fault==='prepared-entry-started')receipt.navigationStarted=true;
      if(fault==='prepared-entry-other-pending')receipts.set('unfinished',{...receipt,phase:'effect_possible',navigationStarted:true});
      if(fault==='prepared-entry-request')receipt.request=JSON.stringify({...JSON.parse(receipt.request),session:'other-session'});
      if(fault==='prepared-entry-source')receipt.navigationSource={...receipt.navigationSource};
      if(fault==='prepared-entry-owner')receipt.navigationOwner={...receipt.navigationOwner};
    },{operation_id,fault});
    const blocked=!['prepared-entry','prepared-entry-repeated'].includes(fault);
    const error=await closeManagedResources({bridge,session,client},[]).then(()=>null,error=>error);
    const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
    if(blocked){
      assert.match(error?.message??'',/LOGINOM_RUNTIME_CLEANUP_FAILED/);
      assert.equal(cleanup.status,'BLOCKED');
      assert.equal(cleanup.reason,downgrade?'CONFIRMED_SAVE_REQUIRED':'NAVIGATION_RESERVATION_UNCONFIRMED');
      assert.deepEqual(await page.evaluate(()=>gestures),{close:0,avatar:0,logout:0,navigation:0});
      assert.equal(await page.evaluate(()=>packageCount()),1);
      assert.equal(f.saves,0);
      return;
    }
    assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify({shutdown_error:error?.message,cleanup}));
    assert.ifError(error);
    assert.equal(cleanup.policy,'opened_saved_package');
    assert.equal(cleanup.save_operation_id,null);
    assert.deepEqual(await page.evaluate(()=>gestures),{close:1,avatar:1,logout:1,navigation:0});
    assert.deepEqual(await page.evaluate(()=>shareCalls),{opened:[],closed:[packagePath],save:0,saveAs:0});
    assert.equal(await page.evaluate(()=>packageCount()),0);
    assert.equal(f.saves,0);
    assert.equal(session.metadata.workspaceReady,false);
    return;
  }
  if(replaceDraft){
    const submodel='00000000-0000-4000-8000-000000000001',report='00000000-0000-4000-8000-000000000002';
    const hash=share==='personal'?'#packages/./team/result.lgp':'#packages'+packagePath;
    for(const [index,tail] of ['Unit2/workflow','Unit2','reports/'+report,'Unit2/workflow/'+submodel].entries()){
      const opened=await client.callTool({name:'dock_package_open_url',arguments:{operation_id:'follow-share-'+index,url:url+hash+'/'+tail}});
      assert.equal(opened.structuredContent?.status,'SUCCEEDED',JSON.stringify(opened));
      assert.equal(opened.structuredContent.output.target_path,tail);
      assert.deepEqual(opened.structuredContent.output.package_ref,{path:packagePath,persisted:true,read_only:false});
      assert.equal(session.metadata.workspacePreparation.state.package_tab_tid,'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2');
    }
    const packagesBefore=await page.evaluate(()=>packageCount());
    const error=await closeManagedResources({bridge,session,client},[]).then(()=>null,error=>error);
    const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
    assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify({shutdown_error:error?.message,cleanup,packagesBefore}));
    assert.ifError(error);
    assert.equal(packagesBefore,1);
    assert.equal(cleanup.package_closed,true);
    assert.equal(cleanup.logged_out,true);
    assert.equal(cleanup.policy,'opened_saved_package');
    assert.equal(cleanup.save_operation_id,null);
    assert.deepEqual(await page.evaluate(()=>shareCalls),{opened:[packagePath],closed:[null,packagePath],save:0,saveAs:0});
    assert.equal(await page.evaluate(()=>packageCount()),0);
    const reopened=await page.evaluate(async path=>{
      const main=bg.app.Application.FInstance.FMainForm;
      const {Node:{data:{node}}}=main.DoOpenPackageFile(path);
      const closed=await main.FMapTree.ClosePackage(node,false,true);
      return {readOnly:node.ReadOnly,closed};
    },packagePath);
    assert.deepEqual(reopened,{readOnly:false,closed:true});
    assert.equal(await page.evaluate(()=>packageCount()),0);
    assert.equal(f.saves,0);
    return;
  }
  if(draftShare){
    assert.equal(session.metadata.workspacePreparation.state.created_draft,true);
    const refused=await client.callTool({name:'dock_package_open_url',arguments:{operation_id:'follow-share',
      url:url+'#packages'+packagePath+'/'+share}});
    assert.equal(refused.structuredContent?.error?.code,'SHARE_TARGET_NOT_FOUND',JSON.stringify(refused));
    const error=await closeManagedResources({bridge,session,client},[]).then(()=>null,error=>error);
    const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
    assert.equal(cleanup.reason,null,JSON.stringify({shutdown_error:error?.message,cleanup}));
    assert.ifError(error);
    assert.equal(refused.structuredContent.status,'NOT_APPLIED');
    assert.equal(refused.structuredContent.cleanup_complete,true);
    assert.equal(cleanup.status,'SUCCEEDED');
    assert.equal(cleanup.policy,'unsaved_draft');
    assert.equal(cleanup.package_closed,true);
    assert.equal(cleanup.logged_out,true);
    assert.deepEqual(await page.evaluate(()=>shareCalls),{opened:[packagePath],closed:[packagePath,null],save:0,saveAs:0});
    assert.equal(f.saves,0);
    return;
  }
  if(share){
    if(dirty){
      const saved=await client.callTool({name:'dock_action_run',arguments:{operation_id:'own-save',
        action_key:'package.save_checkpoint',parameters:{path:packagePath}}});
      assert.equal(JSON.parse(saved.content[0].text).status,'SUCCEEDED',JSON.stringify(saved));
      await page.evaluate(()=>{window.modified=true;});
    }
    const opened=await client.callTool({name:'dock_package_open_url',arguments:{operation_id:'follow-share',
      url:url+'#packages'+packagePath+'/'+share}});
    assert.equal(opened.structuredContent?.status,'SUCCEEDED',JSON.stringify(opened));
    assert.equal(opened.structuredContent.output.package_ref.read_only,false);
    assert.equal(session.metadata.workspacePreparation.operation_id,'follow-share');
    assert.equal(session.metadata.workspacePreparation.state.workflow_ref,null);
    const error=await closeManagedResources({bridge,session},[]).then(()=>null,error=>error);
    const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
    assert.equal(cleanup.status,dirty?'BLOCKED':'SUCCEEDED',JSON.stringify(cleanup));
    assert.equal(cleanup.reason,dirty?'UNSAVED_CHANGES':null,JSON.stringify(cleanup));
    assert.equal(cleanup.package_closed,!dirty);
    assert.equal(cleanup.logged_out,!dirty);
    assert.equal(cleanup.unsaved_changes_discarded,false);
    assert.equal(f.saves,Number(dirty));
    assert.deepEqual(await page.evaluate(()=>gestures),dirty?{close:0,avatar:0,logout:0}:{close:1,avatar:1,logout:1});
    if(dirty)assert.match(error?.message??'',/LOGINOM_RUNTIME_CLEANUP_FAILED/);
    else assert.ifError(error);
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

for(const imported of [true,false])
test(imported?'LAB-666 stopped Import opening releases before package close/logout and managed ACK':
 'CLI shutdown blocks discard after abandoning a text export with unknown effects',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'cleanup-stopped-node-'));
 const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
 const type=imported?'imports.text':'exports.text';
 const f=current={scenario:imported?'opened-edited':'opened-export-unknown',stoppedNodeType:type,events:[],saves:0,path,catalog};
 const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
  metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
  artifactStore:{list:()=>[],async releaseUploads(){}}};
 const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
  mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
  loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
 const client=new AgentClient({name:'stopped-node-cleanup',version:'1'});
 try{
  const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
  assert.notEqual((await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:path}})).isError,true);
  f.runtime.startNodeApply({operation_id:'stopped-node',contract_revision:'1.0.0',document_id:'own-doc',
   workflow_ref:{workflow_id:'own-workflow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
   target:imported?{kind:'new',type,label:'Source',position:{x:320,y:280}}:{kind:'existing',type,
    ref:{document_id:'own-doc',workflow_id:'own-workflow',node_id:'source'}},inputs:[],mode:'delimited',parameters:{},mappings:[],
   finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
  const stopped=await f.runtime.waitNodeApply('stopped-node',{timeoutMs:1000});
  assert.ok(stopped.outcome,JSON.stringify(stopped));
  assert.equal(stopped.outcome.error.code,'NODE_APPLY_STOPPED');assert.equal(stopped.outcome.output.pending_phase,'open');
  assert.equal(f.runtime.hasUnsettledWork(),true);
  const released=await f.runtime.recover('stopped-node',{strategy:'abandon_operation',recoveryOperationId:'release-stopped-node'});
  assert.equal(released.status,'SUCCEEDED',JSON.stringify(released));assert.equal(f.runtime.hasUnsettledWork(),false);
  const closed=await closeManagedResources({bridge,session},[]).then(()=>({ok:true}),error=>({ok:false,error:error.message}));
  const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
  if(!imported){
    const original=released.output.original_outcome;
    assert.equal(original.effect_possible,true);
    assert.equal(original.output.configuration.status,'unknown');assert.equal(original.output.execution.status,'unknown');
    assert.equal(cleanup.status,'BLOCKED');assert.equal(cleanup.reason,'AMBIGUOUS_OPERATION');
    assert.match(closed.error,/LOGINOM_RUNTIME_CLEANUP_FAILED/);
    assert.equal(f.events.includes('package-cleanup'),false);
    assert.equal(f.events.includes('browser-close'),true);
    return;
  }
  assert.equal(closed.ok,true,JSON.stringify({released,closed}));
  assert.equal(cleanup.status,'SUCCEEDED');assert.equal(cleanup.package_closed,true);assert.equal(cleanup.logged_out,true);
  assert.equal(cleanup.unsaved_mutations_discarded,true);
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
    assert.equal(cleanup.status,scenario==='opened-uncertain'?'BLOCKED':'SUCCEEDED');
    assert.equal(f.events.filter(e=>e==='package-cleanup').length,scenario==='opened-uncertain'?0:1);
    if(scenario!=='opened-uncertain'){
      assert.equal(cleanup.package_closed,true);assert.equal(cleanup.logged_out,true);
      assert.equal(cleanup.unsaved_changes_discarded,scenario==='opened-dirty');
      assert.equal(cleanup.unsaved_mutations_discarded,false);
      assert.ok(f.events.indexOf('node-drained')<f.events.indexOf('package-cleanup'));
      await closeManagedResources({bridge},[]);
    }else{
      assert.notEqual(cleanup.package_closed,true);assert.notEqual(cleanup.logged_out,true);
      assert.equal(cleanup.reason,'AMBIGUOUS_OPERATION');
      await assert.rejects(closeManagedResources({bridge},[]),/LOGINOM_RUNTIME_CLEANUP_FAILED/);
    }
  }finally{
    f.finish.resolve();await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
    await closing;await client.close();await bridge.close().catch(()=>{});
    await rm(directory,{recursive:true,force:true});
  }
 });

test('managed shutdown records the native connection timeline before closing the browser',async t=>{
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

async function deletePreparedNode(client, session, failures, operation_id='delete-node') {
  const {document_id,workflow_ref:{workflow_id}}=session.metadata.workspacePreparation.state;
  const reply=await client.callTool({name:'dock_node_delete',arguments:{operation_id,document_id,
    workflow_ref:{workflow_id},node:{document_id,workflow_id,node_id:'owned-node'}}});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',JSON.stringify({reply,failures}));
}

const openedNavigationRefusals=['','-repeated','-real-click','-after-uncertain','-trace','-effect','-unverified','-operation','-session',
  '-document','-workflow','-tab','-path','-unowned','-unsettled','-unknown-action','-save-as','-native-session','-native-account',
  '-native-session-during-close','-native-package','-native-tab','-native-running','-dirty','-desktop'].map(suffix=>'opened-nav-refused'+suffix);
const openedConnectionFailures={
  'opened-saved-postgres-validation':{ownSave:true,mutation:true},
  'opened-postgres-password-prompt':{mutation:true,outcome:{error:{code:'POSTGRES_PASSWORD_PROMPT_REQUIRED'}}},
  'opened-saved-postgres-incomplete-cleanup':{ownSave:true,uncertain:true,outcome:{cleanup_complete:false}},
  'opened-saved-postgres-no-deactivation':{ownSave:true,uncertain:true,outcome:{output:{deactivated_for_edit:false}}},
  'opened-saved-postgres-no-effect':{ownSave:true,outcome:{effect_possible:false}},
  'opened-saved-postgres-other-error':{ownSave:true,uncertain:true,outcome:{error:{code:'POSTGRES_UNCONFIRMED'}}},
  'opened-saved-postgres-ambiguous':{ownSave:true,uncertain:true,outcome:{status:'AMBIGUOUS'}},
  'opened-saved-postgres-other-action':{ownSave:true,uncertain:true,actionKey:'node.delete'},
  'opened-saved-postgres-mismatched-id':{ownSave:true,outcome:{operation_id:'different-operation'}},
  'opened-saved-warehouse-validation':{ownSave:true,uncertain:true,actionKey:'connection.warehouse',
    outcome:{error:{code:'WAREHOUSE_VALIDATION_FAILED'}}},
  'opened-saved-warehouse-password-prompt':{ownSave:true,mutation:true,actionKey:'connection.warehouse',
    outcome:{error:{code:'WAREHOUSE_PASSWORD_PROMPT_REQUIRED'}}},
  'opened-saved-warehouse-connect-test':{ownSave:true,mutation:true,actionKey:'connection.warehouse',
    outcome:{error:{code:'WAREHOUSE_CONNECT_TEST_FAILED'}}},
  'opened-saved-warehouse-edit-unavailable':{ownSave:true,uncertain:true,actionKey:'connection.warehouse',
    outcome:{error:{code:'WAREHOUSE_EDIT_UNAVAILABLE'}}},
  'opened-saved-warehouse-unconfirmed':{ownSave:true,uncertain:true,actionKey:'connection.warehouse',
    outcome:{error:{code:'WAREHOUSE_UNCONFIRMED'}}},
  'opened-saved-mysql-connect-test':{ownSave:true,mutation:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_CONNECT_TEST_FAILED'}}},
  'opened-saved-mysql-password-save-disabled':{ownSave:true,mutation:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_PASSWORD_SAVE_DISABLED'}}},
  'opened-saved-mysql-field-disabled':{ownSave:true,mutation:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_FIELD_DISABLED'}}},
  'opened-saved-mysql-pool-mode-required':{ownSave:true,mutation:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_POOL_MODE_REQUIRED'}}},
  'opened-saved-mysql-pool-mode-required-incomplete-cleanup':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_POOL_MODE_REQUIRED'},cleanup_complete:false}},
  'opened-saved-mysql-pool-mode-required-ambiguous':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_POOL_MODE_REQUIRED'},status:'AMBIGUOUS'}},
  'opened-saved-mysql-pool-mode-required-no-deactivation':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_POOL_MODE_REQUIRED'},output:{deactivated_for_edit:false}}},
  'opened-saved-mysql-pool-mode-required-not-applied':{ownSave:true,dirty:false,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_POOL_MODE_REQUIRED'},status:'NOT_APPLIED',effect_possible:false,output:{deactivated_for_edit:false}}},
  'opened-saved-mysql-unsafe-address':{ownSave:true,mutation:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_UNSAFE_ADDRESS'}}},
  'opened-saved-mysql-unsafe-address-incomplete-cleanup':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_UNSAFE_ADDRESS'},cleanup_complete:false}},
  'opened-saved-mysql-unsafe-address-ambiguous':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_UNSAFE_ADDRESS'},status:'AMBIGUOUS'}},
  'opened-saved-mysql-unsafe-address-no-deactivation':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_UNSAFE_ADDRESS'},output:{deactivated_for_edit:false}}},
  'opened-saved-mysql-path-unconfirmed':{ownSave:true,mutation:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_PATH_UNCONFIRMED'}}},
  'opened-saved-mysql-path-unconfirmed-incomplete-cleanup':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_PATH_UNCONFIRMED'},cleanup_complete:false}},
  'opened-saved-mysql-path-unconfirmed-ambiguous':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_PATH_UNCONFIRMED'},status:'AMBIGUOUS'}},
  'opened-saved-mysql-path-unconfirmed-no-deactivation':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_PATH_UNCONFIRMED'},output:{deactivated_for_edit:false}}},
  'opened-saved-mysql-password-edit-unavailable':{ownSave:true,mutation:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_PASSWORD_EDIT_UNAVAILABLE'}}},
  'opened-saved-mysql-password-edit-unavailable-incomplete-cleanup':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_PASSWORD_EDIT_UNAVAILABLE'},cleanup_complete:false}},
  'opened-saved-mysql-password-edit-unavailable-ambiguous':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_PASSWORD_EDIT_UNAVAILABLE'},status:'AMBIGUOUS'}},
  'opened-saved-mysql-password-edit-unavailable-no-deactivation':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_PASSWORD_EDIT_UNAVAILABLE'},output:{deactivated_for_edit:false}}},
  'opened-saved-mysql-edit-unavailable':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_EDIT_UNAVAILABLE'}}},
  'opened-saved-mysql-unconfirmed':{ownSave:true,uncertain:true,actionKey:'connection.mysql',
    outcome:{error:{code:'MYSQL_UNCONFIRMED'}}},
};
for(const scenario of ['opened-clean','opened-navigated',...openedNavigationRefusals,'opened-read-only','opened-dirty','opened-edited','opened-edited-saved','opened-saved-edited','opened-js-mapping-read',
  'opened-uncertain-saved','opened-saved-uncertain','opened-saved-manual-edit-share-url',
  'opened-path-mismatch','opened-busy','opened-unsettled','opened-not-persisted','opened-desktop',...Object.keys(openedConnectionFailures)])
 test('normal shutdown of an opened package without Save: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-opened-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const refusedNavigation=openedNavigationRefusals.includes(scenario);
  const afterSaveAs=scenario==='opened-nav-refused-save-as';
  const desktop=scenario.endsWith('-desktop');
  const f=current={scenario,refusedNavigation,events:[],busy:false,saves:0,path,receipts:new Map(),catalog};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){
      const prep=this.metadata.workspacePreparation;
      if(prep?.state?.phase!=='graph_navigation'||!f.changedRef)return;
      const request=JSON.parse(prep.identity);
      Object.assign(request.workflow_ref,f.changedRef);
      prep.identity=JSON.stringify(request);
    },
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:!desktop},session);
  const client=new AgentClient({name:'opened-cleanup',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const prepared=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',
      package_path:['opened-path-mismatch','opened-nav-refused-unowned'].includes(scenario)?secondPath:path}});
    assert.notEqual(prepared.isError,true,JSON.stringify(prepared));
    const navigated=scenario==='opened-navigated';
    if(navigated){
      const parent=JSON.parse(prepared.content[0].text).workspace;
      assert.equal(parent.status,'READY',parent.reason);
      const navigate=async (from,graph_navigation)=>{
        const reply=await client.callTool({name:'dock_prepare',arguments:{intent:'existing_workflow',
          operation_id:'saved-package-'+graph_navigation.direction,
          workflow_ref:{...from.workflow_ref,document_id:from.document_id},graph_navigation}});
        const state=JSON.parse(reply.content[0].text).workspace;
        assert.equal(state?.status,'READY',reply.content[0].text);
        return state;
      };
      const child=await navigate(parent,{direction:'enter',node_ref:{
        document_id:parent.document_id,workflow_id:parent.workflow_ref.workflow_id,node_id:'own-submodel'}});
      assert.notEqual(child.workflow_ref.workflow_id,parent.workflow_ref.workflow_id);
      const returned=await navigate(child,{direction:'leave'});
      assert.deepEqual(returned.workflow_ref,parent.workflow_ref);
    }
    if(refusedNavigation){
      const state=JSON.parse(prepared.content[0].text).workspace;
      assert.equal(state.status,'READY',state.reason);
      const executed=await client.callTool({name:'dock_scenario_execution',arguments:{operation_id:'deactivate-box',
        document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id,mode:'deactivate_subnodes',node_id:'own-submodel'}});
      assert.equal(executed.structuredContent?.status,'SUCCEEDED',JSON.stringify(executed));
      if(afterSaveAs){
        f.reopen=true;
        const reply=await client.callTool({name:'dock_action_run',arguments:{operation_id:'own-save',
          action_key:'package.save_as',parameters:{path:secondPath}}});
        assert.notEqual(reply.isError,true,JSON.stringify(reply));
      }
      const ref={...state.workflow_ref,document_id:state.document_id};
      if(scenario==='opened-nav-refused-document')f.changedRef={document_id:'foreign-document'};
      if(scenario==='opened-nav-refused-workflow')f.changedRef={workflow_id:'foreign-workflow'};
      if(scenario==='opened-nav-refused-tab')f.changedRef={tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-2',prefix:'MF;TF-2'};
      if(scenario==='opened-nav-refused-path')f.changedRef={navigation_path:[{tid:'foreign-scenario',label:'Scenario'}]};
      const attempts=['opened-nav-refused-repeated','opened-nav-refused-after-uncertain'].includes(scenario)?3:1;
      for(let attempt=0;attempt<attempts;attempt++){
        const reply=await client.callTool({name:'dock_prepare',arguments:{intent:'existing_workflow',operation_id:'refused-entry-'+attempt,
          workflow_ref:ref,graph_navigation:{direction:'enter',node_ref:{
            document_id:ref.document_id,workflow_id:ref.workflow_id,node_id:'own-submodel'}}}});
        const refusal=JSON.parse(reply.content[0].text).workspace;
        assert.equal(refusal?.status,'NOT_READY',reply.content[0].text);
        const {state:held,effect_possible}=session.metadata.workspacePreparation;
        assert.equal(held.phase,'graph_navigation');
        assert.equal(held.effect_possible,scenario==='opened-nav-refused-effect');
        assert.equal(effect_possible,held.effect_possible);
        assert.equal(held.verification_required,scenario==='opened-nav-refused-unverified'?undefined:held.effect_possible);
        assert.equal(held.trace.length,Number(scenario==='opened-nav-refused-trace'));
        assert.equal(held.document_id,undefined);
        assert.equal(held.workflow_ref,undefined);
        assert.equal(session.metadata.workspaceReady,false);
      }
      assert.equal(f.events.filter(event=>event==='navigation-trial').length,attempts);
      assert.equal(f.events.filter(event=>event==='navigation-click').length,
        Number(['opened-nav-refused-real-click','opened-nav-refused-after-uncertain'].includes(scenario)));
      assert.ok(f.events.indexOf('scenario-execution')<f.events.indexOf('navigation-trial'));
    }
    if(scenario==='opened-js-mapping-read'){
      const operation_id='read-js-mapping';
      await f.recordAction({phase:'node_phase_completed',action_key:'node.apply',operation_id,
        receipt:{phase:'input_mapping',status:'verified',effect_possible:true,receipt_id:operation_id+':input_mapping',value:{mapping_changes:0}}});
      await f.recordAction({phase:'completed',action_key:'node.apply',operation_id,
        parameters:{document_id:'own-doc',target:{kind:'existing',type:'programming.javascript'},finish:'close'},
        outcome:{status:'SUCCEEDED',action_key:'node.apply',operation_id,effect_possible:true,cleanup_complete:true,
          output:{configuration:{status:'discarded'},execution:{status:'not_requested'}}}});
    }
    const edit = operationId => deletePreparedNode(client,session,f.failureMessages,operationId);
    if(scenario.startsWith('opened-edited')||scenario==='opened-saved-edited')await edit();
    const recordUnconfirmedDelete=()=>f.recordAction({phase:'completed',action_key:'node.delete',operation_id:'unconfirmed-delete',
      parameters:{document_id:'own-doc'},outcome:{status:'FAILED',action_key:'node.delete',operation_id:'unconfirmed-delete',
        effect_possible:true,cleanup_complete:true}});
    if(['opened-uncertain-saved','opened-nav-refused-unknown-action'].includes(scenario))await recordUnconfirmedDelete();
    const connectionFailure=openedConnectionFailures[scenario];
    const saved=connectionFailure?.ownSave||['opened-saved-edited','opened-edited-saved','opened-uncertain-saved','opened-saved-uncertain',
      'opened-saved-manual-edit-share-url'].includes(scenario);
    if(saved){
      const reply=await client.callTool({name:'dock_action_run',arguments:{operation_id:'own-save',
        action_key:'package.save_checkpoint',parameters:{path}}});
      assert.notEqual(reply.isError,true,JSON.stringify(reply));
      // Only a new operation after Save counts as a new edit.
      if(scenario==='opened-saved-edited')await edit('delete-node-after-save');
      if(scenario==='opened-edited-saved')await edit();
    }
    if(connectionFailure){
      const {actionKey:action_key='connection.postgres',outcome}=connectionFailure;
      const operation_id='configure-connection';
      await f.recordAction({phase:'studio_op_completed',action_key,operation_id,checkpoint:{documentId:'own-doc'},
        parameters:{allow_deactivate:true},
        outcome:{status:'FAILED',action_key,operation_id,effect_possible:true,cleanup_complete:true,
          output:{deactivated_for_edit:true},error:{code:'POSTGRES_VALIDATION_FAILED'},...outcome}});
      // A dirty tab also tests the guard when the receipt gives no evidence of an owned edit.
      f.modifiedBeforeClose=connectionFailure.dirty!==false;
    }
    if(scenario==='opened-saved-uncertain')await recordUnconfirmedDelete();
    if(scenario==='opened-saved-manual-edit-share-url'){
      const staleId='stale-share-url';
      await f.recordAction({phase:'studio_op_completed',action_key:'package.open_url',operation_id:staleId,
        checkpoint:{documentId:'own-doc'},outcome:{status:'FAILED',action_key:'package.open_url',operation_id:staleId,
          effect_possible:true,cleanup_complete:true,output:{},error:{code:'SHARE_TARGET_NOT_FOUND'}}});
      const operation_id='follow-share-url';
      await f.recordAction({phase:'studio_op_completed',action_key:'package.open_url',operation_id,
        checkpoint:{documentId:'own-doc'},outcome:{status:'SUCCEEDED',action_key:'package.open_url',operation_id,
          effect_possible:true,cleanup_complete:true,output:{}}});
    }
    if(scenario==='opened-not-persisted')session.metadata.workspacePreparation.state.package_ref.persisted=false;
    f.busy=scenario==='opened-busy';f.unsettled=['opened-unsettled','opened-nav-refused-unsettled'].includes(scenario);
    const result=await bridge.close();
    if(desktop){
      assert.equal(result.package_cleanup,undefined);
      assert.equal(f.events.includes('package-cleanup'),false);
      return;
    }
    const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
    assert.equal(result.browser_transport_closed,true);assert.equal(f.saves,Number(saved||afterSaveAs));
    assert.equal(cleanup.save_operation_id,saved||afterSaveAs?'own-save':null);
    if(connectionFailure){
      const {mutation=false,uncertain=false,dirty=true}=connectionFailure;
      const closed=mutation||!dirty;
      assert.equal(cleanup.status,closed?'SUCCEEDED':'BLOCKED',JSON.stringify({cliDiscard:f.cleanupOptions?.cliDiscard,cleanup}));
      if(uncertain){
        assert.equal(cleanup.reason,'AMBIGUOUS_OPERATION');
        assert.equal(f.events.includes('package-cleanup'),false);
      }else{
        assert.equal(f.cleanupOptions.cliDiscard,mutation?'unsaved_mutations':'require_clean');
        assert.equal(cleanup.reason,closed?null:'UNSAVED_CHANGES');
        assert.equal(cleanup.policy,saved?'last_confirmed_own_save':'opened_saved_package');
      }
      assert.equal(cleanup.package_closed===true,closed);
      assert.equal(cleanup.logged_out===true,closed);
      assert.equal(cleanup.unsaved_changes_discarded===true,mutation);
      assert.equal(cleanup.unsaved_mutations_discarded===true,mutation);
      return;
    }
    if(scenario==='opened-saved-manual-edit-share-url'){
      assert.equal(f.cleanupOptions.cliDiscard,'require_clean');
      assert.equal(cleanup.status,'BLOCKED');
      assert.equal(cleanup.reason,'UNSAVED_CHANGES');
      assert.equal(cleanup.package_closed,false);
      assert.equal(cleanup.unsaved_changes_discarded,false);
      assert.equal(cleanup.unsaved_mutations_discarded,false);
      return;
    }
    const dirty=['opened-dirty','opened-edited','opened-saved-edited','opened-nav-refused-dirty'].includes(scenario);
    const warned=['opened-edited','opened-saved-edited','opened-nav-refused-dirty'].includes(scenario);
    const closed=dirty||saved&&scenario!=='opened-saved-uncertain'||['opened-clean','opened-navigated','opened-nav-refused',
      'opened-nav-refused-repeated','opened-read-only','opened-js-mapping-read'].includes(scenario);
    assert.equal(cleanup.status,closed?'SUCCEEDED':'BLOCKED',cleanup.reason);
    if(scenario==='opened-saved-uncertain')assert.equal(cleanup.reason,'AMBIGUOUS_OPERATION');
    assert.equal(f.events.includes('package-cleanup'),closed||scenario==='opened-dirty');
    if(refusedNavigation){
      assert.equal(session.metadata.workspaceReady,false);
      if(f.cleanupOptions)assert.equal(f.cleanupOptions.cliDiscard,'unsaved_mutations');
    }
    if(scenario.startsWith('opened-nav-refused-native-'))assert.equal(cleanup.reason,
      scenario==='opened-nav-refused-native-session-during-close'?'CLEANUP_SESSION_CHANGED':'ORIGINAL_OPEN_SESSION_UNCONFIRMED');
    if(closed){
      assert.equal(cleanup.package_closed,true);assert.equal(cleanup.logged_out,true);
      assert.equal(cleanup.policy,saved?'last_confirmed_own_save':'opened_saved_package');assert.equal(cleanup.package_path,path);
      assert.equal(cleanup.unsaved_changes_discarded,dirty);
      assert.equal(cleanup.unsaved_mutations_discarded??false,warned);
      if(scenario==='opened-js-mapping-read')assert.equal(f.cleanupOptions.cliDiscard,'no_mutations');
      assert.equal(f.cleanupOptions.diagnosticDiscard,false);assert.equal(f.cleanupOptions.diagnosticReadOnly,scenario==='opened-read-only');
      assert.equal(f.cleanupOptions.documentId,'own-doc');
      assert.equal(f.cleanupOptions.tabTid,navigated||refusedNavigation?'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1':'own-tab');
    }
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
 });

const ambiguousStorageReturn={status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false};
for(const [transition,openAgain,history,view,{result,error,steps=4,blocksCleanup=false}={}] of [
  [null,false],['reload',false],['draft replacement',false],['reload',true],['draft replacement',true],
  [null,false,'edit before second Open'],[null,false,'edit after second Open'],
  ['reload',true,'edit before second Open'],[null,false,'confirmed Save'],[null,false,'admitted Save'],
  [null,false,null,'storage list'],[null,false,null,'storage source'],
  [null,false,null,'direct UI action'],[null,false,null,'direct UI action with a storage navigation ID'],
  [null,false,null,'ambiguous storage navigation'],[null,false,null,'incomplete storage navigation'],
  [null,false,null,'storage list with an unverified workflow return',{result:ambiguousStorageReturn,blocksCleanup:true}],
  [null,false,null,'storage source with an unverified workflow return',{result:ambiguousStorageReturn,blocksCleanup:true}],
  [null,false,null,'storage source with an unsettled failure',{
    result:{status:'FAILED',effect_possible:true,cleanup_complete:false},blocksCleanup:true,
  }],
  [null,false,null,'storage list throws after navigation',{error:Error('Storage return interrupted'),blocksCleanup:true}],
  [null,false,null,'storage list throws before navigation',{error:Error('Storage admission refused'),steps:0}],
])
test(view?'normal shutdown with two open packages after '+view:
  history?'normal shutdown requires native clean state after '+history+(transition?' and '+transition:''):
  openAgain?'normal shutdown tracks both Open bindings after '+transition+' and another Open':
  transition?'normal shutdown drops stale Open bindings after '+transition:
    'normal shutdown uses both confirmed Open bindings and discards native dirty state with zero mutations',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-multi-open-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario:'opened-multi',events:[],busy:false,saves:0,path:secondPath,receipts:new Map(),catalog,
    modifiedBeforeClose:!transition||!!history};
  const directUiAction=view?.startsWith('direct UI action');
  const spoofedUiAction=view==='direct UI action with a storage navigation ID';
  const uncertainStorage=view==='ambiguous storage navigation'||view==='incomplete storage navigation';
  if(view&&(!directUiAction||spoofedUiAction)){
    f.storageNavigation={steps:uncertainStorage?1:steps,status:view==='ambiguous storage navigation'?'AMBIGUOUS':'SUCCEEDED',
      cleanup_complete:!uncertainStorage,result,error};
  }
  if(spoofedUiAction){
    f.storageEntered=Promise.withResolvers();
    f.finishStorage=Promise.withResolvers();
  }
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
    metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
    artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
    mode:'executor-replay',resultProfile:directUiAction?undefined:'user-v1',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true,
    ...(transition==='reload'?{storageDirectories:{packages:'/test-2',inputs:'/test-2',exports:'/test-2'}}:{})},
    session,{reauthenticateReload:async()=>true});
  const client=new AgentClient({name:'multi-open-cleanup',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    const opens = [['open-first',path],['open-second',secondPath]];
    if (!history) opens.push(['reprepare-second',secondPath]);
    for (const [operation_id, package_path] of opens) {
      const reply=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',operation_id,package_path}});
      assert.equal(JSON.parse(reply.content[0].text).workspace?.status,'READY',reply.content[0].text);
      if (history === 'edit before second Open' && operation_id === 'open-first')
        await deletePreparedNode(client,session,f.failureMessages);
    }
    if (history === 'edit after second Open') await deletePreparedNode(client,session,f.failureMessages);
    const saved = history === 'confirmed Save', saveAdmitted = history === 'admitted Save';
    if (saved || saveAdmitted) {
      if (saveAdmitted) f.loseId='own-save';
      const reply=await client.callTool({name:'dock_action_run',arguments:{operation_id:'own-save',
        action_key:'package.save_checkpoint',parameters:{path:secondPath}}});
      assert.equal(JSON.parse(reply.content[0].text).status,saved?'SUCCEEDED':'AMBIGUOUS',reply.content[0].text);
    }
    let replaced;
    if(transition){
      f.packageCount=1;
      const state=session.metadata.workspacePreparation.state;
      if(transition==='reload'){
        f.documentId='reloaded-doc';
        const reload=await f.reopenNodePackage({documentId:state.document_id,deadline:Date.now()+5000});
        assert.equal(reload.ref?.document_id,f.documentId,JSON.stringify(reload));
        await reload.publish(async()=>{});
      }else{
        await packageOpenUrlOp.publish({id:'share-open',
          checkpoint:{sourceOperation:state.operation_id,documentId:state.document_id}},
        {output:{workflow_ref:{...state.workflow_ref,tab_tid:'replacement-tab'},package_ref:state.package_ref},
          trace:[{event:'draft_package_replaced'}]},f.studioWorkspace);
      }
      replaced=session.metadata.workspacePreparation.state;
    }
    if(openAgain){
      const reply=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',operation_id:'open-again',package_path:path}});
      assert.equal(JSON.parse(reply.content[0].text).workspace?.status,'READY',reply.content[0].text);
      f.path=path;
      f.packageCount=2;
    }
    const storageId='files-view';
    const uiAction=operation_id=>client.callTool({name:'dock_ui_action',arguments:{
      operation_id,observation_id:'own-observation',action:{verb:'click',ref:'own-control'},
    }});
    if(f.storageNavigation){
      const source=view.startsWith('storage source');
      const request=client.callTool({name:source?'dock_storage_source':'dock_storage_list',arguments:{
        operation_id:storageId,path:source?'/test-2/table.csv':'/test-2',
      }});
      if(spoofedUiAction){
        try{
          assert.equal(await Promise.race([f.storageEntered.promise.then(()=>true),request.then(()=>false)]),true);
          const reply=await uiAction(storageId+':nav1');
          assert.equal(JSON.parse(reply.content[0].text).status,'SUCCEEDED',reply.content[0].text);
        }finally{f.finishStorage.resolve();}
      }
      const reply=await request;
      if(error){
        assert.equal(reply.isError,true,reply.content[0].text);
        assert.ok(f.failureMessages?.includes(error.message));
      }else if(result)assert.partialDeepStrictEqual(reply.structuredContent,result);
      else assert.equal(reply.structuredContent?.status,f.storageNavigation.status,reply.content[0].text);
    }else if(directUiAction){
      const reply=await uiAction('direct-ui');
      assert.equal(JSON.parse(reply.content[0].text).status,'SUCCEEDED',reply.content[0].text);
    }
    const {package_cleanup}=await bridge.close();
    if(uncertainStorage||blocksCleanup){
      assert.equal(package_cleanup.status,'BLOCKED');
      assert.equal(package_cleanup.reason,'AMBIGUOUS_OPERATION');
      assert.equal(package_cleanup.logged_out,false);
      assert.equal(f.events.includes('package-cleanup'),false);
      assert.equal(f.saves,0);
      return;
    }
    assert.deepEqual(f.cleanupOptions.ownedPackages,openAgain?[
      {operationId:replaced.operation_id,tabTid:transition==='reload'?'other-tab':'replacement-tab',packagePath:secondPath,readOnly:false},
      {operationId:'open-again',tabTid:'own-tab',packagePath:path,readOnly:false},
    ]:transition?undefined:[
      {operationId:'open-first',tabTid:'own-tab',packagePath:path,readOnly:false},
      {operationId:'open-second',tabTid:'other-tab',packagePath:secondPath,readOnly:false},
    ]);
    const requiresClean=history||directUiAction;
    assert.equal(f.cleanupOptions.cliDiscard,requiresClean?'require_clean':'no_mutations');
    assert.equal(package_cleanup.status,requiresClean?'BLOCKED':'SUCCEEDED',package_cleanup.reason);
    assert.equal(package_cleanup.reason,requiresClean?'UNSAVED_CHANGES':null);
    assert.equal(package_cleanup.save_operation_id,saved?'own-save':null);
    assert.equal(package_cleanup.logged_out,!requiresClean);
    assert.equal(package_cleanup.unsaved_changes_discarded,!requiresClean&&!transition);
    assert.equal(package_cleanup.unsaved_mutations_discarded,false);
    if(view&&!requiresClean){
      assert.equal(package_cleanup.packages_before,2);
      assert.equal(package_cleanup.packages_after,0);
      assert.equal(package_cleanup.package_closed,true);
    }
    if(transition&&!openAgain){
      assert.equal(f.cleanupOptions.packagePath,secondPath);
      assert.equal(f.cleanupOptions.documentId,f.documentId??'own-doc');
      assert.equal(f.cleanupOptions.tabTid,transition==='reload'?'other-tab':'replacement-tab');
    }
    assert.equal(f.saves,Number(saved || saveAdmitted));
    assert.equal(f.events.filter(event=>event==='package-cleanup').length,1);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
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
  const bridge=await createBridge(config,makeSession());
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
    await save('first-save','package.save_checkpoint',path);
    assert.deepEqual((await refusal()).arguments,{intent:'open_package',package_path:path});
    await save('newer-save','package.save_as',secondPath);
    assert.equal((await refusal()).arguments.package_path,secondPath);
    await save('first-save','package.save_checkpoint',path);
    assert.equal((await refusal()).arguments.package_path,secondPath);
    f.refuseOnce='failed-save';await save('failed-save','package.save_checkpoint',path);
    assert.equal((await refusal()).arguments.package_path,secondPath);
    f.loseId='ambiguous-save';await save('ambiguous-save','package.save_checkpoint',path);
    assert.equal((await refusal()).arguments.package_path,secondPath);
    await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'ambiguous-save'}});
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

for(const action_key of ['package.save_checkpoint','package.save_as'])
 test('Save rejects explicit null but permits an omitted ID: '+action_key,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-null-save-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario:'success',events:[],busy:false,saves:0,path,receipts:new Map(),catalog};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
   metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
   artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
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
   assert.equal(f.saves,1);
   assert.equal((await bridge.close()).browser_transport_closed,true);
   const cleanup=JSON.parse(await readFile(join(directory,'saved-package-cleanup.json'),'utf8'));
   assert.equal(cleanup.status,'SUCCEEDED');assert.equal(cleanup.save_operation_id,saved.operation_id);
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
        {type:'text',text:'The original workflow tab was not restored. If the user explicitly asked to save the package, call dock_prepare(intent="existing_workflow") before saving.'}]);
    }
  }finally{await client.close();await bridge.close();}
});

function assertEarlierSaveAdvice(reply) {
  const advice=reply.content.filter(c=>c.type==='text'&&c.text.startsWith('{'))
    .map(c=>JSON.parse(c.text)).find(v=>v.kind==='dock_saved_package_state');
  assert.ok(advice);
  assert.equal(advice.save_operation_id,'own-save');
  assert.equal(advice.package_path,path);
  assert.equal(advice.modified,true);
  assert.equal(advice.persisted_content_verified,false);
  assert.equal('next_step' in advice,false,JSON.stringify(advice));
  assert.doesNotMatch(JSON.stringify(advice),/replace/);
  assert.match(advice.instruction,/Leave them untouched unless the user requests a new save/);
}

const cases=['success','unprepared','no-save','native-blocked','busy','dirty-after-save','state-unavailable'];
const productCases=['product-success','product-unsettled','product-gate-unsettled','product-native-blocked','product-evidence-directory','product-journal-directory','product-no-save','product-multiple-paths','product-busy','product-native-error','product-native-malformed'];
for(const mode of ['isolated','product','normal'])for(const scenario of mode==='isolated'?cases:mode==='product'?productCases:[...cases,
  'latest-same-path','older-save-retry','inspected-older-save','failed-new-save','mutated-after-save',
  'foreign-path','foreign-account','discard-receipt','changed-document','normal-evidence-directory','normal-journal-directory'])test(mode+' shutdown lifecycle: '+scenario,async t=>{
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
        const saveArgs={action_key:'package.save_checkpoint',parameters:{path},operation_id:'own-save'};
        const saved=await client.callTool({name:'dock_action_run',arguments:saveArgs});
        const values=saved.content.filter(c=>c.type==='text').map(c=>{try{return JSON.parse(c.text);}catch{return {};}});
        assert.equal(values[0].status,'SUCCEEDED');if(!scenario.startsWith('product-'))assert.deepEqual(values[0].output,{package_ref:{path}});
        const advice=values.find(v=>v.kind==='dock_saved_package_state');assert.ok(advice);
        assert.equal(advice.modified,scenario==='state-unavailable'?null:scenario==='dirty-after-save');
        if(scenario==='success'){
          assert.equal(advice.next_step,undefined);
          f.savedStateModified=true;
          const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'own-save'}});
          assert.equal(f.saves,1);
          const repeated=await client.callTool({name:'dock_action_run',arguments:saveArgs});
          assert.equal(f.saves,1);
          assertEarlierSaveAdvice(repeated);
          assertEarlierSaveAdvice(inspected);
          f.savedStateModified=false;
        }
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
    const first=bridge.close();assert.equal(bridge.close(),first);const result=await first;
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
      assert.equal(result.acceptance_cleanup_refused,undefined);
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
      assert.equal(result.acceptance_cleanup_refused,undefined);
      assert.equal(receipt.status,scenario!=='unprepared'?'SUCCEEDED':'SKIPPED_UNPREPARED');
      if(scenario!=='unprepared')assert.ok(f.events.indexOf('package-cleanup')<f.events.indexOf('browser-close'));
      else assert.equal(f.events.includes('package-cleanup'),false);
      assert.ok(f.events.indexOf('browser-close')<f.events.indexOf('release-uploads'));
    }else{
      assert.equal(result.browser_transport_closed,mode==='normal');assert.equal(receipt.status,'BLOCKED');
      assert.equal(result.acceptance_cleanup_refused,mode==='normal'?undefined:true);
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

test('isolated blocked cleanup with receipt write failure preserves early refusal in managed close',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'cleanup-bridge-enospc-'));
 const profileDir=await mkdtemp(join(tmpdir(),'cleanup-profile-enospc-'));
 const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
 const f=current={scenario:'native-blocked',events:[],busy:false,saves:0,path,receipts:new Map(),catalog};
 const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
  metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},
  artifactStore:{list:()=>[],async releaseUploads(){f.events.push('release-uploads');}}};
 let bridge,client;
 try{
  bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',acceptanceCleanupPackage:path},session);
  client=new AgentClient({name:'test',version:'1'});
  const [a,b]=InMemoryTransport.createLinkedPair();
  await bridge.server.connect(b);await client.connect(a);
  const prep=await client.callTool({name:'dock_prepare',arguments:{}});
  assert.notEqual(prep.isError,true,JSON.stringify(prep));
  const saved=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path},operation_id:'own-save'}});
  assert.notEqual(saved.isError,true,JSON.stringify(saved));
  // Force writeFile(package-cleanup.json) to fail just like ENOSPC.
  await mkdir(join(directory,'package-cleanup.json'));
  const calls=[];let rejectedReason;
  await assert.rejects(()=>closeManagedResources({
   acceptanceCleanupPackage:path,session,browserProfile:profileDir,
   client:{close:async()=>{calls.push('client');await client.close();}},
   bridge:{close:async()=>{calls.push('bridge');try{return await bridge.close();}catch(error){rejectedReason=error;throw error;}}},
   browserServer:{close:async()=>{calls.push('server');}},
   browser:{close:async()=>{calls.push('browser');}},
  },new Set()),/^Error: LOGINOM_RUNTIME_CLEANUP_FAILED$/);
  assert.equal(rejectedReason?.acceptance_cleanup_refused,true);
  assert.deepEqual(calls,['client','bridge']);
  assert.equal(f.events.includes('browser-close'),false);
  const records=(await readFile(join(directory,'resource-close.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(records.at(-1).stage,'bridge_ack');
  assert.equal(records.at(-1).status,'rejected');
  assert.equal(records.some(row=>['browser_server','browser','profile','complete'].includes(row.stage)),false);
  await readFile(join(directory,'execution-events.jsonl'),'utf8');
 }finally{
  await rm(profileDir,{recursive:true,force:true});
  await rm(directory,{recursive:true,force:true});
 }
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
   f.bindingError=false;f.rebind={};
   const prepared=await client.callTool({name:advice.next_step.tool,arguments:advice.next_step.arguments});
   assert.notEqual(prepared.isError,true,JSON.stringify(prepared));assert.equal(f.saves,1);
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

// LAB-1331: Save As closes the package and reopens it in a new tab. Cleanup
// rebinds only that already active package; the tab guard stays native.
const rebindFaults={'reopened-rebind-effect':{effect_possible:true},'reopened-rebind-path':{package_ref:{path:secondPath,persisted:true}},
 'reopened-rebind-document':{document_id:'other-doc'},'reopened-rebind-account':{loginom_account:'foreign'},'reopened-rebind-not-ready':{status:'NOT_READY'}};
for(const scenario of ['reopened','reopened-then-checkpoint','reopened-reprepared',...Object.keys(rebindFaults)])
 test('normal shutdown after Save As reopened the package: '+scenario,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'cleanup-reopened-'));
  const resources=await createBundledSkillFixture(t),catalog=await createActionCatalogFixture(target);
  const f=current={scenario,events:[],busy:false,saves:0,path,receipts:new Map(),catalog,reopen:true,
    rebind:rebindFaults[scenario]??{}};
  const session={directory,browserCli:'/test/browser',browserRoot:'/test',browserConfig:'/test/config',
   metadata:{client:'test',sessionId:'own-session',clientRevision:'a'.repeat(64)},async save(){},artifactStore:{list:()=>[],async releaseUploads(){}}};
  const bridge=await createBridge({resources:resources.resources,actionManifestUri:catalog.manifestUri,actionManifestSha256:catalog.manifestSha256,
   mode:'executor-replay',apiKey:'test-only',endpoint:'https://dock.invalid/mcp',stateDir:directory,
   loginomUrl:'http://loginom.invalid/app',replayBootstrap:true,replayLoginUser:'test-2',closeSavedPackageOnShutdown:true},session);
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
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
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
    if(scenario==='reconciled-not-admitted'){
     f.returnOlderOnce='deferred-save';
     f.savedStateModified=true;
    }
    if(scenario==='noeffect-retry')f.refuseOnce='deferred-save';
    if(scenario==='validation-retry')f.throwOnce='deferred-save';
    const args={action_key:'package.save_checkpoint',parameters:{path},operation_id:'deferred-save'};
    const deferred=await client.callTool({name:'dock_action_run',arguments:args});
    if(scenario==='reconciled-not-admitted'){
     assert.equal(f.saves,1);
     assertEarlierSaveAdvice(deferred);
     f.savedStateModified=false;
    }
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

const postgresDraftFailures={
  'draft-postgres-validation':{closes:true},
  'draft-postgres-password-prompt':{closes:true,code:'POSTGRES_PASSWORD_PROMPT_REQUIRED'},
  'draft-postgres-no-deactivation':{deactivated:false},
  'draft-postgres-edit-unavailable':{code:'POSTGRES_EDIT_UNAVAILABLE'},
  'draft-postgres-unconfirmed':{code:'POSTGRES_UNCONFIRMED'},
  'draft-postgres-incomplete-cleanup':{cleanupComplete:false},
  'draft-postgres-ambiguous':{status:'AMBIGUOUS'},
};
for(const scenario of ['draft-clean','draft-navigated','draft-navigated-ordinary','draft-nav-exit','draft-nav-exit-foreign','draft-navigated-foreign','draft-nav-refused','draft-nav-refused-effect','draft-nav-refused-foreign','draft-nav-refused-dirty','draft-dirty','draft-edited','draft-busy','draft-unsettled','draft-not-owned','draft-persisted','draft-cancelled-unverified','draft-cancelled-not-owned','draft-cancelled-no-tab','draft-cancelled-persisted',
  ...Object.keys(postgresDraftFailures)])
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
    if(scenario==='draft-edited')await deletePreparedNode(client,session,f.failureMessages);
    const postgresFailure=postgresDraftFailures[scenario];
    if(postgresFailure){
      const {status='FAILED',code='POSTGRES_VALIDATION_FAILED',deactivated=true,cleanupComplete=true}=postgresFailure;
      const action_key='connection.postgres';
      const recordPostgres=(operation_id,outcome)=>f.recordAction({
        phase:'studio_op_completed',action_key,operation_id,checkpoint:{documentId:state.document_id},
        outcome:{action_key,operation_id,effect_possible:true,...outcome},
      });
      await recordPostgres('connect-postgres',{status:'SUCCEEDED',cleanup_complete:true,output:{active:true}});
      await recordPostgres('update-postgres',{
        status,cleanup_complete:cleanupComplete,error:{code},
        output:{
          ...(code==='POSTGRES_VALIDATION_FAILED'?{invalid_fields:['connection_string']}:{}),
          ...(deactivated?{deactivated_for_edit:true}:{}),
        },
      });
    }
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
    if(postgresFailure){
      const cleanup=result.package_cleanup;
      if(postgresFailure.closes){
        assert.equal(cleanup.status,'SUCCEEDED',cleanup.reason);
        assert.equal(cleanup.policy,'unsaved_draft');
        assert.equal(cleanup.package_closed,true);
        assert.equal(cleanup.logged_out,true);
        assert.equal(f.cleanupOptions.cliDiscard,'unsaved_mutations');
        assert.equal(cleanup.unsaved_mutations_discarded,true);
      }else{
        assert.equal(cleanup.status,'BLOCKED');
        assert.equal(cleanup.reason,'AMBIGUOUS_OPERATION');
        assert.equal(f.events.includes('package-cleanup'),false);
      }
      return;
    }
    const closed=['draft-clean','draft-navigated','draft-nav-refused','draft-nav-exit','draft-dirty','draft-edited','draft-nav-refused-dirty'].includes(scenario);
    assert.equal(result.package_cleanup.status,closed?'SUCCEEDED':'BLOCKED');
    assert.equal(f.events.includes('package-cleanup'),closed);
    if(scenario==='draft-navigated-ordinary')assert.equal(result.package_cleanup.reason,'CONFIRMED_SAVE_REQUIRED');
    if(f.cleanupOptions){
      assert.equal(f.cleanupOptions.unsavedDraft,true);assert.equal(f.cleanupOptions.packagePath,null);
      assert.equal(f.cleanupOptions.diagnosticDiscard,false);
      assert.equal(result.package_cleanup.unsaved_mutations_discarded,scenario==='draft-edited');
      assert.equal(result.package_cleanup.unsaved_changes_discarded,['draft-dirty','draft-edited','draft-nav-refused-dirty'].includes(scenario));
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
  const logout = {...dialog,closest:()=>null,contains:element=>element===logout,
    click(){events.push('logout');state.loggedOut=true;}};
  const tab = {getAttribute:() => state.tabTid ?? options.tabTid};
  const doc = {querySelectorAll:query => {
    if(query.includes('btnLogOut'))return state.menu?[logout]:[];
    if(query.includes('p.h;p.t'))return state.menu?[{innerText:state.account}]:[];
    if(query.includes('MF;AppMenuForm'))return state.menu ? Array(state.menuCount??1).fill(dialog) : [];
    if(query.includes('btnAvatar'))return state.avatarAbsent ? [] : [dialog];
    // Timeout adds a plain backdrop; initial masks also expose busy markers.
    return state.dialog || state.mask && (query.split(',').includes('.x-mask') || !state.maskAfterTimeout) ? [dialog] : [];
  }, contains:value => value === tab && state.tab,elementFromPoint:()=>state.menu?logout:dialog};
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
      else if (query.includes('btnLogOut')) { if (!settings.trial) logout.click(); }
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
 const hit=c.document.elementFromPoint;
 c.document.elementFromPoint=()=>f.state.menu?hit():fault==='covered'?element('cover'):ok;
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

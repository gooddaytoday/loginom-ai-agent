import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client as AgentClient} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import * as executor from '../../lib/executor.mjs';
import { nodeApiTools } from '../../lib/node-api.mjs';
import * as workspace from '../../lib/workspace.mjs';
import {withLoginomMetadata} from '../../lib/loginom-feed-metadata.mjs';
import {createBundledSkillFixture} from './bundled-skill-fixture.mjs';
import {createActionCatalogFixture} from './action-catalog-fixture.mjs';
import {build,linkPage} from './executor-fixture.mjs';
import { packagePublication } from '../../../src/package-copy-source.mjs';

// T4 for saves: the action executor and external services are fixtures; the
// bridge owns the save-state reread, the lease and the recovery receipt.
const target={profile_id:'test',loginom_build:'7.4.2',platform:'macos',browser:'chromium'};
const path='/test-2/packages/result.lgp';
const f={stateReads:0,modified:false};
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
    else if(code.includes('async function prepareWorkspace')){
      const packagePath=f.copy?.opening ?? null;
      if(f.copy){
        f.copy.active=packagePath;
        f.copy.opened.push(packagePath);
      }
      value={status:'READY',authenticated:true,target_verified:true,target:f.catalog.compatibility,loginom_account:'test-2',
        document_id:'own-doc',created_draft:packagePath===null,effect_possible:true,
        workflow_ref:{tab_tid:'own-tab',prefix:'own',workflow_id:'own-workflow',navigation_path:[]},
        package_ref:f.copy?{path:packagePath,persisted:packagePath!==null,read_only:false}:{path:null}};
    } else if(code.includes('async function observeGeometry'))value={version:1,source:'prepare_same_browser_page',observed:{document_id:'own-doc'}};
    else if(f.recoveryPage) {
      if(code.includes('"mode":"reconcile"'))throw Error('Saved graph reread is unavailable');
      value=await f.recoveryPage.execute(code);
    }
    else if(code.includes('browser_recovery_page'))
      return {content:[{type:'text',text:JSON.stringify(JSON.stringify({kind:'browser_recovery_page',pages:1,origin:'http://loginom.invalid',document_id:'own-doc',tab_present:true}))}]};
    else if(code.includes('function readSavedPackageState')){
      // The first read after Save is lost; the recovery reread succeeds.
      if(f.stateReads++===0)throw Error('Read response lost');
      value={version:1,session_id:'own-session',document_id:'own-doc',account:'test-2',package_path:path,
        modified:f.modified,observation:'after_confirmed_save',read_only:true,persisted_content_verified:false};
    } else throw Error('Unexpected browser code');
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
  reopenSavedPackage=options.reopenNodePackage;
  return {
    tools:[...executor.executorTools,...nodeApiTools],describe:()=>({actions:[],node_types:[],available_node_types:[]}),assertPreparationAllowed(){},hasUnsettledWork:()=>false,hasActiveWork:()=>false,async cleanupServerCache(){},closeArtifactDeliveries:async()=>{},
    requestFailure:error=>({status:'FAILED',action_key:'request.validate',action_revision:'1',phase:'request_rejected',
      operation_id:null,effect_possible:false,request_rejected:true,output:{},
      error:{code:'REQUEST_REJECTED',message:error.message},trace:[]}),
    run:async(key,parameters,{operationId,sharedPackageDestination})=>{
      if(f.copy){
        if(key==='package.save_checkpoint'){
          const destination=parameters.path;
          assert.equal(f.copy.active,destination);
          return {status:'SUCCEEDED',action_key:key,action_revision:'1',operation_id:operationId,phase:'verified',
            effect_possible:true,cleanup_complete:true,error:null,
            trace:[{event:'save_flow_completed'},{event:'open_saved_package_observed'},
              {event:'postcondition_verified',proof:'awaited_save_flow_same_open_workflow'}],
            output:{package_ref:{kind:'package',path:destination,active_identity:destination},reopened:false,workflow_preserved:true,
              save_completed:true,persisted_content_verified:false}};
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
      f.saved={status:'SUCCEEDED',action_key:key,operation_id:operationId,output:{package_ref:{path:parameters.path,active_identity:parameters.path}}};
      if(f.savedGraph)f.saved.trace=[
        {event:key==='package.save_as'?'reopened_package_observed':'open_saved_package_observed',graph:f.savedGraph},
        {event:'postcondition_verified',graph:f.savedGraph},
      ];
      return f.lost?{...f.saved,status:'AMBIGUOUS',output:{}}:f.saved;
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
    const browser = { pages: () => [] };
    assert.equal((await bridge.packageState(browser, false)).lastSave, null);
    const beforeConfirmation = Date.now();
    const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'own-save'}});
    const blocks=inspected.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}});
    assert.equal(blocks[0].action_key,'operation.inspect');
    const state=blocks.find(v=>v.kind==='dock_saved_package_state');
    assert.equal(state?.save_operation_id,'own-save',JSON.stringify(inspected));
    const { lastSave } = await bridge.packageState(browser, false);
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
    assert.deepEqual((await bridge.packageState(browser, false)).lastSave, lastSave);

    const reopened=await reopenSavedPackage({documentId:'own-doc',deadline:Date.now()+5000});
    assert.equal(reopened.ref?.document_id,'reopened-doc',JSON.stringify(reopened));
    await reopened.publish(async()=>{});
    assert.equal(session.metadata.workspacePreparation.state.package_ref.path,path);
    assert.equal(session.metadata.workspacePreparation.state.document_id,'reopened-doc');
    assert.deepEqual((await bridge.packageState(browser, false)).lastSave,lastSave);
    f.saved={...f.saved,operation_id:'unadmitted-save'};
    const unadmitted=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'unadmitted-save'}});
    assert.equal(unadmitted._meta?.loginom,undefined);
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

test('the bridge restores the backup in the same window after confirmed replacement',async t=>{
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
    workspace:async candidate=>f.copy.active===candidate?{modified:false}:null,
    busy:async candidate=>f.copy.active===candidate,
    close:async candidate=>{if(f.copy.active===candidate)f.copy.active=null;},
    ensureDirectory:async()=>{},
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
    await writeFile(file,JSON.stringify({copy:{original,path:draft,baseline:await digest(original)},versions:{},backups:{}}));
    const signal=new AbortController().signal;
    const draftOpened=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:draft,operation_id:'draft-open'}});
    assert.notEqual(draftOpened.isError,true,JSON.stringify(draftOpened));
    const savedReview=await client.callTool({name:'dock_action_run',arguments:{
      action_key:'package.save_checkpoint',operation_id:'review-save',parameters:{path:draft,conflict_policy:'replace'},
    }});
    assert.equal(JSON.parse(savedReview.content[0].text).status,'SUCCEEDED',JSON.stringify(savedReview));
    assert.ok(Buffer.byteLength(JSON.stringify(savedReview))<46000);
    assert.equal(savedReview._meta?.packageCopyReview,undefined);
    assert.ok(Buffer.byteLength(JSON.stringify(review))>46000);
    assert.deepEqual(Buffer.from(review.original,'base64'),originalArchive);
    assert.deepEqual(Buffer.from(review.copy,'base64'),editedArchive);
    const version=await bridge.packageCopy('save-version',{revision:review.revision},signal);
    const {withSavedPackage}=await import('../../../../loginom-host/src/package-docs/saved-package-reader.mjs');
    const readUnits=bytes=>withSavedPackage(bytes,16*1024*1024,async ({units,xml})=>
      Promise.all((await units()).map(async unit=>String(await xml(unit+'/Unit.xml')))));
    assert.deepEqual(await readUnits(files.get(version.path)),await readUnits(editedArchive));
    // Viewing a card's package never switches the agent's working window (В-72).
    await assert.rejects(bridge.packageCopy('open',{path:version.path},signal),{code:'access_denied'});
    assert.equal(f.copy.active,draft);
    await bridge.packageCopy('undo-save',{path:version.path,recordID:version.recordID},signal);
    assert.equal(files.has(version.path),false);
    const replaced=await bridge.packageCopy('replace-original',{confirmed:true,sourcePath:draft,fingerprint:review.revision},signal);
    assert.equal(replaced.path,original);
    assert.equal(files.get(original),editedArchive);
    assert.equal(files.get(replaced.backupPath),originalArchive);
    const browser={pages:()=>[]};
    const {lastSave}=await bridge.packageState(browser,false);
    assert.equal(lastSave?.path,original);
    assert.deepEqual(await bridge.packageCopy('restore-previous',{backupPath:replaced.backupPath,recordID:replaced.recordID},signal),{path:original});
    assert.equal(files.get(original),originalArchive);
    const restored=await bridge.packageState(browser,false);
    assert.equal(restored.lastSave?.path,original);
    assert.ok(restored.lastSave.confirmedAt>=lastSave.confirmedAt);
    assert.deepEqual(f.copy.opened,[original,draft,replaced.backupPath]);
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
    const ownPath=prepared._meta.loginomFields.agentCopy.path;
    const saved=await client.callTool({name:'dock_action_run',arguments:{
      action_key:'package.save_checkpoint',operation_id:'shared-copy-save',parameters:{path:ownPath,conflict_policy:'replace'},
    }});
    assert.equal(JSON.parse(saved.content[0].text).status,'SUCCEEDED',JSON.stringify(saved));
    assert.equal(files.get(shared),'shared original');
    files.set(ownPath,'shared edited');
    const changed=await bridge.packageCopy('replace-original',{confirmed:true,sourcePath:ownPath},signal);
    assert.equal(changed.path,shared);
    assert.equal(files.get(changed.backupPath),'shared original');
    assert.equal(files.get(shared),'shared edited');
  }finally{await client.close();await bridge.close();}
});

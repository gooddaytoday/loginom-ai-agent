import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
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
import {build,linkPage} from './executor-fixture.mjs';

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
    else if(code.includes('async function prepareWorkspace'))value={status:'READY',authenticated:true,target_verified:true,
      target:f.catalog.compatibility,loginom_account:'test-2',document_id:'own-doc',created_draft:true,effect_possible:true,workflow_ref:{tab_tid:'own-tab',prefix:'own',workflow_id:'own-workflow',navigation_path:[]},package_ref:{path:null}};
    else if(code.includes('async function observeGeometry'))value={version:1,source:'prepare_same_browser_page',observed:{document_id:'own-doc'}};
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
  makeWorkspacePrepareCode:options=>workspace.makeWorkspacePrepareCode({...options,platform:'darwin'})}});
mock.module(new URL('../../lib/executor.mjs',import.meta.url).href,{namedExports:{...executor,createActionRuntime:options=>{
  if(f.recoveryPage)return executor.createActionRuntime(options);
  reopenSavedPackage=options.reopenNodePackage;
  return {
    tools:executor.executorTools,describe:()=>({actions:[],node_types:[],available_node_types:[]}),assertPreparationAllowed(){},hasUnsettledWork:()=>false,hasActiveWork:()=>false,async cleanupServerCache(){},closeArtifactDeliveries:async()=>{},
    run:async(key,parameters,{operationId})=>{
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

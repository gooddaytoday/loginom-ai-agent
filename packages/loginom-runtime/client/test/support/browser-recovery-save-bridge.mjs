import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client as AgentClient} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import * as executor from '../../lib/executor.mjs';
import * as workspace from '../../lib/workspace.mjs';
import {createBundledSkillFixture} from './bundled-skill-fixture.mjs';
import {createActionCatalogFixture} from './action-catalog-fixture.mjs';

// T4 for saves: the action executor and external services are fixtures; the
// bridge owns the save-state reread, the lease and the recovery receipt.
const target={profile_id:'test',loginom_build:'7.4.2',platform:'macos',browser:'chromium'};
const path='/test-2/packages/result.lgp';
const f={stateReads:0,modified:false};
class ExternalClient {
  constructor(identity){this.browser=identity.name==='loginom-dock-browser';}
  async connect(t){this.transport=t;}
  async close(){this.transport?.onclose?.();}
  async listTools(){return {tools:[{name:this.browser?'browser_run_code_unsafe':'read',inputSchema:{type:'object'}}]};}
  async callTool(request){
    if(!this.browser)return {content:[{type:'text',text:f.catalog.files.get(request.arguments.uris[0])}]};
    const code=request.arguments.code;
    let value;
    if(code.includes('async function prepareWorkspace'))value={status:'READY',authenticated:true,target_verified:true,
      target,loginom_account:'test-2',document_id:'own-doc',created_draft:true,effect_possible:true,workflow_ref:{tab_tid:'own-tab',prefix:'own',workflow_id:'own-workflow',navigation_path:[]},package_ref:{path:null}};
    else if(code.includes('async function observeGeometry'))value={version:1,source:'prepare_same_browser_page',observed:{document_id:'own-doc'}};
    else if(code.includes('browser_recovery_page'))
      return {content:[{type:'text',text:JSON.stringify(JSON.stringify({kind:'browser_recovery_page',pages:1,origin:'http://loginom.invalid',document_id:'own-doc',tab_present:true}))}]};
    else if(code.includes('function readSavedPackageState')){
      // The read after a counter reset is lost; the recovery reread succeeds.
      if(f.stateReads++===0)throw Error('Read response lost');
      value={version:1,session_id:'own-session',document_id:'own-doc',account:'test-2',package_path:f.saved.output.package_ref.path,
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
mock.module(new URL('../../lib/executor.mjs',import.meta.url).href,{namedExports:{...executor,createActionRuntime:()=>({
  tools:executor.executorTools,describe:()=>({actions:[],node_types:[],available_node_types:[]}),assertPreparationAllowed(){},hasUnsettledWork:()=>false,hasActiveWork:()=>false,async cleanupServerCache(){},closeArtifactDeliveries:async()=>{},
  run:async(key,parameters,{operationId})=>{
    f.saved={status:'SUCCEEDED',action_key:key,operation_id:operationId,output:{package_ref:{path:parameters.path}}};
    return f.lost?{...f.saved,status:'AMBIGUOUS',output:{}}:f.saved;
  },
  inspect:async({operationId})=>({status:'SUCCEEDED',action_key:'operation.inspect',operation_id:operationId,
    output:{state:'resolved',cleanup_confirmed:true,outcome:f.saved}}),
  browserRecoveryBasis(){throw Error('No browser recovery trigger for this operation');},
})}});
const {createBridge}=await import('../../lib/bridge.mjs');

async function assertRecoveryLeavesChangesUntouched(client,operationId) {
  f.stateReads=0;
  const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:operationId}});
  const pending=inspected.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}})
    .find(v=>v.kind==='dock_saved_package_state');
  assert.equal(pending?.state,'unavailable',JSON.stringify(inspected));
  assert.deepEqual(pending.next_step.arguments,{action:'start',operation_id:operationId});
  const started=await client.callTool({name:'dock_browser_recovery',arguments:{action:'start',operation_id:operationId}});
  assert.equal(started.structuredContent?.phase,'browser',JSON.stringify(started));
  const finished=await client.callTool({name:'dock_browser_recovery',arguments:{action:'finish',operation_id:operationId,
    actions_performed:['Closed a notification over the scenario']}});
  assert.equal(finished.structuredContent?.phase,'dock',JSON.stringify(finished));
  const verification=finished.structuredContent.verification;
  assert.equal(verification.state.modified,true);
  assert.equal(verification.next_step,undefined);
  assert.equal(verification.instruction,
    'The earlier save succeeded. The package now has unsaved changes. Leave them untouched unless the user requests a new save.');
  assert.doesNotMatch(finished.content[0].text, /next_step|package\.save_checkpoint|replace/);
}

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
    if(modified)assert.match(verification.next_step.instruction,/Save it again with package\.save_checkpoint/);
    const journal=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
    assert.ok(journal.some(e=>e.phase==='browser_recovery_receipt'&&e.receipt.id==='own-save:br-save'));
    const again=await client.callTool({name:'dock_browser_recovery',arguments:{action:'start',operation_id:'own-save'}});
    assert.equal(again.isError,true);
    if(modified) {
      f.stateReads=0;
      const later=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',
        parameters:{path,conflict_policy:'replace'},operation_id:'later-save'}});
      const pending=later.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}})
        .find(v=>v.kind==='dock_saved_package_state');
      assert.equal(pending?.state,'unavailable',JSON.stringify(later));
      await assertRecoveryLeavesChangesUntouched(client,'later-save');

      f.stateReads=0;f.modified=false;
      const savedForInspect=await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',
        parameters:{path,conflict_policy:'replace'},operation_id:'inspected-save'}});
      const pendingInspect=savedForInspect.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}})
        .find(v=>v.kind==='dock_saved_package_state');
      assert.equal(pendingInspect?.state,'unavailable',JSON.stringify(savedForInspect));
      const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'inspected-save'}});
      const observed=inspected.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}})
        .find(v=>v.kind==='dock_saved_package_state');
      assert.equal(observed?.modified,false,JSON.stringify(inspected));
      assert.equal(observed.next_step,undefined);

      f.modified=true;
      const staleRecovery=await client.callTool({name:'dock_browser_recovery',arguments:{action:'start',operation_id:'inspected-save'}});
      assert.equal(staleRecovery.isError,true,JSON.stringify(staleRecovery));

      const save=async(operation_id,action_key,parameters)=>{
        const reply=await client.callTool({name:'dock_action_run',arguments:{operation_id,action_key,parameters}});
        const state=reply.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}})
          .find(v=>v.kind==='dock_saved_package_state');
        assert.equal(state?.save_operation_id,operation_id,JSON.stringify(reply));
        return state;
      };
      for (const {id,action,parameters,readFails} of [
        {id:'checkpoint',action:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'},readFails:false},
        {id:'unreadable',action:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'},readFails:true},
        {id:'save-as',action:'package.save_as',parameters:{path:'/test-2/packages/copy.lgp'},readFails:false},
      ]) {
        const olderId=id+'-save-a';
        const newerId=id+'-save-b';
        f.stateReads=0;
        const older=await save(olderId,'package.save_checkpoint',{path,conflict_policy:'replace'});
        assert.equal(older.state,'unavailable');
        assert.deepEqual(older.next_step.arguments,{action:'start',operation_id:olderId});

        f.stateReads=readFails?0:1;
        f.modified=false;
        const newer=await save(newerId,action,parameters);
        assert.equal(newer.package_path,parameters.path);
        assert.equal(newer.modified,readFails?null:false);
        if(readFails)assert.equal(newer.state,'unavailable');

        f.modified=true;
        const stale=await client.callTool({name:'dock_browser_recovery',arguments:{action:'start',operation_id:olderId}});
        assert.equal(stale.isError,true,JSON.stringify(stale));
        assert.match(stale.content[0].text,/No browser recovery trigger/);
        if(readFails){
          const recovery=await client.callTool({name:'dock_browser_recovery',arguments:{action:'start',operation_id:newerId}});
          assert.equal(recovery.structuredContent?.phase,'browser',JSON.stringify(recovery));
          assert.equal(recovery.structuredContent.reason,'SAVE_STATE_UNCONFIRMED');
          const recovered=await client.callTool({name:'dock_browser_recovery',arguments:{action:'finish',operation_id:newerId,
            actions_performed:['Closed a notification over the scenario']}});
          assert.equal(recovered.structuredContent?.phase,'dock',JSON.stringify(recovered));
          assert.equal(recovered.structuredContent.verification.state.modified,true);
        }
      }
    }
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
    loginomUrl:'http://loginom.invalid/app',replayBootstrap:false,replayLoginUser:null,browserRecovery:true},session,{browserTransport:new ExternalTransport()});
  const client=new AgentClient({name:'reconciled-save',version:'1'});
  try{
    const [a,b]=InMemoryTransport.createLinkedPair();await bridge.server.connect(b);await client.connect(a);
    await client.callTool({name:'dock_prepare',arguments:{}});
    await client.callTool({name:'dock_action_run',arguments:{action_key:'package.save_checkpoint',parameters:{path,conflict_policy:'replace'},operation_id:'own-save'}});
    const inspected=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'own-save'}});
    const blocks=inspected.content.map(c=>{try{return JSON.parse(c.text);}catch{return {};}});
    assert.equal(blocks[0].action_key,'operation.inspect');
    const state=blocks.find(v=>v.kind==='dock_saved_package_state');
    assert.equal(state?.save_operation_id,'own-save',JSON.stringify(inspected));
    assert.equal(state.package_path,path);assert.equal(state.modified,false);assert.equal(f.stateReads,2);
    f.modified=true;
    await assertRecoveryLeavesChangesUntouched(client,'own-save');
  }finally{await client.close();await bridge.close();await rm(directory,{recursive:true,force:true});}
});

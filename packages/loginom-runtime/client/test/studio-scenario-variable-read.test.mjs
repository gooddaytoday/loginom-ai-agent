import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import vm from 'node:vm';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {chromium} from 'playwright-core';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const browserPath=process.env.LOGINOM_DOCK_TEST_BROWSER;
const origin='http://scenario-variables.test';
const prefix='MF;TF';
const ref={workflow_id:'wf',tab_tid:'scenario',prefix,navigation_path:[{tid:prefix+';cnrNaviMode;b.s_scenario',label:'Сценарий'}]};

test('port 3 returns the variable while diagnostics and the execution journal omit it',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'loginom-scenario-read-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const value='SYNTH_SECRET_VALUE_42';
 const variable={name:'Example',source_port:3,cell:{type:'string',is_null:false,value,precision:'exact'}};
 const outcome={status:'SUCCEEDED',action_key:'scenario.variable.read',action_revision:'1',operation_id:'read-3',
  phase:'completed',effect_possible:false,cleanup_complete:true,trace:[],error:null,
  output:{document_id:'doc',workflow_id:'wf',port:3,package_saved:false,variables:[variable]}};
 const browser=new Server({name:'fixture-browser',version:'1'},{capabilities:{tools:{}}});
 browser.setRequestHandler(ListToolsRequestSchema,()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
 let browserResult=outcome;
 browser.setRequestHandler(CallToolRequestSchema,()=>browserResult
  ?{content:[{type:'text',text:JSON.stringify(browserResult)}]}
  :{isError:true,content:[{type:'text',text:'Fixture transport interrupted after completion'}]});
 const [browserTransport,browserServerTransport]=InMemoryTransport.createLinkedPair();
 await browser.connect(browserServerTransport);
 const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
 const target={loginom_build:'7.4.2'};
 const session={directory,artifactStore:await createArtifactStore({directory:join(directory,'input')}),
  metadata:{client:'fixture',sessionId:'fixture-session',skillRevision:'fixture',
  workspaceReady:true,targetIdentity:target,workflowRef:ref,workspacePreparation:{operation_id:'prepare',
   state:{status:'READY',document_id:'doc',workflow_ref:ref,loginom_account:'test-user',target,package_ref:{read_only:true}},
  }},async save(){}};
 const bridge=await createBridge({stateDir:directory,loginomUrl:origin+'/',mode:'executor-replay',resultProfile:'user-v1',
  bundledCatalog:true,actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
  session,{browserTransport});
 const agent=new Client({name:'fixture-agent',version:'1'});
 try{
  const [agentTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(serverTransport),agent.connect(agentTransport)]);
  const read=operation_id=>agent.callTool({name:'dock_scenario_variable_read',arguments:{
   operation_id,document_id:'doc',workflow_id:'wf',port:3,names:['example'],
  }});
  const result=await read(outcome.operation_id);
  assert.deepEqual(result.structuredContent?.output.variables,[variable],JSON.stringify(result));
  assert.deepEqual(JSON.parse(result.content[0].text).output.variables,[variable]);

  const recovered={...outcome,operation_id:'read-recovered'};
  browserResult=null;
  const interrupted=await read(recovered.operation_id);
  assert.equal(interrupted.structuredContent?.status,'AMBIGUOUS');
  browserResult={...recovered,action_key:'operation.inspect',phase:'observed',output:{state:'completed',receipt:recovered}};
  const inspected=await agent.callTool({name:'dock_operation_inspect',arguments:{operation_id:recovered.operation_id}});
  const inspection=JSON.parse(inspected.content[0].text);
  assert.equal(inspection.output?.state,'resolved',JSON.stringify(inspected));
  assert.deepEqual(inspection.output.outcome.output.variables,[variable]);

  const readEvents=async path=>(await readFile(path,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const [diagnosticDir]=await readdir(join(directory,'diagnostics'));
  const diagnostics=await readEvents(join(directory,'diagnostics',diagnosticDir,'events.jsonl'));
  const journal=await readEvents(join(directory,'execution-events.jsonl'));
  const diagnostic=diagnostics.find(event=>event.event==='tool.full_result'&&event.tool_name==='dock_scenario_variable_read');
  const inspectLog=diagnostics.find(event=>event.event==='tool.full_result'&&event.tool_name==='dock_operation_inspect');
  const completed=journal.find(event=>event.phase==='studio_op_completed'&&event.operation_id===outcome.operation_id);
  const recoveredLog=journal.find(event=>event.phase==='receipt_recovered'&&event.operation_id===recovered.operation_id);
  assert.ok(diagnostic);
  assert.ok(inspectLog);
  assert.ok(completed);
  assert.ok(recoveredLog);
  const metadata={document_id:'doc',workflow_id:'wf',port:3,package_saved:false,variable_count:1};
  assert.deepEqual(completed.outcome.output,metadata);
  assert.deepEqual(diagnostic.result.output,metadata);
  assert.deepEqual(recoveredLog.outcome.output,metadata);
  assert.deepEqual(inspectLog.result.output.outcome.output,metadata);
  assert.ok(!JSON.stringify({diagnostics,journal}).includes(value));
 }finally{
  await agent.close();
  await bridge.close();
  await browser.close();
 }
});

test('addressed scenario reads preserve scope and exclude sensitive values from browser replies and journals',
 {skip:!browserPath&&'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium',timeout:45000},async t=>{
 const op=findStudioOp('dock_scenario_variable_read');
 assert.ok(op,'addressed read must be registered through actionRuntime');
 const browser=await chromium.launch({executablePath:browserPath,headless:true,chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
 await page.goto(origin);
 const journal=[],receipts=[];
 const packageRef={read_only:true};
 const makeRuntime=now=>createActionRuntime({now,pinned:{actions:new Map(),selectors:new Map()},studioWorkspace:{
  loginomUrl:origin+'/',metadata:{workspaceReady:true,sessionId:'session',workflowRef:ref,workspacePreparation:{
   operation_id:'prepare',state:{status:'READY',document_id:'doc',workflow_ref:ref,loginom_account:'test-user',
    target:{loginom_build:'7.4.2'},package_ref:packageRef},
  }},
 },execute:async code=>{
  const result=await vm.runInNewContext(`(${code})(page)`,{page,console:undefined});
  receipts.push(result);
  return result;
 },onRecord:async event=>journal.push(event)});
 let sequence=0;
 const runtime=makeRuntime();
 const run=(port,names,executor=runtime,include_metadata=false)=>executor.runStudioOp(op,{operation_id:'read-'+(++sequence),document_id:'doc',workflow_id:'wf',port,include_metadata,...(names?{names}:{})});
 const read=async(port,names)=>{const result=await run(port,names);assert.equal(result.status,'SUCCEEDED',JSON.stringify({result,raw:receipts.at(-1)}));return result.output.variables;};

 const values=async(port,names)=>(await read(port,names)).map(v=>[v.name,v.source_port,v.cell.value]);
 packageRef.read_only=false;
 await page.evaluate(fixture,{ref,overlay:true,shadowed:true,readOnly:false});
 assert.deepEqual(await values(4,['AreaTag']),[['AreaTag',4,'local-area']]);
 assert.deepEqual(await values(0,['shared','NullOverride','PkgOnly','LocalOnly','USERNAME']),
  [['Shared',4,'local'],['NullOverride',4,null],['PkgOnly',3,'Example'],['LocalOnly',4,'42'],['USERNAME',4,'local-user']]);
 assert.deepEqual(await values(3,['Shared','USERNAME']),[['Shared',3,'pkg'],['USERNAME',3,'package-user']]);
 assert.deepEqual(await values(4,['Shared','Enabled','Day']),[['Shared',4,'local'],['Enabled',4,true],['Day',4,'2026-12-11T12:00:00.000']]);
 assert.deepEqual(await values(3,['Shared']),[['Shared',3,'pkg']]);
 const first=await page.evaluate(()=>globalThis.audit);
 assert.deepEqual(first.previews,[4,4,3,3,4,3]);
 assert.equal(first.saves,0);
 assert.equal(first.readOnly,false);
 assert.equal(first.dirty,true);
 assert.equal(first.openPreviews,0);
 assert.equal(first.valueReads.includes('Unrequested'),false);
 const annotated=await runtime.runStudioOp(op,{
  operation_id:'read-metadata',document_id:'doc',workflow_id:'wf',port:0,names:['Shared','PkgOnly'],include_metadata:true,
 });
 assert.equal(annotated.status,'SUCCEEDED',JSON.stringify(annotated.error));
 assert.deepEqual(annotated.output.variables.map(({source_port,metadata})=>[source_port,metadata]),[
  [4,{display_name:'Shared',description:'FixtureLocalDescription'}],
  [3,{display_name:'PkgOnly'}],
 ]);
 assert.doesNotMatch(JSON.stringify(journal),/FixtureLocalDescription/);
 packageRef.read_only=true;
 await page.evaluate(fixture,{ref,second:true,overlay:true});
 assert.deepEqual(await values(0,['Shared','PkgOnly']),[['Shared',3,'pkg'],['PkgOnly',3,'Example']]);
 assert.deepEqual(await values(3,['Shared']),[['Shared',3,'pkg']]);
 assert.equal((await run(4,['Shared'])).error.code,'SCENARIO_VARIABLE_UNAVAILABLE');
 const readAudit=()=>page.evaluate(()=>globalThis.audit);
 const beforeRefusals=await readAudit();
 for(const [port,names] of [[0,undefined],[1,undefined],[2,undefined],[1,['USERNAME']],[2,['SessionGuid']]]){
  const outcome=await run(port,names);
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.equal(outcome.error.code,'SCENARIO_VARIABLE_SCOPE_REFUSED');
  assert.equal(outcome.effect_possible,false);
  assert.deepEqual(outcome.output,{});
 }
 assert.deepEqual(await readAudit(),beforeRefusals);
 for(const [port,previews] of [[0,[4,3]],[3,[3]],[4,[4]]]){
  for(const name of ['USERNAME','SessionGuid','PATH']){
   const before=await readAudit();
   const outcome=await run(port,[name]);
   assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
   assert.equal(outcome.error.code,'SCENARIO_VARIABLE_UNAVAILABLE');
   assert.deepEqual(outcome.output,{});
   const after=await readAudit();
   assert.deepEqual(after.previews.slice(before.previews.length),previews);
   assert.deepEqual(after.valueReads,before.valueReads);
  }
 }
 for(const names of [['Shared','FixtureEnv'],['FixtureEnv']]){
  const outcome=await run(0,names);
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output,{});
 }
 const state=await readAudit();
 assert.ok(state.previews.every(port=>port===3||port===4));
 assert.equal(state.valueReads.includes('Unrequested'),false);
 assert.equal(state.activations,1);
 assert.equal(state.saves,0);
 assert.equal(state.readOnly,true);
 assert.equal(state.dirty,true);
 assert.equal(state.openPreviews,0);
 assert.doesNotMatch(JSON.stringify({journal,receipts,first,state}),/FIXTURE_ENV_VALUE|FIXTURE_SESSION_VALUE|UNREQUESTED_VALUE/);
 await page.evaluate(fixture,{ref,packageValue:String.fromCharCode(92).repeat(7650)});
 const oversized=await run(3,['Shared']);
 assert.equal(oversized.status,'NOT_APPLIED');
 assert.equal(oversized.error.code,'SCENARIO_VARIABLE_BYTE_LIMIT');
 assert.deepEqual(oversized.output,{});
 await page.evaluate(fixture,{ref,stalePreview:true});
 const stale=await run(3,['USERNAME']);
 assert.equal(stale.status,'NOT_APPLIED');
 assert.equal(stale.error.code,'SCENARIO_VARIABLE_UNAVAILABLE');
 assert.deepEqual(stale.output,{});
 assert.doesNotMatch(JSON.stringify({journal,receipts}),/FIXTURE_ENV_VALUE|FIXTURE_SESSION_VALUE/);

 await page.evaluate(fixture,{ref,overlay:true,wrongCell:true});
 const covered=await run(3,['Unrequested']);
 assert.equal(covered.status,'NOT_APPLIED');
 assert.equal(covered.effect_possible,false);
 assert.deepEqual(covered.output,{});
 assert.deepEqual(covered.error,{code:'SCENARIO_VARIABLE_READ_REFUSED',
  message:'The original scenario and variable read could not be verified (stage=port, reason=port_hit_test).'});
 assert.doesNotMatch(JSON.stringify(covered),/Unrequested|UNREQUESTED_VALUE/);
 assert.deepEqual(await readAudit(),{activations:0,saves:0,previews:[],openPreviews:0,valueReads:[],readOnly:true,dirty:true});

 await page.evaluate(fixture,{ref,brokenValue:true});
 const broken=await run(3,['Unrequested']);
 assert.equal(broken.status,'NOT_APPLIED');
 assert.match(broken.error.message,/stage=read, reason=unexpected/);
 assert.doesNotMatch(JSON.stringify({journal,receipts,broken}),/UNREQUESTED_VALUE/);
 assert.equal((await readAudit()).openPreviews,0);

 await t.test('accepts 14000 UTF-8 bytes and refuses 14001 without returning values',async()=>{
  // Keep the operation IDs the same length so the empty-value receipt is the fixed overhead.
  const readBudget=suffix=>runtime.runStudioOp(op,{
   operation_id:'budget-'+suffix,document_id:'doc',workflow_id:'wf',port:3,names:['Shared'],
  });
  await page.evaluate(fixture,{ref,packageValue:''});
  const empty=await readBudget('seed');
  assert.equal(empty.status,'SUCCEEDED',JSON.stringify(empty.error));
  assert.equal(empty.output.variables[0].cell.value,'');
  const overhead=Buffer.byteLength(JSON.stringify(receipts.at(-1)));
  for(const [index,character] of ['a','я','€','😀'].entries()){
   const marker='FixtureBudget'+index;
   const sample=marker+character.repeat(100);
   const value=sample+'a'.repeat(14000-overhead-Buffer.byteLength(sample));
   await page.evaluate(fixture,{ref,packageValue:value});
   const within=await readBudget('ok-'+index);
   assert.equal(within.status,'SUCCEEDED',JSON.stringify(within.error));
   assert.equal(within.output.variables[0].cell.value,value);
   assert.equal(Buffer.byteLength(JSON.stringify(receipts.at(-1))),14000);

   await page.evaluate(fixture,{ref,packageValue:value+'a'});
   const over=await readBudget('no-'+index);
   assert.equal(over.status,'NOT_APPLIED',`Expected byte-limit refusal for ${character}`);
   assert.equal(over.error.code,'SCENARIO_VARIABLE_BYTE_LIMIT');
   assert.deepEqual(over.output,{});
   assert.equal(JSON.stringify(receipts.at(-1)).includes(marker),false);
  }
 });

 await t.test('activates the built-in node without mxGraph selection',async()=>{
  await page.evaluate(fixture,{ref,second:true,overlay:true,unselectable:true});
  assert.deepEqual(await values(0,['Shared']),[['Shared',3,'pkg']]);
  const native=await readAudit();
  assert.equal(native.activations,1);
  assert.deepEqual(native.previews,[4,3]);
  assert.equal(native.saves,0);
 });

 await t.test('waits for the mounted VariablesForm to become visible',async()=>{
  await page.evaluate(fixture,{ref,hiddenForm:true});
  assert.deepEqual(await values(3,['Shared']),[['Shared',3,'pkg']]);
  assert.equal((await readAudit()).openPreviews,0);
 });

 for(const [port,names,expected,previews] of [
  [0,['Shared','PkgOnly'],[['Shared',4,'local'],['PkgOnly',3,'Example']],[4,3]],
  [3,['Shared'],[['Shared',3,'pkg']],[3]],
  [4,['Shared'],[['Shared',4,'local']],[4]],
 ])await t.test(`port ${port} waits for preview, form and grid bindings`,async()=>{
  await page.evaluate(fixture,{ref,hiddenForm:true,stagedPreview:true});
  assert.deepEqual(await values(port,names),expected);
  const audit=await readAudit();
  assert.deepEqual(audit.previews,previews);
  assert.equal(audit.openPreviews,0);
  assert.equal(audit.saves,0);
 });

 const shortDeadline=()=>Date.now()-op.action.timeout_ms+3000;
 const shortRuntime=makeRuntime(shortDeadline);
 await t.test('port 0 reads cached local rows from the same current output',async()=>{
  await page.evaluate(fixture,{ref,boundCache:true});
  assert.deepEqual(await values(4,['AreaTag']),[['AreaTag',4,'local-area']]);
  const outcome=await run(0,['AreaTag'],shortRuntime);
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output.variables.map(v=>[v.source_port,v.cell.value]),[[4,'local-area']]);
  assert.deepEqual(await readAudit(),{
   activations:0,saves:0,previews:[4,4],openPreviews:0,valueReads:['AreaTag','AreaTag'],readOnly:true,dirty:true,
  });
  assert.equal(await page.evaluate(()=>globalThis.nativeHandles),0);
 });

 await t.test('returning from port 3 reads cached port 4 local rows',async()=>{
  await page.evaluate(fixture,{ref,boundCache:true});
  assert.deepEqual(await values(4,['AreaTag']),[['AreaTag',4,'local-area']]);
  assert.deepEqual(await values(3,['AreaTag']),[['AreaTag',3,'package-area']]);
  assert.deepEqual(await values(4,['AreaTag']),[['AreaTag',4,'local-area']]);
  assert.deepEqual((await readAudit()).previews,[4,3,4]);
 });

 await t.test('a confirmed empty cached port 4 falls back to port 3',async()=>{
  await page.evaluate(fixture,{ref,boundCache:true,second:true,alreadyActive:true,dirtyAfterActivation:true});
  assert.equal((await run(4,['AreaTag'])).error.code,'SCENARIO_VARIABLE_UNAVAILABLE');
  assert.deepEqual(await values(0,['AreaTag']),[['AreaTag',3,'package-area']]);
  assert.deepEqual(await readAudit(),{
   activations:0,saves:0,previews:[4,4,3],openPreviews:0,valueReads:['AreaTag'],readOnly:true,dirty:false,
  });
 });

 for(const fault of ['proxy','wrong-output','inactive','count','loading','pending-state-unknown','owner-changed','native-session-changed'])await t.test(
  `refuses cached local rows when the current preview has ${fault}`,async()=>{
   await page.evaluate(fixture,{ref,boundCache:true,fault});
   const wrongOutput=fault==='wrong-output';
   if(wrongOutput)assert.deepEqual(await values(3,['AreaTag']),[['AreaTag',3,'package-area']]);
   assert.deepEqual(await values(4,['AreaTag']),[['AreaTag',4,'local-area']]);
   const outcome=await run(0,['AreaTag'],shortRuntime);
   assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
   assert.equal(outcome.error.code,'SCENARIO_VARIABLE_READ_REFUSED');
   assert.equal(outcome.cleanup_complete,true);
   assert.deepEqual(outcome.output,{});
   assert.deepEqual(await readAudit(),{
    activations:0,saves:0,previews:wrongOutput?[3,4,4]:[4,4],openPreviews:0,
    valueReads:wrongOutput?['AreaTag','AreaTag']:['AreaTag'],readOnly:true,dirty:true,
   });
   assert.equal(await page.evaluate(()=>globalThis.nativeHandles),0);
  });

 await t.test('the same native source cannot validate old rows after reactivation',async()=>{
  await page.evaluate(fixture,{ref,boundCache:true});
  assert.deepEqual(await values(4,['AreaTag']),[['AreaTag',4,'local-area']]);
  for(const reopen of ['deactivated','stale']){
   await page.evaluate(mode=>globalThis.reactivateLocal(mode),reopen);
   const outcome=await run(4,['AreaTag'],shortRuntime);
   assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
   assert.equal(outcome.cleanup_complete,true);
   assert.deepEqual(outcome.output,{});
   assert.deepEqual((await readAudit()).valueReads,['AreaTag']);
  }
  await page.evaluate(()=>globalThis.reactivateLocal('fresh'));
  assert.deepEqual(await values(4,['AreaTag']),[['AreaTag',4,'updated-local-area']]);
 });

 await t.test('an unsettled native proof does not read rows or close its preview',async()=>{
  await page.evaluate(fixture,{ref,boundCache:true,fault:'unsettled'});
  assert.deepEqual(await values(4,['AreaTag']),[['AreaTag',4,'local-area']]);
  const outcome=await run(4,['AreaTag'],makeRuntime(shortDeadline));
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.equal(outcome.cleanup_complete,false);
  assert.deepEqual(outcome.output,{});
  assert.deepEqual((await readAudit()).valueReads,['AreaTag']);
  assert.equal((await readAudit()).openPreviews,1);
 });

 await t.test('port 0 refuses reused local rows without proof of a current load',async()=>{
  await page.evaluate(fixture,{ref,reuseSamePortRows:true});
  assert.deepEqual(await values(4,['AreaTag']),[['AreaTag',4,'local-area']]);
  const outcome=await run(0,['AreaTag'],shortRuntime);
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.match(outcome.error.message,/stage=read, reason=store_refresh_pending/);
  assert.equal(outcome.cleanup_complete,true);
  assert.deepEqual(outcome.output,{});
  assert.deepEqual(await readAudit(),{
   activations:0,saves:0,previews:[4,4],openPreviews:0,valueReads:['AreaTag'],readOnly:true,dirty:true,
  });
 });

 await t.test('reads replaced rows in the shared store even when its load counter stays fixed',async()=>{
  await page.evaluate(fixture,{ref,replaceRowsWithoutLoad:true});
  for(const [port,source,value] of [[0,4,'local'],[4,4,'local'],[3,3,'pkg'],[0,4,'local']]){
   const outcome=await run(port,['Shared'],shortRuntime);
   assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
   assert.deepEqual(outcome.output.variables.map(v=>[v.source_port,v.cell.value]),[[source,value]]);
  }
  const {previews,saves,openPreviews}=await readAudit();
  assert.deepEqual(previews,[4,4,3,4]);
  assert.equal(openPreviews,0);
  assert.equal(saves,0);
 });

 await t.test('does not read rows from a previous preview with a queued load',async()=>{
  await page.evaluate(fixture,{ref,replaceRowsWithoutLoad:true,previousPreviewPending:true});
  const outcome=await run(4,['Shared'],shortRuntime);
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.variables[0].cell.value,'local');
 });

 await t.test('reads a VariablesForm whose model is an equivalent native proxy',async()=>{
  await page.evaluate(fixture,{ref,proxyModel:true});
  const outcome=await run(3,['Shared'],shortRuntime);
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.variables[0].cell.value,'pkg');
 });

 await t.test('refuses before opening a preview without a boolean server package state',async()=>{
  for(const [dirtyFailure,reason] of [['reject','package_modified_rejected'],['non_boolean','package_modified_type']]){
   await page.evaluate(fixture,{ref,dirtyFailure});
   const outcome=await run(4,['Shared']);
   assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
   assert.match(outcome.error.message,new RegExp('stage=package, reason='+reason));
   assert.deepEqual(outcome.output,{});
   assert.equal(outcome.cleanup_complete,true);
   assert.deepEqual((await readAudit()).previews,[]);
   assert.doesNotMatch(JSON.stringify({journal,receipts}),/FIXTURE_RPC_DETAIL/);
  }
 });

 await t.test('VARS-18 reads the local integer NULL after the edited node unlocks',async t=>{
  packageRef.read_only=false;
  t.after(()=>{packageRef.read_only=true;});
  await page.evaluate(fixture,{ref,rate:true,readOnly:false,unselectable:true});
  assert.deepEqual(await values(0,['Rate']),[['Rate',4,'12']]);
  assert.deepEqual(await values(3,['Rate']),[['Rate',3,'10']]);
  assert.deepEqual(await values(4,['Rate']),[['Rate',4,'12']]);
  await page.evaluate(()=>globalThis.setLocalRateNull());
  t.mock.method(page,'waitForTimeout',async()=>{
   await page.evaluate(()=>globalThis.unlockVariables());
  },{times:1});

  const outcome=await run(0,['Rate'],shortRuntime,true);
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify({outcome,raw:receipts.at(-1)}));
  assert.deepEqual(outcome.output.variables,[{
   name:'Rate',source_port:4,cell:{type:'integer',is_null:true,value:null,precision:'exact_null'},
   metadata:{display_name:'Rate'},
  }]);
  assert.deepEqual(await values(3,['Rate']),[['Rate',3,'10']]);
  const audit=await readAudit();
  assert.equal(audit.activations,1);
  assert.equal(audit.saves,0);
  assert.equal(audit.openPreviews,0);
 });

 await t.test('VARS-18 refuses a persistent lock before using the activation menu',async t=>{
  await page.evaluate(fixture,{ref,rate:true});
  await page.evaluate(()=>globalThis.setLocalRateNull());
  const click=t.mock.method(page.mouse,'click');
  const poll=t.mock.method(page,'waitForTimeout');

  const outcome=await run(0,['Rate'],shortRuntime);
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.match(outcome.error.message,/stage=native_available, reason=node_locked/);
  assert.equal(outcome.effect_possible,false);
  assert.equal(outcome.cleanup_complete,true);
  assert.ok(poll.mock.callCount()>0);
  assert.equal(click.mock.callCount(),0);
  assert.equal((await readAudit()).activations,0);
 });

 await t.test('VARS-18 refuses activation if the workflow owner changes while waiting for unlock',async t=>{
  await page.evaluate(fixture,{ref,rate:true,unselectable:true});
  await page.evaluate(()=>globalThis.setLocalRateNull());
  const click=t.mock.method(page.mouse,'click');
  t.mock.method(page,'waitForTimeout',async()=>{
   await page.evaluate(tabTid=>{
    globalThis.unlockVariables();
    document.getElementById(tabTid).classList.remove('x-tab-active');
   },ref.tab_tid);
  },{times:1});

  const outcome=await run(0,['Rate'],makeRuntime(shortDeadline));
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.match(outcome.error.message,/stage=native_available, reason=workflow_owner/);
  assert.deepEqual(outcome.output,{});
  assert.equal(click.mock.callCount(),0);
  assert.equal((await readAudit()).activations,0);
 });

 await t.test('refuses before reading rows if activation changes the server package state',async()=>{
  await page.evaluate(fixture,{ref,second:true,unselectable:true,dirtyAfterActivation:true});
  const outcome=await run(0,['Shared'],makeRuntime());
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.match(outcome.error.message,/stage=package, reason=package_changed/);
  assert.deepEqual(outcome.output,{});
  assert.deepEqual(await readAudit(),{
   activations:1,saves:0,previews:[],openPreviews:0,valueReads:[],readOnly:true,dirty:true,
  });
 });

 await t.test('reads a writable package without saving when activation marks it modified',async t=>{
  packageRef.read_only=false;
  t.after(()=>{packageRef.read_only=true;});
  await page.evaluate(fixture,{ref,second:true,unselectable:true,readOnly:false,dirtyAfterActivation:true});
  const outcome=await run(3,['Shared'],makeRuntime());
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.package_saved,false);
  assert.equal(outcome.output.variables[0].cell.value,'pkg');
  assert.deepEqual(await readAudit(),{
   activations:1,saves:0,previews:[3],openPreviews:0,valueReads:['Shared'],readOnly:false,dirty:true,
  });
 });

 await t.test('refuses if activation clears the modified flag of a writable package',async t=>{
  packageRef.read_only=false;
  t.after(()=>{packageRef.read_only=true;});
  await page.evaluate(fixture,{ref,second:true,unselectable:true,readOnly:false,dirtyAfterActivation:false});
  const outcome=await run(3,['Shared'],makeRuntime());
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.match(outcome.error.message,/stage=package, reason=package_changed/);
  assert.deepEqual(outcome.output,{});
  assert.deepEqual(await readAudit(),{
   activations:1,saves:0,previews:[],openPreviews:0,valueReads:[],readOnly:false,dirty:false,
  });
 });

 await t.test('refuses if reading a preview marks a writable package modified',async t=>{
  packageRef.read_only=false;
  t.after(()=>{packageRef.read_only=true;});
  await page.evaluate(fixture,{ref,readOnly:false,alreadyActive:true,dirty:false,dirtyDuringPreview:true});
  const outcome=await run(3,['Shared'],makeRuntime());
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
  assert.match(outcome.error.message,/stage=package, reason=package_changed/);
  assert.deepEqual(outcome.output,{});
  assert.deepEqual(await readAudit(),{
   activations:0,saves:0,previews:[3],openPreviews:0,valueReads:['Shared'],readOnly:false,dirty:true,
  });
 });

 await t.test('port 0 reads the package fallback in an already active second module without activation',async()=>{
  await page.evaluate(fixture,{ref,second:true,alreadyActive:true,unselectable:true,dirtyAfterActivation:true});
  assert.deepEqual(await values(0,['Shared']),[['Shared',3,'pkg']]);
  assert.deepEqual(await readAudit(),{
   activations:0,saves:0,previews:[4,3],openPreviews:0,valueReads:['Shared'],readOnly:true,dirty:false,
  });
 });

 await t.test('closes the preview after a read times out waiting for the current port',async()=>{
  await page.evaluate(fixture,{ref,wrongPreviewPort:true,readOnly:false});
  packageRef.read_only=false;
  const started=performance.now();
  const outcome=await run(3,['Shared'],shortRuntime);
  assert.ok(performance.now()-started>=900,'read should poll until its deadline');
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.equal(outcome.error.code,'SCENARIO_VARIABLE_READ_REFUSED');
  assert.match(outcome.error.message,/stage=read, reason=preview_port_switching/);
  assert.equal(outcome.cleanup_complete,true);
  assert.equal(outcome.effect_possible,false);
  assert.deepEqual(outcome.output,{});
  assert.equal(shortRuntime.hasUnsettledWork(),false,'shutdown must see the operation as settled');
  assert.deepEqual(await readAudit(),{
   activations:0,saves:0,previews:[3],openPreviews:0,valueReads:[],readOnly:false,dirty:true,
  });
  packageRef.read_only=true;
 });

 for(const [port,source,value,previews] of [
  [4,4,'local-user',[4]], [3,3,'package-user',[3]],
  [0,4,'local-user',[4]], [0,3,'package-user',[4,3]],
 ])await t.test(`port ${port} reads user-defined USERNAME from port ${source}`,async()=>{
  await page.evaluate(fixture,{ref,second:port===0&&source===3,shadowed:true});
  const [variable]=await read(port,['USERNAME']);
  assert.equal(variable.name,'USERNAME');
  assert.equal(variable.source_port,source);
  assert.equal(variable.cell.value,value);
  const audit=await readAudit();
  assert.deepEqual(audit.previews,previews);
  assert.equal(audit.openPreviews,0);
 });
});

function fixture({ref,second=false,packageValue='pkg',stalePreview=false,shadowed=false,overlay=false,wrongCell=false,readOnly=true,
 brokenValue=false,unselectable=false,hiddenForm=false,stagedPreview=false,wrongPreviewPort=false,proxyModel=false,
 replaceRowsWithoutLoad=false,previousPreviewPending=false,dirtyAfterActivation,dirty=dirtyAfterActivation!==true,
 dirtyDuringPreview=false,dirtyFailure,reuseSamePortRows=false,
 alreadyActive=!second,boundCache=false,fault,rate=false}){
 document.body.replaceChildren();
 const make=(tid,parent=document.body,tag='div')=>{
  const el=document.createElement(tag);el.dataset.tid=tid;el.id=tid;parent.append(el);return el;
 };
 const svgNS='http://www.w3.org/2000/svg';
 const tab=make(ref.tab_tid);tab.className='x-tab-active';
 const crumbs=document.createElementNS(svgNS,'svg');crumbs.style='width:0;height:0';document.body.append(crumbs);
 const crumb=document.createElementNS(svgNS,'text');crumb.setAttribute('data-tid',ref.navigation_path[0].tid);
 crumb.textContent='Сценарий';crumbs.append(crumb);
 const graph=make(ref.prefix+';ModelForm;cmpDiagram');graph.style='position:relative;width:600px;height:300px';
 const canvas=document.createElementNS(svgNS,'svg');canvas.setAttribute('width',600);canvas.setAttribute('height',300);graph.append(canvas);
 const rect=(x,y,width,height)=>{
  const el=document.createElementNS(svgNS,'rect');
  for(const [key,value] of Object.entries({x,y,width,height}))el.setAttribute(key,value);
  canvas.append(el);return el;
 };
 const body=rect(100,80,180,40);
 const node={FGuid:'variables',FIconCls:'bg-vendor-icon-modelvariables',FRunning:false,FCell:{},data:{}};
 const audit=globalThis.audit={activations:0,saves:0,previews:[],openPreviews:0,valueReads:[],readOnly,dirty};
 for(const key of ['btnSave','btnSaveAs'])make(key,document.body,'button').onclick=()=>audit.saves++;
 class Int64{toString(){return '42';}}
 const records=[
  [['FixtureEnv','FIXTURE_ENV_VALUE'],['SessionGuid','FIXTURE_SESSION_VALUE']],
  [['FixtureEnv','FIXTURE_ENV_VALUE'],['USERNAME','FIXTURE_ENV_VALUE'],['PATH','FIXTURE_ENV_VALUE']],
  [['SessionGuid','FIXTURE_SESSION_VALUE']],
  [['PkgOnly','Example'],['Shared',packageValue],['Unrequested','UNREQUESTED_VALUE'],['NullOverride','fallback']],
  second?[]:[['Shared','local'],['AreaTag','local-area'],['NullOverride',null],['LocalOnly',new Int64(),4],['Enabled',true,1],['Day',new Date(2026,11,11,12),2]],
 ];
 if(shadowed){
  records[3].push(['USERNAME','package-user']);
  if(!second)records[4].push(['USERNAME','local-user']);
 }
 if(boundCache)records[3].push(['AreaTag','package-area']);
 const cells=new Map([[node.FCell,body]]),ports=records.map((_,i)=>{
  const el=rect(100+36*i,150,24,20);
  if(i===4)el.setAttribute('data-tid','hover-port');
  const p={FGuid:'port'+i,FType:1,FSubType:3,FPortIndex:i,FStatus:alreadyActive?1:0,FCell:{parent:node.FCell},parent:node,data:{}};
  cells.set(p.FCell,el);return p;
 });
 node.FPorts=[{FCollection:ports}];
 if(rate){
  records[3].push(['Rate',10,4]);
  records[4].push(['Rate',12,4]);
  globalThis.setLocalRateNull=()=>{
   records[4].at(-1)[1]=null;
   node.FLocked=true;
   for(const port of ports){
    port.FStatus=0;
    port.FLocked=true;
   }
  };
  globalThis.unlockVariables=()=>{
   node.FLocked=false;
   for(const port of ports)port.FLocked=false;
  };
 }
 let selection=[],menu,preview;
 const cmps=new Map();
 globalThis.Ext={getCmp:id=>cmps.get(id)};
 class VariablesForm{}
 class ModelForm{}
 class WorkFlowTreeNode{}
 class ModelUnitItemTreeNode{}
 const pack={Package:{},get ReadOnly(){return audit.readOnly;},HasRunningNodes:()=>false};
 const workflow=new WorkFlowTreeNode();workflow.ParentNode=new ModelUnitItemTreeNode();
 const session={$S:{},async IsPackageModified(packageData){
  if(this!==session||packageData!==pack.Package||dirtyFailure==='reject')throw Error('FIXTURE_RPC_DETAIL');
  return dirtyFailure==='non_boolean'?'false':audit.dirty;
 }},conn={Connected:true,Session:session,UserName:'test-user'};
 const model=Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:[node]},FmxGraph:{
  container:graph,getSelectionCells:()=>selection,view:{getState:cell=>({shape:{node:cells.get(cell)}})},
  getCellAt:(x,y)=>{
   const cell=[...cells].find(([,el])=>{const r=el.getBoundingClientRect(),g=graph.getBoundingClientRect();return x>=r.left-g.left&&x<r.right-g.left&&y>=r.top-g.top&&y<r.bottom-g.top;})?.[0];
   return wrongCell&&cell===ports[3].FCell?node.FCell:cell;
  },
 }},FPreviewManager:{}});
 const card={Controller:{FController:model,Node:{data:{node:workflow}}}};
 globalThis.bg={app:{Version:'7.4.2',ModelForm,WorkFlowTreeNode,ModelUnitItemTreeNode,Application:{FInstance:{FMainForm:{
  Items:{Workspace:{getActiveTab:()=>card}},FMapTree:{FServerConnection:conn},
 }}}}};
 const formModel=proxyModel?new Proxy(node.data,{}):node.data;
 if(proxyModel)bg.ObjectEqualsCached=(left,right)=>left===formModel&&right===node.data;
 const receipt={phase:'verified',workflowId:ref.workflow_id,tab,packageNode:pack,stepWorkflowNode:workflow,request:JSON.stringify({session:'session'}),
  stepSession:{connection:conn,nativeSession:session,account:conn.UserName}};
 globalThis.__loginomDockPreparationV1={id:'doc',document,receipts:new Map([['prepare',receipt]])};
 const rows=index=>records[index].map(([name,value,type=5],i)=>({isModel:true,data:{ID:100+i,Index:i,Name:name,DisplayName:name,DataType:type,
  ...(index===4&&name==='Shared'?{Description:'FixtureLocalDescription'}:{}),
  ValueIsNull:value===null,
  get ValueVariant(){
   audit.valueReads.push(name);
   if(dirtyDuringPreview)audit.dirty=true;
   if(brokenValue&&name==='Unrequested')throw Error(value);
   return value===null?undefined:value;
  },
 }}));
 let previousLoading=previousPreviewPending;
 const makeStore=items=>({items,complete:true,loadCount:1,getData(){return {items:this.items};},
  getCount(){return this.items.length;},getTotalCount(){return this.items.length;},isLoading:()=>false,hasPendingLoad:()=>previousLoading});
 const forms=new Map(),showCall={};
 if(boundCache){
  globalThis.nativeHandles=0;
  bg.IBGVariables={};
  for(const index of [3,4]){
   const source={$S:session.$S,get_Active:async()=>fault!=='inactive',get_Count:async()=>records[index].length+(fault==='count'?1:0),
    dispose(){throw Error('Studio owns this source');}};
   const cache={source,pendingLoad:false};
   forms.set(ports[index].FGuid,cache);
   ports[index].data.$S=session.$S;
   ports[index].data.get_Output=async()=>{
    if(fault==='owner-changed')showCall.Port=ports[3];
    if(fault==='native-session-changed')ports[index].data.$S={};
    if(fault==='unsettled')return new Promise(()=>{});
    globalThis.nativeHandles++;
    return {
     $S:session.$S,
     QueryInterface:async iface=>iface===bg.IBGVariables?
      (fault==='wrong-output'?forms.get(ports[3].FGuid).source:source):undefined,
     async dispose(){globalThis.nativeHandles--;},
    };
   };
  }
  globalThis.reactivateLocal=mode=>{
   const cache=forms.get(ports[4].FGuid);
   cache.form.IsNodeDeactivated=true;
   cache.replace=mode==='deactivated'?null:mode;
   records[4][1][1]='updated-local-area';
  };
 }
 let store=stalePreview||replaceRowsWithoutLoad?makeStore(rows(stalePreview?1:3)):null;
 if(store)model.FPreviewManager.FPreviewForm={FFormCache:new Map([['variables',Object.assign(new VariablesForm(),{FVariablesStore:store})]])};
 const setMenu=(key,action,owner)=>{
  menu=make('mn');menu.style='position:absolute;left:340px;top:80px';
  cmps.set(menu.id,owner);owner.el={dom:menu};
  const cmd=make('mn;'+key,menu,'button');cmd.textContent=key;
  cmd.onclick=()=>{menu.remove();action();};
 };
 const activate=()=>{
  audit.activations++;
  if(node.FLocked||ports.some(port=>port.FLocked))throw Error('Activation attempted under lock');
  for(const port of ports)port.FStatus=1;
  if(dirtyAfterActivation!==undefined)audit.dirty=dirtyAfterActivation;
 };
 if(unselectable){
  node.data.$S=session.$S;
  node.data.ActivateCancellable=async function(mode,cancellation,asyncMode){
   if(this!==node.data||mode!==1||!(cancellation instanceof Out)||asyncMode!==2)throw Error('Incorrect activation target or mode');
   activate();
  };
  globalThis.Out=class {};
  globalThis.ReleaseObject=()=>{};
  Object.assign(bg,{TBGProcessingMode:{pmExecute:1},TBGNodeActivateMode:{namAsynchronous:2},
   AsyncInvoker:(owner,method,context)=>method.bind(owner)});
 }
 body.oncontextmenu=e=>{
  e.preventDefault();model.FNodeContextMenu={};
  setMenu('mniActivateNode',activate,model.FNodeContextMenu);
 };
 body.onclick=()=>{if(!unselectable)selection=[node.FCell];};
 for(const [index,port] of ports.entries())cells.get(port.FCell).oncontextmenu=e=>{
  e.preventDefault();model.FCurrentPortMenu=port;model.FPortContextMenu={};
  if(previousLoading)setTimeout(()=>{store.items=rows(3);previousLoading=false;},160);
  setMenu('mniShowDataPreview',()=>{
   audit.previews.push(index);audit.openPreviews++;
   const root=ref.prefix+';ModelForm;PreviewWindow';preview=make(root);
   preview.setAttribute('role','dialog');
   preview.style='position:absolute;left:340px;top:80px;width:150px;height:100px';
   const close=make(root+';p.h;close',preview,'button');close.textContent='Close';
   close.onclick=()=>{audit.openPreviews--;preview.remove();};
   if(boundCache){
    const cache=forms.get(port.FGuid);
    const previous=cache.form;
    if(!previous||cache.replace){
     const formEl=make(root+';PreviewForm;VariablesForm',preview),grid=make(formEl.dataset.tid+';grdValuePreview',formEl);
     const store=makeStore(cache.replace==='stale'?previous.FVariablesStore.items:rows(index));
     store.getProxy=()=>({getCollection:()=>cache.wrongProxy?null:cache.source});
     store.hasPendingLoad=()=>cache.pendingLoad;
     cache.form=Object.assign(new VariablesForm(),{FView:{el:{dom:formEl}},FModelNode:formModel,
      FVariablesStore:store,FVariables:cache.source,IsNodeDeactivated:false});
     cache.grid={el:{dom:grid},getStore:()=>store};
     cache.replace=null;
    }else preview.append(cache.form.FView.el.dom);
    if(previous&&index===4){
     cache.wrongProxy=fault==='proxy';
     cache.pendingLoad=fault==='pending-state-unknown'?undefined:fault==='loading';
    }
    cmps.set(cache.form.FView.el.dom.id,{Controller:cache.form});
    cmps.set(cache.grid.el.dom.id,cache.grid);
    Object.assign(showCall,{Node:node,Port:port});
    model.FPreviewManager={FPreviewWindow:{FView:{el:{dom:preview}}},FShowDataLastCall:showCall,
     FPreviewForm:{FCurrentPreviewNode:node,FCurrentPreviewPort:port,FFormCache:new Map(
      [...forms].flatMap(([guid,entry])=>entry.form?[[guid,entry.form]]:[]))}};
    return;
   }
   const formEl=make(root+';PreviewForm;VariablesForm',preview),grid=make(formEl.dataset.tid+';grdValuePreview',formEl);
   if(hiddenForm){
    formEl.style.visibility='hidden';
    setTimeout(()=>{formEl.style.visibility='visible';},240);
   }
   if(!store)store=makeStore(rows(index));
   else if(!reuseSamePortRows||model.FPreviewManager.FShowDataLastCall?.Port!==port)
    setTimeout(()=>{store.items=rows(index);if(!replaceRowsWithoutLoad)store.loadCount++;},previousPreviewPending?320:160);
   const form=Object.assign(new VariablesForm(),{FView:{el:{dom:formEl}},FModelNode:formModel,FVariablesStore:store});
   const gridCmp={el:{dom:grid},getStore:()=>store};
   model.FPreviewManager={FPreviewWindow:{FView:{el:{dom:preview}},},FShowDataLastCall:{Node:node,Port:port},
    FPreviewForm:{FCurrentPreviewNode:node,FCurrentPreviewPort:wrongPreviewPort?ports[4]:port,FFormCache:{variables:form}}};
   const pf=model.FPreviewManager.FPreviewForm;
   if(stagedPreview){
    pf.FCurrentPreviewPort=undefined;
    pf.FFormCache=new Map();
    const mask=make('fixture-loading-mask');mask.className='x-mask-msg';
    setTimeout(()=>{pf.FCurrentPreviewPort=port;},160);
    setTimeout(()=>mask.remove(),320);
    setTimeout(()=>cmps.set(formEl.id,{Controller:form}),480);
    setTimeout(()=>pf.FFormCache.set('variables',form),640);
    setTimeout(()=>cmps.set(grid.id,gridCmp),800);
   }else{
    cmps.set(formEl.id,{Controller:form});
    cmps.set(grid.id,gridCmp);
   }
  },model.FPortContextMenu);
 };
 if(overlay)for(const el of cells.values()){
  const hit=el.cloneNode();hit.removeAttribute('data-tid');canvas.append(hit);
  hit.onclick=el.onclick;
  hit.oncontextmenu=el.oncontextmenu;
 }
}

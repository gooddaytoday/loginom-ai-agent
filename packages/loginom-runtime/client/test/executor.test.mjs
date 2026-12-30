import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { validateActionParameters } from '../lib/action-catalog.mjs';
import { actions, selectors, build, Page, nodeParameters, linkPage, linkParameters, run, runtime, savePackage } from './support/executor-fixture.mjs';
import {createJavascriptPersistenceSaver, javascriptPersistenceSaveAction} from '../../tools/loginom-acceptance/javascript-persistence-save.mjs';
import { compactActionResult } from '../lib/user-results.mjs';
import {actionReply} from '../lib/bridge.mjs';
import {boundedUserToolReply} from '../lib/user-response-budget.mjs';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
import {createRestRequestNodeSupport} from '../lib/rest-request-node.mjs';
import {createUserWorkflowBindings} from '../lib/user-workflow.mjs';
import {makeCapabilityCode} from '../lib/executor.mjs';
import {activatePreparedWorkflow} from '../lib/node-workflow-activation.mjs';
import {withStorageIdentity} from '../lib/storage-policy.mjs';
import {readPreparedNodeContext} from '../lib/node-context.mjs';
import {readUserVariablesSnapshot} from '../lib/crosstable-variables.mjs';
import {makePackageCleanupCode} from '../lib/package-cleanup.mjs';
import {createProtectedOperation} from '../../src/protected-operation.mjs';
import {createStepRetry} from '../lib/step-retry.mjs';
import {makeWorkspacePrepareCode,makeWorkspaceStepCode} from '../lib/workspace.mjs';
import {readGraph} from '../lib/node-target-browser.mjs';
import {savedCopyDigest,savedCopySnapshot} from '../../src/saved-copy-readback.mjs';
import {compareSavedPackageGraph,readSavedPackageFacts} from '../lib/saved-package-graph.mjs';
import {TextReader,Uint8ArrayWriter,ZipWriter} from '@zip.js/zip.js';

for (const platform of ['linux','macos','windows'])
test('private Save As admits only the verified common package destination: '+platform, async () => {
 const release = new URL('../../executor/catalog-releases/2026.11.16-rest-save-'+platform+'-candidate/', import.meta.url);
 const catalog = JSON.parse(await readFile(new URL('actions.json',release),'utf8'));
 const action = catalog.actions.find(action=>action.action_key==='package.save_as');
 const original='/common/Team/Plan.lgp';
 const parameters={path:original,conflict_policy:'replace'};
 const options={storage_binding:{document_id:'document',loginom_account:'fixture',
  directories:{inputs:'/fixture',packages:'/fixture',exports:'/fixture'}}};
 assert.throws(()=>makeCapabilityCode(action,selectors,parameters,options),/outside the selected/);
 assert.throws(()=>makeCapabilityCode(action,selectors,parameters,{...options,sharedPackageDestination:'/common/Team/Other.lgp'}),/outside the selected/);
 assert.ok(makeCapabilityCode(action,selectors,parameters,{...options,sharedPackageDestination:original})
  .includes('"storage_destination":"'+original+'"'));
});
const unboundSaveGraph={
 nodes:['[node 1]','[node 2]'],
 ports:[{node_label:'[node 1]',tids:['[node 1];Output_Data[0]']},
  {node_label:'[node 2]',tids:['[node 2];Input_Add','[node 2];Input_Data[0]']}],
 links:[],
};
const unboundSaveLink='[node 1]|Output_Data[0]|[node 2]|Input_Data[0]';

const saveReadBinding={origin:'https://loginom.invalid',username:'fixture'};
const saveReadPath='/fixture/packages/target.lgp';
const saveReadHash=bytes=>createHash('sha256').update(bytes).digest('hex');

function savedPackageBrowser(storage) {
 const connection={Connected:true,UserName:saveReadBinding.username,Session:{get_FileStorage:async()=>storage}};
 const page={evaluate:(read,input)=>runInNewContext(`(${read})(input)`,{input,btoa,ReleaseObject:async()=>{},
  location:{origin:saveReadBinding.origin},
  bg:{TBGFileOpenMode:{fomRead:'read'},TBGShareFileMode:{sfmShareDenyWrite:2},
   app:{Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection}}}}}},
 })};
 page.evaluateHandle=async(read,input)=>{
  const resource=await page.evaluate(read,input);
  return {evaluate:(fn,input)=>fn(resource,input),dispose:async()=>{}};
 };
 return {pages:()=>[page]};
}

test('an independent readback opens only the exact saved package in its bound session and in read mode',async()=>{
 const saved=new Uint8Array([0,255,3]);
 const digest=saveReadHash(saved);
 const opened=[];
 const stream={Size:saved.length,ReadBuffer:async bytes=>bytes.set(saved)};
 const browser=savedPackageBrowser({
  GetFileInfo:async path=>path===saveReadPath?{Size:saved.length}:null,
  OpenFile:async (path,mode)=>{opened.push([path,mode]);return stream;},
 });
 assert.equal(await savedCopyDigest(browser,saveReadPath,{...saveReadBinding,origin:'https://other.invalid'}),null);
 assert.equal(await savedCopyDigest(browser,saveReadPath,{...saveReadBinding,username:'other'}),null);
 assert.equal(await savedCopyDigest(browser,'/fixture/packages/other.lgp',saveReadBinding),null);
 assert.deepEqual(opened,[]);
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),digest);
 assert.deepEqual(opened,[[saveReadPath,'read'],[saveReadPath,'read']]);
});

test('Save acceptance hashes a large unsized stream and refuses a format-preserving replacement',async()=>{
 let saved=Buffer.alloc(16*1024*1024+1,19);
 saved[saved.length-1]=42;
 let replace=false;
 const browser=savedPackageBrowser({
  GetFileInfo:async()=>({Size:saved.length,Time:new Date(1000)}),
  OpenFile:async()=>{
   const snapshot=saved;
   let offset=0;
   return {ReadBuffer:async bytes=>{
    bytes.set(snapshot.subarray(offset,offset+bytes.length));
    offset+=bytes.length;
    if (replace && offset===snapshot.length) {
     saved=Buffer.from(snapshot);
     saved[saved.length-1]^=1;
     replace=false;
    }
   }};
  },
 });
 assert.deepEqual(await savedCopySnapshot(browser,saveReadPath,saveReadBinding),
  {sha256:saveReadHash(saved),size:saved.length,time:1000});
 replace=true;
 assert.equal(await savedCopySnapshot(browser,saveReadPath,saveReadBinding),null);
});

test('a Save readback confirms new bytes from streams without Size',async()=>{
 let saved=Buffer.from('saved package A');
 let time=1000;
 const browser=savedPackageBrowser({
  GetFileInfo:async()=>({Size:saved.length,Time:new Date(time)}),
  OpenFile:async()=>{
   const snapshot=saved;
   return {ReadBuffer:async bytes=>bytes.set(snapshot)};
  },
 });
 const baseline=await savedCopyDigest(browser,saveReadPath,saveReadBinding);
 assert.equal(baseline,saveReadHash(saved));
 saved=Buffer.from('saved package B');
 time+=1000;
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),saveReadHash(saved));
});

for (const [when, streamNumber, advancesTime] of [
 ['during the first unsized read with the same timestamp',1,false],
 ['during the second unsized read with a newer timestamp',2,true],
]) test('a same-size replacement '+when+' cannot report unchanged',async()=>{
 let saved=Buffer.from('saved package A');
 const replacement=Buffer.from('saved package B');
 let time=1000;
 let remaining=Infinity;
 const browser=savedPackageBrowser({
  GetFileInfo:async()=>({Size:saved.length,Time:new Date(time)}),
  OpenFile:async()=>{
   const snapshot=saved;
   return {ReadBuffer:async bytes=>{
    if (--remaining===0) {
     saved=replacement;
     if (advancesTime) time+=1000;
    }
    bytes.set(snapshot);
   }};
  },
 });
 const baseline=await savedCopyDigest(browser,saveReadPath,saveReadBinding);
 assert.equal(baseline,saveReadHash(saved));
 remaining=streamNumber;
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),null);
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),saveReadHash(replacement));
});

test('a Save readback refuses unsized streams without a valid modified time',async()=>{
 const saved=Buffer.from('proof package');
 let time;
 const browser=savedPackageBrowser({
  GetFileInfo:async()=>({Size:saved.length,Time:time}),
  OpenFile:async()=>({ReadBuffer:async bytes=>bytes.set(saved)}),
 });
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),null);
 time=new Date(NaN);
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),null);
 time=new Date(1000);
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),saveReadHash(saved));
});

test('a second Save read refuses an unsized stream when FileStorage cannot deny writes',async()=>{
 let available=true;
 const saved=Buffer.from('proof package');
 const browser=savedPackageBrowser({
  GetFileInfo:async()=>({Size:saved.length,Time:new Date(1000)}),
  OpenFile:async(_path,_mode,share)=>{
   if (!available && share===2) throw Error('sharing violation');
   return {ReadBuffer:async bytes=>{bytes.set(saved);available=false;}};
  },
 });
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),null);
});

test('a sized readback rejects a same-size replacement during ReadBuffer',async()=>{
 let saved=Buffer.from('saved package A');
 const replacement=Buffer.from('saved package B');
 const browser=savedPackageBrowser({
  GetFileInfo:async()=>({Size:saved.length,Time:new Date(1000)}),
  OpenFile:async()=>{
   const snapshot=saved;
   return {Size:snapshot.length,ReadBuffer:async bytes=>{
    saved=replacement;
    bytes.set(snapshot);
   }};
  },
 });
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),null);
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),saveReadHash(replacement));
});

test('a Save readback uses the full 16 MiB limit for both baseline and stored copies',async()=>{
 let saved=Buffer.alloc(10*1024*1024,23);
 let sized=false;
 let opened=0;
 const browser=savedPackageBrowser({
  GetFileInfo:async()=>({Size:saved.length,Time:new Date(1000)}),
  OpenFile:async()=>{
   opened++;
   return {...(sized&&{Size:saved.length}),ReadBuffer:async bytes=>bytes.set(saved)};
  },
 });
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),saveReadHash(saved));
 assert.equal(opened,2);
 sized=true;
 saved=Buffer.alloc(16*1024*1024,42);
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),saveReadHash(saved));
 assert.equal(opened,4);
 saved=Buffer.alloc(16*1024*1024+1);
 assert.equal(await savedCopyDigest(browser,saveReadPath,saveReadBinding),null);
 assert.equal(opened,4);
});

test('a Save journals how tidy the scheme is, in numbers, and the model does not see them', async()=>{
 const page=linkPage(),evaluate=page.evaluate.bind(page),journal=[];
 const [first,second]=['47d76e4d-ec5c-49c9-b31a-000000000001','47d76e4d-ec5c-49c9-b31a-000000000002'];
 const graph={nodes:[{id:first,label:'Зарплата Петрова',sorting:false,x:480,y:120},{id:second,label:'Фильтр 1',sorting:false,x:128,y:120}],
  links:[[first,'out',second,'in']]};
 page.evaluate=(fn,arg)=>fn.name==='readSaveGraph'?Promise.resolve(structuredClone(graph)):evaluate(fn,arg);
 const engine=runtime(page,{execute:code=>page.execute(code),onRecord:async event=>{journal.push(structuredClone(event));return event;}});
 const outcome=await engine.run('package.save_checkpoint',{path:'/user/data/packages/tidy.lgp',conflict_policy:'fail'},{operationId:'tidy-save'});
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
 const told=[];
 JSON.stringify(journal,(key,value)=>{if(value?.event==='package_scheme')told.push(value);return value;});
 assert.deepEqual(told.at(-1),{event:'package_scheme',nodes:2,standard_captions:1,backward_links:1,overlaps:0,crossings:0});
 assert.doesNotMatch(JSON.stringify(told),/Петров|Фильтр/);
 assert.doesNotMatch(JSON.stringify(compactActionResult(outcome)),/package_scheme|standard_captions/);
});

test('a lost Save response still reconciles within the inspect wire budget at 200 nodes', async()=>{
 const page=linkPage(), path='/user/data/packages/large.lgp', marker='private snapshot';
 const nodes=Array.from({length:200},(_,index)=>({
  id:'47d76e4d-ec5c-49c9-b31a-'+String(index).padStart(12,'0'),label:marker+' ж'.repeat(130),sorting:false,
 }));
 const links=Array.from({length:499},(_,index)=>Array.from({length:4},(_,offset)=>nodes[(index+offset)%nodes.length].id));
 const graph={nodes,links};
 let writes=0;
 const save=page.save.bind(page);
 page.save=()=>{writes++;save();};
 const evaluate=page.evaluate.bind(page);
 page.evaluate=(fn,arg)=>fn.name==='readSaveGraph'?Promise.resolve(graph):evaluate(fn,arg);
 const checkpoint=await savePackage(page,path,'large-save',{loseReply:true});
 assert.equal(checkpoint.outcome.status,'AMBIGUOUS');
 const inspected=await checkpoint.inspect();
 assert.equal(inspected.output.state,'resolved');
 assert.equal(inspected.output.outcome.status,'SUCCEEDED');
 assert.equal(inspected.output.outcome.output.package_ref.path,path);
 const modelText=JSON.stringify(compactActionResult(inspected));
 assert.ok(Buffer.byteLength(JSON.stringify(graph))>46000);
 assert.ok(Buffer.byteLength(modelText)<46000);
 assert.doesNotMatch(JSON.stringify(inspected), new RegExp(marker));
 assert.equal(checkpoint.savedGraphBefore()?.nodes.length,200);
 assert.equal(writes,1);
});

// Beta 13.12: the pre-save module inventory is read object by object over RPC. Its 2 s cap expired
// even on a two-node draft (2004 ms), so the Save kept no version evidence and every later overwrite
// of the agent's own package was refused with SAVED_PACKAGE_VERSION_UNVERIFIED.
test('Save gives the pre-save module inventory more than 2 s of its own deadline', async()=>{
 const page=linkPage(), budgets=[];
 const evaluate=page.evaluate.bind(page);
 page.evaluate=(fn,arg)=>fn.name==='readSaveGraph'?(budgets.push(arg),Promise.resolve({nodes:[],links:[]})):evaluate(fn,arg);
 const checkpoint=await savePackage(page,'/user/data/packages/budget.lgp','budget-save');
 assert.equal(checkpoint.outcome.status,'SUCCEEDED',JSON.stringify(checkpoint.outcome.error));
 assert.ok(budgets.length>0);
 assert.ok(budgets.every(budget=>budget>=10000),JSON.stringify(budgets));
});

for(const origin of ['original reply','retained original reply','reconciliation only'])
test('Save inspection uses the version from the original native receipt: '+origin,async()=>{
 const page=linkPage(),path='/user/data/packages/receipt-version.lgp',operationId='receipt-version';
 const file={hash:saveReadHash('fixture package'),size:15,mtime:'2026-11-27T15:00:00.000Z'};
 const evidence={version:{operationId,path,file}};
 let completed;
 const engine=runtime(page,{execute:async code=>{
  if(code.includes('"mode":"reconcile"'))
   return {...completed,private_save_version:evidence};
  const outcome=await page.execute(code);
  if(outcome.output?.receipt){
   outcome.output.receipt={...outcome.output.receipt,private_save_version:evidence};
  }else if(outcome.action_key==='package.save_checkpoint'&&outcome.status==='SUCCEEDED'){
   completed=outcome;
   if(origin==='retained original reply')throw Error('Lost original Save response');
   return {...outcome,status:'AMBIGUOUS',effect_possible:true,
    ...(origin==='original reply'&&{private_save_version:evidence})};
  }
  return outcome;
 }});
 const first=await engine.run('package.save_checkpoint',{path,conflict_policy:'fail'},{operationId});
 assert.equal(first.status,'AMBIGUOUS');
 assert.equal(first.private_save_version,undefined);
 const inspected=await engine.inspect({operationId});
 assert.equal(inspected.output.state,'resolved');
 assert.equal(inspected.output.outcome.status,'SUCCEEDED');
 assert.equal(inspected.output.outcome.private_save_version,undefined);
 assert.deepEqual(engine.savedVersion(operationId),origin==='reconciliation only'?undefined:file);
});

for(const status of ['SUCCEEDED','NOT_APPLIED'])
for(const protectedSave of [false,true])
test(`Save reconciliation releases the gate for ${status} with protection ${protectedSave}`,async()=>{
 const page=await restSavePage([false],false),binding={...page.storageBinding,loginom_build:build};
 const tracker=createProtectedOperation(undefined,'https://loginom.invalid');
 const path='/user/data/packages/reconciled.lgp';
 const engine=runtime(page,{getStorageBinding:()=>binding,
  protectOperation:protectedSave?tracker.begin:undefined,
  execute:async(code,options)=>{
   const result=await page.execute(withStorageIdentity(code,binding,options?.storageSession));
   if(options?.storageSession?.mode==='save-reconcile'){
    assert.equal(result.status,status);
    return {...result,cleanup_complete:false};
   }
   if(result.phase!=='prepared'){
    assert.equal(result.status,'SUCCEEDED');
    return {...result,status:'AMBIGUOUS',cleanup_complete:false,
     output:{...result.output,connection_recovery_pending:true}};
   }
   return result;
  }});
 const stopped=await engine.run('package.save_checkpoint',{path,conflict_policy:'fail'},{operationId:'save'});
 assert.equal(stopped.status,'AMBIGUOUS');
 assert.equal(engine.hasUnsettledWork(),true);
 assert.equal(tracker.snapshot()?.active===true,protectedSave);
 if(status==='NOT_APPLIED')page.packagePath='/user/data/packages/other.lgp';
 const inspected=await engine.inspect({operationId:'save'});
 assert.equal(inspected.output.outcome.status,status);
 assert.equal(inspected.output.cleanup_confirmed,false);
 assert.equal(inspected.output.state,'resolved');
 assert.equal(engine.hasUnsettledWork(),false);
 assert.notEqual(tracker.snapshot()?.active,true);
 assert.equal(page.saveWrites,1);
});

test('a retained preparation cannot mask a settled node worker using the same ID',async()=>{
 const page=new Page(),receipt={status:'READY',operation_id:'shared'};
 const engine=runtime(page,{getPreparationReceipt:id=>id==='shared'?receipt:null,
  nodeApplyHandlers:new Map([['imports.text',{revision:'fixture',modes:['delimited'],validate(){},configure(){}}]])});
 const request={operation_id:'shared',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'new',type:'imports.text'},inputs:[],mode:'delimited',parameters:{},mappings:[],finish:'done',
  read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:1000,execute_ms:1000,total_ms:1000}};
 engine.startNodeApply(request);
 const worker=await engine.waitNodeApply('shared');
 assert.equal(worker.state,'settled');assert.equal(worker.error.code,'NODE_WORKER_REJECTED');
 await assert.rejects(engine.inspect({operationId:'shared'}),/Operation is not known in this session/);
 assert.deepEqual(engine.nodeApplyStatus('shared'),worker);
});

for(const action of ['package.save_checkpoint','package.save_as'])
for(const fault of ['none','numbered-prompt','retry-restore','recover-owner','recover-awaiting','reopened','stale-navigation','path','graph','guid','type','account','document','native-session','dirty',
 'deadline','deadline-native-session','deadline-dirty','deadline-slow-title','deadline-late-prompt','deadline-manual','deadline-foreign-connected',
 'deadline-observed-foreign','deadline-lost-foreign','deadline-open-dialog',
 'first-reconcile-link','second-reconcile-link','navigation-return-link','inspect-large-graph','inspect-private-label','journal-caption','caption'])
test(action+' reconciles a lost Save As response without repeating Save: '+fault,async t=>{
 const dirty=fault.endsWith('dirty'),foreignSession=fault.endsWith('native-session');
 const observedForeign=['deadline-observed-foreign','deadline-lost-foreign'].includes(fault);
 const lostReply=fault==='deadline-lost-foreign';
 const page=await restSavePage([dirty],false),binding={...page.storageBinding,loginom_build:build};
 const deadlineAt=fault.startsWith('deadline')?page.clock+10000:undefined;
 if(fault==='journal-caption')addSaveJournalCaption(page);
 const captions=['В столбцы: limit (+5)','Переменные в таблицу'],showCaptions=fault==='caption'&&bindCaptions(page,[['variables-node',captions[0]]]);
 if(showCaptions)page.edges.push(shownCaption(captions[0])+'|Output_Data-0|Приёмник|Input_Data-0');
 const checkDelivery=['inspect-large-graph','inspect-private-label'].includes(fault);
 const linkRace=checkDelivery||['first-reconcile-link','second-reconcile-link','navigation-return-link'].includes(fault);
 const privateLabel='fixture-private-save-label-123';
 let journalDirectory,onRecord;
 if(checkDelivery||fault==='journal-caption'){
  journalDirectory=await mkdtemp(join(tmpdir(),'save-inspect-journal-'));
  t.after(()=>rm(journalDirectory,{recursive:true,force:true}));
  onRecord=createExecutionJournal({directory:journalDirectory,metadata:{sessionId:'save-session'},knownSecrets:[privateLabel]});
  if(fault==='inspect-private-label')page.addNode(privateLabel,104,220,['Output_Data-0']);
  if(fault==='inspect-large-graph'){
   for(let i=0;i<115;i++)page.addNode('Узел_'+i+'_'+ 'Данные'.repeat(14),104,220,['Output_Data-0']);
   const diagram=page.model.FDiagram;
   diagram.FNodes={FCollection:page.nodes.map(({label},index)=>{
    const node={FGuid:'save-node-'+index,FIconCls:'source',FCell:{label}};
    node.FLabel={FRawValue:label,parent:node,FCell:{parent:node.FCell}};
    return node;
   })};
   diagram.FmxGraph.view.getState=cell=>({shape:{node:diagram.FmxGraph.container.children
    .find(element=>element.tid===page.prefix+';Graph;'+cell.label)}});
  }
 }
 page.staleSavedNavigation=['stale-navigation','second-reconcile-link','navigation-return-link'].includes(fault);
 const prepared=page.context.__loginomDockPreparationV1.receipts.get('prepared'),nativePort={};
 if(linkRace)prepared.crumbs=page.elements().filter(element=>['save_crumb','save_nav_parent'].includes(element.kind))
  .map(element=>({tid:element.getAttribute('data-tid'),label:element.textContent}));
 const portIdentity={tid:'MF;TF-1;Graph;Vars;Output_Var-4'};
 prepared.nodeTargetPortIdentities=new WeakMap([[nativePort,portIdentity]]);
 const form=page.app.Application.FInstance.FMainForm,connection=form.FMapTree.FServerConnection;
 connection.FSession={};connection.FRemoteSession={};form.FReconnecting=false;
 if(fault==='retry-restore')page.context.Ext.Msg={cfg:{}};
 const tracker=createProtectedOperation(undefined,'https://loginom.invalid');
 const updates=[];
 tracker.subscribe(update=>updates.push(update.active));
 const engine=runtime(page,{getStorageBinding:()=>binding,
  protectOperation:tracker.begin,onRecord,
  execute:async(code,options)=>{
   const outcome=await page.execute(withStorageIdentity(code,binding,options?.storageSession));
   if(lostReply&&outcome.action_key===action&&outcome.output?.save_deadline)throw Error('Lost original Save reply');
   return outcome;
  }});
 const path='/user/data/packages/lost-save.lgp',click=page.click.bind(page),initialPath=page.packagePath;
 let restoring=fault.startsWith('recover-');
 const delayedPrompt=observedForeign||['deadline-late-prompt','deadline-manual','deadline-foreign-connected','deadline-open-dialog'].includes(fault);
 const showReconnect=()=>{
  page.conflict=true;page.conflictText='Обнаружен разрыв связи. Восстановить сессию?';
  form.FReconnecting=true;
 };
 page.click=async item=>{
  if(item.symbol==='file_dialog.confirm')assert.equal(tracker.snapshot()?.active,true);
  await click(item);
  if(item.symbol==='file_dialog.confirm'&&page.saveWrites===1){
   // The native application has committed Save As; its response is lost and
   // the connection prompt replaces the file dialog before the action reads it.
   connection.Connected=false;
   if(!delayedPrompt)showReconnect();
   if(deadlineAt!==undefined)page.clock=deadlineAt;
  }
 };
 const press=page.keyboard.press.bind(page.keyboard);let cancelledRecovery=0,restores=0,titleReads=0;
 page.keyboard.press=async key=>{
  if(key==='Escape'&&form.FReconnecting){cancelledRecovery++;connection.UserName='';}
  return press(key);
 };
 const locator=page.locator.bind(page),box=fault==='numbered-prompt'?'msgbox-1':'msgbox';
 page.locator=query=>{
  // D48b: after Loginom's native error box the shared prompt is msgbox-1 (title, text and Yes numbered together).
  if(query==='[data-tid^="msgbox"][data-tid$=";p.h;p.t"]:visible')return {getAttribute:async()=>box+';p.h;p.t',count:async()=>{
   if(fault==='deadline-slow-title'&&++titleReads===1)
    await new Promise(resolve=>setImmediate(()=>{page.clock=deadlineAt+1500;resolve();}));
   return Number(form.FReconnecting);
  },isVisible:async()=>form.FReconnecting,
   innerText:async()=>form.FReconnecting?'Восстановление сессии':'',waitFor:async()=>{}};
  if(query==='[data-tid="'+box+';cnt"]')return {innerText:async()=>page.conflictText};
  if(query==='[data-tid="'+box+';tlb;yes"]'&&form.FReconnecting)return {count:async()=>1,isVisible:async()=>true,
   innerText:async()=>'Восстановить',click:async()=>{
    restores++;
    if(restoring)return;
    if(fault==='retry-restore'&&restores===1){
     page.context.Ext.Msg.cfg={};page.conflictText='Ошибка при попытке восстановить сессию\nВосстановить сессию?';return;
    }
    connection.Connected=true;form.FReconnecting=false;page.conflict=false;
   }};
  return locator(query);
 };
 page.waitForFunction=async fn=>assert.equal(await page.evaluate(fn),true);
 const stopped=await engine.run(action,{path,conflict_policy:'fail'},{operationId:'lost-save',deadlineAt});
 assert.equal(stopped.status,'AMBIGUOUS',JSON.stringify(stopped));
 if(lostReply)assert.equal(stopped.error.code,'BROWSER_CALL_UNCERTAIN');
 else if(deadlineAt!==undefined)assert.equal(stopped.output.save_deadline?.last_stage,'wait_save_result');
 assert.deepEqual(updates,[true]);
 assert.equal(tracker.snapshot().operationId,'lost-save');
 assert.equal(cancelledRecovery,0,'cleanup must not cancel the native recovery prompt and log out');
 const original=page.context.__loginomDockPreparationV1.receipts.get('prepared'),oldPackage=original.packageNode;
 if(observedForeign){
  connection.Connected=true;
  connection.FSession={};connection.FRemoteSession={};connection.Session={...connection.Session};
  page.url=()=>binding.origin+'/';
  page.context.URL=URL;
  page.context.document.createTreeWalker=()=>({nextNode:()=>null});
  assert.equal((await engine.observe({scope:'bootstrap'})).status,'SUCCEEDED');
 }else if(delayedPrompt){
  if(fault==='deadline-open-dialog'){
   connection.Connected=true;
   page.dialog='save';
   page.packagePath=initialPath;
  }
  const waiting=await engine.inspect({operationId:'lost-save'});
  const {state,outcome,cleanup_confirmed,recovery_options}=waiting.output;
  assert.equal(state,'pending');
  assert.equal(outcome.status,'AMBIGUOUS');
  assert.equal(cleanup_confirmed,false);
  assert.deepEqual(recovery_options,[]);
  assert.equal(restores,0);
  assert.equal(page.saveWrites,1);
  if(fault==='deadline-late-prompt')showReconnect();
  else {
   connection.Connected=true;page.dialog=null;page.packagePath=path;
   if(fault==='deadline-foreign-connected')connection.FSession={};
  }
 }
 if(fault==='reopened'||showCaptions){
  page.prefix='MF;TF-2';page.tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-2';page.onReopen();
 }
 // D49: the reopened package shows the default caption of the same native node.
 if(showCaptions)showCaptions([captions[1]]);
 if(fault==='path')page.packagePath='/user/data/packages/other.lgp';
 if(fault==='graph')page.nodes.pop();
 if(fault==='guid')page.model.FDiagram.FNodes.FCollection[0].FGuid='foreign-guid';
 if(fault==='type')page.model.FDiagram.FNodes.FCollection[0].FIconCls='foreign-type';
 if(fault==='account')connection.UserName='foreign-account';
 if(fault==='document')page.context.__loginomDockPreparationV1.id='foreign-document';
 if(foreignSession)connection.FSession={};
 if(fault==='retry-restore'){
  const waiting=await engine.inspect({operationId:'lost-save'});
  assert.equal(waiting.output.state,'pending');assert.equal(page.saveWrites,1);
  assert.deepEqual(updates,[true]);
 }
 if(restoring){
  // The same native Save can update its displayed path before reconnect,
  // or leave the old path until reconnect completes (LAB-1921 r35b/r35c).
  if(fault==='recover-awaiting')page.packagePath=initialPath;
  const waiting=await engine.inspect({operationId:'lost-save'});
  assert.equal(waiting.output.state,'pending');
  assert.deepEqual(waiting.output.next_steps.map(s=>s.tool),['dock_operation_inspect']);
  assert.match(waiting.output.next_steps[0].instruction,/SAME operation_id.*10 seconds/);
  const recovery=await engine.recover('lost-save',{strategy:'restore_control',recoveryOperationId:'restore-lost-save'});
  assert.equal(recovery.status,'AMBIGUOUS');assert.equal(recovery.effect_possible,true);
  assert.equal(cancelledRecovery,0);assert.equal(page.saveWrites,1);
  restoring=false;connection.Connected=true;form.FReconnecting=false;page.conflict=false;page.packagePath=path;
  const settled=await engine.inspect({operationId:'lost-save'});
  assert.equal(settled.output.state,'resolved',JSON.stringify({recovery,settled}));
  assert.equal(settled.output.outcome.status,'SUCCEEDED');
  assert.equal(settled.output.outcome.effect_possible,true);assert.equal(page.saveWrites,1);
  assert.deepEqual(updates,[true,false]);
  return;
 }
 if(fault==='navigation-return-link'){
  const returnToWorkflow=page.afterDoubleClick;
  page.afterDoubleClick=async()=>{await returnToWorkflow();addLinkToActiveGraph(page);};
 }else if(linkRace){
  const getCmp=page.context.Ext.getCmp;
  const afterDoubleClick=page.afterDoubleClick;
  let returned=false;
  page.afterDoubleClick=async()=>{await afterDoubleClick();returned=true;};
  page.context.Ext.getCmp=id=>{
   const component=getCmp(id);
   if(id==='save-crumb-4'&&connection.Connected&&page.edges.length===0&&(fault!=='second-reconcile-link'||returned)){
    addLinkToActiveGraph(page);
   }
   return component;
  };
 }
 const crumbsBeforeInspect=linkRace?structuredClone(original.crumbs):null;
 const inspected=await engine.inspect({operationId:'lost-save'});
 assert.equal(inspected.output.outcome.effect_possible,true,'Inspection must retain the original possible Save effect');
 if(linkRace){
  assert.equal(page.storage.get(path).edges.length,0);
  assert.equal(page.edges.length,1);
  assert.equal(inspected.output.state,'pending',JSON.stringify(inspected));
  assert.equal(inspected.output.outcome.status,'AMBIGUOUS');
  assert.deepEqual(original.crumbs,crumbsBeforeInspect);
  assert.equal(original.packageNode,oldPackage);
  assert.equal(page.saveWrites,1);
  if(fault==='navigation-return-link'){
   const mismatch=inspected.output.outcome.trace.find(event=>event.event==='saved_graph_mismatch');
   assert.ok(mismatch);
   assert.equal(mismatch.stage,'navigation_refresh');
   assert.deepEqual(mismatch.expected_graph.links,[]);
   assert.deepEqual(mismatch.actual_graph,{...unboundSaveGraph,links:[unboundSaveLink]});
  }
  if(checkDelivery){
   const options={userProfile:true},tool='dock_operation_inspect',operationId='lost-save';
   const wireSize=value=>Buffer.byteLength(JSON.stringify(actionReply(value,options)),'utf8');
   const rawTrace=inspected.output.outcome.trace.find(event=>event.event==='saved_graph_mismatch');
   assert.ok(rawTrace);
   const journal=await readFile(join(journalDirectory,'execution-events.jsonl'),'utf8');
   const savedTrace=journal.trim().split('\n').map(line=>JSON.parse(line)).find(entry=>entry.phase==='reconciled')
    .outcome.trace.find(event=>event.event==='saved_graph_mismatch');
   assert.deepEqual(savedTrace.actual_graph.links,rawTrace.actual_graph.links);
   if(fault==='inspect-large-graph'){
    assert.equal(rawTrace.expected_graph.nodes.length,117);
    assert.deepEqual(savedTrace,rawTrace);
    assert.ok(wireSize(inspected)>46000);
   }else{
    assert.equal(rawTrace.actual_graph.nodes.length,3);
    assert.deepEqual(savedTrace,rawTrace);
    assert.ok(!JSON.stringify(rawTrace).includes(privateLabel));
    assert.ok(!journal.includes(privateLabel));
   }
   const compact=compactActionResult(inspected,{wireSize});
   const delivered=boundedUserToolReply(actionReply(compact,options),{tool,operationId});
   t.diagnostic('Save inspection bytes before projection '+wireSize(inspected)+', delivered '+Buffer.byteLength(JSON.stringify(delivered),'utf8'));
   assert.ok(!delivered.isError,delivered.content[0].text);
   assert.ok(wireSize(compact)<=46000);
   assert.ok(!JSON.stringify(delivered).includes(privateLabel));
   const receipt=JSON.parse(delivered.content[0].text).output;
   const {trace,...outcome}=inspected.output.outcome;
   assert.deepEqual(receipt,{...inspected.output,outcome});
  }
  return;
 }
 const mismatch=['path','graph','guid','type'].includes(fault);
 const protectedIdentity=observedForeign||['account','document','deadline-foreign-connected'].includes(fault)||foreignSession||dirty;
 if(mismatch||protectedIdentity){
  assert.equal(inspected.output.state,protectedIdentity?'pending':'resolved',JSON.stringify(inspected));
  assert.equal(inspected.output.outcome.status,protectedIdentity?'AMBIGUOUS':'NOT_APPLIED');
  assert.deepEqual(updates,protectedIdentity?[true]:[true,false]);
  if(mismatch)assert.equal(inspected.output.outcome.error.code,'SAVE_RESULT_MISMATCH');
  assert.equal(original.packageNode,oldPackage);assert.equal(page.saveWrites,1);
  if(mismatch){
   assert.equal(page.saveWrites,1);
   const repeated=await engine.run(action,{path,conflict_policy:'fail'},{operationId:'lost-save'});
   assert.equal(repeated.status,'NOT_APPLIED');assert.equal(repeated.effect_possible,true);assert.equal(page.saveWrites,1);
  }
  if(deadlineAt!==undefined&&(observedForeign||foreignSession||fault==='deadline-foreign-connected')){
   assert.match(inspected.output.outcome.error.message,/original session recovery unverified \(owner\)/);
   assert.equal(restores,0);
   assert.equal(connection.Connected,observedForeign||fault==='deadline-foreign-connected');
  }
  if(observedForeign){
   const nextPath='/user/data/packages/next-save.lgp';
   const next=await engine.run(action,{path:nextPath,conflict_policy:'fail'},{operationId:'next-save'});
   assert.equal(next.operation_id,'lost-save');
   assert.equal(page.storage.has(nextPath),false);
   assert.equal(page.saveWrites,1);
  }
  if(dirty){
   assert.equal(inspected.output.outcome.error.code,'SAVE_RESULT_UNVERIFIED');
   assert.equal(restores,1);
   connection.Session.IsPackageModified=async()=>false;
   const settled=await engine.inspect({operationId:'lost-save'});
   assert.equal(settled.output.state,'resolved',JSON.stringify(settled));
   assert.equal(settled.output.outcome.status,'SUCCEEDED');assert.equal(page.saveWrites,1);
   assert.deepEqual(updates,[true,false]);
   assert.equal(prepared.nodeTargetPortIdentities?.get(nativePort)?.tid,portIdentity.tid);
  }
  return;
 }
 assert.equal(inspected.output.state,'resolved',JSON.stringify(inspected));
 assert.equal(inspected.output.outcome.status,'SUCCEEDED');
 if(fault==='journal-caption'){
  assert.equal(inspected.output.outcome.trace.find(event=>event.event==='save_result_observed')?.graph_matches,true);
  const journal=await readFile(join(journalDirectory,'execution-events.jsonl'),'utf8');
  assert.equal(journal.includes(saveJournalSecret),false);
 }
 assert.deepEqual(updates,[true,false]);
 assert.equal(inspected.output.outcome.output.package_ref.path,path);
 assert.equal(page.saveWrites,1);
 assert.equal(restores,fault==='retry-restore'?2:['deadline-manual','deadline-open-dialog'].includes(fault)?0:1);
 assert.equal(page.context.__loginomDockPreparationV1.receipts.get('prepared').packageNode,
  form.Items.Workspace.getActiveTab().Controller.Node.data.node.ParentNode);
 if(fault==='none')assert.equal(prepared.nodeTargetPortIdentities?.get(nativePort)?.tid,portIdentity.tid);
 if(fault==='reopened'||showCaptions)assert.equal(prepared.nodeTargetPortIdentities,undefined);
 if(showCaptions)assert.deepEqual(inspected.output.outcome.trace.find(e=>e.event==='reopened_node_captions_changed')?.captions,
  [captions.map(caption=>'@variables-node:'+encodeURIComponent(caption))]);
 const repeated=deadlineAt===undefined
  ?await engine.run(action,{path,conflict_policy:'fail'},{operationId:'lost-save'})
  :(await engine.inspect({operationId:'lost-save'})).output.outcome;
 assert.equal(repeated.status,'SUCCEEDED');assert.equal(page.saveWrites,1);
 assert.equal(inspected.output.cleanup_confirmed,true);
 assert.equal(cancelledRecovery,0);
 if(fault==='stale-navigation'){
  const continuation=inspected.output.outcome.trace.find(e=>e.event==='save_continuations_observed').continuations[0];
  const nodeBinding={document_id:'doc',workflow_ref:continuation.workflow_ref,node:{document_id:'doc',workflow_id:'workflow',node_id:'reference'}};
  const dom=page.element(page.prefix+';Graph;Vars'),diagram=page.model.FDiagram;
  diagram.FmxGraph.view.getState=()=>({shape:{node:dom}});
  const query=page.context.document.querySelectorAll;
  page.context.document.querySelectorAll=s=>s==='[data-tid='+JSON.stringify(dom.tid)+']'?[dom]:query(s);
  const evaluate=page.evaluate.bind(page),locate=page.locator.bind(page);
  page.evaluate=async(fn,arg)=>{
   if(arg?.mode==='dirty')return false;
   if(arg?.mode==='inventory')return {port_guid:'user-port',variables:[],count:0,complete:true};
   diagram.FmxGraph.container.contains=e=>e===dom;
   return evaluate(fn,arg);
  };
  page.locator=s=>s.includes(';btnClose"')?{click:async()=>{page.canonicalSavedNavigation=true;page.userWizardOpen=false;}}
   :s.includes(';WizrdMCF"')?{count:async()=>0}:locate(s);
  page.waitForFunction=async()=>{};
  const snapshot=await page.execute(`async page=>(${readUserVariablesSnapshot.toString()})(page,${JSON.stringify({binding:nodeBinding,operation_id:'next-user-snapshot',deadline:10000})},${readPreparedNodeContext.toString()},async page=>{page.userWizardOpen=true;return {status:'SUCCEEDED',effect_possible:true}},()=>{},()=>{})`);
  assert.equal(snapshot.status,'SUCCEEDED',JSON.stringify(snapshot));
  assert.equal(snapshot.cleanup_complete,true);assert.equal(page.userWizardOpen,false);
  assert.equal(engine.hasUnsettledWork(),false);assert.equal(page.saveWrites,1);
  assert.equal(prepared.nodeTargetPortIdentities?.get(nativePort)?.tid,portIdentity.tid);
  // Finish with the same production close/logout used by ordinary shutdown.
  page.app.Version='7.4.2';const map=form.FMapTree;let closed=0,loggedOut=false;
  page.context.document.contains=tab=>page.active&&tab.getAttribute('data-tid')===page.tabTid;
  map.HasRunningNodes=()=>false;map.FServerConnection.Session.IsPackageModified=async()=>false;
  map.ClosePackage=async node=>{assert.equal(node,map.PackageNodes.Items(0));closed++;map.PackageNodes.Count=0;page.active=false;return true;};
  page.waitForFunction=async fn=>{for(let i=0;i<8;i++){if(fn())return;await Promise.resolve();}throw Error('Native close did not settle');};
  page.locator=s=>({locator(){return this;},async waitFor(){},async click(){if(s.includes('btnLogOut'))loggedOut=true;},
   async innerText(){return 'save-user';},async isVisible(){return !loggedOut;}});
  const cleanup=await page.execute(makePackageCleanupCode({sessionId:'save-session',documentId:'doc',account:'save-user',packagePath:path,
   loginomUrl:'https://loginom.invalid/app',loginomBuild:'7.4.2',tabTid:continuation.workflow_ref.tab_tid}));
  assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify(cleanup));assert.equal(closed,1);assert.equal(loggedOut,true);assert.equal(page.saveWrites,1);
 }
});


test('Save without a cached package after Files observation explains existing_workflow recovery before any gesture', async () => {
  for (const action of ['package.save_checkpoint', 'package.save_as']) {
    const page = linkPage(), workspace = page.app.Application.FInstance.FMainForm.Items.Workspace;
    const activeWorkflow = workspace.getActiveTab;
    // Source validation can leave the tab on Files after LOGINOM_FILE_CHANGED.
    // Its navigation node has no PackageTreeNode ancestor.
    workspace.getActiveTab = () => ({ Controller: { Node: { data: { node: {} } } } });
    const clicked = [], click = page.click.bind(page);
    page.click = async item => { clicked.push(item.symbol); return click(item); };
    const parameters = { path: '/user/data/packages/after-source-refusal.lgp', conflict_policy: 'fail' };
    const refused = await run(page, action, parameters);
    assert.equal(refused.status, 'FAILED', JSON.stringify(refused));
    assert.equal(refused.error.code, 'CAPABILITY_ERROR');
    assert.equal(refused.effect_possible, false);
    assert.equal(refused.cleanup_complete, true);
    assert.deepEqual(clicked, []);
    assert.equal(page.storage.size, 0);
    assert.match(refused.error.message, /dock_prepare.*existing_workflow.*workflow_ref.*document_id/);
    assert.match(refused.error.message, /saved workflow_continuations/);
    assert.match(refused.error.message, /LOGINOM_FILE_CHANGED.*full.*execution/i);
    // Returning to the prepared workflow restores Save, not full-source authority.
    workspace.getActiveTab = activeWorkflow;
    const saved = await run(page, action, parameters);
    assert.equal(saved.status, 'SUCCEEDED', JSON.stringify(saved));
    assert.ok(page.storage.has(parameters.path));
  }
});

test('both saves refuse a read-only native package self-path before any gesture', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) {
    const page = linkPage(); page.packagePath = '\\user\\data\\packages\\locked.lgp';
    Object.defineProperty(page.app.PackageTreeNode.prototype, 'ReadOnly', { get: () => true });
    const clicked = [], click = page.click.bind(page);
    page.click = async item => { clicked.push(item.symbol); return click(item); };
    const outcome = await run(page, action, { path: '/user/data/packages/locked.lgp', conflict_policy: 'replace' });
    assert.equal(outcome.status, 'FAILED', JSON.stringify(outcome));
    assert.equal(outcome.effect_possible, false);
    assert.equal(outcome.cleanup_complete, true);
    assert.match(outcome.error.message, /read.only.*different.*path/i);
    assert.deepEqual(clicked, []);
    assert.equal(page.storage.size, 0);
  }
});

test('read-only native packages can save an explicit copy and writable packages can replace themselves', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) for (const readOnly of [false,true]) {
    const page = linkPage(); page.packagePath = '/user/data/packages/source.lgp';
    Object.defineProperty(page.app.PackageTreeNode.prototype, 'ReadOnly', { get: () => readOnly });
    const path = readOnly ? '/user/data/packages/copy.lgp' : page.packagePath;
    const outcome = await run(page, action, { path, conflict_policy: 'replace' });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.ok(page.storage.has(path));
  }
});

test('both saves reuse an already open Packages menu without a closing toggle', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) {
    const page = linkPage(); page.menu = true;
    const clicked = [], click = page.click.bind(page);
    page.click = async item => {
      clicked.push(item.symbol);
      if (item.symbol === 'packages.menu') { page.menu = !page.menu; return; }
      return click(item);
    };
    const outcome = await run(page, action, { path: '/user/data/packages/open-menu.lgp', conflict_policy: 'fail' });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(clicked[0], 'packages.save_as');
  }
});

test('a cleanup failure reports the original Save exception separately from cleanup', async () => {
  const page = linkPage(), click = page.click.bind(page);
  page.click = async item => { if (item.symbol === 'packages.save_as') throw Error('Primary Save refusal'); return click(item); };
  page.keyboard.press = async () => {};
  const outcome = await run(page, 'package.save_checkpoint', { path: '/user/data/packages/refused.lgp', conflict_policy: 'fail' });
  assert.equal(outcome.error.code, 'CAPABILITY_ERROR');
  assert.equal(outcome.error.message, 'Primary Save refusal');
  assert.equal(outcome.output.cleanup_error.code, 'CLEANUP_FAILED');
  assert.equal(outcome.output.cleanup_error.resource, 'transient_dialog');
  assert.equal(outcome.status, 'AMBIGUOUS');
  assert.equal(outcome.cleanup_complete, false);
  assert.equal(outcome.trace.find(item => item.event === 'action_failed').message, 'Primary Save refusal');
});

async function arrangePage({ intent = 'new_draft', running = false, wizard = false } = {}) {
  const page = linkPage(), packageNode = new page.app.PackageTreeNode();
  page.storageBinding = { session_id: 'own-session', document_id: 'own-document' };
  page.edges = ['Источник|Output_Data-0|Приёмник|Input_Data-0'];
  packageNode.HasRunningNodes = () => running;
  page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab = () => ({
    Controller: { FController: page.model, Node: { data: { node: packageNode } } },
  });
  await page.execute('async () => null');
  const tab = { classList: { contains: () => page.active } };
  const document = { querySelectorAll: selector => selector.includes('cmpDiagram') ? [page.model.FDiagram.FmxGraph.container]
    : selector.includes('Workspace;t.br;tb') ? [tab]
    : selector.includes(';cnrNaviMode;b.s_') ? ['Пакет','Модуль','Сценарий'].map((text,index) => ({
      textContent: text, getAttribute: () => page.prefix+';cnrNaviMode;b.s_'+Array.from({length:index+1},(_,i)=>i).join('>'),
    }))
    : wizard ? [{ getBoundingClientRect: () => ({ width: 10, height: 10 }), visible: true }] : [] };
  Object.assign(page.context, { document, __loginomDockPreparationV1: { document, id: 'own-document', receipts: new Map([
    ['prepare', { phase: 'verified', packageNode, tab, request: JSON.stringify({ intent, session: 'own-session' }) }],
  ]) } });
  const elements = page.elements.bind(page);
  page.elements = () => [...elements(), page.element(page.prefix+';ModelForm;btnLayout', { symbol: 'workflow.arrange' })];
  const click = page.click.bind(page);
  page.arrangements = 0;
  page.click = async item => {
    if (item.symbol !== 'workflow.arrange') return click(item);
    page.arrangements++;
    page.events.push('arranged');
    if (page.failArrange) throw Error('Native layout refused');
    page.nodes.forEach((node,index) => { node.x = 120; node.y = 40 + index * 136; });
    if (page.changeTopology) page.edges = [];
  };
  return page;
}

test('both saves arrange an owned draft once before writing and preserve topology', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) {
    const page = await arrangePage(), links = [...page.edges], path = '/user/data/packages/arranged.lgp';
    const outcome = await run(page, action, { path, conflict_policy: 'fail' });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(page.arrangements, 1);
    assert.deepEqual(page.storage.get(path).edges, links);
    assert.equal(page.storage.get(path).nodes[0].x, 120);
    assert.equal(outcome.trace.find(item => item.event === 'package_arrangement').reason, 'result_unconfirmed');
    assert.ok(outcome.trace.findIndex(item => item.event === 'package_arrangement') < outcome.trace.findIndex(item => item.event === 'save_requested'));
    validateActionParameters(actions.get(action).output_schema, outcome.output);
  }
});

test('an opened package or missing creation receipt never authorizes layout', async () => {
  for (const mode of ['open_package','existing_workflow','missing','foreign-package','foreign-document','foreign-session','missing-binding']) {
    const page = await arrangePage({ intent: mode });
    const state = page.context.__loginomDockPreparationV1;
    if (mode === 'missing') state.receipts.clear();
    if (mode === 'foreign-package') state.receipts.get('prepare').packageNode = new page.app.PackageTreeNode();
    if (mode === 'foreign-document') state.document = {};
    if (mode === 'foreign-session') state.receipts.get('prepare').request = JSON.stringify({ intent: 'new_draft', session: 'other-session' });
    if (mode === 'missing-binding') page.storageBinding = null;
    const result = await run(page, 'package.save_checkpoint', { path: '/user/data/packages/opened.lgp', conflict_policy: 'fail' });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(page.arrangements, 0);
    assert.equal(result.trace.find(item => item.event === 'package_arrangement').reason, 'ownership_unconfirmed');
  }
});

test('native layout refusal, disabled control and wizard do not fail saving', async () => {
  for (const mode of ['refused','disabled','wizard','missing-button']) {
    const page = await arrangePage({ wizard: mode === 'wizard', running: mode === 'running' });
    page.failArrange = mode === 'refused';
    const elements = page.elements.bind(page);
    page.elements = () => elements().filter(item => mode !== 'missing-button' || item.symbol !== 'workflow.arrange')
      .map(item => item.symbol === 'workflow.arrange' && mode === 'disabled' ? { ...item, enabled: false } : item);
    let writes = 0;
    const save = page.save.bind(page); page.save = () => { writes++; save(); };
    const result = await run(page, 'package.save_checkpoint', { path: '/user/data/packages/optional.lgp', conflict_policy: 'fail' });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(writes, 1);
    assert.equal(result.trace.find(item => item.event === 'package_arrangement').warning, true);
    assert.equal(page.arrangements, mode === 'refused' ? 1 : 0);
  }
});

test('a Save deadline during the layout admission read reports layout and sends no gestures', async () => {
  const page = await arrangePage();
  const deadline = page.clock + 10000;
  const read = page.context.document.querySelectorAll;
  page.context.document.querySelectorAll = selector => {
    if (selector.includes('[role="dialog"]')) page.clock = deadline;
    return read(selector);
  };
  const click = page.click.bind(page), clicked = [];
  page.click = async item => { clicked.push(item.symbol); return click(item); };
  const outcome = await run(page, 'package.save_checkpoint', {
    path: '/user/data/packages/arrangement-deadline.lgp', conflict_policy: 'fail',
  }, { deadline_at: deadline });
  assert.equal(outcome.output.save_deadline?.last_stage, 'arrange_package');
  assert.equal(outcome.effect_possible, false);
  assert.equal(outcome.cleanup_complete, true);
  assert.deepEqual(clicked, []);
});

test('both saves refuse a confirmed running package before any gesture regardless of layout ownership', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) for (const intent of ['new_draft','open_package']) {
    const page = await arrangePage({ intent, running: true });
    const clicked = [], click = page.click.bind(page);
    page.click = async item => { clicked.push(item.symbol); return click(item); };
    const outcome = await run(page, action, { path: '/user/data/packages/running.lgp', conflict_policy: 'fail' });
    assert.equal(outcome.status, 'FAILED', JSON.stringify(outcome));
    assert.equal(outcome.effect_possible, false);
    assert.equal(outcome.cleanup_complete, true);
    assert.match(outcome.error.message, /running|locked/i);
    assert.deepEqual(clicked, []);
    assert.equal(page.storage.size, 0);
  }
});

test('both saves recheck running state after staging the dialog before sending Save', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) {
    const page = await arrangePage(), click = page.click.bind(page);
    const packageNode = page.context.__loginomDockPreparationV1.receipts.get('prepare').packageNode;
    page.click = async item => {
      if (item.tag === 'input') packageNode.HasRunningNodes = () => true;
      return click(item);
    };
    const outcome = await run(page, action, { path: '/user/data/packages/running-race.lgp', conflict_policy: 'fail' });
    assert.equal(outcome.status, 'AMBIGUOUS', JSON.stringify(outcome));
    assert.equal(outcome.cleanup_complete, true);
    assert.equal(page.storage.size, 0);
    assert.equal(outcome.trace.some(item => item.event === 'save_requested'), false);
  }
});

test('a sent Save refusal survives cleanup timeout, inspect and restore without another write', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) for (const lostResponse of [false,true]) {
    const page = linkPage(), click = page.click.bind(page);
    let responses = 0;
    const engine = runtime(page, { execute: async code => {
      const result = await page.execute(code);
      if (++responses === 2 && lostResponse) throw new Error('Save response lost after cleanup timeout');
      return result;
    } });
    let writes = 0;
    page.click = async item => {
      if (item.symbol !== 'file_dialog.confirm') return click(item);
      writes++;
      page.error = 'Сценарий содержит 1 заблокированных узлов';
    };
    page.keyboard.press = async () => {};
    const params = { path: '/user/data/packages/refused-running.lgp', conflict_policy: 'fail' };
    const refused = await engine.run(action, params, { operationId: 'refused-save' });
    assert.equal(refused.status, 'AMBIGUOUS', JSON.stringify(refused));
    if (lostResponse) assert.equal(refused.error.code, 'BROWSER_CALL_UNCERTAIN');
    else {
      assert.equal(refused.error.message, page.error);
      assert.equal(refused.output.cleanup_error.code, 'CLEANUP_FAILED');
    }
    assert.notEqual(refused.cleanup_complete, true);
    const inspected = await engine.inspect({ operationId: 'refused-save' });
    assert.ok(inspected.output.recovery_options.includes('restore_control'));
    assert.equal(inspected.output.outcome.error.message, page.error);
    assert.equal(inspected.output.outcome.output.cleanup_error.code, 'CLEANUP_FAILED');
    assert.equal(compactActionResult(inspected).output.outcome.error.message, page.error);
    const repeated = await engine.run(action, params, { operationId: 'refused-save' });
    assert.equal(compactActionResult(repeated).output.cleanup_error.code, 'CLEANUP_FAILED');
    page.keyboard.press = async () => { page.error = null; page.dialog = null; page.menu = false; };
    await engine.recover('refused-save', { strategy: 'restore_control', recoveryOperationId: 'restore-refused-save' });
    assert.equal(writes, 1);
    assert.equal(page.storage.size, 0);
    const restored = await engine.inspect({ operationId: 'refused-save' });
    assert.equal(restored.output.outcome.error.message, 'Сценарий содержит 1 заблокированных узлов');
    assert.notEqual(restored.output.outcome.status, 'SUCCEEDED');
  }
});

test('Save deadline bounds a stalled dialog read in the MCP sandbox', async () => {
  const page = linkPage(), waits = [];
  page.locator = () => ({ count: () => new Promise(() => {}) });
  page.waitForTimeout = async ms => { waits.push(ms); };
  const code = makeCapabilityCode(actions.get('package.save_checkpoint'), selectors, {
    path: '/user/data/packages/stalled.lgp', conflict_policy: 'fail',
  }, { mode: 'apply', expected_build: build, deadline_at: Date.now() - 1 });
  const outcome = await runInNewContext('(' + code + ')')(page);
  assert.deepEqual(waits, [1000]);
  assert.equal(outcome.output.save_deadline.last_stage, 'preflight');
  assert.equal(outcome.output.save_deadline.dialog_state, null);
  assert.equal(outcome.effect_possible, false);
  assert.equal(outcome.trace.some(entry => entry.event === 'save_requested'), false);
});

for (const [stage, gesture, picker, submits, lostResponse] of [
  ['wait_save_dialog', 'packages.save_as', false, 0, false],
  ['stage_filename', 'packages.save_as', true, 0, false],
  ['wait_save_result', 'file_dialog.confirm', true, 1, true],
]) test('Save deadline preserves the UI state and refuses blind recovery at ' + stage, async () => {
  const page = linkPage(), click = page.click.bind(page), records = [];
  const deadlineAt = page.clock + 10000;
  let replies = 0, writes = 0;
  // Playwright MCP runs the capability outside the DOM, without global timers.
  await page.execute('async () => true');
  delete page.context.setTimeout;
  delete page.context.clearTimeout;
  const engine = runtime(page, {
    onRecord: async record => records.push(record),
    execute: async code => {
      const outcome = await page.execute(code);
      if (++replies === 2 && lostResponse) throw Error('Lost Save reply');
      return outcome;
    },
  });
  page.click = async item => {
    if (item.symbol === 'file_dialog.confirm') writes++;
    if (item.symbol !== gesture) return click(item);
    if (gesture === 'packages.save_as') {
      await click(item);
      if (!picker) { page.dialog = null; page.menu = true; }
    }
  };
  if (stage === 'stage_filename') {
    const type = page.keyboard.type;
    page.keyboard.type = async value => { await type(value); page.clock = deadlineAt; };
  }
  const action = lostResponse ? 'package.save_as' : 'package.save_checkpoint';
  const expected = { last_stage: stage, dialog_state: { file_picker: picker, message: false, error: false, busy_mask: false } };
  const expired = await engine.run(action, {
    path: '/user/data/packages/deadline.lgp', conflict_policy: 'fail',
  }, { operationId: 'expired-save', deadlineAt });
  assert.equal(expired.error.code, lostResponse ? 'BROWSER_CALL_UNCERTAIN' : 'CAPABILITY_ERROR');
  if (!lostResponse) assert.deepEqual(compactActionResult(expired).output.save_deadline, expected);

  const inspected = compactActionResult(await engine.inspect({ operationId: 'expired-save' })).output;
  assert.deepEqual(inspected.outcome.output.save_deadline, expected);
  assert.deepEqual(records.findLast(row => row.outcome?.output.save_deadline).outcome.output.save_deadline, expected);
  assert.equal(inspected.state, 'pending');
  assert.equal(inspected.cleanup_confirmed, false);
  assert.deepEqual(inspected.recovery_options, []);
  assert.ok(inspected.next_steps.every(step => step.tool !== 'dock_operation_recover'));
  await assert.rejects(engine.recover('expired-save', {
    strategy: 'restore_control', recoveryOperationId: 'restore-expired-save',
  }), /Save deadline/);
  assert.equal(writes, submits);
  assert.equal(page.storage.size, 0);
  assert.equal(page.events.includes('Escape'), false);
  if (submits) {
    page.dialog = null;
    assert.equal((await engine.inspect({ operationId: 'expired-save' })).output.state, 'pending');
    assert.equal(writes, 1);
  }
});

for (const loseReply of [false, true]) test('inspection releases an unsent Save only on its original quiet workflow, lost reply=' + loseReply, async () => {
  const page = linkPage(), type = page.keyboard.type, click = page.click.bind(page), records = [];
  const deadlineAt = page.clock + 10000;
  let submissions = 0, calls = 0;
  const engine = runtime(page, {
    onRecord: async record => records.push(record),
    execute: async code => {
      const outcome = await page.execute(code);
      if (++calls === 2 && loseReply) throw Error('Lost Save reply');
      return outcome;
    },
  });
  page.click = async item => {
    if (item.symbol === 'file_dialog.confirm') submissions++;
    return click(item);
  };
  page.keyboard.type = async value => { await type(value); page.clock = deadlineAt; };
  const action = 'package.save_checkpoint', operationId = 'unsent-save';
  const parameters = { path: '/user/data/packages/unsent.lgp', conflict_policy: 'fail' };
  const stopped = await engine.run(action, parameters, { operationId, deadlineAt });
  if (!loseReply) assert.equal(stopped.effect_possible, false);
  assert.equal((await engine.inspect({ operationId })).output.state, 'pending');
  assert.equal(submissions, 0);

  page.dialog = null;
  const elements = page.elements.bind(page);
  const foreignDialog = page.element('foreign-dialog', { attributes: { role: 'dialog' } });
  page.elements = () => [...elements(), foreignDialog];
  assert.equal((await engine.inspect({ operationId })).output.state, 'pending');
  page.elements = elements;
  page.addNode('Another node', 200, 200);
  assert.equal((await engine.inspect({ operationId })).output.state, 'pending');
  page.nodes.pop();
  assert.equal((await engine.observe()).status, 'SUCCEEDED');
  const inspected = (await engine.inspect({ operationId })).output;
  assert.equal(inspected.state, 'resolved');
  assert.equal(inspected.cleanup_confirmed, true);
  assert.equal(inspected.outcome.status, 'NOT_APPLIED');
  assert.equal(inspected.outcome.effect_possible, false);
  assert.equal(inspected.outcome.output.save_deadline.last_stage, 'stage_filename');
  assert.equal(inspected.outcome.output.save_deadline.dialog_state.file_picker, true);
  assert.equal(records.findLast(row => row.operation_id === operationId).outcome.status, 'NOT_APPLIED');
  assert.equal(page.events.includes('Escape'), false);
  assert.equal(submissions, 0);

  page.keyboard.type = type;
  const saved = await engine.run(action, parameters, { operationId: 'new-save' });
  assert.equal(saved.operation_id, 'new-save');
  assert.equal(saved.status, 'SUCCEEDED');
  assert.ok(page.storage.has(parameters.path));
  assert.equal(submissions, 1);
});

test('both saves refuse topology drift during layout before writing the package', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) {
    const page = await arrangePage(); page.changeTopology = true;
    const result = await run(page, action, { path: '/user/data/packages/drift-layout.lgp', conflict_policy: 'fail' });
    assert.equal(result.status, 'AMBIGUOUS', JSON.stringify(result));
    assert.match(result.error.message, /Package changed after save preflight/);
    assert.equal(page.storage.size, 0);
    assert.equal(result.trace.some(item => item.event === 'save_requested'), false);
  }
});

test('both saves check the original topology after staging the dialog, beyond the layout repaint', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) {
    const page = await arrangePage(), links = [...page.edges], click = page.click.bind(page);
    page.click = async item => {
      await click(item);
      if (item.symbol === 'workflow.arrange') page.edges = [];
      if (item.symbol === 'packages.menu') page.edges = [...links];
    };
    const path = '/user/data/packages/layout-repaint.lgp';
    const result = await run(page, action, { path, conflict_policy: 'fail' });
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.deepEqual(page.storage.get(path).edges, links);
    assert.equal(page.arrangements, 1);
  }
});

test('layout is skipped near the original deadline while ordinary saving still completes', async () => {
  const page = await arrangePage(), deadline = page.clock + 2500;
  const result = await run(page, 'package.save_checkpoint', { path: '/user/data/packages/deadline.lgp', conflict_policy: 'fail' }, { deadline_at: deadline });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.trace.find(item => item.event === 'package_arrangement').reason, 'save_deadline_near');
  assert.equal(page.arrangements, 0);
  assert.ok(page.clock < deadline);
});

test('the runtime supplies its existing session binding to the private Save step', async () => {
  const page = await arrangePage();
  const engine = runtime(page, { getStorageBinding: () => page.storageBinding });
  const result = await engine.run('package.save_checkpoint', { path: '/user/data/packages/runtime-arrange.lgp', conflict_policy: 'fail' }, { operationId: 'runtime-arrange' });
  assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
  assert.equal(result.trace.find(item => item.event === 'package_arrangement').status, 'attempted');
  assert.equal(page.arrangements, 1);
});

// 6б (owner decision 15.12, A12): layout only at the draft's FIRST Save, and only
// if no node of this draft was given an explicit target.position.
test('6б: the first Save of a draft without explicit positions arranges it', async () => {
  const page = await arrangePage();
  const outcome = await run(page, 'package.save_checkpoint', { path: '/user/data/packages/first.lgp', conflict_policy: 'fail' }, { arrangement_positioned: false });
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
  assert.equal(page.arrangements, 1);
  assert.equal(outcome.trace.find(item => item.event === 'package_arrangement').status, 'attempted');
});

test('6б: the first Save of a draft with an explicit node position keeps its layout', async () => {
  for (const action of ['package.save_checkpoint','package.save_as']) {
    const page = await arrangePage(), path = '/user/data/packages/positioned.lgp';
    page.nodes[0].x = 2400; page.nodes[0].y = 1700;
    const outcome = await run(page, action, { path, conflict_policy: 'fail' }, { arrangement_positioned: true });
    assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome));
    assert.equal(page.arrangements, 0);
    assert.equal(outcome.trace.find(item => item.event === 'package_arrangement').reason, 'explicit_positions');
    assert.deepEqual([page.storage.get(path).nodes[0].x, page.storage.get(path).nodes[0].y], [2400, 1700]);
  }
});

test('6б: a later Save of the same draft keeps its layout', async () => {
  const page = await arrangePage();
  const first = await run(page, 'package.save_checkpoint', { path: '/user/data/packages/twice.lgp', conflict_policy: 'fail' });
  assert.equal(first.status, 'SUCCEEDED', JSON.stringify(first));
  page.nodes[0].x = 2400; page.nodes[0].y = 1700;
  const second = await run(page, 'package.save_checkpoint', { path: '/user/data/packages/twice-2.lgp', conflict_policy: 'fail' });
  assert.equal(second.status, 'SUCCEEDED', JSON.stringify(second));
  assert.equal(page.arrangements, 1);
  assert.equal(second.trace.find(item => item.event === 'package_arrangement').reason, 'saved_before');
  assert.deepEqual([page.storage.get('/user/data/packages/twice-2.lgp').nodes[0].x, page.storage.get('/user/data/packages/twice-2.lgp').nodes[0].y], [2400, 1700]);
});

test('a draft the product saves by itself keeps its layout, and the first Save the agent makes arranges it', async () => {
  for (const anotherPackage of [false, true]) {
    const page = await arrangePage(), path = '/user/data/packages/Отчёт черновик.lgp';
    const engine = runtime(page, { getStorageBinding: () => page.storageBinding });
    const save = (operationId, to) => engine.run('package.save_checkpoint', { path: to, conflict_policy: 'fail' }, { operationId });
    const reason = outcome => outcome.trace.find(item => item.event === 'package_arrangement')?.reason;
    const own = await save('autosave:1', path);
    assert.equal(own.status, 'SUCCEEDED', JSON.stringify(own));
    assert.equal(page.arrangements, 0);
    assert.equal(reason(own), 'autosave');
    if (anotherPackage) {
      engine.notePackageChange();
      assert.equal(reason(await save('opened', '/user/data/packages/opened.lgp')), 'saved_before');
      assert.equal(page.arrangements, 0);
      continue;
    }
    const result = await save('result', '/user/data/packages/result.lgp');
    assert.equal(result.status, 'SUCCEEDED', JSON.stringify(result));
    assert.equal(page.arrangements, 1);
    assert.equal(reason(await save('again', '/user/data/packages/again.lgp')), 'saved_before');
  }
});

test('6б: a node apply with an explicit position keeps the draft unarranged until the package changes', async () => {
  const page = await arrangePage();
  const engine = runtime(page, { getStorageBinding: () => page.storageBinding,
    nodeApplyHandlers: new Map([['imports.text', { revision: 'fixture', modes: ['delimited'], validate() {}, configure() {} }]]) });
  engine.startNodeApply({ operation_id: 'far', contract_revision: '1.0.0', document_id: 'own-document',
    workflow_ref: { workflow_id: 'wf', tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', prefix: 'MF;TF-1', navigation_path: [{ tid: 'path', label: 'Scenario' }] },
    target: { kind: 'new', type: 'imports.text', position: { x: 2400, y: 1700 } }, inputs: [], mode: 'delimited', parameters: {}, mappings: [], finish: 'done',
    read: { ports: [], sample_rows: 0, require_exact_numbers: false }, budgets: { configure_ms: 1000, execute_ms: 1000, total_ms: 1000 } });
  await engine.waitNodeApply('far');
  const kept = await engine.run('package.save_checkpoint', { path: '/user/data/packages/far.lgp', conflict_policy: 'fail' }, { operationId: 'far-save' });
  assert.equal(kept.status, 'SUCCEEDED', JSON.stringify(kept));
  assert.equal(kept.trace.find(item => item.event === 'package_arrangement').reason, 'explicit_positions');
  assert.equal(page.arrangements, 0);
  engine.notePackageChange();
  page.packagePath = null;
  const fresh = await engine.run('package.save_checkpoint', { path: '/user/data/packages/fresh.lgp', conflict_policy: 'fail' }, { operationId: 'fresh-save' });
  assert.equal(fresh.trace.find(item => item.event === 'package_arrangement').status, 'attempted');
  assert.equal(page.arrangements, 1);
});

test('node capability creates, types the rename and verifies actual snapped geometry with a workflow-bound ref', async () => {
  const page = new Page();
  const outcome = await run(page, 'node.add', nodeParameters);
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.deepEqual(outcome.output.node_ref, page.ref('Источник'));
  validateActionParameters(actions.get('node.add').output_schema, outcome.output);
  assert.equal(page.drops, 1); assert.ok(page.events.includes('keyboard_type'));
  assert.equal(page.nodes.length, 1); assert.equal(page.editor, null);
});

test('drag failure releases mouse and preserves an ambiguous effect outcome', async () => {
  const page = new Page(); page.failDrag = true;
  const outcome = await run(page, 'node.add', nodeParameters);
  assert.equal(outcome.status, 'AMBIGUOUS'); assert.equal(page.down, false); assert.equal(page.upCalls, 1);
});

test('misplaced node is ambiguous instead of reporting a verified position', async () => {
  const page = new Page(); page.onDrop = item => item.addNode('Источник', 180, 104);
  const outcome = await run(page, 'node.add', nodeParameters);
  assert.equal(outcome.status, 'AMBIGUOUS'); assert.match(outcome.error.message, /position differs/);
});

test('Input_Add creates exactly the requested link, returns a valid output and restores viewport', async () => {
  const page = linkPage();
  const targetBox = page.elements().find(item => item.node === 'Приёмник' && item.port === 'Input_Add').box;
  const outcome = await run(page, 'link.create', linkParameters(page));
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(outcome.output.target_port_tid, page.prefix + ';Graph;Приёмник;Input_Data-1');
  assert.equal(outcome.output.link_ref.tid, page.prefix + ';Graph;Источник|Output_Data-0|Приёмник|Input_Data-1');
  validateActionParameters(actions.get('link.create').output_schema, outcome.output);
  assert.deepEqual(page.graph, { scrollLeft: 12, scrollTop: 15 }); assert.equal(page.drops, 1);
  assert.deepEqual(page.point, { x: targetBox.x + targetBox.width / 2, y: targetBox.y + targetBox.height / 2 });
  assert.deepEqual(outcome.trace.find(item => item.event === 'port_drag_attempt').correction, { x: 0, y: 0 });
});

test('one partially created Input_Add port prevents every subsequent drag attempt', async () => {
  const page = linkPage(); page.onDrop = item => item.nodes[1].ports.push('Input_Data-1');
  const outcome = await run(page, 'link.create', linkParameters(page));
  assert.equal(outcome.status, 'AMBIGUOUS'); assert.equal(page.drops, 1);
  const snapshots = outcome.trace.filter(item => item.event === 'link_observation');
  assert.deepEqual(snapshots.map(item => [item.stage, item.attempt]), [['initial', 0], ['before_drag', 1], ['after_drag', 1]]);
  const before = snapshots[1], after = snapshots[2];
  const newPort = page.prefix + ';Graph;Приёмник;Input_Data-1';
  assert.deepEqual(before.current, before.baseline);
  assert.deepEqual(after.baseline, before.current);
  assert.deepEqual(after.current.ports, [...before.current.ports, newPort].sort());
  assert.deepEqual(after.current.links, []);
  assert.deepEqual(after.delta, { added_ports: [newPort], removed_ports: [], added_links: [], removed_links: [] });
  assert.equal(outcome.trace.filter(item => item.event === 'port_drag_attempt').length, 1);
});

test('retry starts only after two unchanged snapshots and uses a bounded offset after the exact center', async () => {
  const page = linkPage();
  const targetBox = page.elements().find(item => item.node === 'Приёмник' && item.port === 'Input_Add').box;
  let firstPoint;
  page.onDrop = item => { firstPoint = { ...item.point }; item.onDrop = null; };
  const outcome = await run(page, 'link.create', linkParameters(page));
  assert.equal(outcome.status, 'SUCCEEDED'); assert.equal(page.drops, 2);
  assert.deepEqual(firstPoint, { x: targetBox.x + targetBox.width / 2, y: targetBox.y + targetBox.height / 2 });
  const attempts = outcome.trace.filter(item => item.event === 'port_drag_attempt');
  assert.deepEqual(attempts.map(item => item.correction), [{ x: 0, y: 0 }, { x: -1, y: 0 }]);
  const observations = outcome.trace.filter(item => item.event === 'link_observation');
  assert.deepEqual(observations.map(item => [item.stage, item.attempt]), [
    ['initial', 0], ['before_drag', 1], ['after_drag', 1], ['settled_after_drag', 1], ['before_drag', 2], ['after_drag', 2],
  ]);
  for (const observation of observations.slice(0, -1)) {
    assert.deepEqual(observation.current, observation.baseline);
    assert.deepEqual(observation.delta, { added_ports: [], removed_ports: [], added_links: [], removed_links: [] });
  }
  const settled = observations.find(item => item.stage === 'settled_after_drag');
  const afterFirst = observations.find(item => item.stage === 'after_drag');
  assert.ok(settled.at_ms - afterFirst.at_ms >= 150);
  assert.ok(outcome.trace.indexOf(settled) < outcome.trace.indexOf(attempts[1]));
  assert.equal(observations.at(-1).delta.added_ports.length, 1);
  assert.equal(observations.at(-1).delta.added_links.length, 1);
});

test('Input_Add never accepts a link from an unexpected source or an additional link', async () => {
  for (const wrongSource of [true, false]) {
    const page = linkPage();
    page.onDrop = item => {
      item.nodes[1].ports.push('Input_Data-1');
      item.edges.push(`Источник|Output_Data-${wrongSource ? 1 : 0}|Приёмник|Input_Data-1`);
      if (!wrongSource) item.edges.push('Источник|Output_Data-0|Приёмник|Input_Data-0');
    };
    assert.equal((await run(page, 'link.create', linkParameters(page))).status, 'AMBIGUOUS');
    assert.equal(page.drops, 1);
  }
});

test('existing standard link reconciles with zero drag and a schema-valid output', async () => {
  const page = linkPage(); page.edges.push('Источник|Output_Data-0|Приёмник|Input_Data-0');
  const outcome = await run(page, 'link.create', linkParameters(page, 'data'));
  assert.equal(outcome.status, 'SUCCEEDED'); assert.equal(outcome.output.reconciled, true); assert.equal(page.drops, 0);
  validateActionParameters(actions.get('link.create').output_schema, outcome.output);
});

test('node reference from another selected workflow is rejected before mouse interaction', async () => {
  const page = linkPage(), parameters = linkParameters(page);
  parameters.source_node.workflow_ref.prefix = 'MF;TF-9';
  const outcome = await run(page, 'link.create', parameters);
  assert.equal(outcome.status, 'FAILED'); assert.equal(page.drops, 0); assert.equal(page.upCalls, 0);
});

test('link selectors preserve semicolons only in the exact observed graph node names', async () => {
  const page = linkPage();
  page.nodes[0].label = 'Кросс-таблица_(Region;_Category;_Amount)';
  page.nodes[1].label = 'Приёмник;(Count;Value)';
  const parameters = { ...linkParameters(page), source_node: page.ref(page.nodes[0].label), target_node: page.ref(page.nodes[1].label) };
  const outcome = await run(page, 'link.create', parameters);
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(outcome.output.link_ref.tid, `${page.prefix};Graph;${page.nodes[0].label}|Output_Data-0|${page.nodes[1].label}|Input_Data-1`);
  assert.equal(page.drops, 1);
});

test('graph selectors refuse unobserved names, port suffix injection and unsafe observed labels before effect', async () => {
  for (const label of ['Чужой;узел', 'Источник;Output_Data-0', 'Чужой|узел', 'Источник;"selector']) {
    const page = linkPage(), parameters = linkParameters(page);
    if (label.includes('"')) page.nodes[0].label = label;
    parameters.source_node.node_label = label;
    const outcome = await run(page, 'link.create', parameters);
    assert.equal(outcome.status, 'FAILED'); assert.equal(outcome.effect_possible, false);
    assert.equal(page.drops, 0);
  }
});

test('save succeeds after close/reopen with exact cached package path and the same graph, regardless of workflow caption', async () => {
  const page = linkPage();
  const outcome = await run(page, 'package.save_as', { path: '/user/data/packages/proof.lgp', conflict_policy: 'fail' });
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(outcome.output.package_ref.active_identity, '/user/data/packages/proof.lgp');
  assert.deepEqual(page.events.filter(value => value.startsWith('package_')), ['package_closed', 'package_reopened']);
  validateActionParameters(actions.get('package.save_as').output_schema, outcome.output);
});

test('save rejects a reopened graph mismatch and a different directory with the same basename', async () => {
  for (const change of [page => page.nodes.pop(), page => page.nodes[0].ports.push('Output_Data-2'), page => { page.packagePath = '/user/other/proof.lgp'; }]) {
    const page = linkPage(); page.onReopen = change;
    const outcome = await run(page, 'package.save_as', { path: '/user/data/packages/proof.lgp', conflict_policy: 'fail' });
    assert.equal(outcome.status, 'AMBIGUOUS'); assert.match(outcome.output.reason, /path or graph differs/);
  }
});

test('conflict fail leaves existing file untouched and closes the transient dialog', async () => {
  const page = linkPage(), path = '/user/data/packages/proof.lgp';
  page.storage.set(path, { nodes: [], edges: [] });
  const outcome = await run(page, 'package.save_as', { path, conflict_policy: 'fail' });
  assert.equal(outcome.status, 'NOT_APPLIED'); assert.deepEqual(page.storage.get(path).nodes, []);
  assert.equal(page.dialog, null); assert.equal(page.conflict, false);
});

test('runtime records a checkpoint before mutation and deduplicates the same operation id', async () => {
  const page = new Page(), records = [];
  const engine = runtime(page, { onRecord: async record => { records.push(record); if (record.phase === 'prepared') assert.equal(page.drops, 0); } });
  const first = await engine.run('node.add', nodeParameters, { operationId: 'create-source' });
  assert.equal(first.status, 'SUCCEEDED'); assert.equal(first.operation_id, 'create-source');
  const again = await engine.run('node.add', nodeParameters, { operationId: 'create-source' });
  assert.deepEqual(again, first); assert.equal(page.drops, 1);
  assert.doesNotThrow(() => engine.assertPreparationAllowed());
  assert.deepEqual(records.map(value => value.phase), ['prepared', 'completed']);
  await assert.rejects(engine.run('node.add', { ...nodeParameters, expected_label: 'Другой' }, { operationId: 'create-source' }), /different parameters/);
});

test('missing pre-mutation evidence persistence prevents browser mutation', async () => {
  const page = new Page();
  const engine = runtime(page, { onRecord: async () => { throw new Error('Evidence disk full'); } });
  await assert.rejects(engine.run('node.add', nodeParameters), /Evidence disk full/);
  assert.equal(page.drops, 0);
});

test('partial Input_Add outcome remains guarded across repeated model calls', async () => {
  const page = linkPage(); page.onDrop = item => item.nodes[1].ports.push('Input_Data-1');
  const engine = runtime(page), parameters = linkParameters(page);
  assert.equal((await engine.run('link.create', parameters)).status, 'AMBIGUOUS');
  assert.equal((await engine.run('link.create', parameters)).status, 'AMBIGUOUS');
  assert.equal(page.drops, 1);
});

test('lost mutation response retains operation identity and retrieves the completed receipt before permitting another action', async () => {
  const page = new Page(); let calls = 0;
  const engine = runtime(page, { execute: async code => {
    const result = await page.execute(code);
    if (++calls === 2) throw new Error('Connection lost after the node was added');
    return result;
  } });
  const outcome = await engine.run('node.add', nodeParameters, { operationId: 'lost-node' });
  assert.equal(outcome.status, 'AMBIGUOUS'); assert.equal(page.nodes.length, 1);
  assert.throws(() => engine.assertPreparationAllowed(), /preparation cannot run/);
  const reconciled = await engine.run('node.add', nodeParameters, { operationId: 'lost-node' });
  assert.equal(reconciled.operation_id, 'lost-node');
  assert.equal(reconciled.status, 'SUCCEEDED'); assert.equal(reconciled.cleanup_complete, true);
  assert.equal(page.drops, 1);
  assert.doesNotThrow(() => engine.assertPreparationAllowed());
  const observed = await engine.observe();
  assert.equal(observed.status, 'SUCCEEDED'); assert.equal(observed.output.nodes.length, 1); assert.equal(observed.output.loginom_build, build);
  assert.equal(observed.output.package_identity.path, null);
});

test('caller cancellation after mutation starts does not release a still-running browser call', async () => {
  const page = new Page(), controller = new AbortController(); let calls = 0;
  const engine = runtime(page, { execute: async (code, options) => {
    if (++calls === 2) { controller.abort(); assert.equal(options.signal, undefined); }
    return page.execute(code);
  } });
  const outcome = await engine.run('node.add', nodeParameters, { signal: controller.signal });
  assert.equal(outcome.status, 'SUCCEEDED'); assert.equal(page.down, false);
});

test('invalid parameters and incompatible Loginom build make zero mutations', async () => {
  const page = new Page(); let calls = 0;
  const engine = runtime(page, { execute: code => { calls++; return page.execute(code); } });
  await assert.rejects(engine.run('node.add', { ...nodeParameters, extra: true }), /unknown field/); assert.equal(calls, 0);
  const wrongBuild = runtime(page, { targetBuild: 'other-build' });
  const outcome = await wrongBuild.run('node.add', nodeParameters);
  assert.equal(outcome.status, 'FAILED'); assert.match(outcome.error.message, /build differs/); assert.equal(page.drops, 0);
});


test('post-mutation evidence write failure returns a typed ambiguous outcome and keeps the guard', async () => {
  const page = new Page(); let records = 0;
  const engine = runtime(page, { onRecord: async () => { if (++records > 1) throw new Error('Evidence disk full'); } });
  const outcome = await engine.run('node.add', nodeParameters);
  assert.equal(outcome.status, 'AMBIGUOUS'); assert.equal(outcome.error.code, 'EVIDENCE_WRITE_FAILED');
  assert.equal((await engine.run('node.add', nodeParameters)).status, 'AMBIGUOUS'); assert.equal(page.drops, 1);
});


test('node geometry uses cntDiagram origin before grid snapping, including the live 220 to 216/208 case', async () => {
  const page = new Page(); page.diagramOffset = { x: 1, y: 9 };
  const parameters = { ...nodeParameters, target_position: { x: 220, y: 220 } };
  const outcome = await run(page, 'node.add', parameters);
  assert.equal(outcome.status, 'SUCCEEDED');
  assert.equal(page.nodes[0].x, 216); assert.equal(page.nodes[0].y, 208);
  const postcondition = outcome.trace.find(item => item.event === 'postcondition_verified');
  assert.deepEqual(postcondition.position.expected_svg, { x: 216, y: 208 });
});

test('node geometry compares SVG coordinates after applying graph scroll and zoom', async () => {
  const page = new Page(); page.diagramOffset = { x: 1, y: 9 }; page.viewScale = 2;
  page.graph = { scrollLeft: 24, scrollTop: 40 };
  const parameters = { ...nodeParameters, target_position: { x: 220, y: 220 } };
  const outcome = await run(page, 'node.add', parameters);
  assert.equal(outcome.status, 'SUCCEEDED');
  const postcondition = outcome.trace.find(item => item.event === 'postcondition_verified');
  assert.deepEqual(postcondition.position.logical, { x: 120, y: 128 });
  assert.deepEqual(postcondition.position.expected_svg, { x: 240, y: 256 });
});

test('geometry shifted by a whole grid cell is rejected despite otherwise valid node creation', async () => {
  const page = new Page(); page.onDrop = item => item.addNode('Источник', 112, 104);
  const outcome = await run(page, 'node.add', nodeParameters);
  assert.equal(outcome.status, 'AMBIGUOUS'); assert.match(outcome.error.message, /expected SVG grid position/);
});


function renumberingPage() {
  const page = linkPage();
  page.nodes[1].ports = ['Input_Add', 'Input_Data-0', 'Input_Data-2', 'Input_Data-10'];
  page.edges = ['Источник|Output_Data-0|Приёмник|Input_Data-10'];
  page.onReopen = item => {
    item.nodes[1].ports = ['Input_Add', 'Input_Data-0', 'Input_Data-1', 'Input_Data-2'];
    item.edges = ['Источник|Output_Data-0|Приёмник|Input_Data-2'];
  };
  return page;
}

test('save graph fingerprint preserves port ordinal across numeric reindex, with numeric sorting', async () => {
  const page = renumberingPage();
  const result = await run(page, 'package.save_as', { path: '/user/data/packages/reindexed.lgp', conflict_policy: 'fail' });
  assert.equal(result.status, 'SUCCEEDED');
  assert.equal(result.output.package_ref.active_identity, '/user/data/packages/reindexed.lgp');
  const observed = await runtime(page).observe();
  assert.equal(observed.output.package_identity.path, '/user/data/packages/reindexed.lgp');
});
for(const action of ['package.save_checkpoint','package.save_as']){
  test(action+' preserves a linked ordinary scenario variable input',async()=>{
    const page=linkPage();
    page.addNode('Переменные_сценария',0,0,['Output_Var-4']);
    page.nodes[1].ports.push('Input_Var-1');
    page.edges=['Источник|Output_Data-0|Приёмник|Input_Data-0',
      'Переменные_сценария|Output_Var-4|Приёмник|Input_Var-1'];
    const result=await run(page,action,{path:'/user/data/packages/variables.lgp',conflict_policy:'fail'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.ok(page.storage.has('/user/data/packages/variables.lgp'));
  });
  test(action+' keeps an unlinked builtin outside the legacy graph fingerprint',async()=>{
    const page=linkPage();
    page.addNode('Переменные_сценария',0,0,['Output_Var-4']);
    const result=await run(page,action,{path:'/user/data/packages/plain.lgp',conflict_policy:'fail'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    if(action==='package.save_as'){
      const reopened=result.trace.find(t=>t.event==='reopened_package_observed');
      assert.ok(reopened);assert.equal(reopened.graph.nodes.includes('Переменные_сценария'),false);
    }
  });
}
test('saved variable links still reject a changed input ordinal after reopen',async()=>{
  const page=linkPage();
  page.addNode('Переменные_сценария',0,0,['Output_Var-4']);
  page.nodes[1].ports.push('Input_Var-1','Input_Var-2');
  page.edges=['Переменные_сценария|Output_Var-4|Приёмник|Input_Var-1'];
  page.onReopen=item=>{item.edges[0]='Переменные_сценария|Output_Var-4|Приёмник|Input_Var-2';};
  const result=await run(page,'package.save_as',{path:'/user/data/packages/changed-variable.lgp',conflict_policy:'fail'});
  assert.equal(result.status,'AMBIGUOUS');assert.equal(result.output.graph_matches,false);
});

// A binding that failed leaves the node's control variable input drawn without a link. Loginom drops it on reopen.
const reopenedWithout=async(port,link)=>{
  const page=linkPage();
  page.nodes[1].ports.push(port);
  if(link){page.addNode('Переменные_сценария',0,0,['Output_Var-4']);page.edges=['Переменные_сценария|Output_Var-4|Приёмник|'+port];}
  page.onReopen=item=>{item.nodes[1].ports=item.nodes[1].ports.filter(value=>value!==port);if(link)item.edges=[];};
  return run(page,'package.save_as',{path:'/user/data/packages/lost-input.lgp',conflict_policy:'fail'});
};
test('a saved package is accepted when only an idle control variable input is gone after reopen',async()=>{
  const outcome=await reopenedWithout('Input_ControlVar');
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));assert.equal(outcome.output.reopened,true);
});
for(const [name,port,link] of [['a linked control variable input','Input_ControlVar',true],['another input','Input_Data-7',false]])
test('a reopened package that lost '+name+' is still refused',async()=>{
  const outcome=await reopenedWithout(port,link);
  assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));assert.equal(outcome.output.graph_matches,false);
});

// D49: «Переменные в таблицу» draws its caption from its settings. After reopen,
// before it runs, Loginom shows the default caption of the same native node.
function shownCaption(caption){return caption.replace(/\s/g,'_');}
function bindCaptions(page,captions){
 const diagram=page.model.FDiagram,nodes=[];
 diagram.FNodes??={FCollection:[]};
 for(const [guid,caption] of captions){
  const node={FGuid:guid,FIconCls:'variables',FCell:{caption:()=>node.FLabel.FRawValue}};
  node.FLabel={FRawValue:caption,parent:node,FCell:{parent:node.FCell}};
  page.addNode(shownCaption(caption),256,256+nodes.length*96,['Input_Var-0','Output_Data-0']);
  diagram.FNodes.FCollection.push(node);nodes.push(node);
 }
 diagram.FmxGraph.view.getState=cell=>({shape:{node:diagram.FmxGraph.container.children
  .find(element=>element.tid===page.prefix+';Graph;'+shownCaption(cell.caption()))}});
 // The same native nodes, ports and links show the next captions.
 return next=>{
  const labels=new Map(nodes.map((node,index)=>[shownCaption(node.FLabel.FRawValue),shownCaption(next[index]??node.FLabel.FRawValue)]));
  nodes.forEach((node,index)=>{if(next[index])node.FLabel.FRawValue=next[index];});
  for(const entry of page.nodes)entry.label=labels.get(entry.label)??entry.label;
  page.edges=page.edges.map(edge=>edge.split('|').map((part,index)=>index%2?part:labels.get(part)??part).join('|'));
 };
}

for(const action of ['package.save_checkpoint','package.save_as'])
test(action+' accepts the default caption of the same reopened native node (D49)',async()=>{
 const page=await restSavePage([false]),before='В столбцы: limit (+5)',after='Переменные в таблицу';
 const showCaptions=bindCaptions(page,[['variables-node',before]]);
 page.edges.push(shownCaption(before)+'|Output_Data-0|Приёмник|Input_Data-0');
 const reopen=page.onReopen;
 page.onReopen=()=>{reopen();showCaptions([after]);};
 const outcome=await run(page,action,{path:'/user/data/packages/captions.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
 assert.equal(page.saveWrites,1);assert.equal(outcome.output.reopened,true);
 const key=caption=>'@variables-node:'+encodeURIComponent(caption);
 assert.deepEqual(outcome.trace.find(e=>e.event==='reopened_node_captions_changed')?.captions,[[key(before),key(after)]]);
 assert.equal(outcome.trace.find(e=>e.event==='save_continuations_observed')?.continuations[0]?.workflow_ref.workflow_id,'workflow');
 validateActionParameters(actions.get(action).output_schema,outcome.output);
});

for(const [change,name] of [['link','an added link'],['type','a changed node type'],['swap','swapped captions']])
test('reopened caption tolerance still refuses '+name+' (D49)',async()=>{
 const page=await restSavePage([false]),first='В столбцы: first',second='В столбцы: second';
 const showCaptions=bindCaptions(page,[['first-node',first],['second-node',second]]);
 page.edges.push(shownCaption(first)+'|Output_Data-0|Приёмник|Input_Data-0');
 const reopen=page.onReopen,native=page.model.FDiagram.FNodes.FCollection;
 page.onReopen=()=>{
  reopen();
  // A swap keeps GUIDs, ports and links, but an issued caption now names another node.
  showCaptions(change==='swap'?[second,first]:['Переменные в таблицу']);
  if(change==='link')page.edges.push(shownCaption(second)+'|Output_Data-0|Приёмник|Input_Data-0');
  if(change==='type')native.at(-1).FIconCls='other';
 };
 const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/captions.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
 assert.equal(outcome.trace.some(e=>e.event==='reopened_node_captions_changed'),false);
 assert.equal(page.saveWrites,1);
});

// D49b: the file stores the default caption the reopened node shows (D49). Its saved
// graph and version are confirmed; any other saved name is still a rename.
for(const saved of ['Переменные в таблицу','Другое имя'])
test('a Save that accepted a reopened default caption compares its file with that caption (D49b): '+saved,async()=>{
 const moduleId='27cb94a9-f6e9-35ff-80b7-bc7d01ba6aa7',node='4527f5b0-c77f-4fcc-91be-fccae0406581';
 const before='В столбцы: limit (+5)',after='Переменные в таблицу',renamed=saved!==after;
 const page=await restSavePage([false]),binding={...page.storageBinding,loginom_build:build};
 const showCaptions=bindCaptions(page,[[node,before]]);
 page.edges.push(shownCaption(before)+'|Output_Data-0|Приёмник|Input_Data-0');
 const reopen=page.onReopen;
 page.onReopen=()=>{reopen();showCaptions([after]);};
 const graph={workflowPath:[moduleId],nodes:[{id:node,label:before,sorting:false}],links:[],modules:[{id:moduleId,name:'Unit1',
  label:'Unit1',workflow:{nodes:[{id:node,label:before}],serviceNodes:[],links:[],serviceLinks:[]}}]};
 const evaluate=page.evaluate.bind(page);
 page.evaluate=(fn,arg)=>fn.name==='readSaveGraph'?Promise.resolve(structuredClone(graph)):evaluate(fn,arg);
 const engine=runtime(page,{getStorageBinding:()=>binding,
  execute:(code,options)=>page.execute(withStorageIdentity(code,binding,options?.storageSession))});
 const outcome=await engine.run('package.save_checkpoint',{path:'/user/data/packages/captions.lgp',conflict_policy:'fail'},{operationId:'caption-save'});
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
 const archive=new ZipWriter(new Uint8ArrayWriter(),{useWebWorkers:false});
 await archive.add('Unit_0/Info.xml',new TextReader(`<Info Guid="${moduleId}" Name="Unit1"/>`));
 await archive.add('Unit_0/Unit.xml',new TextReader(`<Unit><WorkFlow><Nodes><Item Guid="${node}" DisplayName="${saved}"/></Nodes></WorkFlow></Unit>`));
 await archive.add('PackageIndex.xml',new TextReader('<PackageIndex><Units><Item BasePath="Unit_0"><Unit XMLFile="Unit_0/Unit.xml"/>'
  +'<Info XMLFile="Unit_0/Info.xml"/></Item></Units></PackageIndex>'));
 const file={fileExists:true,mtime:'2026-11-27T15:00:00.000Z',bytes:Buffer.from(await archive.close())};
 const savedGraph=engine.savedGraphBefore('caption-save');
 const {graphs,packageGraphMatch}=await readSavedPackageFacts({file,before:savedGraph});
 assert.equal(packageGraphMatch,!renamed);
 const {changes}=await compareSavedPackageGraph({graphs,before:savedGraph});
 assert.deepEqual(changes.map(change=>[change.kind,change.saved]),renamed?[['node_renamed',saved]]:[]);
 // A name the agent set itself is still checked against the saved file.
 const intended=await compareSavedPackageGraph({graphs,before:savedGraph,intendedLabels:new Map([[node,before]])});
 assert.deepEqual(intended.changes.map(change=>[change.kind,change.before,change.saved]),[['node_renamed',before,saved]]);
});

test('save fingerprint rejects changed port ordinal, direction, missing port and extra port', async () => {
  for (const mutate of [
    page => { page.edges[0] = 'Источник|Output_Data-0|Приёмник|Input_Data-0'; },
    page => { page.nodes[1].ports[2] = 'Input_Var-1'; },
    page => { page.nodes[1].ports.splice(2, 1); },
    page => { page.nodes[1].ports.push('Input_Data-9'); },
  ]) {
    const page = renumberingPage(), rename = page.onReopen;
    page.onReopen = item => { rename(item); mutate(item); };
    const result = await run(page, 'package.save_as', { path: '/user/data/packages/reindexed.lgp', conflict_policy: 'fail' });
    assert.equal(result.status, 'AMBIGUOUS');
    assert.equal(result.output.actual_path, '/user/data/packages/reindexed.lgp');
    assert.equal(result.output.path_matches, true); assert.equal(result.output.graph_matches, false);
    assert.ok(result.output.expected_graph); assert.ok(result.output.actual_graph);
    const {expected_graph,actual_graph,...receipt}=result.output;
    assert.deepEqual(compactActionResult(result).output,receipt);
  }
});

test('node and link capabilities preserve active workflow while binding relocated native graph',async()=>{
  const nodePage=new Page();nodePage.prefix='MF;TF-4';nodePage.tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-4';nodePage.graphPrefix='MF;TF-1';
  const created=await run(nodePage,'node.add',nodeParameters);
  assert.equal(created.status,'SUCCEEDED',JSON.stringify(created.error));assert.equal(created.output.node_ref.workflow_ref.prefix,'MF;TF-4');
  const page=linkPage();page.prefix='MF;TF-4';page.tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-4';page.graphPrefix='MF;TF-1';
  const linked=await run(page,'link.create',linkParameters(page));
  assert.equal(linked.status,'SUCCEEDED',JSON.stringify(linked.error));
  assert.ok(linked.output.link_ref.tid.startsWith('MF;TF-1;Graph;'));
  const prepared=await run(page,'link.create',linkParameters(page),{mode:'prepare'});
  assert.equal(prepared.checkpoint.workflow_ref.prefix,'MF;TF-4');
  assert.deepEqual(prepared.checkpoint.graph_binding,{container_tid:'MF;TF-4;ModelForm;cmpDiagram',native_prefix:'MF;TF-1;Graph;'});
});

test('ready graph binding excludes foreign namespace outside diagram and rejects multiple owned namespaces',async()=>{
  for(const mode of ['foreign','multiple','duplicate_container','hidden_container','namespace_change']) {
    const page=linkPage(),elements=page.elements.bind(page);
    page.elements=()=>{
      const all=elements(),graph=all.find(e=>e.symbol==='workflow.graph');
      const foreign=page.element('MF;TF-9;Graph;Foreign;Label;Label',{label:'Foreign'});
      if(mode==='foreign')all.push(foreign);
      if(mode==='multiple'){graph.children.push(foreign);foreign.parentElement=graph;}
      if(mode==='duplicate_container')all.push(page.element(graph.tid,{symbol:'duplicate'}));
      if(mode==='hidden_container')graph.visible=false;
      return all;
    };
    if(mode==='namespace_change')page.onDrop=item=>{item.graphPrefix='MF;TF-9';};
    const result=await run(page,'link.create',linkParameters(page));
    assert.equal(result.status,mode==='foreign'?'SUCCEEDED':mode==='namespace_change'?'AMBIGUOUS':'FAILED',mode+JSON.stringify(result.error));
    assert.equal(page.drops,['foreign','namespace_change'].includes(mode)?1:0,mode);
  }
});

test('native graph accepts decorative duplicate vertices but stops bounded scan before effects',async()=>{
  for(const mode of ['vertices','duplicate_port','oversized']) {
    const page=linkPage(),elements=page.elements.bind(page);
    let visits=0;const createWalker=page.dom.createTreeWalker;
    page.dom.createTreeWalker=root=>{const walker=createWalker(root);return {nextNode:()=>{visits++;return walker.nextNode();}};};
    page.elements=()=>{
      const all=elements(),graph=all.find(e=>e.symbol==='workflow.graph');
      const count=mode==='oversized'?6500:2;
      for(let i=0;i<count;i++){
        const item=page.element(mode==='duplicate_port'?page.prefix+';Graph;Источник;Output_Data-0':page.prefix+';Graph;Vertex');
        item.parentElement=graph;graph.children.push(item);
      }
      return all;
    };
    const result=await run(page,'link.create',linkParameters(page));
    assert.equal(result.status,mode==='vertices'?'SUCCEEDED':'FAILED',mode+JSON.stringify(result.error));
    assert.equal(page.drops,mode==='vertices'?1:0);
    if(mode==='oversized'){assert.match(result.error.message,/scan element budget/);assert.ok(visits<=6001);}
    if(mode==='duplicate_port'){
      const message=result.error.message;
      assert.ok(message.includes('Duplicate actionable graph identifiers: '+page.prefix+';Graph;Источник;Output_Data-0 x3 {'),message);
      assert.match(message,/@10,10,20x20 block\/visible\//,message);assert.ok(message.length<=1700,message);
    }
  }
});

test('save waits for the closing menu and delayed Open command without repeating save or menu clicks',async()=>{
 const page=linkPage(),click=page.click.bind(page),elements=page.elements.bind(page);let closingUntil=null,openAfter=null;const clicked=[];
 page.click=async item=>{clicked.push(item.symbol);await click(item);
  if(item.symbol==='packages.close'){page.menu=true;closingUntil=page.clock+250;}
  if(item.symbol==='packages.menu'&&page.events.includes('package_closed'))openAfter=page.clock+250;
 };
 page.elements=()=>{
  if(closingUntil!==null&&page.clock>=closingUntil){page.menu=false;closingUntil=null;}
  const result=elements();return openAfter!==null&&page.clock<openAfter?result.filter(e=>e.symbol!=='packages.open'):result;
 };
 const result=await run(page,'package.save_as',{path:'/user/data/packages/slow-menu.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(clicked.filter(s=>s==='packages.menu').length,3);assert.equal(clicked.filter(s=>s==='packages.save_as').length,1);
 assert.equal(clicked.filter(s=>s==='packages.open').length,1);assert.equal(clicked.filter(s=>s==='packages.close').length,1);
 assert.ok(result.trace.some(e=>e.event==='package_open_command_ready'));
});

test('intermediate save preserves the exact open workflow and graph without close or reopen', async () => {
  const page=linkPage(),before={prefix:page.prefix,tabTid:page.tabTid,nodes:structuredClone(page.nodes),edges:[...page.edges]};
  const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/checkpoint.lgp',conflict_policy:'fail'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.deepEqual({prefix:page.prefix,tabTid:page.tabTid,nodes:page.nodes,edges:page.edges},before);
  assert.equal(page.events.includes('package_closed'),false);assert.equal(page.events.includes('package_reopened'),false);
  assert.equal(outcome.output.reopened,false);assert.equal(outcome.output.save_completed,true);
  assert.equal(outcome.output.persisted_content_verified,false);
  validateActionParameters(actions.get('package.save_checkpoint').output_schema,outcome.output);
});

test('intermediate save waits for completion of the native awaited Save As menu',async()=>{
  const page=linkPage(),click=page.click.bind(page),wait=page.waitForTimeout.bind(page);let hiddenAt=null,saveClicks=0;
  page.click=async item=>{await click(item);if(item.symbol==='packages.save_as'){page.menu=true;saveClicks++;}
    if(item.symbol==='file_dialog.confirm')hiddenAt=page.clock+400;};
  page.waitForTimeout=async ms=>{await wait(ms);if(hiddenAt!==null&&page.clock>=hiddenAt)page.menu=false;};
  const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/delayed.lgp',conflict_policy:'fail'});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));assert.equal(saveClicks,1);
  assert.ok(page.clock>=hiddenAt);assert.equal(page.events.includes('package_closed'),false);
});

test('intermediate save refuses path or graph drift after a possible write',async()=>{
  for(const drift of ['path','graph']){
    const page=linkPage(),save=page.save.bind(page);page.save=()=>{save();if(drift==='path')page.packagePath='/other.lgp';else page.nodes.pop();};
    const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/drift.lgp',conflict_policy:'fail'});
    assert.equal(result.status,'AMBIGUOUS');assert.equal(result.effect_possible,true);
    assert.equal(page.events.includes('package_closed'),false);
  }
});

test('intermediate save handles an explicit conflict without closing the package',async()=>{
  for(const policy of ['fail','replace']){
    const page=linkPage(),path='/user/data/packages/existing.lgp';page.storage.set(path,{nodes:[],edges:[]});
    const outcome=await run(page,'package.save_checkpoint',{path,conflict_policy:policy});
    assert.equal(outcome.status,policy==='fail'?'NOT_APPLIED':'SUCCEEDED',JSON.stringify(outcome));
    assert.equal(page.storage.get(path).nodes.length,policy==='fail'?0:page.nodes.length);
    assert.equal(page.active,true);assert.equal(page.events.includes('package_closed'),false);
  }
});

for(const scenario of ['refusal','conflict','deadline'])test('CLI Save can continue after inspecting a Save stopped by '+scenario,async()=>{
  const page=linkPage(),path='/user/data/packages/refused.lgp',nextPath='/user/data/packages/confirmed.lgp';
  const deadlineAt=scenario==='deadline'?page.clock+10000:undefined;
  if(scenario==='conflict')page.storage.set(path,{nodes:[],edges:[]});
  const before=structuredClone(page.storage.get(path));
  const click=page.click.bind(page),type=page.keyboard.type;
  let loseReply=true,responses=0;
  if(scenario==='refusal')page.click=async item=>{
    if(loseReply&&item.symbol==='packages.save_as')throw Error('Save refused before writing');
    return click(item);
  };
  if(deadlineAt)page.keyboard.type=async value=>{await type(value);page.clock=deadlineAt;};
  const engine=runtime(page,{execute:async code=>{
    const outcome=await page.execute(code);
    if(++responses===2){
      loseReply=false;
      assert.equal(outcome.status,scenario==='conflict'?'NOT_APPLIED':'FAILED');
      throw Error('Lost original Save reply');
    }
    return outcome;
  }});
  const scope={document_id:'doc',workflow_ref:{workflow_id:'workflow'}};
  const signal=new AbortController().signal;
  const guard=createStepRetry({
    workspace:()=>scope,
    observe:async()=>({status:'READY',...scope,modified:true,package_ref:{path:page.packagePath},
      graph:{...scope,complete:true,interaction_ready:true,nodes:page.nodes.map(node=>({...node,locked:false})),
        links:page.edges,foreign_links:[]}}),
    receipt:id=>engine.stepReceipt(id),rebound:id=>engine.stepReboundScope(id),busy:engine.stepCheckBusy,unsettled:engine.hasUnsettledWork,
    settleUnapplied:async()=>false,checkContinuation:async()=>null,confirmedSave:()=>null,label:()=> 'Save',
  });
  const tool='dock_action_run',action_key='package.save_checkpoint';
  const args={operation_id:'lost-save',action_key,parameters:{path,conflict_policy:'fail'}};
  const reply=outcome=>({content:[{type:'text',text:JSON.stringify(compactActionResult(outcome))}]});
  const admitted=guard.admit(tool,args);
  const first=await engine.run(action_key,args.parameters,{operationId:args.operation_id,deadlineAt});
  assert.equal(first.status,'AMBIGUOUS');
  await guard.finish(tool,args,reply(first),admitted.step,signal);
  const next={operation_id:'next-save',action_key,parameters:{...args.parameters,path:nextPath}};
  assert.equal(guard.admit(tool,next).blocked.operationId,args.operation_id);
  if(deadlineAt) {
    page.dialog=null;
    page.keyboard.type=type;
  }
  const inspected=await engine.inspect({operationId:args.operation_id});
  assert.equal(inspected.output.state,'resolved');
  assert.equal(inspected.output.cleanup_confirmed,true);
  assert.equal(inspected.output.outcome.status,scenario==='refusal'?'FAILED':'NOT_APPLIED');
  assert.equal(inspected.output.outcome.effect_possible,scenario==='conflict');
  assert.equal(inspected.output.outcome.cleanup_complete,true);
  assert.equal(engine.hasUnsettledWork(),false);
  await assert.rejects(engine.recover(args.operation_id,{strategy:'restore_control',recoveryOperationId:'already-settled'}),/pending operation/);
  const checked=await guard.finish('dock_operation_inspect',{operation_id:args.operation_id},reply(inspected),undefined,signal);
  assert.ok(guard.admit(tool,next)?.step);
  assert.equal(checked._meta.loginomFields.step.retryAvailable,scenario!=='conflict');
  const saved=await engine.run(action_key,next.parameters,{operationId:next.operation_id});
  assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved.error));
  assert.deepEqual(page.storage.get(path),before);
  assert.ok(page.storage.has(nextPath));
});

test('save never confirms replacement for a different path or another question',async()=>{
 for(const text of ['"/other.lgp" уже существует. Вы хотите заменить его?','Файл существует. Удалить пакет?']){
  const page=linkPage(),path='/user/data/packages/conflict.lgp';page.storage.set(path,{nodes:[],edges:[]});page.conflictText=text;
  let confirmations=0;const click=page.click.bind(page);page.click=async item=>{if(item.symbol==='message.yes')confirmations++;return click(item);};
  const outcome=await run(page,'package.save_checkpoint',{path,conflict_policy:'replace'});
  assert.equal(outcome.status,'AMBIGUOUS');assert.equal(confirmations,0);assert.deepEqual(page.storage.get(path),{nodes:[],edges:[]});
 }
});

test('save conflict cleanup is not complete while its native dialog remains open',async()=>{
 const page=linkPage(),path='/user/data/packages/conflict.lgp';page.storage.set(path,{nodes:[],edges:[]});
 page.keyboard.press=async()=>{};
 const outcome=await run(page,'package.save_checkpoint',{path,conflict_policy:'fail'});
 assert.equal(outcome.status,'AMBIGUOUS');assert.equal(outcome.cleanup_complete,false);assert.equal(outcome.error.code,'CLEANUP_FAILED');
 assert.deepEqual(page.storage.get(path),{nodes:[],edges:[]});
});

async function continuationPage() {
 const page=linkPage();await page.execute('async page=>true');
 class WorkFlowTreeNode{};page.app.WorkFlowTreeNode=WorkFlowTreeNode;
 let pkg=new page.app.PackageTreeNode(),flow=new WorkFlowTreeNode();flow.ParentNode=pkg;
 let tab={tid:page.tabTid,getAttribute(){return this.tid;},classList:{contains:name=>name==='x-tab-active'}};
 const card={Controller:{FController:page.model,Node:{data:{node:flow}}}};
 page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab=()=>card;
 let parentLength=0;const components=new Map();
 const up=page.element(page.prefix+';up',{id:'save-up',kind:'save_up',attributes:{'data-qtip':'Вверх'}});
 up.closest=()=>({});up.querySelectorAll=()=>[{}];
 components.set(up.id,{el:{dom:up},disabled:false});
 const crumbs=()=>{
  const labels=['Server','Packages',page.packagePath?'Saved':'Draft','Module','Workflow',...(page.continuationSuffix?[page.continuationSuffix]:[])];
  return labels.slice(0,parentLength||labels.length).map((label,i)=>{
   // Save can update captions before the native NavigationBar rebuilds its keys.
   const keys=[...labels];if(page.staleSavedNavigation&&!page.canonicalSavedNavigation)keys[2]='Draft';
   const element=page.element(page.prefix+';cnrNaviMode;b.s_'+keys.slice(0,i+1).join('>'),{id:'save-crumb-'+i,text:label,textContent:label,kind:i>=3?'save_nav_parent':'save_crumb',navigationLength:i+1,visible:(!page.hiddenAncestors||i>=3)&&!(page.hiddenSaveParent&&page.packagePath&&i===3)});
   components.set(element.id,{el:{dom:element},_node:{data:{node:i===4?flow:null}}});return element;
  });
 };
 const elements=page.elements.bind(page),click=page.click.bind(page);
 page.elements=()=>[...elements(),...crumbs(),...(page.missingSaveUp?[]:[up]),...(parentLength?[page.element(page.prefix+';ListViewForm;MapTreeForm;colNavigation_Server>Packages>Saved>Module>Workflow;TreeText',{text:'Workflow',textContent:'Workflow',kind:'save_tree'})]:[])];
 page.click=async item=>{if(item.kind==='save_up'){page.canonicalSavedNavigation=true;parentLength=4;return;}if(item.kind==='save_nav_parent'){page.canonicalSavedNavigation=true;parentLength=item.navigationLength;return;}return click(item);};
 page.afterDoubleClick=async()=>{parentLength=0;page.editor=null;};
 const document={querySelectorAll:selector=>{
   if(selector.includes('cnrNaviMode'))return crumbs().filter(e=>selector.includes('^=')||selector==='[data-tid='+JSON.stringify(e.tid)+']');
   if(selector.includes('cmpDiagram'))return [page.model.FDiagram.FmxGraph.container];
   if(selector==='[data-tid='+JSON.stringify(page.tabTid)+']'&&page.active)return [tab];return [];
 }};
 page.context.Ext={getCmp:id=>components.get(id)};
 page.context.document=document;
 page.context.__loginomDockPreparationV1={document,id:'doc',receipts:new Map([['prepared',{phase:'verified',workflowId:'workflow',tab,packageNode:pkg,nodeTargetWorkflowNode:flow}]])};
 return {page,flow,card,reopenNative(){
  pkg=new page.app.PackageTreeNode();flow=new WorkFlowTreeNode();flow.ParentNode=pkg;
  card.Controller.Node.data.node=flow;
  tab={tid:page.tabTid,getAttribute(){return this.tid;},classList:{contains:name=>name==='x-tab-active'}};
  return pkg;
 }};
}

async function restSavePage(modified, restReference = true) {
 const {page,flow,card,reopenNative}=await continuationPage(),pkg=flow.ParentNode;
 page.storageBinding={session_id:'save-session',document_id:'doc',loginom_account:'save-user',origin:'https://loginom.invalid'};
 pkg.Package={};pkg.HasRunningNodes=()=>false;Object.defineProperty(pkg,'ReadOnly',{value:false});
 page.model.FDiagram.FNodes={FCollection:[{FGuid:'reference',FIconCls:restReference?'bg-vendor-icon-restclientconnection':'bg-vendor-icon-restclient'},
  {FGuid:'rest',FIconCls:'bg-vendor-icon-restclient'},{FGuid:'source',FIconCls:'source'}]};
 page.onReopen=()=>{const fresh=reopenNative();fresh.Package={};fresh.HasRunningNodes=()=>false;fresh.ReadOnly=false;};
 page.app.Application.FInstance.FMainForm.FMapTree={PackageNodes:{Count:1,Items:()=>card.Controller.Node.data.node.ParentNode},
  FServerConnection:{Connected:true,UserName:'save-user',FSession:{},FRemoteSession:{},Session:{IsPackageModified:async()=>{
   page.modifiedReads++;return modified[Math.min(page.modifiedReads-1,modified.length-1)];
  }}}};
 page.context.location={origin:'https://loginom.invalid'};
 page.context.__loginomDockPreparationV1.receipts.get('prepared').request=JSON.stringify({session:'save-session'});
 await page.execute('async page=>{const p=globalThis.__loginomDockPreparationV1;p.receipts=new Map(p.receipts);return true;}');
 page.context.setTimeout=(callback,ms)=>{
  const due=page.clock+ms;
  return setImmediate(()=>page.waitForTimeout(Math.max(0,due-page.clock)).then(callback));
 };
 page.context.clearTimeout=clearImmediate;
 page.saveWrites=0;page.modifiedReads=0;
 const save=page.save.bind(page),elements=page.elements.bind(page),click=page.click.bind(page);
 page.save=()=>{page.saveWrites++;save();};
 page.elements=()=>[...elements(),...(page.menu?[page.element('MF;MainMenuForm;btnSavePackage',{symbol:'native-save'})]:[])];
 page.click=async item=>{if(item.symbol==='native-save'){page.events.push('native_save');page.save();page.menu=false;return;}return click(item);};
 return page;
}

for(const action of ['package.save_checkpoint','package.save_as'])
for(const switchAt of ['before read','during read','after read'])
test(action+' keeps the submitted Save pending if its owner changes '+switchAt,async()=>{
 const page=await restSavePage([false],false),binding={...page.storageBinding,loginom_build:build};
 const {FServerConnection:connection}=page.app.Application.FInstance.FMainForm.FMapTree;
 const engine=runtime(page,{getStorageBinding:()=>binding,
  execute:(code,options)=>page.execute(withStorageIdentity(code,binding,options?.storageSession))});
 const operationId='save-readback',path='/user/data/packages/clock-probe.lgp',deadlineAt=page.clock+10000;
 const click=page.click.bind(page);
 page.click=async item=>{
  await click(item);
  if(item.symbol==='file_dialog.confirm'&&page.saveWrites===1){page.clock=deadlineAt;connection.Connected=false;}
 };
 const stopped=await engine.run(action,{path,conflict_policy:'fail'},{operationId,deadlineAt});
 assert.equal(stopped.output.save_deadline.last_stage,'wait_save_result');
 assert.equal(stopped.effect_possible,true);
 page.clock=deadlineAt+2000;
 connection.Connected=true;

 const originalSession=connection.Session,read=originalSession.IsPackageModified;
 let replacementReads=0;
 const replace=()=>{
  if(switchAt!=='before read'){connection.FSession={};connection.FRemoteSession={};}
  connection.Session={async IsPackageModified(){replacementReads++;return false;}};
 };
 originalSession.IsPackageModified=async proxy=>{
  const modified=await read(proxy);
  if(switchAt==='during read')replace();
  return modified;
 };
 const evaluate=page.evaluate.bind(page);
 page.evaluate=async(fn,input)=>{
  if(switchAt==='before read'&&input?.packagePath===path&&!input.checkSaveOwnerOnly)replace();
  const value=await evaluate(fn,input);
  if(switchAt==='after read'&&value?.observation==='after_confirmed_save')replace();
  return value;
 };
 const {output}=await engine.inspect({operationId});
 assert.notEqual(connection.Session,originalSession);
 assert.equal(output.state,'pending');
 assert.equal(output.outcome.status,'AMBIGUOUS');
 assert.equal(output.cleanup_confirmed,false);
 assert.equal(engine.hasUnsettledWork(),true);
 assert.equal(replacementReads,0);
 assert.equal(page.saveWrites,1);
});

for(const state of ['draft','rest','collision','replacement'])
test('bound draft Save only writes its new destination: '+state,async()=>{
 const page=await restSavePage([false],state==='rest');
 const preparation=page.context.__loginomDockPreparationV1;
 const {packageNode}=preparation.receipts.get('prepared');
 preparation.packageStateIdentity={id:1,node:state==='replacement'?{}:packageNode};
 page.packagePath=null;
 const path='/user/data/packages/first-save.lgp',existing={nodes:[],edges:[]};
 if(state==='collision')page.storage.set(path,existing);
 const engine=runtime(page,{getStorageBinding:()=>page.storageBinding});
 const quitPackage={documentId:'doc',packageId:1,path:null};
 await assert.rejects(engine.run('package.save_checkpoint',{path,conflict_policy:'replace'},{quitPackage}),/Invalid quit Save target/);
 const outcome=await engine.run('package.save_checkpoint',{path,conflict_policy:'fail'},{quitPackage});
 if(state==='draft'||state==='rest'){
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.package_ref.path,path);
  assert.equal(outcome.output.reopened,state==='rest');
  assert.equal(page.saveWrites,1);
 }else{
  assert.notEqual(outcome.status,'SUCCEEDED');
  assert.equal(page.saveWrites,0);
  assert.deepEqual(page.storage.get(path),state==='collision'?existing:undefined);
 }
});

const saveJournalSecret='fixture-save-journal-value-2604';

function addSaveJournalCaption(page) {
 const caption='https://example.invalid/data?token='+saveJournalSecret+'&view=table';
 page.addNode(caption,256,256,['Output_Data-0']);
 page.edges.push(caption+'|Output_Data-0|Приёмник|Input_Data-0');
 const diagram=page.model.FDiagram;
 const node={FGuid:'caption-guid',FIconCls:'source',FCell:{}};
 node.FLabel={FRawValue:caption,parent:node,FCell:{parent:node.FCell}};
 diagram.FNodes??={FCollection:[]};
 diagram.FNodes.FCollection.push(node);
 diagram.FmxGraph.view.getState=()=>({shape:{node:diagram.FmxGraph.container.children
  .find(element=>element.tid===page.prefix+';Graph;'+caption)}});
}

for(const [action,graphDiffers,fields] of [
 ['package.save_checkpoint',false,['checkpoint.graph','open_saved_package_observed.graph','postcondition_verified.graph']],
 ['package.save_as',false,['checkpoint.graph','reopened_package_observed.graph','postcondition_verified.graph']],
 ['package.save_as',true,['output.expected_graph','output.actual_graph']],
]) test('Save journal masks graph captions for '+action+(graphDiffers?' with a reopened graph mismatch':''),async t=>{
 const page=linkPage();
 addSaveJournalCaption(page);
 if(graphDiffers)page.onReopen=()=>page.edges.push('Источник|Output_Data-0|Приёмник|Input_Data-0');
 const directory=await mkdtemp(join(tmpdir(),'save-journal-caption-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const engine=runtime(page,{onRecord:createExecutionJournal({directory,metadata:{sessionId:'save-session'}})});
 const saved=await engine.run(action,{path:'/user/data/packages/caption.lgp',conflict_policy:'fail'},{operationId:'caption-save'});
 assert.equal(saved.status,graphDiffers?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(saved));
 const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
 const [prepared,completed]=journal.trim().split('\n').map(line=>JSON.parse(line));
 assert.equal(prepared.phase,'prepared');
 assert.equal(completed.phase,'completed');
 const key='@caption-guid:'+encodeURIComponent('https://example.invalid/data?token=%5Bredacted%5D&view=table');
 for(const field of fields)await t.test(field,()=>{
  const [location,name]=field.split('.');
  const graphs=location==='checkpoint'?[prepared.checkpoint.graph,completed.checkpoint.graph]
   :location==='output'?[completed.outcome.output[name]]
   :[completed.outcome.trace.find(event=>event.event===location)?.graph];
  for(const graph of graphs){
   assert.ok(graph,field);
   assert.equal(JSON.stringify(graph).includes(saveJournalSecret),false,field+' leaks the caption token');
   assert.ok(graph.nodes.includes(key));
   assert.deepEqual(graph.ports.find(port=>port.node_label===key)?.tids,[key+';Output_Data[0]']);
   assert.ok(graph.links.some(link=>JSON.stringify(link)===JSON.stringify([key,'Output_Data[0]','Приёмник','Input_Data[0]'])));
  }
 });
 assert.equal(journal.includes(saveJournalSecret),false);
});

test('Save journal masks an accepted reopened caption change (D49)',async t=>{
 const page=linkPage(),caption='https://example.invalid/data?token='+saveJournalSecret+'&view=table';
 const showCaptions=bindCaptions(page,[['caption-guid',caption]]);
 page.edges.push(shownCaption(caption)+'|Output_Data-0|Приёмник|Input_Data-0');
 page.onReopen=()=>showCaptions(['Переменные в таблицу']);
 const directory=await mkdtemp(join(tmpdir(),'save-journal-caption-change-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const engine=runtime(page,{onRecord:createExecutionJournal({directory,metadata:{sessionId:'save-session'}})});
 const saved=await engine.run('package.save_as',{path:'/user/data/packages/caption.lgp',conflict_policy:'fail'},{operationId:'caption-save'});
 assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));
 const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
 const completed=journal.trim().split('\n').map(line=>JSON.parse(line)).find(entry=>entry.phase==='completed');
 const key=value=>'@caption-guid:'+encodeURIComponent(value);
 assert.deepEqual(completed.outcome.trace.find(e=>e.event==='reopened_node_captions_changed')?.captions,
  [[key('https://example.invalid/data?token=%5Bredacted%5D&view=table'),key('Переменные в таблицу')]]);
 assert.equal(journal.includes(saveJournalSecret),false);
});

function addLinkToActiveGraph(page) {
 page.edges.push('Источник|Output_Data-0|Приёмник|Input_Data-0');
 const graph=page.model.FDiagram.FmxGraph.container;
 graph.children=page.elements().find(element=>element.symbol==='workflow.graph').children;
 for(const child of graph.children)child.parentElement=graph;
}

test('ordinary Save As refuses a link added while rebinding the reopened workflow',async()=>{
 const page=await restSavePage([false],false);
 const receipt=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 const {tab,packageNode,nodeTargetWorkflowNode}=receipt;
 const crumbs=page.elements().filter(element=>['save_crumb','save_nav_parent'].includes(element.kind))
  .map(element=>({tid:element.getAttribute('data-tid'),label:element.textContent}));
 receipt.crumbs=crumbs;
 const getCmp=page.context.Ext.getCmp;
 let reopenedReads=0;
 page.context.Ext.getCmp=id=>{
  const component=getCmp(id);
  if(id==='save-crumb-4'&&page.tabTid!==tab.getAttribute('data-tid')&&++reopenedReads===2)addLinkToActiveGraph(page);
  return component;
 };
 const path='/user/data/packages/rebind-graph-race.lgp';
 const saved=await run(page,'package.save_as',{path,conflict_policy:'fail'});
 assert.equal(page.storage.get(path).edges.length,0);
 assert.equal(page.edges.length,1);
 assert.equal(saved.status,'AMBIGUOUS',JSON.stringify(saved));
 assert.equal(saved.effect_possible,true);
 assert.equal(saved.trace.some(event=>event.event==='save_continuations_observed'),false);
 const graphMismatch=saved.trace.find(event=>event.event==='saved_graph_mismatch');
 assert.ok(graphMismatch,JSON.stringify(saved.trace));
 assert.equal(graphMismatch.stage,'rebind');
 assert.deepEqual(graphMismatch.expected_graph,unboundSaveGraph);
 assert.deepEqual(graphMismatch.actual_graph,{...unboundSaveGraph,links:[unboundSaveLink]});
 assert.equal(receipt.tab,tab);
 assert.equal(receipt.packageNode,packageNode);
 assert.equal(receipt.nodeTargetWorkflowNode,nodeTargetWorkflowNode);
 assert.deepEqual(receipt.crumbs,crumbs);
});

test('ordinary Save As rebinds preparation before the next workflow activation',async()=>{
 const page=await restSavePage([false],false);
 const original=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 const oldTab=original.tab,oldPackage=original.packageNode;
 original.nodeTargetPortIdentities={stale:true};
 const saved=await run(page,'package.save_as',{path:'/user/data/packages/plain.lgp',conflict_policy:'fail'});
 assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));
 const continuation=saved.trace.find(e=>e.event==='save_continuations_observed')?.continuations[0];
 assert.ok(continuation,'the verified reopen must issue a current workflow continuation');
 assert.equal(continuation.workflow_ref.workflow_id,'workflow');
 assert.notEqual(original.tab,oldTab);assert.notEqual(original.packageNode,oldPackage);
 assert.equal(original.nodeTargetPortIdentities,undefined);
 original.tab.isConnected=true;original.tab.getBoundingClientRect=()=>({width:100,height:25});original.tab.visible=true;
 const task={request:{document_id:'doc',workflow_ref:continuation.workflow_ref},origin:'https://loginom.invalid',build,deadline:Date.now()+10000};
 const activate=()=>page.execute(`async page=>(${activatePreparedWorkflow.toString()})(page,${JSON.stringify(task)})`);
 assert.equal((await activate()).verified,true);
 const currentTab=original.tab;original.tab=oldTab;
 assert.match((await activate()).error,/Prepared workflow tab changed/);
 original.tab=currentTab;original.packageNode=null;
 assert.match((await activate()).error,/Prepared workflow receipt changed/);
 assert.equal(page.modifiedReads,0);assert.equal(page.saveWrites,1);
 assert.equal(saved.trace.some(e=>e.event==='rest_package_normalization'),false);
});

test('checkpoint binds the current workflow on the reopened tab with two Save continuations',async()=>{
 const page=await restSavePage([false]);
 const prep=page.context.__loginomDockPreparationV1;
 const current=prep.receipts.get('prepared');
 prep.receipts.clear();
 prep.receipts.set('earlier',{...current,workflowId:'earlier'});
 prep.receipts.set('prepared',current);
 const path='/user/data/packages/continued.lgp',operationId='checkpoint';
 const saved=await run(page,'package.save_checkpoint',{path,conflict_policy:'fail'},{operation_id:operationId});
 assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));
 assert.equal(saved.output.reopened,true);
 assert.deepEqual(saved.output.workflow_continuations.map(c=>c.workflow_ref.workflow_id),['earlier','workflow']);
 const [,continuation]=saved.output.workflow_continuations;
 const {tab}=current;
 tab.visible=true;tab.isConnected=true;tab.getBoundingClientRect=()=>({width:100,height:25});
 const {document,location}=page.context;
 location.pathname='/';
 Object.assign(page.context,{innerWidth:1000,innerHeight:800,outerWidth:1000,outerHeight:800,screen:{availWidth:1000,availHeight:800}});
 page.url=()=>location.origin+'/';
 const query=document.querySelectorAll;
 document.querySelectorAll=selector=>{
  if(selector.startsWith('[data-tid^="MF;cntMain;cntWorkspace;Workspace;'))return [tab];
  if(selector.includes(';ModelForm;pnlWorkarea'))return page.match(selector);
  return query(selector);
 };
 page.model.FDiagram.FmxGraph.container.isConnected=true;
 const bind=(bindId)=>page.execute(makeWorkspacePrepareCode({loginomUrl:page.url(),
  compatibility:{loginom_build:build,platform:'linux',browser:'chromium'},platform:'linux',
  intent:'open_package',packagePath:path,sessionId:page.storageBinding.session_id,
  operationId:bindId,bindOpenOnly:true,saveOperationId:operationId,
  workflowRef:{document_id:continuation.document_id,...continuation.workflow_ref}}));
 const rebound=await bind('bind-checkpoint');
 assert.equal(rebound.status,'READY',JSON.stringify(rebound));
 assert.equal(rebound.effect_possible,false);
 assert.deepEqual(rebound.workflow_ref,continuation.workflow_ref);
 assert.equal(rebound.native_step_owner,true);
 // Simulate replacing the REST connection by hand before the next request.
 Object.assign(page.model.FDiagram.FNodes.FCollection[0],{FGuid:'manual-replacement',FIconCls:'bg-vendor-icon-importtextfile'});
 page.nodes[0].label='Manual text import';
 const stale=await bind('bind-old-checkpoint');
 assert.equal(stale.status,'NOT_READY');
 assert.equal(stale.reason,'WORKFLOW_CHANGED');
 assert.equal(stale.effect_possible,false);
 const next=await run(page,'package.save_checkpoint',{path,conflict_policy:'fail'},{operation_id:'next-checkpoint'});
 assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
 assert.equal(next.output.reopened,false);
 assert.equal(page.events.filter(event=>event==='native_save').length,1);
 assert.equal(page.storage.get(path).nodes[0].label,'Manual text import');
});

for(const fault of ['native-node','package-path'])test('ordinary Save As refuses a foreign reopened identity: '+fault,async()=>{
 const page=await restSavePage([false],false),reopen=page.onReopen;
 const original=page.context.__loginomDockPreparationV1.receipts.get('prepared'),oldTab=original.tab;
 page.onReopen=()=>{reopen();if(fault==='native-node')page.model.FDiagram.FNodes.FCollection[0].FGuid='foreign';
  else page.packagePath='/user/data/packages/foreign.lgp';};
 const saved=await run(page,'package.save_as',{path:'/user/data/packages/plain.lgp',conflict_policy:'fail'});
 assert.equal(saved.status,'AMBIGUOUS',JSON.stringify(saved));
 assert.equal(saved.trace.some(e=>e.event==='save_continuations_observed'),false);
 assert.equal(original.tab,oldTab);
});

test('ordinary Save As without a storage binding preserves its legacy completed receipt',async()=>{
 const page=await restSavePage([false],false);delete page.storageBinding;
 const saved=await run(page,'package.save_as',{path:'/user/data/packages/plain.lgp',conflict_policy:'fail'});
 assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));
 assert.equal(saved.output.reopened,true);assert.equal(saved.cleanup_complete,true);
 assert.equal(saved.trace.some(e=>e.event==='save_continuations_observed'),false);
});

for(const fault of ['none','reopen-graph','guid','type','session','session-id','document','account','origin','path','package','tab','receipt','new-receipt','workflow','missing-proof','no-save'])
test('ambiguous REST reopen then overwrite and native cleanup: '+fault,async()=>{
 const page=await restSavePage([true,true]);
 const prep=page.context.__loginomDockPreparationV1,original=prep.receipts.get('prepared'),oldTab=original.tab;
 // Cached nested REST disappears from the reference probe after Open, while
 // the root GUID/type inventory stays identical.
 page.model.FDiagram.FNodes.FCollection[0].FIconCls='bg-vendor-icon-modelgeneric';
 original.packageNode.FSubNodes={FItems:[{FCustomForm:{FDiagram:{FNodes:{FCollection:[{FIconCls:'bg-vendor-icon-restclientconnection'}]}}}}]};
 const path='/user/data/packages/ambiguous-rest.lgp';
 const accepted=['none','reopen-graph'].includes(fault);
 if(fault==='reopen-graph'){
  const reopen=page.onReopen;
  page.onReopen=()=>{reopen();page.nodes[0].label='Normalized';};
 }
 const first=await run(page,'package.save_checkpoint',{path,conflict_policy:'fail'});
 assert.equal(first.status,'AMBIGUOUS',JSON.stringify(first));
 if(fault==='reopen-graph')assert.equal(first.output.graph_matches,false);
 else assert.match(first.error.message,/REST_PACKAGE_NORMALIZATION_STILL_MODIFIED/);
 assert.equal(original.tab,oldTab,'an ambiguous Save must not transfer ownership');
 assert.ok(prep.savedPackageReopen,JSON.stringify(first));
 const m=page.app.Application.FInstance.FMainForm.FMapTree;
 if(fault==='guid')page.model.FDiagram.FNodes.FCollection[0].FGuid='foreign';
 if(fault==='type')page.model.FDiagram.FNodes.FCollection[0].FIconCls='foreign';
 if(fault==='session')m.FServerConnection.Session={...m.FServerConnection.Session};
 if(fault==='session-id')page.storageBinding.session_id='foreign-session';
 if(fault==='document')prep.id='foreign-doc';
 if(fault==='account')m.FServerConnection.UserName='foreign';
 if(fault==='origin')page.storageBinding.origin='https://foreign.invalid';
 if(fault==='package'){
  const flow=page.app.Application.FInstance.FMainForm.Items.Workspace.getActiveTab().Controller.Node.data.node;
  flow.ParentNode=Object.assign(Object.create(Object.getPrototypeOf(flow.ParentNode)),flow.ParentNode);
 }
 if(fault==='tab'){
  const query=page.context.document.querySelectorAll;
  const replacement={getAttribute:()=>page.tabTid,classList:{contains:()=>true}};
  page.context.document.querySelectorAll=selector=>selector==='[data-tid='+JSON.stringify(page.tabTid)+']'?[replacement]:query(selector);
 }
 if(fault==='receipt')original.request=JSON.stringify({session:'save-session',operation:'changed'});
 if(fault==='new-receipt')prep.receipts.set('foreign',{...original,packageNode:{}});
 if(fault==='workflow')original.nodeTargetWorkflowNode={};
 if(fault==='missing-proof')delete prep.savedPackageReopen;
 let second;
 if(fault!=='no-save'){
  second=await run(page,'package.save_checkpoint',{path:fault==='path'?'/user/data/packages/other.lgp':path,conflict_policy:'replace'});
  assert.equal(second.status,'SUCCEEDED',JSON.stringify(second));
  assert.equal(second.output.reopened,false);
  assert.equal(second.trace.some(e=>e.event==='rest_package_normalization'),false);
 }
 if(accepted){
  assert.ok(second.trace.some(e=>e.event==='overwrite_confirmed'));
  assert.equal(second.output.workflow_continuations[0]?.workflow_ref.workflow_id,'workflow',JSON.stringify(second));
  assert.notEqual(original.tab,oldTab);
  assert.equal(original.tab.getAttribute('data-tid'),page.tabTid);
  assert.equal(original.packageNode,m.PackageNodes.Items(0));
  assert.ok(second.trace.some(e=>e.event==='save_continuations_observed'&&e.recovered_reopen===true&&e.native_identity_verified===true));
  assert.equal(prep.savedPackageReopen,undefined);
 }else{
  assert.equal(original.tab,oldTab,'unproved ownership must remain refused');
  if(second)assert.deepEqual(second.output.workflow_continuations,[]);
 }
 // Run the production native close/logout body against the same external
 // Loginom objects used by both serialized Save actions.
 page.app.Version='7.4.2';
 page.context.document.contains=tab=>page.active&&tab.getAttribute('data-tid')===page.tabTid;
 let closed=0,loggedOut=false;
 m.HasRunningNodes=()=>false;
 m.FServerConnection.Session.IsPackageModified=async()=>false;
 m.ClosePackage=async(node,suppress,after)=>{
  assert.equal(node,m.PackageNodes.Items(0));assert.equal(suppress,false);assert.equal(after,true);
  closed++;m.PackageNodes.Count=0;page.active=false;return true;
 };
 page.waitForFunction=async fn=>{
  for(let i=0;i<8;i++){if(fn())return;await Promise.resolve();}
  throw Error('External native close did not settle');
 };
 page.locator=selector=>({locator(){return this;},async waitFor(){},
  async click(){if(selector.includes('btnLogOut'))loggedOut=true;},async innerText(){return 'save-user';},async isVisible(){return !loggedOut;}});
 const cleanup=await page.execute(makePackageCleanupCode({sessionId:'save-session',documentId:'doc',account:'save-user',
  packagePath:path,loginomUrl:'https://loginom.invalid/app',loginomBuild:'7.4.2',
  tabTid:second?.output.workflow_continuations[0]?.workflow_ref.tab_tid??oldTab.getAttribute('data-tid')}));
 assert.equal(cleanup.status,accepted?'SUCCEEDED':'BLOCKED',JSON.stringify(cleanup));
 assert.equal(cleanup.package_closed,accepted);assert.equal(cleanup.logged_out,accepted);
 assert.equal(closed,accepted?1:0);assert.equal(loggedOut,accepted);
});

test('Save recovery refuses a link added after the saved graph snapshot',async()=>{
 const page=await restSavePage([true,true]);
 const prep=page.context.__loginomDockPreparationV1,receipt=prep.receipts.get('prepared');
 const oldTab=receipt.tab,oldPackage=receipt.packageNode,oldWorkflow=receipt.nodeTargetWorkflowNode;
 const oldCrumbs=[{tid:'old-crumb',label:'Draft'}];
 receipt.crumbs=oldCrumbs;
 page.model.FDiagram.FNodes.FCollection[0].FIconCls='bg-vendor-icon-modelgeneric';
 oldPackage.FSubNodes={FItems:[{FCustomForm:{FDiagram:{FNodes:{FCollection:[{FIconCls:'bg-vendor-icon-restclientconnection'}]}}}}]};
 const path='/user/data/packages/recovery-graph-race.lgp';
 const first=await run(page,'package.save_checkpoint',{path,conflict_policy:'fail'});
 assert.equal(first.status,'AMBIGUOUS',JSON.stringify(first));
 const pending=prep.savedPackageReopen;
 assert.ok(pending);
 const writesBefore=page.saveWrites,getCmp=page.context.Ext.getCmp;
 page.context.Ext.getCmp=id=>{
  const component=getCmp(id);
  if(page.saveWrites>writesBefore&&id==='save-crumb-4'&&page.edges.length===0){
   addLinkToActiveGraph(page);
  }
  return component;
 };
 const second=await run(page,'package.save_checkpoint',{path,conflict_policy:'replace'});
 assert.equal(page.storage.get(path).edges.length,0);
 assert.equal(page.edges.length,1);
 assert.equal(second.status,'AMBIGUOUS',JSON.stringify(second));
 assert.equal(second.effect_possible,true);
 assert.deepEqual(second.output?.workflow_continuations??[],[]);
 assert.equal(receipt.tab,oldTab);
 assert.equal(receipt.packageNode,oldPackage);
 assert.equal(receipt.nodeTargetWorkflowNode,oldWorkflow);
 assert.deepEqual(receipt.crumbs,oldCrumbs);
 assert.equal(prep.savedPackageReopen,pending);
});

for(const missing of [['packages.close'],['packages.open'],['packages.close','packages.open']])
test('REST checkpoint retains the legacy path without catalog selectors: '+missing,async()=>{
 const page=await restSavePage([true,true]);
 const action=structuredClone(actions.get('package.save_checkpoint'));
 action.selector_symbols=action.selector_symbols.filter(symbol=>!missing.includes(symbol));
 const outcome=await page.execute(makeCapabilityCode(action,selectors,{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'},
  {expected_build:build,storage_binding:page.storageBinding}));
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
 assert.equal(outcome.output.reopened,false);assert.equal(page.saveWrites,1);assert.equal(page.modifiedReads,0);
 assert.equal(page.events.some(e=>e==='package_closed'||e==='package_reopened'),false);
 assert.equal(outcome.trace.some(e=>e.event==='rest_package_normalization'),false);
});

for(const action of ['package.save_checkpoint','package.save_as'])
test('REST Save refuses an empty continuation before writing: '+action,async()=>{
 const page=await restSavePage([true,false]);
 page.context.__loginomDockPreparationV1.receipts.clear();
 const outcome=await run(page,action,{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,'FAILED',JSON.stringify(outcome));
 assert.match(outcome.error.message,/continuation unavailable/i);
 assert.equal(outcome.effect_possible,false);assert.equal(page.saveWrites,0);
 assert.equal(page.events.includes('package_closed'),false);
});

for(const changed of ['tid','suffix_removed','link','label','owner'])
test('reopen matches names by native node identity: '+changed,async()=>{
 const page=await restSavePage([false]);
 page.nodes.length=0;
 const duplicate=changed!=='suffix_removed',first=duplicate?'Data':'Data@0-0',second=duplicate?'Data@1':'Renamed';
 page.addNode(first,64,64,['Output_Data-0']);
 page.addNode(second,128,128,['Output_Data-0']);
 page.addNode('Result',256,256,['Input_Data-0']);
 page.edges=[(duplicate?second:first)+'|Output_Data-0|Result|Input_Data-0'];
 const diagram=page.model.FDiagram,collection=diagram.FNodes.FCollection;
 collection.forEach((node,index)=>{
  node.FCell={index};node.FLabel={FRawValue:['Data',duplicate?'Data':'Renamed','Result'][index],parent:node,FCell:{parent:node.FCell}};
 });
 diagram.FmxGraph.view.getState=cell=>{
  const entry=page.nodes[cell.index],tid=page.prefix+';Graph;'+entry.label;
  return {shape:{node:diagram.FmxGraph.container.children.find(element=>element.tid===tid)}};
 };
 const reopen=page.onReopen;
 page.onReopen=()=>{
  reopen();page.nodes[0].label=duplicate?'Data@0-0':'Data';page.nodes[1].label=duplicate?'Data@0-1':'Renamed';
  page.edges=[(!duplicate||changed==='link'?page.nodes[0].label:page.nodes[1].label)+'|Output_Data-0|Result|Input_Data-0'];
  if(changed==='label')collection[1].FLabel.FRawValue='Different';
  if(changed==='owner')collection[1].FLabel.parent={};
 };
 const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/duplicates.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,['tid','suffix_removed'].includes(changed)?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(outcome));
 assert.equal(page.saveWrites,1);
});

for(const action of ['package.save_checkpoint','package.save_as'])for(const modified of [[true,false],[true,true,true,false],[false]])
test('REST reference Save normalizes once after reopen: '+action+' '+modified,async()=>{
 const page=await restSavePage(modified);
 const outcome=await run(page,action,{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
 assert.equal(page.events.filter(e=>e==='package_closed').length,1);
 assert.equal(page.events.filter(e=>e==='package_reopened').length,1);
 assert.equal(page.saveWrites,modified[0]?2:1);assert.equal(page.modifiedReads,modified.length);
 const event=outcome.trace.find(e=>e.event==='rest_package_normalization');
 assert.equal(event.modified_before,modified[0]);assert.equal(event.modified_after,false);
 assert.ok(event.duration_ms>=0);assert.equal(outcome.output.reopened,true);
 validateActionParameters(actions.get(action).output_schema,outcome.output);
});

for(const [redraw,changed,action='package.save_checkpoint'] of [
 ['masked',false],['masked',true],['unmasked',false],['unmasked',true],['stalled',false],
 ['partial',false],['partial',false,'package.save_as'],['partial-port',false],['partial-stalled',false],['partial-foreign',false],
])
test(action+' REST normalization observes '+redraw+' redraw'+(changed?' with a new link':''),async()=>{
 const page=await restSavePage([true,false]);
 const session=page.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session;
 const readModified=session.IsPackageModified;
 let finishRedraw;
 session.IsPackageModified=async()=>{
  const modified=await readModified();
  if(!modified){
   const graph=page.model.FDiagram.FmxGraph.container,children=graph.children;
   const source=page.prefix+';Graph;Источник';
   graph.children=redraw.startsWith('partial')
    ? children.filter(child=>child.tid===source||child.tid.startsWith(source+';'))
    : [];
   if(redraw==='partial-port')graph.children=children.filter(child=>child.tid!==source+';Output_Data-0');
   if(redraw==='partial-foreign')
    graph.children=graph.children.map(child=>({...child,tid:child.tid.replace('Источник','Посторонний')}));
   finishRedraw=()=>{
    graph.children=children;
    if(changed)addLinkToActiveGraph(page);
   };
  }
  return modified;
 };
 const match=page.match.bind(page),wait=page.waitForTimeout.bind(page);
 if(redraw==='masked')page.match=(query,candidates)=>query==='.bg-mask-message'&&finishRedraw?[page.element('normalization-mask')]:match(query,candidates);
 if(!redraw.endsWith('stalled'))page.waitForTimeout=async ms=>{await wait(ms);finishRedraw?.();finishRedraw=undefined;};
 const deadline=page.clock+1500;
 const outcome=await run(page,action,{path:'/user/data/packages/rest-redraw.lgp',conflict_policy:'fail'},{deadline_at:deadline});
 const refused=changed||redraw.endsWith('stalled')||redraw==='partial-foreign';
 assert.equal(outcome.status,refused?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(outcome));
 assert.equal(outcome.trace.find(e=>e.event==='rest_package_normalization').modified_after,false);
 assert.equal(page.events.filter(e=>e==='native_save').length,1);
 assert.equal(page.saveWrites,2);
 assert.ok(page.clock<=deadline);
 if(refused){
  const mismatch=outcome.trace.find(e=>e.event==='saved_graph_mismatch');
  assert.ok(mismatch);
  if(redraw.startsWith('partial')){
   assert.deepEqual(mismatch.actual_graph.nodes,[redraw==='partial-foreign'?'[node 3]':'[node 1]']);
  }else assert.deepEqual(mismatch.actual_graph,changed
   ? {...mismatch.expected_graph,links:[unboundSaveLink]}
   : {nodes:[],ports:[],links:[]});
  assert.equal(outcome.trace.some(e=>e.event==='save_continuations_observed'),false);
 }else assert.equal(outcome.trace.find(e=>e.event==='save_continuations_observed')?.continuations[0]?.workflow_ref.workflow_id,'workflow');
});

for(const action of ['package.save_checkpoint','package.save_as'])
for(const redraw of ['linked-port','linked-node','guid-shape','session-change','ordinal-gap','duplicate-guid-shape',
 ...(action==='package.save_checkpoint'?['linked-port-stalled','linked-port-foreign','linked-node-stalled','guid-shape-stalled','ordinal-wrong','duplicate-guid-shapes']:[])])
test(action+' REST Save redraw proof: '+redraw,async()=>{
 const page=await restSavePage([true,false]),diagram=page.model.FDiagram;
 const {receipts}=page.context.__loginomDockPreparationV1,original=receipts.get('prepared');
 const crumbs=page.elements().filter(e=>['save_crumb','save_nav_parent'].includes(e.kind))
  .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
 original.crumbs=structuredClone(crumbs);
 const {tab,packageNode,nodeTargetWorkflowNode}=original;
 const duplicate=redraw.startsWith('duplicate-guid');
 const ordinal=redraw.startsWith('ordinal');
 const linkedNode=redraw.startsWith('linked-node');
 if(duplicate){
  page.nodes[0].label='Data@0-0';
  page.nodes[1].label='Data@0-1';
 }
 if(ordinal)page.nodes[1].ports.push('Input_Data-1');
 const link=page.nodes[0].label+'|Output_Data-0|'+page.nodes[1].label+'|Input_Data-'+(ordinal?1:0);
 if(redraw.startsWith('linked-port')||linkedNode||ordinal||duplicate)page.edges=[link];
 let missingShape=false;
 if(linkedNode||redraw.includes('guid-shape')){
  diagram.FNodes.FCollection.slice(0,2).forEach((node,index)=>{
   node.FCell={index};
   node.FLabel={FRawValue:duplicate?'Data':page.nodes[index].label,parent:node,FCell:{parent:node.FCell}};
  });
  diagram.FmxGraph.view.getState=cell=>({shape:{node:missingShape&&(cell.index===0||redraw==='duplicate-guid-shapes')?undefined:
   diagram.FmxGraph.container.children.find(e=>e.tid===page.prefix+';Graph;'+page.nodes[cell.index].label)}});
 }
 const connection=page.app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
 const session=connection.Session,readModified=session.IsPackageModified;
 let finishRedraw;
 session.IsPackageModified=async()=>{
  const modified=await readModified();
  if(!modified){
   const graph=diagram.FmxGraph.container,children=graph.children;
   const source=page.prefix+';Graph;Источник';
   if(redraw.startsWith('linked-port'))graph.children=children.filter(e=>e.tid!==source+';Output_Data-0');
   if(linkedNode)graph.children=children.filter(e=>e.tid!==source&&!e.tid.startsWith(source+';'));
   if(redraw==='ordinal-gap')graph.children=children.filter(e=>e.tid!==page.prefix+';Graph;Приёмник;Input_Data-0');
   if(redraw==='ordinal-wrong')graph.children=children.map(e=>e.tid===page.prefix+';Graph;'+link
    ?{...e,tid:e.tid.replace(/-1$/,'-0')}:e);
   if(redraw==='linked-port-foreign')graph.children=graph.children.map(e=>e.tid===page.prefix+';Graph;'+link
    ?{...e,tid:e.tid.replace('|Output_Data-0|','|Output_Var-0|')}:e);
   if(redraw==='session-change')graph.children=children.filter(e=>e.tid===source||e.tid.startsWith(source+';'));
   missingShape=true;
   finishRedraw=()=>{
    graph.children=children;missingShape=false;
    if(redraw==='session-change')connection.Session={...session};
   };
  }
  return modified;
 };
 const wait=page.waitForTimeout.bind(page);
 const stalled=redraw.endsWith('stalled');
 const foreign=redraw==='linked-port-foreign'||redraw==='ordinal-wrong';
 page.waitForTimeout=async ms=>{await wait(ms);if(!stalled&&finishRedraw){finishRedraw();finishRedraw=undefined;}};
 const deadline=page.clock+1500;
 const outcome=await run(page,action,{path:'/user/data/packages/rest-draw-proof.lgp',conflict_policy:'fail'},{deadline_at:deadline});
 const refusal=stalled||foreign||redraw==='session-change';
 assert.equal(outcome.status,refusal?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(outcome));
 assert.equal(page.saveWrites,2);
 assert.ok(page.clock<=deadline);
 assert.equal(outcome.trace.find(e=>e.event==='rest_package_normalization').modified_after,false);
 const continuation=outcome.trace.find(e=>e.event==='save_continuations_observed');
 if(refusal){
  assert.equal(continuation,undefined);
  assert.equal(original.tab,tab);
  assert.equal(original.packageNode,packageNode);
  assert.equal(original.nodeTargetWorkflowNode,nodeTargetWorkflowNode);
  assert.deepEqual(original.crumbs,crumbs);
  if(stalled||foreign){
   const mismatch=outcome.trace.find(e=>e.event==='saved_graph_mismatch');
   assert.ok(mismatch);
   if(redraw.startsWith('linked-port')){
    assert.equal(mismatch.incomplete_link_endpoints,true);
    assert.equal(mismatch.actual_graph.links[0],`[node 1]|Output_${foreign?'Var':'Data'}-0|[node 2]|Input_Data[0]`);
   }
   else if(linkedNode){
    assert.equal(mismatch.incomplete_link_endpoints,true);
    assert.deepEqual(mismatch.actual_graph.links,['[redacted]|Output_Data-0|@rest:'+encodeURIComponent('Приёмник')+'|Input_Data[0]']);
   }
   else if(redraw==='ordinal-wrong'){
    assert.ok(mismatch.actual_graph.links[0].endsWith('Input_Data[0]'));
    assert.ok(mismatch.expected_graph.links[0].endsWith('Input_Data[1]'));
   }else assert.ok(mismatch.actual_graph.nodes.includes('[node 1]'));
   if(foreign)assert.equal(typeof finishRedraw,'function');
  }else{
   assert.notEqual(connection.Session,session);
   assert.match(outcome.error.message,/Saved reopen native owner changed/);
  }
 }else{
  assert.equal(continuation.continuations[0].workflow_ref.tab_tid,page.tabTid);
  assert.equal(original.tab.getAttribute('data-tid'),page.tabTid);
  assert.equal(finishRedraw,undefined);
 }
});

test('REST normalization refuses a replaced session before reading the dirty flag',async()=>{
 const page=await restSavePage([true,false]);
 const path='/user/data/packages/rest-session.lgp';
 const connection=page.app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
 const evaluate=page.evaluate.bind(page);
 let replacementReads=0;
 page.evaluate=async(fn,arg)=>{
  if(arg?.packagePath===path&&arg.sessionId===page.storageBinding.session_id)
   connection.Session={IsPackageModified:async()=>{replacementReads++;return false;}};
  return evaluate(fn,arg);
 };
 const outcome=await run(page,'package.save_checkpoint',{path,conflict_policy:'fail'});
 assert.equal(outcome.status,'AMBIGUOUS');
 assert.match(outcome.error.message,/Saved reopen native owner changed/);
 assert.equal(replacementReads,0);
 assert.equal(page.saveWrites,1);
 assert.equal(outcome.trace.some(e=>e.event==='save_continuations_observed'),false);
});

for(const budget of [60000,7000,1000])
test('REST normalization bounds dirty-state polling and reserves continuation time: '+budget,async()=>{
 const page=await restSavePage([true,true]),deadline=page.clock+budget;
 const evaluate=page.evaluate.bind(page);let started;
 page.evaluate=async(fn,arg)=>{if(arg?.cleanDeadline!==undefined)started=page.clock;return evaluate(fn,arg);};
 const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'},{deadline_at:deadline});
 const event=outcome.trace.find(e=>e.event==='rest_package_normalization');
 assert.ok(page.clock-started<=5000,'dirty-state polling must stop within five seconds');
 assert.ok(page.clock<=Math.max(started,deadline-5000),'polling must leave the continuation reserve intact');
 assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));
 assert.match(outcome.error.message,/REST_PACKAGE_NORMALIZATION_STILL_MODIFIED/);
 assert.equal(page.saveWrites,2);
 assert.equal(page.events.filter(e=>e==='package_reopened').length,1);
 assert.equal(event.modified_after,true);
});

test('REST normalization keeps continuations when the last allowed clean read completes at its cutoff',async()=>{
 const page=await restSavePage([true,true]),deadline=page.clock+20000;
 const evaluate=page.evaluate.bind(page);
 const session=page.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session;
 page.evaluate=async(fn,arg)=>{
  if(arg?.cleanDeadline!==undefined){
   session.IsPackageModified=async()=>{
    page.modifiedReads++;
    if(page.clock<arg.cleanDeadline-100)return true;
    // A server reply may arrive at the exact end of the polling window.
    await page.waitForTimeout(arg.cleanDeadline-page.clock);return false;
   };
  }
  return evaluate(fn,arg);
 };
 const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'},{deadline_at:deadline});
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
 assert.ok(deadline-page.clock>=5000,'confirmed Save must leave time for continuation binding');
 assert.equal(outcome.output.workflow_continuations.length,1);
 assert.equal(outcome.trace.find(e=>e.event==='rest_package_normalization').modified_after,false);
 assert.equal(page.saveWrites,2);
 assert.equal(page.events.filter(e=>e==='package_reopened').length,1);
});

for(const cleanAfter of [4900,5200,Infinity])
test('REST normalization confirms the same Save at '+cleanAfter+' ms',async()=>{
 const page=await restSavePage([true]);
 const session=page.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session;
 const reads=[];
 let savedAt;
 const click=page.click.bind(page);
 page.click=async item=>{
  await click(item);
  if(item.symbol==='native-save')savedAt=page.clock;
 };
 session.IsPackageModified=async()=>{
  if(savedAt===undefined)return true;
  const elapsed=page.clock-savedAt;
  reads.push(elapsed);
  // The control RPC starts at the cutoff and receives its reply 200 ms later.
  if(elapsed>=5000)await page.waitForTimeout(200);
  return page.clock-savedAt<cleanAfter;
 };
 const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'});
 const clean=cleanAfter!==Infinity;
 assert.equal(outcome.status,clean?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(outcome));
 if(clean)assert.equal(outcome.output.workflow_continuations.length,1);
 else assert.match(outcome.error.message,/REST_PACKAGE_NORMALIZATION_STILL_MODIFIED/);
 assert.deepEqual(reads.filter(ms=>ms>=5000),cleanAfter<5000?[]:[5000]);
 assert.equal(outcome.trace.find(e=>e.event==='rest_package_normalization').modified_after,!clean);
 assert.equal(page.saveWrites,2);
});

for(const budget of [20000,10600])
test('REST normalization stops waiting for a late confirmation and keeps the continuation reserve: '+budget,{timeout:5000},async()=>{
 const page=await restSavePage([true]),deadline=page.clock+budget;
 const evaluate=page.evaluate.bind(page);
 const session=page.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.Session;
 let confirmationStarted,finishRead;
 page.evaluate=async(fn,arg)=>{
  if(arg?.cleanDeadline!==undefined)session.IsPackageModified=async()=>{
   if(page.clock<arg.cleanDeadline)return true;
   assert.equal(confirmationStarted,undefined,'only one confirmation RPC is allowed');
   confirmationStarted=page.clock;
   return new Promise(resolve=>{finishRead=resolve;});
  };
  return evaluate(fn,arg);
 };
 const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'},{deadline_at:deadline});
 assert.equal(typeof finishRead,'function',JSON.stringify(outcome.trace.find(e=>e.event==='rest_package_normalization')));
 finishRead(false);
 assert.equal(outcome.status,'AMBIGUOUS');
 assert.match(outcome.error.message,/REST_PACKAGE_NORMALIZATION_STILL_MODIFIED/);
 const confirmationTime=page.clock-confirmationStarted;
 assert.ok(confirmationTime>0&&confirmationTime<=500);
 assert.ok(deadline-page.clock>=5000);
 if(budget===10600)assert.ok(confirmationTime<500,'confirmation must use only the time left before the reserve');
 assert.equal(outcome.trace.find(e=>e.event==='rest_package_normalization').modified_after,true);
 assert.equal(page.saveWrites,2);
});

test('REST normalization stops if the native session changes between modified-state reads',async()=>{
 const page=await restSavePage([true,true,false]);
 const connection=page.app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
 const wait=page.waitForTimeout.bind(page);
 page.waitForTimeout=async ms=>{
  await wait(ms);
  if(page.modifiedReads===2)connection.Session={...connection.Session};
 };
 const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,'AMBIGUOUS');assert.match(outcome.error.message,/Saved package changed during read/);
 assert.equal(page.modifiedReads,2);assert.equal(page.saveWrites,2);
});

test('normalized REST keeps logical ownership and its same-source edit, while a changed source still refuses',async()=>{
 const page=await restSavePage([true,false]);
 const original=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 const oldTab=original.tab,oldPackage=original.packageNode,oldWorkflow=original.nodeTargetWorkflowNode;
 const saved=await run(page,'package.save_checkpoint',{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'});
 assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));
 const continuation=saved.output.workflow_continuations?.[0];
 assert.equal(continuation?.workflow_ref.workflow_id,'workflow');
 assert.equal(continuation.workflow_ref.tab_tid,page.tabTid);assert.notEqual(page.tabTid,oldTab.getAttribute('data-tid'));
 assert.notEqual(original.packageNode,oldPackage);assert.notEqual(original.nodeTargetWorkflowNode,oldWorkflow);
 const bindings=createUserWorkflowBindings();bindings.remember(continuation);
 for(const source of ['source','changed-source']){
  const r=bindings.expandNode({operation_id:'edit-'+source,document_id:'doc',workflow_ref:{workflow_id:'workflow'},
   target:{kind:'existing',type:'integration.rest_request',ref:{document_id:'doc',workflow_id:'workflow',node_id:'rest'}},
   inputs:[{source:{document_id:'doc',workflow_id:'workflow',node_id:source},output:0,input:0}],
   mode:'request',parameters:{connection:{name:'Echo',base_url:'https://httpbin.org/anything'},query_parameters:[{name:'limit',field:'limit'}]},
   finish:'execute',budgets:{total_ms:600000}});
  const graph={complete:true,document_id:'doc',workflow_ref:r.workflow_ref,
   nodes:[{ref:r.target.ref,type:'integration.rest_request'}],links:[{source:'source',output:0,target:'rest',input:0}]};
  const operation={id:r.operation_id,parameters:r,nodeTargetAdapter:{observe:async()=>graph}};
  const support=createRestRequestNodeSupport({targetOrigin:'https://loginom.invalid',targetBuild:build});
  const drivers=support.nodeApplyDriverFactory({operation,now:Date.now,onRecord:async e=>e,receiptOptions:()=>({}),
   execute:async()=>{throw Error('connection validation reached');}});
  await assert.rejects(drivers.beforeTarget({deadline:Date.now()+60000}),source==='source'?/connection validation reached/:/different raw source/);
  assert.equal(operation.restQueryEncoder,undefined);
 }
});

test('normalization cannot rebind a replaced native node with the same rendered graph',async()=>{
 const page=await restSavePage([true,false]),reopen=page.onReopen;
 page.onReopen=()=>{reopen();page.model.FDiagram.FNodes.FCollection.find(n=>n.FGuid==='source').FGuid='replacement';};
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
 assert.equal(result.trace.find(e=>e.event==='reopened_package_observed').graph_matches,false);
 assert.equal(result.trace.some(e=>e.event==='save_continuations_observed'),false);
});

for(const icon of ['bg-vendor-icon-linregression','bg-vendor-icon-clusterization','bg-vendor-icon-condition','bg-vendor-icon-datatovariables'])for(const action of ['package.save_checkpoint','package.save_as'])for(const modified of [[true,false],[false],[true,true]])
test('Save normalizes an observed dirty node type exactly once: '+icon+' '+action+' '+modified,async()=>{
 const page=await restSavePage(modified,false);
 page.model.FDiagram.FNodes.FCollection.forEach((node,i)=>{node.FIconCls=['bg-vendor-icon-importtextfile','bg-vendor-icon-sorting','bg-vendor-icon-exporttextfile'][i];});
 page.model.FDiagram.FNodes.FCollection[1].FIconCls=icon;
 const outcome=await run(page,action,{path:'/user/data/packages/plain.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,modified.at(-1)?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(outcome));
 assert.equal(page.saveWrites,modified[0]?2:1);
 assert.equal(page.events.filter(e=>e==='package_closed').length,1);
 assert.equal(page.events.filter(e=>e==='package_reopened').length,1);
 const event=outcome.trace.find(e=>e.event==='rest_package_normalization');
 assert.equal(event.modified_before,modified[0]);assert.equal(event.modified_after,modified.at(-1));
 assert.equal(event.additional_save,modified[0]);
 if(modified.at(-1)){
  assert.ok(page.modifiedReads>modified.length);assert.match(outcome.error.message,/REST_PACKAGE_NORMALIZATION_STILL_MODIFIED/);
 }else {
  assert.equal(page.modifiedReads,modified.length);
  assert.equal(outcome.output.reopened,true);
  validateActionParameters(actions.get(action).output_schema,outcome.output);
  if(action==='package.save_checkpoint')assert.equal(outcome.output.workflow_continuations[0].workflow_ref.workflow_id,'workflow');
 }
});

for(const icon of ['bg-vendor-icon-restclient','bg-vendor-icon-importtextfile','bg-vendor-icon-calcdata','bg-vendor-icon-sorting'])
test('ordinary checkpoint avoids reopening without an observed dirty node type: '+icon,async()=>{
 const page=await restSavePage([true,true],false);
 page.model.FDiagram.FNodes.FCollection[0].FIconCls=icon;
 const outcome=await run(page,'package.save_checkpoint',{path:'/user/data/packages/plain.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
 assert.equal(page.saveWrites,1);assert.equal(page.modifiedReads,0);
 assert.equal(page.events.includes('package_closed'),false);assert.equal(outcome.output.reopened,false);
 assert.equal(page.events.includes('package_reopened'),false);
 assert.equal(outcome.trace.some(e=>e.event==='rest_package_normalization'),false);
});

for(const [input,reopened] of [['importtextfile',false],['sorting',true],['mixed',true],['foreign',true]])
test('checkpoint preserves the active grouping result only with proven Text Import inputs: '+input,async()=>{
 const page=await restSavePage([false],false);
 const diagram=page.model.FDiagram;
 const [source,group,sort]=diagram.FNodes.FCollection;
 source.FIconCls='bg-vendor-icon-'+(input==='sorting'?'sorting':'importtextfile');
 group.FIconCls='bg-vendor-icon-groupdata';
 sort.FIconCls='bg-vendor-icon-sorting';
 const link=(from,to)=>({FSourcePort:{parent:from},FTargetPort:{parent:to}});
 diagram.FLinks={FCollection:[link(source,group),link(group,sort)]};
 if(input==='mixed')diagram.FLinks.FCollection.push(link(sort,group));
 if(input==='foreign')diagram.FLinks.FCollection.push(link({},group));
 const tab=page.tabTid;
 const saved=await run(page,'package.save_checkpoint',{path:'/user/data/packages/grouping.lgp',conflict_policy:'fail'});
 assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));
 assert.equal(saved.output.reopened,reopened);
 assert.equal(saved.output.workflow_preserved,!reopened);
 assert.equal(page.tabTid===tab,!reopened);
 assert.equal(page.saveWrites,1);
});

for(const action of ['package.save_checkpoint','package.save_as'])for(const modified of [[true,false],[false],[true,true]])
test('grouping uses the existing guarded normalization only after dirty reopen: '+action+' '+modified,async()=>{
 const page=await restSavePage(modified,false);
 page.model.FDiagram.FNodes.FCollection[0].FIconCls='bg-vendor-icon-groupdata';
 const outcome=await run(page,action,{path:'/user/data/packages/grouping.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,modified.at(-1)?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(outcome));
 assert.equal(page.events.filter(e=>e==='package_closed').length,1);
 assert.equal(page.events.filter(e=>e==='package_reopened').length,1);
 assert.equal(page.saveWrites,modified[0]?2:1);
 const event=outcome.trace.find(e=>e.event==='rest_package_normalization');
 assert.equal(event.modified_before,modified[0]);assert.equal(event.modified_after,modified.at(-1));
 if(modified.at(-1)){
  assert.ok(page.modifiedReads>modified.length);assert.match(outcome.error.message,/REST_PACKAGE_NORMALIZATION_STILL_MODIFIED/);
 }else {
  assert.equal(page.modifiedReads,modified.length);
  assert.equal(outcome.output.reopened,true);
  validateActionParameters(actions.get(action).output_schema,outcome.output);
  if(action==='package.save_checkpoint')assert.equal(outcome.output.workflow_continuations[0].workflow_ref.workflow_id,'workflow');
 }
});

test('saved continuation returns current navigation with the same native workflow and original binding',async()=>{
 const {page}=await continuationPage();
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/continued.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 validateActionParameters(actions.get('package.save_checkpoint').output_schema,result.output);
 const [continuation]=result.output.workflow_continuations;assert.equal(continuation.document_id,'doc');
 assert.equal(continuation.workflow_ref.workflow_id,'workflow');assert.equal(continuation.previous_workflow_ref.workflow_id,'workflow');
 assert.equal(continuation.previous_workflow_ref.navigation_path[2].label,'Draft');assert.equal(continuation.workflow_ref.navigation_path[2].label,'Saved');
 assert.equal(continuation.workflow_ref.tab_tid,continuation.previous_workflow_ref.tab_tid);
});

test('the next node step accepts the issued continuation after a keep-open Save',async()=>{
 const page=await restSavePage([false],false);
 const {session_id:sessionId,origin}=page.storageBinding;
 const connection=page.app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
 const receipt=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 receipt.crumbs=page.context.document.querySelectorAll(`[data-tid^="${page.prefix};cnrNaviMode;b.s_"]`)
  .map(element=>({tid:element.tid,label:element.textContent}));
 receipt.stepSession={connection,nativeSession:connection.Session,account:connection.UserName,
  remote:connection.FRemoteSession,local:connection.FSession};
 page.context.location.pathname='/';
 const path='/user/data/packages/continued.lgp';
 const saved=await run(page,'package.save_checkpoint',{path,conflict_policy:'fail'});
 assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved));
 assert.equal(saved.output.reopened,false);
 const [continuation]=saved.output.workflow_continuations;
 const step=async workflow_ref=>(await page.execute(makeWorkspaceStepCode({loginomUrl:origin,build,sessionId,
  workflowRef:{document_id:continuation.document_id,...workflow_ref},readGraph,types:{}}))).output;
 const next=await step(continuation.workflow_ref);
 assert.equal(next.status,'READY',next.reason);
 assert.equal(next.package_ref.path,path);
 assert.deepEqual(next.workflow_ref,continuation.workflow_ref);
 assert.equal((await step(continuation.previous_workflow_ref)).reason,'WORKFLOW_CHANGED');
});

test('saved continuation ends at its native workflow after a visible ExportCSV breadcrumb',async()=>{
 const {page}=await continuationPage();page.continuationSuffix='ExportCSV';
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/exported.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 const [continuation]=result.output.workflow_continuations;
 assert.equal(continuation.previous_workflow_ref.navigation_path.at(-1).label,'Workflow');
 assert.equal(continuation.workflow_ref.navigation_path.at(-1).label,'Workflow');
 assert.equal(page.events.includes('package_closed'),false);assert.equal(page.events.includes('package_reopened'),false);
});

test('saved continuation refuses ambiguous native workflow breadcrumbs before Save',async()=>{
 const {page,flow}=await continuationPage();page.continuationSuffix='ExportCSV';
 const getCmp=page.context.Ext.getCmp;
 page.context.Ext.getCmp=id=>{const component=getCmp(id);if(id==='save-crumb-5')component._node.data.node=flow;return component;};
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/ambiguous.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'FAILED',JSON.stringify(result));
 assert.equal(result.effect_possible,false);assert.equal(page.storage.size,0);
 assert.equal(result.trace.some(row=>row.event==='save_requested'),false);
});

test('saved continuation refuses missing or foreign workflow breadcrumbs before Save',async()=>{
 for(const mode of ['missing','missing_component','foreign_workflow','foreign_dom']){
  const {page}=await continuationPage(),query=page.context.document.querySelectorAll,getCmp=page.context.Ext.getCmp;
  if(mode==='missing')page.context.document.querySelectorAll=selector=>query(selector).filter(e=>e.id!=='save-crumb-4');
  page.context.Ext.getCmp=id=>{const component=getCmp(id);if(id!=='save-crumb-4')return component;
   if(mode==='missing_component')return undefined;
   if(mode==='foreign_workflow')component._node.data.node=new page.app.WorkFlowTreeNode();
   if(mode==='foreign_dom')component.el.dom={};return component;};
  const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/refused.lgp',conflict_policy:'fail'});
  assert.equal(result.status,'FAILED',mode+JSON.stringify(result));assert.match(result.error.message,/workflow breadcrumb unavailable/);
  assert.equal(result.effect_possible,false);assert.equal(page.storage.size,0);assert.equal(result.trace.some(row=>row.event==='save_requested'),false);
 }
});

test('saved continuation retains hidden ancestors before its native workflow',async()=>{
 const {page}=await continuationPage();page.hiddenAncestors=true;page.continuationSuffix='ExportCSV';
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/hidden.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 const [continuation]=result.output.workflow_continuations;
 assert.deepEqual(continuation.previous_workflow_ref.navigation_path.map(e=>e.label),['Server','Packages','Draft','Module','Workflow']);
 assert.deepEqual(continuation.workflow_ref.navigation_path.map(e=>e.label),['Server','Packages','Saved','Module','Workflow']);
});

test('saved continuation refreshes a parent hidden by a long saved name through the owned Up control',async()=>{
 const {page}=await continuationPage();page.hiddenSaveParent=true;
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/'+ 'д'.repeat(137)+'.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.equal(result.output.save_completed,true);
 assert.ok(result.trace.some(row=>row.event==='saved_navigation_parent_entered'&&row.via==='up'));
 assert.equal(page.events.includes('package_closed'),false);
});

test('saved continuation refuses changed parent labels and unavailable or foreign Up controls',async()=>{
 for(const mode of ['visible_label','hidden_label','missing_up','disabled_up','foreign_up','descendant']){
  const {page,flow,card}=await continuationPage();page.hiddenSaveParent=mode!=='visible_label';
  if(mode==='descendant'){const save=page.save.bind(page);page.save=()=>{save();card.Controller.Node.data.node={ParentNode:flow};};}
  page.missingSaveUp=mode==='missing_up';
  const locator=page.locator.bind(page);
  page.locator=query=>{const control=locator(query);if(query.endsWith('Saved>Module"]')&&mode.endsWith('label')){
   control.innerText=async()=> 'Foreign module';control.evaluate=async()=> 'Foreign module';
  }return control;};
  const getCmp=page.context.Ext.getCmp;
  page.context.Ext.getCmp=id=>{const component=getCmp(id);if(id==='save-up'){
   if(mode==='disabled_up')component.disabled=true;
   if(mode==='foreign_up')component.el.dom={};
  }return component;};
  const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/refused-parent.lgp',conflict_policy:'fail'});
  assert.equal(result.status,'AMBIGUOUS',mode+JSON.stringify(result));
  assert.equal(result.trace.some(row=>row.event==='saved_navigation_parent_entered'),false,mode);
  assert.equal(page.events.includes('package_closed'),false,mode);
 }
});

test('JavaScript saver drives real save capability twice through verified navigation changes', async () => {
 const {page}=await continuationPage();page.clock=Date.now();
 const storage='/jsteach/js-g2-9150c962-ad60-4cd4-a13e-bcba89b982d8';
 const pinnedActions=new Map(actions);
 pinnedActions.set('package.save_checkpoint',javascriptPersistenceSaveAction(actions.get('package.save_checkpoint'),storage));
 const engine=runtime(page,{pinned:{actions:pinnedActions,selectors,pins:{},compatibility:{loginom_build:build}}});
 const prepared={status:'READY',document_id:'doc',package_ref:{persisted:false},workflow_ref:{
   workflow_id:'workflow',prefix:page.prefix,tab_tid:page.tabTid,
   navigation_path:page.elements().filter(e=>['save_crumb','save_nav_parent'].includes(e.kind)).map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent})),
 }};
 const evidence=[];
 const saver=createJavascriptPersistenceSaver({runtime:engine,storage,prepared,deadline:Date.now()+60000,record:async row=>{evidence.push(row);}});
 const first=await saver.save(1);
 assert.equal(first.workflow_ref.navigation_path[2].label,'Saved');
 page.nodes[0].label='Changed';
 const last=await saver.save(2);
 assert.equal(last.path,first.path);
 assert.equal(page.storage.size,1);
 assert.equal(page.storage.get(last.path).nodes[0].label,'Changed');
 assert.equal(last.receipt.output.persisted_content_verified,false);
 assert.deepEqual(evidence.filter(row=>row.phase==='persistence_save_reserved').map(row=>row.parameters.conflict_policy),['fail','replace']);
 assert.equal(page.events.includes('package_closed'),false);
});

test('saved continuation refuses a different native package even at the same path',async()=>{
 const {page,flow}=await continuationPage(),save=page.save.bind(page);
 page.save=()=>{save();flow.ParentNode=new page.app.PackageTreeNode();};
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/continued.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'AMBIGUOUS');assert.match(result.error.message,/native identity changed/);
});

test('save waits for requested reopened tab while another package remains visible',async()=>{
 const page=linkPage(),click=page.click.bind(page),other={prefix:'MF;TF-9',tabTid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-9',packagePath:'/user/data/other.lgp'};
 page.click=async item=>{await click(item);if(item.symbol==='packages.close')Object.assign(page,other,{active:true});};
 let pending,waits=0;
 page.onReopen=()=>{pending={prefix:page.prefix,tabTid:page.tabTid,packagePath:page.packagePath};Object.assign(page,other);};
 const wait=page.waitForTimeout.bind(page);page.waitForTimeout=async ms=>{await wait(ms);if(pending&&++waits===2){Object.assign(page,pending);pending=null;}};
 const outcome=await run(page,'package.save_as',{path:'/user/data/packages/multiple.lgp',conflict_policy:'fail'});
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome.error));assert.equal(waits,2);
 assert.equal(page.events.filter(e=>e==='package_reopened').length,1);
});

for(const label of ['Дубликаты;_in:_Key','Дубликаты;Graph;_in:_Key'])
test('save/reopen graph proof retains links with semicolons in automatic node labels: '+label,async()=>{
  const page=linkPage();page.nodes[1].label=label;
  page.edges=['Источник|Output_Data-0|'+label+'|Input_Data-0'];
  const saved=await run(page,'package.save_as',{path:'/user/data/packages/semicolon.lgp',conflict_policy:'fail'});
  assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved.error));
  const proof=saved.trace.find(e=>e.event==='postcondition_verified');
  assert.equal(proof.graph.links.length,1);
  const changed=linkPage();changed.nodes[1].label=label;changed.edges=[...page.edges];changed.onReopen=p=>{p.edges=[];};
  const lost=await run(changed,'package.save_as',{path:'/user/data/packages/lost-link.lgp',conflict_policy:'fail'});
  assert.equal(lost.status,'AMBIGUOUS');
});


test('overwrite waits for native Save As menu dismissal before reopening its Close command', async()=>{
 const page=linkPage(),path='/user/data/packages/overwrite-race.lgp';
 page.storage.set(path,{nodes:[],edges:[]});
 const click=page.click.bind(page),wait=page.waitForTimeout.bind(page);let hiddenAt=null;const clicks=[];
 page.click=async item=>{
  const wasOpen=page.menu;clicks.push(item.symbol);await click(item);
  if(item.symbol==='packages.menu')page.menu=!wasOpen;
  if(item.symbol==='packages.save_as')page.menu=true;
  if(item.symbol==='message.yes'){page.menu=true;hiddenAt=page.clock+400;}
 };
 page.waitForTimeout=async ms=>{await wait(ms);if(hiddenAt!==null&&page.clock>=hiddenAt){page.menu=false;hiddenAt=null;}};
 const outcome=await run(page,'package.save_as',{path,conflict_policy:'replace'});
 assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome.error));
 assert.equal(clicks.filter(s=>s==='message.yes').length,1);
 assert.equal(clicks.filter(s=>s==='packages.close').length,1);
 assert.equal(clicks.filter(s=>s==='packages.open').length,1);
 assert.ok(outcome.trace.findIndex(e=>e.event==='save_flow_completed')>outcome.trace.findIndex(e=>e.event==='overwrite_confirmed'));
 assert.equal(outcome.output.reopened,true);
});

test('save/reopen waits for Save As completion before toggling the menu and for its Close command',async()=>{
 for(const delayed of ['save-menu','close-command']){
  const page=linkPage(),click=page.click.bind(page),wait=page.waitForTimeout.bind(page),elements=page.elements.bind(page);
  let hideAt=null,closeAt=null,saved=false,saveClicks=0,closeClicks=0;
  page.click=async item=>{const wasMenu=page.menu;await click(item);
   if(item.symbol==='packages.menu'){
    if(wasMenu)page.menu=false;
    if(saved&&delayed==='close-command'&&!page.events.includes('package_closed'))closeAt=page.clock+300;
   }
   if(item.symbol==='packages.save_as'){saveClicks++;if(delayed==='save-menu')page.menu=true;}
   if(item.symbol==='file_dialog.confirm'&&!saved){saved=true;if(delayed==='save-menu')hideAt=page.clock+400;}
   if(item.symbol==='packages.close')closeClicks++;
  };
  page.waitForTimeout=async ms=>{await wait(ms);if(hideAt!==null&&page.clock>=hideAt){page.menu=false;hideAt=null;}};
  page.elements=()=>{const all=elements();return closeAt!==null&&page.clock<closeAt?all.filter(e=>e.symbol!=='packages.close'):all;};
  const out=await run(page,'package.save_as',{path:'/user/data/packages/awaited-reopen.lgp',conflict_policy:'fail'});
  assert.equal(out.status,'SUCCEEDED',delayed+': '+JSON.stringify(out.error));assert.equal(out.output.reopened,true);
  assert.equal(saveClicks,1);assert.equal(closeClicks,1);assert.deepEqual(page.events.filter(e=>e.startsWith('package_')),['package_closed','package_reopened']);
 }
});

test('host lifecycle distinguishes an active operation from retained uncertainty', async () => {
  for (const ambiguous of [false, true]) {
    const page = new Page(); page.failDrag = ambiguous;
    const entered = Promise.withResolvers(), resume = Promise.withResolvers();
    const engine = runtime(page, { onRecord: async record => {
      if (record.phase === 'prepared') { entered.resolve(); await resume.promise; }
    } });
    assert.equal(engine.hasActiveWork(), false);
    assert.equal(engine.hasUnsettledWork(), false);
    const work = engine.run('node.add', nodeParameters, { operationId: 'host-lifecycle' });
    await entered.promise;
    assert.equal(engine.hasActiveWork(), true);
    assert.equal(engine.hasUnsettledWork(), true);
    resume.resolve();
    assert.equal((await work).status, ambiguous ? 'AMBIGUOUS' : 'SUCCEEDED');
    assert.equal(engine.hasActiveWork(), ambiguous);
    assert.equal(engine.hasUnsettledWork(), ambiguous);
  }
});

test('Save-copy before the first node read retains the prepared native workflow and refreshes navigation',async()=>{
 const {page,flow}=await continuationPage(),receipt=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 receipt.crumbs=page.elements().filter(e=>['save_crumb','save_nav_parent'].includes(e.kind))
   .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
 receipt.stepWorkflowNode=flow;
 delete receipt.nodeTargetWorkflowNode;
 const returnToWorkflow=page.afterDoubleClick;
 page.afterDoubleClick=async()=>{
  await returnToWorkflow();
  page.packagePath='user\\data\\packages\\\\copied-before-read.lgp';
 };
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/copied-before-read.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 const [continuation]=result.output.workflow_continuations;
 assert.ok(continuation,'an unopened prepared workflow must not disappear from Save continuations');
 assert.equal(receipt.nodeTargetWorkflowNode,flow);
 assert.equal(continuation.previous_workflow_ref.navigation_path[2].label,'Draft');
 assert.equal(continuation.workflow_ref.navigation_path[2].label,'Saved');
 assert.ok(result.trace.some(row=>row.event==='saved_navigation_workflow_returned'));
 assert.equal(page.events.includes('package_closed'),false);
});
for(const fault of ['package','crumb','missing crumbs','workflow class'])
test('unread prepared Save-copy rejects a changed initial binding: '+fault,async()=>{
 const {page}=await continuationPage(),receipt=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 delete receipt.nodeTargetWorkflowNode;
 receipt.crumbs=page.elements().filter(e=>['save_crumb','save_nav_parent'].includes(e.kind))
   .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
 if(fault==='package')receipt.packageNode=new page.app.PackageTreeNode();
 if(fault==='crumb')receipt.crumbs[2].tid='foreign';
 if(fault==='missing crumbs')delete receipt.crumbs;
 if(fault==='workflow class')delete page.app.WorkFlowTreeNode;
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/must-not-save.lgp',conflict_policy:'fail'});
 assert.notEqual(result.status,'SUCCEEDED');
 assert.equal(page.storage.size,0,'reject before Save');
 assert.equal(receipt.nodeTargetWorkflowNode,undefined);
});

test('unread prepared Save-copy rejects a different native workflow with identical breadcrumbs',async()=>{
 const {page,flow,card}=await continuationPage(),receipt=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 receipt.crumbs=page.elements().filter(e=>['save_crumb','save_nav_parent'].includes(e.kind))
   .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
 receipt.stepWorkflowNode=flow;
 delete receipt.nodeTargetWorkflowNode;
 const replacement=new page.app.WorkFlowTreeNode();replacement.ParentNode=flow.ParentNode;
 card.Controller.Node.data.node=replacement;
 const getCmp=page.context.Ext.getCmp;
 page.context.Ext.getCmp=id=>{
  const component=getCmp(id);
  if(id==='save-crumb-4')component._node.data.node=replacement;
  return component;
 };
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/must-not-save.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'FAILED');
 assert.match(result.error.message,/initial native identity changed/);
 assert.equal(result.effect_possible,false);
 assert.equal(page.storage.size,0);
});

test('keep-open Save does not publish breadcrumbs if the destination changes during navigation refresh',async()=>{
 const {page}=await continuationPage(),receipt=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 const originalCrumbs=page.elements().filter(e=>['save_crumb','save_nav_parent'].includes(e.kind))
   .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
 receipt.crumbs=originalCrumbs;
 const returnToWorkflow=page.afterDoubleClick;
 page.afterDoubleClick=async()=>{
  await returnToWorkflow();
  page.packagePath='/user/data/packages/foreign.lgp';
 };
 const result=await run(page,'package.save_checkpoint',{path:'/user/data/packages/refresh-race.lgp',conflict_policy:'fail'});
 assert.equal(result.status,'AMBIGUOUS');
 assert.match(result.error.message,/destination changed while refreshing navigation/i);
 assert.equal(result.effect_possible,true);
 assert.ok(result.trace.some(row=>row.event==='saved_navigation_workflow_returned'));
 assert.deepEqual(receipt.crumbs,originalCrumbs);
});

for(const change of ['link','namespace and link','namespace'])
test('keep-open Save records both graphs on navigation return with changed '+change,async()=>{
 const {page}=await continuationPage(),receipt=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 const originalCrumbs=page.elements().filter(e=>['save_crumb','save_nav_parent'].includes(e.kind))
   .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
 receipt.crumbs=structuredClone(originalCrumbs);
 const returnToWorkflow=page.afterDoubleClick;
 page.afterDoubleClick=async()=>{
  await returnToWorkflow();
  if(change.includes('namespace'))page.graphPrefix='MF;TF-9';
  if(change.includes('link'))addLinkToActiveGraph(page);
 };
 const path='/user/data/packages/return-graph-race.lgp';
 const result=await run(page,'package.save_checkpoint',{path,conflict_policy:'fail'});
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.error.message,change.includes('namespace')
  ? 'Native graph binding changed after preflight' : 'Saved graph changed while refreshing navigation');
 assert.equal(result.effect_possible,true);
 assert.deepEqual(page.storage.get(path).edges,[]);
 assert.deepEqual(receipt.crumbs,originalCrumbs);
 const mismatch=result.trace.find(event=>event.event==='saved_graph_mismatch');
 assert.ok(mismatch);
 assert.equal(mismatch.stage,'navigation_refresh');
 assert.deepEqual(mismatch.expected_graph.links,[]);
 assert.equal(mismatch.expected_native_prefix,'MF;TF-1;Graph;');
 assert.equal(mismatch.actual_native_prefix,(page.graphPrefix??page.prefix)+';Graph;');
 assert.deepEqual(mismatch.actual_graph,{...mismatch.expected_graph,
  links:change.includes('link')?[unboundSaveLink]:[]});
});

const privateGraphCaption='https://example.invalid/data?token=fixture-caption-token-4821';
const fixtureBearer='fixture-bearer-8135';
const bearerCaption='Bearer '+fixtureBearer;
const unboundGuidLikeCaption='@caption-guid:unconfirmed-caption-fixture';
const fixturePortOwner='fixture-port-owner-7192';
const overlappingCaption='Источник;'+fixturePortOwner;
for(const [kind,caption] of [
 ['token',privateGraphCaption],['plain','Клиенты'],['missing port',privateGraphCaption],['recovered receipt',privateGraphCaption],
 ['visible bearer',bearerCaption],['missing source',bearerCaption],['missing target',bearerCaption],
 ['unbound missing port',bearerCaption],['unbound recovered receipt',bearerCaption],['unbound GUID-like caption',unboundGuidLikeCaption],
 ['unbound overlapping owner',overlappingCaption],
])
test('keep-open Save journals a navigation return mismatch with a masked native caption: '+kind,async t=>{
 const {page}=await continuationPage();
 const unbound=kind.startsWith('unbound ');
 const overlappingOwner=kind==='unbound overlapping owner';
 const missingPort=kind.endsWith('missing port')||kind==='unbound recovered receipt'||overlappingOwner;
 const recoverReceipt=kind.endsWith('recovered receipt');
 const visiblePorts=missingPort?(unbound?['Output_Data-1']:[]):['Output_Data-0'];
 const missingSource=kind==='missing source',missingNode=missingSource||kind==='missing target';
 const incomplete=missingPort||missingNode;
 // Loginom converts spaces in the caption to underscores in graph TIDs.
 const captionTid=caption.replaceAll(' ','_');
 const receipt=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 const originalCrumbs=page.elements().filter(e=>['save_crumb','save_nav_parent'].includes(e.kind))
  .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
 receipt.crumbs=structuredClone(originalCrumbs);
 const directory=await mkdtemp(join(tmpdir(),'save-caption-journal-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 let lostReply=false;
 const engine=runtime(page,{
  onRecord:createExecutionJournal({directory,metadata:{sessionId:'save-session'}}),
  execute:async code=>{
   const outcome=await page.execute(code);
   if(recoverReceipt&&!lostReply&&outcome.trace.some(event=>event.event==='saved_graph_mismatch')){
    lostReply=true;
    throw Error('Lost Save response');
   }
   return outcome;
  },
 });
 const returnToWorkflow=page.afterDoubleClick;
 page.afterDoubleClick=async()=>{
  await returnToWorkflow();
  if(missingNode){
   page.edges.push(missingSource?captionTid+'|Output_Data-0|Приёмник|Input_Data-0'
    :'Источник|Output_Data-0|'+captionTid+'|Input_Data-0');
   return;
  }
  // The GUID-bound node appears only after Save, so no earlier evidence names it.
  page.addNode(captionTid,256,256,visiblePorts);
  page.edges.push(captionTid+'|Output_Data-0|Приёмник|Input_Data-0');
  if(unbound)return;
  const diagram=page.model.FDiagram,graph=diagram.FmxGraph.container;
  graph.children=page.elements().find(element=>element.symbol==='workflow.graph').children;
  for(const child of graph.children)child.parentElement=graph;
  const node={FGuid:'caption-guid',FIconCls:'source',FCell:{}};
  node.FLabel={FRawValue:caption,parent:node,FCell:{parent:node.FCell}};
  diagram.FNodes={FCollection:[node]};
  // Each graph read renders a fresh container; resolve the shape in the current one.
  diagram.FmxGraph.view.getState=()=>({shape:{node:diagram.FmxGraph.container.children
   .find(element=>element.tid===page.prefix+';Graph;'+captionTid)}});
 };
 const saved=await engine.run('package.save_checkpoint',{path:'/user/data/packages/caption-trace.lgp',conflict_policy:'fail'},{operationId:'caption-save'});
 assert.equal(saved.status,'AMBIGUOUS',JSON.stringify(saved));
 assert.equal(saved.effect_possible,true);
 assert.deepEqual(receipt.crumbs,originalCrumbs);
 if(recoverReceipt){
  assert.equal(saved.error.code,'BROWSER_CALL_UNCERTAIN');
  await engine.inspect({operationId:'caption-save'});
 }else{
  assert.equal(saved.error.message,incomplete?'Graph link endpoint is absent from its node port snapshot'
   :'Saved graph changed while refreshing navigation');
 }
 const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
 const secret=overlappingOwner?fixturePortOwner
  :caption===bearerCaption?fixtureBearer:unbound?unboundGuidLikeCaption:'fixture-caption-token-4821';
 assert.deepEqual({trace:JSON.stringify(saved.trace).includes(secret),journal:journal.includes(secret)},
  {trace:false,journal:false},'Save must not disclose the caption credential');
 const journaled=journal.trim().split('\n').map(line=>JSON.parse(line))
  .find(entry=>entry.phase===(recoverReceipt?'receipt_recovered':'completed'));
 assert.equal(journaled?.outcome.status,'AMBIGUOUS');
 for(const trace of recoverReceipt?[journaled.outcome.trace]:[saved.trace,journaled.outcome.trace]){
  const mismatch=trace.find(event=>event.event==='saved_graph_mismatch');
  assert.ok(mismatch,'Save must record both graphs before refusing to publish navigation');
  assert.equal(mismatch.stage,'navigation_refresh');
  assert.deepEqual(mismatch.expected_graph,unboundSaveGraph);
  assert.equal(mismatch.incomplete_link_endpoints??false,incomplete);
  if(missingNode){
   assert.deepEqual(mismatch.actual_graph,{...mismatch.expected_graph,links:[missingSource
    ?'[redacted]|Output_Data-0|[node 2]|Input_Data[0]'
    :'[node 1]|Output_Data[0]|[redacted]|Input_Data-0']});
   continue;
  }
  const key=unbound?'[node 3]':mismatch.actual_graph.nodes.find(node=>node.startsWith('@caption-guid:'));
  assert.ok(key,JSON.stringify(mismatch.actual_graph));
  assert.deepEqual(new Set(mismatch.actual_graph.nodes),new Set([...unboundSaveGraph.nodes,key]));
  if(overlappingOwner)assert.deepEqual(mismatch.actual_graph.ports.find(port=>port.node_label==='[node 1]'),unboundSaveGraph.ports[0]);
  assert.deepEqual(mismatch.actual_graph.ports.find(port=>port.node_label===key)?.tids,visiblePorts.length?[key+';Output_Data[0]']:[]);
  assert.deepEqual(mismatch.actual_graph.links,[key+(missingPort?'|Output_Data-0':'|Output_Data[0]')+'|[node 2]|Input_Data[0]']);
  if(unbound)continue;
  if(kind==='plain')assert.equal(key,'@caption-guid:'+encodeURIComponent(caption));
  else if(kind==='visible bearer')assert.equal(decodeURIComponent(key.slice('@caption-guid:'.length)),'[redacted]');
  else assert.equal(new URL(decodeURIComponent(key.slice('@caption-guid:'.length))).searchParams.get('token'),'[redacted]');
 }
});

for(const lateLink of [false,true])
test('keep-open Save does not publish breadcrumbs if the graph changes at publication: '+(lateLink?'incomplete link':'new node'),async()=>{
 const {page}=await continuationPage(),receipt=page.context.__loginomDockPreparationV1.receipts.get('prepared');
 const originalCrumbs=page.elements().filter(e=>['save_crumb','save_nav_parent'].includes(e.kind))
   .map(e=>({tid:e.getAttribute('data-tid'),label:e.textContent}));
 receipt.crumbs=originalCrumbs;
 let returned=false;
 const returnToWorkflow=page.afterDoubleClick;
 page.afterDoubleClick=async()=>{await returnToWorkflow();returned=true;};
 const getCmp=page.context.Ext.getCmp;
 page.context.Ext.getCmp=id=>{
  const component=getCmp(id);
  if(returned&&id==='save-crumb-4'){
   returned=false;
   if(lateLink)page.edges.push('Источник|Output_Data-1|Приёмник|Input_Data-0');
   else page.addNode('Поздний_узел',600,104);
   const graph=page.model.FDiagram.FmxGraph.container;
   graph.children=page.elements().find(e=>e.symbol==='workflow.graph').children;
   for(const child of graph.children)child.parentElement=graph;
  }
  return component;
 };
 const path='/user/data/packages/graph-race.lgp';
 const result=await run(page,'package.save_checkpoint',{path,conflict_policy:'fail'});
 assert.equal(page.storage.get(path).nodes.length,2);
 assert.equal(page.storage.get(path).edges.length,0);
 assert.equal(page.nodes.length,lateLink?2:3);
 assert.equal(page.edges.length,lateLink?1:0);
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.error.message,lateLink?'Graph link endpoint is absent from its node port snapshot'
  :'Saved graph changed while refreshing navigation');
 assert.equal(result.effect_possible,true);
 assert.deepEqual(receipt.crumbs,originalCrumbs);
 const mismatch=result.trace.find(event=>event.event==='saved_graph_mismatch');
 assert.equal(mismatch?.stage,'publication');
 assert.deepEqual(mismatch.expected_graph,unboundSaveGraph);
 if(lateLink){
  assert.equal(mismatch.incomplete_link_endpoints,true);
  assert.deepEqual(mismatch.actual_graph,{...unboundSaveGraph,links:['[node 1]|Output_Data-1|[node 2]|Input_Data[0]']});
 }
});

for(const action of ['package.save_checkpoint','package.save_as'])test(action+' accepts the observed builtin without a Label;Label',async()=>{
  const page=linkPage();
  page.addNode('Переменные_сценария',0,0,['Output_Var-4']);
  page.nodes[1].ports.push('Input_Var-1');
  page.edges=['Переменные_сценария|Output_Var-4|Приёмник|Input_Var-1'];
  const elements=page.elements.bind(page);
  page.elements=()=>{
    const result=elements();
    for(const e of result)if(e.tid===(page.graphPrefix??page.prefix)+';Graph;Переменные_сценария;Label;Label')e.visible=false;
    return result;
  };
  const result=await run(page,action,{path:'/user/data/packages/unlabelled-variables.lgp',conflict_policy:'fail'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
});

// D12 (A10): Loginom captions «Замена (переменные)» with its variable label,
// «Замена_(перем.):_limit|Единственный». A '|' in an observed caption is data;
// the link TID splits only at the known caption and port.
const pipeCaption='Замена_(перем.):_limit|Единственный';
test('link selectors admit an observed caption with a vertical bar and verify the exact new link', async () => {
  const page = linkPage();
  page.nodes[0].label = pipeCaption;
  const parameters = { ...linkParameters(page), source_node: page.ref(pipeCaption) };
  const outcome = await run(page, 'link.create', parameters);
  assert.equal(outcome.status, 'SUCCEEDED', JSON.stringify(outcome.error));
  assert.equal(outcome.output.link_ref.tid, `${page.prefix};Graph;${pipeCaption}|Output_Data-0|Приёмник|Input_Data-1`);
  assert.equal(page.drops, 1);
});

for(const [source,target] of [[pipeCaption,'Приёмник'],['Источник','Приёмник|Output_Data-0|x']])
test('save/reopen graph proof retains a link whose caption contains a vertical bar: '+source+' → '+target,async()=>{
  const page=linkPage();page.nodes[0].label=source;page.nodes[1].label=target;
  page.edges=[source+'|Output_Data-0|'+target+'|Input_Data-0'];
  const saved=await run(page,'package.save_as',{path:'/user/data/packages/pipe.lgp',conflict_policy:'fail'});
  assert.equal(saved.status,'SUCCEEDED',JSON.stringify(saved.error));
  const proof=saved.trace.find(e=>e.event==='postcondition_verified');
  assert.deepEqual(proof.graph.links,[[source,'Output_Data[0]',target,'Input_Data[0]']]);
  const changed=linkPage();changed.nodes[0].label=source;changed.nodes[1].label=target;changed.edges=[...page.edges];changed.onReopen=p=>{p.edges=[];};
  const lost=await run(changed,'package.save_as',{path:'/user/data/packages/pipe-lost.lgp',conflict_policy:'fail'});
  assert.equal(lost.status,'AMBIGUOUS');
  assert.equal(lost.output.graph_matches,false);
  assert.deepEqual(lost.output.expected_graph.links,[[source,'Output_Data[0]',target,'Input_Data[0]']]);
  assert.deepEqual(lost.output.actual_graph.links,[]);
});

test('a dropped node beside a caption with a vertical bar reports its incident automatic link, not an unrelated change',async()=>{
  const page=new Page();page.addNode(pipeCaption,400,400,['Output_Data-0']);
  const link=pipeCaption+'|Output_Data-0|Текстовый_файл|Input_Data-0';
  page.onDrop=item=>{item.addNode('Текстовый_файл',104,104,['Input_Data-0']);item.edges.push(link);};
  const {expected_label,...parameters}=nodeParameters;
  const outcome=await run(page,'node.add',parameters);
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome.error));
  assert.deepEqual(outcome.output.auto_created_links,[page.prefix+';Graph;'+link]);
});

test('a draft the product saves by itself is not reopened, whatever its nodes; the agent\'s Save still normalizes it', async () => {
 for(const [operationId,reopened] of [['autosave:1',false],['save-result',true]]){
  const page=await restSavePage([false]);
  const engine=runtime(page,{getStorageBinding:()=>({...page.storageBinding,loginom_build:build})});
  const outcome=await engine.run('package.save_checkpoint',{path:'/user/data/packages/rest.lgp',conflict_policy:'fail'},{operationId});
  assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
  assert.equal(outcome.output.reopened,reopened);
  assert.equal(outcome.output.workflow_preserved,!reopened);
 }
});

// Loginom draws the two border nodes of a submodel without captions, and its nodes are linked to them.
function submodelPage(page) {
  const diagram = page.model.FDiagram, border = label => ({ FCell: { label } });
  page.addNode('Входной_узел', 40, 40, ['Output_Data-0']);
  page.addNode('Расчёт', 256, 40, ['Input_Data-0', 'Output_Data-0']);
  page.addNode('Выходной_узел', 512, 40, ['Input_Data-0']);
  page.edges.push('Входной_узел|Output_Data-0|Расчёт|Input_Data-0', 'Расчёт|Output_Data-0|Выходной_узел|Input_Data-0');
  for (const node of page.nodes) if (/ной_узел$/.test(node.label)) node.captionHidden = true;
  Object.assign(diagram, { FIsSubmodel: true, GenericInputNode: border('Входной_узел'), GenericOutputNode: border('Выходной_узел') });
  diagram.FmxGraph.view.getState = cell => ({ shape: { node: diagram.FmxGraph.container.children
    .find(element => element.tid === page.prefix + ';Graph;' + cell.label) } });
  return page;
}

// The prepared workflow owns the open tab and the native session, as after dock_prepare.
async function ownedSubmodelPage() {
  const page = submodelPage(await restSavePage([true, true, false]));
  const prepared = page.context.__loginomDockPreparationV1.receipts.get('prepared');
  const connection = page.app.Application.FInstance.FMainForm.FMapTree.FServerConnection;
  prepared.tab.isConnected = true;
  prepared.stepSession = { connection, nativeSession: connection.Session };
  return page;
}

test('an open submodel is saved in place although its border nodes have no captions, without closing the package', async () => {
  const page = await ownedSubmodelPage(), path = page.fileValue = page.packagePath = '/user/data/packages/submodel.lgp';
  const saved = await run(page, 'package.save_checkpoint', { path, conflict_policy: 'replace' });
  assert.equal(saved.status, 'SUCCEEDED', JSON.stringify(saved));
  assert.equal(saved.output.reopened, false);
  assert.equal(page.events.filter(event => event === 'native_save').length, 1);
  assert.equal(page.storage.get(path).edges.length, page.edges.length);
  const { links } = saved.trace.find(item => item.event === 'open_saved_package_observed').graph;
  assert.equal(links.filter(link => link.includes('Расчёт')).length, 2, JSON.stringify(links));
});

test('a link to a node that is neither shown nor a border of the submodel still refuses the save', async () => {
  const page = await ownedSubmodelPage(), path = page.fileValue = page.packagePath = '/user/data/packages/submodel.lgp';
  page.model.FDiagram.GenericInputNode = null;
  const refused = await run(page, 'package.save_checkpoint', { path, conflict_policy: 'replace' });
  assert.notEqual(refused.status, 'SUCCEEDED');
  assert.match(refused.error.message, /Graph link endpoint is absent/);
  assert.equal(page.storage.size, 0);
});

test('a save that renames or reopens the package is refused from an open submodel before any gesture', async () => {
  for (const [action, open, to] of [
    ['package.save_checkpoint', null, 'new'], ['package.save_checkpoint', 'old', 'new'], ['package.save_as', 'old', 'new'], ['package.save_as', 'old', 'old'],
  ]) {
    const page = await ownedSubmodelPage(), file = name => '/user/data/packages/' + name + '.lgp';
    page.packagePath = open && file(open);
    const refused = await run(page, action, { path: file(to), conflict_policy: 'fail' });
    assert.equal(refused.status, 'FAILED', JSON.stringify(refused));
    assert.equal(refused.effect_possible, false);
    assert.equal(refused.cleanup_complete, true);
    assert.match(refused.error.message, /A submodel is open.*direction:"leave"/s);
    // Under another name the save keeps the open file, so nothing may send it there.
    assert.equal(/in place/.test(refused.error.message), open === to);
    assert.equal(page.storage.size, 0);
    assert.deepEqual(page.events.filter(event => event === 'native_save'), []);
  }
});

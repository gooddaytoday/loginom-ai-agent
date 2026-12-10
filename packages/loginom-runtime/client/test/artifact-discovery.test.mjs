import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {discoverArtifactAndDownload,waitArtifactDiscoveryReady,makeArtifactDiscoveryDownloadCode} from '../lib/artifact-discovery.mjs';
function fixture(fault) {
 const moves=[],deadlines=[];let top=0,downloads=0,refreshes=0,waits=0,directoryReads=0,settlements=0,nativeChecks=0;
 const prefix='MF;TF-2',name='source.csv',fileTid=prefix+';FileStorageForm;colName_'+name;
 const snapshot={authenticated:true,origin:'https://test',loginom_build:'7.4.2',workflow_ref:{prefix},dom_epoch:{document:'doc',revision:1},
  active_tab_ref:'tab',package_identity:null,file_storage:{status:'observed',directory:'/user/dock-p3'},observation_root:{ref:'nav'},ui:{elements:[],masks:[],dialogs:[]}};
 const task={snapshot,artifact:{name,bytes:42,upload:{directory:'/user/dock-p3'}},expected_origin:'https://test',expected_build:'7.4.2',operation_id:'verify'};
 const staticListing=fault==='late_row'||fault==='missing_row';
 const owner={isConnected:true,scrollHeight:staticListing?500:2500,clientHeight:500,contains:e=>e===owner,
  getBoundingClientRect:()=>({x:0,y:100,width:800,height:500}),get scrollTop(){return top;},set scrollTop(v){moves.push(v);top=v;}};
 const state={observer:{takeRecords:()=>[]},epoch:'doc',revision:1};
 const context=vm.createContext({document:{querySelectorAll:()=>fault==='owner'?[{}]:[owner],elementFromPoint:()=>fault==='blocked'?{}:owner},getComputedStyle:()=>({display:'block',visibility:'visible'})});
 context[Symbol.for('loginom-dock.workspace-ui.identity.v1')]=state;
 const page={waitForTimeout:async()=>{waits++},locator:selector=>({count:async()=>fault==='refresh_duplicate'?2:1,isVisible:async()=>fault!=='refresh_hidden',isEnabled:async()=>fault!=='refresh_disabled'&&!(fault==='refresh_native_control'&&nativeChecks>0),
  click:async()=>{if(selector.includes('btnRefresh')){refreshes++;if(fault==='refresh_native_lost')throw Error('Lost Refresh response');}},elementHandle:async()=>({dispose:async()=>{},evaluate:async(fn,arg)=>{
   const result=vm.runInContext('('+fn.toString()+')',context)(owner,arg);
   if(fault==='lost_scroll')throw Error('Transport lost after movement');return result;
 }})})};
 const ui=async(p,options)=>{
  const s=structuredClone(snapshot);
  if(fault==='download_toast'&&downloads>0)assert.equal(options.download_toast_observation,true);
  if(options.root_ref==='nav')directoryReads++;
  if(fault?.startsWith('refresh_busy')&&directoryReads===2){
   s.ui.masks=[{kind:'busy',target_tid:prefix+';FileStorageForm',dialog_ref:null}];
   if(fault==='refresh_busy_foreign')s.ui.masks[0].target_tid='foreign';
  }
  if(fault==='refresh_busy_owner'&&directoryReads>=3)s.active_tab_ref='foreign';
  if(fault==='refresh_context'&&directoryReads>1||fault==='refresh_native_context'&&nativeChecks>0)s.active_tab_ref='foreign';
  if(fault==='directory'&&moves.length)s.file_storage.directory='/foreign';
  if(options.discover_roots&&(top>=1400||(fault==='empty'||fault==='late_row'||fault?.startsWith('refresh_busy')||fault?.startsWith('refresh_native'))&&refreshes>0)&&fault!=='absent')s.ui.elements=[{tid:fileTid,ref:'file'}];
  if(options.root_ref==='file')s.ui.elements=[{tid:fileTid,ref:'file',label:name,storage_entry:{bytes:fault==='pending_size'&&refreshes===0?0:42}}];
  return {status:'SUCCEEDED',output:s};
 };
 const download=async(p,t,read)=>{downloads++;
  if(fault==='download_toast')await read(p);assert.equal(t.file_ref,'file');assert.equal(t.snapshot.ui.elements[0].label,name);
  if(fault==='lost_download')throw Error('Lost downloader response');
  return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,trace:[{event:'download_saved'}]};};
 const ready=async(p,t,deadline,trace,minimum=null,refresh=null)=>{
  deadlines.push(deadline);
  if(trace.at(-1)?.event==='artifact_directory_settlement'){
   settlements++;
   if(fault==='refresh_busy_deadline')throw Error('DISCOVERY_READY_DEADLINE');
  }
  if(refresh)await refresh(async()=>{nativeChecks++;return fault!=='refresh_native_limit'&&(!fault?.startsWith('refresh_native')||nativeChecks>1);});
  if(fault==='readiness_timeout'||fault==='refresh_timeout'&&refreshes)throw Error('Readiness timeout');
  if(minimum!==null)assert.ok(refreshes>=minimum);
  return {load_count:refreshes,complete:staticListing,empty_native_store:(fault==='empty'||fault?.startsWith('refresh_'))&&refreshes===0};
 };
 return {run:()=>discoverArtifactAndDownload(page,task,ui,download,()=>{},ready),moves,deadlines,get settlements(){return settlements;},get downloads(){return downloads;},get refreshes(){return refreshes;},get waits(){return waits;}};
}
test('ready to same-owner busy to ready settles read-only then refreshes and downloads once',async()=>{
 const f=fixture('refresh_busy'),r=await f.run();assert.equal(r.status,'SUCCEEDED');assert.equal(f.settlements,1);
 assert.equal(f.refreshes,1);assert.equal(f.downloads,1);assert.equal(f.waits,0);assert.deepEqual(f.moves,[]);
 assert.equal(new Set(f.deadlines).size,1);
 assert.equal(r.trace.find(e=>e.event==='artifact_refresh_dispatch_preconditions').masks_count,0);
});
test('native busy preflight requires a fresh directory preflight before the only Refresh',async()=>{
 const f=fixture('refresh_native_busy'),r=await f.run();
 assert.equal(r.status,'SUCCEEDED');assert.equal(f.refreshes,1);assert.equal(f.downloads,1);
 assert.deepEqual(f.moves,[]);assert.equal(new Set(f.deadlines).size,1);
 assert.deepEqual(r.trace.filter(e=>e.event==='artifact_refresh_dispatch_preconditions').map(e=>e.attempt),[0,1]);
});
test('lost Refresh after native busy settlement remains ambiguous and is not retried',async()=>{
 const f=fixture('refresh_native_lost'),r=await f.run();
 assert.equal(r.status,'AMBIGUOUS');assert.equal(r.effect_possible,true);assert.equal(r.cleanup_complete,false);
 assert.equal(f.refreshes,1);assert.equal(f.downloads,0);
 assert.deepEqual(r.trace.filter(e=>e.event==='artifact_refresh_dispatch_preconditions').map(e=>e.attempt),[0,1]);
});
test('repeated pre-dispatch busy races exhaust a bounded preflight without a gesture',async()=>{
 const f=fixture('refresh_native_limit'),r=await f.run();
 assert.equal(r.status,'NOT_APPLIED');assert.equal(r.effect_possible,false);
 assert.equal(f.refreshes,0);assert.equal(f.downloads,0);
 assert.equal(r.trace.filter(e=>e.event==='artifact_refresh_dispatch_preconditions').length,16);
 assert.match(r.trace.at(-1).message,/PREFLIGHT_LIMIT/);
 assert.equal(new Set(f.deadlines).size,1);
});
test('new preflight after native settlement rechecks directory owner and Refresh control',async()=>{
 for(const fault of ['refresh_native_context','refresh_native_control']){
  const f=fixture(fault),r=await f.run();
  assert.equal(r.status,'NOT_APPLIED');assert.equal(r.effect_possible,false);
  assert.equal(f.refreshes,0);assert.equal(f.downloads,0);
  assert.match(r.trace.at(-1).message,fault.endsWith('context')?/CONTEXT_CHANGED/:/CONTROL_CHANGED/);
 }
});
test('busy settlement refuses changed owner, foreign mask or deadline without Refresh or download',async()=>{
 for(const fault of ['refresh_busy_owner','refresh_busy_foreign','refresh_busy_deadline']){
  const f=fixture(fault),r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.equal(r.effect_possible,false);
  assert.equal(f.refreshes,0);assert.equal(f.downloads,0);assert.deepEqual(f.moves,[]);assert.equal(new Set(f.deadlines).size,1);
  assert.equal(f.settlements,fault==='refresh_busy_foreign'?0:1);
 }
});
test('confirmed empty directory refreshes once then downloads without scrolling or fixed sleep',async()=>{
 const f=fixture('empty'),r=await f.run();assert.equal(r.status,'SUCCEEDED');assert.equal(f.refreshes,1);assert.equal(f.downloads,1);
 assert.deepEqual(f.moves,[]);assert.equal(f.waits,0);
});
test('Refresh refusal records the exact context or control precondition before any gesture',async()=>{
 for(const fault of ['refresh_context','refresh_duplicate','refresh_hidden','refresh_disabled']){
  const f=fixture(fault),r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.equal(f.refreshes,0);assert.equal(f.downloads,0);
  const reason=r.trace.find(e=>e.event==='artifact_refresh_refused');assert.equal(reason.reason,fault==='refresh_context'?'directory_context':'control_unavailable');
  if(fault==='refresh_context')assert.equal(r.trace.find(e=>e.event==='artifact_refresh_preconditions').tab_matches,false);
  else {const control=r.trace.find(e=>e.event==='artifact_refresh_control');assert.equal(control.count,fault==='refresh_duplicate'?2:1);
   if(fault==='refresh_hidden')assert.equal(control.visible,false);if(fault==='refresh_disabled')assert.equal(control.enabled,false);}
 }
});
test('readiness timeout before any gesture is no-effect; timeout after refresh remains ambiguous',async()=>{
 for(const fault of ['readiness_timeout','refresh_timeout']){
  const f=fixture(fault),r=await f.run();assert.equal(f.downloads,0);assert.deepEqual(f.moves,[]);
  assert.equal(r.status,fault==='readiness_timeout'?'NOT_APPLIED':'AMBIGUOUS');
  assert.equal(r.effect_possible,fault==='refresh_timeout');assert.equal(f.refreshes,fault==='refresh_timeout'?1:0);
 }
});
test('discovered download preserves the private toast observation when delegating the file read',async()=>{
 const f=fixture('download_toast'),r=await f.run();
 assert.equal(r.status,'SUCCEEDED');assert.equal(f.downloads,1);
});
test('private discovery reveals a buffered authorized row and delegates exactly one download',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.status,'SUCCEEDED');assert.deepEqual(f.moves,[700,1400]);assert.equal(f.downloads,1);
 assert.equal(r.trace.filter(e=>e.event==='artifact_discovery_scroll').length,2);assert.equal(r.trace.at(-1).event,'download_saved');
});
test('private discovery refreshes a cached pending row before downloading exact server-side bytes',async()=>{
 const f=fixture('pending_size'),r=await f.run();assert.equal(r.status,'SUCCEEDED');assert.equal(f.downloads,1);assert.ok(f.waits>=1);
 assert.equal(f.refreshes,1);
 assert.ok(r.trace.some(e=>e.event==='artifact_file_size_verified'&&e.bytes===42));
});
for(const fault of ['owner','blocked','directory','absent','lost_scroll','lost_download'])test('discovery preserves '+fault+' without another download',async()=>{
 const f=fixture(fault),r=await f.run();assert.notEqual(r.status,'SUCCEEDED');assert.ok(f.downloads<=1);
 if(['owner','blocked'].includes(fault)){assert.equal(r.effect_possible,false);assert.deepEqual(f.moves,[]);}
 if(['lost_scroll','lost_download'].includes(fault)){assert.equal(r.status,'AMBIGUOUS');assert.equal(r.cleanup_complete,false);}
});

test('discovery refreshes a nonempty directory when the uploaded row is late',async()=>{
 const f=fixture('late_row'),r=await f.run();
 assert.equal(r.status,'SUCCEEDED',r.error?.code);
 assert.equal(f.refreshes,1);
 assert.equal(f.downloads,1);
 assert.deepEqual(f.moves,[]);
 assert.equal(new Set(f.deadlines).size,1);
});

test('discovery refuses a missing row after one refresh of the complete directory',async()=>{
 const f=fixture('missing_row'),r=await f.run();
 assert.equal(r.error?.code,'DISCOVERY_FILE_NOT_FOUND');
 assert.equal(f.refreshes,1);
 assert.equal(f.downloads,0);
 assert.equal(r.cleanup_complete,true);
 assert.equal(new Set(f.deadlines).size,1);
});

test('host accepts a discovered reference only for the prepared document tab workflow and file',async()=>{
 const {verifiedDiscoveryReference}=await import('../lib/artifact-discovery.mjs');
 const artifact={name:'input.csv',upload:{directory:'/user/dock-p3'}};
 const binding={document:'doc',active_tab_ref:'tab',workflow_ref:{prefix:'MF;TF-2'}};
 const raw={output:{file_ref:'ui-file'},trace:[{event:'artifact_file_discovered',file_ref:'ui-file',file_tid:'MF;TF-2;FileStorageForm;colName_input.csv',
  directory:'/user/dock-p3',...binding}]};
 assert.equal(verifiedDiscoveryReference(artifact,binding,raw),'ui-file');
 for(const key of ['file_ref','file_tid','directory','document','active_tab_ref','workflow_ref']){
  const changed=structuredClone(raw);changed.trace[0][key]='foreign';assert.throws(()=>verifiedDiscoveryReference(artifact,binding,changed),/not bound/);
 }
 const duplicate=structuredClone(raw);duplicate.trace.push(duplicate.trace[0]);assert.throws(()=>verifiedDiscoveryReference(artifact,binding,duplicate));
 const hyphenArtifact={name:'lab3763-r5-cli-a.csv',upload:{directory:'/tid75-local-b'}};
 const hyphenRaw={output:{file_ref:'ui-file'},trace:[{event:'artifact_file_discovered',file_ref:'ui-file',file_tid:'MF;TF-2;FileStorageForm;colName_lab3763_r5_cli_a.csv',
  directory:'/tid75-local-b',...binding}]};
 assert.equal(verifiedDiscoveryReference(hyphenArtifact,binding,hyphenRaw,'7.5.0-beta+build.8672'),'ui-file');
 assert.throws(()=>verifiedDiscoveryReference(hyphenArtifact,binding,hyphenRaw,'7.4.2'),/not bound/);
 const raw74=structuredClone(hyphenRaw);raw74.trace[0].file_tid='MF;TF-2;FileStorageForm;colName_lab3763-r5-cli-a.csv';
 assert.equal(verifiedDiscoveryReference(hyphenArtifact,binding,raw74,'7.4.2'),'ui-file');
 assert.throws(()=>verifiedDiscoveryReference(hyphenArtifact,binding,raw74,'7.5.0-beta+build.8672'),/not bound/);
});

test('Studio 7.5 discovery matches FormatDataTid hyphenated filename and records exact file_tid',async()=>{
 const prefix='MF;TF-2',name='lab3763-r5-cli-a.csv',fileTid=prefix+';FileStorageForm;colName_lab3763_r5_cli_a.csv',studio='7.5.0-beta+build.8672';
 const snapshot={authenticated:true,origin:'https://test',loginom_build:studio,workflow_ref:{prefix},dom_epoch:{document:'doc',revision:1},
  active_tab_ref:'tab',package_identity:null,file_storage:{status:'observed',directory:'/tid75-local-b'},observation_root:{ref:'nav'},ui:{elements:[],masks:[],dialogs:[]}};
 const task={snapshot,artifact:{name,bytes:42,upload:{directory:'/tid75-local-b'}},expected_origin:'https://test',expected_build:studio,operation_id:'verify'};
 const ui=async(p,options)=>{
  const s=structuredClone(snapshot);
  if(options.discover_roots)s.ui.elements=[{tid:fileTid,ref:'file'}];
  if(options.root_ref==='file')s.ui.elements=[{tid:fileTid,ref:'file',label:name,storage_entry:{bytes:42}}];
  return {status:'SUCCEEDED',output:s};
 };
 let downloads=0;
 const download=async(p,t)=>{downloads++;assert.equal(t.file_ref,'file');return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,trace:[{event:'download_saved'}]};};
 const ready=async()=>({load_count:1,complete:true,empty_native_store:false});
 const r=await discoverArtifactAndDownload({},task,ui,download,()=>{},ready);
 assert.equal(r.status,'SUCCEEDED',JSON.stringify(r));
 assert.equal(downloads,1);
 assert.equal(r.trace.find(e=>e.event==='artifact_file_discovered')?.file_tid,fileTid);
});

test('discovery preflight accepts TXT CSV TSV XLSX and keeps storage ownership and format refusals',async()=>{
 const {makeArtifactDiscoveryDownloadCode}=await import('../lib/artifact-discovery.mjs');
 const options={artifact:{name:'transactions.txt',upload:{directory:'/user'}},snapshot:{observation_root:{ref:'nav'},file_storage:{status:'observed',directory:'/user'},workflow_ref:{prefix:'MF;TF-2'}}};
 const callbacks={download:()=>{},reveal:()=>{}};
 for(const name of ['transactions.txt','transactions.TXT','sales.csv','sales.tsv','sales.xlsx','sales.XLSX','response.json','response.JSON'])assert.equal(typeof makeArtifactDiscoveryDownloadCode({...options,artifact:{...options.artifact,name}},callbacks),'string');
 for(const name of ['file.lgp','file.xls','file.xlsm','file.json.exe','file.txt.lgp'])assert.throws(()=>makeArtifactDiscoveryDownloadCode({...options,artifact:{...options.artifact,name}},callbacks));
 assert.throws(()=>makeArtifactDiscoveryDownloadCode({...options,snapshot:{...options.snapshot,file_storage:{status:'observed',directory:'/foreign'}}},callbacks));
});

// Execute the serialized browser predicates in an isolated realm; no browser or
// application globals in the test process are changed.
function nativeFixture({empty=false,parent=false,blocked=false,loading=false,mask=false,incomplete=false}={}) {
 const prefix='MF;TF-2',gridTid=prefix+';FileStorageForm;pnlFileStorage;tbl',rootTid=prefix+';FileStorageForm';
 const rect=()=>({x:0,y:0,width:800,height:500});
 const element=(tid,text='')=>({isConnected:true,textContent:text,className:'test',getBoundingClientRect:rect,
  getAttribute:name=>name==='data-tid'?tid:null,contains(other){return other===this;}});
 const tab=element('tab');tab.classList={contains:()=>true};
 const grid=element(gridTid);grid.id='grid';
 const placeholder=element('empty','Папка пуста. Перетащите файлы в эту область, чтобы загрузить их');
 const root=element(rootTid);root.contains=e=>[root,grid,placeholder].includes(e);placeholder.parentElement=root;
 const parentCell=element(prefix+';FileStorageForm;colName_..','..');parentCell.closest=()=>({getAttribute:()=> 'parent-record'});
 grid.querySelectorAll=selector=>selector.includes('data-tid^')&&parent?[parentCell]:[];
 const records=parent?[{internalId:'parent-record'}]:empty?[]:[{internalId:'file-record'}];
 const store={$className:'Ext.data.Store',loadCount:1,isLoading:()=>loading,getData:()=>({items:records}),getCount:()=>records.length,
  getTotalCount:()=>records.length+(incomplete?1:0),getRange:()=>records};
 let currentStore=store,dialog=false;
 const view={el:{dom:grid},getStore:()=>currentStore};
 const card={Controller:{Node:{data:{node:{}}}}};let active=card,hit=blocked?element('foreign'):empty||parent?placeholder:grid;
 class FileSenderManager{constructor(){this.CurrentDirectory='/user/';this.FActiveLoadersCount=0;this.FCurrentUploadFilePaths={};}}
 class FileStorageForm{constructor(){this.FFileInput={isConnected:true,files:[]};this.FFileSenderManager=new FileSenderManager();this.FView={el:{dom:root}};}}
 const form=new FileStorageForm();card.Controller.FController=form;
 const doc={querySelectorAll:selector=>selector.includes('x-mask')?mask?[mask==='foreign'?element('foreign-mask'):root]:[]:selector.includes('role=')?dialog?[element('dialog')]:[]:
  selector==='[data-tid='+JSON.stringify(gridTid)+']'?[grid]:selector==='[data-tid="tab"]'?[tab]:selector==='[data-tid='+JSON.stringify(rootTid)+']'?[root]:[],
  elementFromPoint:()=>hit};
 const realm=vm.createContext({document:doc,location:{origin:'https://test'},getComputedStyle:()=>({visibility:'visible'}),
  bg:{app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>active}},FMapTree:{FServerConnection:{UserName:'operator'}}}}}}},Ext:{getCmp:()=>view}});
 realm.__loginomDockPreparationV1={document:doc,id:'prep-doc'};
 realm[Symbol.for('loginom-dock.workspace-ui.identity.v1')]={epoch:'doc',revision:1,observer:{takeRecords:()=>[]}};
 const invoke=(fn,args)=>vm.runInContext('('+fn.toString()+')',realm)(args);
 const settle=()=>{loading=false;mask=false;root.className='test';if(!blocked)hit=empty||parent?placeholder:grid;store.loadCount++;};
 let disposed=0,waits=0,onWait=settle;
 const timeouts=[],waitDisposals=[];let evaluations=0,onEvaluate=()=>{},elapsed=0;
 const started=Date.now();realm.Date=class extends Date {static now(){return started+elapsed;}};
 const page={evaluateHandle:async(fn,arg)=>{const value=invoke(fn,arg);value.dispose=async()=>{disposed++;};return value;},
  evaluate:async(fn,arg)=>{onEvaluate(++evaluations);return invoke(fn,arg);},waitForFunction:async(fn,arg,options)=>{
   assert.equal(typeof fn,'function','Playwright string expressions are not invoked with args');
   waits++;timeouts.push(options.timeout);assert.ok(options.timeout>0&&options.timeout<=5000);
   assert.equal(invoke(fn,arg),false,'first unsettled sample must keep polling');onWait();
   if(!invoke(fn,arg))throw Error('Readiness deadline');const index=waitDisposals.push(0)-1;return {dispose:async()=>{waitDisposals[index]++;}};
  }};
 const task={snapshot:{workflow_ref:{prefix,tab_tid:'tab'},dom_epoch:{document:'doc'}},expected_origin:'https://test',expected_build:'7.4.2',artifact:{name:'source.csv'}};
 const trace=[];
 grid.evaluate=async(fn,arg)=>vm.runInContext('('+fn.toString()+')',realm)(grid,arg);
 grid.dispose=async()=>{};
 grid.scrollTop=0;grid.scrollHeight=1500;grid.clientHeight=500;
 return {run:(minimum=null,refresh=null,deadline=started+5000)=>vm.runInContext('('+waitArtifactDiscoveryReady.toString()+')',realm)(page,task,deadline,trace,minimum,refresh),trace,task,page,
  native:{form,store,card,grid},deadline:started+5000,settle,
  publishFile:({name,path,bytes,type=0})=>{records.splice(0,records.length,{data:{FileName:name,FilePath:path,id:path,Size:bytes,Type:type}});store.loadCount++;hit=grid;},
  onEvaluate:fn=>{onEvaluate=fn;},elapse:ms=>{elapsed+=ms;},waitDisposals,
  showDialog:()=>{dialog=true;},changeContext:()=>{realm.location.origin='https://foreign';},
  replaceStore:()=>{currentStore={...store};},
  startBusy:(foreign=false)=>{loading=true;mask=foreign?'foreign':true;root.className='bg-mask-message';hit=root;},
  failWait:()=>{onWait=()=>{throw Error('Original readiness deadline');};},
  foreignDuringWait:()=>{onWait=()=>{mask='foreign';};},
  timeouts,
  advanceLoad:()=>{store.loadCount++;},
  changeOwner:()=>{onWait=()=>{active={...card};};},get waits(){return waits;},get disposed(){return disposed;}};
}

test('discovery settles a same-directory load that covers the grid after readiness',async()=>{
 for(const fault of [null,'already_settled','same_generation','foreign','owner','directory','deadline']){
  const f=nativeFixture(),{grid,store}=f.native;let downloads=0,rootReads=0;
  const snapshot={...f.task.snapshot,authenticated:true,origin:'https://test',loginom_build:'7.4.2',
   dom_epoch:{document:'doc',revision:1},active_tab_ref:'tab',package_identity:null,
   observation_root:{ref:'nav'},file_storage:{status:'observed',directory:'/user'},ui:{elements:[],masks:[],dialogs:[]}};
  const task={...f.task,snapshot,deadline_at:f.deadline,operation_id:'verify',
   artifact:{...f.task.artifact,bytes:42,upload:{directory:'/user'}}};
  const tid='MF;TF-2;FileStorageForm;colName_source.csv';
  const row={tid,ref:'file',label:'source.csv',storage_entry:{bytes:42}};
  const assertNoScroll=()=>assert.equal(grid.scrollTop,0);
  const page={...f.page,locator:selector=>{
   assert.match(selector,/pnlFileStorage;tbl/);
   return {count:async()=>1,isVisible:async()=>true,elementHandle:async()=>grid};
  }};
  if(fault==='owner')f.changeOwner();
  if(fault==='deadline')f.failWait();
  const observe=async(_page,options)=>{
   const output=structuredClone(snapshot);
   if(fault==='directory'&&store.loadCount===2)output.file_storage.directory='/foreign';
   if(options.discover_roots&&++rootReads===1){
    f.startBusy(fault==='foreign');
    if(fault==='already_settled'||fault==='same_generation')f.onEvaluate(n=>{
     if(n!==3)return;
     f.settle();if(fault==='same_generation')store.loadCount--;
    });
   } else if(options.root_ref==='file'||options.discover_roots&&store.loadCount>=2)output.ui.elements=[row];
   return {status:'SUCCEEDED',output};
  };
  const download=async(_page,verified)=>{
   assertNoScroll();assert.equal(verified.file_ref,'file');downloads++;
   return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,trace:[]};
  };
  const result=await discoverArtifactAndDownload(page,task,observe,download);
  const success=fault===null||fault==='already_settled';
  assert.equal(result.status,success?'SUCCEEDED':'NOT_APPLIED',JSON.stringify({fault,error:result.error,trace:result.trace}));
  assert.equal(result.cleanup_complete,true);assert.equal(downloads,success?1:0);
  assertNoScroll();assert.equal(f.waits,['foreign','already_settled','same_generation'].includes(fault)?0:1);
  if(fault==='foreign'||fault==='same_generation')assert.equal(result.error.code,'DISCOVERY_GRID_BLOCKED');
 }
});
for(const fault of [null,'size','path','kind','owner','sender','pending','generation','unknown','conflict'])test('private package completion retains native owner, exact row and original receipt: '+fault,async()=>{
 const {completePackageUpload}=await import('../lib/artifact-discovery.mjs');
 const f=nativeFixture({empty:true});
 const task={...f.task,deadline_at:Date.now()+5000,binding:{document_id:'prep-doc',loginom_account:'operator'},
  artifact:{artifact_id:'package-1',name:'Пакет.lgp',bytes:42,sha256:'a'.repeat(64),upload:{directory:'/user',destination:'/user/Пакет.lgp'}}};
 const original={status:fault==='conflict'?'FAILED':'AMBIGUOUS',action_key:'artifact.upload',action_revision:'1',operation_id:'upload-package',phase:'submitted',
  effect_possible:true,cleanup_complete:true,output:{upload_submitted:true,destination:task.artifact.upload.destination},
  error:{code:fault==='unknown'?'BROWSER_CALL_UNCERTAIN':fault==='conflict'?'UPLOAD_PATH_CONFLICT':'UPLOAD_SERVER_VERIFICATION_REQUIRED',message:'pending'},trace:[]};
 let submissions=0;
 const result=await completePackageUpload(f.page,task,async()=>{
  submissions++;f.publishFile({name:task.artifact.name,path:fault==='path'?'/user/other.lgp':task.artifact.upload.destination,bytes:fault==='size'?41:42,type:fault==='kind'?1:0});
  if(fault==='owner')f.replaceStore();
  if(fault==='sender')f.native.form.FFileSenderManager={...f.native.form.FFileSenderManager};
  if(fault==='pending')f.native.form.FFileSenderManager.FCurrentUploadFilePaths.pending=true;
  if(fault==='generation'){f.native.store.loadCount--;f.failWait();}
  return original;
 });
 if(fault){
  assert.equal(result.status,'AMBIGUOUS');assert.deepEqual(result.output.upload,original);
  assert.equal(Object.hasOwn(result.output,'completion'),false);assert.equal(submissions,1);
  assert.match(result.error.message,['size','path','kind'].includes(fault)?/ROW_MISMATCH/:
   ['owner','sender','pending'].includes(fault)?/OWNER_CHANGED/:fault==='generation'?/deadline/:/completed submission/);
  assert.equal(f.disposed,['unknown','conflict'].includes(fault)?1:2);
  return;
 }
 assert.equal(result.status,'SUCCEEDED');assert.equal(result.action_key,'artifact.package_completion');
 assert.deepEqual(result.output.upload,original);assert.equal(submissions,1);
 assert.equal(result.output.completion.destination,task.artifact.upload.destination);
 assert.equal(result.output.completion.bytes,42);assert.equal(result.output.completion.bytes_source,'native_file_store');
 assert.equal(result.output.completion.upload_completion_verified,true);
 assert.equal(Object.hasOwn(result.output.completion,'sha256'),false);
 assert.equal(f.disposed,2);
});

test('serialized final readiness reread settles same-owner races before and after the only Refresh',async()=>{
 for(const postRefresh of [false,true]){
  const f=nativeFixture({empty:true});let refreshes=0;
  f.onEvaluate(n=>{if(n===(postRefresh?3:2))f.startBusy();});
  const result=await f.run(null,postRefresh?async()=>{refreshes++;}:null);
  assert.equal(result.ready,true);assert.equal(refreshes,postRefresh?1:0);
  assert.equal(f.waits,postRefresh?2:1);assert.equal(f.disposed,1);
  assert.ok(f.waitDisposals.every(n=>n===1));
  assert.equal(f.trace.filter(e=>e.event==='artifact_discovery_ready_recheck').length,1);
 }
});
test('serialized repeated final-read transitions stop at the recheck limit without Refresh',async()=>{
 const f=nativeFixture({empty:true});let refreshes=0;
 f.onEvaluate(n=>{if(n>=2)f.startBusy();});
 await assert.rejects(f.run(null,async()=>{refreshes++;}),/RECHECK_LIMIT/);
 assert.equal(refreshes,0);assert.equal(f.waits,15);assert.equal(f.disposed,1);
 assert.equal(f.trace.filter(e=>e.event==='artifact_discovery_ready_recheck').length,16);
 assert.ok(f.waitDisposals.every(n=>n===1));
});
test('serialized final-read settlement retains deadline through repeated races and refuses late readiness',async()=>{
 const f=nativeFixture({empty:true});
 f.onEvaluate(n=>{if(n>=2){f.elapse(1000);f.startBusy();}});
 await assert.rejects(f.run(),/DEADLINE/);
 assert.deepEqual(f.timeouts,[4000,3000,2000,1000]);
 assert.equal(f.disposed,1);assert.ok(f.waitDisposals.every(n=>n===1));
 const late=nativeFixture();late.onEvaluate(n=>{if(n===2)late.elapse(5000);});
 await assert.rejects(late.run(),/DEADLINE/);assert.equal(late.waits,0);assert.equal(late.disposed,1);
});
test('serialized final-read races reject owner/store/context changes and foreign masks/dialogs',async()=>{
 for(const postRefresh of [false,true])for(const fault of ['store','owner','context','foreign','dialog','foreign_late']){
  const f=nativeFixture({empty:true});let refreshes=0;
  f.onEvaluate(n=>{
   if(n!==(postRefresh?3:2))return;
   f.startBusy(fault==='foreign');
   if(fault==='store')f.replaceStore();
   if(fault==='owner')f.changeOwner();
   if(fault==='context')f.changeContext();
   if(fault==='dialog')f.showDialog();
   if(fault==='foreign_late')f.foreignDuringWait();
  });
  await assert.rejects(f.run(null,async()=>{refreshes++;}),
   ['store','owner','context'].includes(fault)?/OWNER_CHANGED/:fault==='foreign_late'?/BLOCKED/:/READY_CHANGED/);
  assert.equal(refreshes,postRefresh?1:0);assert.equal(f.disposed,1);
  assert.ok(f.waitDisposals.every(n=>n===1));
 }
});
test('native readiness waits for store load and mask settlement under the supplied deadline',async()=>{
 const f=nativeFixture({loading:true,mask:true}),r=await f.run(2);
 assert.equal(r.ready,true);assert.equal(r.load_count,2);assert.equal(f.waits,1);assert.equal(f.disposed,1);
});
test('expired discovery deadline never starts a fresh wait or Refresh',async()=>{
 const f=nativeFixture({loading:true});let clicks=0;
 await assert.rejects(f.run(null,async()=>{clicks++;},Date.now()-1),/DEADLINE/);
 assert.equal(f.waits,0);assert.equal(clicks,0);assert.equal(f.disposed,1);
});
test('Refresh retains the original native store through load-generation settlement',async()=>{
 const f=nativeFixture({empty:true});let clicks=0;
 const result=await f.run(null,async()=>{clicks++;});assert.equal(result.load_count,2);assert.equal(clicks,1);assert.equal(f.disposed,1);
 const changed=nativeFixture({empty:true});
 await assert.rejects(changed.run(null,async()=>changed.replaceStore()),/OWNER_CHANGED/);assert.equal(changed.disposed,1);
 const raced=nativeFixture({empty:true});
 const settled=await raced.run(null,async check=>{raced.advanceLoad();await check();});
 assert.equal(settled.load_count,3);assert.equal(raced.waits,1);
 const beforeDispatch=nativeFixture({empty:true});let dispatched=0;
 await assert.rejects(beforeDispatch.run(null,async check=>{
  beforeDispatch.replaceStore();await check();dispatched++;
 }),/OWNER_CHANGED/);
 assert.equal(dispatched,0);assert.equal(beforeDispatch.waits,0);assert.equal(beforeDispatch.disposed,1);
});
test('ready-to-busy race before Refresh settles the held native binding without sending a gesture',async()=>{
 const f=nativeFixture({empty:true,parent:true});let clicks=0;
 const result=await f.run(null,async check=>{
  f.startBusy();
  assert.equal(await check(),false);assert.equal(clicks,0);
  assert.equal(await check(),true);clicks++;
 });
 assert.equal(clicks,1);assert.equal(result.load_count,3);assert.equal(f.waits,2);assert.equal(f.disposed,1);
 const native=f.trace.filter(e=>e.event==='artifact_refresh_native_preflight');
 assert.equal(native[0].loading,true);assert.equal(native[0].busy_same_owner,true);assert.equal(native[0].load_count,1);
 assert.equal(native[1].ready,true);assert.equal(native[1].load_count,2);
 assert.ok(f.timeouts[1]<=f.timeouts[0]);
});
test('native pre-Refresh settlement refuses owner/store change, foreign mask and expired wait without gesture',async()=>{
 for(const fault of ['store','owner','foreign','foreign_late','deadline']){
  const f=nativeFixture({empty:true});let clicks=0;
  await assert.rejects(f.run(null,async check=>{
   f.startBusy(fault==='foreign');
   if(fault==='store')f.replaceStore();
   if(fault==='owner')f.changeOwner();
   if(fault==='deadline')f.failWait();
   if(fault==='foreign_late')f.foreignDuringWait();
   if(await check()===false)await check();
   clicks++;
  }),fault==='store'||fault==='owner'?/OWNER_CHANGED/:fault.startsWith('foreign')?/BLOCKED/:/deadline/);
  assert.equal(clicks,0);assert.equal(f.disposed,1);assert.ok(f.waits<=1);
 }
});
test('native empty dropzone requires complete local store including optional parent row',async()=>{
 for(const parent of [false,true]){
  const f=nativeFixture({empty:true,parent}),r=await f.run();assert.equal(r.empty_native_store,true);
  assert.equal(r.complete,true);assert.equal(r.only_parent,parent);assert.equal(r.placeholder,true);
  assert.equal(r.materialized_length,parent?1:0);assert.equal(f.waits,0);assert.equal(f.disposed,1);
 }
 const f=nativeFixture({empty:true,incomplete:true});await assert.rejects(f.run(),/deadline/);
 const terminal=f.trace.at(-1);assert.equal(terminal.complete,false);assert.equal(terminal.total,1);assert.equal(terminal.count,0);
 assert.equal(terminal.store_class,'Ext.data.Store');assert.equal(terminal.placeholder,true);assert.equal(f.disposed,1);
});
test('foreign cover and changed native owner cannot be admitted as an empty directory',async()=>{
 const f=nativeFixture({empty:true,blocked:true});await assert.rejects(f.run(),/deadline/);
 assert.equal(f.trace.at(-1).empty_native_store,false);assert.equal(f.trace.at(-1).hit.tid,'foreign');
 const changed=nativeFixture({loading:true});changed.changeOwner();await assert.rejects(changed.run(),/OWNER_CHANGED/);assert.equal(changed.disposed,1);
});
test('generated discovery includes its readiness function without a module closure',()=>{
 const f=nativeFixture();const task={...f.task,artifact:{name:'source.csv',upload:{directory:'/user'}},
  snapshot:{...f.task.snapshot,observation_root:{ref:'nav'},file_storage:{status:'observed',directory:'/user'}}};
 const code=makeArtifactDiscoveryDownloadCode(task,{download:async()=>{},reveal:async()=>{}});
 assert.equal(typeof vm.runInNewContext('('+code+')'),'function');assert.match(code,/DISCOVERY_READY_OWNER_CHANGED/);
});

function largeNativeFixture() {
 const origin='https://test',prefix='MF;TF-2',size=2**32+1048576,name='own.csv',destination='/user/'+name;
 const elements=new Map(),records=[],clicks=[];
 const element=(tid,text='')=>{const e={id:tid,isConnected:true,textContent:text,getAttribute:k=>k==='data-tid'?tid:null,
  getBoundingClientRect:()=>({width:400,height:30}),classList:{contains:()=>true},contains:()=>true,querySelector:()=>({})};elements.set(tid,e);return e;};
 const grid=element(prefix+';FileStorageForm;pnlFileStorage;tbl'),tab=element('tab'),root=element(prefix+';FileStorageForm');
 element(prefix+';FileStorageForm;btnRefresh');element(prefix+';FileStorageForm;btnDelete');
 const row={Type:0,FileName:name,FilePath:destination,id:destination,Size:size,Time:'2026-10-28T00:00:00Z'};
 const store={$className:'bg.filedialog.FileStore',loadCount:1,isLoading:()=>false,getRange:()=>records,getCount:()=>records.length,
  getTotalCount:()=>records.length,getData:()=>({items:records})};
 const component={el:{dom:grid},getStore:()=>store,getSelectionModel:()=>({getSelection:()=>records})};
 class FileSenderManager{constructor(){this.CurrentDirectory='/user/';this.FActiveLoadersCount=0;this.FCurrentUploadFilePaths={};this.FUploadViewController={FFileLoaders:[]};}}
 class FileStorageForm{constructor(){this.FFileInput={isConnected:true,files:[]};this.FFileSenderManager=new FileSenderManager();this.FView={el:{dom:root}};}}
 const form=new FileStorageForm(),sender=form.FFileSenderManager,card={Controller:{FController:form}};
 const doc={querySelectorAll:selector=>[...elements.entries()].filter(([tid])=>selector==='[data-tid='+JSON.stringify(tid)+']').map(([,el])=>el)};
 const realm=vm.createContext({document:doc,location:{origin},getComputedStyle:()=>({display:'block',visibility:'visible'}),
  bg:{app:{Version:'7.4.2',Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}},FMapTree:{FServerConnection:{UserName:'operator'}}}}}}},Ext:{getCmp:()=>component}});
 realm.__loginomDockPreparationV1={document:doc,id:'prep-doc'};
 const page={evaluate:async(fn,args)=>vm.runInContext('('+fn.toString()+')',realm)(args),locator:selector=>{
  const entry=[...elements.entries()].find(([tid])=>selector==='[data-tid='+JSON.stringify(tid)+']');
  const click=async()=>{
   const tid=entry[0];clicks.push(tid);
   if(tid.endsWith('btnRefresh'))store.loadCount++;
   if(tid==='toast;cancel'){sender.FActiveLoadersCount=0;sender.FCurrentUploadFilePaths={};sender.FUploadViewController.FFileLoaders=[];form.FFileInput.files=[];records.splice(0,records.length);}
  };return {count:async()=>entry?1:0,isVisible:async()=>true,isEnabled:async()=>true,elementHandle:async()=>({evaluate:async(fn,args)=>vm.runInContext('('+fn.toString()+')',realm)(entry[1],args),click,dispose:async()=>{}})};
 }};
 const task={operation_id:'large',snapshot:{workflow_ref:{prefix,tab_tid:'tab'}},expected_origin:origin,expected_build:'7.4.2',
  binding:{document_id:'prep-doc',loginom_account:'operator'},deadline_at:Date.now()+10000,
  artifact:{artifact_id:'artifact',name,bytes:size,sha256:'a'.repeat(64),upload:{directory:'/user',destination,overwrite:'reject'}}};
 return {task,page,sender,form,row,records,store,clicks,realm,elements,element,
  publish:()=>{records.push({data:row});store.loadCount++;},
  start:()=>{const cancel=element('toast;cancel');sender.FActiveLoadersCount=1;sender.FCurrentUploadFilePaths={[destination]:true};
   form.FFileInput.files=[{name,size}];sender.FUploadViewController.FFileLoaders=[{FullFilename:destination,File:{size},FStart:2**32,Container:{el:{dom:element('toast;container')},items:{items:[{}, {}, {},{el:{dom:cancel}}]}}}];},
 };
}

test('native large upload observes safe progress and exact FileStore size without a download',async()=>{
 const {largeUploadNative}=await import('../lib/artifact-discovery.mjs');const f=largeNativeFixture();
 const call=mode=>largeUploadNative(f.page,{...f.task,mode});
 assert.equal((await call('bind')).bytes,0);f.start();
 const progress=await call('poll');assert.equal(progress.active,1);assert.equal(progress.bytes,2**32);
 f.sender.FActiveLoadersCount=0;f.sender.FCurrentUploadFilePaths={};f.form.FFileInput.files=[];f.sender.FUploadViewController.FFileLoaders=[];f.publish();
 await call('refresh');const proof=await call('verify');assert.equal(proof.bytes,f.task.artifact.bytes);assert.equal(proof.row.Type,0);
 f.row.Size--;assert.equal((await call('verify')).waiting,true);f.row.Size++;f.row.Type=1;assert.equal((await call('verify')).waiting,true);
});

for(const fault of ['receipt','digest','no_digest','account','origin','time','type','directory'])test('native reuse requires trusted receipt and matching native metadata: '+fault,async()=>{
 const {largeUploadNative}=await import('../lib/artifact-discovery.mjs');const f=largeNativeFixture();f.publish();
 const receipt={row:{...f.row},sha256:f.task.artifact.sha256,account:'operator',origin:'https://test',directory:'/user'};
 if(fault==='no_digest'){f.task.artifact.sha256=null;receipt.sha256=null;}
 if(fault==='digest')receipt.sha256='b'.repeat(64);if(fault==='account')receipt.account='other';if(fault==='origin')receipt.origin='https://other';
 if(fault==='time')f.row.Time='other';if(fault==='type')f.row.Type=1;if(fault==='directory')receipt.directory='/other';
 assert.equal((await largeUploadNative(f.page,{...f.task,mode:'bind',receipt:fault==='receipt'?undefined:receipt})).conflict_rejected,true);
 assert.deepEqual(f.clicks,[]);
});

test('native receipt reuse sends no gesture, and cancellation clicks only the owned data-tid and confirms inventory',async()=>{
 const {largeUploadNative}=await import('../lib/artifact-discovery.mjs');
 const reused=largeNativeFixture();reused.publish();
 const receipt={row:{...reused.row},sha256:reused.task.artifact.sha256,account:'operator',origin:'https://test',directory:'/user'};
 assert.equal((await largeUploadNative(reused.page,{...reused.task,mode:'bind',receipt})).reused,true);assert.deepEqual(reused.clicks,[]);
 const f=largeNativeFixture(),call=mode=>largeUploadNative(f.page,{...f.task,mode});
 await call('bind');f.start();f.publish();await call('cancel');assert.equal((await call('cancel')).quiet,true);
 await call('refresh');assert.equal((await call('cleanup')).clean,true);
 assert.deepEqual(f.clicks,['toast;cancel','MF;TF-2;FileStorageForm;btnRefresh']);
});

test('large native steps cross the production typed browser parser',async()=>{
 const {makeLargeUploadCode}=await import('../lib/artifact-discovery.mjs');
 const {parseCapabilityResult}=await import('../lib/executor.mjs');
 const f=largeNativeFixture();
 const raw=await vm.runInNewContext('('+makeLargeUploadCode({...f.task,mode:'bind'})+')')(f.page);
 const reply=parseCapabilityResult({content:[{type:'text',text:'### Result\n'+JSON.stringify(raw)}]});
 assert.equal(reply.status,'SUCCEEDED');assert.equal(reply.action_key,'artifact.large.native');assert.equal(reply.output.reused,false);assert.equal(reply.output.bytes,0);
});

test('large path conflict survives Playwright error decoration as a settled typed refusal',async()=>{
 const {makeLargeUploadCode}=await import('../lib/artifact-discovery.mjs');
 const {parseCapabilityResult}=await import('../lib/executor.mjs');
 const f=largeNativeFixture();f.publish();
 const evaluate=f.page.evaluate;
 f.page.evaluate=async(...args)=>{try{return await evaluate(...args);}catch(error){throw Error('page.evaluate: Error: '+error.message);}};
 const raw=await vm.runInNewContext('('+makeLargeUploadCode({...f.task,mode:'bind'})+')')(f.page);
 const reply=parseCapabilityResult({content:[{type:'text',text:'### Result\n'+JSON.stringify(raw)}]});
 assert.equal(reply.status,'FAILED');assert.equal(reply.error.code,'UPLOAD_PATH_CONFLICT');
 assert.equal(reply.effect_possible,false);assert.equal(reply.cleanup_complete,true);
 assert.equal(reply.output.conflict_rejected,true);assert.equal(reply.output.upload_submitted,false);
 assert.deepEqual(f.clicks,[]);assert.equal(f.records.length,1);
});

test('native cancellation waits for a loader disposed between capture and the cancel gesture without replay',async()=>{
 const {largeUploadNative}=await import('../lib/artifact-discovery.mjs');
 const f=largeNativeFixture(),call=mode=>largeUploadNative(f.page,{...f.task,mode});
 await call('bind');f.start();
 const evaluate=f.page.evaluate;
 f.page.evaluate=async(fn,t)=>{
  const result=await evaluate(fn,t);
  if(t.mode==='cancel'&&result.gesture){
   f.elements.delete('toast;cancel');
   f.sender.FActiveLoadersCount=0;f.sender.FCurrentUploadFilePaths={};f.sender.FUploadViewController.FFileLoaders=[];f.form.FFileInput.files=[];
  }
  return result;
 };
 assert.equal((await call('cancel')).quiet,false);
 assert.equal((await call('cancel')).quiet,true);
 await call('refresh');assert.equal((await call('cleanup')).clean,true);
 assert.deepEqual(f.clicks,['MF;TF-2;FileStorageForm;btnRefresh']);
});

test('missing cancel data-tid waits read-only for native disposal and never targets another control',async()=>{
 const {largeUploadNative}=await import('../lib/artifact-discovery.mjs');
 const f=largeNativeFixture(),call=mode=>largeUploadNative(f.page,{...f.task,mode});
 await call('bind');f.start();f.elements.get('toast;cancel').getAttribute=()=>null;
 assert.equal((await call('cancel')).quiet,false);assert.deepEqual(f.clicks,[]);
 f.sender.FActiveLoadersCount=0;f.sender.FCurrentUploadFilePaths={};f.sender.FUploadViewController.FFileLoaders=[];f.form.FFileInput.files=[];
 assert.equal((await call('cancel')).quiet,true);
});

for(const fault of ['none','unchanged source','old error','foreign native','other error','delete pending','extra choice','changed after capture'])test('changed source acknowledges only its new disposed uploader error before native refresh: '+fault,async()=>{
 const {largeUploadNative}=await import('../lib/artifact-discovery.mjs');
 const f=largeNativeFixture();f.task.source_changed=fault!=='unchanged source';
 const call=mode=>largeUploadNative(f.page,{...f.task,mode});
 const before={},instance={FErrorMessageInfo:before};
 f.realm.bg.ext={errormessage:{ErrorMsg:{FInstance:instance}}};
 await call('bind');f.start();await call('poll');
 const loader=f.sender.FUploadViewController.FFileLoaders[0];loader.IsDisposed=true;loader.FFileDeleted=fault!=='delete pending';
 f.sender.FActiveLoadersCount=0;f.sender.FCurrentUploadFilePaths={};f.sender.FUploadViewController.FFileLoaders=[];f.form.FFileInput.files=[];
 const root=f.element('msgbox-1'),body=f.element('error-body',fault==='other error'?'Unrelated error':'Ошибка загрузки файла: The requested file could not be read, typically due to permission problems that have occurred after a reference to a file was acquired.');
 const ok=f.element('msgbox-1;tlb;ok','OK');ok.innerText='OK';
 const message={el:{dom:root}},button={el:{dom:ok},disabled:false,ownerCt:message};
 Object.assign(instance,{FMessageBox:message,FMessages:{el:{dom:body}},FErrorMessageInfo:fault==='old error'?before:{}});
 const getCmp=f.realm.Ext.getCmp;f.realm.Ext.getCmp=id=>id===root.id?(fault==='foreign native'?{}:message):id===ok.id?button:getCmp(id);
 const query=f.realm.document.querySelectorAll;
 f.realm.document.querySelectorAll=q=>q==='.x-message-box'?(root.isConnected?[root]:[]):q==='.bg-error-messages'?(body.isConnected?[body]:[]):
  q==='[data-tid^="msgbox-1;tlb;"]'?(fault==='extra choice'?[ok,f.element('msgbox-1;tlb;yes')]:[ok]):query(q);
 const locator=f.page.locator;f.page.locator=q=>{
  const target=locator(q),get=target.elementHandle;target.elementHandle=async()=>{
   const handle=await get(),click=handle.click;handle.click=async()=>{
    if(q.includes('btnRefresh')&&root.isConnected)throw Error('modal intercepts pointer events');
    if(q.includes('msgbox-1;tlb;ok')){f.clicks.push('msgbox-1;tlb;ok');root.isConnected=false;body.isConnected=false;ok.isConnected=false;}
    else await click();
   };return handle;
  };return target;
 };
 if(fault==='changed after capture'){
  const evaluate=f.page.evaluate;f.page.evaluate=async(fn,t)=>{const result=await evaluate(fn,t);if(result.gesture)instance.FErrorMessageInfo={};return result;};
 }
 if(fault==='delete pending'){
  assert.equal((await call('cancel')).waiting,true);assert.deepEqual(f.clicks,[]);return;
 }
 if(fault!=='none'){
  await assert.rejects(()=>call('cancel'),/LOGINOM_UPLOAD_UNCERTAIN/);assert.deepEqual(f.clicks,[]);return;
 }
 const acknowledged=await call('cancel');assert.equal(acknowledged.quiet,false);assert.equal(acknowledged.gesture.kind,'acknowledge_source_error');
 assert.equal((await call('cancel')).quiet,true);
 await call('refresh');assert.equal((await call('cleanup')).clean,true);
 assert.deepEqual(f.clicks,['msgbox-1;tlb;ok','MF;TF-2;FileStorageForm;btnRefresh']);
});

test('sender active zero waits for the owned native DeleteFile and automatic refresh to finish',async()=>{
 const {largeUploadNative}=await import('../lib/artifact-discovery.mjs');
 const f=largeNativeFixture();f.task.source_changed=true;
 const call=mode=>largeUploadNative(f.page,{...f.task,mode});
 await call('bind');f.start();await call('poll');
 const loader=f.sender.FUploadViewController.FFileLoaders[0];loader.IsDisposed=true;loader.FFileDeleted=false;
 f.sender.FActiveLoadersCount=0;f.sender.FCurrentUploadFilePaths={};f.sender.FUploadViewController.FFileLoaders=[];f.form.FFileInput.files=[];
 assert.equal((await call('cancel')).quiet,false);
 loader.FFileDeleted=true;f.store.isLoading=()=>true;
 assert.equal((await call('cancel')).quiet,false);
 f.store.isLoading=()=>false;assert.equal((await call('cancel')).quiet,true);assert.deepEqual(f.clicks,[]);
});

test('native upload refusal retains the original exception for the private journal',async()=>{
 const {makeLargeUploadCode}=await import('../lib/artifact-discovery.mjs');
 const f=largeNativeFixture();
 f.page.evaluate=async()=>{throw Object.assign(new RangeError('Invalid time value'),{code:'ERR_OUT_OF_RANGE'});};
 const raw=await vm.runInNewContext('('+makeLargeUploadCode({...f.task,mode:'bind'})+')')(f.page);
 assert.equal(raw.status,'FAILED');
 assert.equal(raw.error.code,'LARGE_UPLOAD_NATIVE_REFUSED');
 assert.equal(raw.output.failure.name,'RangeError');
 assert.equal(raw.output.failure.message,'Invalid time value');
 assert.equal(raw.output.failure.code,'ERR_OUT_OF_RANGE');
});

test('upload dialog guard leaves other confirms untouched and removes only its own listener',async()=>{
 const {guardUploadDebugDialog}=await import('../lib/artifact-discovery.mjs');
 let handler,removed=0,dismissed=0;
 const page={url:()=> 'https://test/app/',on:(event,fn)=>{assert.equal(event,'dialog');handler=fn;},off:(event,fn)=>{assert.equal(fn,handler);removed++;}};
 const task={operation_id:'owned',expected_origin:'https://test',expected_build:'7.4.2'};
 await guardUploadDebugDialog(page,task,'install');
 await assert.rejects(guardUploadDebugDialog(page,{...task,operation_id:'foreign'},'install'),/UPLOAD_DIALOG_OWNER_CHANGED/);
 const message='Assert failed: at LoadView.CorrectWindowPosition (https://test/app/bg/filestorage/LoadView.js:94:23)\n\nBreak into debugger?';
 const dialog={type:()=> 'confirm',message:()=>message,dismiss:async()=>{dismissed++;}};
 handler({...dialog,message:()=> 'Delete this file?'});handler({...dialog,type:()=> 'alert'});
 assert.equal((await guardUploadDebugDialog(page,task,'status')).dismissed,0);assert.equal(dismissed,0);
 handler(dialog);
 assert.equal((await guardUploadDebugDialog(page,task,'release')).dismissed,1);
 assert.equal(dismissed,1);assert.equal(removed,1);
 assert.equal(page[Symbol.for('loginom-dock.upload-debug-dialog.v1')],undefined);
});

for(const fault of ['none','colliding_label','foreign_record','foreign_node','wrong_recordid','late_label','late_record'])test('large upload cleanup verifies exact filename and native row record before selecting: '+fault,async()=>{
 const {largeUploadNative}=await import('../lib/artifact-discovery.mjs');
 const f=largeNativeFixture(),studio='7.5.0-beta+build.8672';
 const ownName='own-part.csv',ownDest='/user/'+ownName,otherName='own_part.csv',otherDest='/user/'+otherName;
 f.realm.bg.app.Version=studio;f.task.expected_build=studio;
 f.task.artifact.name=ownName;f.task.artifact.upload.destination=ownDest;
 const otherRecord={internalId:1,data:{Type:0,FileName:otherName,FilePath:otherDest,id:otherDest,Size:10,Time:'2026-10-28T00:00:00Z'}};
 const ownRecord={internalId:2,data:{Type:0,FileName:ownName,FilePath:ownDest,id:ownDest,Size:f.task.artifact.bytes,Time:'2026-10-28T00:00:00Z'}};
 f.records.push(otherRecord);
 const call=mode=>largeUploadNative(f.page,{...f.task,mode});
 await call('bind');
 f.records.push(ownRecord);f.store.loadCount++;
 await call('refresh');
 const tid='MF;TF-2;FileStorageForm;colName_own_part.csv';
 const renderedText=fault==='colliding_label'?otherName:ownName;
 const rowDom={isConnected:true,getAttribute:k=>k==='data-recordid'?String(fault==='wrong_recordid'?otherRecord.internalId:ownRecord.internalId):null};
 const cell=f.element(tid,renderedText);
 cell.closest=sel=>sel==='.x-grid-item'?rowDom:null;
 const gridComponent=f.realm.Ext.getCmp();
 gridComponent.getRecord=el=>el===rowDom?(fault==='colliding_label'||fault==='foreign_record'?otherRecord:ownRecord):null;
 gridComponent.getNode=rec=>rec===ownRecord?(fault==='foreign_node'?{}:rowDom):null;
 if(fault.startsWith('late_')){
  const locate=f.page.locator;
  f.page.locator=selector=>{
   const locator=locate(selector),elementHandle=locator.elementHandle;
   locator.elementHandle=async()=>{
    if(fault==='late_label')cell.textContent=otherName;
    else gridComponent.getRecord=()=>otherRecord;
    return elementHandle();
   };
   return locator;
  };
 }
 if(fault==='none'){
  const res=await call('cleanup');
  assert.equal(res.clean,false);
  assert.deepEqual(f.clicks,['MF;TF-2;FileStorageForm;btnRefresh',tid]);
 }else{
  await assert.rejects(()=>call('cleanup'),/LOGINOM_UPLOAD_UNCERTAIN/);
  assert.deepEqual(f.clicks,['MF;TF-2;FileStorageForm;btnRefresh']);
 }
});

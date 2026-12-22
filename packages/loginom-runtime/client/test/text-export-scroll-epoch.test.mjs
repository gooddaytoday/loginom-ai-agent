import test from 'node:test';
import assert from 'node:assert/strict';
import {readNativeExportFile} from '../lib/text-export-output.mjs';
// D64: a virtual Files list keeps loading rows while the search scrolls it, so the scroll gesture can be refused
// with UI_EPOCH_CHANGED before it has any effect several times in a row. Such a refusal is repeated (at most 8
// attempts, original deadline, quiet table between attempts); anything else keeps the refusal.
async function run({refusals=0,effect=false,unclean=false,applied=false,change=null,stepMs=0,deadlineMs=10000}={}){
 const workflow={prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',workflow_id:'workflow',navigation_path:[{tid:'path',label:'Scenario'}]},node={document_id:'doc',workflow_id:'workflow',node_id:'node'};
 const targetOrigin='https://export.test',records=[],epochs=[],realNow=Date.now;
 let files=false,moved=false,downloaded=false,retained=false,refused=0,scrolls=0,reads=0,unquiet=0,clock=realNow(),refusedAt=-1;
 const ref=tid=>'ui-'+tid.replace(/[^a-zA-Z0-9-]/g,'-');
 const element=(tid,extra={})=>({ref:ref(tid),tid,allowed_actions:['click'],...extra});
 const snapshot=task=>{
  const prefix=files?'MF;TF-2':workflow.prefix;
  // After a refusal the first two observations still differ (rows keep loading), then the epoch holds.
  const epoch=refused&&reads-refusedAt<=2?reads:'stable'+refused;
  if(files)epochs.push(epoch);
  const s={authenticated:true,origin:targetOrigin,loginom_build:'7.4',dom_epoch:{document:'browser',epoch},
   workflow_ref:{prefix,tab_tid:files?'files-tab':workflow.tab_tid},active_tab_ref:files?'files-tab':workflow.tab_tid,package_identity:null,
   observation_root:{ref:task.root_ref},observation_kind:task.discover_roots?'roots':'region',wizard:{status:'absent'},
   prepared_node_context:{...node,verified:true,surface:'graph',locked:false},file_storage:files?{status:'observed',directory:'/user'}:undefined,
   ui:{dialogs:[],masks:[],truncated:{dialogs:false,masks:false},elements:[
    element('MF;cntMain;tlbMainToolbar'),element('MF;cntMain;tlbMainToolbar;btnFilestorage'),
    element('MF;cntMain;cntWorkspace;Workspace;t.br'),element(workflow.tab_tid),element('files-tab'),
    element(workflow.prefix+';ModelForm;cmpDiagram'),element(prefix+';NavigationBar;NavigationPanel'),
    element(prefix+';FileStorageForm;btnRefresh'),element(prefix+';FileStorageForm;pnlFileStorage;tbl'),
    element(prefix+';FileStorageForm;colName_anchor',{label:'anchor',allowed_actions:['scroll'],interaction:{state:'point_observed'},scroll:{ref:'owner',top:moved?1000:0,max_top:3000}}),
    ...(moved?[element(prefix+';FileStorageForm;colName_wanted.csv',{label:'wanted.csv',allowed_actions:['click','double_click'],storage_entry:{kind:'file',bytes:12}})]:[])]}};
  if(files&&refused&&change==='folder')s.file_storage.directory='/other';
  if(files&&refused&&change==='tab')s.active_tab_ref='other';
  if(files&&refused&&change==='package')s.package_identity={name:'other'};
  return s;
 };
 const options={operation:{id:'export'},targetOrigin,targetBuild:'7.4',storageDirectories:{packages:'/user',inputs:'/user',exports:'/user'},
  receiptOptions:()=>({}),onRecord:async e=>{records.push(e);return e;},
  artifactStore:{outputSessionId:'session',stageOutput:async()=>({artifact_id:'artifact',path:'/private/wanted.csv',release:async()=>{},
   verify:async()=>({artifact_id:'artifact',bytes:12,sha256:'abc'}),retain:async()=>{retained=true;}})},
  execute:async source=>{
   if(source.startsWith('async page=>('))return {...node,verified:!files,surface:'graph',locked:false};
   if(source.includes('async function browserArtifactDownload')){
    downloaded=true;return {operation_id:'export:export-download',action_key:'artifact.download',status:'SUCCEEDED',cleanup_complete:true,
     output:{destination:'/user/wanted.csv',artifact_id:'artifact',download_completed:true,output_binding:{execution_id:'exec'},suggested_name:'wanted.csv'}};
   }
   const match=source.match(/\)\(page, (\{"mode":[\s\S]*?\}), (?:async )?function readPreparedNodeContext/);
   assert.ok(match,'production observation or gesture');const task=JSON.parse(match[1]);
   if(task.mode==='act'){
    if(task.action.ref.endsWith('btnFilestorage'))files=true;
    if(task.action.ref===ref(workflow.tab_tid))files=false;
    if(task.action.verb==='scroll'){
     scrolls++;clock+=stepMs;
     // A repeated gesture may only start from a settled table: the last two observations carry one epoch.
     if(refused&&epochs.at(-1)!==epochs.at(-2))unquiet++;
     if(refused<refusals){refused++;refusedAt=reads;
      return {status:'NOT_APPLIED',action_key:'ui.act',operation_id:task.operation_id,phase:'preconditions',effect_possible:effect,cleanup_complete:!unclean,
       error:{code:'UI_EPOCH_CHANGED'},trace:applied?[{event:'ui_gesture_applied'}]:[{event:'ui_preconditions_verified'}]};}
     moved=true;return {status:'SUCCEEDED',action_key:'ui.act',operation_id:task.operation_id,effect_possible:true,cleanup_complete:true};
    }
    return {status:'SUCCEEDED',cleanup_complete:true};
   }
   reads++;return {status:'SUCCEEDED',output:snapshot(task)};
  }};
 if(stepMs)Date.now=()=>clock;
 const ctx={...node,node,workflow_ref:workflow,execution:{execution_id:'exec'},deadline:clock+deadlineMs};
 try{
  let result,failure;
  try{result=await readNativeExportFile(options,ctx,{destination:'/user/wanted.csv',configured:{destination_check:{verified:true,destination:'/user/wanted.csv',existed:false}}},
   {verified:true,owner_verified:true,status:'completed',execution_id:'exec'});}catch(error){failure=error;}
  return {result,failure,unquiet,scrolls,refused,downloaded,retained,records,
   reason:records.find(e=>e.phase==='export_file_read_refused_restored')?.proof.failure};
 }finally{Date.now=realNow;}
}
for(const refusals of [1,2,4,5,7])test('a scroll refused '+refusals+' times before its gesture is repeated once it has settled',async()=>{
 const r=await run({refusals});
 assert.ifError(r.failure);assert.equal(r.result.artifact_id,'artifact');assert.equal(r.retained,true);
 assert.equal(r.refused,refusals);assert.equal(r.scrolls,refusals+1);
});
test('a repeated scroll starts only from a table whose epoch held for two observations',async()=>{
 const r=await run({refusals:3});
 assert.ifError(r.failure);assert.equal(r.scrolls,4);assert.equal(r.unquiet,0);
 assert.deepEqual(r.records.filter(e=>e.phase==='export_file_step_epoch_refreshed').map(e=>[e.attempt,e.verb,e.settled]),[[1,'scroll',true],[2,'scroll',true],[3,'scroll',true]]);
});
test('the eighth refused attempt of one scroll is the last',async()=>{
 const r=await run({refusals:9});
 assert.match(r.failure.message,/downloading was not confirmed/);assert.equal(r.scrolls,8);assert.equal(r.downloaded,false);
 assert.equal(r.reason.reason,'Export storage gesture requires inspection');
});
for(const [label,options,reason] of [['effect possible',{effect:true},'Export storage gesture requires inspection'],
 ['cleanup incomplete',{unclean:true},'Export storage gesture requires inspection'],['after its gesture',{applied:true},'Export storage gesture requires inspection'],
 ['folder changed',{change:'folder'},null],['tab changed',{change:'tab'},null],['package changed',{change:'package'},null]])
 test('a refused scroll is not repeated: '+label,async()=>{
  const r=await run({refusals:5,...options});
  assert.match(r.failure.message,/downloading was not confirmed/);assert.equal(r.scrolls,1);assert.equal(r.downloaded,false);assert.equal(r.reason.reason,reason);
 });
test('repeated refusals never outlast the original deadline',async()=>{
 const r=await run({refusals:7,stepMs:4000,deadlineMs:20000});
 assert.ok(r.failure);assert.equal(r.downloaded,false);assert.ok(r.scrolls<8,String(r.scrolls));
});

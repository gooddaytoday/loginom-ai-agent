import {makeWorkspaceUiCode} from './workspace-ui.mjs';
import {makeNativeOutputDownloadCode,withBrowserReceipt} from './executor.mjs';
import {readPreparedNodeContext} from './node-context.mjs';
import {createHash} from 'node:crypto';
import {storageTidSuffix,requireExportDestination} from './storage-policy.mjs';
const need=(v,m)=>{if(!v)throw Error(m);},one=xs=>{need(xs.length===1,'Unique export file control required');return xs[0];};
export function retainedExportStorageTab(snapshot,retained,documentId){
 if(!retained||retained.document_id!==documentId||retained.document!==snapshot.dom_epoch?.document)return null;
 const matches=snapshot.ui.elements.filter(e=>e.ref===retained.ref&&e.tid===retained.tid&&e.allowed_actions.includes('click'));
 return matches.length===1?matches[0]:null;
}
// A completed navigation can detach its old breadcrumb before a detail read.
// Repeat the logical observation (including fresh roots), never the gesture.
export async function waitForExportStorageObservation({observe,condition,guard,quiet,sleep=ms=>new Promise(r=>setTimeout(r,ms))}){
 let staleReads=0,lastObservation=null;
 for(let i=0;i<100;i++){
  guard();
  try{const state=await observe();lastObservation=state;if(quiet(state)&&condition(state))return state;}
  catch(error){if(error.code!=='UI_ROOT_STALE'||++staleReads>3)throw error;}
  await sleep(100);
 }
 throw Object.assign(Error('Export storage did not settle'),{exportStorageObservation:lastObservation});
}
// Native tab reuse can restore a different ancestor, including Files root.
// Navigate only from newly confirmed ancestors, never repeat an unresolved
// gesture or traverse an unrelated restored subtree.
export async function navigateExportDirectory({directory,inDirectory,row,act}){
 const parts=directory.split('/').filter(Boolean),ancestors=['/'];
 need(parts.length>0&&parts.length<=32,'Bounded export path required');
 for(let i=1;i<=parts.length;i++)ancestors.push('/'+parts.slice(0,i).join('/'));
 let s=await inDirectory();
 if(!ancestors.includes(s.file_storage.directory)){
  await act(s,one(s.ui.elements.filter(e=>e.tid===s.workflow_ref.prefix+';cnrNaviMode;b.s_Сервер>Файлы')));s=await inDirectory(['/'],s);
 }
 const visited=new Set();
 for(let step=0;step<parts.length+4;step++){
  if(s.file_storage.directory===directory)return s;
  const current=s.file_storage.directory,index=ancestors.indexOf(current),workflow=JSON.stringify(s.workflow_ref);
  need(index>=0&&index<parts.length,'Export storage is outside the requested ancestry');
  const identity=JSON.stringify([workflow,current]);need(!visited.has(identity),'Export storage navigation cycle');visited.add(identity);
  const part=parts[index];s=await row(part);
  need(s.file_storage?.directory===current&&JSON.stringify(s.workflow_ref)===workflow,'Export storage parent differs');
  const e=one(s.ui.elements.filter(e=>e.tid===s.workflow_ref.prefix+';FileStorageForm;colName_'+storageTidSuffix(part)&&e.label===part&&e.storage_entry?.kind==='folder'));
  await act(s,e,'double_click');s=await inDirectory(undefined,s);
  // Native folder reuse can restore a preview tab below the destination.
  // Return only that confirmed descendant to Files; unrelated folders refuse.
  if(s.file_storage.directory.startsWith(directory+'/')){
   await act(s,one(s.ui.elements.filter(e=>e.tid===s.workflow_ref.prefix+';cnrNaviMode;b.s_Сервер>Файлы')));
   s=await inDirectory(['/'],s);
  }
  need(ancestors.includes(s.file_storage.directory),'Export storage is outside the requested ancestry');
 }
 need(s.file_storage.directory===directory,'Export destination not reached');return s;
}
export async function downloadExportWithFreshObservation({snapshot,file,download,refresh,guard}){
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b),original=snapshot;
 for(let attempt=0;attempt<3;attempt++){
  guard();const outcome=await download(snapshot,file,attempt);
  const checks=outcome.trace?.find(t=>t.event==='download_context_refused')?.checks;
  const contextEpoch=outcome.error?.code==='DOWNLOAD_CONTEXT_CHANGED'&&checks?.epoch===false
   &&['observation','authenticated','origin','build','workflow','tab','package','storage','dialogs','masks'].every(k=>checks[k]===true);
  const revealEpoch=outcome.phase==='revealing'&&outcome.error?.code==='DOWNLOAD_REVEAL_EPOCH_CHANGED';
  if(attempt===2||outcome.status!=='NOT_APPLIED'||outcome.effect_possible!==false||outcome.cleanup_complete!==true
   ||!contextEpoch&&!revealEpoch)return outcome;
  const fresh=await refresh(file.ref),matches=fresh.ui.elements.filter(e=>e.ref===file.ref&&e.tid===file.tid&&e.label===file.label&&e.storage_entry?.bytes===file.storage_entry.bytes);
  need(fresh.authenticated&&fresh.origin===original.origin&&fresh.loginom_build===original.loginom_build
   &&fresh.dom_epoch.document===original.dom_epoch.document&&same(fresh.workflow_ref,original.workflow_ref)
   &&fresh.active_tab_ref===original.active_tab_ref&&same(fresh.package_identity,original.package_identity)
   &&fresh.file_storage?.status==='observed'&&fresh.file_storage.directory===original.file_storage.directory
   &&!fresh.ui.dialogs.length&&!fresh.ui.masks.length&&matches.length===1,'Export download target changed during pre-gesture refresh');
  snapshot=fresh;file=matches[0];
 }
}
// Storage navigation and download never mutate the exported data. Their failed
// observation may be released only after a fresh return to the owned quiet graph.
export async function releaseRefusedExportRead({operationId,binding,navigationOnly,restore,release,record,failure}){
 if(navigationOnly!==true)return null;
 const restored=await restore();
 need(restored?.verified===true&&restored.cleanup_complete===true&&restored.quiet===true
  &&restored.node_context?.verified===true&&restored.node_context.surface==='graph'&&restored.node_context.locked===false
  &&['document_id','workflow_id','node_id'].every(k=>restored.node_context[k]===binding[k]),'Export refusal did not restore its quiet owned graph');
 await release();
 const proof={operation_id:operationId,binding,navigation_only:true,restored,lease_released:true,...(failure?{failure}:{})};
 await record('export_file_read_refused_restored',{proof});
 return {phase:'read',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
  verification:'text_export_read_refused_restored',proof};
}
// A virtual file row may not exist in the DOM until its page is rendered.
// Search only the observed folder, through bounded native scroll gestures.
// A gesture moves at most 1000 px. The budget follows the observed extent:
// an approach plus both directions is at most three folder lengths
// (LAB-1897: 1794 entries needed more than a fixed 40). Loginom 7.4.2 rows
// are ~24 px (1714 entries, max_top 40465); the cap covers the 10000-entry
// FileStore inventory at up to 32 px per row. The deadline bounds it all.
const EXPORT_SEARCH_STEP=1000,EXPORT_SEARCH_SCROLLS=3*Math.ceil(10000*32/EXPORT_SEARCH_STEP)+4;
const exportSearchBudget=scroll=>Math.min(EXPORT_SEARCH_SCROLLS,3*Math.ceil(Math.max(0,scroll.max_top)/EXPORT_SEARCH_STEP)+4);
// Loginom 7.4.2 Files orders file rows as this collation does (LAB-1843:
// 0 inversions over 2361 observed names). It only picks the first direction;
// absence still needs both directions from the kept scroll position.
const NATIVE_FILE_ORDER=new Intl.Collator('ru',{numeric:true});
export async function findNativeStorageRow({name,read,roots,ready,act,guard,folder}) {
 const suffix=';FileStorageForm;colName_'+storageTidSuffix(name);
 let binding=null,owner=null,lastTop=null,direction=null,reversed=false,budget=null;
 const exhausted=()=>Object.assign(Error('Export file search scroll budget exhausted'),{code:'EXPORT_SEARCH_BUDGET_EXHAUSTED'});
 const unavailable=(s,reason)=>Object.assign(new Error('Storage entry is unavailable in the observed folder: '+JSON.stringify(name)+' in '+JSON.stringify(s.file_storage.directory)),
  {code:'STORAGE_ENTRY_UNAVAILABLE',storage_entry:{name,directory:s.file_storage.directory,reason}});
 const bind=(s,detail=true)=>{
  if(folder){
   guard();
   // A remounted Files tab has a new DOM ref but keeps its logical workspace.
   need(s.dom_epoch?.document===folder.dom_epoch.document&&JSON.stringify(s.workflow_ref)===JSON.stringify(folder.workflow_ref),'Export search workspace changed');
   if(detail)need(s.active_tab_ref&&JSON.stringify(s.package_identity)===JSON.stringify(folder.package_identity)
    &&s.file_storage?.directory===folder.file_storage.directory,'Export search folder changed');
  }
  if(!detail)return;
  need(s.file_storage?.status==='observed','Export search folder unavailable');
  const value=JSON.stringify({workflow:s.workflow_ref,directory:s.file_storage.directory});
  if(binding===null)binding=value;else need(value===binding,'Export search folder changed');
 };
 const lookup=async(snapshot)=>{
  const r=snapshot??await read({discover_roots:true,storage_name:name});bind(r,false);
  const matches=r.ui.elements.filter(e=>e.tid===r.workflow_ref?.prefix+suffix);
  need(matches.length<=1,'Export file row is ambiguous');if(!matches.length)return;
  const found=await read({root_ref:matches[0].ref,storage_name:name});bind(found);
  need(found.ui.elements.filter(e=>e.tid===found.workflow_ref.prefix+suffix&&e.label===name).length===1,'Export file name changed');return found;
 };
 const table=()=>ready(async()=>{
  if(folder)guard();const r=await roots();bind(r,false);
  const es=r.ui.elements.filter(e=>e.tid===r.workflow_ref?.prefix+';FileStorageForm;pnlFileStorage;tbl');
  need(es.length<=1,'Export table ambiguous');if(!es.length)return r;
  // The name scopes the cached-file check. The table itself is an unfiltered root.
  const view=await read({root_ref:es[0].ref,...(folder?{storage_name:name}:{})},null);
  if(folder&&view.file_storage?.status==='observed')bind(view);
  return view;
 },s=>s.file_storage?.status==='observed'&&(!folder||s.file_storage.requested_file_cached!==true
  ||s.ui.elements.some(e=>e.tid?.startsWith(s.workflow_ref.prefix+';FileStorageForm;colName_'))));
 guard();const initial=await lookup();if(initial)return initial;
 let s=await table();bind(s);
 // Loginom 7.4.2 Files has no name filter (LAB-1872). Approach the target's
 // native place without the per-step row lookup: each gesture is issued from
 // the previous gesture's own settled post-scroll observation (or one roots +
 // table read when it is unsettled) until its file rows reach the target name.
 // The search below then reads there and, on a miss, still covers both
 // directions before folder_end. The approach shares its gesture budget.
 let jumps=0;
 for(let j=s,dir=null,top=null;jumps<EXPORT_SEARCH_SCROLLS;){
  guard();
  // The target already rendered in this observation: inspect it below.
  if(j.ui.elements.some(e=>e.tid===j.workflow_ref?.prefix+suffix))break;
  const anchors=j.ui.elements.filter(e=>e.tid?.startsWith(j.workflow_ref.prefix+';FileStorageForm;colName_')&&e.scroll&&e.allowed_actions?.includes('scroll')&&e.interaction?.state==='point_observed');
  const files=j.ui.elements.filter(r=>r.tid?.startsWith(j.workflow_ref.prefix+';FileStorageForm;colName_')&&r.storage_entry?.kind==='file'&&typeof r.label==='string');
  if(!anchors.length||!files.length)break;
  const e=anchors[0],scroll=e.scroll;
  need(anchors.every(a=>a.scroll.ref===scroll.ref),'Export search scroll owner ambiguous');
  budget??=exportSearchBudget(scroll);if(jumps>=budget)break;
  if(top!==null)need(dir==='up'?scroll.top<top:scroll.top>top,'Export search scroll did not advance');
  const below=NATIVE_FILE_ORDER.compare(name,files.at(-1).label)>0,above=NATIVE_FILE_ORDER.compare(name,files[0].label)<0;
  dir??=below?'down':above?'up':null;
  if(dir==='down'?!below||scroll.top>=scroll.max_top:dir!=='up'||!above||scroll.top===0)break;
  top=scroll.top;jumps++;
  const next=await act(j,e,'scroll',{delta_y:dir==='up'?-Math.min(1000,scroll.top):Math.min(1000,scroll.max_top-scroll.top)});
  // A settled post-scroll observation issues the next gesture; otherwise
  // (rows not yet hit-testable, or no observation) read roots and the table.
  if(next?.ui?.elements){bind(next);need(next.dom_epoch?.document===s.dom_epoch?.document,'Export search owner changed');}
  const settled=next?.ui?.elements?.some(e=>e.tid?.startsWith(next.workflow_ref?.prefix+';FileStorageForm;colName_')&&e.scroll&&e.allowed_actions?.includes('scroll')&&e.interaction?.state==='point_observed');
  j=settled?next:await table();bind(j);
 }
 // Shared storage folders grow with every export; t11 needed ~19600 px.
 // The operation deadline still bounds the whole search through guard().
 for(let step=jumps;step<=EXPORT_SEARCH_SCROLLS;step++){
  guard();
  const found=await lookup();if(found)return found;
  s=await table();bind(s);
  const rendered=folder&&await lookup(s);if(rendered)return rendered;
  const anchors=s.ui.elements.filter(e=>e.tid?.startsWith(s.workflow_ref.prefix+';FileStorageForm;colName_')&&e.scroll&&e.allowed_actions.includes('scroll')&&e.interaction?.state==='point_observed');
  if(!anchors.length)throw unavailable(s,'no_scroll_owner');
  const e=anchors[0],scroll=e.scroll;
  need(anchors.every(a=>a.scroll.ref===scroll.ref),'Export search scroll owner ambiguous');
  if(owner===null){
   owner=scroll.ref;
   const files=s.ui.elements.filter(r=>r.tid?.startsWith(s.workflow_ref.prefix+';FileStorageForm;colName_')&&r.storage_entry?.kind==='file'&&typeof r.label==='string');
   const below=files.length>0&&NATIVE_FILE_ORDER.compare(name,files.at(-1).label)>0;
   direction=scroll.top>0&&!below?'up':'down';reversed=scroll.top===0;
  }
  need(scroll.ref===owner,'Export search scroll owner changed');
  if(lastTop!==null)need(direction==='up'?scroll.top<lastTop:scroll.top>lastTop,'Export search scroll did not advance');
  if(direction==='up'&&scroll.top===0){if(reversed)throw unavailable(s,'folder_end');direction='down';lastTop=null;reversed=true;}
  if(direction==='down'&&scroll.top>=scroll.max_top){if(reversed||scroll.top===0)throw unavailable(s,'folder_end');direction='up';lastTop=null;reversed=true;}
  budget??=exportSearchBudget(scroll);if(step>=budget)throw exhausted();
  const delta=direction==='up'?-Math.min(1000,scroll.top):Math.min(1000,scroll.max_top-scroll.top);
  lastTop=scroll.top;await act(s,e,'scroll',{delta_y:delta});
 }
 throw exhausted();
}
const EXPORT_RETURN_RESERVE_MS=60000;
// Navigates only the assigned storage path using the existing observed UI
// controls. Downloads use the shared artifact primitive, never a network API.
export async function readNativeExportFile(options,ctx,configuration,execution){
 const {operation,execute,onRecord,receiptOptions,artifactStore,targetOrigin,targetBuild}=options;
 const destination=configuration?.destination,check=configuration?.configured?.destination_check;
 need(typeof destination==='string'&&check?.verified&&check.destination===destination&&!check.rejected
  &&(!check.existed||check.overwrite==='replace'&&check.decision==='replace')
  &&execution?.verified&&execution.owner_verified&&execution.status==='completed'&&execution.execution_id===ctx.execution.execution_id,'Native export provenance incomplete');
 requireExportDestination(destination,options.storageDirectories);
 const binding={document_id:ctx.document_id,workflow_ref:ctx.workflow_ref,node:ctx.node};
 const owner=await execute(`async page=>(${readPreparedNodeContext.toString()})(page,${JSON.stringify(binding)})`);
 need(owner.verified&&owner.surface==='graph','Export graph changed before file read');
 const fileBinding={session_id:artifactStore.outputSessionId,document_id:ctx.document_id,workflow_id:ctx.workflow_ref.workflow_id,node_id:ctx.node.node_id,execution_id:ctx.execution.execution_id,destination};
 const lease=await artifactStore.stageOutput(fileBinding),name=destination.split('/').at(-1),directory=destination.slice(0,-name.length-1);
 let sequence=0,uncertain=false,retained=false,released=false,navigationOnly=true,journalFailed=false,observationDocument=null,readStep='storage_navigation';
 const guard=()=>{ctx.signal?.throwIfAborted();need(Date.now()<ctx.deadline,'Export file read deadline elapsed');};
 // The file search stops early enough for the refusal path to return to the
 // quiet graph and release the lease (LAB-1897: that return took <=1.8 s).
 const reserve=Math.min(EXPORT_RETURN_RESERVE_MS,Math.floor((ctx.deadline-Date.now())/2));
 const searchGuard=()=>{guard();if(Date.now()>=ctx.deadline-reserve)throw Object.assign(Error('Export file search time exhausted'),{code:'EXPORT_SEARCH_TIME_EXHAUSTED'});};
 const record=async(phase,data)=>{try{const r=await onRecord({phase,operation_id:operation.id,...data});need(r?.phase===phase&&r.operation_id===operation.id,'Export file receipt not acknowledged');}catch(error){journalFailed=true;throw error;}};
 const recordDiagnostic=async(phase,data)=>{try{await onRecord({phase,operation_id:operation.id,...data});}catch{}};
 const base={expected_origin:targetOrigin,expected_build:targetBuild};
 const read=async(options,rootName=options.storage_name)=>{
  for(let attempt=0;attempt<3;attempt++){
   guard();
   if(attempt&&options.root_ref){
    const roots=await read({discover_roots:true,...(rootName?{storage_name:rootName}:{})});
    const matches=roots.ui.elements.filter(e=>e.ref===options.root_ref);
    need(matches.length===1&&roots.ui.elements.filter(e=>e.tid===matches[0].tid).length===1,'Export observation root changed during scan refresh');
   }
   guard();const r=await execute(makeWorkspaceUiCode({mode:'observe',...base,...options}));
   if(r.status!=='SUCCEEDED'){
    const limits=r.trace?.filter(t=>t.event==='ui_scan_limit'),scan=limits?.at(-1);
    const timeRefusal=observationDocument!==null&&readStep==='storage_navigation'&&r.status==='NOT_APPLIED'&&r.action_key==='workspace.observe'&&r.phase==='observing'
     &&r.effect_possible===false&&r.cleanup_complete===true&&r.error?.code==='UI_SCAN_LIMIT'
     &&r.output?.observation_required===true&&r.output.scan?.complete===false&&r.output.scan.limit_exceeded===true
     &&limits?.length>0&&limits.every(t=>t.limit_kind==='time')
     &&!r.trace.some(t=>['ui_preconditions_verified','ui_gesture_applied'].includes(t.event));
    if(timeRefusal){
     // Rediscover this exact DOM root before another no-effect detail read.
     // Keep the requested name and original node deadline; never replay navigation.
     await recordDiagnostic('export_file_observation_scan_refused',{attempt:attempt+1,
      scope:options.discover_roots?'roots':options.root_ref?'region':'workspace',
      limit_kind:'time',scan_stage:['collect','metadata','output_definitions','import_definitions','controls','data_views'].includes(scan.scan_stage)?scan.scan_stage:'unknown',
      retry:attempt<2});
     if(attempt<2)continue;
    }
    throw Object.assign(Error('Export storage observation failed: '+(r.error?.code??'UNKNOWN')+' '+(r.error?.message??'')),{code:r.error?.code});
   }
   const document=r.output?.dom_epoch?.document;
   need(typeof document==='string'&&document.length>0&&(!observationDocument||document===observationDocument),'Export observation document changed');
   observationDocument??=document;return r.output;
  }
 };
 const quiet=s=>s.authenticated&&s.origin===targetOrigin&&s.loginom_build===targetBuild&&!s.ui.dialogs.length&&!s.ui.masks.length;
 const ready=async(observe,condition)=>{
  try{return await waitForExportStorageObservation({observe,condition,guard,quiet});}
  catch(error){const s=error.exportStorageObservation;if(s)await recordDiagnostic('export_file_observation_unsettled',{
   observed:{authenticated:s.authenticated,origin:s.origin,build:s.loginom_build,workflow:s.workflow_ref,storage:s.file_storage,
    dialogs:s.ui.dialogs.map(d=>({kind:d.kind,ref:d.ref})),masks:s.ui.masks.map(m=>({kind:m.kind,target_tid:m.target_tid})),epoch:s.dom_epoch},
   quiet:quiet(s),condition:condition(s)});throw error;}
 };
 const roots=()=>read({discover_roots:true});
 const act=async(s,e,verb='click',extra={})=>{
  const original={workflow:s.workflow_ref,directory:s.file_storage?.directory,package:s.package_identity,tid:e.tid,label:e.label,root:s.observation_root?.ref,tab:s.active_tab_ref};
  const refresh=verb==='click'&&e.tid===s.workflow_ref.prefix+';FileStorageForm;btnRefresh';
  // D64: a virtual list can keep loading rows, so a scroll refused before its gesture is awaited and repeated up to 8 times.
  const scrollRow=verb==='scroll'&&e.tid?.startsWith(s.workflow_ref.prefix+';FileStorageForm;colName_');
  for(let attempt=0;attempt<(scrollRow?8:3);attempt++){
  guard();need(quiet(s)&&e.allowed_actions.includes(verb),'Export storage gesture unavailable');
  const fileRow=e.tid?.startsWith(s.workflow_ref.prefix+';FileStorageForm;colName_');
  const allowed=verb==='scroll'&&fileRow&&e.scroll
   ||verb==='double_click'&&fileRow&&e.storage_entry?.kind==='folder'
   ||verb==='click'&&(e.tid==='MF;cntMain;tlbMainToolbar;btnFilestorage'
    ||e.tid===ctx.workflow_ref.tab_tid||e.tid===options.storageContinuation?.tid
    ||e.tid===s.workflow_ref.prefix+';cnrNaviMode;b.s_Сервер>Файлы'
    ||e.tid===s.workflow_ref.prefix+';FileStorageForm;btnRefresh'
    ||fileRow&&e.storage_entry?.kind==='file');
  if(!allowed){navigationOnly=false;throw Error('Export read contains an unknown or mutating storage gesture');}
  const id=operation.id+':export-file-'+(++sequence),action={verb,ref:e.ref,...extra},signature=createHash('sha256').update(JSON.stringify({action,snapshot:s})).digest('hex');
  await record('export_file_step_prepared',{id,action,signature});uncertain=true;
  const r=await execute(withBrowserReceipt('('+makeWorkspaceUiCode({mode:'act',operation_id:id,snapshot:s,action,...base})+')(page)',{...receiptOptions(id,'ui.act',signature),operation_id:id}));
  if(r.action_key&&r.action_key!=='ui.act'||r.operation_id&&r.operation_id!==id)navigationOnly=false;
  await record('export_file_step_completed',{id,outcome:r});need(navigationOnly,'Export gesture receipt identity differs');uncertain=r.cleanup_complete!==true;
  if(r.status==='NOT_APPLIED'&&r.effect_possible===false&&r.cleanup_complete===true&&r.error?.code==='UI_EPOCH_CHANGED'&&attempt<(scrollRow?7:2)
   &&!(scrollRow&&r.trace?.some(t=>t.event==='ui_gesture_applied'))){
   // Keep the stable table root during scroll retries: virtual rows can
   // detach after the gesture, so they cannot own its post-observation.
   const readFresh=()=>read({root_ref:verb==='scroll'?original.root:e.ref});
   let fresh=await readFresh();
   if(scrollRow){
    // Wait for the list to go quiet: two consecutive observations with one dom_epoch.
    let settled=false;
    for(let i=0;i<20&&!settled;i++){
     await new Promise(r=>setTimeout(r,100));guard();
     const next=await readFresh();settled=JSON.stringify(next.dom_epoch)===JSON.stringify(fresh.dom_epoch);fresh=next;
    }
    await record('export_file_step_epoch_refreshed',{id,attempt:attempt+1,verb,reason:'export_storage_epoch_changed',settled});
   }
   const matches=fresh.ui.elements.filter(x=>x.ref===e.ref&&x.tid===original.tid&&x.label===original.label);
   need(quiet(fresh)&&JSON.stringify(fresh.workflow_ref)===JSON.stringify(original.workflow)&&fresh.file_storage?.directory===original.directory
    &&JSON.stringify(fresh.package_identity)===JSON.stringify(original.package)&&matches.length===1
    &&(!scrollRow||fresh.active_tab_ref===original.tab)
    &&(!refresh||fresh.active_tab_ref===original.tab&&fresh.file_storage?.status==='observed'&&matches[0].interaction?.state==='point_observed'),
    'Export control changed during pre-gesture refresh');
   s=fresh;e=matches[0];continue;
  }
  if(verb==='scroll'&&fileRow&&original.root&&r.status==='AMBIGUOUS'&&!uncertain
   &&['UI_SCAN_LIMIT','UI_SCROLL_NOT_CONFIRMED'].includes(r.error?.code)){
   // The navigation may have completed. Observe its stable table once and
   // let the bounded search inspect fresh rows; never replay this gesture.
   const fresh=await read({root_ref:original.root});
   need(quiet(fresh)&&JSON.stringify(fresh.workflow_ref)===JSON.stringify(original.workflow)
    &&fresh.active_tab_ref===original.tab&&JSON.stringify(fresh.package_identity)===JSON.stringify(original.package)
    &&fresh.observation_root?.ref===original.root&&fresh.file_storage?.status==='observed'
    &&fresh.file_storage.directory===original.directory,'Export storage changed after its completed scroll');
   return;
  }
  need(r.status==='SUCCEEDED'&&!uncertain,'Export storage gesture requires inspection');
  // A confirmed scroll's own observation issues the next search gesture (LAB-1872).
  return verb==='scroll'&&r.output?.ui&&quiet(r.output)?r.output:undefined;
  }
 };
 const inDirectory=(expected,previous)=>ready(async()=>{const r=await roots(),e=r.ui.elements.find(e=>e.tid===r.workflow_ref?.prefix+';NavigationBar;NavigationPanel');return e?read({root_ref:e.ref}):r;},s=>s.file_storage?.status==='observed'
  &&(expected===undefined||(Array.isArray(expected)?expected:[expected]).includes(s.file_storage.directory))
  &&(!previous||s.file_storage.directory!==previous.file_storage.directory||JSON.stringify(s.workflow_ref)!==JSON.stringify(previous.workflow_ref)));
 const row=(name,folder)=>findNativeStorageRow({name,folder,read,roots,ready,act,guard:searchGuard});
 const returnToWorkflow=async(refreshTabs=false,beforeReturn=null)=>{
  readStep='return_node_context';
  const current=await execute(`async page=>(${readPreparedNodeContext.toString()})(page,${JSON.stringify(binding)})`);
  if(current.verified&&current.surface==='graph'&&current.locked===false)return {continuation:null,node_context:current};
  // A fresh tab observation precedes the sole return gesture. Never open a
  // second package or guess a tab after an uncertain navigation.
  readStep='return_workspace_roots';
  let r=await roots();const workspace=one(r.ui.elements.filter(e=>e.tid==='MF;cntMain;cntWorkspace;Workspace;t.br'));
  readStep='return_tabs_observation';
  try{r=await read({root_ref:workspace.ref});}
  catch(error){
   if(!refreshTabs||error.code!=='UI_ROOT_STALE')throw error;
   // Only the pre-gesture tab read may be repeated, with a freshly issued root.
   // Recovery and failures after the return gesture never enter this refresh.
   // Root discovery omits active_tab_ref and package_identity. Preserve the
   // last complete Files observation across the read-only root refresh.
   const before=beforeReturn;
   need(before&&quiet(before),'Export return observation baseline unavailable');
   r=await roots();
   need(quiet(r)&&JSON.stringify(r.workflow_ref)===JSON.stringify(before.workflow_ref),
    'Export return workspace changed during observation refresh');
   const fresh=one(r.ui.elements.filter(e=>e.tid==='MF;cntMain;cntWorkspace;Workspace;t.br'));
   r=await read({root_ref:fresh.ref});
   need(quiet(r)&&['workflow_ref','active_tab_ref','package_identity'].every(k=>JSON.stringify(r[k])===JSON.stringify(before[k])),
    'Export return workspace changed during observation refresh');
  }
  const storageTab=one(r.ui.elements.filter(e=>e.tid===r.workflow_ref.tab_tid));
  const continuation={document_id:ctx.document_id,document:r.dom_epoch.document,tid:storageTab.tid,ref:storageTab.ref};
  readStep='return_tab_gesture';
  try{await act(r,one(r.ui.elements.filter(e=>e.tid===ctx.workflow_ref.tab_tid)));}
  catch(error){if(!navigationOnly||journalFailed)throw error;}
  // The return click is navigation too: only the fresh owned graph below
  // proves restoration, even when that click's post-observation failed.
  for(let i=0;i<50;i++){
   readStep='return_graph_context';
   guard();const actual=await execute(`async page=>(${readPreparedNodeContext.toString()})(page,${JSON.stringify(binding)})`);
   if(actual.verified&&actual.surface==='graph')return {continuation,node_context:actual};
   await new Promise(r=>setTimeout(r,100));
  }
  throw Error('Export file read did not return to its workflow');
 };
 try{
  await record('export_file_lease_prepared',{binding:fileBinding,artifact_id:lease.artifact_id});
  let r=await roots(),retainedTab=null;
  if(options.storageContinuation){
   const tabs=one(r.ui.elements.filter(e=>e.tid==='MF;cntMain;cntWorkspace;Workspace;t.br'));
   const observed=await read({root_ref:tabs.ref});retainedTab=retainedExportStorageTab(observed,options.storageContinuation,ctx.document_id);
   if(retainedTab){await record('export_file_tab_reused',{document_id:ctx.document_id,tab_tid:retainedTab.tid,tab_ref:retainedTab.ref});await act(observed,retainedTab);}
  }
  if(!retainedTab){
   r=await roots();const toolbar=one(r.ui.elements.filter(e=>e.tid==='MF;cntMain;tlbMainToolbar'));
   r=await read({root_ref:toolbar.ref});await act(r,one(r.ui.elements.filter(e=>e.tid==='MF;cntMain;tlbMainToolbar;btnFilestorage')));
  }
  let s=await navigateExportDirectory({directory,inDirectory,row,act});
  r=await roots();const refreshRoot=one(r.ui.elements.filter(e=>e.tid===r.workflow_ref.prefix+';FileStorageForm;btnRefresh'));
  const details=await read({root_ref:refreshRoot.ref}),refresh=one(details.ui.elements.filter(e=>e.tid===details.workflow_ref.prefix+';FileStorageForm;btnRefresh'));
  const sameStorage=(before,after)=>quiet(after)&&after.file_storage?.status==='observed'&&after.file_storage.directory===directory
   &&before.active_tab_ref&&after.active_tab_ref===before.active_tab_ref
   &&['workflow_ref','package_identity'].every(k=>JSON.stringify(after[k])===JSON.stringify(before[k]));
  need(sameStorage(s,details),'Export refresh storage context changed');
  if(refresh.interaction?.state==='outside_viewport'){
   guard();
   const geometry=await execute(`async page=>page.evaluate(({tid,ref,epoch,tabTid,tabRef,origin})=>{
    const elements=document.querySelectorAll('[data-tid='+JSON.stringify(tid)+']');
    const element=elements.length===1?elements[0]:null;
    const state=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
    const tabs=document.querySelectorAll('[data-tid='+JSON.stringify(tabTid)+'].x-tab-active');
    if(location.origin!==origin||state?.document!==document||state.epoch!==epoch||!element||state.ids.get(element)!==ref
     ||tabs.length!==1||state.ids.get(tabs[0])!==tabRef)return null;
    const button=element.getBoundingClientRect();
    const ancestors=[];
    let owner=null;
    for(let p=element;p&&ancestors.length<24;p=p.parentElement){
     const r=p.getBoundingClientRect(),s=getComputedStyle(p);
     ancestors.push({tag:p.tagName,tid:p.getAttribute('data-tid'),box:{x:r.x,y:r.y,width:r.width,height:r.height},
      client_width:p.clientWidth,scroll_width:p.scrollWidth,scroll_left:p.scrollLeft,overflow_x:s.overflowX,min_width:s.minWidth});
     if(owner||p===element||p===document.body||p===document.scrollingElement||!['auto','scroll','hidden'].includes(s.overflowX))continue;
     const right=r.left+p.clientLeft+p.clientWidth;
     if(button.right>right)owner={element:p,right};
    }
    let scroll=null;
    if(owner&&button.left>=innerWidth&&button.top<innerHeight&&button.bottom>0){
     const p=owner.element,from=p.scrollLeft;
     const delta=Math.min(Math.ceil(button.right-Math.min(innerWidth,owner.right)),p.scrollWidth-p.clientWidth-from);
     if(delta>0){
      p.scrollTo({left:from+delta,behavior:'instant'});
      scroll={from,to:p.scrollLeft};
     }
    }
    return {viewport:{width:innerWidth,height:innerHeight},ancestors,scroll};
   },${JSON.stringify({tid:refresh.tid,ref:refresh.ref,epoch:details.dom_epoch.document,tabTid:details.workflow_ref.tab_tid,
    tabRef:details.active_tab_ref,origin:targetOrigin})})`);
   await recordDiagnostic('export_file_refresh_geometry',{geometry});
   need(geometry,'Export refresh control changed before revealing it');
   if(geometry.scroll&&geometry.scroll.to>geometry.scroll.from){
    // The toolbar scroll changes the hit point. Click only from a new
    // observation of the same control and Files context.
    const revealed=await read({root_ref:refresh.ref});
    need(sameStorage(details,revealed),'Export refresh storage context changed');
    const button=one(revealed.ui.elements.filter(e=>e.ref===refresh.ref&&e.tid===refresh.tid));
    need(button.interaction?.state==='point_observed','Export refresh control still has no interaction point');
    await act(revealed,button);
   }else{
    const current=await inDirectory(directory);
    need(sameStorage(details,current),'Export refresh storage context changed');
    await act(current,one(current.ui.elements.filter(e=>e.tid===current.workflow_ref.prefix+';cnrNaviMode;b.s_Сервер>Файлы')));
    await inDirectory('/',current);
    await navigateExportDirectory({directory,inDirectory,row,act});
    await record('export_file_directory_refreshed',{directory,via:'native_directory_navigation'});
   }
  }else await act(details,refresh);
  const folder=await inDirectory(directory);
  s=await row(name,folder);need(s.file_storage?.directory===directory,'Export file directory differs');
  const e=one(s.ui.elements.filter(e=>e.tid===s.workflow_ref.prefix+';FileStorageForm;colName_'+storageTidSuffix(name)&&e.label===name)),bytes=e.storage_entry?.bytes;
  need(Number.isSafeInteger(bytes)&&bytes>=0&&bytes<=16*1024*1024,'Export output size is unavailable or exceeds limit');
  let id;
  readStep='download';
  const downloaded=await downloadExportWithFreshObservation({snapshot:s,file:e,guard,refresh:ref=>read({root_ref:ref}),download:async(snapshot,file,attempt)=>{
   id=operation.id+':export-download'+(attempt?'-'+attempt:'');
   const task={...base,storage_directories:options.storageDirectories,operation_id:id,artifact:{artifact_id:lease.artifact_id,name},output_binding:{...fileBinding,directory},expected_bytes:bytes,
    snapshot,file_ref:file.ref,observation_id:snapshot.observation_id,download_path:lease.path};
   const signature=createHash('sha256').update(JSON.stringify({...task,download_path:undefined})).digest('hex');
   await record('export_file_download_prepared',{binding:fileBinding,artifact_id:lease.artifact_id,bytes,id,signature});
   guard();uncertain=true;
   const result=await execute(withBrowserReceipt('('+makeNativeOutputDownloadCode(task)+')(page)',{...receiptOptions(id,'artifact.download',signature),operation_id:id}));
   if(result.action_key!=='artifact.download'||result.operation_id!==id)navigationOnly=false;
   await record('export_file_download_completed',{id,outcome:result});need(navigationOnly,'Export download receipt identity differs');uncertain=result.cleanup_complete!==true;return result;
  }});
  need(downloaded.status==='SUCCEEDED'&&!uncertain&&downloaded.output?.destination===destination&&downloaded.output.artifact_id===lease.artifact_id
   &&downloaded.output.download_completed&&downloaded.output.output_binding?.execution_id===ctx.execution.execution_id,'Native export download unconfirmed');
  readStep='verify_file';
  const artifact=await lease.verify(downloaded.output.suggested_name,bytes);
  const result={artifact_id:artifact.artifact_id,destination,bytes:artifact.bytes,sha256:artifact.sha256,execution_id:ctx.execution.execution_id,verification_id:id,freshness_basis:check.existed?'explicit_replace_and_completed_native_execution':'native_absence_check_and_completed_execution'};
  await record('export_file_bytes_verified',{binding:fileBinding,result});
  const restored=await returnToWorkflow(true,s);
  readStep='retain_file';await lease.retain();retained=true;
  readStep='record_completion';await record('export_file_read_completed',{result,workflow_return_verified:true});options.rememberStorageContinuation?.(restored.continuation);return result;
 }catch(error){
  // Preserve the original failure before restoration changes the step or
  // replaces its error. Never copy arbitrary messages, URLs or local paths.
  const failure={step:readStep,code:/^[A-Z][A-Z0-9_]{0,79}$/.test(error?.code??'')?error.code:null,
   kind:['Error','TypeError','RangeError','SyntaxError','ReferenceError','TimeoutError','AbortError','TargetClosedError'].includes(error?.name)?error.name:'OtherError',
   reason:['Unique export file control required','Export observation document changed','Export storage gesture requires inspection',
    'Export file read did not return to its workflow','Output lease owner changed','Unverified output cannot be retained',
    'Invalid artifact identity','Artifact must be a regular file','Artifact changed before reading',
    'Artifact size or SHA does not match the admitted identity'].includes(error?.message)?error.message:null};
  uncertain=true;
  try{
   const refusal=await releaseRefusedExportRead({operationId:operation.id,binding:fileBinding,navigationOnly:navigationOnly&&!journalFailed,record,failure,
    restore:async()=>{await returnToWorkflow();
     // Root discovery deliberately omits dialogs/masks and the UI workflow
     // has only tab/prefix. Read the full surface with the native owner binding.
     const regions=await read({discover_roots:true,prepared_node_context:binding});
     const root=one(regions.ui.elements.filter(e=>e.tid===ctx.workflow_ref.prefix+';ModelForm;cmpDiagram'));
     const graph=await read({root_ref:root.ref,prepared_node_context:binding});
     need(quiet(graph)&&graph.observation_kind!=='roots'&&graph.ui.truncated?.dialogs===false&&graph.ui.truncated?.masks===false
      &&graph.wizard?.status==='absent'&&['tab_tid','prefix'].every(k=>graph.workflow_ref?.[k]===ctx.workflow_ref[k]),
      'Export refusal workflow is not quiet or changed');
     return {verified:true,cleanup_complete:true,quiet:true,node_context:graph.prepared_node_context};},
    release:async()=>{await lease.release();released=true;}});
   if(refusal)throw Object.assign(Error('The native export completed, but downloading was not confirmed. The original quiet workflow is restored. Save the scenario and report downloading as unconfirmed; do not repeat the export.'),{nodePhaseRefusal:refusal});
   throw error;
  }catch(restorationError){uncertain=true;throw restorationError;}
 }finally{if(!uncertain&&!retained&&!released)await lease.release();}
}

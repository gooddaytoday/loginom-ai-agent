import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {makePackageCleanupCode} from '../../../packages/loginom-runtime/client/lib/package-cleanup.mjs';

// Exercise the actual cold finally block after the saved readonly refusal.
// Native identity/dirty/foreign-package guards are covered by package-cleanup.test.
const source=await readFile(new URL('../cold-check.mjs',import.meta.url),'utf8');
const body=source.slice(source.indexOf('} finally {\n  // Cold teardown:')+11,source.indexOf('\nasync function loadSaved'));
const run=new (Object.getPrototypeOf(async function(){}).constructor)('f',
 `const {state,saved,session,config,makePackageCleanupCode,makeFailedOpenCleanupCode,makeColdOpenDiagnosticCode,rawExecute,record,page,writeFile,join,args,context}=f;const signals=[],handlers=[];const process={off(){}};${body.slice(0,body.lastIndexOf('}'))}`);
const path='/own/saved.lgp';

const catchStart=source.indexOf('} catch(error) {\n  state.failure=');
const catchEnd=source.indexOf('} finally {\n  // Cold teardown:',catchStart);
const handleFailure=new Function('state','config','loginPassword','error',source.slice(catchStart+'} catch(error) {'.length,catchEnd));
for(const scenario of ['fallback error','prepared reason','preclassified reason'])test('cold refusal redacts known secrets before recording '+scenario,async()=>{
 const {makeFailedOpenCleanupCode,makeColdOpenDiagnosticCode}=await import('../../../packages/loginom-runtime/client/lib/package-cleanup.mjs');
 const config={api_key:'SYNTHETIC_API_KEY_CANARY',loginom_url:'http://loginom.invalid/app/',workflow_profile:{loginom_user:'own'}};
 const loginPassword='SYNTHETIC_PASSWORD_CANARY',reason=`Open failed: ${config.api_key}; ${loginPassword}`;
 const error=Error(reason),state={openAttempted:true,openDeadline:Date.now()};
 if(scenario==='prepared reason')state.prepared={status:'NOT_READY',reason,effect_possible:true};
 if(scenario==='preclassified reason'){
  state.prepared={status:'NOT_READY',reason,effect_possible:true};
  state.openFailure={status:'NOT_READY',reason};
 }
 assert.throws(()=>handleFailure(state,config,loginPassword,error),e=>e===error);
 const writes=new Map(),records=[];
 await run({state,saved:{path},session:'own-session',config,makePackageCleanupCode,makeFailedOpenCleanupCode,makeColdOpenDiagnosticCode,page:{},
  rawExecute:async()=>({status:'BLOCKED',reason:'FAILED_OPEN_OWNER_UNCONFIRMED',package_closed:false,logged_out:false}),
  record:async event=>records.push(event),writeFile:async(name,body)=>writes.set(name,JSON.parse(body)),join:(...p)=>p.join('/'),
  args:{output:'cold'},context:{close:async()=>{}}});
 const result=writes.get('cold/result.json'),redacted='Open failed: [REDACTED]; [REDACTED]';
 assert.equal(result.error,redacted);assert.equal(result.reason,redacted);assert.equal(result.open_failure.reason,redacted);
 assert.equal(result.status,'FAIL');assert.equal(result.cleanup.status,'BLOCKED');
 const recorded=JSON.stringify({result,records});
 assert.ok(!recorded.includes(config.api_key)&&!recorded.includes(loginPassword));
});

const prepared={status:'READY',document_id:'own-document',package_ref:{path},workflow_ref:{tab_tid:'own-tab',
 navigation_path:[{label:'Saved (только чтение)'}]}};

for(const scenario of ['readonly','foreign path','dirty readonly','writable','dirty writable'])test('cold failure cleanup: '+scenario,async()=>{
 const state={prepared:structuredClone(prepared),closed:false,cleanupAttempted:false,failure:'COLD_PACKAGE_NOT_WRITABLE'};
 if(scenario==='foreign path')state.prepared.package_ref.path='/foreign/other.lgp';
 if(scenario.endsWith('writable'))state.prepared.workflow_ref.navigation_path[0].label='Saved';
 const writes=new Map(),calls=[];let closed=false;
 await run({state,saved:{path},session:'own-session',config:{loginom_url:'https://loginom.invalid/app/',workflow_profile:{loginom_user:'own'}},
  makePackageCleanupCode,rawExecute:async code=>{
   const [options]=JSON.parse('['+code.slice(code.lastIndexOf(')(page,')+7,-1)+']');
   calls.push(options);
   assert.equal(options.documentId,'own-document');assert.equal(options.tabTid,'own-tab');assert.equal(options.packagePath,path);
   const readonly=!scenario.endsWith('writable');
   const reason=options.diagnosticReadOnly!==readonly?'PACKAGE_IDENTITY_CHANGED':scenario.startsWith('dirty ')?'UNSAVED_CHANGES':null;
   return {status:reason?'BLOCKED':'SUCCEEDED',reason,package_closed:!reason,logged_out:!reason,unsaved_changes_discarded:false};
  },writeFile:async(name,body)=>writes.set(name,JSON.parse(body)),join:(...p)=>p.join('/'),args:{output:'cold'},context:{close:async()=>{closed=true;}}});
 assert.equal(closed,true);
 assert.equal(calls.length,scenario==='foreign path'?0:1);
 const result=writes.get('cold/result.json');
 assert.equal(result.status,'FAIL');assert.equal(result.error,'COLD_PACKAGE_NOT_WRITABLE');
 assert.equal(result.cleanup.package_closed,['readonly','writable'].includes(scenario));
 assert.equal(result.cleanup.logged_out,result.cleanup.package_closed);
 assert.equal(result.cleanup.reason,scenario==='foreign path'?'CLEANUP_NOT_ADMITTED':scenario.startsWith('dirty ')?'UNSAVED_CHANGES':null);
 if(scenario!=='foreign path'){
  assert.equal(calls[0].diagnosticReadOnly,!scenario.endsWith('writable'));
  assert.equal(calls[0].diagnosticDiscard,false);
  assert.equal(calls[0].diagnosticWaitForIdle,false);
 }
});

for(const scenario of ['clean','dirty','foreign','expired','already dispatched'])test('cancelled cold retains dirty/unknown guards: '+scenario,async()=>{
 const state={prepared:structuredClone(prepared),cancelled:'SIGINT',failure:'COLD_CANCELLED',
  cleanupExpired:scenario==='expired',cleanupAttempted:scenario==='already dispatched'};
 state.prepared.workflow_ref.navigation_path[0].label='Saved';
 if(scenario==='foreign')state.prepared.package_ref.path='/foreign/other.lgp';
 const writes=new Map(),events=[];
 await run({state,saved:{path},session:'own-session',config:{loginom_url:'https://loginom.invalid/app/',workflow_profile:{loginom_user:'own'}},
  makePackageCleanupCode,rawExecute:async code=>{
   const [options]=JSON.parse('['+code.slice(code.lastIndexOf(')(page,')+7,-1)+']');events.push('native-cleanup');
   assert.equal(options.diagnosticDiscard,false);assert.equal(options.diagnosticWaitForIdle,false);
   return {status:scenario==='dirty'?'BLOCKED':'SUCCEEDED',reason:scenario==='dirty'?'UNSAVED_CHANGES':null,
    package_closed:scenario!=='dirty',logged_out:scenario!=='dirty'};
  },writeFile:async(name,body)=>writes.set(name,JSON.parse(body)),join:(...p)=>p.join('/'),args:{output:'cold'},
  context:{close:async()=>events.push('browser')}});
 assert.deepEqual(events,['clean','dirty'].includes(scenario)?['native-cleanup','browser']:['browser']);
 if(scenario==='expired')assert.equal(writes.size,0,'finally must not overwrite the watchdog failure');
 else {
  const result=writes.get('cold/result.json');assert.equal(result.error,'COLD_CANCELLED');
  assert.equal(result.cleanup.package_closed,scenario==='clean');
  assert.equal(result.cleanup.reason,scenario==='clean'?null:scenario==='dirty'?'UNSAVED_CHANGES':'CLEANUP_NOT_ADMITTED');
  assert.equal(result.cancellation.lock_may_remain,scenario!=='clean');
  if(scenario==='dirty')assert.equal(writes.get('cold/cleanup.json').reason,'UNSAVED_CHANGES');
 }
});

const refusalStart=source.indexOf('  if (\n    prepared.status !== "READY"');
const refusalEnd=source.indexOf('\n\n  const origin',refusalStart);
const classify=new Function('prepared','saved','state',source.slice(refusalStart,refusalEnd));
for(const kind of ['rejected','foreign','readonly'])test('D56c cold Open keeps the exact refusal class: '+kind,()=>{
 const p=kind==='rejected'?{status:'NOT_READY',reason:'PACKAGE_OPEN_REJECTED',effect_possible:true}:structuredClone(prepared);
 if(kind==='foreign')p.package_ref.path='/foreign/other.lgp';
 const state={};let error;
 try{classify(p,{path},state);}catch(e){error=e;}
 assert.equal(error?.message,{rejected:'COLD_PACKAGE_OPEN_NOT_READY',foreign:'COLD_PACKAGE_PATH_MISMATCH',readonly:'COLD_PACKAGE_NOT_WRITABLE'}[kind]);
 assert.equal(state.openFailure?.reason,kind==='rejected'?'PACKAGE_OPEN_REJECTED':kind==='foreign'?'PACKAGE_PATH_MISMATCH':'PACKAGE_READ_ONLY');
});

test('cold Open writes the interrupted preparation cause to the execution journal and result',async()=>{
 const error={stage:'packages_menu_click',code:'MENU_UNAVAILABLE',message:'Menu unavailable; [redacted]'};
 const state={openAttempted:true,openDeadline:Date.now(),prepared:{status:'NOT_READY',reason:'PREPARATION_INTERRUPTED',
  effect_possible:false,preparation_error:error}};
 const saved={path},config={loginom_url:'https://loginom.invalid/app/',workflow_profile:{loginom_user:'own'}};
 assert.throws(()=>{
  try{classify(state.prepared,saved,state);}catch(refusal){handleFailure(state,config,'',refusal);}
 },{message:'COLD_PACKAGE_OPEN_NOT_READY'});
 const records=[],writes=new Map();
 await run({state,saved,session:'own-session',config,page:{},
  record:async event=>records.push(event),writeFile:async(name,body)=>writes.set(name,JSON.parse(body)),
  join:(...p)=>p.join('/'),args:{output:'cold'},context:{close:async()=>{}}});
 const result=writes.get('cold/result.json');
 assert.equal(result.error,'COLD_PACKAGE_OPEN_NOT_READY');
 assert.equal(result.reason,'PREPARATION_INTERRUPTED');
 assert.deepEqual(result.open_failure.preparation_error,error);
 assert.deepEqual(records.find(e=>e.phase==='cold_open_refused_native').open_failure.preparation_error,error);
});

for(const scenario of ['clean writer','dirty writer','no effect','transport lost','journal failure'])test('D56c saved rejected Open runs guarded cleanup before browser: '+scenario,async()=>{
 const {makeFailedOpenCleanupCode,makeColdOpenDiagnosticCode}=await import('../../../packages/loginom-runtime/client/lib/package-cleanup.mjs');
 // Same refusal shape as LAB-138 q5-base cold-execution-events.jsonl:1.
 const state={prepared:{status:'NOT_READY',reason:'PACKAGE_OPEN_REJECTED',effect_possible:scenario!=='no effect'},
  openFailure:{status:'NOT_READY',reason:'PACKAGE_OPEN_REJECTED'},failure:'COLD_PACKAGE_OPEN_NOT_READY'};
 const events=[],writes=new Map();
 await run({state,saved:{path},session:'own-session',page:{},config:{loginom_url:'http://loginom.invalid/app/',workflow_profile:{loginom_user:'own'}},
  makePackageCleanupCode,makeFailedOpenCleanupCode,makeColdOpenDiagnosticCode,
  record:async()=>{events.push('diagnostic');if(scenario==='journal failure')throw Error('journal unavailable');},
  rawExecute:async code=>{
   assert.match(code,/bindFailedOpen/);assert.match(code,/diagnosticDiscard":false/);events.push('native');
   if(scenario==='transport lost')throw Error('transport unavailable');
   return {status:scenario==='dirty writer'?'BLOCKED':'SUCCEEDED',reason:scenario==='dirty writer'?'UNSAVED_CHANGES':null,
    package_closed:scenario!=='dirty writer',logged_out:scenario!=='dirty writer',unsaved_changes_discarded:false};
  },writeFile:async(name,body)=>writes.set(name,JSON.parse(body)),join:(...p)=>p.join('/'),args:{output:'cold'},
  context:{close:async()=>events.push('browser')}});
 assert.deepEqual(events,scenario==='no effect'?['diagnostic','browser']:['diagnostic','native','browser']);
 const result=writes.get('cold/result.json');assert.equal(result.error,'COLD_PACKAGE_OPEN_NOT_READY');
 assert.equal(result.reason,'PACKAGE_OPEN_REJECTED');assert.equal(result.status,'FAIL');
 assert.equal(result.cleanup.package_closed,['clean writer','journal failure'].includes(scenario));
 assert.equal(result.cleanup.reason,['clean writer','journal failure'].includes(scenario)?null:
  scenario==='dirty writer'?'UNSAVED_CHANGES':scenario==='transport lost'?'COLD_PACKAGE_CLEANUP_UNCONFIRMED':'CLEANUP_NOT_ADMITTED');
 if(scenario==='dirty writer')assert.equal(result.cleanup.reason,'UNSAVED_CHANGES');
 if(scenario==='transport lost')assert.equal(result.cleanup.status,'BLOCKED');
});

test('D56c slow Open diagnostics cannot hold cleanup beyond the remaining read budget',async()=>{
 const {makeFailedOpenCleanupCode,makeColdOpenDiagnosticCode}=await import('../../../packages/loginom-runtime/client/lib/package-cleanup.mjs');
 const state={prepared:{status:'NOT_READY',reason:'PACKAGE_OPEN_REJECTED',effect_possible:true},
  openFailure:{status:'NOT_READY',reason:'PACKAGE_OPEN_REJECTED'},openDeadline:Date.now()+20,failure:'COLD_PACKAGE_OPEN_NOT_READY'};
 const events=[],writes=new Map();let snapshot;
 await run({state,saved:{path},session:'own-session',page:{},config:{loginom_url:'http://loginom.invalid/app/',workflow_profile:{loginom_user:'own'}},
  makePackageCleanupCode,makeFailedOpenCleanupCode,makeColdOpenDiagnosticCode,
  record:async e=>{snapshot=e.snapshot;events.push('diagnostic');},rawExecute:async code=>{
   if(code.includes('readColdOpenFailure'))return new Promise(()=>{});
   events.push('native');return {status:'SUCCEEDED',reason:null,package_closed:true,logged_out:true};
  },writeFile:async(name,body)=>writes.set(name,JSON.parse(body)),join:(...p)=>p.join('/'),args:{output:'cold'},
  context:{close:async()=>events.push('browser')}});
 assert.deepEqual(events,['diagnostic','native','browser']);
 assert.equal(snapshot.status,'unavailable');assert.equal(snapshot.reason,'diagnostic_timeout');
 assert.equal(writes.get('cold/result.json').cleanup.package_closed,true);
});

// LAB-1995 bh-v02 cold-1: COLD_OUTPUT_NOT_UNIQUELY_MATCHED after the cold
// Execute left cleanup BLOCKED/UNSAVED_CHANGES and the account's lock open, so
// every following cold Open of this package was readonly. After an owned cold
// execution a failed check discards (never saves) and logs out; its outcome stays.
for(const scenario of ['executed writer','executed readonly','not executed','executed cancelled'])test('cold failure after execution discards without save: '+scenario,async()=>{
 const state={prepared:structuredClone(prepared),closed:false,cleanupAttempted:false,
  failure:scenario==='executed cancelled'?'COLD_CANCELLED':'COLD_OUTPUT_NOT_UNIQUELY_MATCHED',
  executionDispatched:scenario!=='not executed',...(scenario==='executed cancelled'?{cancelled:'SIGTERM'}:{})};
 if(scenario!=='executed readonly')state.prepared.workflow_ref.navigation_path[0].label='Saved';
 const writes=new Map(),calls=[];
 await run({state,saved:{path},session:'own-session',config:{loginom_url:'https://loginom.invalid/app/',workflow_profile:{loginom_user:'own'}},
  makePackageCleanupCode,rawExecute:async code=>{
   const [options]=JSON.parse('['+code.slice(code.lastIndexOf(')(page,')+7,-1)+']');calls.push(options);
   const discarded=options.diagnosticDiscard===true;
   return {status:discarded?'SUCCEEDED':'BLOCKED',reason:discarded?null:'UNSAVED_CHANGES',
    package_closed:discarded,logged_out:discarded,unsaved_changes_discarded:discarded};
  },writeFile:async(name,body)=>writes.set(name,JSON.parse(body)),join:(...p)=>p.join('/'),args:{output:'cold'},context:{close:async()=>{}}});
 const discard=scenario==='executed writer';
 assert.equal(calls.length,1);
 assert.equal(calls[0].diagnosticDiscard,discard);assert.equal(calls[0].diagnosticWaitForIdle,discard);
 assert.equal(calls[0].diagnosticReadOnly,scenario==='executed readonly');
 const result=writes.get('cold/result.json');
 assert.equal(result.status,'FAIL');assert.equal(result.error,state.failure);
 assert.equal(result.cleanup.package_closed,discard);assert.equal(result.cleanup.logged_out,discard);
 assert.equal(writes.get('cold/cleanup.json').unsaved_changes_discarded,discard);
});

test('a cold version refusal waits for the UI without allowing discard and retains cleanup diagnostics',async t=>{
 const reason='CASE_PORT_OPENED_FILE_VERSION_UNKNOWN';
 const diagnostic={stage:'release',release_state:'pending'};
 for(const blocker of [undefined,'mask']) await t.test(blocker??'settled',async()=>{
  const ready=structuredClone(prepared);
  ready.workflow_ref.navigation_path[0].label='Saved';
  const state={prepared:ready,failure:reason,fileVersionFailure:reason,fileVersionDiagnostic:diagnostic};
  const writes=new Map(),calls=[];
  await run({state,saved:{path},session:'own-session',config:{loginom_url:'https://loginom.invalid/app/',workflow_profile:{loginom_user:'own'}},
   makePackageCleanupCode,rawExecute:async code=>{
    const [options]=JSON.parse('['+code.slice(code.lastIndexOf(')(page,')+7,-1)+']');
    calls.push(options);
    return blocker ? {status:'BLOCKED',reason:'DIALOG_OR_OPERATION_OPEN',blocker_kind:blocker,package_closed:false,logged_out:false} :
     {status:'SUCCEEDED',reason:null,package_closed:true,logged_out:true};
   },writeFile:async(name,body)=>writes.set(name,JSON.parse(body)),join:(...p)=>p.join('/'),args:{output:'cold'},
   context:{close:async()=>{}}});
  assert.equal(calls.length,1);
  assert.equal(calls[0].diagnosticWaitForIdle,true);
  assert.equal(calls[0].diagnosticDiscard,false);
  const result=writes.get('cold/result.json');
  assert.equal(result.status,blocker?'FAIL':'UNKNOWN');
  assert.equal(result.error,reason);
  assert.deepEqual(result.file_version_diagnostic,diagnostic);
  assert.equal(result.cleanup.blocker_kind,blocker);
  assert.equal(result.cleanup.package_closed,!blocker);
  assert.equal(writes.get('cold/cleanup.json').blocker_kind,blocker);
 });
});

test('every cold execution entry marks the run as executed before dispatch',()=>{
 const calls=[...source.matchAll(/runColdExecution\(|verifyN18JavascriptStep\(/g)].map(m=>m.index);
 const wrapper=source.indexOf('const runColdExecution=options=>{state.executionDispatched=true;');
 assert.ok(wrapper>source.indexOf('const state = {'),'execution marker wrapper is defined after state');
 assert.ok(calls.length>=5);
 for(const at of calls){
  if(source.startsWith('verifyN18JavascriptStep(',at))assert.match(source.slice(at-80,at),/state\.executionDispatched=true;/);
  else assert.ok(at>wrapper,'runColdExecution call precedes its execution marker');
 }
});

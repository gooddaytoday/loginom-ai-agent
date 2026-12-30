import test from 'node:test';
import assert from 'node:assert/strict';
import {createNodeExecutionProcedure} from '../lib/node-execution-procedure.mjs';
import {identifyNewExecution} from '../lib/node-execution-evidence.mjs';
import {releasePendingNode,NodeReleaseBlocked} from '../lib/node-pending-release.mjs';
import {node as releasedNode,workflow,graphOf} from './support/node-pending-release-fixture.mjs';

// D52 (scenario A13, Beta 2; Condition and Data-to-variables runs alike): an earlier
// failed group disabled the history refresh; past the console's 38 painted rows
// Loginom's buffered grid kept a duplicated painted record. Every process read
// refused it, so the next prepare waited for «completed process filter observed»
// until the readiness timeout and left the console menu of its own right click
// open; release then refused UI_PORT_MENU_VISIBLE.
const node={document_id:'doc',workflow_id:'flow',node_id:'node'};
const grid='ConsoleForm;ProgressForm;trpProgress;grd;tbl',filter='mnContextMenu;mniShowCompletedProcesses';
// limit: Loginom keeps so many groups; arrive: own groups of the node that come while the list is refreshed; loaded: how many the list got.
function consoleFixture({restored=true,duplicated=true,groups=3,children=false,limit=Infinity,arrive=0,loaded=Infinity,cancelled}={}){
 let consoleOpen=false,menuOpen=false,showCompleted=true,generation=0,history=Array.from({length:groups},(_,i)=>i+1);
 const actions=[];
 // Group 2 failed earlier. A filter toggle reloads the list with new local record IDs.
 const group=i=>{const failed=i===2;return {process_id:String(i),record_id:'r'+generation+'-'+i,parent_id:null,
  state:failed?'pending_or_failed':'completed',error:failed,rendered:true,selected:false,children_loaded:true,expanded:true,caption:'Group '+i,
  progress_state:{verified:true,state:failed?'failed':'completed',terminal:true,can_cancel:false,source:'native_progress_record'}};};
 const own=i=>i===cancelled?{...group(i),state:'pending_or_failed',progress_state:{verified:true,state:'cancelled',terminal:true,can_cancel:false,source:'native_progress_record'}}:group(i);
 const rows=i=>children?[group(i),{...group(i),process_id:i+'.1',record_id:group(i).record_id+'-1',parent_id:String(i),caption:'Node '+i}]:[group(i)];
 const shown=()=>(showCompleted?history.slice(0,generation?loaded:undefined):history.filter(i=>i===2)).flatMap(i=>i===cancelled?[own(i)]:rows(i));
 const processes=()=>duplicated?{verified:false,reason:'duplicate_rendered_record',show_completed:showCompleted,
  native_history:shown().map(({process_id,parent_id,caption,state,error,progress_state})=>({process_id,parent_id,caption,state,error,progress_state}))}
  :{verified:true,show_completed:showCompleted,inventory_complete:true,root_id:'root',node_context:{verified:true,...node},processes:shown()};
 const element=(tid,allowed)=>({tid,ref:tid,allowed_actions:allowed,signature:tid});
 const state=()=>({prepared_node_context:{verified:true,...node,surface:'graph',locked:false,tid:'graph-node'},wizard:{status:'absent'},
  node_outputs:{verified:true,node_selected:true},node_processes:processes(),dom_epoch:{document:'page'},
  ui:{elements:[element('MF;cntMain;tlbMainToolbar;btnProgress',['click']),
   ...(consoleOpen?[element('ConsoleForm;btnClose',['click']),element(grid,['right_click'])]:[]),
   ...(menuOpen?[element(filter,['click','press'])]:[])]}});
 const channel={
  observe:async({condition,ready})=>{const s=state();if(!ready(s))throw Error('Node procedure readiness timeout: '+condition);return s;},
  perform:async spec=>{
   const a=spec.resolve(spec.initialObservation??state());actions.push(a);
   if(a.ref==='MF;cntMain;tlbMainToolbar;btnProgress')consoleOpen=true;
   if(a.ref==='ConsoleForm;btnClose')consoleOpen=false;
   if(a.ref===grid&&a.verb==='right_click')menuOpen=true;
   if(a.ref===filter&&a.verb==='press')menuOpen=false;
   if(a.ref===filter&&a.verb==='click'){
    menuOpen=false;showCompleted=!showCompleted;generation++;duplicated=false;
    if(showCompleted&&!restored)history=history.slice(1);
    if(showCompleted)for(let i=0;i<arrive;i++)history=[...history,history.at(-1)+1].slice(-limit);
   }
   return {status:'SUCCEEDED'};}};
 return {driver:createNodeExecutionProcedure(channel,node),actions,
  launch:()=>{history=[...history,history.at(-1)+1];return state().node_processes;}};
}

test('D52 prepare refreshes a console with a duplicated painted record before its baseline',async()=>{
 const f=consoleFixture(),baseline=await f.driver.prepare();
 assert.deepEqual(baseline.roots.map(r=>[r.process_id,r.record_id]),[['1','r2-1'],['2','r2-2'],['3','r2-3']]);
 assert.deepEqual(f.actions.map(a=>a.verb+' '+a.ref),['click MF;cntMain;tlbMainToolbar;btnProgress','right_click '+grid,
  'click '+filter,'right_click '+grid,'click '+filter,'click ConsoleForm;btnClose']);
 assert.equal(identifyNewExecution(baseline,f.launch()).group_id,'4');
});

// Both live failures (n=40 and 42, 38 painted rows) followed a failed group that had
// disabled this refresh for the rest of the chat; the passing runs stayed below 38.
test('D52 a long history with an earlier failed group is refreshed before its baseline',async()=>{
 const f=consoleFixture({duplicated:false,groups:30}),baseline=await f.driver.prepare();
 assert.deepEqual(f.actions.map(a=>a.verb+' '+a.ref).slice(1,5),['right_click '+grid,'click '+filter,'right_click '+grid,'click '+filter]);
 assert.equal(f.actions.some(a=>a.verb==='press'),false);
 assert.equal(baseline.roots.length,30);assert.equal(baseline.roots.every(r=>r.record_id.startsWith('r2-')),true);
 assert.equal(identifyNewExecution(baseline,f.launch()).group_id,'31');
});

test('a short settled history only closes its menu',async()=>{
 const f=consoleFixture({duplicated:false,groups:29}),baseline=await f.driver.prepare();
 assert.deepEqual(f.actions.map(a=>a.verb+' '+a.ref+(a.key?' '+a.key:'')).slice(1,3),['right_click '+grid,'press '+filter+' Escape']);
 assert.equal(baseline.roots.length,29);
});

// The Beta's own journals of 23–27.12.2026: Loginom keeps the last 20 groups. While the list was refreshed, two groups of the node's
// own configure came (107, 108) and the two oldest left (87, 88), so the wait for the very same list could only run out.
test('groups that come while a full history is refreshed belong to the baseline, and the oldest leave it',async()=>{
 const f=consoleFixture({duplicated:false,groups:20,children:true,limit:20,arrive:2}),baseline=await f.driver.prepare();
 assert.deepEqual(baseline.roots.map(r=>r.process_id),Array.from({length:20},(_,i)=>String(i+3)));
 assert.equal(identifyNewExecution(baseline,f.launch()).group_id,'23');
});
test('groups that come while a shorter history is refreshed belong to the baseline',async()=>{
 const f=consoleFixture({duplicated:false,groups:16,children:true,limit:20,arrive:2}),baseline=await f.driver.prepare();
 assert.equal(baseline.roots.length,18);assert.equal(identifyNewExecution(baseline,f.launch()).group_id,'19');
});
test('a cancelled group may leave a full history that also had a duplicated painted record',async()=>{
 const f=consoleFixture({duplicated:true,groups:20,limit:20,arrive:1,cancelled:1}),baseline=await f.driver.prepare();
 assert.deepEqual(baseline.roots.map(r=>r.process_id),Array.from({length:20},(_,i)=>String(i+2)));
});
// 27.12.2026, the connection was lost in the middle of a refresh: 6 rows of 40 had come. A part of the list is no baseline.
test('a history that came back only in part is no baseline',async()=>{
 const f=consoleFixture({duplicated:false,groups:20,children:true,limit:20,loaded:4});
 await assert.rejects(f.driver.prepare(),/complete history refreshed before execution baseline/);
});

test('D52 prepare takes no baseline when the refreshed history differs from the cached one',async()=>{
 const f=consoleFixture({restored:false});
 await assert.rejects(f.driver.prepare(),/complete history refreshed before execution baseline/);
 assert.equal(f.actions.some(a=>a.ref==='ConsoleForm;btnClose'||a.verb==='execute_graph_node'),false);
});

function stoppedOnConsoleMenu({verb='right_click',tid=grid,menu=true,ignoredEscapes=0}={}){
 let open=menu,ignored=ignoredEscapes;const gestures=[];
 const graph={...releasedNode,verified:true,surface:'graph',locked:false};
 const receipt={operation_id:'apply:n3',action_key:'ui.act',action_revision:'1',status:'SUCCEEDED',phase:'completed',
  effect_possible:true,cleanup_complete:true,error:null,output:{prepared_node_context:graph,ui:{elements:[{ref:'ui-target',tid}]}},
  trace:[{event:'ui_observation_started'},{event:'ui_preconditions_verified',verb,refs:['ui-target']},{event:'ui_gesture_applied',verb}]};
 const operation={id:'apply',transportUncertain:false,deadline:Date.now()+10000,
  lastReceipt:{id:'apply:n3',operation_id:'apply:n3',action_key:'ui.act',signature:'step'},
  nodeApply:{pending:{phase:'open'},node:releasedNode,request:{document_id:'doc',workflow_ref:workflow,
   target:{kind:'existing',type:'control.condition',ref:releasedNode}}},
  nodeTargetAdapter:{observe:async()=>graphOf()}};
 const state=()=>({wizard:{status:'absent'},prepared_node_context:graph,
  ui:{elements:open?[{tid:filter,ref:'ui-filter',allowed_actions:['click','press']}]:[],dialogs:[],masks:[]}});
 const channel={
  // Live roots read: any visible menu refuses a quiet-graph observation.
  observe:async({condition,ready,quietGraph})=>{
   if(quietGraph&&open)throw Error('Node procedure roots could not be observed: UI_PORT_MENU_VISIBLE');
   const s=state();if(!ready(s))throw Error('Node procedure readiness timeout: '+condition);return s;},
  // A channel gesture replaces the operation's last receipt with its own.
  perform:async({resolve,ready,initialObservation})=>{
   assert.equal(ready(initialObservation),true);const a=resolve(initialObservation);gestures.push(a);
   operation.lastReceipt={id:'apply:n'+(9+gestures.length),operation_id:'apply:n'+(9+gestures.length),action_key:'ui.act',signature:'escape'};
   if(a.verb==='press'&&a.key==='Escape'&&!(ignored-->0))open=false;return {status:'SUCCEEDED'};}};
 const escape=()=>({operation_id:operation.lastReceipt.operation_id,action_key:'ui.act',action_revision:'1',status:'SUCCEEDED',
  phase:'completed',effect_possible:true,cleanup_complete:true,error:null,output:{prepared_node_context:graph,ui:{elements:[{ref:'ui-filter',tid:filter}]}},
  trace:[{event:'ui_preconditions_verified',verb:'press',refs:['ui-filter']},{event:'ui_gesture_applied',verb:'press'}]});
 return {gestures,release:()=>releasePendingNode({operation,channel,
  readReceipt:async()=>({state:'completed',receipt:operation.lastReceipt.operation_id==='apply:n3'?receipt:escape()})})};
}

test('D52 release closes the console menu of its own last right click with Escape before the quiet-graph proof',async()=>{
 const s=stoppedOnConsoleMenu(),proof=await s.release();
 assert.equal(proof.verified,true);assert.equal(proof.effect_possible,false);
 assert.deepEqual(s.gestures,[{verb:'press',ref:'ui-filter',key:'Escape'}]);
});

test('D52 a second release still closes its own console menu after an unconfirmed Escape',async()=>{
 const s=stoppedOnConsoleMenu({ignoredEscapes:1});
 await assert.rejects(s.release(),e=>e instanceof NodeReleaseBlocked&&/process console menu of this operation was not closed/.test(e.message));
 const proof=await s.release();
 assert.equal(proof.verified,true);
 assert.deepEqual(s.gestures,[{verb:'press',ref:'ui-filter',key:'Escape'},{verb:'press',ref:'ui-filter',key:'Escape'}]);
});

test('release leaves an already closed console menu alone',async()=>{
 const s=stoppedOnConsoleMenu({menu:false}),proof=await s.release();
 assert.equal(proof.verified,true);assert.deepEqual(s.gestures,[]);
});

for(const [name,options] of Object.entries({click:{verb:'click'},graph_menu:{tid:'MF;TF-1;Graph;Source'}}))
test('release never closes a menu its own last gesture did not open: '+name,async()=>{
 const s=stoppedOnConsoleMenu(options);
 await assert.rejects(s.release(),e=>e instanceof NodeReleaseBlocked&&/UI_PORT_MENU_VISIBLE/.test(e.message));
 assert.deepEqual(s.gestures,[]);
});

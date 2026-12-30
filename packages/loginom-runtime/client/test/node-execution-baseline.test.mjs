import test from 'node:test';
import assert from 'node:assert/strict';
import {createNodeExecutionProcedure} from '../lib/node-execution-procedure.mjs';
import {identifyNewExecution} from '../lib/node-execution-evidence.mjs';

// D39 live P08 №5 (Beta 2, ses_d81d5c4fdffdptPs1K711om771, sample-calc): the baseline was taken from history [1] while
// the Calculator's own configure groups («Активация входов узла» 2, «Предварительный просмотр результатов вычислений» 3)
// were still repainting into the console; Close met the repaint, and after the launch the history held two fresh groups:
// AMBIGUOUS «Exactly one new execution group is required».
const node={document_id:'doc',workflow_id:'flow',node_id:'node'};
function fixture({repaint=true,foreign=false,start=[1],repainted=foreign?[2,3]:[1,2,3]}={}){
 let consoleOpen=false,history=start,pending=repaint;const actions=[];
 const group=i=>({process_id:String(i),record_id:'r'+i,parent_id:null,state:'completed',error:false,rendered:true,selected:false,
  children_loaded:true,expanded:true,progress_state:{verified:true,state:'completed',terminal:true,can_cancel:false,source:'native_progress_record'}});
 const element=(tid,allowed)=>({tid,ref:tid,allowed_actions:allowed});
 const state=()=>({prepared_node_context:{verified:true,...node,surface:'graph',locked:false,tid:'graph-node'},wizard:{status:'absent'},
  node_outputs:{verified:true,node_selected:true},
  node_processes:{verified:true,show_completed:true,inventory_complete:true,root_id:'root',node_context:{verified:true,...node},processes:history.map(group)},
  ui:{elements:[element('MF;cntMain;tlbMainToolbar;btnProgress',['click']),element('mnContextMenu;mniShowCompletedProcesses',['click','press']),
   ...(consoleOpen?[element('ConsoleForm;btnClose',['click']),element('ConsoleForm;ProgressForm;trpProgress;grd;tbl',['right_click'])]:[])]}});
 const channel={
  observe:async({ready})=>{const s=state();if(!ready(s))throw Error('not ready: '+JSON.stringify(history));return s;},
  perform:async spec=>{
   const s0=spec.initialObservation??state(),a=spec.resolve(s0),before=JSON.stringify(spec.identity(s0));
   if(a.ref==='ConsoleForm;btnClose'&&pending){
    // The repaint lands just before the gesture: the native perform refuses it, observes again and compares identities.
    pending=false;history=repainted;
    if(JSON.stringify(spec.identity(state()))!==before)throw Error('Node procedure recovery target or intent changed');
   }
   actions.push(a);
   if(a.ref==='MF;cntMain;tlbMainToolbar;btnProgress')consoleOpen=true;
   if(a.ref==='ConsoleForm;btnClose')consoleOpen=false;
   return {status:'SUCCEEDED'};}};
 return {driver:createNodeExecutionProcedure(channel,node),actions,launch:()=>{history=[...history,history.at(-1)+1];return state().node_processes;}};
}
test('D39 a history repainted before the launch becomes the baseline, so the launch is the only fresh group',async()=>{
 const f=fixture(),baseline=await f.driver.prepare();
 assert.deepEqual(baseline.roots.map(r=>r.process_id),['1','2','3']);
 assert.equal(f.actions.filter(a=>a.ref==='ConsoleForm;btnClose').length,1);
 assert.equal(identifyNewExecution(baseline,f.launch()).group_id,'4');
});
test('D39 a history that loses a retained group before the launch is still refused before any launch',async()=>{
 const f=fixture({foreign:true});
 await assert.rejects(f.driver.prepare(),/Process history changed before launch/);
 assert.equal(f.actions.some(a=>a.verb==='execute_graph_node'),false);
});
const range=(from,to)=>Array.from({length:to-from+1},(_,i)=>from+i);
test('D39 in a full history the oldest groups leave as those of the node come',async()=>{
 const f=fixture({start:range(1,20),repainted:range(3,22)}),baseline=await f.driver.prepare();
 assert.deepEqual(baseline.roots.map(r=>r.process_id),range(3,22).map(String));
});
test('D39 a full history that loses a group from its middle is still refused',async()=>{
 const f=fixture({start:range(1,20),repainted:[...range(1,9),...range(11,21)]});
 await assert.rejects(f.driver.prepare(),/Process history changed before launch/);
});
test('D39 an unchanged history closes once and keeps its baseline',async()=>{
 const f=fixture({repaint:false}),baseline=await f.driver.prepare();
 assert.deepEqual(baseline.roots.map(r=>r.process_id),['1']);
 assert.equal(identifyNewExecution(baseline,f.launch()).group_id,'2');
});

// Live 29.12, Loginom 7.4.2: a closed console is unsubscribed from the list of processes. Opened again, it shows the old list for 0.2 s
// and longer, until it has subscribed and read the list anew. A faster runtime took the baseline within that time, and the groups that
// the node's own settings had made came later: together with the launch (AMBIGUOUS, one run of three), or alone, before it.
function staleConsole({own=[2,3],start=[1],limit=Infinity,late=8,alone=false,foreign=false,busy=false}={}){
 let consoleOpen=false,shown=start,server=[...start,...own].slice(-limit),looks=0,launched=false;const actions=[];
 const row=(i,parent=null,more={})=>({process_id:String(i),record_id:'r'+i,parent_id:parent,state:'completed',error:false,rendered:true,selected:false,
  children_loaded:true,expanded:true,progress_state:{verified:true,state:'completed',terminal:true,can_cancel:false,source:'native_progress_record'},...more});
 const element=(tid,allowed)=>({tid,ref:tid,allowed_actions:allowed});
 const state=()=>{
  // Every look at the open console brings the end of its refresh nearer.
  if(consoleOpen&&++looks>late)shown=server;
  return {prepared_node_context:{verified:true,...node,surface:'graph',locked:false,tid:'graph-node'},wizard:{status:'absent'},node_outputs:{verified:true,node_selected:true},
   node_processes:{verified:true,show_completed:true,inventory_complete:true,list_current:consoleOpen&&looks>late,root_id:'root',node_context:{verified:true,...node},processes:shown.map(i=>row(i,null,busy&&i===1?{state:'pending_or_failed',progress_state:{verified:true,state:'running',terminal:false,can_cancel:true,source:'native_progress_record'}}:{}))},
   ui:{elements:[element('MF;cntMain;tlbMainToolbar;btnProgress',['click']),element('mnContextMenu;mniShowCompletedProcesses',['click','press']),
    ...(consoleOpen?[element('ConsoleForm;btnClose',['click']),element('ConsoleForm;ProgressForm;trpProgress;grd;tbl',['right_click'])]:[])]}};
 };
 const channel={get launchIssued(){return launched;},launchConsoleControl:{ref:'MF;cntMain;tlbMainToolbar;btnProgress',signature:{}},
  observe:async({condition,ready})=>{for(let i=0;i<20;i++){const s=state();if(ready(s))return s;}throw Error('Node procedure readiness timeout: '+condition);},
  perform:async spec=>{
   const a=spec.resolve(spec.initialObservation??state());actions.push(a.verb+' '+a.ref);
   if(a.ref==='MF;cntMain;tlbMainToolbar;btnProgress'){consoleOpen=true;looks=0;}
   if(a.ref==='ConsoleForm;btnClose')consoleOpen=false;
   return {status:'SUCCEEDED'};}};
 const driver=createNodeExecutionProcedure(channel,node);
 return {driver,actions,launch(){launched=true;const next=server.at(-1)+1;server=[...server,next,...(foreign?[next+1]:[])].slice(-limit);if(alone)shown=server.slice(0,-1);return String(next);}};
}
const closed=xs=>xs.at(-1)==='click ConsoleForm;btnClose';
for(const [name,options] of [['the launch comes together with them',{}],['one of them is seen before the launch',{alone:true}],
 ['a full list lets its oldest groups go',{start:Array.from({length:20},(_,i)=>i+1),own:[21,22],limit:20}]])
test('groups made by the settings of the node belong to the baseline though the console shows them late: '+name,async()=>{
 const f=staleConsole(options),baseline=await f.driver.prepare();assert.ok(closed(f.actions));
 const {start=[1],own=[2,3],limit=Infinity}=options;assert.deepEqual(baseline.roots.map(r=>r.process_id),[...start,...own].slice(-limit).map(String));
 const own_=f.launch();assert.equal((await f.driver.identify()).group_id,own_);
});
test('a launch of a person beside the own one is still refused after a late list',async()=>{
 const f=staleConsole({foreign:true});await f.driver.prepare();f.launch();await assert.rejects(f.driver.identify(),/Exactly one new execution group/);
});
test('a list that never becomes current gives no baseline, and nothing is launched',async()=>{
 const f=staleConsole({late:Infinity});await assert.rejects(f.driver.prepare(),/readiness timeout/);assert.equal(closed(f.actions),false);
});
// A calculation that looked under way when the console was closed may have ended long ago: its row proves nothing about the list.
test('an old list with a calculation under way is not taken for the present one',async()=>{
 const f=staleConsole({busy:true,own:[2]}),baseline=await f.driver.prepare();assert.deepEqual(baseline.roots.map(r=>r.process_id),['1','2']);
 const own=f.launch();assert.equal(own,'3');assert.equal((await f.driver.identify()).group_id,own);
});

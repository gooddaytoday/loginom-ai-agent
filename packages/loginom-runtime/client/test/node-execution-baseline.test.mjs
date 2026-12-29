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

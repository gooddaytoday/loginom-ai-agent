import test from 'node:test';
import assert from 'node:assert/strict';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {revealExecutionControl} from '../lib/node-execution-procedure.mjs';

// D61: after a confirmed launch Loginom drops the node lock (true -> false) when the execution
// finishes. If that lands inside the observation after the console's own reveal scroll, the
// scroll (no domain effect) is already applied: accept exactly that lock release, never replay.
function replay({shape=(b,a,t)=>({before:b,after:a,trace:t}),launch=true,flagged=true,locked=true,verb='scroll',ambiguous=true}={}) {
  let time=1,gestures=0;const records=[],node={document_id:'doc',workflow_id:'wf',node_id:'node'};
  const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,
    dom_epoch:{document:'dom',revision:1},scan:{complete:true},wizard:{status:'absent'},
    prepared_node_context:{...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Node',locked},
    ui:{elements:[{ref:'ui-launch',allowed_actions:['execute_graph_node']}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
  const tree={ref:'ui-tree',tid:'ConsoleForm;ProgressForm;trpProgress;treepanel;tree',process_grid:{grid_id:'g'},
    scroll:{ref:'ui-tree',top:0,max_top:500},allowed_actions:['scroll','right_click']};
  const row={ref:'ui-row',tid:'/opt/work/row',allowed_actions:['click','right_click']};
  const process={process_id:'p1',record_id:'r1',process_tid:row.tid,rendered:true};
  state.node_processes={verified:true,show_completed:true,inventory_complete:true,root_id:'root',processes:[process],node_context:structuredClone(state.prepared_node_context)};
  const operation={id:'parent',deadline:60000,action:{action_key:'node.apply',revision:'1'}};
  const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},
    targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>time,monotonicNow:()=>time*20+100000,
    wait:async ms=>{time+=ms;},
    record:async r=>{records.push(structuredClone(r));return structuredClone(r);},
    wrapMutation:(code,reference)=>({code,reference}),execute:async code=>{
      if(typeof code==='string') {
        if(code.includes('async function readNodeProcesses('))return structuredClone(state.node_processes);
        return {status:'SUCCEEDED',output:structuredClone(state)};
      }
      const action=records.findLast(r=>r.phase==='node_step_prepared').action;
      const receipt=extra=>({action_key:'ui.act',operation_id:code.reference.id,cleanup_complete:true,effect_possible:false,...extra});
      if(action.ref==='ui-launch'){state.ui.elements.push(tree);return receipt({status:'SUCCEEDED',effect_possible:true});}
      gestures++;
      if(action.verb==='scroll'){tree.scroll.top=500;state.ui.elements.push(row);}
      const before=structuredClone(state.prepared_node_context),after={...before,locked:false};
      state.prepared_node_context.locked=false;state.node_processes.node_context.locked=false;
      const s=shape(before,after,[{event:'ui_observation_started'},{event:'ui_preconditions_verified'},{event:'ui_scroll_applied'},
        {event:'ui_gesture_applied',verb:action.verb},{event:'prepared_node_surface_mismatch',before,after},{event:'ui_action_failed'}]);
      if(!ambiguous)return receipt({status:'SUCCEEDED',effect_possible:true});
      return receipt({status:'AMBIGUOUS',phase:'observing',effect_possible:true,
        error:{code:'PREPARED_NODE_CONTEXT_CHANGED',message:'The node surface changed during observation'},trace:s.trace});
    }});
  return {channel,operation,records,node,tree,row,process,state,stats:()=>({gestures}),async run(){
    await channel.observe({condition:'launch ready',ready:()=>true});
    if(launch)await channel.act({verb:'execute_graph_node',ref:'ui-launch'});else state.ui.elements.push(tree);
    const initial=await channel.observe({condition:'console available',readProcessControls:true,ready:()=>true});
    if(verb==='scroll'&&flagged)return revealExecutionControl(channel,node,initial,process,row.tid,'click');
    return channel.perform({condition:'process gesture',initialObservation:initial,...(flagged?{launchedProcessGesture:true,confirmIdentity:s=>s.dom_epoch}:{}),
      ready:s=>s.ui.elements.some(e=>e.ref===tree.ref),
      resolve:()=>verb==='scroll'?{verb,ref:tree.ref,delta_y:10}:{verb,ref:tree.ref},
      identity:()=>({node,process_id:process.process_id,record_id:process.record_id})});
  }};
}
const refused=e=>e.receipt?.error?.code==='PREPARED_NODE_CONTEXT_CHANGED'&&e.receipt.status==='AMBIGUOUS';

test('D61 reveal scroll whose observation sees only the lock release of the same node completes the step',async()=>{
  const f=replay();
  const s=await f.run();
  assert.equal(f.stats().gestures,1);
  assert.ok(s.ui.elements.some(e=>e.tid===f.row.tid));
  const ev=f.records.filter(r=>r.phase==='node_step_lock_release_accepted');
  assert.equal(ev.length,1);
  assert.equal(ev[0].reason,'launched_process_scroll_lock_released');
  assert.equal(ev[0].before.locked,true);assert.equal(ev[0].after.locked,false);
  assert.equal(f.records.filter(r=>r.phase==='node_step_prepared').length,2);
});

const guards={
  'another node':(b,a,t)=>({before:b,after:{...a,node_id:'other'},trace:t.map(e=>e.after?{...e,after:{...a,node_id:'other'}}:e)}),
  'another tid':(b,a,t)=>({before:b,after:{...a,tid:'x'},trace:t.map(e=>e.after?{...e,after:{...a,tid:'x'}}:e)}),
  'another surface':(b,a,t)=>({before:b,after:{...a,surface:'wizard'},trace:t.map(e=>e.after?{...e,after:{...a,surface:'wizard'}}:e)}),
  'lock and tid change':(b,a,t)=>{const aa={...a,tid:'x'};return {trace:t.map(e=>e.after?{...e,after:aa}:e)};},
  'two changes':(b,a,t)=>({trace:[...t,{event:'prepared_node_surface_mismatch',before:b,after:a}]}),
  'before differs from the bound observation':(b,a,t)=>{const bb={...b,tid:'y'},aa={...a,tid:'y'};return {trace:t.map(e=>e.after?{...e,before:bb,after:aa}:e)};},
  'no applied gesture':(b,a,t)=>({trace:t.filter(e=>e.event!=='ui_gesture_applied')}),
};
for(const [name,shape] of Object.entries(guards))
  test('D61 guard: '+name+' still refuses',async()=>{
    const f=replay({shape:(b,a,t)=>{const r=shape(b,a,t);return {before:b,after:a,...r};}});
    await assert.rejects(f.run(),refused);
    assert.equal(f.records.filter(r=>r.phase==='node_step_lock_release_accepted').length,0);
    assert.equal(f.stats().gestures,1);
  });

test('D61 guard: a lock that appears (false to true) still refuses',async()=>{
  const f=replay({locked:false,shape:(b,a,t)=>{const aa={...a,locked:true};return {trace:t.map(e=>e.after?{...e,after:aa}:e)};}});
  await assert.rejects(f.run(),refused);
  assert.equal(f.records.filter(r=>r.phase==='node_step_lock_release_accepted').length,0);
});
test('D61 guard: a gesture before the confirmed launch still refuses',async()=>{
  const f=replay({launch:false});
  await assert.rejects(f.run(),refused);
  assert.equal(f.records.filter(r=>r.phase==='node_step_lock_release_accepted').length,0);
});
test('D61 guard: a scroll that is not the driver console gesture still refuses',async()=>{
  const f=replay({flagged:false,verb:'scroll'});
  await assert.rejects(f.run(),refused);
  assert.equal(f.records.filter(r=>r.phase==='node_step_lock_release_accepted').length,0);
});
test('D61 guard: a process row right_click with an applied gesture is never accepted',async()=>{
  const f=replay({verb:'right_click'});
  await assert.rejects(f.run(),refused);
  assert.equal(f.stats().gestures,1);
  assert.equal(f.records.filter(r=>r.phase==='node_step_lock_release_accepted').length,0);
});

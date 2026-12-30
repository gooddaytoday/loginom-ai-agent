import test from 'node:test';
import assert from 'node:assert/strict';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {revealExecutionControl} from '../lib/node-execution-procedure.mjs';

// D57: after a confirmed launch, process-console gestures (reveal scroll, process row
// right_click) get a fresh observation when Loginom still repaints its console.
function replay({form,refusals,deadline=60000,foreignAfterLaunch=false,launch=true,churn=0}) {
  let time=1,launches=0,gestures=0,refused=0,churnLeft=0;const samples=[],atGesture=[];
  const records=[],node={document_id:'doc',workflow_id:'wf',node_id:'node'};
  const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,
    dom_epoch:{document:'dom',revision:1},scan:{complete:true},wizard:{status:'absent'},
    prepared_node_context:{...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Node',locked:form==='lock'},
    ui:{elements:[{ref:'ui-launch',allowed_actions:['execute_graph_node']}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
  const tree={ref:'ui-tree',tid:'ConsoleForm;ProgressForm;trpProgress;treepanel;tree',process_grid:{grid_id:'g'},
    scroll:{ref:'ui-tree',top:0,max_top:500},allowed_actions:['scroll']};
  const row={ref:'ui-row',tid:'/opt/work/row',allowed_actions:['click','right_click']};
  const process={process_id:'p1',record_id:'r1',process_tid:row.tid,rendered:true};
  state.node_processes={verified:true,show_completed:true,inventory_complete:true,root_id:'root',processes:[process],node_context:structuredClone(state.prepared_node_context)};
  const operation={id:'parent',deadline,action:{action_key:'node.apply',revision:'1'}};
  const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},
    targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>time,monotonicNow:()=>time*20+100000,
    wait:async ms=>{time+=ms;},
    record:async r=>{records.push(structuredClone(r));return structuredClone(r);},
    wrapMutation:(code,reference)=>({code,reference}),execute:async code=>{
      if(typeof code==='string') {
        if(code.includes('async function readNodeProcesses('))return structuredClone(state.node_processes);
        if(churnLeft>0){churnLeft--;state.dom_epoch.revision++;}
        samples.push(state.dom_epoch.revision);
        if(foreignAfterLaunch&&launches)state.prepared_node_context.node_id='other';
        return {status:'SUCCEEDED',output:structuredClone(state)};
      }
      const action=records.findLast(r=>r.phase==='node_step_prepared').action;
      const receipt=extra=>({action_key:'ui.act',operation_id:code.reference.id,cleanup_complete:true,effect_possible:false,...extra});
      if(action.ref==='ui-launch'){launches++;state.ui.elements.push(tree);return receipt({status:'SUCCEEDED',effect_possible:true});}
      gestures++;atGesture.push(samples.length>1&&samples.at(-1)===samples.at(-2));
      if(refused<refusals) {
        refused++;churnLeft=churn;time+=50;state.dom_epoch.revision++;
        if(form==='epoch')return receipt({status:'NOT_APPLIED',phase:'preconditions',error:{code:'UI_EPOCH_CHANGED',message:'The document changed while checking the target'},trace:[{event:'ui_observation_started'},{event:'ui_action_failed'}]});
        const before=structuredClone(state.prepared_node_context),after={...before,locked:false};
        state.prepared_node_context.locked=false;state.node_processes.node_context.locked=false;
        return receipt({status:'NOT_APPLIED',phase:'observing',error:{code:'PREPARED_NODE_CONTEXT_CHANGED'},
          trace:[{event:'ui_observation_started'},{event:'prepared_node_surface_mismatch',before,after},{event:'ui_action_failed'}]});
      }
      if(action.verb==='scroll'){tree.scroll.top=500;state.ui.elements.push(row);}
      return receipt({status:'SUCCEEDED',effect_possible:true});
    }});
  return {channel,operation,records,node,tree,row,process,state,atGesture,steps:()=>records.filter(r=>r.phase==='node_step_prepared').length,stats:()=>({time,launches,gestures,refused}),async run(){
    await channel.observe({condition:'launch ready',ready:()=>true});
    if(launch)await channel.act({verb:'execute_graph_node',ref:'ui-launch'});else state.ui.elements.push(tree);
    const initial=await channel.observe({condition:'console available',readProcessControls:true,ready:()=>true});
    if(form==='epoch')return revealExecutionControl(channel,node,initial,process,row.tid,'click');
    // Process row menu on a node whose lock just dropped.
    state.ui.elements.push(row);
    const s=await channel.observe({condition:'row visible',readProcesses:true,ready:()=>true});
    return channel.perform({condition:'execution control '+row.tid,initialObservation:s,launchedProcessGesture:true,confirmIdentity:s=>s.dom_epoch,
      ready:s=>s.ui.elements.filter(e=>e.tid===row.tid).length===1,
      resolve:s=>({verb:'right_click',ref:s.ui.elements.find(e=>e.tid===row.tid).ref}),
      identity:()=>({node,process_id:process.process_id,record_id:process.record_id})});
  }};
}

test('D57 form 1: reveal scroll refused three times by UI_EPOCH_CHANGED after launch refreshes until the console is quiet',async()=>{
  const f=replay({form:'epoch',refusals:3});
  const s=await f.run();
  assert.equal(f.stats().launches,1);assert.equal(f.stats().gestures,4);
  assert.ok(s.ui.elements.some(e=>e.tid===f.row.tid));
  const auth=f.records.filter(r=>r.phase==='node_step_refresh_authorized');
  assert.equal(auth.length,3);
  assert.ok(auth.every(r=>r.reason==='launched_process_epoch_changed'&&r.effect_possible===false));
  assert.equal(f.operation.deadline,60000);
});

test('D57 form 2: process row right_click refused in observing by a lock-only surface mismatch refreshes once',async()=>{
  const f=replay({form:'lock',refusals:1});
  await f.run();
  assert.equal(f.stats().launches,1);assert.equal(f.stats().gestures,2);
  const auth=f.records.filter(r=>r.phase==='node_step_refresh_authorized');
  assert.equal(auth.length,1);
  assert.equal(auth[0].reason,'launched_process_lock_changed');
  assert.equal(auth[0].before.locked,true);assert.equal(auth[0].after.locked,false);
});

test('D57 epoch refusals past the original deadline still fail',async()=>{
  const f=replay({form:'epoch',refusals:1000,deadline:3000});
  await assert.rejects(f.run());
  assert.ok(f.stats().time<4000);
});

test('D57 process gesture refresh never survives a changed node owner',async()=>{
  const f=replay({form:'epoch',refusals:2,foreignAfterLaunch:true});
  await assert.rejects(f.run());
  assert.equal(f.stats().gestures,0);
});

test('D57 process gesture refusals before a confirmed launch are not refreshed',async()=>{
  const f=replay({form:'lock',refusals:1,launch:false});
  await assert.rejects(f.run());
  assert.equal(f.stats().gestures,1);
});

test('D57 retries wait for two equal epoch samples and spend no extra steps on samples',async()=>{
  const quiet=replay({form:'epoch',refusals:3});await quiet.run();
  const busy=replay({form:'epoch',refusals:3,churn:4});await busy.run();
  assert.equal(busy.stats().gestures,4);
  assert.equal(busy.atGesture.slice(1).every(Boolean),true);
  assert.equal(busy.steps(),quiet.steps());
  assert.ok(busy.stats().time>quiet.stats().time);
});

test('D57 exhausted process gesture refreshes keep the exact no-effect epoch refusal',async()=>{
  const f=replay({form:'epoch',refusals:1000,deadline:600000});
  await assert.rejects(f.run(),e=>e.receipt?.error?.code==='UI_EPOCH_CHANGED'&&e.receipt.effect_possible===false
    &&e.receipt.status==='NOT_APPLIED');
  assert.equal(f.stats().gestures,8);
  assert.equal(f.records.filter(r=>r.phase==='node_step_refresh_authorized').length,7);
});

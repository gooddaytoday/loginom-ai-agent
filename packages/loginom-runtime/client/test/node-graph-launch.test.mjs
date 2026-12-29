import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createNodeExecutionProcedure,finishConfiguredGraph} from '../lib/node-execution-procedure.mjs';
import {createNodeProcedure,NodeReadinessTimeout} from '../lib/node-procedure.mjs';
const node={document_id:'doc',workflow_id:'flow',node_id:'node'};
function fixture({selected=false,fail=false,active=false,allowDeactivate=false,loseDeactivation=false,createDriver=createNodeExecutionProcedure}={}){
 const actions=[],observations=[];let consoleOpen=false;
 const element=(tid,actions,extra={})=>({tid,ref:tid,allowed_actions:actions,...extra});
 const state=()=>({prepared_node_context:{verified:true,...node,surface:'graph',locked:false,tid:'graph-node'},wizard:{status:'absent'},
 node_outputs:{verified:true,node_selected:selected},node_processes:{verified:true,show_completed:true,inventory_complete:true,root_id:'root',node_context:{verified:true,...node},processes:[]},
 ui:{elements:[element('MF;cntMain;tlbMainToolbar;btnProgress',['click']),element('mnContextMenu;mniShowCompletedProcesses',['click','press']),element('ConsoleForm;btnClose',['click']),
 ...(consoleOpen?[element('ConsoleForm;ProgressForm;trpProgress;grd;tbl',['right_click'])]:[]),element('graph-node',['click'],{graph_node:{part:'body'}}),
 ...(selected?[element('launch',[active?'deactivate_graph_node':'execute_graph_node'],{graph_execution:{node_id:'node',mode:active?'deactivate':'execute',source:'native_selected_graph_node'}})]:[])]}});
 const channel={observe:async({ready,condition,readProcesses,readProcessControls})=>{observations.push({condition,readProcesses,readProcessControls});if(condition==='prepared node available for process console')assert.equal(readProcesses,false,'unopened console cannot provide process grids');const s=state();assert.equal(ready(s),true);return s;},perform:async p=>{const s=state();assert.equal(p.ready(s),true);const a=p.resolve(s);actions.push(a);
 if(a.ref==='MF;cntMain;tlbMainToolbar;btnProgress')consoleOpen=true;
 if(a.ref==='ConsoleForm;btnClose')consoleOpen=false;
 if(a.ref==='graph-node')selected=true;
 if(a.verb==='deactivate_graph_node'){active=false;if(loseDeactivation)throw Error('lost deactivation reply');}
 if(a.verb==='execute_graph_node'&&fail)throw Error('lost launch reply');
 return {status:'SUCCEEDED'};}};
 return {driver:createDriver(channel,node,{allowDeactivate}),actions,observations};
}
for(const loseDeactivation of [false,true])test('cold caller handles an ancestor already activated by its descendant; lost reply: '+loseDeactivation,async()=>{
 // Execute the real CLI caller's initializer: importing its entry point would
 // otherwise start browser login. The execution driver below is unchanged.
 const source=await readFile(new URL('../../../../scripts/node-acceptance/cold-check.mjs',import.meta.url),'utf8');
 const initializer=source.match(/const driver = (createNodeExecutionProcedure\(channel, node[^\n]*\))/);
 assert.ok(initializer);
 const createDriver=(channel,node)=>Function('createNodeExecutionProcedure','channel','node','return '+initializer[1])(createNodeExecutionProcedure,channel,node);
 const f=fixture({active:true,loseDeactivation,createDriver});await f.driver.prepare();
 if(loseDeactivation){await assert.rejects(f.driver.launchGraph(),/lost deactivation/);await assert.rejects(f.driver.launchGraph());}
 else await f.driver.launchGraph();
 assert.deepEqual(f.actions.filter(a=>a.verb.endsWith('_graph_node')).map(a=>a.verb),loseDeactivation?['deactivate_graph_node']:['deactivate_graph_node','execute_graph_node']);
});
for(const selected of [false,true])test('graph launch selects only when needed and issues one typed launch: '+selected,async()=>{
 const f=fixture({selected});await f.driver.prepare();const r=await f.driver.launchGraph();
 assert.equal(r.launch_gesture_verified,true);assert.equal(r.execution_completed,false);
 assert.equal(f.actions.filter(a=>a.ref==='graph-node').length,selected?0:1);
 assert.equal(f.actions.filter(a=>a.verb==='execute_graph_node').length,1);
 await assert.rejects(f.driver.launchGraph());assert.equal(f.actions.filter(a=>a.verb==='execute_graph_node').length,1);
});
test('an already selected native Execute control is used from the guarded graph observation',async()=>{
 const f=fixture({selected:true});await f.driver.prepare();await f.driver.launchGraph();
 assert.equal(f.observations.at(-1).condition,'configured graph node ready for execution');
 assert.equal(f.actions.filter(a=>a.verb==='execute_graph_node').length,1);
});
test('a lost graph launch reply cannot cause a second launch',async()=>{
 const f=fixture({fail:true});await f.driver.prepare();await assert.rejects(f.driver.launchGraph(),/lost launch/);
 await assert.rejects(f.driver.launchGraph());assert.equal(f.actions.filter(a=>a.verb==='execute_graph_node').length,1);
});
test('graph launch cannot run without a captured baseline',async()=>{
 const f=fixture();await assert.rejects(f.driver.launchGraph());assert.equal(f.actions.length,0);
});

for(const mode of ['done','execute'])test('configured graph finish '+mode+' never reopens a wizard',async()=>{
 const calls=[],channel={observe:async({ready})=>{const s={prepared_node_context:{verified:true,...node,surface:'graph',locked:false},wizard:{status:'absent'},node_outputs:{verified:true}};assert.ok(ready(s));return s;}};
 const driver={launchGraph:async()=>{calls.push('launch');return {verified:true,launch_gesture_verified:true,receipt:{operation_id:'launch1',action_key:'ui.act',action_revision:'1',status:'SUCCEEDED',cleanup_complete:true,output:{gesture_applied:true,origin:'http://loginom.test'}}};},identify:async()=>{calls.push('identify');return {execution_id:'fresh',node};}};
 const r=await finishConfiguredGraph(channel,driver,mode,node);assert.equal(r.mode,mode);assert.equal(r.reopen_performed,false);
 if(mode==='execute')assert.deepEqual(r.launch_receipt,{operation_id:'launch1',action_key:'ui.act',action_revision:'1',gesture_applied:true});
 assert.equal(r.execution_started,mode==='execute');assert.equal(r.execution_id,mode==='execute'?'fresh':null);assert.deepEqual(calls,mode==='execute'?['launch','identify']:[]);
});
test('configured graph finish does not accept an execution identity from another node',async()=>{
 const channel={observe:async()=>({prepared_node_context:{...node}})},driver={launchGraph:async()=>({verified:true,launch_gesture_verified:true,receipt:{operation_id:'launch1',action_key:'ui.act',action_revision:'1',status:'SUCCEEDED',cleanup_complete:true,output:{gesture_applied:true}}}),identify:async()=>({execution_id:'foreign',node:{...node,node_id:'other'}})};
 await assert.rejects(finishConfiguredGraph(channel,driver,'execute',node),/Fresh graph/);
});

test('graph finish receipt survives the real durable journal without embedding URL-normalized UI',async()=>{
 const {mkdtemp,rm}=await import('node:fs/promises'),{tmpdir}=await import('node:os'),{join}=await import('node:path');
 const {createExecutionJournal}=await import('../lib/execution-journal.mjs');const directory=await mkdtemp(join(tmpdir(),'graph-finish-'));
 try{
 const channel={observe:async()=>({prepared_node_context:{...node}})},driver={launchGraph:async()=>({verified:true,launch_gesture_verified:true,receipt:{operation_id:'launch1',action_key:'ui.act',action_revision:'1',status:'SUCCEEDED',cleanup_complete:true,output:{gesture_applied:true,origin:'http://loginom.test'}}}),identify:async()=>({execution_id:'fresh',node})};
 const result=await finishConfiguredGraph(channel,driver,'execute',node);
 const record=createExecutionJournal({directory,metadata:{sessionId:'test',clientRevision:'test'}});
 const saved=await record({phase:'node_phase_completed',receipt:{phase:'finish',value:result}});
 assert.deepEqual(JSON.parse(JSON.stringify(saved.receipt.value)),result);
 }finally{await rm(directory,{recursive:true,force:true});}
});

test('opt-in reread deactivates a completed node exactly once before executing',async()=>{
 const f=fixture({active:true,allowDeactivate:true});await f.driver.prepare();await f.driver.launchGraph();
 assert.deepEqual(f.actions.filter(a=>a.verb.endsWith('_graph_node')).map(a=>a.verb),['deactivate_graph_node','execute_graph_node']);
 await assert.rejects(f.driver.launchGraph());
});
test('lost deactivation response blocks retries and does not execute',async()=>{
 const f=fixture({active:true,allowDeactivate:true,loseDeactivation:true});await f.driver.prepare();await assert.rejects(f.driver.launchGraph(),/lost deactivation/);
 await assert.rejects(f.driver.launchGraph());assert.equal(f.actions.filter(a=>a.verb==='deactivate_graph_node').length,1);
 assert.equal(f.actions.filter(a=>a.verb==='execute_graph_node').length,0);
});

function replayLaunchEpoch({unstable=false,refuseFirst=false}={}) {
 const workflow={workflow_id:node.workflow_id,prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  navigation_path:[{tid:'flow',label:'Scenario'}]};
 const operation={id:'graph-launch',deadline:1800,action:{action_key:'node.apply',revision:'1'}};
 const prepared={...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Node',locked:false};
 const processes={verified:true,show_completed:true,inventory_complete:true,root_id:'root',processes:[],node_context:prepared};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,
  scan:{complete:true},wizard:{status:'absent'},prepared_node_context:prepared};
 const control=(ref,tid,verb)=>({ref:'ui-'+ref,tid,allowed_actions:[verb],signature:{tag:'button'},enabled:true});
 const button=control('progress','MF;cntMain;tlbMainToolbar;btnProgress','click');
 const grid=control('grid','ConsoleForm;ProgressForm;trpProgress;grd;tbl','right_click');
 const close=control('close','ConsoleForm;btnClose','click');
 const filter={...control('filter','mnContextMenu;mniShowCompletedProcesses','press'),allowed_actions:['press','click']};
 const records=[],gestures=[],executeAttempts=[];
 let time=1,consoleOpen=false,menuOpen=false,active=true,settlingSince,firstRevision=1;
 const channel=createNodeProcedure({
  operation,preparedNodeContext:{document_id:node.document_id,workflow_ref:workflow,node},
  targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>time,monotonicNow:()=>time,
  wait:async ms=>{time+=ms;},
  record:async row=>{records.push(structuredClone(row));return structuredClone(row);},
  wrapMutation:(code,reference)=>({code,reference}),
  execute:async code=>{
   if(typeof code==='string'){
    if(code.includes('async function readNodeProcesses('))return structuredClone(processes);
    if(code.includes('async function readOutputContext('))return {verified:true,node_selected:true,node_context:prepared};
    const revision=active?1:firstRevision+(unstable?time-settlingSince:Number(time>settlingSince));
    const mode=active?'deactivate':'execute';
    const launch={...control('launch',workflow.prefix+';ModelForm;btnToggleActivateCurrent',mode+'_graph_node'),
     graph_execution:{node_id:node.node_id,mode,source:'native_selected_graph_node'}};
    const elements=[button,launch,...(consoleOpen?[grid,close]:[]),...(menuOpen?[filter]:[])];
    return {status:'SUCCEEDED',output:structuredClone({...state,dom_epoch:{document:'dom',revision},
     ui:{elements,masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}})};
   }
   const {action}=records.findLast(r=>r.phase==='node_step_prepared');
   const receipt={action_key:'ui.act',operation_id:code.reference.id,cleanup_complete:true};
   if(action.verb==='deactivate_graph_node'){
    active=false;settlingSince=time;firstRevision=2;
   }
   if(action.verb==='execute_graph_node'){
    const {revision}=records.findLast(r=>r.phase==='node_observation_completed').outcome.output.dom_epoch;
    executeAttempts.push(revision);
    if(refuseFirst&&executeAttempts.length===1){
     settlingSince=time;firstRevision=4;
     return {...receipt,status:'NOT_APPLIED',phase:'preconditions',effect_possible:false,error:{code:'UI_EPOCH_CHANGED'},trace:[]};
    }
   }
   if(action.ref===button.ref)consoleOpen=true;
   if(action.ref===grid.ref)menuOpen=true;
   if(action.ref===filter.ref)menuOpen=false;
   if(action.ref===close.ref)consoleOpen=false;
   if(action.verb.endsWith('_graph_node'))gestures.push(action.verb);
   return {...receipt,status:'SUCCEEDED',effect_possible:true};
  },
 });
 const driver=createNodeExecutionProcedure(channel,node,{allowDeactivate:true});
 const samples=condition=>records.filter(r=>r.phase==='node_observation_sample'&&r.readiness.condition===condition)
  .map(r=>r.outcome.output.dom_epoch.revision);
 return {driver,records,gestures,executeAttempts,samples,operation,now:()=>time};
}

test('LAB-8909 executes once after two ready snapshots at the same post-deactivation epoch',async()=>{
 const f=replayLaunchEpoch();
 await f.driver.prepare();
 await f.driver.launchGraph();
 assert.deepEqual(f.samples('native execution control for selected node'),[2,3,3]);
 assert.deepEqual(f.executeAttempts,[3]);
 assert.deepEqual(f.gestures,['deactivate_graph_node','execute_graph_node']);
});

test('LAB-8909 dispatches no Execute while the DOM keeps changing through the original deadline',async()=>{
 const f=replayLaunchEpoch({unstable:true});
 await f.driver.prepare();
 await assert.rejects(f.driver.launchGraph(),NodeReadinessTimeout);
 assert.equal(f.now(),1800);
 assert.equal(f.operation.deadline,1800);
 assert.deepEqual(f.executeAttempts,[]);
 assert.deepEqual(f.gestures,['deactivate_graph_node']);
});

test('LAB-8909 an authorized Execute refresh requires two ready snapshots at the refreshed epoch',async()=>{
 const f=replayLaunchEpoch({refuseFirst:true});
 await f.driver.prepare();
 await f.driver.launchGraph();
 assert.equal(f.records.filter(r=>r.phase==='node_step_refresh_authorized').length,1);
 assert.deepEqual(f.samples('execute the configured graph node'),[4,5,5]);
 assert.deepEqual(f.executeAttempts,[3,5]);
 assert.deepEqual(f.gestures,['deactivate_graph_node','execute_graph_node']);
});

test('process prepare materializes console before requesting its native history',async()=>{
 const f=fixture();await f.driver.prepare();
 assert.equal(f.observations[0].readProcesses,false);
 assert.equal(f.observations[0].readProcessControls,true);
 assert.equal(f.observations.slice(1,-1).every(x=>x.readProcesses===true),true);
 assert.equal(f.observations.at(-1).condition,'process console closed');
 assert.equal(f.observations.at(-1).readProcesses,false);
 assert.equal(f.observations.at(-1).readProcessControls,true,'closed console must retain the pre-launch toolbar');
 assert.equal(f.actions[0].ref,'MF;cntMain;tlbMainToolbar;btnProgress');
 assert.equal(f.actions.some(x=>x.verb==='execute_graph_node'),false);
 assert.equal(f.actions.at(-1).ref,'ConsoleForm;btnClose');
});

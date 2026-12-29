import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './support/running-calculation-fixture.mjs';
import {compactNodeResult} from '../lib/user-results.mjs';
import {createNodeProcedure} from '../lib/node-procedure.mjs';

// Live 28.12: a grouping waited for a SOAP request above it for five minutes. Every wait said that no run had been asked for.
test('while a launched node is calculated, waiting says that it was launched, when, and that it runs',async t=>{
 const f=fixture(t),before=Date.now();await f.running();
 const waited=compactNodeResult(await f.runtime.waitNodeApply('run',{timeoutMs:300}));
 assert.equal(waited.state,'running');assert.equal(waited.progress.pending_phase,'finish');
 const {started_at,waited_ms,...execution}=waited.progress.execution;
 assert.deepEqual(execution,{status:'pending',execution_id:null});
 assert.ok(Date.parse(started_at)>=before&&Date.parse(started_at)<=Date.now());
 assert.ok(waited_ms>=300&&waited_ms<=Date.now()-Date.parse(started_at));
});

// Only the gesture that launched the own node counts: a source above that is run first, a refused launch and the
// repeated launch of a script, whose first run has its identity already, change nothing in the answer.
for(const [name,change,status,expected] of [
 ['the own node',{},'SUCCEEDED','pending'],
 ['a source run before the target',{pending:{phase:'target'}},'SUCCEEDED','not_requested'],
 ['another node',{node:{document_id:'doc',workflow_id:'wf',node_id:'other'}},'SUCCEEDED','not_requested'],
 ['a refused launch',{},'NOT_APPLIED','not_requested'],
 ['a script that has run once',{execution:{status:'completed',execution_id:'doc:root:1'}},'SUCCEEDED','completed'],
])test('a launch is recorded for the step of the launched node only: '+name,async()=>{
 const node={document_id:'doc',workflow_id:'wf',node_id:'node'},workflow_ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const operation={id:'step',deadline:Date.now()+5000,action:{action_key:'node.apply',revision:'1'},
  nodeApply:{node,pending:{phase:'finish'},execution:{status:'not_requested',execution_id:null},...change}};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},wizard:{status:'absent'},
  prepared_node_context:{...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Node',locked:false},
  ui:{elements:[{tid:'launch',ref:'ui-launch',allowed_actions:['execute_graph_node']}],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}};
 const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref,node},targetOrigin:state.origin,targetBuild:state.loginom_build,
  record:async e=>structuredClone(e),wrapMutation:(code,reference)=>({reference}),execute:async code=>typeof code==='string'?{status:'SUCCEEDED',output:structuredClone(state)}
   :{status,operation_id:code.reference.id,action_key:'ui.act',cleanup_complete:true,effect_possible:status==='SUCCEEDED',phase:'preconditions',trace:[],output:{}}});
 await channel.observe({condition:'launch ready',ready:()=>true});
 await channel.act({verb:'execute_graph_node',ref:'ui-launch'}).catch(error=>{if(status==='SUCCEEDED')throw error;});
 assert.equal(operation.nodeApply.execution.status,expected);
 assert.equal(typeof operation.nodeApply.execution.started_at,expected==='pending'?'string':'undefined');
});

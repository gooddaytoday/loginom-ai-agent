import test from 'node:test';
import assert from 'node:assert/strict';
import {deactivateBeforeEdit} from '../lib/node-deactivation.mjs';

// Live 2026-12-24: smoothing and regression listed the columns of their last run on the pages of a wizard opened over it.
const node={document_id:'doc',workflow_id:'flow',node_id:'node'};
function stand({active=true,selected=true,stuck=false,foreign=false}={}){
 const calls=[],state=()=>({prepared_node_context:{...node,...(foreign?{node_id:'other'}:{}),verified:true,surface:'graph',locked:false,tid:'G;Node'},
  node_outputs:{verified:true,node_selected:selected,ports:[{index:0,active}]},
  ui:{elements:[{tid:'G;Node',ref:'body',graph_node:{part:'body'},interaction:{state:'point_observed'},allowed_actions:['click']},
   ...(selected?[active?{ref:'off',graph_execution:{node_id:'node',mode:'deactivate'},allowed_actions:['deactivate_graph_node']}:{ref:'run',graph_execution:{node_id:'node',mode:'execute'},allowed_actions:['execute_graph_node']}]:[])]}});
 return {calls,channel:{async observe({ready,condition}){const s=state();if(!ready(s))throw Error('not ready: '+condition);return s;},
  async perform({resolve}){const action=resolve(state());calls.push(action.verb+' '+action.ref);if(action.ref==='body')selected=true;if(action.ref==='off'&&!stuck)active=false;}}};
}
test('an active node is made inactive with the native control before its settings open',async()=>{
 const f=stand();assert.deepEqual(await deactivateBeforeEdit(f.channel,node),{verified:true,effect_possible:true,deactivated:true});
 assert.deepEqual(f.calls,['deactivate_graph_node off']);
});
test('a node that is not selected is selected first, and an inactive one is left as it is',async()=>{
 const far=stand({selected:false});await deactivateBeforeEdit(far.channel,node);assert.deepEqual(far.calls,['click body','deactivate_graph_node off']);
 const idle=stand({active:false});assert.deepEqual(await deactivateBeforeEdit(idle.channel,node),{verified:true,effect_possible:false,deactivated:false});assert.deepEqual(idle.calls,[]);
});
test('another node is never touched, and a node that stays active is not reported as inactive',async()=>{
 const other=stand({foreign:true});await assert.rejects(deactivateBeforeEdit(other.channel,node),/not ready/);assert.deepEqual(other.calls,[]);
 await assert.rejects(deactivateBeforeEdit(stand({stuck:true}).channel,node),/not ready: node inactive/);
});

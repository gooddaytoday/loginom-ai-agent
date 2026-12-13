import test from 'node:test';
import assert from 'node:assert/strict';
import {NodeProcedureStepError} from '../lib/node-procedure.mjs';
import {closeJavascriptPortMapping,javascriptMappingUnlockReceipt} from '../lib/javascript-port-mapping-close.mjs';

const reference={document_id:'doc',workflow_id:'wf',node_id:'node'};
const graph=locked=>({verified:true,...reference,surface:'graph',tid:'MF;TF-1;Graph;Node',locked});
// Live j03 (P2a): Loginom relocked the JavaScript node right after the confirmed Close of its
// input mapping, and the failure read left the receipt without any node context.
const receipt=({before=graph(false),after=graph(true),output={}}={})=>({operation_id:'close-1',status:'AMBIGUOUS',action_key:'ui.act',
  effect_possible:true,error:{code:'PREPARED_NODE_CONTEXT_CHANGED',message:'The node surface changed during observation'},output,
  trace:[{event:'ui_observation_started'},{event:'ui_preconditions_verified',verb:'confirm_wizard_close'},
    {event:'ui_gesture_applied',verb:'confirm_wizard_close'},{event:'prepared_node_surface_mismatch',before,after}]});
// j03 №4 recorded close receipt, identifiers replaced: output carries no node context.
const recorded={"status": "AMBIGUOUS", "action_key": "ui.act", "action_revision": "1", "operation_id": "js-edit-flag-1:n8", "phase": "observing", "effect_possible": true, "output": {}, "error": {"code": "PREPARED_NODE_CONTEXT_CHANGED", "message": "The node surface changed during observation"}, "trace": [{"at_ms": 0, "event": "ui_observation_started"}, {"at_ms": 49, "event": "ui_preconditions_verified", "verb": "confirm_wizard_close", "refs": ["ui-ref-1300"]}, {"at_ms": 60, "event": "ui_gesture_applied", "verb": "confirm_wizard_close"}, {"at_ms": 62, "event": "node_surface_wait", "condition": "prepared_node_surface_ready", "sample": 0}, {"at_ms": 181, "event": "prepared_node_surface_mismatch", "before": {"verified": true, "document_id": "doc", "workflow_id": "wf", "node_id": "node", "surface": "graph", "tid": "MF;TF-1;Graph;Node", "locked": false}, "after": {"verified": true, "document_id": "doc", "workflow_id": "wf", "node_id": "node", "surface": "graph", "tid": "MF;TF-1;Graph;Node", "locked": true}}, {"at_ms": 181, "event": "ui_action_failed", "code": "PREPARED_NODE_CONTEXT_CHANGED"}], "cleanup_complete": true};
const settled={prepared_node_context:graph(false),wizard:{status:'absent'},ui:{dialogs:[],masks:[]}};

function fixture(closeReceipt,{unlocks=true}={}){
  const calls=[],records=[];
  const reader={
    observe:async options=>{
      calls.push(options.condition);
      if(calls.length===1)throw new NodeProcedureStepError(closeReceipt);
      if(!unlocks)throw Error('Node procedure readiness timeout: '+options.condition);
      assert.equal(options.ready(settled),true);
      assert.equal(options.ready({...settled,prepared_node_context:graph(true)}),false);
      return settled;
    },
    perform:async()=>{calls.push('perform');throw Error('no gesture may follow the dispatched confirmation');},
  };
  const run=(direction='input',extra={})=>closeJavascriptPortMapping({reader,direction,reference,record:async e=>{records.push(e);return e;},
    deadline:Date.now()+60000,verifyGraph:async()=>{calls.push('verifyGraph');},...extra});
  return {calls,records,run};
}

test('a relock after the confirmed mapping Close is reconciled by a read-only unlocked graph proof',async()=>{
  const f=fixture(receipt());
  const closed=await f.run();
  assert.equal(closed.reconciled_from,'close-1');assert.equal(closed.settings_applied,false);
  assert.ok(!f.calls.includes('perform'));assert.ok(f.calls.includes('verifyGraph'));
  assert.equal(f.records.find(e=>e.phase==='port_mapping_close_unlock_receipt').transition,'same_graph_locked_false_to_true');
});

test('an unlock receipt without a node context in its output is reconciled the same way',async()=>{
  const f=fixture(receipt({before:graph(true),after:graph(false)}));
  await f.run();
  assert.equal(f.records.find(e=>e.phase==='port_mapping_close_unlock_receipt').transition,'same_graph_locked_true_to_false');
});

test('a relock that never settles keeps the original refusal',async()=>{
  const f=fixture(receipt(),{unlocks:false});
  await assert.rejects(f.run(),/readiness timeout/);assert.ok(!f.calls.includes('perform'));
});

for(const [label,change] of Object.entries({tid:{tid:'MF;TF-1;Graph;Other'},node:{node_id:'other'},surface:{surface:'wizard'}}))
  test('a mapping Close receipt that changed '+label+' is not reconciled',()=>{
    assert.equal(javascriptMappingUnlockReceipt(receipt({after:{...graph(true),...change}}),reference),false);
  });

test('a receipt whose own read shows another node context is not reconciled',()=>{
  assert.equal(javascriptMappingUnlockReceipt(receipt({output:{prepared_node_context:graph(false)}}),reference),false);
});

test('output mapping Close keeps its refusal without the owned unlock opt-in',async()=>{
  const f=fixture(receipt());
  await assert.rejects(f.run('output'),/Node procedure step did not confirm completion/);
});

test('the recorded live relock receipt is reconciled without a gesture',async()=>{
  assert.equal(javascriptMappingUnlockReceipt(recorded,reference),true);
  const f=fixture(recorded);const closed=await f.run();
  assert.equal(closed.reconciled_from,'js-edit-flag-1:n8');assert.ok(!f.calls.includes('perform'));
});

test('a null node context in the failure read counts as unavailable',async()=>{
  const f=fixture(receipt({output:{prepared_node_context:null}}));
  assert.equal((await f.run()).reconciled_from,'close-1');
});

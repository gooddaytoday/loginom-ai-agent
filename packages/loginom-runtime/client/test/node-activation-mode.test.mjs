import test from "node:test";
import assert from "node:assert/strict";
import {evaluateApplyActivationMode,verifyApplyActivationMode} from "../lib/node-activation-mode.mjs";
import {buildNodeReadRequest,nodeReadHandler} from "../lib/node-read-contract.mjs";

const node={document_id:"doc",workflow_id:"wf",node_id:"nn"};

test("evaluateApplyActivationMode guards apply against retraining",()=>{
 assert.equal(evaluateApplyActivationMode({verified:true,own_mode:"always_run",is_submodel:true},{navigation_path:[{},{}]}).safe_for_apply,true);
 assert.equal(evaluateApplyActivationMode({verified:true,own_mode:"command_line",is_submodel:false},{navigation_path:[{}]}).safe_for_apply,true);
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:"always_teach",is_submodel:false},{navigation_path:[{}]}),e=>e.code==="NODE_APPLY_ALWAYS_TEACH");
 assert.throws(()=>evaluateApplyActivationMode({verified:true,own_mode:"command_line",is_submodel:true},{navigation_path:[{}]}),e=>e.code==="NODE_APPLY_ACTIVATION_MODE_UNSAFE");
});

test("released neural_net_reg read preserves table and Summary variable ports without Execute",()=>{
 const req={contract_revision:"1.0.0",document_id:"doc",finish:"execute",
  target:{kind:"existing",type:"datamining.neural_net_reg",ref:node},
  workflow_ref:{workflow_id:"wf",prefix:"MF;TF-1",tab_tid:"MF;cntMain;cntWorkspace;Workspace;t.br;tb-1",navigation_path:[{tid:"s",label:"Scenario"}]},
  read:{ports:[0],variable_ports:[0],sample_rows:10,require_exact_numbers:true}};
 const released={parameters:req,outcome:{status:"FAILED",cleanup_complete:true,output:{
  operation_id:"nn-op",pending_phase:null,checkpoint_kind:"local_node_released",released_phase:"read",
  node,cleanup_complete:true,execution:{status:"completed",execution_id:"exec"},
  configuration:{status:"applied",readback:{
   kind:"neural_net_reg",scope:"observed_before_verified_finish",values_are:"observed_ui_values",node,
   receipt_ids:["input_mapping","configure","node_finish","output_mapping","finish"].map(p=>"nn-op:"+p),
  }},
  phases:["input_mapping","configure","node_finish","output_mapping","finish","execute"].map(p=>({phase:p,status:"verified",receipt_id:"nn-op:"+p})),
 }}};
 const read=buildNodeReadRequest({operation_id:"reread",source_operation_id:"nn-op"},released);
 assert.equal(read.parameters.source_execution_id,"exec");
 assert.equal(read.parameters.observed_schema,true);
 assert.deepEqual(read.read.ports,[0]);
 assert.deepEqual(read.read.variable_ports,[0]);
 nodeReadHandler({}).validate(read.parameters,read.mode,read);
 assert.throws(()=>buildNodeReadRequest({operation_id:"br",source_operation_id:"op:br1"},{
  kind:"browser_recovery",status:"continuable",facts:["node_released_on_quiet_graph"],
  node,execution:{status:"completed"},request:req,
 }),/original released neural regression operation/);
 const recovered=buildNodeReadRequest({operation_id:"br2",source_operation_id:"op:br2"},{
  kind:"browser_recovery",status:"continuable",facts:["node_released_on_quiet_graph"],
  node,request:req,
 });
 assert.deepEqual(recovered.read.variable_ports,[0]);
});

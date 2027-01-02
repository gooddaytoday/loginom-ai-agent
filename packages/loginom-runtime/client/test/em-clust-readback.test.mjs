import {test} from 'node:test';
import assert from 'node:assert/strict';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {emClustConfigurationReadback} from '../lib/em-clust-readback.mjs';
import {nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
import {compactNodeResult,userResultSchema} from '../lib/user-results.mjs';

const node = {document_id:'document',workflow_id:'workflow',node_id:'em'};
const source = {node:{...node,node_id:'source'},input:0,output:0};

function receipts(mode) {
 const applying = mode==='apply';
 const done = {settings_applied:!applying,draft_discarded:applying};
 const execution = {settings_applied:!applying,mode:'execute',execution_id:'execute-2'};
 const training = {status:'trained',node,execution_id:'teach-1',source:[source]};
 const values = {
  input_mapping:{},configure:{configuration:{verified:true,node_context:node,mode,auto:false,
   fields:[{name:'RowID',usage_type:0},{name:'X',usage_type:3},{name:'Y',usage_type:3}],
   normalization:[{name:'X',norm_type:0},{name:'Y',norm_type:0}],
   clusters:2,seed:42,independent_variables:true,median_modification:false},
   validation:{status:'accepted_by_loginom_next'}},
  node_finish:done,output_mapping:{},finish:applying ? execution : {...execution,training},
 };
 const phases = Object.entries(values).map(([phase,value])=>({phase,status:'verified',receipt_id:'operation:'+phase,
  value:{verified:true,cleanup_complete:true,...value}}));
 return {node,operation_id:'operation',phases};
}

test('fixed Execute reports its separately completed Teach and the bound source',()=>{
 const input = receipts('fixed');
 const result = emClustConfigurationReadback(input);
 assert.deepEqual(result.features,['X','Y']);
 assert.equal(result.seed,42);
 assert.equal(result.normalization,'none');
 assert.equal(result.training.execution_id,'teach-1');
 assert.deepEqual(result.training.source,[source]);
 assert.equal(result.package_persistence_verified,false);
 input.phases.at(-1).value.training.execution_id = 'execute-2';
 assert.throws(()=>emClustConfigurationReadback(input),/separate Teach/);
});

test('apply confirms Activate after Cancel and refuses a Teach receipt',()=>{
 const input = receipts('apply');
 const result = emClustConfigurationReadback(input);
 assert.equal(result.mode,'apply');
 assert.deepEqual(result.training,{status:'not_requested'});
 const saved = input.phases.find(receipt=>receipt.phase==='node_finish').value;
 saved.draft_discarded = false;
 assert.throws(()=>emClustConfigurationReadback(input),/verified Cancel/);
 saved.draft_discarded = true;
 input.phases.at(-1).value.training = receipts('fixed').phases.at(-1).value.training;
 assert.throws(()=>emClustConfigurationReadback(input),/must not request Teach/);
});

test('apply requires a fresh execution identity along with verified Cancel',()=>{
 const input = receipts('apply');
 delete input.phases.at(-1).value.execution_id;
 assert.throws(()=>emClustConfigurationReadback(input),/execution identity/);
});

function completedResult(mode) {
 const input = receipts(mode);
 const readback = emClustConfigurationReadback(input);
 return {
  operation_id:input.operation_id,status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,node:input.node,
  phases:input.phases.map(({phase,status,receipt_id})=>({phase,status,receipt_id,effect_possible:false})),
  configuration:{status:'applied',readback},execution:{status:'completed',execution_id:'execute-2'},
  output:{status:'complete',evidence_ref:'operation:read',ports:[]},package_saved:false,warnings:[],
 };
}

test('fixed Execute publishes the observed EM settings and separate Teach evidence to the client',()=>{
 const result = completedResult('fixed');
 const reply = compactNodeResult({operation_id:result.operation_id,state:'settled',outcome:{status:result.status,output:result}});
 const validator = new AjvJsonSchemaValidator();
 for(const [schema,value] of [[nodeApplyResultSchema,result],[userResultSchema,reply]]) {
  const validated = validator.getValidator(schema)(value);
  assert.equal(validated.valid,true,validated.errorMessage);
 }
 assert.deepEqual(reply.configuration.readback,result.configuration.readback);
 assert.equal(reply.configuration.readback.training.execution_id,'teach-1');
 result.configuration.readback.independent_variables = false;
 assert.equal(validator.getValidator(nodeApplyResultSchema)(result).valid,false);
});

test('saved EM Apply publishes Cancel and Execute evidence without a Teach result',()=>{
 const result = completedResult('apply');
 const validator = new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);
 const validated = validator(result);
 assert.equal(validated.valid,true,validated.errorMessage);
 assert.deepEqual(result.configuration.readback.training,{status:'not_requested'});
 result.configuration.readback.training = completedResult('fixed').configuration.readback.training;
 assert.equal(validator(result).valid,false);
});

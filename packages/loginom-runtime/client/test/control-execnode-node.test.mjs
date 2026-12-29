import assert from 'node:assert/strict';
import test from 'node:test';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {nodeApiTools} from '../lib/node-api.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {nodeJobResultSchema} from '../lib/node-result-schema.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {requireExecNodeBase} from '../lib/control-execnode-context.mjs';
import {execNodeConfigurationReadback} from '../lib/control-execnode-readback.mjs';

const ref=(node_id,workflow_id='workflow')=>({document_id:'document',workflow_id,node_id});
const request={
 operation_id:'configure',contract_revision:'1.0.0',document_id:'document',
 workflow_ref:{workflow_id:'workflow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',prefix:'MF;TF',
  navigation_path:[{tid:'MF;TF;cnrNaviMode;b.s_Workflow',label:'Workflow'}]},
 target:{kind:'new',type:'control.exec_node',position:{x:200,y:200}},mode:'tabular',
 parameters:{base_ref:ref('base'),save_own_configuration:false},inputs:[],mappings:[],finish:'done',
 read:{ports:[],sample_rows:0,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:20000},
};
const existing={...request,operation_id:'execute',target:{kind:'existing',type:'control.exec_node',ref:ref('exec')},
 parameters:{},finish:'execute',read:{...request.read,ports:[0]}};
const {nodeApplyHandlers}=createCandidateNodeSupport({targetOrigin:'https://example.test',targetBuild:'7.4.2'});
const validate=r=>validateNodeApplyRequest(r,nodeApplyHandlers);
const tableInput={source:ref('new-input'),output:0,input:0};

test('the tabular contract admits two calls and preserves existing parameters on Execute',()=>{
 const card=NODE_TYPES['control.exec_node'];
 assert.equal(card.palette_group,'Управление');
 assert.deepEqual([card.tabular_inputs,card.tabular_outputs,card.modes],[1,1,['tabular']]);
 const schema=nodeApiTools.find(t=>t.name==='dock_node_apply').inputSchema;
 const parameters=schema.properties.parameters.properties;
 assert.equal(parameters.base_ref.$ref,'#/$defs/nodeRef');
 assert.equal(schema.$defs.nodeRef.properties.node_id.$ref,'#/$defs/id');
 assert.equal(schema.$defs.id.maxLength,128);
 assert.equal(parameters.save_own_configuration.const,false);
 assert.equal(validate(request).handler.unchangedExecution(request),false);
 const linked={...existing,inputs:[tableInput]};
 assert.equal(validate(linked).handler.unchangedExecution(linked),true);
 assert.deepEqual(validate(existing).graph.target.ref,ref('exec'));
 assert.deepEqual(existing.parameters,{});
});

test('rejects own configuration, foreign refs, premature links and reselection',()=>{
 for(const bad of [
  {...request,parameters:{base_ref:ref('base'),save_own_configuration:true}},
  {...request,parameters:{base_ref:ref('base','other')}},
  {...request,parameters:{}},
  {...request,inputs:[tableInput]},
  {...existing,parameters:request.parameters},
 ])assert.throws(()=>validate(bad),/ExecNode/);
});

test('base preflight resolves duplicate captions by scoped ID and refuses unsupported nodes',()=>{
 const nodes=['base','decoy','loop','reference'].map((id,i)=>({
  label:'Расчёт',ref:ref(id),type:['transform.calculator','transform.calculator','control.loop','unknown'][i],locked:false,
 }));
 const graph={complete:true,document_id:'document',workflow_ref:request.workflow_ref,nodes};
 assert.equal(requireExecNodeBase(graph,ref('base')).ref.node_id,'base');
 assert.equal(requireExecNodeBase(graph,ref('decoy')).ref.node_id,'decoy');
 for(const bad of [ref('loop'),ref('reference'),ref('base','other'),ref('missing')])
  assert.throws(()=>requireExecNodeBase(graph,bad),/ExecNode/);
 assert.throws(()=>requireExecNodeBase({...graph,nodes:[...nodes,nodes[0]]},ref('base')),/ExecNode/);
});

test('completed ExecNode configuration readback matches the job result schema',()=>{
 const operation_id=request.operation_id;
 const node=ref('exec');
 const configuration={
  node,node_context:{...node,surface:'graph'},base_ref:request.parameters.base_ref,
  vendor_id:'vendor',save_own_configuration:false,
  input:{port:0,port_guid:'input'},output:{port:0,port_guid:'output'},
 };
 const phases=[
  {phase:'configure',value:{configuration,validation:'accepted_by_loginom_next'}},
  {phase:'output_mapping',value:{not_applicable:true}},
  {phase:'finish',value:{mode:'done',settings_applied:true,execution_started:false}},
 ].map(({phase,value})=>({phase,receipt_id:operation_id+':'+phase,status:'verified',effect_possible:true,
  value:{...value,verified:true,cleanup_complete:true}}));
 const readback=execNodeConfigurationReadback({node,phases,operation_id});
 assert.equal(readback.kind,'control_exec_node');
 const completed={operation_id,status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};
 const job={
  operation_id,attempt:1,state:'settled',cancel_requested:false,server_stop_requested:false,progress:null,error:null,
  outcome:{...completed,action_key:'node.apply',action_revision:'1.0.0',phase:'completed',error:null,trace:[],
   output:{...completed,node,phases:phases.map(({value,...receipt})=>receipt),
    configuration:{status:'applied',readback},execution:{status:'not_requested',execution_id:null},
    output:{status:'not_refreshed',evidence_ref:null,ports:[]},package_saved:false,warnings:[]}},
 };
 const validateJob=new AjvJsonSchemaValidator().getValidator(nodeJobResultSchema);
 const result=validateJob(job);
 assert.equal(result.valid,true,result.errorMessage);

 readback.save_own_configuration=true;
 assert.equal(validateJob(job).valid,false);
});

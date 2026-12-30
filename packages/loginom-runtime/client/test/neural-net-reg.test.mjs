import test from 'node:test';
import assert from 'node:assert/strict';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';

const type='datamining.neural_net_reg';
const workflow={document_id:'doc',workflow_id:'flow'};
const ref=node_id=>({...workflow,node_id});
const request=()=>({
  operation_id:'train1',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
    navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Сервер',label:''}]},
  target:{kind:'new',type,position:{x:96,y:80}},
  inputs:[{source:ref('import'),output:0,input:0}],mode:'manual',
  parameters:{input_field:'X',target_field:'Y',seed:1729},mappings:[],finish:'execute',
  read:{ports:[0],variable_ports:[0],sample_rows:41,require_exact_numbers:true},
  budgets:{configure_ms:1000,execute_ms:1000,total_ms:10000}
});
const admit=r=>validateNodeApplyRequest(r,createCandidateNodeSupport({}).nodeApplyHandlers,{fresh:true});

test('the node tool admits a minimal training request with predictions and the summary',()=>{
  assert.doesNotThrow(()=>admit(request()));
});

test('prediction read uses the completed execution and keeps the observed name, label and row order',async()=>{
  const {readNeuralNetRegPredictions}=await import('../lib/neural-net-reg-output.mjs');
  const execution={execution_id:'execute-holdout'};
  const fields=[
    {name:'RowID',label:'RowID',type:'integer',data_kind:'Непрерывный',usage_type:0},
    {name:'X',label:'X',type:'real',data_kind:'Непрерывный',usage_type:3},
    {name:'Y',label:'Y',type:'real',data_kind:'Непрерывный',usage_type:4},
    {name:'IsTest',label:'IsTest',type:'boolean',data_kind:'Дискретный',usage_type:0}
  ];
  const schema=[
    {name:'Y_predicted',label:'Y|Прогноз',type:'real'},
    ...fields.map(({name,label,type})=>({name,label,type}))
  ];
  const sample=[[6.5,104,1.75,6.5,true],[-0.5,101,-1.75,-0.5,true]];
  const output={port:0,schema:schema.map((field,index)=>({...field,index})),sample,row_count:2,sample_complete:true};
  const channel={async readOutputPort(args) {
    assert.deepEqual(args,{port:0,execution,sampleRows:41,requireExactNumbers:true});
    return {output};
  }};
  const result=await readNeuralNetRegPredictions(channel,request().read,{
    execution,portExecution:execution,receipt_id:'readback'
  },fields);
  assert.equal(result.execution_id,execution.execution_id);
  assert.deepEqual(result.ports[0].sample,sample);
  assert.deepEqual(result.ports[0].schema.map(({name,label,type})=>({name,label,type})),schema);
});

test('existing-model apply accepts the discarded inspection draft and a separate Execute receipt',async()=>{
  const {applyNode}=await import('../lib/node-apply.mjs');
  const r=request(), node=ref('network');
  r.target={kind:'existing',type,ref:node};
  r.mode='apply';
  r.parameters={};
  r.inputs=[];
  r.read={ports:[],sample_rows:0,require_exact_numbers:true};
  const verified=extra=>({verified:true,cleanup_complete:true,effect_possible:false,...extra});
  const drivers={
    verifySource:async()=>verified(),
    prepareTarget:async()=>verified({node}),
    mapPorts:async()=>verified(),
    openWizard:async()=>verified(),
    configureCalculator:async()=>verified({
      configuration:{verified:true,mode:'apply',node_context:node,seed:1729,restarts:10,weight_step:0.005,epochs:0,
        fields:[{name:'X',usage_type:3},{name:'Y',usage_type:4}]},
      validation:{status:'accepted_by_loginom_next'},
    }),
    finish:async()=>verified({mode:'close',settings_applied:false,draft_discarded:true,execution_started:false}),
    finishGraph:async()=>verified({
      mode:'execute',settings_applied:false,execution_started:true,execution_id:'holdout-execution',
      input_source:{node:ref('import'),output:0,input:0},
    }),
    waitExecution:async()=>verified({status:'completed',execution_id:'holdout-execution'}),
    readOutput:async()=>verified({status:'complete',ports:[],evidence_ref:'readback',execution_id:'holdout-execution'}),
  };
  const handlers=createCandidateNodeSupport({}).nodeApplyHandlers;
  const result=await applyNode({request:r,operation:{id:r.operation_id},handlers,drivers,record:async event=>event,now:()=>1});
  assert.equal(result.status,'SUCCEEDED',result.error?.message);
  assert.deepEqual(result.configuration.readback.training,{status:'not_requested'});
  assert.equal(result.configuration.readback.input_source.node.node_id,'import');
  assert.equal(result.configuration.readback.package_persistence_verified,false);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchNodeApi,nodeApiTools} from '../lib/node-api.mjs';
import {applyNode,validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';

const node={document_id:'doc',workflow_id:'wf',node_id:'clope'};
const request={
 operation_id:'clope',contract_revision:'1.0.0',document_id:'doc',
 workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
 target:{kind:'new',type:'datamining.clope',position:{x:320,y:280}},
 inputs:[{source:{...node,node_id:'transactions'},output:0,input:0}],
 mode:'clope',parameters:{transaction_field:'Transaction',item_field:'Item',repulsion:2.6},mappings:[],finish:'execute',
 read:{ports:[0,1],sample_rows:100,require_exact_numbers:true},
 budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000},
};
const existing={kind:'existing',type:'datamining.clope',ref:node};

function submit(args){
 const {nodeApplyHandlers}=createCandidateNodeSupport({});
 return dispatchNodeApi({tools:nodeApiTools,startNodeApply:r=>validateNodeApplyRequest(r,nodeApplyHandlers)},'dock_node_apply',args);
}

test('CLOPE admits training on main input, edits to the same node, and saved apply through dock_node_apply',async()=>{
 for(const repulsion of [1,2.6,4])await submit({...request,parameters:{...request.parameters,repulsion}});
 await submit({...request,target:existing,inputs:[],parameters:{repulsion:2.7}});
 await submit({...request,target:existing,inputs:[],mode:'apply',parameters:{}});
 for(const patch of [
  {parameters:{...request.parameters,repulsion:4.1}},
  {parameters:{...request.parameters,item_field:'Transaction'}},
  {parameters:{...request.parameters,max_clusters:3}},
  {inputs:[{...request.inputs[0],input:1}]},
  {mode:'apply'},
  {read:{...request.read,ports:[2]}},
 ])await assert.rejects(submit({...request,...patch}));
});

test('CLOPE lifecycle accepts a separate Teach receipt for training and a cancelled draft for saved apply',async()=>{
 const source={...node,node_id:'transactions'};
 const verified=value=>({verified:true,cleanup_complete:true,...value});
 const {nodeApplyHandlers:handlers}=createCandidateNodeSupport({});
 const record=async entry=>structuredClone(entry);
 const launch=async(mode,fault)=>{
  const applying=mode==='apply';
  const submitted={...request,target:existing,inputs:[],mode,parameters:{},read:{...request.read,ports:[]}};
  const execution_id='execute-1';
  const training={status:'trained',node,execution_id:fault==='same-execution'?execution_id:'teach-1',source:[{node:source,input:0,output:0}]};
  const drivers={
   verifySource:async()=>verified({}),
   prepareTarget:async()=>verified({node}),
   mapPorts:async()=>verified({}),
   openWizard:async()=>verified({}),
   configureCalculator:async()=>verified({
    configuration:{verified:true,node_context:node,mode,repulsion:2.6,roles:{transaction:8,item:9},
     fields:[{name:'Transaction',usage_type:8},{name:'Item',usage_type:9}]},
    validation:{status:'accepted_by_loginom_next'},
   }),
   finish:async()=>{
    const keepModel=applying&&fault!=='commit-saved-draft';
    return verified({mode:keepModel?'close':'done',settings_applied:!keepModel,draft_discarded:keepModel,execution_started:false});
   },
   finishGraph:async finish=>verified({mode:finish,execution_id,settings_applied:!applying,
    ...(!applying||fault==='unexpected-teach'?{training}:{})}),
   waitExecution:async()=>verified({execution_id,status:'completed'}),
   readOutput:async()=>verified({execution_id,ports:[],status:'complete',evidence_ref:'fixture'}),
  };
  return applyNode({request:submitted,operation:{id:submitted.operation_id},handlers,drivers,record,now:()=>1});
 };
 const trained=await launch('clope');
 assert.equal(trained.status,'SUCCEEDED',JSON.stringify(trained.error));
 assert.equal(trained.configuration.readback.training.execution_id,'teach-1');
 assert.deepEqual(trained.configuration.readback.training.source,[{node:source,input:0,output:0}]);
 assert.equal(trained.configuration.readback.repulsion,2.6);
 const applied=await launch('apply');
 assert.equal(applied.status,'SUCCEEDED',JSON.stringify(applied.error));
 assert.deepEqual(applied.configuration.readback.training,{status:'not_requested'});
 for(const [mode,fault] of [['clope','same-execution'],['apply','commit-saved-draft'],['apply','unexpected-teach']])
  assert.notEqual((await launch(mode,fault)).status,'SUCCEEDED',fault);
});

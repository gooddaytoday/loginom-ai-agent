import test from 'node:test';
import assert from 'node:assert/strict';
import {dispatchNodeApi,nodeApiTools} from '../lib/node-api.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';

const workflow_ref={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',
 navigation_path:[{tid:'scenario',label:'Scenario'}]};
const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
const type='datamining.neural_net_class';
const fields={input_fields:['X','Y'],target_field:'Class'};
const fit={...fields,seed:2026,restarts:1,regularization:0.001,max_epochs:500};
const manual={operation_id:'neural-fit',contract_revision:'1.0.0',document_id:'doc',workflow_ref,
 target:{kind:'new',type},inputs:[{source:ref('source'),input:0,output:0}],mode:'manual',parameters:{neural_net:fit},
 mappings:[],finish:'execute',read:{ports:[0],variable_ports:[0],sample_rows:100,require_exact_numbers:true},
 budgets:{configure_ms:10000,execute_ms:10000,total_ms:60000}};
const apply={...manual,operation_id:'neural-apply',target:{kind:'existing',type,ref:ref('neural')},
 inputs:[],mode:'apply',parameters:{neural_net:fields}};

function runtime(){
 const {nodeApplyHandlers}=createCandidateNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 return {tools:nodeApiTools,startNodeApply:args=>validateNodeApplyRequest(args,nodeApplyHandlers,{fresh:true})};
}

test('the public tool admits explicit NeuralnetClass fit with prediction and Summary outputs',async()=>{
 const result=await dispatchNodeApi(runtime(),'dock_node_apply',manual);
 assert.equal(result.graph.target.type,type);
 assert.ok(result.handler.modes.includes('manual'));
});

test('Apply uses the existing-node execution path with no settings wizard',async()=>{
 await dispatchNodeApi(runtime(),'dock_node_apply',apply);
 await assert.rejects(dispatchNodeApi(runtime(),'dock_node_apply',{...apply,parameters:manual.parameters}),
  /apply accepts only|Invalid/);
 const support=createCandidateNodeSupport({targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});
 const drivers=support.nodeApplyDriverFactory({operation:{parameters:apply}});
 await assert.rejects(async()=>drivers.openWizard(),/cannot open or configure/);
});

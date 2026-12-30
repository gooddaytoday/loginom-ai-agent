import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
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

test('the public tool admits only saved-model field names for Apply',async()=>{
 await dispatchNodeApi(runtime(),'dock_node_apply',apply);
 await assert.rejects(dispatchNodeApi(runtime(),'dock_node_apply',{...apply,parameters:manual.parameters}),
  /apply accepts only|Invalid/);
});

for(const [profile,problem] of [
 ['hidden-layer','a hidden layer'],['normalization','standardization'],['roles','different roles'],['tuning','automatic tuning'],
 ['partition','an 80/20 split'],['zero-seed','a nonfixed seed'],['invalid-seed','an unreadable seed'],
]){
 test('public Apply rejects '+problem+' even when neither output is requested',()=>{
  runApply(profile);
 });
}

test('public Apply leaves a lost cancellation unconfirmed without executing',()=>{
 runApply('unconfirmed-cancel');
});

test('public Apply inspects and discards a supported profile before executing once without Train',()=>{
 runApply('supported');
});

test('public manual sets the nested seed from zero before one explicit Train and Execute',()=>{
 runApply('manual-seed');
});

test('public Apply reads only Summary in native X, Y order for a Y, X request',()=>{
 runApply('summary-only');
});

test('public Apply reads only Summary in native Y, X order when the request already matches',()=>{
 runApply('summary-native-request-order');
});

test('public Apply refuses Summary in request order when the verified input has a different order',()=>{
 runApply('summary-wrong-order');
});

function runApply(profile){
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks',
  fileURLToPath(new URL('./support/neural-net-class-apply.mjs',import.meta.url)),profile],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stderr||String(result.error));
}

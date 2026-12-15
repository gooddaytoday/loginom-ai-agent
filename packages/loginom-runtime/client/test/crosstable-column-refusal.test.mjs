import test from 'node:test';
import assert from 'node:assert/strict';
import {validateCrossTableParameters,resolveCrossTableParameters} from '../lib/crosstable-parameters.mjs';
import {validateReformChanges,resolveReformChanges} from '../lib/reform-parameters.mjs';
import {applyNode} from '../lib/node-apply.mjs';
import {compactNodeResult} from '../lib/user-results.mjs';
import {createStepRetry} from '../lib/step-retry.mjs';

// Live A04 (build 7a5c5ede09): Date/time produced month as a continuous integer.
const field=name=>({kind:'input_field',name});
const parameters={row_keys:[field('category')],column:field('month'),facts:[{field:field('revenue'),functions:['sum']}],category_mode:'sliding'};
const upstream=[['category','string','Дискретный'],['month','integer','Непрерывный'],['revenue','real','Непрерывный']]
 .map(([name,type,data_kind],index)=>({index,name,label:name,type,data_kind}));
const columnRefusal=()=>{
 try{resolveCrossTableParameters(parameters,upstream);}catch(error){return error;}
 assert.fail('A continuous column must stay refused');
};

test('continuous column refusal names the field and a Reform patch the unchanged validators accept',()=>{
 const {message}=columnRefusal();
 assert.match(message,/^CrossTable: column dimensions require supported discrete fields/);
 assert.match(message,/month \(integer, Непрерывный\)/);
 const advised=JSON.parse(message.match(/transform\.reform_columns.*?parameters:(\{"changes":.*?\]\})/)?.[1]??'null');
 assert.equal(validateReformChanges(advised),advised);
 const baseline={verified:true,inventory_complete:true,source_identity_verified:true,fields:upstream.map(f=>({...f,
  record_id:'r'+f.index,field_id:String(f.index),input_field:{name:f.name,type:f.type},usage_type:0,caching_method:0,excluded:false}))};
 const plan=resolveCrossTableParameters(parameters,resolveReformChanges(advised,baseline).fields);
 assert.deepEqual(plan.columns.map(f=>[f.name,f.type,f.data_kind]),[['month','integer','Дискретный']]);
});

// Refusal shape of crosstable-preflight.mjs after its journaled, cancelled upstream check;
// executor.mjs reuses it for a later pre-gesture target refusal with parameters_valid:true.
async function refusedReceipt(error,parameters_valid){
 const request={operation_id:'a04-pivot',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'workflow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;path',label:'Scenario'}]},
  target:{kind:'new',type:'transform.cross_table',label:'Revenue by month'},
  inputs:[{source:{document_id:'doc',workflow_id:'workflow',node_id:'datetime'},output:0,input:0}],
  mode:'pivot',parameters,mappings:[],finish:'execute',read:{ports:[0],sample_rows:100,require_exact_numbers:true},
  budgets:{configure_ms:600000,execute_ms:120000,total_ms:600000}};
 const operation={id:request.operation_id,parameters:request,action:{action_key:'node.apply',revision:'1.0.0'}};
 const result=await applyNode({request,operation,now:()=>1000,record:async event=>structuredClone(event),
  handlers:new Map([['transform.cross_table',{revision:'1',modes:['pivot'],validate:validateCrossTableParameters,configure:()=>assert.fail('No wizard may open')}]]),
  drivers:{verifySource:async()=>({verified:true,cleanup_complete:true,effect_possible:false}),
   activateWorkflow:async()=>({verified:true,cleanup_complete:true,effect_possible:false}),
   prepareTarget:async()=>{
    error.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
     verification:'crosstable_preflight_completed',proof:{verified:true,cleanup_complete:true,settings_changed:false,parameters_valid}};
    throw error;
   }}});
 assert.equal(result.status,'FAILED');assert.equal(result.node,null);
 assert.equal(result.cleanup_complete,true);assert.equal(result.pending_phase,null);
 return {operation_id:request.operation_id,status:result.status,action_key:'node.apply',
  effect_possible:result.effect_possible,cleanup_complete:result.cleanup_complete,error:result.error,output:result};
}
async function refusedApply(error,parameters_valid){
 const {operation_id,...outcome}=await refusedReceipt(error,parameters_valid);
 return compactNodeResult({operation_id,state:'settled',outcome});
}

test('pre-target CrossTable field refusal leads to a corrected NEW request, not inspection',async()=>{
 const reply=await refusedApply(columnRefusal(),false);
 assert.equal(reply.next_step.tool,'dock_node_apply',JSON.stringify(reply.next_step));
 assert.match(reply.next_step.instruction,/No CrossTable node was created/);
 assert.match(reply.next_step.instruction,/NEW operation_id/);
 assert.match(reply.error.message,/month \(integer, Непрерывный\)/);
});

test('a passed field check followed by another target refusal keeps its own guidance',async()=>{
 const reply=await refusedApply(Error('Graph changed before the CrossTable target gesture'),true);
 assert.doesNotMatch(reply.next_step?.instruction??'',/upstream field check/);
});

// D19 (Beta A04 ses_d84e07): the Desktop write gate settles this node write only from a step the runtime releases;
// a check_required step left it unknown and refused the very Reform request this refusal names.
async function stepAfter(error,parameters_valid){
 const receipt=await refusedReceipt(error,parameters_valid),id=receipt.operation_id;
 const scope={document_id:'doc',workflow_ref:{workflow_id:'workflow'}};let settled;
 const retry=createStepRetry({workspace:()=>scope,observe:async()=>null,receipt:value=>value===id?settled:undefined,rebound:()=>null,
  checkContinuation:async()=>null,settleUnapplied:async()=>false,unsettled:()=>false,busy:()=>false,confirmedSave:()=>null,
  label:(_name,args)=>args.operation_id});
 const {step}=retry.admit('dock_node_apply',{operation_id:id});
 settled=receipt;
 const reply=await retry.finish('dock_node_apply',{operation_id:id},{structuredContent:receipt},step,new AbortController().signal);
 return reply._meta.loginomFields.step;
}

test('the field-check refusal releases its step for the corrected NEW request it names',async()=>{
 assert.deepEqual(await stepAfter(columnRefusal(),false),
  {outcome:'released',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null});
});

// D19b: the later target refusal also created no node, so it names the corrected request and releases its step too.
test('a later target refusal names its corrected NEW request and releases its step',async()=>{
 const reply=await refusedApply(Error('Graph changed before the CrossTable target gesture'),true);
 assert.equal(reply.next_step?.tool,'dock_node_apply',JSON.stringify(reply));
 assert.match(reply.next_step.instruction,/^No node was created: the request was refused before any target gesture/);
 assert.deepEqual(await stepAfter(Error('Graph changed before the CrossTable target gesture'),true),
  {outcome:'released',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null});
});

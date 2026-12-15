import test from 'node:test';
import assert from 'node:assert/strict';
import {applyNode} from '../lib/node-apply.mjs';
import {createStepRetry} from '../lib/step-retry.mjs';
import {javascriptSourceSettingsDigest} from '../lib/javascript-source-admission.mjs';

// D19b: these read-only checks refuse before the target gesture with confirmed cleanup and no node, but node.apply named
// no request. step-retry left the step check_required, so the Desktop write gate kept the write unknown and refused every
// next write to the package (LOGINOM_CALL_UNCERTAIN), as in D19.
const workflow_ref={workflow_id:'workflow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;path',label:'Scenario'}]};
const source={document_id:'doc',workflow_id:'workflow',node_id:'source'};
const cases=[
 ['missing_values_preflight_completed','Missing values: field revenue cannot use mode mean',
  {kind:'new',type:'preprocessing.data_recovery',label:'Recovered'},[{source,output:0,input:0}],[],/^No node was created/],
 ['reform_mapped_preflight_completed','Unknown reform input field: month',
  {kind:'existing',type:'transform.reform_columns',ref:{document_id:'doc',workflow_id:'workflow',node_id:'reform'}},[],
  [{direction:'input',port:0,fields:[]}],/^The existing node's settings were not changed/],
];

// The JavaScript existing-target check reads the saved source and settings, discards that read and refuses the mode.
const javascript={kind:'existing',type:'programming.javascript',ref:{document_id:'doc',workflow_id:'workflow',node_id:'script'}};
const javascriptProof=request=>({node:javascript.ref,owner:{...javascript.ref,operation_id:request.operation_id,ui_epoch:1},
 admission_id:'00000000-0000-4000-8000-000000000000',observed_schema_mode:'code',requested_schema_mode:'declared',unconfigured:false,
 reason:'configured_schema_preserved',source_identity:{source_sha256:'a'.repeat(64),source_utf8_bytes:0,source_lf_lines:1},
 settings:{generation:true,grids:[]},settings_sha256:javascriptSourceSettingsDigest({generation:true,grids:[]}),
 source_read_discard_verified:true,settings_unchanged:true,editor_mutation_started:false,explicit_execute_requested:false});
cases.push(['javascript_existing_schema_mode_refused','JavaScript existing lifecycle preserves observed schema and inputs',
 javascript,[],[],/^The existing node's settings were not changed/]);

async function refused(verification,message,target,inputs,mappings){
 const script=verification==='javascript_existing_schema_mode_refused';
 const request={operation_id:'refused',contract_revision:'1.0.0',document_id:'doc',workflow_ref,target,inputs,mode:script?'script':'checked',
  parameters:script?{schema_mode:'declared'}:{},mappings,finish:'execute',read:{ports:[0],sample_rows:10,require_exact_numbers:true},
  budgets:{configure_ms:600000,execute_ms:120000,total_ms:600000}};
 const operation={id:request.operation_id,parameters:request,action:{action_key:'node.apply',revision:'1.0.0'}};
 const result=await applyNode({request,operation,now:()=>1000,record:async event=>structuredClone(event),
  handlers:new Map([[target.type,{revision:'1',modes:[request.mode],validate:()=>{},configure:()=>assert.fail('No wizard may open')}]]),
  drivers:{verifySource:async()=>({verified:true,cleanup_complete:true,effect_possible:false}),
   activateWorkflow:async()=>({verified:true,cleanup_complete:true,effect_possible:false}),
   prepareTarget:async()=>{
    throw Object.assign(Error(message),{nodePhaseRefusal:{phase:'target',status:'FAILED',effect_possible:true,
     cleanup_complete:true,settings_unchanged:true,verification,...(script?{proof:javascriptProof(request)}:{})}});
   }}});
 assert.equal(result.status,'FAILED');assert.equal(result.node,null);
 assert.equal(result.cleanup_complete,true);assert.equal(result.pending_phase,null);
 return {request,receipt:{operation_id:request.operation_id,status:result.status,action_key:'node.apply',
  effect_possible:result.effect_possible,cleanup_complete:result.cleanup_complete,error:result.error,output:result}};
}

async function stepAfter(receipt){
 const id=receipt.operation_id;let settled;
 const retry=createStepRetry({workspace:()=>({document_id:'doc',workflow_ref:{workflow_id:'workflow'}}),observe:async()=>null,
  receipt:value=>value===id?settled:undefined,rebound:()=>null,checkContinuation:async()=>null,settleUnapplied:async()=>false,
  unsettled:()=>false,busy:()=>false,confirmedSave:()=>null,label:(_name,args)=>args.operation_id});
 const {step}=retry.admit('dock_node_apply',{operation_id:id});
 settled=receipt;
 const reply=await retry.finish('dock_node_apply',{operation_id:id},{structuredContent:receipt},step,new AbortController().signal);
 return reply._meta.loginomFields.step;
}

for(const [verification,message,target,inputs,mappings,opening] of cases)
 test('refusal '+verification+' names its corrected NEW request and releases its step',async()=>{
  const {request,receipt}=await refused(verification,message,target,inputs,mappings);
  const next=receipt.output.next_step;
  assert.equal(next?.tool,'dock_node_apply',JSON.stringify(receipt.output));
  assert.equal(next.original_operation_id,request.operation_id);
  assert.match(next.instruction,opening);
  assert.match(next.instruction,/NEW operation_id/);
  assert.ok(next.instruction.endsWith('target:'+JSON.stringify(target)+'.'),next.instruction);
  assert.deepEqual(await stepAfter(receipt),{outcome:'released',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null});
 });

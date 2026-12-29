import test from 'node:test';
import assert from 'node:assert/strict';
import {createActionRuntime} from '../lib/executor.mjs';
import {releaseNodeTarget} from '../lib/node-target.mjs';
import {createNodeTargetBrowserAdapter} from '../lib/node-target-browser.mjs';
import {settleImportMappingRead} from '../lib/node-pending-release.mjs';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';

const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const node={document_id:'doc',workflow_id:'wf',node_id:'created'};
function fixture(phase='target',type='imports.text'){
  const events=[],calls=[],graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,dom_epoch:1,nodes:[],links:[],foreign_links:[]};
  const state={blocked:false,fail:true,graph};
  const ok=()=>({verified:true,cleanup_complete:true,effect_possible:false});
  const adapter={
    observe:async()=>{if(state.blocked)throw Error('Graph is blocked');return structuredClone(graph);},
    verifyWorkflow:async()=>({...ok(),status:'SUCCEEDED',document_id:'doc',workflow_ref:workflow}),
    readWorkflowReceipt:async()=>({output:{state:'completed',receipt:{...ok(),status:'SUCCEEDED',document_id:'doc',workflow_ref:workflow}}}),
    activateWorkflow:async()=>{if(phase==='workflow')throw Error('Injected workflow failure');return ok();},
    preflight:async()=>{},positionMatches:(n,p)=>JSON.stringify(n.position)===JSON.stringify(p),
    mutate:async effect=>{calls.push(effect.kind);if(effect.kind==='create')graph.nodes.push({ref:node,type,label:'Target',position:effect.parameters.position,inputs:[],outputs:[0],locked:false});return {status:'SUCCEEDED',cleanup_complete:true};},
    reconcile:async()=>({verified:true,cleanup_complete:true})};
  const request={operation_id:'apply',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
    target:{kind:'new',type,label:'Target',position:{x:320,y:280}},inputs:[],mode:'test',parameters:{},mappings:[],finish:'execute',
    read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},browserRecovery:true,
    execute:async code=>{if(state.receiptResult&&code.includes('receipt_read'))return {status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',
      operation_id:'apply',phase:'observed',effect_possible:false,output:state.receiptResult,error:null,trace:[]};throw Error('Unexpected browser transport');},nodeTargetAdapterFactory:()=>adapter,
    nodeApplyHandlers:new Map([[type,{revision:'1',modes:['test'],validate:()=>{},configure:async()=>ok()}]]),
    nodeApplyDriverFactory:({operation})=>{state.operation=operation;return {
      ...(type==='programming.javascript'?{releasePendingPhases:['input_mapping','open','configure'],
        releasePending:async()=>{throw Error('Early target must use its graph release verifier');}}:{}),
      verifySource:async()=>{if(phase==='source')throw Error('Injected source failure');return ok();},
      ...(['target_before_create','target_source_child','target_release_hook','target_import_read'].includes(phase)?{beforeTarget:async()=>{
        if(phase==='target_release_hook'){operation.nodeEffectPossible=true;operation.cleanupConfirmed=false;}
        if(phase==='target_import_read'){
          operation.preTargetGraph=structuredClone(graph);
          operation.nodeEffectPossible=true;operation.cleanupConfirmed=false;
          operation.lastReceipt={id:'apply:n1',operation_id:'apply:n1',action_key:'node.variables.variable_mapping_read.internal',signature:'signature'};
        }
        if(phase==='target_source_child'){
          state.preflightCalls=(state.preflightCalls??0)+1;
          assert.ok(state.anyTarget||events.find(e=>e.phase==='node_target_checkpoint'&&e.target_state.last_graph));
          if(state.preflightChanged)operation.nodeApply.target_preflight_effect_possible=true;
          if(state.sourcesRun)operation.sourcesRun=state.sourcesRun;
          operation.nodeEffectPossible=true;operation.cleanupConfirmed=false;
          operation.lastReceipt={id:'apply:n1',operation_id:'apply:n1',action_key:state.stepKey??'ui.act',signature:'signature'};
          if(state.preflightSuccess)return ok();
        }
        throw Error('Injected preflight failure before creation');
      }}:{}),
      ...(phase==='target_release_hook'?{releaseBeforeTarget:async({deadline})=>{
        state.releaseCalls=(state.releaseCalls??0)+1;assert.ok(deadline>Date.now());
        if(!state.allowChildRelease)throw Error('child still unsettled');
        operation.preTargetGraph=structuredClone(graph);operation.cleanupConfirmed=true;
      }}:{}),
      ...(phase==='target_import_read'?{settleBeforeTarget:(receipt,ctx)=>state.settleImportRead?.(receipt,ctx)??settleImportMappingRead({operation,receipt,channel:{
        async releaseImportMappingRead(opening){
          state.mappingReadReleases=(state.mappingReadReleases??0)+1;
          if(state.blocked)throw Error('Wizard is still open');
          return {verified:true,cleanup_complete:true,opening_operation_id:opening.opening_operation_id,port_guid:opening.port_guid};
        },
      }})}:{}),
      openWizard:async()=>{throw Error('No wizard should open');},mapPorts:async()=>ok(),verifyContinuation:async()=>true,
      finish:async()=>ok(),waitExecution:async()=>ok(),readOutput:async()=>ok()};},
    onRecord:async event=>{
      events.push(structuredClone(event));
      if(state.failPreflightAck&&event.phase==='node_target_checkpoint'&&event.target_state.last_graph&&!event.target_state.baseline)
        throw Error('Injected source checkpoint acknowledgement failure');
      if(state.fail&&phase==='target'&&event.phase==='node_phase_completed'&&event.receipt?.phase==='target')throw Error('Injected target acknowledgement failure');
      if(phase==='target_pending'&&event.phase==='node_target_checkpoint'&&event.target_state.pending)throw Error('Injected graph checkpoint failure');
      if(state.failReleaseAck&&event.phase==='node_operation_released')throw Error('Injected release acknowledgement failure');
      return event;
    }});
  return {runtime,state,request,adapter,events,calls};
}
async function stop(f){
  f.runtime.startNodeApply(f.request);
  const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  assert.ok(['AMBIGUOUS','NOT_APPLIED'].includes(job.outcome?.status),JSON.stringify(job));
  assert.ok(job.outcome.output.pending_phase);
  return job;
}
const release=f=>f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release'});

test('#1247 a wrong palette drop stays pending through inspect and abandon without another drag',async()=>{
  const f=fixture('target','integration.rest_request'),actual='bg-vendor-icon-jointree';
  const receipt={status:'AMBIGUOUS',cleanup_complete:true,effect_possible:true,
    error:'Created node type mismatch: expected integration.rest_request, observed '+actual,
    create_mismatch:{expected:f.request.target.type,actual}};
  const mutate=f.adapter.mutate;
  f.adapter.mutate=async effect=>{
    await mutate(effect);
    f.state.graph.nodes[0].type=actual;
    return receipt;
  };
  f.adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:true,receipt});
  const job=await stop(f);
  assert.ok(job.outcome.output.error.message.includes(receipt.error));
  // A subsequent edit to the graph cannot turn this drag into a verified creation.
  f.state.graph.nodes[0].type=f.request.target.type;
  await f.runtime.inspect({operationId:'apply'});
  const result=await release(f);
  assert.equal(result.error.code,'NODE_RELEASE_REFUSED');
  assert.ok(result.error.message.includes(receipt.error));
  assert.equal(f.state.operation.targetPhase.targetId,null);
  assert.ok(f.state.operation.targetPhase.pending);
  assert.deepEqual(f.calls,['create']);
});

for(const fault of ['running','unknown','cleanup','missing','identity','completed'])
test('handoff reads the original target ledger without a parent receipt: '+fault,async()=>{
  const f=fixture('target_pending');await stop(f);
  assert.equal(f.state.operation.lastReceipt,undefined);assert.equal(f.state.operation.nodeApply.node,null);
  const effect=f.state.operation.targetPhase.pending,key='node-target:doc/'+effect.id;
  const ledger=new Map(),page={[Symbol.for('loginom-dock.operation-receipts.v1')]:ledger},timeouts=[];let reads=0;
  if(fault!=='missing')ledger.set(key,JSON.stringify({state:['running','unknown'].includes(fault)?fault:'completed',
    signature:fault==='identity'?'foreign':createHash('sha256').update(JSON.stringify({...effect,receipt:undefined})).digest('hex'),
    outcome:{status:'SUCCEEDED',cleanup_complete:fault!=='cleanup'}}));
  const adapter=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',execute:async(code,options)=>{
    if(code.includes('"receipt_read":true')){reads++;timeouts.push(options.timeout);assert.ok(options.timeout>0);
      return runInNewContext('('+code+')(page)',{page});}
    assert.match(code,/async function readGraph/);return structuredClone(f.state.graph);
  }});
  await adapter.observe(f.request,Date.now()+10000);f.adapter.reconcile=adapter.reconcile;
  if(fault==='completed')f.state.blocked=true;
  assert.equal((await release(f)).error.code,'NODE_RELEASE_REFUSED');
  const basis=f.runtime.browserRecoveryBasis('apply');assert.equal(basis.reason,'NODE_RELEASE_REFUSED');
  const before=reads,handoff=await f.runtime.browserRecoveryHandoff('apply');
  assert.equal(handoff.stopped,fault==='completed');assert.equal(reads,before+1);assert.ok(timeouts.at(-1)<=10000);
  if(fault==='completed'){
    f.state.blocked=false;
    const result=await f.runtime.verifyBrowserRecovery({operationId:'apply',step:basis.step,attested:{}});
    assert.equal(result.status,'continuable',JSON.stringify(result));assert.equal(result.original_operation.status,'FAILED');
    f.runtime.assertPreparationAllowed();
  }else{
    assert.throws(()=>f.runtime.assertPreparationAllowed());
    assert.ok(f.state.operation.targetPhase.pending);assert.equal(f.state.operation.nodeApply.pending.phase,'target');
    await assert.rejects(f.runtime.verifyBrowserRecovery({operationId:'apply',step:basis.step,attested:{}}),/lease/);
  }
  assert.deepEqual(f.calls,['create']);
});

for(const fault of [null,'changed graph','unknown receipt','effect possible'])
test('public target release after a lost create reply: '+(fault??'proved refusal'),async()=>{
  const f=fixture('target','transform.group_data');
  const page={};
  const browser=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',execute:async code=>{
    if(code.includes('"receipt_read":true'))return runInNewContext('('+code+')(page)',{page});
    return structuredClone(f.state.graph);
  }});
  await browser.observe(f.request,Date.now()+10000);
  f.adapter.mutate=async effect=>{
    f.calls.push(effect.kind);
    page[Symbol.for('loginom-dock.operation-receipts.v1')]=new Map([['node-target:doc/'+effect.id,JSON.stringify({
      state:fault==='unknown receipt'?'unknown':'completed',
      signature:createHash('sha256').update(JSON.stringify(effect)).digest('hex'),
      outcome:{status:'NOT_APPLIED',cleanup_complete:true,effect_possible:fault==='effect possible',
        error:'Graph deadline'},
    })]]);
    throw Error('MCP error -32001: Request timed out');
  };
  f.adapter.reconcile=browser.reconcile;
  await stop(f);
  if(fault==='changed graph')f.state.graph.nodes.push({ref:node,type:'imports.text',locked:false});
  const released=await release(f);
  if(fault){
    assert.equal(released.error.code,'NODE_RELEASE_REFUSED');
    assert.equal(f.runtime.hasUnsettledWork(),true);
  }else{
    assert.equal(released.status,'SUCCEEDED',JSON.stringify(released));
    assert.equal(released.output.original_outcome.output.node,null);
    assert.equal(f.runtime.hasUnsettledWork(),false);
    f.runtime.assertPreparationAllowed();
  }
  assert.deepEqual(f.calls,['create']);
});

for(const phase of ['source','workflow','target'])test('release before accepted node: '+phase,async()=>{
  const f=fixture(phase);await stop(f);
  assert.equal(f.state.operation.nodeApply.node,null);
  const result=await release(f);
  assert.equal(result.status,'SUCCEEDED');
  assert.equal(result.output.original_outcome.status,'FAILED');
  const out=result.output.original_outcome.output;
  assert.equal(out.package_saved,false);assert.equal(out.configuration.status,'not_requested');
  assert.deepEqual(out.node,phase==='target'?node:null);
  assert.equal(out.execution.status,'not_requested');
  assert.equal(f.events.at(-2).phase,'operation_abandoned');
  assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
  assert.deepEqual(f.calls,phase==='target'?['create']:[]);
});

for(const type of ['programming.javascript','exports.text'])test('pre-target release does not depend on type-specific driver: '+type,async()=>{
  const f=fixture('source',type);await stop(f);
  assert.equal((await release(f)).status,'SUCCEEDED');
});

test('inspect may reconcile target without losing its release alternative',async()=>{
  const f=fixture();await stop(f);
  const advice=(await f.runtime.inspect({operationId:'apply'})).output;
  assert.ok(advice.recovery_options.includes('abandon_operation'));
  assert.equal((await release(f)).status,'SUCCEEDED');
  assert.deepEqual(f.calls,['create']);
});

for(const change of ['foreign_document','foreign_workflow','locked','changed_graph','missing_node','unknown_receipt'])test('early release preserves guard: '+change,async()=>{
  const f=fixture();await stop(f);
  if(change==='foreign_document')f.state.graph.document_id='other';
  if(change==='foreign_workflow')f.state.graph.workflow_ref={...workflow,workflow_id:'other'};
  if(change==='locked')f.state.graph.nodes[0].locked=true;
  if(change==='changed_graph')f.state.graph.nodes[0].label='Other';
  if(change==='missing_node')f.state.graph.nodes=[];
  if(change==='unknown_receipt')f.state.operation.lastReceipt={id:'unknown'};
  const outcome=await release(f);
  assert.equal(outcome.error.code,'NODE_RELEASE_REFUSED');
  assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|unsettled|uncertain/);
  assert.deepEqual(f.calls,['create']);
});

test('unknown transport never admits early release or browser recovery',async()=>{
  const f=fixture();await stop(f);f.state.operation.transportUncertain=true;
  await assert.rejects(release(f),/unconfirmed|unavailable/);
  assert.throws(()=>f.runtime.browserRecoveryBasis('apply'),/No browser recovery trigger/);
});

for(const type of ['imports.text','exports.text','programming.javascript'])test('refused early release offers only graph-restoring browser recovery, then re-verifies: '+type,async()=>{
  const f=fixture('target',type);await stop(f);f.state.blocked=true;
  const refused=await release(f);
  assert.equal(refused.output.next_step.tool,'dock_browser_recovery');
  const basis=f.runtime.browserRecoveryBasis('apply');
  assert.equal(basis.step.kind,'node_target');
  assert.match(basis.goal.required_result,/Do not create, delete/);
  assert.equal((await f.runtime.browserRecoveryHandoff('apply')).stopped,true);
  const denied=await f.runtime.verifyBrowserRecovery({operationId:'apply',step:basis.step,attested:{}});
  assert.equal(denied.status,'unresolved');assert.equal(denied.uncertain,false);
  f.state.blocked=false;
  const verified=await f.runtime.verifyBrowserRecovery({operationId:'apply',step:basis.step,attested:{}});
  assert.equal(verified.status,'continuable');assert.equal(verified.next_step.tool,'dock_node_apply');
  assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
  assert.deepEqual(f.calls,['create']);
});

test('release acknowledgement failure keeps the operation and gate',async()=>{
  const f=fixture();await stop(f);f.state.failReleaseAck=true;
  assert.equal((await release(f)).status,'AMBIGUOUS');
  assert.equal(f.state.operation.nodeApply.result,undefined);
  assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|unsettled|uncertain/);
});

test('pre-target proof cancellation and absolute release deadline refuse without gestures',async()=>{
  const f=fixture('source');await stop(f);
  const args={operation:f.state.operation,adapter:f.adapter,record:async e=>e,readReceipt:async()=>null,deadline:10,now:()=>10};
  await assert.rejects(releaseNodeTarget(args),/deadline/);
  const controller=new AbortController();controller.abort();
  await assert.rejects(releaseNodeTarget({...args,now:()=>0,signal:controller.signal}),/abort/i);
  assert.deepEqual(f.calls,[]);
});

test('existing target is found by exact ref before any accepted state.node',async()=>{
  const f=fixture('source');
  f.request.target={kind:'existing',type:'imports.text',ref:node};
  f.state.graph.nodes.push({ref:node,type:'imports.text',label:'Target',inputs:[],outputs:[0],position:{x:320,y:280},locked:false});
  await stop(f);
  const result=await release(f);
  assert.deepEqual(result.output.original_outcome.output.node,node);
  assert.match(result.output.original_outcome.output.next_step.instruction,/do not recreate/);
  assert.deepEqual(f.calls,[]);
});

test('unreconciled target receipt cannot be released or repeated',async()=>{
  const f=fixture();await stop(f);
  const t=f.state.operation.targetPhase;
  t.pending={id:'missing-create',kind:'create',parameters:{type:'imports.text'},before:{...structuredClone(f.state.graph),nodes:[]}};
  f.adapter.reconcile=async()=>({verified:false,cleanup_complete:false});
  const result=await release(f);
  assert.equal(result.error.code,'NODE_RELEASE_REFUSED');
  assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|unsettled|uncertain/);
  assert.deepEqual(f.calls,['create']);
});

test('changing the graph during the read-only proof never releases it',async()=>{
  const f=fixture('source');await stop(f);
  let reads=0;
  f.adapter.observe=async()=>({...structuredClone(f.state.graph),dom_epoch:++reads});
  assert.equal((await release(f)).error.code,'NODE_RELEASE_REFUSED');
  assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|unsettled|uncertain/);
  assert.deepEqual(f.calls,[]);
});

test('a hidden preflight child with possible effects cannot be cleared by a quiet graph',async()=>{
  const f=fixture('source');await stop(f);
  f.state.operation.nodeEffectPossible=true;f.state.operation.cleanupConfirmed=false;
  assert.equal((await release(f)).error.code,'NODE_RELEASE_REFUSED');
  assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|unsettled|uncertain/);
  assert.deepEqual(f.calls,[]);
});

function stoppedCrossTablePreflight(type='transform.cross_table'){
 const f=fixture('target_source_child',type);
 for(let i=0;i<5;i++)f.state.graph.nodes.push({ref:{...node,node_id:'retained-'+i},type:i===0?'imports.text':i<3?'transform.group_data':'transform.sorting',
  label:'Retained '+i,position:{x:100+i*100,y:100},inputs:i?[0]:[],outputs:[0],locked:false});
 for(const [source,target] of [[0,1],[0,2],[1,3],[2,4]])f.state.graph.links.push({source:'retained-'+source,output:0,target:'retained-'+target,input:0});
 f.state.receiptResult={state:'completed',receipt:{status:'AMBIGUOUS',action_key:'ui.act',action_revision:'1',operation_id:'apply:n1',
  phase:'observing',effect_possible:true,output:{},error:{code:'WIZARD_CONTEXT_CHANGED',message:'Original wizard context changed'},trace:[],cleanup_complete:true}};
 return f;
}
for(const type of ['transform.cross_table','transform.calculator','preprocessing.data_recovery'])
for(const browser of [false,true])test(type+' source child failure releases the checkpointed original graph, browser='+browser,async()=>{
 const f=stoppedCrossTablePreflight(type);await stop(f);
 assert.equal(f.state.operation.nodeApply.pending.phase,'target');assert.equal(f.state.operation.targetPhase.baseline,null);
 assert.equal(f.state.operation.targetPhase.last_graph.nodes.length,5);assert.equal(f.state.preflightCalls,1);
 assert.deepEqual(f.state.operation.targetPhase.last_graph.links,f.state.graph.links);assert.equal(f.state.graph.links.length,4);
 await f.runtime.inspect({operationId:'apply'});
 assert.equal(f.state.operation.nodeApply.pending.phase,'target');
 if(browser){
  f.state.blocked=true;assert.equal((await release(f)).error.code,'NODE_RELEASE_REFUSED');
  const basis=f.runtime.browserRecoveryBasis('apply');assert.equal(basis.step.kind,'node_target');
  assert.equal((await f.runtime.browserRecoveryHandoff('apply')).stopped,true);f.state.blocked=false;
  const result=await f.runtime.verifyBrowserRecovery({operationId:'apply',step:basis.step,attested:{actions_performed:['observed quiet original graph']}});
  assert.equal(result.status,'continuable',JSON.stringify(result));assert.equal(result.original_operation.status,'FAILED');
  assert.equal(f.state.operation.nodeApply.result.node,null);
 }else{
  const result=await release(f);assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const original=result.output.original_outcome.output;
  assert.equal(original.node,null);assert.equal(original.package_saved,false);
  assert.equal(original.execution.status,'not_requested');assert.equal(original.configuration.status,'not_requested');
  assert.match(original.next_step.instruction,/did not create/);assert.match(original.next_step.instruction,/Source\/preflight effects are not undone/);
 }
 f.runtime.assertPreparationAllowed();assert.equal(f.runtime.hasUnsettledWork(),false);
 assert.equal(f.state.preflightCalls,1);assert.deepEqual(f.calls,[]);
});
for(const type of ['transform.cross_table','transform.calculator','preprocessing.data_recovery'])
for(const fault of ['changed_graph','extra_node','receipt_pending','receipt_cleanup','transport','release_ack'])
 test('checkpointed '+type+' source child still refuses '+fault,async()=>{
 const f=stoppedCrossTablePreflight(type);await stop(f);
 if(fault==='changed_graph')f.state.graph.nodes[0].label='Changed';
 if(fault==='extra_node')f.state.graph.nodes.push({...structuredClone(f.state.graph.nodes[0]),ref:{...node,node_id:'unexpected'}});
 if(fault==='receipt_pending')f.state.receiptResult.state='pending';
 if(fault==='receipt_cleanup')f.state.receiptResult.receipt.cleanup_complete=false;
 if(fault==='transport')f.state.operation.transportUncertain=true;
 if(fault==='release_ack')f.state.failReleaseAck=true;
 if(fault==='transport')await assert.rejects(release(f),/unconfirmed/);
 else assert.equal((await release(f)).error.code,'NODE_RELEASE_REFUSED');
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|unsettled|uncertain/);
 assert.deepEqual(f.calls,[]);assert.equal(f.state.preflightCalls,1);
});

for(const type of ['transform.cross_table','transform.calculator','preprocessing.data_recovery'])
test(type+' unfinished checkpointed preflight cannot resume its source gestures',async()=>{
 const f=stoppedCrossTablePreflight(type);await stop(f);
 await f.runtime.startNodeApply(f.request,{resume:true});
 const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(job.outcome.status,'AMBIGUOUS');assert.equal(f.state.operation.nodeApply.pending.phase,'target');
 assert.equal(f.state.preflightCalls,1);assert.deepEqual(f.calls,[]);
});

for(const type of ['transform.cross_table','transform.calculator','preprocessing.data_recovery'])
test(type+' source preflight checkpoint ACK failure prevents all child and target gestures',async()=>{
 const f=stoppedCrossTablePreflight(type);f.state.failPreflightAck=true;await stop(f);
 assert.equal(f.state.preflightCalls,undefined);assert.deepEqual(f.calls,[]);assert.equal(f.state.graph.nodes.length,5);
});

for(const type of ['transform.cross_table','transform.calculator','preprocessing.data_recovery'])
test(type+' successful checkpointed preflight still prepares its one new target',async()=>{
 const f=stoppedCrossTablePreflight(type);f.state.preflightSuccess=true;await stop(f);
 assert.equal(f.state.preflightCalls,1);assert.deepEqual(f.calls,['create']);
 assert.equal(f.state.graph.nodes.length,6);assert.equal(f.state.operation.targetPhase.completed,true);
 assert.equal(f.state.operation.nodeApply.node.node_id,'created');
});

test('early existing-output read retains the public read continuation',async()=>{
  const f=fixture('source');
  f.request.target={kind:'existing',type:'imports.text',ref:node};
  f.request.mode='read_existing_output';f.request.read.ports=[0];
  f.request.parameters={source_operation_id:'source-op',schemas:[{port:0,schema:[{index:0,name:'Id',label:'Id',type:'integer',data_kind:'Непрерывный'}]}]};
  f.state.graph.nodes.push({ref:node,type:'imports.text',label:'Target',inputs:[],outputs:[0],position:{x:320,y:280},locked:false});
  await stop(f);
  const result=await release(f);
  assert.equal(result.output.original_outcome.output.next_step.tool,'dock_node_read');
  assert.match(result.output.original_outcome.output.next_step.instruction,/source-op/);
  assert.deepEqual(f.calls,[]);
});

test('a check that failed before any gesture ends at once as not applied, without inventing a target ref',async()=>{
  const f=fixture('target_before_create');f.runtime.startNodeApply(f.request);
  const {outcome}=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  assert.deepEqual([outcome.status,outcome.effect_possible,outcome.cleanup_complete],['NOT_APPLIED',false,true],outcome.error.message);
  assert.equal(outcome.output.node,null);assert.equal(outcome.output.pending_phase,null);assert.equal(f.state.operation.targetPhase,undefined);
  assert.match(outcome.output.next_step?.instruction??outcome.error.message,/NEW operation_id/);
  assert.equal(f.runtime.hasUnsettledWork(),false);assert.deepEqual(f.calls,[]);
});
test('the same check keeps its phase when the scheme is not quiet, and is released later without a target ref',async()=>{
  const f=fixture('target_before_create'),observe=f.adapter.observe;let quiet=false;
  f.adapter.observe=async(...args)=>({...await observe(...args),interaction_ready:quiet});
  await stop(f);assert.equal(f.state.operation.nodeApply.pending.phase,'target');quiet=true;
  const result=await release(f);
  assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.original_outcome.output.node,null);
  assert.match(result.output.original_outcome.output.next_step.instruction,/did not create/);
  assert.deepEqual(f.calls,[]);
});

for(const fault of ['none','wizard','running','foreign-owner','changed-graph'])test('existing Import mapping read releases only with its child receipt and original graph: '+fault,async()=>{
  const f=fixture('target_import_read');
  f.request.target={kind:'existing',type:'imports.text',ref:node};
  f.state.graph.nodes.push({ref:node,type:'imports.text',label:'Target',inputs:[],outputs:[0],position:{x:320,y:280},locked:false});
  const job=await stop(f);
  assert.equal(job.outcome.status,'AMBIGUOUS');
  assert.equal(job.outcome.output.pending_phase,'target');
  f.state.receiptResult={state:fault==='running'?'running':'completed',receipt:{action_key:'node.variables.variable_mapping_read.internal',
    operation_id:'apply:n1',action_revision:'1',status:'AMBIGUOUS',phase:'variable_mapping_read',effect_possible:true,cleanup_complete:false,
    trace:[],error:{code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message:'Opened port wizard owner differs'},output:{verified:false,cleanup_complete:false,
      read_opening:{node:fault==='foreign-owner'?{...node,node_id:'foreign'}:node,opening_operation_id:'apply:n1:port',port_guid:'import-input'}}}};
  if(fault==='wizard')f.state.blocked=true;
  if(fault==='changed-graph')f.state.graph.nodes[0].label='Changed';
  const result=await release(f);
  if(fault==='none'){
    assert.equal(result.status,'SUCCEEDED',result.error?.message);
    assert.equal(result.output.original_outcome.status,'FAILED');
    assert.equal(result.output.original_outcome.effect_possible,true);
    assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
  }else{
    assert.equal(result.error.code,'NODE_RELEASE_REFUSED');
    assert.throws(()=>f.runtime.assertPreparationAllowed());
    if(fault==='wizard'){
      assert.equal(result.output.next_step.tool,'dock_browser_recovery');
      const basis=f.runtime.browserRecoveryBasis('apply');
      assert.equal((await f.runtime.browserRecoveryHandoff('apply')).stopped,true);
      f.state.blocked=false;
      const verified=await f.runtime.verifyBrowserRecovery({operationId:'apply',step:basis.step,attested:{}});
      assert.equal(verified.status,'continuable',verified.reason);
      assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
    }
  }
  assert.equal(f.state.mappingReadReleases??0,fault==='wizard'?2:['running','foreign-owner'].includes(fault)?0:1);
  assert.deepEqual(f.calls,[]);
});

for(const fault of ['none','foreign-source','foreign-port'])test('existing Import source refusal uses the original completed preview even after the parent stops: '+fault,async()=>{
  const f=fixture('target_import_read'),source={...node,node_id:'variables'};
  f.request.target={kind:'existing',type:'imports.text',ref:node};
  f.state.graph.nodes.push(...[[node,'imports.text'],[source,'variables.user']].map(([ref,type])=>({ref,type,label:type,inputs:[],outputs:[0],position:{x:320,y:280},locked:false})));
  await stop(f);
  const operation=f.state.operation;
  const key='node.variables.user_runtime_read.internal',reference={id:'apply:n1',operation_id:'apply:n1',action_key:key,signature:'original'};
  operation.lastReceipt=reference;
  operation.preTargetImportRead={reference,node:source,port_guid:'vars-out',verb:'user_runtime_read'};
  const {settleImportBindingBeforeTarget}=await import('../lib/import-bindings.mjs');
  f.state.settleImportRead=(receipt,ctx)=>settleImportBindingBeforeTarget({operation},ctx,{},receipt);
  f.state.receiptResult={state:'completed',receipt:{action_key:key,action_revision:'1',operation_id:reference.id,status:'SUCCEEDED',
    phase:'user_runtime_read',effect_possible:true,cleanup_complete:true,error:null,trace:[],output:{
      verified:true,cleanup_complete:true,independent_readback:true,source_active:true,
      node_context:{...source,verified:true,surface:'graph',locked:false,...(fault==='foreign-source'?{node_id:'foreign'}:{})},
      output:{kind:'variables',port:4,port_guid:fault==='foreign-port'?'foreign':'vars-out'}}}};
  assert.equal(operation.cleanupConfirmed,false);
  const result=await release(f);
  if(fault==='none'){
    assert.equal(result.status,'SUCCEEDED',result.error?.message);
    assert.equal(result.output.original_outcome.effect_possible,true);
    assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
  }else{
    assert.equal(result.error.code,'NODE_RELEASE_REFUSED');
    assert.throws(()=>f.runtime.assertPreparationAllowed());
  }
  assert.deepEqual(f.calls,[]);
});

// Every type checks its inputs through the same place. A step that looks and was refused before the act ends the request; a step
// whose effect is not on the scheme, an unknown one, and one after a recorded change of a node stay for the release.
for(const kind of ['new','existing'])for(const [type,key,status,ends] of [['transform.join_data','node.input_port.open.internal','NOT_APPLIED',true],
 ['transform.union_data','node.input_port.open.internal','NOT_APPLIED',true],['transform.enrich_data','ui.act','NOT_APPLIED',true],['transform.group_data','ui.act','NOT_APPLIED',true],
 ['transform.group_data','ui.act','SUCCEEDED',true],['transform.group_data','ui.act','menu opened',false],
 ['transform.join_data','ui.act','AMBIGUOUS',false],['transform.join_data','ui.act','changed',false],['imports.database','node.database.reference.internal','NOT_APPLIED',false]])
test('a check of the inputs stopped by a step refused before the act, or before its next step: '+[kind,type,key,status].join(' '),async()=>{
  const f=fixture('target_source_child',type),known=['SUCCEEDED','menu opened'].includes(status),refused=status!=='AMBIGUOUS'&&!known;
  if(kind==='existing'){
    f.request.target={kind,type,ref:node};
    f.state.graph.nodes.push({ref:node,type,label:'Target',inputs:[0],outputs:[0],position:{x:320,y:280},locked:false});
  }
  f.state.anyTarget=true;f.state.stepKey=key;f.state.preflightChanged=status==='changed';
  f.state.receiptResult={state:'completed',receipt:{status:refused?'NOT_APPLIED':known?'SUCCEEDED':status,action_key:key,action_revision:'1',operation_id:'apply:n1',phase:'preconditions',
    effect_possible:!refused,output:{},error:known?null:{code:'UI_REFERENCE_OBSCURED',message:'covered'},
    trace:known?[{event:'ui_gesture_applied',verb:status==='SUCCEEDED'?'click':'right_click'}]:[],cleanup_complete:true}};
  f.runtime.startNodeApply(f.request);
  const {outcome}=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  assert.deepEqual([outcome.status,outcome.cleanup_complete],ends?['NOT_APPLIED',true]:['AMBIGUOUS',false],JSON.stringify(outcome.error));
  assert.equal(f.runtime.hasUnsettledWork(),!ends);assert.deepEqual(f.calls,[]);
});

test('an edit not applied after its source had run names that run instead of saying that nothing happened',async()=>{
  const f=fixture('target_source_child','transform.group_data');f.state.anyTarget=true;f.state.sourcesRun=['Порядок'];
  f.state.receiptResult={state:'completed',receipt:{status:'SUCCEEDED',action_key:'ui.act',action_revision:'1',operation_id:'apply:n1',phase:'completed',
    effect_possible:true,output:{},error:null,trace:[{event:'ui_gesture_applied',verb:'click'}],cleanup_complete:true}};
  f.runtime.startNodeApply(f.request);
  const {outcome}=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  assert.equal(outcome.status,'NOT_APPLIED');assert.match(outcome.error.message,/source node «Порядок» was run for this check and stays calculated.*Nothing was created or changed beside that/);
});

test('completed parent callback without cleanup admits handoff but retains strict early release',async()=>{
  const f=fixture();await stop(f);
  f.state.operation.lastReceipt={id:'original',operation_id:'original',action_key:'ui.act',signature:'signature'};
  f.state.receiptResult={state:'completed',receipt:{status:'SUCCEEDED',action_key:'ui.act',action_revision:'1',operation_id:'original',
    phase:'verified',effect_possible:true,output:{},error:null,trace:[],cleanup_complete:false}};
  assert.equal((await release(f)).error.code,'NODE_RELEASE_REFUSED');
  const basis=f.runtime.browserRecoveryBasis('apply'),handoff=await f.runtime.browserRecoveryHandoff('apply');
  assert.equal(handoff.stopped,true);assert.equal(handoff.proof.cleanup_complete,false);
  assert.equal((await f.runtime.verifyBrowserRecovery({operationId:'apply',step:basis.step,attested:{}})).status,'unresolved');
  assert.throws(()=>f.runtime.assertPreparationAllowed(),/Browser recovery holds the page/);
});

test('expired proof read cannot issue a second observation or release the gate',async()=>{
  const f=fixture('source');await stop(f);
  let clock=0,reads=0;
  f.adapter.observe=async()=>{reads++;clock=10;return structuredClone(f.state.graph);};
  await assert.rejects(releaseNodeTarget({operation:f.state.operation,adapter:f.adapter,record:async e=>e,
    readReceipt:async()=>null,deadline:10,now:()=>clock}),/deadline/);
  assert.equal(reads,1);assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|unsettled|uncertain/);
});

for(const route of ['release','finish','handoff'])for(const fault of ['running','unknown','missing','cleanup','foreign','unverified','no_reader'])
test('workflow receipt guard '+route+' / '+fault,async()=>{
  const f=fixture('workflow');await stop(f);let reads=0;
  f.state.blocked=true;await release(f);const basis=f.runtime.browserRecoveryBasis('apply');
  if(route==='finish')assert.equal((await f.runtime.browserRecoveryHandoff('apply')).stopped,true);
  f.state.blocked=false;
  f.adapter.readWorkflowReceipt=async(value,ctx)=>{reads++;assert.deepEqual(value,{document_id:'doc',workflow_ref:workflow});
    assert.equal(ctx.receipt_id,'apply:workflow');return {output:{state:['running','unknown','missing'].includes(fault)?fault:'completed',
      receipt:{status:'SUCCEEDED',verified:fault!=='unverified',cleanup_complete:fault!=='cleanup',document_id:fault==='foreign'?'other':'doc',workflow_ref:workflow}}};};
  if(fault==='no_reader')delete f.adapter.readWorkflowReceipt;
  const result=route==='release'?await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release2'})
    :route==='handoff'?await f.runtime.browserRecoveryHandoff('apply'):await f.runtime.verifyBrowserRecovery({operationId:'apply',step:basis.step,attested:{}});
  if(route==='release')assert.equal(result.error.code,'NODE_RELEASE_REFUSED');
  else if(route==='handoff')assert.equal(result.stopped,false);
  else assert.equal(result.status,'unresolved');
  assert.equal(reads,fault==='no_reader'?0:1);assert.equal(f.state.operation.nodeApply.pending.phase,'workflow');
  assert.throws(()=>f.runtime.assertPreparationAllowed());assert.deepEqual(f.calls,[]);
});

for(const route of ['release','finish'])for(const ready of [false,undefined,null])for(const at of [1,2,'both'])
test('graph interaction guard '+route+' / '+ready+' / read '+at,async()=>{
  const f=fixture('source');await stop(f);let step;
  if(route==='finish'){f.state.blocked=true;await release(f);step=f.runtime.browserRecoveryBasis('apply').step;
    assert.equal((await f.runtime.browserRecoveryHandoff('apply')).stopped,true);f.state.blocked=false;}
  let reads=0;f.adapter.observe=async()=>({...structuredClone(f.state.graph),interaction_ready:++reads===at||at==='both'?ready:true});
  const result=route==='release'?await release(f):await f.runtime.verifyBrowserRecovery({operationId:'apply',step,attested:{}});
  if(route==='release')assert.equal(result.error.code,'NODE_RELEASE_REFUSED');else assert.equal(result.status,'unresolved');
  assert.throws(()=>f.runtime.assertPreparationAllowed());assert.equal(f.state.operation.nodeApply.result,undefined);assert.deepEqual(f.calls,[]);
});

test('early REST child release hook must settle before the parent graph release',async()=>{
 const f=fixture('target_release_hook');await stop(f);
 assert.equal((await release(f)).error.code,'NODE_RELEASE_REFUSED');assert.equal(f.state.releaseCalls,1);
 assert.throws(()=>f.runtime.assertPreparationAllowed());
 f.state.allowChildRelease=true;
 const released=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release2'});
 assert.equal(released.status,'SUCCEEDED',JSON.stringify(released));assert.equal(f.state.releaseCalls,2);
 f.runtime.assertPreparationAllowed();assert.deepEqual(f.calls,[]);
});

for(const confirmed of [true,false])test('D49 pending move release requires native requested position: '+confirmed,async()=>{
 const f=fixture('target_pending','transform.calculator');
 // Reduced J2 graph: the same GUID at (152,1528), requested (180,400).
 f.state.graph.nodes.push({ref:node,type:'transform.calculator',label:'Поля справочника стран',position:{x:152,y:1528},inputs:[0],outputs:[0],locked:false,dom_epoch:468});
 f.request.target={kind:'existing',type:'transform.calculator',ref:node,position:{x:180,y:400}};
 f.adapter.positionMatches=(n,p)=>n.position.x===Math.round(p.x/8)*8&&n.position.y===Math.round(p.y/8)*8;
 f.adapter.mutate=async e=>{
  f.calls.push(e.kind);
  if(confirmed){f.state.graph.nodes[0].position={x:184,y:400};f.state.graph.nodes[0].dom_epoch++;}
  return {status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true};
 };
 await stop(f);
 const result=await release(f);
 if(confirmed){assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());}
 else{assert.equal(result.error.code,'NODE_RELEASE_REFUSED');assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|unsettled|uncertain/);}
 assert.deepEqual(f.calls,['move'],'release never replays a move');
});

// l500b-r5 main-execution-events.jsonl:997-1002: created + renamed
// calculator, connect pending, evaluate threw before hover, release refused.
for(const transport of [false,true])test('LAB-506 mask refusal releases settled partial target; lost transport remains pending: '+transport,async()=>{
 const f=fixture('mask_connect','transform.calculator');
 f.state.graph.nodes.push({ref:{document_id:'doc',workflow_id:'wf',node_id:'source'},type:'imports.text',label:'Source',position:{x:64,y:64},inputs:[],outputs:[0],locked:false});
 f.request.inputs=[{source:f.state.graph.nodes[0].ref,output:0,input:0}];
 const mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{
  if(effect.kind==='connect'){
   if(transport)throw Error('Execution context was destroyed');
   return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:'MODELFORM_MASK_CONTEXT_CHANGED: model_form'};
  }
  const result=await mutate(effect);f.state.graph.nodes.find(n=>n.ref.node_id==='created').inputs=[0];return result;
 };
 let settled;
 if(transport)await stop(f);
 else {f.runtime.startNodeApply(f.request);settled=(await f.runtime.waitNodeApply('apply',{timeoutMs:1000})).outcome;}
 assert.equal(f.calls.filter(k=>k==='create').length,1);assert.equal(f.state.graph.links.length,0);
 const target=f.state.operation.targetPhase;
 if(transport){assert.equal(target.pending.kind,'connect');assert.equal((await release(f)).error.code,'NODE_RELEASE_REFUSED');}
 else{
  assert.equal(target.pending,null);assert.equal(target.refusals.length,3);
  // Run 05c: nobody has to release it by hand. The answer names the node that stands and the link that is not there.
  assert.deepEqual([settled.status,settled.output.pending_phase,settled.output.node.node_id],['FAILED',null,'created'],JSON.stringify(settled));
  assert.match(settled.output.error.message,/MODELFORM_MASK_CONTEXT_CHANGED/);assert.ok(settled.output.warnings.some(w=>w.includes('no link from output 0 of «Source»')));
  f.runtime.assertPreparationAllowed();
 }
});

// Live D7a9ad: Join input 0 lost its link, then abandon was refused with
// "Original target effect remains unresolved" (1301px pair, 1182px canvas).
const unreachable='Link endpoint ports are unreachable: {"ready":false,"scale":0.3855432894295314,"canvas":{"x":324,"y":100,"width":1182,"height":756},"ports":[{"x":261,"y":573,"width":6,"height":9},{"x":1562,"y":197,"width":6,"height":9}],"zoom_steps":1}';
function relinkFixture(probe){
  const f=fixture('relink','transform.union_data'),ref=id=>({document_id:'doc',workflow_id:'wf',node_id:id}),graph=f.state.graph;
  graph.nodes.push({ref:ref('source'),type:'imports.text',label:'Source',inputs:[],outputs:[0],position:{x:64,y:64},locked:false},
    {ref:ref('filter'),type:'transform.filter_data',label:'Filter',inputs:[0],outputs:[0,1],position:{x:200,y:64},locked:false},
    {ref:ref('target'),type:'transform.union_data',label:'Target',inputs:[0,1],outputs:[0],position:{x:3600,y:64},locked:false});
  graph.links.push({source:'source',output:0,target:'filter',input:0},{source:'source',output:0,target:'target',input:0});
  f.request.target={kind:'existing',type:'transform.union_data',ref:ref('target')};
  f.request.inputs=[{source:ref('filter'),output:0,input:0,replace_existing:true}];
  f.adapter.probeLink=async()=>probe;
  f.adapter.mutate=async effect=>{
    f.calls.push(effect.kind);
    if(effect.kind!=='remove_link')return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,reason:'link_ports_unreachable',error:unreachable};
    graph.links=graph.links.filter(e=>JSON.stringify(e)!==JSON.stringify(effect.parameters.edge));
    return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
  };
  return f;
}
test('an unreachable replacement is a plain refusal that keeps the link and blocks nothing',async()=>{
  const f=relinkFixture({reachable:false,reason:'link_ports_unreachable',error:unreachable}),before=structuredClone(f.state.graph);
  f.runtime.startNodeApply(f.request);
  const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  assert.equal(job.outcome.status,'NOT_APPLIED',JSON.stringify(job.outcome));
  assert.equal(job.outcome.effect_possible,false);
  // Same pre-effect refusal shape as an occupied input: nothing to inspect or recover.
  assert.equal(job.outcome.cleanup_complete,true);assert.equal(job.outcome.output?.pending_phase??null,null);
  assert.match(job.outcome.error.message,/ports are unreachable.*existing link was kept/);
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.state.graph,before);
  assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
});
test('a connect refused after a verified removal is settled at once',async()=>{
  const f=relinkFixture({reachable:true});
  f.runtime.startNodeApply(f.request);
  const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
  assert.notEqual(job.outcome.status,'SUCCEEDED');assert.match(JSON.stringify(job.outcome),/ports are unreachable/);
  assert.equal(f.state.operation.targetPhase.pending,null);
  assert.deepEqual([job.outcome.status,job.outcome.output.pending_phase,job.outcome.output.node.node_id],['FAILED',null,'target']);
  assert.ok(job.outcome.output.warnings.some(w=>w.includes('no link from output 0 of «Filter»')),JSON.stringify(job.outcome.output.warnings));
  assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
  // 2.4: the proved refusal also tried once to reconnect the removed link.
  assert.deepEqual(f.calls,['remove_link','connect','connect']);
});

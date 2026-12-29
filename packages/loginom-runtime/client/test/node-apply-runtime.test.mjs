import test from 'node:test';
import assert from 'node:assert/strict';
import {createActionRuntime,parseCapabilityResult,withBrowserReceipt} from '../lib/executor.mjs';
import {createStepRetry} from '../lib/step-retry.mjs';
import {makeWorkspaceStepCode} from '../lib/workspace.mjs';
import {readGraph} from '../lib/node-target-browser.mjs';
import {readPreparedNodeContext} from '../lib/node-context.mjs';
import {chromium} from 'playwright-core';
import {releasePendingNode,verifyRecoveredPendingNode} from '../lib/node-pending-release.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import vm from 'node:vm';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {nodeJobResultSchema,nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
import {inspectPendingWizardOpen} from '../lib/node-wizard-open.mjs';
import {preflightCalculatorSource} from '../lib/calculator-preflight.mjs';
import {preflightFilterSource} from '../lib/filter-node.mjs';
import {preflightReplacementSource} from '../lib/replacement-preflight.mjs';
import {preflightUnion} from '../lib/union-preflight.mjs';
import {preflightColUnion} from '../lib/col-union-preflight.mjs';
import {preflightEnrich} from '../lib/enrich-preflight.mjs';
import {preflightJoin} from '../lib/join-node.mjs';
import {preflightUngroup} from '../lib/ungroup-node.mjs';
import {withSourceActivation} from '../lib/source-activation.mjs';
import {prepareImportBinding,settleImportBindingBeforeTarget} from '../lib/import-bindings.mjs';
import {actions} from './support/executor-fixture.mjs';
import {chromiumSandbox} from './support/chromium-fixture.mjs';
import {compactActionResult,compactNodeResult} from '../lib/user-results.mjs';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
import {createProtectedOperation} from '../../src/protected-operation.mjs';
import {createStorageBinding,withStorageIdentity} from '../lib/storage-policy.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {makePreparedOutputPortOpenCode} from '../lib/node-port-open.mjs';
import {configureSeparateOutputPort} from '../lib/port-mapping-procedure.mjs';
import {configureEnrichOutput} from '../lib/enrich-mappings.mjs';
const validateJob=new AjvJsonSchemaValidator().getValidator(nodeJobResultSchema);
const assertJob=job=>{const result=validateJob(job);assert.equal(result.valid,true,result.errorMessage);};
const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const request=()=>({operation_id:'apply',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
 target:{kind:'new',type:'imports.text',label:'Source',position:{x:320,y:280}},inputs:[],mode:'delimited',parameters:{},mappings:[],finish:'done',
 read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
function fixture({execute=async()=>{throw Error('Unexpected public transport')},wrapDrivers,wrapAdapter,now=Date.now,pinnedActions=new Map(),browserRecovery=false,record=async e=>e,protectOperation,retainedWorkspace,sampleRuntime}={}){
 const calls=[],events=[];const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,nodes:[],links:[],foreign_links:[]};
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},positionMatches:(n,p)=>JSON.stringify(n.position)===JSON.stringify(p),reconcile:async()=>({verified:true,cleanup_complete:true}),mutate:async e=>{calls.push(e.kind);if(e.kind==='create')graph.nodes.push({ref:{document_id:'doc',workflow_id:'wf',node_id:'new'},type:e.parameters.type,label:'Source',position:e.parameters.position,inputs:[],outputs:[0]});return {status:'SUCCEEDED',cleanup_complete:true};}};
 const ok=(name,extra={})=>async()=>{calls.push(name);return {verified:true,cleanup_complete:true,effect_possible:false,...extra}};
 const handler={revision:'1',modes:['delimited'],validate:()=>{},configure:ok('configure')};
 const drivers={verifySource:ok('source'),mapPorts:ok('mapping'),openWizard:ok('open'),finish:ok('finish',{mode:'done',execution_started:false,execution_id:null}),
  waitExecution:ok('execute'),readOutput:ok('read'),verifyContinuation:async()=>true};
 let failRecord;
 const handlers=new Map([['imports.text',handler]]);
 const runtime=createActionRuntime({pinned:{actions:pinnedActions,selectors:new Map(),pins:{}},allowCandidate:pinnedActions.size>0,execute,now,
  browserRecovery,protectOperation,retainedWorkspace,nodeTargetAdapterFactory:options=>wrapAdapter?wrapAdapter(adapter,options):adapter,nodeApplyHandlers:handlers,nodeApplyDriverFactory:context=>wrapDrivers?wrapDrivers(context,drivers):drivers,
  onRecord:async e=>{events.push(e);if(e.phase===failRecord)throw Error('disk unavailable');return record(e);},...sampleRuntime});
 return {runtime,adapter,calls,events,graph,drivers,handler,handlers,failRecord:p=>{failRecord=p}};
}

// D74: Loginom orders a draft at its first Save unless a place was named. A named place that the layout refused, because it
// covered another node or lay left of its source, is not the user's layout and must not keep the draft unordered.
for(const kept of [true,false])test('D74 a named place holds the draft layout only when it was used: '+kept,async()=>{
 const codes=[],f=fixture({pinnedActions:actions,execute:async code=>{codes.push(code);throw Error('captured');}});
 f.adapter.choosePosition=async value=>kept?value.target.position:{x:504,y:120};
 const result=await f.runtime.runNodeApply(request());
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.deepEqual(f.graph.nodes[0].position,kept?{x:320,y:280}:{x:504,y:120});
 await f.runtime.run('package.save_checkpoint',{path:'/user/data/packages/first.lgp',conflict_policy:'fail'},{operationId:'save'}).catch(()=>{});
 const saves=codes.filter(code=>code.includes('"arrangement_positioned":'));
 assert.ok(saves.length>0);
 assert.ok(saves.every(code=>code.includes('"arrangement_positioned":'+kept)));
});

// D76: only a link that this step drew backward asks the next Save to order the nodes.
for(const {name,x,replace=true,backward} of [{name:'backward',x:240,backward:true},{name:'forward',x:504,backward:false},{name:'kept',x:240,replace:false,backward:false}])
test('D76 a replaced link that runs backward is noted for the next Save: '+name,async()=>{
 const codes=[],f=fixture({pinnedActions:actions,execute:async code=>{codes.push(code);throw Error('captured');}});
 const node=(id,at,type='transform.calculator')=>({ref:{document_id:'doc',workflow_id:'wf',node_id:id},type,label:id,position:at,inputs:[0],outputs:[0],locked:false});
 f.handlers.set('transform.calculator',{...f.handler,modes:['expression']});
 f.graph.nodes.push(node('old',{x:64,y:120}),node('inserted',{x:240,y:248}),node('next',{x,y:120}));
 f.graph.links.push(replace?{source:'old',output:0,target:'next',input:0}:{source:'inserted',output:0,target:'next',input:0});
 const mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{
  const edge=effect.parameters.edge;
  if(effect.kind==='remove_link')f.graph.links.splice(f.graph.links.findIndex(e=>e.source===edge.source&&e.target===edge.target),1);
  else if(effect.kind==='connect')f.graph.links.push(edge);
  else return mutate(effect);
  return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
 };
 await f.runtime.runNodeApply({...request(),target:{kind:'existing',type:'transform.calculator',ref:node('next').ref},mode:'expression',
  inputs:[{source:node('inserted').ref,output:0,input:0,...(replace?{replace_existing:true}:{})}]});
 const noted=async id=>{codes.length=0;await f.runtime.run('package.save_checkpoint',{path:'/user/data/packages/'+id+'.lgp',conflict_policy:'fail'},{operationId:id}).catch(()=>{});
  const saves=codes.filter(code=>code.includes('"arrangement_backward":'));assert.ok(saves.length>0);return saves.every(code=>code.includes('"arrangement_backward":true'));};
 assert.equal(await noted('save'),backward);
 f.runtime.notePackageChange();
 assert.equal(await noted('other-package'),false,'another package starts clean');
});

// Loginom knows the fields of a node configured in this window; the same node of a reopened package shows them only after a run.
test('a step knows which nodes were configured since the package was opened',async()=>{
 const known=[],f=fixture({wrapDrivers:({operation},drivers)=>{known.push(operation.configuredHere('new'));return drivers;}});
 const mutate=f.adapter.mutate;f.adapter.mutate=async effect=>{if(effect.kind==='rename')f.graph.nodes[0].label=effect.parameters.label;return mutate(effect);};
 const existing=(id,more)=>({...request(),operation_id:id,target:{kind:'existing',type:'imports.text',ref:{document_id:'doc',workflow_id:'wf',node_id:'new'}},...more});
 const next=async(id,more)=>{known.length=0;await f.runtime.runNodeApply(existing(id,more));return known[0];};
 assert.equal((await f.runtime.runNodeApply(request())).status,'SUCCEEDED');
 assert.equal(await next('second'),true);
 f.runtime.notePackageChange();
 // A new caption or a dropped link leaves the settings as they came with the package.
 const target=existing('x').target;
 const renamed=await f.runtime.runNodeApply(existing('renamed',{target:{...target,label:'Новое имя'}}));
 assert.equal(renamed.status,'SUCCEEDED',JSON.stringify(renamed));assert.equal(f.graph.nodes[0].label,'Новое имя');
 assert.equal(await next('after-rename'),false);
 assert.equal(await next('after-settings'),true);
});
test('a step knows whether a submodel was configured since the package was opened',async()=>{
 const known=[],f=fixture({wrapDrivers:({operation},drivers)=>{known.push(operation.submodelConfiguredHere());return drivers;}});
 f.handlers.set('control.supernode',{...f.handler,modes:['tabular_boundary']});
 const sub={...request(),target:{...request().target,type:'control.supernode'},mode:'tabular_boundary'};
 assert.equal((await f.runtime.runNodeApply(sub)).status,'SUCCEEDED');
 const again=id=>f.runtime.runNodeApply({...sub,operation_id:id,target:{kind:'existing',type:'control.supernode',ref:{document_id:'doc',workflow_id:'wf',node_id:'new'}}});
 await again('second');f.runtime.notePackageChange();await again('reopened');
 assert.deepEqual(known,[false,true,false]);
});

for(const variant of ['neighbour','new','during_gesture','changed_again'])test('step check after confirmed creation and manual caption change: '+variant,async()=>{
 const edited=variant==='new'?'new':'neighbour';
 let editedOnce=false;
 const f=fixture({record:async event=>{
  if(variant!=='during_gesture'&&!editedOnce&&event.phase==='node_target_checkpoint'&&event.target_state.receipts.some(effect=>effect.kind==='create')){
   editedOnce=true;
   f.graph.nodes.find(node=>node.ref.node_id===edited).label='Manual caption';
  }
  return event;
 }});
 f.graph.nodes.push({ref:{document_id:'doc',workflow_id:'wf',node_id:'neighbour'},type:'imports.text',label:'Neighbour',
  position:{x:160,y:80},inputs:[],outputs:[0],locked:false});
 const mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{
  if(variant==='during_gesture'&&!editedOnce&&effect.kind==='rename'){
   editedOnce=true;
   f.graph.nodes.find(node=>node.ref.node_id==='neighbour').label='Manual caption';
   return {status:'NOT_APPLIED',cleanup_complete:true,effect_possible:false,error_code:'NODE_GRAPH_CONFLICT'};
  }
  const reply=await mutate(effect);
  const target=f.graph.nodes.find(node=>node.ref.node_id==='new');
  target.locked=false;
  if(effect.kind==='rename')target.label=effect.parameters.label;
  return reply;
 };
 const r=request();r.target.label='Step caption';
 const stopped=await f.runtime.runNodeApply(r);
 assert.equal(stopped.error.code,'NODE_GRAPH_CONFLICT');
 assert.deepEqual(f.calls,['source','create']);
 if(variant==='during_gesture')assert.equal(f.runtime.manualGraphEditObserved('apply'),false);
 if(edited==='new'){
  await assert.rejects(f.runtime.checkStepContinuation('apply',AbortSignal.timeout(1000)),/graph changed/);
  assert.deepEqual(f.calls,['source','create']);
  return;
 }
 const checked=await f.runtime.checkStepContinuation('apply',AbortSignal.timeout(1000));
 assert.equal(checked.receipt.error.code,'NODE_PHASE_RECOVERED');
 assert.deepEqual(f.calls,['source','create']);
 const caption=variant==='changed_again'?'Second manual caption':'Manual caption';
 if(variant==='changed_again'){
  f.graph.nodes.find(node=>node.ref.node_id==='neighbour').label=caption;
  assert.equal((await f.runtime.checkStepContinuation('apply',AbortSignal.timeout(1000))).receipt.error.code,'NODE_PHASE_RECOVERED');
 }
 const result=await f.runtime.runNodeApply(r,{resume:true});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(f.graph.nodes.map(node=>[node.ref.node_id,node.label]),[['neighbour',caption],['new','Step caption']]);
 assert.equal(f.calls.filter(name=>name==='create').length,1);
});

for(const variant of ['independent','service','add_only','upstream','verified','reverted_then_changed','changed_during_check'])test('step check after confirmed creation and manual link removal: '+variant,async()=>{
 const addOnly=variant==='add_only';
 const removed=['upstream','verified'].includes(variant)?variant:'independent';
 const ref=id=>({document_id:'doc',workflow_id:'wf',node_id:id});
 const edge=(source,target)=>({source,output:0,target,input:0});
 const independent=edge('other-source','other-target');
 const secondIndependent={...independent,input:1};
 const upstream=edge('ancestor','parent');
 const verified=edge('source','new');
 const deleted={independent,upstream,verified}[removed];
 let edited=false;
 const f=fixture({record:async event=>{
  if(!edited&&event.phase==='node_target_checkpoint'&&event.target_state.receipts.some(effect=>effect.kind==='create')){
   edited=true;
   f.graph.links=f.graph.links.filter(link=>link!==deleted);
   if(variant==='service'){f.graph.foreign_links=[];delete f.graph.rest_connection_links;delete f.graph.foreign_link_ends;}
  }
  return event;
 }});
 f.handlers.set('transform.filter_data',f.handler);
 for(const [index,id] of ['source','other-source','other-target','ancestor','parent'].entries()){
  f.graph.nodes.push({ref:ref(id),type:'imports.text',label:id,position:{x:index*48,y:80},inputs:[0],outputs:[0],locked:false});
 }
 const retained=[upstream,edge('parent','source')];
 f.graph.links.push(independent,...retained);
 if(variant==='changed_during_check')f.graph.links.push(secondIndependent);
 if(variant==='service')Object.assign(f.graph,{foreign_links:['rest-edge'],foreign_link_ends:[{source:'other-source',target:'other-target'}],
  rest_connection_links:[{tid:'rest-edge',source:'other-source',target:'other-target',output:'connection:0',input:'connection:0'}]});
 const mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{
  const reply=await mutate(effect);
  const created=f.graph.nodes.find(node=>node.ref.node_id==='new');
  if(effect.kind==='create'){
   created.locked=false;
   created.inputs=[0];
   if(removed==='verified')f.graph.links.push(verified);
  }
  if(effect.kind==='rename')created.label=effect.parameters.label;
  if(effect.kind==='connect')f.graph.links.push(effect.parameters.edge);
  return reply;
 };
 const r=request();
 r.target={...r.target,type:'transform.filter_data',label:'Step caption'};
 r.inputs=addOnly?[]:[{source:ref('source'),output:0,input:0}];
 if(addOnly)r.mode='add_only';
 const expectedStart=addOnly?['create']:['source','create'];
 const apply='dock_node_apply',resume='dock_node_resume',args={operation_id:r.operation_id};
 const signal=AbortSignal.timeout(2000);
 const scope={document_id:r.document_id,workflow_ref:r.workflow_ref};
 const step=createStepRetry({
  workspace:()=>scope,
  observe:async()=>({status:'READY',...scope,graph:structuredClone(f.graph),package_ref:{path:null},modified:true}),
  busy:()=>f.runtime.stepCheckBusy(),unsettled:()=>f.runtime.hasUnsettledWork(),
  receipt:id=>f.runtime.stepReceipt(id),rebound:id=>f.runtime.stepReboundScope(id),
  checkContinuation:(id,signal,graph)=>f.runtime.checkStepContinuation(id,signal,graph),
  settleUnapplied:async()=>false,confirmedSave:()=>null,label:()=>r.target.label,
 });
 const admitted=step.admit(apply,r);
 const stopped=await f.runtime.runNodeApply(r);
 assert.equal(stopped.error.code,'NODE_GRAPH_CONFLICT');
 await step.finish(apply,r,{structuredContent:stopped},admitted.step,signal);
 assert.deepEqual(f.calls,expectedStart);
 if(variant==='reverted_then_changed')f.graph.links.unshift(independent);
 if(variant==='changed_during_check'){
  const observe=f.adapter.observe;
  f.adapter.observe=async (...args)=>{
   f.graph.links=f.graph.links.filter(link=>link!==secondIndependent);
   return observe(...args);
  };
  assert.deepEqual(await step.check(r.operation_id,signal),{state:'unavailable',retryAvailable:false});
  assert.ok(step.admit(resume,args).blocked);
 }
 const checked=await step.check(r.operation_id,signal);
 assert.equal(checked.state,'observed');
 assert.equal(checked.retryAvailable,false);
 assert.deepEqual(f.calls,expectedStart);
 if(removed!=='independent'){
  assert.equal(checked.resumeAvailable,undefined);
  assert.ok(step.admit(resume,args).blocked);
  return;
 }
 assert.equal(checked.resumeAvailable,true);
 assert.equal(checked.window.linkCount,f.graph.links.length);
 if(variant==='reverted_then_changed'){
  f.graph.nodes.find(node=>node.ref.node_id==='new').label='Manual target rename';
  const afterRename=await step.check(r.operation_id,signal);
  assert.equal(afterRename.state,'observed');
  assert.equal(afterRename.resumeAvailable,undefined);
  assert.ok(step.admit(resume,args).blocked);
  assert.deepEqual(f.calls,expectedStart);
  return;
 }
 assert.equal(step.admit(resume,args),undefined);
 const result=await f.runtime.runNodeApply(r,{resume:true});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(result.output.node,ref('new'));
 assert.deepEqual(f.graph.links,addOnly?retained:[...retained,verified]);
 assert.equal(f.calls.filter(call=>call==='create').length,1);
});

for(const variant of ['before_create','expired_before_check','expires_during_check','expires_before_resume',
 'retained_edit','retained_edit_workflow_changed','retained_edit_during_check'])test('step check after a manual edit before creation: '+variant,async()=>{
 let time=1000,edited=false,reads=0;
 const retained=variant.startsWith('retained_edit');
 const ref=id=>({document_id:'doc',workflow_id:'wf',node_id:id});
 const f=fixture({now:()=>time,record:async event=>{
  if(!edited&&event.phase==='node_target_checkpoint'&&event.target_state.baseline){
   edited=true;
   f.graph.nodes[0].label='Manual change';
  }
  return event;
 }});
 f.graph.nodes.push({ref:ref('neighbour'),type:'imports.text',label:'Neighbour',position:{x:80,y:80},inputs:[],outputs:[0],locked:false});
 const verifiedWorkflow={status:'SUCCEEDED',verified:true,cleanup_complete:true,document_id:'doc',workflow_ref:workflow};
 f.adapter.activateWorkflow=async()=>({...verifiedWorkflow,effect_possible:true});
 f.adapter.verifyWorkflow=async()=>({...verifiedWorkflow,effect_possible:false,
  document_id:variant==='retained_edit_workflow_changed'?'other-doc':'doc'});
 const r=request(),signal=AbortSignal.timeout(2000),scope={document_id:r.document_id,workflow_ref:r.workflow_ref};
 if(variant==='retained_edit_during_check'){
  const observe=f.adapter.observe;
  f.adapter.observe=async(...args)=>{
   if(reads===1)f.graph.nodes[0].label='Second manual change';
   return observe(...args);
  };
 }
 const deadline=time+r.budgets.configure_ms;
 const step=createStepRetry({
  workspace:()=>scope,now:()=>time,
  observe:async()=>{
   if(++reads===2&&variant==='expires_during_check')time=deadline;
   return {status:'READY',...scope,graph:structuredClone(f.graph),package_ref:{path:null},modified:true};
  },
  busy:()=>f.runtime.stepCheckBusy(),unsettled:()=>f.runtime.hasUnsettledWork(),
  receipt:id=>f.runtime.stepReceipt(id),rebound:id=>f.runtime.stepReboundScope(id),
  manualGraphEditObserved:f.runtime.manualGraphEditObserved,
  checkContinuation:(id,signal,graph)=>f.runtime.checkStepContinuation(id,signal,graph),
  settleUnapplied:(id,graph,signal)=>f.runtime.settleUnappliedStep(id,graph,{signal,deadline:time+6000}),
  confirmedSave:()=>null,label:()=>r.target.label,
 });
 const apply='dock_node_apply',resume='dock_node_resume',args={operation_id:r.operation_id};
 const admitted=step.admit(apply,r);
 const stopped=await f.runtime.runNodeApply(r);
 assert.equal(stopped.error.code,'NODE_GRAPH_CONFLICT');
 assert.ok(stopped.output.phases.some(phase=>phase.phase==='workflow'));
 const reply=await step.finish(apply,r,{structuredContent:stopped},admitted.step,signal);
 assert.equal(reply._meta.loginomFields.step.manualEditObserved,true);
 if(!retained)f.graph.nodes[0].label='Neighbour';
 if(variant==='expired_before_check')time=deadline;
 const checked=await step.check(r.operation_id,signal);
 if(retained){
  const canRetry=variant==='retained_edit';
  assert.equal(checked.state,variant==='retained_edit_during_check'?'unavailable':'observed');
  assert.equal(checked.retryAvailable,canRetry);
  assert.equal(checked.resumeAvailable,undefined);
  assert.ok(!f.calls.includes('create'));
  const retry={...r,operation_id:'retry'};
  if(!canRetry){
   assert.ok(step.admit(apply,retry)?.blocked);
   assert.equal(f.runtime.hasUnsettledWork(),true);
   return;
  }
  assert.equal(f.runtime.stepReceipt(r.operation_id).status,'NOT_APPLIED');
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.ok(step.admit(apply,retry)?.step);
  const result=await f.runtime.runNodeApply(retry);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(result.operation_id,'retry');
  assert.deepEqual(result.output.node,ref('new'));
  assert.equal(f.graph.nodes[0].label,'Manual change');
  assert.equal(f.calls.filter(call=>call==='create').length,1);
  return;
 }
 assert.equal(checked.state,'observed');
 assert.equal(checked.retryAvailable,false);
 assert.equal(checked.resumeAvailable,time<deadline?true:undefined);
 assert.ok(!f.calls.includes('create'));
 if(variant==='expires_before_resume')time=deadline;
 if(time>=deadline){
  assert.ok(step.admit(resume,args).blocked);
  return;
 }
 assert.equal(step.admit(resume,args),undefined);
 const result=await f.runtime.runNodeApply(r,{resume:true});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(result.output.node,ref('new'));
 assert.equal(f.calls.filter(call=>call==='create').length,1);
});

for(const phase of ['input_mapping','output_mapping'])test('step check accepts only a verified Calculator Done for '+phase,async()=>{
 let mapped=0,doneVerified=false,probes=0;
 const direction=phase==='input_mapping'?'Input':'Output';
 const f=fixture({wrapDrivers:(_context,drivers)=>({...drivers,
  mapPorts:async()=>{
   if(++mapped===(phase==='input_mapping'?1:2))throw Error('Lost mapping Done response');
   return {verified:true,cleanup_complete:true};
  },
  [`inspect${direction}Mapping`]:async()=>({available:doneVerified,phase}),
  [`recover${direction}Mapping`]:async()=>{
   probes++;
   return {verified:true,cleanup_complete:true,finish:{settings_applied:true,execution_started:false},recovery:{verified:true}};
  },
  finish:async()=>({verified:true,cleanup_complete:true,mode:'done',settings_applied:true,execution_started:false}),
  finishGraph:drivers.finish,
 })});
 f.handlers.set('transform.calculator',{...f.handler,output_wizard:'separate'});
 const r=request();r.target.type='transform.calculator';
 const stopped=await f.runtime.runNodeApply(r);
 assert.equal(stopped.output.pending_phase,phase);
 assert.equal(await f.runtime.checkStepContinuation('apply',AbortSignal.timeout(1000)),undefined);
 doneVerified=true;
 const checked=await f.runtime.checkStepContinuation('apply',AbortSignal.timeout(1000));
 assert.equal(checked.receipt.operation_id,'apply');
 assert.equal(checked.receipt.output.pending_phase,phase);
 assert.equal(probes,0);
 const result=await f.runtime.runNodeApply(r,{resume:true});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(probes,1);
 assert.equal(mapped,2);
 assert.equal(f.calls.filter(name=>name==='create').length,1);
});

// Every phase whose inspection offers dock_node_resume must pass the step guard:
// in CLI after that inspection, in Desktop after Check Step State. New writes stay blocked.
const guardedSteps={
 open:f=>{
  let opens=0;const ref={id:'apply:n1',signature:'sig'};
  f.drivers.openWizard=async()=>{
   f.calls.push('open');if(++opens>1)return {verified:true,cleanup_complete:true};
   f.operation.lastReceipt=ref;const error=Error('UI_EPOCH_CHANGED');error.receipt={error:{code:'UI_EPOCH_CHANGED'}};throw error;
  };
  f.drivers.verifyPendingOpen=async()=>({verified:true,wizard_open:false,cleanup_complete:true,effect_possible:false});
 },
 finish:f=>{
  let finishes=0;
  f.drivers.finish=async mode=>{
   f.calls.push('finish');if(++finishes===1)throw Error('Wizard Done was not confirmed');
   return {verified:true,cleanup_complete:true,mode,execution_started:false,execution_id:null};
  };
  f.drivers.verifyPendingFinish=async()=>({verified:true,launch_effect:false,receipts:[]});
 },
 input_mapping:f=>mappingStop(f,'input_mapping','transform.filter_data'),
 recovery_input_mapping:f=>mappingStop(f,'input_mapping','preprocessing.data_recovery'),
 output_mapping:f=>mappingStop(f,'output_mapping','transform.calculator'),
};
function mappingStop(f,phase,type){
 const direction=phase==='input_mapping'?'Input':'Output';let mapped=0;
 f.handlers.set(type,{...f.handler,output_wizard:'separate'});f.type=type;
 f.drivers.mapPorts=async()=>{
  f.calls.push('mapping');
  if(++mapped===(phase==='input_mapping'?1:2))throw Error('Lost mapping Done response');
  return {verified:true,cleanup_complete:true};
 };
 f.drivers[`inspect${direction}Mapping`]=async()=>({available:true,phase});
 f.drivers[`recover${direction}Mapping`]=async()=>({verified:true,cleanup_complete:true,
  finish:{settings_applied:true,execution_started:false},recovery:{verified:true}});
 f.drivers.finishGraph=f.drivers.finish;
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'done',settings_applied:true,execution_started:false});
}
for(const phase of Object.keys(guardedSteps))for(const path of ['cli','rpc'])test('step guard admits the continuation inspection offers: '+phase+' via '+path,async()=>{
 const f=fixture({wrapDrivers:(context,drivers)=>{f.operation=context.operation;return drivers;}});
 guardedSteps[phase](f);
 const r=request();r.target.type=f.type??r.target.type;
 const signal=AbortSignal.timeout(5000),scope={document_id:r.document_id,workflow_ref:r.workflow_ref};
 let reads=0;
 const guard=createStepRetry({workspace:()=>scope,
  observe:async()=>{reads++;return {status:'READY',...scope,package_ref:{path:null},modified:true,
   graph:{...structuredClone(f.graph),nodes:f.graph.nodes.map(node=>({...node,locked:false}))}};},
  busy:()=>f.runtime.stepCheckBusy(),unsettled:()=>f.runtime.hasUnsettledWork(),
  receipt:id=>f.runtime.stepReceipt(id),rebound:id=>f.runtime.stepReboundScope(id),
  checkContinuation:(id,signal,graph)=>f.runtime.checkStepContinuation(id,signal,graph),
  settleUnapplied:(id,graph,signal)=>f.runtime.settleUnappliedStep(id,graph,{signal,deadline:Date.now()+6000}),
  confirmedSave:()=>null,label:()=>r.target.label});
 const reply=value=>({content:[{type:'text',text:JSON.stringify(compactActionResult(value))}]});
 const resume={operation_id:r.operation_id};
 const admitted=guard.admit('dock_node_apply',r);
 const stopped=await f.runtime.runNodeApply(r);
 assert.equal(stopped.status,'AMBIGUOUS');assert.equal(stopped.output.pending_phase,phase.replace(/^recovery_/,''));
 await guard.finish('dock_node_apply',r,reply(stopped),admitted.step,signal);
 assert.ok(guard.admit('dock_node_resume',resume).blocked);
 const inspected=await f.runtime.inspect({operationId:r.operation_id});
 assert.equal(inspected.output.state,'pending');
 assert.ok(inspected.output.next_steps.some(next=>next.tool==='dock_node_resume'),JSON.stringify(inspected.output.next_steps));
 if(path==='cli')await guard.finish('dock_operation_inspect',resume,reply(inspected),undefined,signal);
 else assert.equal((await guard.check(r.operation_id,signal)).resumeAvailable,true);
 assert.equal(reads,2);
 assert.ok(guard.admit('dock_node_apply',{...r,operation_id:'other'}).blocked);
 assert.equal(guard.admit('dock_node_resume',resume),undefined);
 const result=await f.runtime.runNodeApply(r,{resume:true});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(f.calls.filter(call=>call==='create').length,1);
 await guard.finish('dock_node_resume',resume,reply(result),undefined,signal);
 assert.ok(guard.admit('dock_node_apply',{...r,operation_id:'next'})?.step);
});

for(const width of [1280,390])for(const edit of ['Cluster','autosync','before close','no edit'])test(`protects ${edit} in the native output wizard at ${width}px`, {
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER,
},async t=>{
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,chromiumSandbox});
 t.after(()=>browser.close());
 const page=await browser.newPage({viewport:{width,height:720}});
 const origin='http://loginom.test',build='7.4.2',sessionId='session';
 const r=request(),prefix=r.workflow_ref.prefix;
 const enrich=!['Cluster','autosync'].includes(edit);
 if(enrich){r.target.type='transform.enrich_data';r.mode='left';}
 r.workflow_ref={...r.workflow_ref,navigation_path:['Server','Package','Workflow'].map((label,i)=>({label,tid:prefix+';cnrNaviMode;b.s_'+i}))};
 const scope={document_id:r.document_id,workflow_ref:r.workflow_ref};
 const node={document_id:r.document_id,workflow_id:r.workflow_ref.workflow_id,node_id:'new'};
 const binding={...scope,node},wizardTid=prefix+';WizrdMCF';
 await page.route(origin+'/app',route=>route.fulfill({contentType:'text/html',body:
  '<div class="x-tab-active" data-tid="'+r.workflow_ref.tab_tid+'">tab</div>'
  +r.workflow_ref.navigation_path.map(({tid,label})=>'<span data-tid="'+tid+'">'+label+'</span>').join('')
  +'<div id="graph" data-tid="'+prefix+';ModelForm;cmpDiagram"><div id="node" data-tid="node">'
  +'<button id="port" data-tid="node;Output_Data-0">Output</button></div></div>'
  +'<div id="menu" class="x-menu" data-tid="mn" hidden><button data-tid="mn;mniConfigurePort">Configure</button></div>'
  +'<div id="wizard" data-tid="'+wizardTid+'" hidden><label>Cluster <input id="cluster" value="Cluster"></label>'
  +'<button id="autosync" class="x-btn-pressed" data-tid="'+wizardTid+';DerivedDataSourceOutputSocketWizard;btnAutoSyncThroughColumns">Auto sync</button>'
  +'<button id="done">Done</button><button id="cancel">Cancel</button></div>',
 }));
 await page.goto(origin+'/app');
 await page.evaluate(({binding,build,sessionId})=>{
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelNodeTreeNode {}
  class ModelOutputPortsTreeNode {}
  class ModelPortTreeNode {}
  class WizardTreeNode {}
  class ModelForm {}
  class WizardModelComponentForm {}
  const tab=document.querySelector('.x-tab-active'),graph=document.querySelector('#graph');
  const body=document.querySelector('#node'),portButton=document.querySelector('#port');
  const menu=document.querySelector('#menu'),root=document.querySelector('#wizard');
  const autosync=document.querySelector('#autosync');
  autosync.onclick=()=>autosync.classList.toggle('x-btn-pressed');
  const pkg=Object.assign(new PackageTreeNode(),{Package:{},HasRunningNodes:()=>false});
  const workflow=Object.assign(new WorkFlowTreeNode(),{ParentNode:pkg});
  const node={FGuid:binding.node.node_id,data:{},FLocked:false,FCell:{}};
  const port={FGuid:'port-guid',FCell:{},FPortIndex:0,data:{},parent:node};
  node.FPorts=[{FCollection:[port]}];
  const nodeTree=Object.assign(new ModelNodeTreeNode(),{ParentNode:workflow,FGuid:node.FGuid,FModelNode:node.data});
  const group=Object.assign(new ModelOutputPortsTreeNode(),{ParentNode:nodeTree});
  const portTree=Object.assign(new ModelPortTreeNode(),{ParentNode:group,FIndex:0,FModelNodePort:port.data});
  const wizardTree=Object.assign(new WizardTreeNode(),{ParentNode:portTree});
  const nativeMenu={el:{dom:menu}};
  const nativeGraph=Object.assign(new ModelForm(),{FPortContextMenu:nativeMenu,FDiagram:{
   FNodes:{FCollection:[node]},FmxGraph:{container:graph,getCellAt:()=>port.FCell,
    view:{getState:cell=>({shape:{node:cell===node.FCell?body:portButton}})}},
  }});
  const wizard=Object.assign(new WizardModelComponentForm(),{FModelEnginePort:{},FView:{el:{dom:root}}});
  const card={Controller:{FController:nativeGraph,Node:{data:{node:workflow}}}};
  portButton.oncontextmenu=event=>{event.preventDefault();nativeGraph.FCurrentPortMenu=port;menu.hidden=false;};
  menu.firstElementChild.onclick=()=>{
   menu.hidden=true;graph.hidden=true;root.hidden=false;
   card.Controller.FController=wizard;card.Controller.Node.data.node=wizardTree;
  };
  document.querySelector('#done').onclick=()=>{
   graph.dataset.savedCluster=document.querySelector('#cluster').value;
   graph.dataset.savedAutosync=String(autosync.classList.contains('x-btn-pressed'));
   root.hidden=true;graph.hidden=false;
   card.Controller.FController=nativeGraph;card.Controller.Node.data.node=workflow;
  };
  document.querySelector('#cancel').onclick=()=>{
   document.querySelector('#cluster').value='Cluster';
   root.hidden=true;graph.hidden=false;
   card.Controller.FController=nativeGraph;card.Controller.Node.data.node=workflow;
  };
  const connection={Connected:true,UserName:'test',Session:{}};
  globalThis.Ext={getCmp:id=>id===menu.id?nativeMenu:undefined};
  globalThis.bg={app:{Version:build,PackageTreeNode,WorkFlowTreeNode,ModelNodeTreeNode,ModelOutputPortsTreeNode,ModelPortTreeNode,WizardTreeNode,ModelForm,
   Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>card}}}}}}};
  globalThis.__loginomDockPreparationV1={document,id:binding.document_id,receipts:new Map([['prepare',{
   phase:'verified',workflowId:binding.workflow_ref.workflow_id,tab,packageNode:pkg,nodeTargetWorkflowNode:workflow,
   request:JSON.stringify({session:sessionId}),crumbs:binding.workflow_ref.navigation_path,
   stepSession:{connection,nativeSession:connection.Session,account:connection.UserName},
  }]])};
  const ui={document,epoch:'ui-doc',revision:0,captureMutations(records){this.revision+=records.length;}};
  ui.observer=new MutationObserver(records=>ui.captureMutations(records));
  ui.observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
  globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')]=ui;
 },{binding,build,sessionId});
 const runCode=code=>vm.runInNewContext('('+code+')')(page);
 const actionKey='node.output_port.open.internal',operationId='apply:n1';
 let closeCalls=0;
 const f=fixture({execute:runCode,retainedWorkspace:{origin,pathname:'/app',sessionId,expectedBuild:build},wrapDrivers:(ctx,drivers)=>{
  const source={name:'Cluster',label:'Cluster',record_id:'source',field_id:'field',required:true};
  return {...drivers,
   ...(enrich?{finish:async()=>({...await drivers.finish(),settings_applied:true}),
    finishGraph:async()=>assert.fail('Refused output mapping must not finish')}:{}),
   mapPorts:(_mapping,{receipt_id})=>receipt_id==='apply:output_mapping'?configureSeparateOutputPort({
    async openOutputPort(port){
     const code=makePreparedOutputPortOpenCode(binding,{port,operation_id:operationId,origin,build,deadline:Date.now()+5000});
     const envelope=`async page=>{
      const r=await (${code})(page);
      return {...r,operation_id:${JSON.stringify(operationId)},action_key:${JSON.stringify(actionKey)},action_revision:'1',phase:'port_open',output:r,error:r.error??null};
     }`;
     const opened=await runCode(withBrowserReceipt('('+envelope+')(page)',ctx.receiptOptions(operationId,actionKey,'sig')));
     assert.equal(opened.status,'SUCCEEDED',JSON.stringify(opened));
    },
    async observe(){
     return {prepared_node_context:await readPreparedNodeContext(page,binding),node_mapping:{
      verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'DerivedDataSourceOutputSocketWizard',
      source_fields:[source],target_fields:[{source,required:true}],autosync:await page.locator('#autosync.x-btn-pressed').count()===1,
     }};
    },
   },{direction:'output',port:0,fields:[{source:{kind:'configured_field',name:'Cluster'},excluded:true}]},[{...source,used:true}]):drivers.mapPorts(),
   releasePending:async state=>{
    assert.ok(enrich,'Release must leave the edited wizard open');
    closeCalls++;
    const closeId='apply:n2';
    const close=`(async()=>{
      const guard=page[Symbol.for('loginom-dock.retained-step-gesture.v1')];
      if(!guard||await guard()!==true)throw Error('Release draft guard refused');
      ${edit==='before close'?"await page.locator('#cluster').fill('Manual edit');":''}
      await page.locator('#cancel').click();
      return {status:'SUCCEEDED',action_key:'ui.act',action_revision:'1',operation_id:${JSON.stringify(closeId)},
        phase:'verified',effect_possible:true,cleanup_complete:true,output:{},error:null,trace:[]};
    })()`;
    const result=await runCode(withBrowserReceipt(close,ctx.receiptOptions(closeId,'ui.act','close-sig')));
    assert.equal(result.status,'SUCCEEDED');
    return {verified:true,cleanup_complete:true,node_context:state.node,cleanup:{wizard_closed:true}};
   },
  };
 }});
 f.graph.workflow_ref=r.workflow_ref;
 if(enrich){
  f.handlers.set(r.target.type,{...f.handler,modes:['left'],output_wizard:'separate'});
  f.runtime.startNodeApply(r);
  const {outcome:stopped}=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:5000});
  assert.equal(stopped.error.code,'NODE_OUTPUT_FIELD_REQUIRED');
  assert.equal(await page.locator('#wizard').isVisible(),true);
  assert.equal(closeCalls,0);
  assert.equal(stopped.output.pending_phase,'output_mapping');
  assert.equal(stopped.cleanup_complete,false);
  if(edit==='before close')await page.locator('#cluster').fill('Manual edit');
  assert.equal(await page.locator('#cluster').inputValue(),edit==='before close'?'Manual edit':'Cluster');
  return;
 }
 const signal=AbortSignal.timeout(10000),args={operation_id:r.operation_id};
 const guard=createStepRetry({workspace:()=>scope,observe:async()=>{
  if(!await page.locator('#graph').isVisible())return {status:'UNAVAILABLE'};
  const graph=structuredClone(f.graph);graph.nodes[0].locked=false;
  return {...scope,status:'READY',graph,modified:true,package_ref:{path:'/Draft.lgp'}};
 },busy:()=>f.runtime.stepCheckBusy(),unsettled:()=>f.runtime.hasUnsettledWork(),
  receipt:f.runtime.stepReceipt,rebound:f.runtime.stepReboundScope,checkContinuation:f.runtime.checkStepContinuation,
  markEditedDraft:f.runtime.markEditedDraft,isEditedDraft:f.runtime.isEditedDraft,settleEditedDraft:f.runtime.settleEditedDraft,
  inspectReleasedDraft:async(id,signal)=>({structuredContent:await f.runtime.inspect({operationId:id,signal,observeOnly:true})}),
  settleUnapplied:async()=>false,confirmedSave:()=>null,label:()=>r.target.label});
 const admitted=guard.admit('dock_node_apply',r);
 f.runtime.startNodeApply(r);
 const {outcome:stopped}=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:5000});
 assert.equal(stopped.error.code,'NODE_APPLY_STOPPED');
 assert.equal(stopped.output.pending_phase,'output_mapping',JSON.stringify(stopped));
 assert.match(stopped.error.message,/source.required=true/);
 await guard.finish('dock_node_apply',r,{structuredContent:stopped},admitted.step,signal);
 const inspect=observeOnly=>f.runtime.inspect({operationId:r.operation_id,signal,observeOnly});
 assert.deepEqual((await inspect(false)).output.recovery_options,['abandon_operation']);
 if(edit==='autosync')await page.locator('#autosync').click();
 else await page.locator('#cluster').fill('Edited Cluster');
 for(const observeOnly of [width===390,width!==390]){
  const {output}=await inspect(observeOnly);
  assert.deepEqual(output.recovery_options,[]);
  assert.deepEqual(output.retained_draft_check,{status:'changed',check:edit==='autosync'?'field_values':'wizard_input_event'});
 }
 await assert.rejects(f.runtime.recover(r.operation_id,{strategy:'abandon_operation',recoveryOperationId:'release',signal}),/save or discard.*Loginom wizard/);
 const cluster=edit==='Cluster'?'Edited Cluster':'Cluster',autosync=edit!=='autosync';
 assert.equal(await page.locator('#wizard').isVisible(),true);
 assert.equal(await page.locator('#cluster').inputValue(),cluster);
 assert.equal(await page.locator('#autosync.x-btn-pressed').count(),Number(autosync));
 await page.locator('#done').click();
 const resolved=await guard.finish('dock_operation_inspect',args,{structuredContent:await inspect(false)},undefined,signal);
 assert.equal(resolved.structuredContent.output.state,'resolved',JSON.stringify(resolved));
 assert.equal(resolved.structuredContent.output.cleanup_confirmed,true);
 assert.equal(resolved._meta.loginomFields.step.outcome,'released');
 assert.equal(await page.locator('#graph').getAttribute('data-saved-cluster'),cluster);
 assert.equal(await page.locator('#graph').getAttribute('data-saved-autosync'),String(autosync));
});

test('standalone Enrich without a retained snapshot leaves an edited output wizard open', {
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER,
},async t=>{
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,chromiumSandbox});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.setContent('<section id="wizard" hidden><input id="cluster" value="Cluster"><button id="cancel">Cancel</button></section>');
 await page.locator('#cancel').evaluate(button=>{button.onclick=()=>{button.parentElement.hidden=true;document.querySelector('#cluster').value='Cluster';};});
 const r=request();r.target.type='transform.enrich_data';r.mode='left';
 const fields=['Cluster','X'].map((name,i)=>({name,label:name,type:'integer',field_id:String(i),record_id:'source-'+i,required:name==='Cluster'}));
 r.mappings=[{direction:'output',port:0,fields:fields.map(({name})=>({source:{kind:'configured_field',name},excluded:name==='Cluster'}))}];
 const f=fixture({wrapDrivers:(_context,drivers)=>({...drivers,
  finish:async()=>({...await drivers.finish(),settings_applied:true}),
  finishGraph:async()=>assert.fail('Refused output mapping must not finish'),
  mapPorts:async(mappings)=>{
   if(!mappings.length)return drivers.mapPorts();
   await page.locator('#wizard').evaluate(wizard=>{wizard.hidden=false;});
   await page.locator('#cluster').fill('Manual edit');
   return configureEnrichOutput({observe:async()=>({wizard:{stage:'output_mapping'},node_mapping:{
    verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'DerivedDataSourceOutputSocketWizard',
    source_fields:fields,target_fields:fields.map(source=>({...source,source,required:false,data_kind:'continuous'})),
   }})},{input_fields:[fields],mappings:[]},{},mappings[0]);
  },
  releasePending:async state=>{
   await page.locator('#cancel').click();
   return {verified:true,cleanup_complete:true,node_context:state.node,cleanup:{wizard_closed:true}};
  },
 })});
 f.handlers.set(r.target.type,{...f.handler,modes:['left'],output_wizard:'separate'});
 const result=await f.runtime.runNodeApply(r);
 assert.equal(result.error.code,'NODE_OUTPUT_FIELD_REQUIRED');
 assert.equal(result.output.pending_phase,'output_mapping');
 assert.equal(result.cleanup_complete,false);
 assert.equal(await page.locator('#wizard').isVisible(),true);
 assert.equal(await page.locator('#cluster').inputValue(),'Manual edit');
});

test('step guard reads the original retained node window through CLI and RPC', {
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER,
},async t=>{
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,chromiumSandbox});
 t.after(()=>browser.close());
 const origin='http://loginom.test',build='7.4.2',sessionId='session';
 for(const [surface,path,fault] of [
  ['wizard','cli'],['wizard','rpc'],['dialog','rpc'],['nested','cli'],
  ['wizard','rpc','foreign_node'],['wizard','cli','remounted_wizard'],
  ['dialog','cli','foreign_dialog'],['nested','rpc','changed_during_check'],
  ['wizard','cli','manual_input'],['wizard','rpc','manual_input'],
  ['wizard','cli','manual_input_then_recover'],['wizard','rpc','manual_input_then_recover'],
  ['wizard','cli','manual_edit_then_node_deleted'],['wizard','rpc','manual_edit_then_node_deleted'],
  ['wizard','cli','node_deleted_before_check'],['wizard','rpc','node_deleted_before_check'],
  ['wizard','cli','manual_input_before_check'],['wizard','rpc','manual_input_before_check'],
  ['wizard','cli','page_edit_before_check'],
  ['wizard','cli','manual_checkbox_before_check'],['wizard','rpc','manual_checkbox_before_check'],
  ['wizard','cli','manual_input_before_recover'],['wizard','cli','manual_input_before_close_confirmation'],
  ['wizard','cli','page_edit_before_recover'],['wizard','cli','grid_check_before_recover'],['wizard','cli','field_reorder_before_recover'],
  ['wizard','cli','page_edit_before_close_confirmation'],
  ['wizard','cli','autosync_before_close_confirmation'],
  ['wizard','cli','page_roundtrip_before_recover'],['wizard','cli','page_roundtrip_before_close_confirmation'],
  ['wizard','cli','page_roundtrip_class_before_close_confirmation'],
  ['wizard','cli','password_before_recover'],['wizard','cli','large_grid_before_recover'],
  ['wizard','cli','output_mapping_before_recover'],
  ['wizard','rpc','output_mapping_while_journal_pending'],
  ['wizard','cli','output_mapping_native_port'],
  ['wizard','cli','output_mapping_native_port_clean'],
  ['wizard','rpc','input_mapping_native_port_save'],
  ['wizard','rpc','input_mapping_native_port_discard'],
  ['wizard','rpc','input_mapping_native_port_lost_reply_save'],
  ['wizard','rpc','input_mapping_native_port_lost_reply_discard'],
  ['wizard','rpc','input_mapping_native_port_closed'],
  ['wizard','cli','unchanged_recovery'],['wizard','cli','focused_cancel_recovery'],
  ['dialog','cli','own_gesture_closes_retained_dialog'],['dialog','cli','own_dialog_close_then_input_before_close_confirmation'],
  // Hunt run 02a: the dialog the release cancels is the column editor, with inputs of its own, and the stopped step read only it.
  ['dialog','cli','own_gesture_closes_retained_editor'],['dialog','cli','own_editor_close_then_input_before_close_confirmation'],['dialog','cli','editor_input_before_recover'],
  ['wizard','cli','reopened_after_check'],['wizard','rpc','reopened_after_check'],
  ['wizard','rpc','manual_input_after_check'],['wizard','cli','manual_input_during_resume'],['wizard','rpc','controller_changed_after_check'],
  // cr1 №2: the last Enrich gesture closed its own floating source list, or left it open.
  ['wizard','cli','own_list_closed_before_stop'],['wizard','rpc','own_list_closed_before_stop'],['wizard','cli','own_list_open_at_stop'],
  ['wizard','cli','own_list_closed_then_manual_input'],['dialog','cli','own_list_closed_under_foreign_dialog'],
  ['wizard','cli','own_list_closed_by_click'],['wizard','cli','own_list_closed_configuration_changed'],
  ['wizard','cli','own_list_closed_by_escape_elsewhere'],
 ])await t.test([surface,path,fault].filter(Boolean).join(' '),async t=>{
  const lateInput=fault==='manual_input_during_resume',afterCheck=fault==='manual_input_after_check';
  const replaced=['reopened_after_check','controller_changed_after_check'].includes(fault);
  const deletedBeforeCheck=fault==='node_deleted_before_check';
  const nodeRemoved=fault==='manual_edit_then_node_deleted'||deletedBeforeCheck;
  const recoverEdited=fault==='manual_input_then_recover'||fault==='manual_edit_then_node_deleted',earlyCheckbox=fault==='manual_checkbox_before_check';
  const earlyPage=fault==='page_edit_before_check';
  const earlyInput=fault==='manual_input_before_check'||earlyCheckbox||earlyPage;
  const pageEdit=fault?.startsWith('page_edit_before_'),gridCheck=fault==='grid_check_before_recover',reorder=fault==='field_reorder_before_recover';
  const uncaptured=fault==='password_before_recover'||fault==='large_grid_before_recover';
  const outputMapping=fault?.startsWith('output_mapping_');
  const inputMapping=fault?.startsWith('input_mapping_native_port');
  const lostOpening=fault?.startsWith('input_mapping_native_port_lost_reply_');
  const discardInput=inputMapping&&fault.endsWith('_discard');
  const stoppedOpening=discardInput&&!lostOpening;
  const closedInput=fault==='input_mapping_native_port_closed';
  const mappingPhase=inputMapping?'input_mapping':outputMapping?'output_mapping':null;
  const observeOnly=inputMapping||fault==='output_mapping_while_journal_pending';
  const portDirection=inputMapping?'input':fault?.startsWith('output_mapping_native_port')?'output':null;
  const cleanOutputPort=fault==='output_mapping_native_port_clean';
  const roundTrip=fault?.startsWith('page_roundtrip_');
  const classRoundTrip=fault==='page_roundtrip_class_before_close_confirmation';
  const lateAutosync=fault==='autosync_before_close_confirmation';
  const closedList=fault?.startsWith('own_list_closed_'),openList=fault==='own_list_open_at_stop';
  const listEdit=fault==='own_list_closed_then_manual_input',listUnderDialog=fault==='own_list_closed_under_foreign_dialog';
  const listClick=fault==='own_list_closed_by_click',listRefused=fault==='own_list_closed_configuration_changed';
  const listElsewhere=fault==='own_list_closed_by_escape_elsewhere',listUnedited=listUnderDialog||listClick||listRefused||listElsewhere;
  const beforeRecovery=fault==='manual_input_before_recover'||fault==='editor_input_before_recover'||fault==='page_edit_before_recover'||gridCheck||reorder||uncaptured
   ||fault==='page_roundtrip_before_recover'||(inputMapping&&!closedInput)||(outputMapping&&!cleanOutputPort)||listEdit||listUnedited;
  const duringRecovery=fault==='manual_input_before_close_confirmation'||fault==='own_dialog_close_then_input_before_close_confirmation'||fault==='own_editor_close_then_input_before_close_confirmation'||fault==='page_edit_before_close_confirmation'
   ||fault==='page_roundtrip_before_close_confirmation'||classRoundTrip||lateAutosync;
  const focusedCancel=fault==='focused_cancel_recovery';
  const decorateCancel=focusedCancel||fault==='manual_input_before_close_confirmation';
  // Live r03: release cancelled the retained lost-links question itself, then its
  // next guarded gesture compared against the closed question root.
  const ownEditor=['own_gesture_closes_retained_editor','own_editor_close_then_input_before_close_confirmation','editor_input_before_recover'].includes(fault);
  const ownDialogEdit=['own_dialog_close_then_input_before_close_confirmation','own_editor_close_then_input_before_close_confirmation'].includes(fault);
  const ownDialogClose=['own_gesture_closes_retained_dialog','own_gesture_closes_retained_editor'].includes(fault)||ownDialogEdit;
  const unchangedRecovery=fault==='unchanged_recovery'||focusedCancel||cleanOutputPort||closedInput||ownDialogClose&&!ownDialogEdit||(closedList||openList)&&!listEdit&&!listUnedited;
  const supportsRecovery=recoverEdited||earlyInput||beforeRecovery||duringRecovery||unchangedRecovery;
  const page=await browser.newPage();
  t.after(()=>page.close());
  const r=request(),prefix=r.workflow_ref.prefix;
  if(inputMapping)r.target.type='exports.text';
  r.workflow_ref={...r.workflow_ref,navigation_path:['Server','Package','Workflow'].map((label,i)=>({label,tid:prefix+';cnrNaviMode;b.s_'+i}))};
  const scope={document_id:r.document_id,workflow_ref:r.workflow_ref};
  const node={document_id:r.document_id,workflow_id:r.workflow_ref.workflow_id,node_id:'new'};
  const binding={...scope,node},wizardTid=prefix+';WizrdMCF';
  await page.route(origin+'/app',route=>route.fulfill({contentType:'text/html',body:
   '<div class="x-tab-active" data-tid="'+r.workflow_ref.tab_tid+'">tab</div>'
   +r.workflow_ref.navigation_path.map(({tid,label})=>'<span data-tid="'+tid+'">'+label+'</span>').join('')
   +'<div style="display:none" data-tid="'+prefix+';ModelForm;cmpDiagram"></div>'
   +'<div id="wizard" data-tid="'+wizardTid+'"><div id="screen">Settings <input id="condition" value="17"></div></div>'
   +(surface==='dialog'?'<div id="dialog" class="x-window" role="dialog">Confirmation'+(ownEditor?'<input id="column-name" value="Price">':'')+'</div>':'')
   +(closedList||openList?'<div id="list" data-tid="'+wizardTid+';EnrichDataWizard;grdEnrichData;grd-1;tbl;celleditor;cbx;boundlist">Индекс</div>':''),
  }));
  await page.goto(origin+'/app');
  if(lateAutosync)await page.locator('#wizard').evaluate(root=>{
   const button=document.createElement('button');
   button.dataset.tid=root.dataset.tid+';DerivedDataSourceOutputSocketWizard;btnAutoSyncThroughColumns';
   button.className='x-btn-pressed';button.textContent='Auto sync';root.append(button);
  });
  if(roundTrip)await page.locator('#wizard').evaluate((root,classRoundTrip)=>{
   if(classRoundTrip)document.head.insertAdjacentHTML('beforeend','<style>.x-hidden-display{display:none}</style>');
   const hidden=classRoundTrip?'class="x-hidden-display"':'hidden';
   root.insertAdjacentHTML('beforeend','<div id="second-page" '+hidden+'><input id="second-condition" value="17"></div>');
  },classRoundTrip);
  const editOtherPage=()=>page.locator('#wizard').evaluate((root,classRoundTrip)=>{
   const first=root.querySelector('#screen'),second=root.querySelector('#second-page');
   const show=(page,visible)=>{
    if(classRoundTrip)page.classList.toggle('x-hidden-display',!visible);
    else page.hidden=!visible;
   };
   show(first,false);
   show(second,true);
   second.querySelector('input').value='42';
   show(first,true);
   show(second,false);
  },classRoundTrip);
  if(uncaptured)await page.locator('#screen').evaluate((screen,password)=>{
   if(password)screen.insertAdjacentHTML('beforeend','<input type="password">');
   else screen.insertAdjacentHTML('beforeend','<table><tbody>'+'<tr class="x-grid-row"><td>Field</td></tr>'.repeat(513)+'</tbody></table>');
  },fault==='password_before_recover');
  if(gridCheck||reorder)await page.locator('#screen').evaluate(screen=>{
   screen.insertAdjacentHTML('beforeend','<table><tbody><tr class="x-grid-row"><td>First</td><td><button class="x-grid-checkcolumn">Use</button></td></tr><tr class="x-grid-row"><td>Second</td></tr></tbody></table>');
   const check=screen.querySelector('.x-grid-checkcolumn');
   check.onclick=()=>check.classList.toggle('x-grid-checkcolumn-checked');
  });
  const editCondition=()=>page.locator('#condition').evaluate((input,changePage)=>{
   if(changePage){
    const newField=input.cloneNode();
    input.replaceWith(newField);
    input=newField;
   }
   input.value='42';
  },pageEdit);
  if(earlyCheckbox)await page.locator('#screen').evaluate(screen=>{
   const owner=document.createElement('div'),input=document.createElement('input');
   owner.id='flag';input.type='button';input.setAttribute('role','checkbox');input.className='x-form-checkbox';
   input.onclick=()=>owner.classList.toggle('x-form-cb-checked');owner.append(input);screen.append(owner);
  });
  if(supportsRecovery)await page.locator('#wizard').evaluate((root,{decorateCancel,ownDialogClose})=>{
   const close=document.createElement('button');
   close.id='cancel';close.textContent='Cancel';root.append(close);
   if(decorateCancel)close.addEventListener('focus',()=>close.classList.add('x-btn-focus'));
   close.onclick=()=>{
    if(ownDialogClose)document.querySelector('#dialog')?.remove();
    const dialog=document.createElement('div');dialog.id='confirm-close';dialog.setAttribute('role','dialog');
    const yes=document.createElement('button');yes.id='yes';yes.textContent='Да';
    yes.onclick=()=>{dialog.remove();globalThis.returnToGraph(false,false);};
    const no=document.createElement('button');no.id='no';no.textContent='Нет';no.onclick=()=>dialog.remove();
    dialog.append(yes,no);document.body.append(dialog);
   };
  },{decorateCancel,ownDialogClose});
  await page.evaluate(({binding,build,sessionId,portDirection})=>{
   class PackageTreeNode {}
   class WorkFlowTreeNode {}
   class ModelNodeTreeNode {}
   class ModelForm {}
   class WizardModelComponentForm {}
   const tab=document.querySelector('.x-tab-active'),root=document.querySelector('#wizard');
   const pkg=Object.assign(new PackageTreeNode(),{Package:{},PackageName:'Draft',HasRunningNodes:()=>false});
   const owner=Object.assign(new WorkFlowTreeNode(),{ParentNode:pkg});
   const node=Object.assign(new ModelNodeTreeNode(),{ParentNode:owner,FGuid:binding.node.node_id,FModelNode:{}});
   const model=Object.assign(new WizardModelComponentForm(),{FModelNode:node.FModelNode,FView:{el:{dom:root}}});
   const card={Controller:{Node:{data:{node}},FController:model}};
   const connection={Connected:true,UserName:'test',Session:{IsPackageModified:async()=>true}};
   globalThis.bg={app:{Version:build,PackageTreeNode,WorkFlowTreeNode,ModelNodeTreeNode,ModelForm,
    Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>card}}}}}}};
   globalThis.__loginomDockPreparationV1={document,id:binding.document_id,receipts:new Map([['prepare',{
    phase:'verified',workflowId:binding.workflow_ref.workflow_id,tab,packageNode:pkg,nodeTargetWorkflowNode:owner,
    request:JSON.stringify({session:sessionId}),crumbs:binding.workflow_ref.navigation_path,
    stepSession:{connection,nativeSession:connection.Session,account:connection.UserName},
   }]])};
   if(portDirection){
    class ModelInputPortsTreeNode {}
    class ModelOutputPortsTreeNode {}
    class ModelPortTreeNode {}
    class WizardTreeNode {}
    Object.assign(bg.app,{ModelInputPortsTreeNode,ModelOutputPortsTreeNode,ModelPortTreeNode,WizardTreeNode});
    const input=portDirection==='input';
    const Group=input?ModelInputPortsTreeNode:ModelOutputPortsTreeNode;
    const group=Object.assign(new Group(),{ParentNode:node});
    const portData={},portTree=Object.assign(new ModelPortTreeNode(),{ParentNode:group,FModelNodePort:portData,FIndex:0});
    card.Controller.Node.data.node=Object.assign(new WizardTreeNode(),{ParentNode:portTree});
    delete model.FModelNode;
    const enginePort={};
    if(input)model.FModelSocket=enginePort;
    else model.FModelEnginePort=enginePort;
    const nativeNode={FGuid:node.FGuid,data:node.FModelNode};
    const port={FGuid:'port-guid',data:portData,parent:nativeNode,FPortIndex:0};
    globalThis.__loginomDockPreparationV1[input?'inputPortOpenReceipts':'outputPortOpenReceipts']=new Map([['apply:n1',{
     document_id:binding.document_id,workflow_id:binding.workflow_ref.workflow_id,node_id:node.FGuid,direction:portDirection,phase:'verified',
     operation_id:'apply:n1',portIndex:0,nativeIndex:0,portGuid:port.FGuid,port,portData,portTree,nodeTree:node,
     node:nativeNode,nodeData:nativeNode.data,workflow:owner,packageNode:pkg,wizard:model,wizardRoot:root,enginePort,
    }]]);
   }
   globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')]={
    document,epoch:'ui-doc',ids:new WeakMap([[tab,'tab'],[root,'wizard'],[document.querySelector('#screen'),'screen']]),
    refs:new Map([['screen',new WeakRef(document.querySelector('#screen'))]]),
    captureMutations(records){this.revision+=records.length;},revision:0,
   };
   const ui=globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')];
   ui.observer=new MutationObserver(records=>ui.captureMutations(records));
   ui.observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
   const dialog=document.querySelector('#dialog');if(dialog){ui.ids.set(dialog,'dialog');ui.refs.set('dialog',new WeakRef(dialog));}
   const list=document.querySelector('#list');if(list){ui.ids.set(list,'list');ui.refs.set('list',new WeakRef(list));}
   globalThis.changeOwner=()=>{node.FGuid='other';};
   globalThis.remountWizard=()=>{const replacement=root.cloneNode(true);root.replaceWith(replacement);model.FView.el.dom=replacement;};
   globalThis.reopenManualWizard=()=>{
    const replacement=root.cloneNode(true);
    root.replaceWith(replacement);
    card.Controller.FController=Object.assign(new WizardModelComponentForm(),{FModelNode:node.FModelNode,FView:{el:{dom:replacement}}});
    ui.ids.set(replacement,'manual-wizard');
    replacement.querySelector('input').value='42';
   };
   globalThis.returnToGraph=(nodeRemoved,keepDraft=true)=>{
    const graph=document.querySelector('[data-tid$=";cmpDiagram"]');
    graph.toggleAttribute('data-node-present',!nodeRemoved);
    if(!nodeRemoved&&keepDraft)graph.dataset.savedCondition=root.querySelector('#condition').value;
    graph.style.cssText='width:100px;height:100px';
    const diagram={FmxGraph:{container:graph}};
    if(portDirection==='input'&&!nodeRemoved){
     const body=document.createElement('span');
     body.textContent='Export';body.setAttribute('data-tid','export-node');graph.append(body);
     diagram.FNodes={FCollection:[{FGuid:node.FGuid,FLocked:false}]};
     diagram.FmxGraph.view={getState:()=>({shape:{node:body}})};
    }
    card.Controller.FController=Object.assign(new ModelForm(),{FDiagram:diagram});
    root.remove();
   };
   globalThis.replaceWizardController=()=>{
    card.Controller.FController=Object.assign(new WizardModelComponentForm(),{FModelNode:node.FModelNode,FView:{el:{dom:root}}});
   };
  },{binding,build,sessionId,portDirection});
  const runCode=code=>vm.runInNewContext('('+code+')')(page);
  let openReceipt,reads=0,onSettledGraph=false,mappingInspections=0;
  const observations=[];
  const f=fixture({execute:runCode,retainedWorkspace:{origin,pathname:'/app',sessionId,expectedBuild:build},wrapDrivers:(ctx,drivers)=>{
   f.handler.configure=async()=>{
    if(outputMapping)return {verified:true,cleanup_complete:true,effect_possible:false};
    const id='apply:n2',action_key='ui.act';
    const outcome={operation_id:id,action_key,status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
    const result=await ctx.execute(withBrowserReceipt(`(async()=>{
      await page.evaluate(()=>{ document.querySelector('#condition').value='configured'; });
      return ${JSON.stringify(outcome)};
    })()`,ctx.receiptOptions(id,action_key,'configure')));
    if(result.status!=='SUCCEEDED')throw Error(result.error.message);
    f.calls.push('configure');
    return {verified:true,cleanup_complete:true,effect_possible:true};
   };
   let samples=0,releaseGestures=0;
   const channel={
    async observe({ready}){
     const opened=await page.locator('#wizard').count()===1;
     const confirming=await page.locator('#confirm-close').count()===1;
     const snapshot={wizard:opened?{status:'observed',root_tid:wizardTid,root_ref:'wizard',stage:inputMapping?'input_mapping':'text_import_format',owner_context:{status:'observed'}}:{status:'absent'},
      prepared_node_context:{...node,verified:true,surface:opened?'wizard':'graph',locked:false,
       ...(inputMapping&&opened?{input_port:(await readPreparedNodeContext(page,binding)).input_port}:{})},
      ui:{masks:[],dialogs:confirming?[{ref:'confirm-close',title:'Подтвердить',text:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'}]:[],
       elements:confirming?[['yes','Да'],['no','Нет']].map(([ref,label])=>({tid:'msgbox;tlb;'+ref,ref,label,signature:{dialog_ref:'confirm-close'},allowed_actions:['click']}))
        :opened?[{tid:wizardTid+';btnClose',ref:'cancel',allowed_actions:['click']}]:[]}};
     assert.equal(ready(snapshot),true);
     return snapshot;
    },
    async reconcileInputPortOpening(reference,opening,{release=false}={}){
     assert.equal(reference.operation_id,openReceipt.operation_id);
     assert.equal(opening.port_guid,'port-guid');
     assert.equal(await page.locator('#wizard').count(),release?0:1);
     return {...node,...opening,opening_operation_id:reference.operation_id,surface:release?'graph':'wizard',
      ...(release?{phase:'released'}:{})};
    },
    async perform({ready,resolve,initialObservation}){
     assert.equal(ready(initialObservation),true);
     const action=resolve(initialObservation);
     const expected=initialObservation.ui.dialogs.length?{verb:'confirm_wizard_close',ref:'yes'}:{verb:'click',ref:'cancel'};
     assert.deepEqual(action,expected);
     if(focusedCancel&&action.ref==='yes'){
      assert.equal(await page.locator('#cancel.x-btn-focus').count(),1);
      assert.equal(await page.locator('#condition').inputValue(),'17');
     }
     if(duringRecovery&&action.ref==='yes'){
      if(lateAutosync)await page.getByText('Auto sync').evaluate(button=>button.classList.remove('x-btn-pressed'));
      else if(roundTrip)await editOtherPage();
      else await editCondition();
     }
     const id='apply:release'+(++releaseGestures),action_key='ui.act';
     const outcome={operation_id:id,action_key,action_revision:'1',phase:'observed',
      status:'SUCCEEDED',cleanup_complete:true,effect_possible:true,output:{},error:null,trace:[]};
     const result=await ctx.execute(withBrowserReceipt(`(async()=>{
       await page.locator(${JSON.stringify('#'+action.ref)}).click();
       return ${JSON.stringify(outcome)};
     })()`,ctx.receiptOptions(id,action_key,'release:'+action.ref)));
     if(result.status!=='SUCCEEDED')throw Error(result.error.message);
     if(action.ref==='yes')onSettledGraph=true;
    },
   };
   const stopAtWizard=async()=>{
    if(!mappingPhase)f.calls.push('open');
    const ref={id:'apply:n1',signature:'sig',operation_id:'apply:n1',action_key:portDirection?'node.'+portDirection+'_port.open.internal':'ui.act'};
    const options=ctx.receiptOptions(ref.id,ref.action_key,ref.signature);
    const prepared=await readPreparedNodeContext(page,binding);
    assert.equal(prepared.surface,'wizard');
    if(portDirection)assert.equal(prepared[portDirection+'_port']?.opening_operation_id,ref.operation_id);
    const listRoot={ref:'list',identity:{anchor_tid:wizardTid+';EnrichDataWizard;grdEnrichData;grd-1;tbl;celleditor;cbx;boundlist',path:[]}};
    const output=portDirection?{...node,verified:true,...prepared[portDirection+'_port']}
     // As live: the Escape that closed the list leaves only a roots read, without a tab ref or listed windows.
     :closedList?{prepared_node_context:prepared,dom_epoch:{document:'ui-doc'},observation_kind:'roots',
      wizard:{status:'observed',root_ref:'wizard'},ui:{elements:[],dialogs:[],masks:[],truncated:{dialogs:true,masks:true}}}
     :{prepared_node_context:prepared,dom_epoch:{document:'ui-doc'},active_tab_ref:'tab',
     wizard:{status:'observed',root_ref:'wizard'},ui:{dialogs:surface==='dialog'?[{ref:'dialog'}]:[],masks:[]},
     ...(surface==='nested'?{observation_root:{ref:'screen'}}:ownEditor?{observation_root:{ref:'dialog'}}:openList?{observation_root:listRoot}:{})};
    openReceipt={operation_id:ref.id,action_key:ref.action_key,action_revision:'1',phase:portDirection?'port_open':'observed',
     status:stoppedOpening?'AMBIGUOUS':'SUCCEEDED',cleanup_complete:!stoppedOpening,effect_possible:true,
     output:stoppedOpening?{verified:false,effect_possible:true,cleanup_complete:false}:output,
     error:stoppedOpening?{code:'OUTPUT_PORT_OPEN_UNCONFIRMED',message:'Port opening response interrupted'}:null,
     trace:stoppedOpening?[{event:'input_port_reserved',native_index:0,port:0,port_guid:output.port_guid},
      {event:'input_port_open_issued'},{event:'input_port_open_returned'}]
      :closedList?[{event:'ui_gesture_applied',...(listClick?{verb:'click'}:{verb:'press',key:'Escape'})},{event:'ui_root_closed_after_gesture',verification_required:true,...(listElsewhere?{}:{closed_root:'list_option'})}]:[]};
    await runCode(withBrowserReceipt(closedList?`(async()=>{await page.locator('#list').evaluate(list=>list.remove());return ${JSON.stringify(openReceipt)};})()`
     :'('+JSON.stringify(openReceipt)+')',options));
    // The Enrich procedure saw its configuration change around its own Escape.
    if(listRefused)ctx.operation.refuseRetainedDraft?.('enrich_configuration_changed');
    if(lostOpening){
     ctx.operation.transportUncertain=true;
     ctx.operation.cleanupConfirmed=false;
     throw Error('MCP error -32001: Request timed out');
    }
    const error=Error(inputMapping?'Export input has missing fields':outputMapping?'Required output field Cluster cannot be excluded':'UI_EPOCH_CHANGED');
    error.receipt={error:{code:inputMapping?'MISSING_EXPORT_INPUT':outputMapping?'REQUIRED_OUTPUT_FIELD':'UI_EPOCH_CHANGED'}};throw error;
   };
   const release=(verify,signal)=>verify({operation:ctx.operation,channel,readReceipt:ctx.readReceipt,deadline:Date.now()+10000,signal});
   return {...drivers,...(supportsRecovery?{releasePending:(_state,{signal})=>release(releasePendingNode,signal)}:{}),
    ...(inputMapping?{recoveryReleasePending:(_state,{signal})=>release(verifyRecoveredPendingNode,signal)}:{}),
    ...(mappingPhase?{mapPorts:(_mapping,{receipt_id})=>receipt_id==='apply:'+mappingPhase?stopAtWizard():drivers.mapPorts(),
     [inputMapping?'inspectInputMapping':'inspectOutputMapping']:async()=>{
      mappingInspections++;
      return {available:false,phase:mappingPhase,reason:'No completed Done receipt'};
     }}:{openWizard:stopAtWizard}),
    verifyPendingOpen:()=>inspectPendingWizardOpen({operation:ctx.operation,checkpoint:{step:0},now:Date.now,
   channel:{lastPreparedStep:{step:1,internal_operation_id:'apply:n1',signature:'sig',action:{verb:'begin_wizard'}},
    observe:async()=>{
     if(++samples===2&&lateInput)await page.locator('#condition').evaluate(input=>{input.value='42';});
     return {wizard:{status:'observed',owner_context:{status:'observed'}},prepared_node_context:await readPreparedNodeContext(page,binding)};
    }},
   readReceipt:async()=>({state:'completed',receipt:openReceipt})})};
  }});
  if(inputMapping)f.handlers.set(r.target.type,f.handler);
  f.graph.workflow_ref=r.workflow_ref;
  const guard=createStepRetry({workspace:()=>scope,observe:async(scope,signal,id)=>{
   reads++;
   if(reads===2&&fault==='changed_during_check')await page.locator('#screen').evaluate(e=>{e.textContent='Other page';});
   if(reads===2&&(fault==='manual_input'||recoverEdited))await page.locator('#condition').evaluate(input=>{input.value='42';});
   const continuation=id&&f.runtime.stepContinuationWindow(id);
   const readSettledGraph=async(page,{request})=>({...request,complete:true,interaction_ready:true,links:[],foreign_links:[],
    nodes:await page.locator('[data-node-present]').count()===1
      ?[{ref:{document_id:request.document_id,workflow_id:request.workflow_ref.workflow_id,node_id:'new'},locked:false}]:[]});
   const value=await runCode(makeWorkspaceStepCode({loginomUrl:origin+'/app',build,sessionId,workflowRef:{...scope.workflow_ref,document_id:scope.document_id},
    types:{},readGraph:onSettledGraph?readSettledGraph:readGraph,inspectState:true,continuation}));
   observations.push(value.output);
   return value.output;
  },busy:()=>f.runtime.stepCheckBusy(),unsettled:()=>f.runtime.hasUnsettledWork(),
   receipt:id=>f.runtime.stepReceipt(id),rebound:id=>f.runtime.stepReboundScope(id),
   checkContinuation:(id,signal,graph)=>f.runtime.checkStepContinuation(id,signal,graph),
   markEditedDraft:f.runtime.markEditedDraft,isEditedDraft:f.runtime.isEditedDraft,settleEditedDraft:f.runtime.settleEditedDraft,
   inspectReleasedDraft:async(id,signal)=>({structuredContent:await f.runtime.inspect({operationId:id,signal,observeOnly:true})}),
   settleUnapplied:async()=>false,confirmedSave:()=>null,label:()=>r.target.label});
  const signal=AbortSignal.timeout(10000),args={operation_id:r.operation_id};
  const reply=structuredContent=>({structuredContent});
  const admitted=guard.admit('dock_node_apply',r);
  f.runtime.startNodeApply(r);
  const {outcome:stopped}=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:1000});
  assert.equal(stopped.output.pending_phase,mappingPhase??'open',JSON.stringify(stopped));
  assert.equal(stopped.error.message,lostOpening?'MCP error -32001: Request timed out'
   :inputMapping?'Export input has missing fields':outputMapping?'Required output field Cluster cannot be excluded':'UI_EPOCH_CHANGED');
  await guard.finish('dock_node_apply',r,reply(stopped),admitted.step,signal);
  if(deletedBeforeCheck){
   await page.locator('#condition').fill('42');
   await page.evaluate(()=>globalThis.returnToGraph(true));
   onSettledGraph=true;
   await assertManualRelease();
   return;
  }
  if(earlyCheckbox)await page.locator('#flag input').click();
  else if(gridCheck)await page.locator('.x-grid-checkcolumn').click();
  else if(reorder)await page.locator('tbody').evaluate(rows=>rows.append(rows.firstElementChild));
  else if(pageEdit&&(beforeRecovery||earlyPage))await editCondition();
  else if(roundTrip&&beforeRecovery)await editOtherPage();
  else if(fault==='editor_input_before_recover')await page.locator('#column-name').fill('Cost');
  else if(earlyInput||beforeRecovery&&!listUnedited)await page.locator('#condition').fill('42');
  if(openList)await page.locator('#list').evaluate(list=>list.remove());
  const recoveryArgs={...args,strategy:'abandon_operation',recovery_operation_id:'recover'};
  const recover=()=>f.runtime.recover(r.operation_id,{strategy:recoveryArgs.strategy,recoveryOperationId:recoveryArgs.recovery_operation_id,signal});
  if(beforeRecovery||duringRecovery){
   if(mappingPhase){
    const {output}=await f.runtime.inspect({operationId:r.operation_id,signal,observeOnly});
    if(observeOnly){
     assert.equal(mappingInspections,0);
     assert.equal(output.state,'pending');
    }
    if(!lostOpening)await assert.rejects(recover,/save or discard.*Loginom wizard/);
    assert.deepEqual(output.recovery_options,[]);
    assert.deepEqual(output.next_steps,[]);
    assert.match(output.next_step.instruction,/save or discard.*Loginom wizard.*Wait.*dock_operation_inspect.*same operation_id/);
    assert.deepEqual(output.retained_draft_check,{status:'changed',check:'wizard_input_event'});
    if(inputMapping){
     const repeated=await f.runtime.inspect({operationId:r.operation_id,signal,observeOnly});
     assert.deepEqual(repeated.output.recovery_options,[]);
     assert.deepEqual(repeated.output.next_steps,[]);
     assert.deepEqual(repeated.output.next_step,output.next_step);
     assert.deepEqual(repeated.output.retained_draft_check,output.retained_draft_check);
    }
   }else{
    await assert.rejects(recover,/save or discard.*Loginom wizard/);
    // The wizard snapshot itself refuses: it sees the edit, and it is never taken under a foreign window.
    if(listEdit||listUnedited)assert.deepEqual((await f.runtime.inspect({operationId:r.operation_id,signal})).output.retained_draft_check,
     {status:'changed',check:listEdit?'wizard_input_event':listUnderDialog?'snapshot_unavailable':listClick||listElsewhere?'snapshot_missing':'enrich_configuration_changed'});
   }
   assert.equal(await page.locator('#confirm-close').count(),duringRecovery?1:0);
   assert.equal(await page.locator('#condition').inputValue(),gridCheck||reorder||roundTrip||lateAutosync||listUnedited||fault==='editor_input_before_recover'?'17':'42');
   if(lateAutosync)assert.equal(await page.getByText('Auto sync').getAttribute('class'),'');
   if(roundTrip)assert.equal(await page.locator('#second-condition').inputValue(),'42');
   if(gridCheck)assert.equal(await page.locator('.x-grid-checkcolumn-checked').count(),1);
   if(reorder)assert.match(await page.locator('.x-grid-row').first().innerText(),/Second/);
   assert.ok(guard.admit('dock_node_resume',args).blocked);
   if(uncaptured||observeOnly||portDirection){
    await page.evaluate(discard=>globalThis.returnToGraph(false,!discard),discardInput);
    onSettledGraph=true;
    await assertManualRelease();
   }
   return;
  }
  if(unchangedRecovery){
   if(closedInput){
    await page.evaluate(()=>globalThis.returnToGraph(false,false));
    onSettledGraph=true;
   }
   const offered=(await f.runtime.inspect({operationId:r.operation_id,signal})).output;
   assert.ok(offered.recovery_options.includes('abandon_operation'),JSON.stringify(offered.retained_draft_check));
   const recovered=await recover();
   assert.equal(recovered.status,'SUCCEEDED');
   assert.equal(recovered.output.resolution,'released_after_proof');
   assert.equal(recovered.output.original_outcome.cleanup_complete,true);
   assert.equal(await page.locator('#wizard').count(),0);
   assert.equal(await page.locator('#confirm-close').count(),0);
   assert.equal(await page.locator('[data-saved-condition]').count(),0);
   const result=await guard.finish('dock_operation_recover',recoveryArgs,reply(recovered),undefined,signal);
   const checked=await guard.check(r.operation_id,signal);
   if(focusedCancel&&process.env.LOGINOM_DOCK_TEST_RELEASE_OUTPUT)
    await writeFile(process.env.LOGINOM_DOCK_TEST_RELEASE_OUTPUT,JSON.stringify({result,checked}));
   const step={outcome:'released',reason:'partial_effect',retryAvailable:false,persistence:'unknown',save:null};
   assert.equal(result.structuredContent.output.resolution,'released_after_proof');
   assert.deepEqual(result._meta.loginomFields.step,step);
   assert.equal(checked.state,'observed');
   assert.equal(checked.resumeAvailable,undefined);
   assert.deepEqual(checked.step,step);
   assert.ok(guard.admit('dock_action_run',{operation_id:'new-save',action_key:'package.save_checkpoint'}).step);
   return;
  }
  const inspect=await f.runtime.inspect({operationId:r.operation_id});
  assert.equal(inspect.output.next_steps.some(next=>next.tool==='dock_node_resume'),!earlyInput);
  if(earlyInput){
   let offered;
   if(path==='cli'){
    const checked=await guard.finish('dock_operation_inspect',args,
     {content:[{type:'text',text:JSON.stringify(inspect)}]},undefined,signal);
    const {output}=JSON.parse(checked.content[0].text);
    offered=output.recovery_options.includes('resume')||output.next_steps.some(next=>next.tool==='dock_node_resume');
   }else offered=(await guard.check(r.operation_id,signal)).resumeAvailable??false;
   const admission=guard.admit('dock_node_resume',args);
   let status='blocked';
   if(!admission?.blocked){
    f.runtime.startNodeApply(args,{resume:true,continuation:admission?.continuation});
    const {outcome}=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:3000});
    status=outcome?.status;
   }
   assert.deepEqual({offered,status,configured:f.calls.includes('configure'),value:await page.locator('#condition').inputValue()},
    {offered:false,status:'blocked',configured:false,value:earlyCheckbox?'17':'42'});
   if(earlyCheckbox)assert.equal(await page.locator('#flag').evaluate(e=>e.classList.contains('x-form-cb-checked')),true);
   await assertEditedRecoveryRefused();
   return;
  }
  if(fault==='foreign_node')await page.evaluate(()=>globalThis.changeOwner());
  if(fault==='remounted_wizard')await page.evaluate(()=>globalThis.remountWizard());
  if(fault==='foreign_dialog')await page.locator('#dialog').evaluate(e=>e.replaceWith(e.cloneNode(true)));
  if(path==='cli')await guard.finish('dock_operation_inspect',args,reply(inspect),undefined,signal);
  else {
   const result=await guard.check(r.operation_id,signal);
   if(fault&&!replaced&&!lateInput&&!afterCheck)assert.equal(result.resumeAvailable,undefined);
   else {
    assert.equal(result.resumeAvailable,true,JSON.stringify(observations));
    assert.deepEqual(result.window,{path:null,modified:true,nodeCount:null,linkCount:null});
    assert.equal(result.retryAvailable,false);
   }
  }
  if(recoverEdited){
   assert.ok(guard.admit('dock_node_resume',args).blocked);
   await assertEditedRecoveryRefused();
   await page.evaluate(deleted=>globalThis.returnToGraph(deleted),nodeRemoved);
   onSettledGraph=true;
   await assertManualRelease();
   return;
  }
  async function assertManualRelease(){
   if(path==='cli'||observeOnly){
    const inspected=await f.runtime.inspect({operationId:r.operation_id,signal,observeOnly});
    const checked=await guard.finish('dock_operation_inspect',args,reply(inspected),undefined,signal);
    assert.equal(checked.structuredContent.output.state,'resolved');
    assert.equal(checked.structuredContent.output.outcome.error.code,'RETAINED_DRAFT_CHANGED');
    assert.equal(checked._meta.loginomFields.step.outcome,'released');
   }else{
    const checked=await guard.check(r.operation_id,signal);
    assert.equal(checked.state,'observed');
    assert.equal(checked.step.outcome,'released');
    assert.equal(checked.step.reason,nodeRemoved?'node_removed':'partial_effect');
    assert.equal(checked.retryAvailable,false);
    assert.equal(checked.resumeAvailable,undefined);
   }
   assert.equal(f.runtime.hasUnsettledWork(),false);
   assert.equal(await page.locator('[data-tid$=";cmpDiagram"]').getAttribute('data-saved-condition'),nodeRemoved||discardInput?null:'42');
   if(nodeRemoved){
    const {output}=await f.runtime.inspect({operationId:r.operation_id});
    assert.equal(output.outcome.output.node,null);
    assert.match(output.outcome.output.next_step.instruction,/node is no longer/);
    assert.deepEqual(output.recovery_options,[]);
   }
   assert.ok(guard.admit('dock_node_resume',args).blocked);
   assert.ok(guard.admit('dock_node_apply',{...r,operation_id:'next'}).step);
  }
  async function assertEditedRecoveryRefused(){
   const inspected=await guard.finish('dock_operation_inspect',args,reply(await f.runtime.inspect({operationId:r.operation_id})),undefined,signal);
   assert.deepEqual(inspected.structuredContent.output.recovery_options,[]);
   assert.deepEqual(inspected.structuredContent.output.next_steps,[]);
   assert.match(inspected.structuredContent.output.next_step.instruction,/dock_operation_inspect.*same operation_id/);
   await assert.rejects(recover,/save or discard.*Loginom wizard/);
   assert.equal(await page.locator('#confirm-close').count(),0);
   assert.equal(await page.locator('#condition').inputValue(),earlyCheckbox?'17':'42');
  }
  const save={action_key:'package.save_checkpoint',operation_id:'save'};
  assert.ok(guard.admit('dock_action_run',save).blocked);
  assert.ok(guard.admit('dock_node_resume',{operation_id:'other'}).blocked);
  if(fault&&!replaced&&!lateInput&&!afterCheck){
   assert.ok(guard.admit('dock_node_resume',args).blocked);
   if(fault==='manual_input'){
    const revision=await page.evaluate(()=>globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')].revision);
    assert.equal(revision,observations[0].surface.revision);
    assert.equal(await page.locator('#condition').inputValue(),'42');
    // The conflict has already been observed. The user leaves the manual draft in place.
    const checkAgain=async()=>{
     if(path==='rpc')return (await guard.check(r.operation_id,signal)).resumeAvailable??false;
     const raw=await f.runtime.inspect({operationId:r.operation_id});
     const checked=await guard.finish('dock_operation_inspect',args,{content:[{type:'text',text:JSON.stringify(raw)}]},undefined,signal);
     const {output}=JSON.parse(checked.content[0].text);
     return output.internal_resume_available===true||output.next_steps.some(next=>next.tool==='dock_node_resume');
    };
    const offered=await checkAgain();
    const retry=guard.admit('dock_node_resume',args);
    let resumed='blocked';
    if(!retry?.blocked){
     f.runtime.startNodeApply(args,{resume:true,continuation:retry?.continuation});
     const {outcome}=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:3000});
     resumed=outcome?.status;
    }
    assert.deepEqual({
     offered,
     resumed,
     value:await page.locator('#condition').inputValue(),
    },{offered:false,resumed:'blocked',value:'42'});
    await page.locator('#condition').evaluate(input=>{input.value='17';});
    assert.equal(await checkAgain(),false);
    assert.ok(guard.admit('dock_node_resume',args).blocked);
   }else if(fault==='changed_during_check'){
    assert.equal(observations[0].status,'READY');
    assert.equal(observations[1].reason,'RETAINED_DRAFT_CHANGED');
   }else assert.deepEqual(observations.map(window=>window.status),['UNAVAILABLE']);
   assert.equal(f.calls.includes('configure'),false);
   return;
  }
  assert.equal(reads,2,JSON.stringify(observations));
  if(fault==='reopened_after_check')await page.evaluate(()=>globalThis.reopenManualWizard());
  if(fault==='controller_changed_after_check')await page.evaluate(()=>globalThis.replaceWizardController());
  if(afterCheck)await page.locator('#condition').evaluate(input=>{input.value='42';});
  const admission=guard.admit('dock_node_resume',args);
  assert.ok(admission?.continuation);
  assert.ok(guard.admit('dock_node_resume',args).blocked);
  assert.ok(guard.admit('dock_action_run',save).blocked);
  f.runtime.startNodeApply(args,{resume:true,continuation:admission.continuation});
  const {outcome:result,error}=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:3000});
  if(replaced||lateInput||afterCheck){
   assert.equal(result.status,'AMBIGUOUS');
   assert.match((error??result.error).message,/window or draft changed/);
   assert.equal(result.output.pending_phase,lateInput?'configure':'open');
   assert.equal(f.calls.includes('configure'),false);
   assert.equal(await page.locator('#condition').inputValue(),fault==='controller_changed_after_check'?'17':'42');
   const {output}=await f.runtime.inspect({operationId:r.operation_id});
   assert.ok(!output.recovery_options.includes('resume'));
   assert.ok(!output.next_steps.some(next=>next.tool==='dock_node_resume'));
   if(lateInput||afterCheck){
    await page.locator('#condition').evaluate(input=>{input.value='17';});
    assert.equal((await guard.check(r.operation_id,signal)).resumeAvailable,undefined);
    assert.ok(guard.admit('dock_node_resume',args).blocked);
   }
   assert.ok(guard.admit('dock_action_run',save).blocked);
   assert.equal(f.calls.filter(call=>call==='create').length,1);
   assert.equal(f.calls.filter(call=>call==='open').length,1);
   return;
  }
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
  assert.equal(f.calls.filter(call=>call==='create').length,1);
  assert.equal(f.calls.filter(call=>call==='open').length,1);
  await guard.finish('dock_node_resume',args,reply(result),undefined,signal);
  assert.ok(guard.admit('dock_action_run',save).step);
 });
});

test('sample refuses a changed document or disconnected session without restoring it, but a lost native read requires cleanup',async()=>{
 const origin='https://loginom.invalid',build='7.4.2',document_id='doc';
 const binding=createStorageBinding({sessionId:'worker',origin,build,documentId:document_id,account:'fixture',
  directories:{packages:'/fixture',inputs:'/fixture',exports:'/fixture'}});
 const nativePreparation={id:'foreign'};
 const connection={UserName:'fixture',Connected:true,FRemoteSession:{},FSession:{}};
 const form={FMapTree:{FServerConnection:connection,PackageNodes:{Count:0}},FReconnecting:false};
 const globals={location:{origin},document:{},__loginomDockPreparationV1:nativePreparation,
  Ext:{Msg:{cfg:{}}},
  bg:{app:{Version:build,Application:{FInstance:{FMainForm:form}}}}};
 const execution={verified:true,owner_verified:true,status:'completed',execution_id:'exec',process_id:'1',process_record_id:'row'};
 const node={document_id,workflow_id:'wf',node_id:'new',verified:true,surface:'graph'};
 const port={port:0,port_guid:'output',fresh:true,freshness_basis:'completed_execution_port_source',execution_id:'exec',
  schema:[{index:0,name:'value',type:'string'}],row_count:1,sample:[[{type:'string',is_null:false,value:'row'}]],
  sample_rows:1,sample_complete:true,precision:{numbers_verified:true,limitations:[],strings:'exact'}};
 let guardChecks=0,opens=0,restores=0,loseReply=false;
 const page={locator:selector=>({
  waitFor:async()=>{},count:async()=>1,isVisible:async()=>true,
  innerText:async()=>selector.includes('p.h;p.t')?'Восстановление сессии':
   selector.includes('tlb;yes')?'Восстановить':'Обнаружен разрыв связи. Восстановить сессию?',
  click:async()=>{restores++;},
 }),waitForFunction:async()=>{throw Error('recovery did not settle');},evaluate:async(fn,input)=>{
  if(input?.node)return node;
  if(input?.context)return {verified:true,ports:[{index:0,port_guid:port.port_guid,kind:'table',active:true}]};
  if(input?.decoder){
   opens++;
   if(loseReply)throw Error('Loginom account or document changed; prepare the workspace again');
   return {verified:true,cleanup_complete:true,output:port};
  }
  if(input?.mode)guardChecks++;
  return vm.runInNewContext('('+fn.toString()+')(input)',{...globals,input});
 }};
 const {runtime}=fixture({
  sampleRuntime:{nodeOutputRedactor:createRedactor(),nodeOutputPages:()=>[page],targetOrigin:origin,targetBuild:build},
  execute:async(code,{storageSession,onStorageIdentityRefusal}={})=>{
   if(code.includes('function closeClientErrorWindow'))throw Error('No window of the client is open');
   const run=vm.runInNewContext('('+withStorageIdentity(code,binding,storageSession,undefined,onStorageIdentityRefusal)+')');
   let response;
   try{response={content:[{type:'text',text:JSON.stringify(await run(page))}]};}
   catch(error){response={isError:true,content:[{type:'text',text:String(error)}]};}
   return parseCapabilityResult(response);
  },
  wrapDrivers:({operation},drivers)=>({...drivers,
   finish:async mode=>({verified:true,cleanup_complete:true,mode,execution_started:true,execution_id:'exec'}),
   waitExecution:async()=>({...execution,cleanup_complete:true}),
   readOutput:async()=>{
    operation.nodeOutputWitnesses.set(port.port_guid,{binding:{document_id,workflow_ref:workflow,node:{document_id,workflow_id:'wf',node_id:'new'}},
     request:{execution,port:0,sampleRows:1,requireExactNumbers:false}});
    return {verified:true,cleanup_complete:true,status:'complete',execution_id:'exec',evidence_ref:'fixture',ports:[port]};
   },
  }),
 });
 const args={...request(),finish:'execute',read:{ports:[0],sample_rows:1,require_exact_numbers:false}};
 const original=await runtime.runNodeApply(args);
 assert.equal(original.status,'SUCCEEDED',JSON.stringify(original.error));
 const receipt={operationId:args.operation_id,executionId:'exec',portGuid:port.port_guid};
 assert.equal(await runtime.readNodeOutput(receipt),null);
 assert.deepEqual([guardChecks,opens],[1,0]);
 assert.equal(runtime.hasUnconfirmedNodeOutputCleanup(),false);
 nativePreparation.id=document_id;
 const foreground=vm.runInNewContext('('+withStorageIdentity('async()=>true',binding)+')');
 assert.equal(await foreground(page),true);
 assert.deepEqual(JSON.parse(JSON.stringify(await runtime.readNodeOutput(receipt))),{rows:port.sample});
 assert.deepEqual([guardChecks,opens],[3,1]);
 connection.Connected=false;
 assert.equal(await runtime.readNodeOutput(receipt),null);
 assert.deepEqual([restores,opens,runtime.hasUnconfirmedNodeOutputCleanup()],[0,1,false]);
 connection.Connected=true;
 form.FReconnecting=true;
 assert.equal(await runtime.readNodeOutput(receipt),null);
 assert.deepEqual([restores,opens,runtime.hasUnconfirmedNodeOutputCleanup()],[0,1,false]);
 form.FReconnecting=false;
 assert.deepEqual(JSON.parse(JSON.stringify(await runtime.readNodeOutput(receipt))),{rows:port.sample});
 loseReply=true;
 assert.equal(await runtime.readNodeOutput(receipt),null);
 assert.equal(opens,3);
 assert.equal(runtime.hasUnconfirmedNodeOutputCleanup(),true);
 // A lost sample reply is its own signal: it never becomes unsettled write
 // work, so replies do not report recoveryPending and Host settles writes.
 assert.equal(runtime.hasUnsettledWork(),false);
 assert.equal(runtime.hasActiveWork(),false);
 assert.equal(await runtime.recheckNodeOutputCleanup(),false);
});

test('interrupting Wait does not cancel Apply or clear its busy signal',async()=>{
 const tracker=createProtectedOperation(undefined,'http://loginom.test');
 const invocation={turn:"assistant-apply",call:"call-apply"};
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 const f=fixture({protectOperation:id=>tracker.begin(id,invocation),wrapDrivers:(_context,drivers)=>({...drivers,mapPorts:async(mappings,ctx)=>{
  entered.resolve();await release.promise;return drivers.mapPorts(mappings,ctx);
 }})});
 assert.equal(f.runtime.startNodeApply(request()).state,'running');
 await entered.promise;
 assert.equal(tracker.snapshot().active,true);
 assert.equal((await f.runtime.waitNodeApply('apply',{timeoutMs:0})).state,'running');
 const updates=[];const unsubscribe=tracker.subscribe(update=>updates.push(update.active));
 const controller=new AbortController();
 const wait=f.runtime.waitNodeApply('apply',{timeoutMs:1000,signal:controller.signal});
 controller.abort();
 await assert.rejects(wait,{name:'AbortError'});
 assert.equal(tracker.snapshot().active,true);
 assert.deepEqual(tracker.snapshotForWork(),{...tracker.snapshot(),invocation});
 assert.equal(tracker.snapshot().invocation,undefined);
 release.resolve();
 const settled=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(settled.outcome.status,'SUCCEEDED');assert.equal(settled.cancel_requested,false);
 assert.deepEqual(updates,[true,false]);unsubscribe();
});

for (const [action, run] of [
 ['node.target', (runtime, {document_id, workflow_ref, target, inputs, operation_id}) =>
  runtime.runNodeTarget({document_id, workflow_ref, target, inputs}, {operationId: operation_id})],
 ['node.apply', (runtime, args) => runtime.runNodeApply(args)],
]) test(action+' can retry an operation refused before acquiring protection', async () => {
 const tracker = createProtectedOperation(undefined, 'http://loginom.test');
 const {runtime, graph} = fixture({protectOperation: tracker.begin});
 const args = request();
 const end = await tracker.begin('already-active');
 try {
  await assert.rejects(run(runtime, args), /protected Loginom operation is already active/);
  assert.equal(tracker.snapshot().operationId, 'already-active');
  assert.equal(tracker.snapshot().active, true);
  assert.deepEqual(graph.nodes, []);
  assert.equal(runtime.hasUnsettledWork(), false);
 } finally {
  end();
 }
 assert.equal((await run(runtime, args)).status, 'SUCCEEDED');
 assert.equal(graph.nodes.length, 1);
 assert.equal(tracker.snapshot().operationId, args.operation_id);
 assert.equal(tracker.snapshot().active, false);
});

for(const variant of ['absent','opened','missing-node','unknown-receipt','changed-graph','expired','journal'])test('open UI_EPOCH_CHANGED recovery: '+variant,async()=>{
 let context,checkpoint,opens=0,time=1000;
 const node={document_id:'doc',workflow_id:'wf',node_id:'new'};
 const step={step:1,internal_operation_id:'apply:n1',signature:'sig',action:{verb:'begin_wizard'}};
 const ref={id:step.internal_operation_id,signature:step.signature};
 const f=fixture({now:()=>time,wrapDrivers:(ctx,drivers)=>{
  context=ctx;
  return {...drivers,openWizard:async()=>{
   opens++;f.calls.push('open');if(opens>1)return {verified:true,cleanup_complete:true};
   checkpoint={graph:structuredClone(f.graph),step:0};ctx.operation.lastReceipt=ref;
   const error=Error('UI_EPOCH_CHANGED');error.receipt={error:{code:'UI_EPOCH_CHANGED'}};throw error;
  },verifyPendingOpen:state=>inspectPendingWizardOpen({operation:ctx.operation,checkpoint,now:()=>time,
   channel:{lastPreparedStep:step,observe:async()=>({wizard:variant==='opened'?{status:'observed',owner_context:{status:'observed'}}:{status:'absent'},
    prepared_node_context:{...node,verified:variant!=='missing-node',surface:variant==='opened'?'wizard':'graph'}})},
   readGraph:async()=>{assert.notEqual(variant,'opened','Graph DOM is hidden by the wizard');return f.graph;},configurationObservation:{},readReceipt:async()=>({state:variant==='unknown-receipt'?'pending':'completed',
    receipt:{operation_id:ref.id,action_key:'ui.act',status:variant==='opened'?'SUCCEEDED':'NOT_APPLIED',cleanup_complete:true,
     effect_possible:variant==='opened',error:variant==='opened'?null:{code:'UI_EPOCH_CHANGED'}}})})};
 }});
 f.drivers.finish=async mode=>{f.calls.push('finish');return {verified:true,cleanup_complete:true,mode,execution_id:'exec'};};
 f.drivers.waitExecution=async()=>{f.calls.push('execute');return {verified:true,cleanup_complete:true,status:'completed',execution_id:'exec'};};
 f.drivers.readOutput=async()=>({verified:true,cleanup_complete:true,status:'complete',execution_id:'exec',evidence_ref:'evidence',ports:[]});
 const r=request();r.finish='execute';
 await f.runtime.startNodeApply(r);const stopped=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(stopped.outcome.status,'AMBIGUOUS');assert.equal(stopped.outcome.output.pending_phase,'open');
 const deadlines=[context.operation.nodeApply.deadline,context.operation.nodeApply.configure_deadline,context.operation.nodeApply.pending.deadline];
 assert.deepEqual((await f.runtime.inspect({operationId:'apply'})).output.recovery_options,['resume']);
 if(variant==='missing-node')f.graph.nodes=[];
 if(variant==='changed-graph')f.graph.links.push({source:'foreign',target:'new',input:0});
 if(variant==='expired')time=40000;
 if(variant==='journal')f.failRecord('node_open_recovery_checked');
 // The step guard admits the offered continuation; resume itself refuses an unproven boundary.
 assert.equal(!!await f.runtime.checkStepContinuation('apply',AbortSignal.timeout(1000)),variant!=='expired');
 f.runtime.startNodeApply({operation_id:'apply'},{resume:true});const resumed=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 if(['absent','opened'].includes(variant)){
  assert.equal(resumed.outcome.status,'SUCCEEDED',JSON.stringify(resumed));assert.equal(opens,variant==='opened'?1:2);
  assert.equal(f.calls.filter(c=>c==='create').length,1);assert.equal(f.calls.filter(c=>c==='mapping').length,2);
  assert.equal(f.calls.filter(c=>c==='configure').length,1);assert.equal(f.calls.filter(c=>c==='execute').length,1);
  assert.deepEqual([context.operation.nodeApply.deadline,context.operation.nodeApply.configure_deadline],deadlines.slice(0,2));
  assert.equal(f.events.find(e=>e.phase==='node_phase_completed'&&e.receipt.phase==='open').receipt.value.verified,true);
 }else{
  assert.equal(resumed.outcome.status,'AMBIGUOUS');assert.equal(opens,1);assert.ok(!f.calls.includes('configure'));assert.ok(!f.calls.includes('execute'));
  assert.throws(()=>f.runtime.assertPreparationAllowed());
 }
});
for(const action of ['resume','release'])test('inspect and '+action+' a retained variable mapping under stricter admission',async()=>{
 const node={document_id:'doc',workflow_id:'wf',node_id:'saved'};
 let opens=0;
 const f=fixture({wrapDrivers:(_context,drivers)=>({...drivers,
  async openWizard(){
   if(++opens===1)throw Object.assign(Error('original opening reply lost'),{receipt:{status:'AMBIGUOUS'}});
   return {verified:true,cleanup_complete:true};
  },
  async verifyPendingOpen(){
   return {wizard_open:false,verified:true,cleanup_complete:true,effect_possible:false};
  },
  async releasePending(){
   return {verified:true,cleanup_complete:true,node_context:node,cleanup:{wizard_closed:true}};
  },
 })});
 f.graph.nodes.push({ref:node,type:'imports.text',label:'Saved',inputs:[],outputs:[0]});
 f.handler.variable_inputs={variables:[0]};
 const r={...request(),target:{kind:'existing',type:'imports.text',ref:node},
  mappings:[{kind:'variables',direction:'input',port:0}]};
 f.runtime.startNodeApply(r);
 const stopped=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:1000});
 assert.equal(stopped.outcome.output.pending_phase,'open');

 // Model a stored request whose mapping was accepted before tighter admission.
 f.handler.variable_inputs={};
 f.handler.validate=(_parameters,_mode,req)=>assert.deepEqual(req.mappings,[]);
 assert.throws(()=>f.runtime.startNodeApply({...r,operation_id:'fresh'}),/Unsupported mapping/);
 const inspected=await f.runtime.inspect({operationId:r.operation_id});
 assert.equal(inspected.output.state,'pending');
 if(action==='resume'){
  f.runtime.startNodeApply({operation_id:r.operation_id},{resume:true});
  const resumed=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:1000});
  assert.equal(resumed.outcome.status,'SUCCEEDED',JSON.stringify(resumed.error??resumed.outcome.error));
  assert.equal(opens,2);
 }else{
  const released=await f.runtime.recover(r.operation_id,{strategy:'abandon_operation',recoveryOperationId:'release'});
  assert.equal(released.status,'SUCCEEDED');
  assert.equal(released.output.original_outcome.error.code,'NODE_OPERATION_RELEASED');
  assert.equal(released.output.original_outcome.cleanup_complete,true);
  assert.equal(opens,1);
 }
 assert.ok(!f.calls.includes('create'));
});

test('node drivers carry plain observations and typed outcomes through the real bridge parser',async()=>{
 let observed;
 const f=fixture({execute:async code=>{
  const value=await vm.runInNewContext('('+code+')(null)');
  return parseCapabilityResult({content:[{type:'text',text:JSON.stringify(value)}]});
 },wrapDrivers:(context,drivers)=>({...drivers,verifySource:async()=>{
  observed=await context.execute('async page => ({native_columns:["Id"],count:0})');
  const domain=await context.execute('async page => ({status:"NOT_APPLIED",effect_possible:false,cleanup_complete:true})');
  assert.equal(domain.status,'NOT_APPLIED');
  return {verified:true,cleanup_complete:true,effect_possible:false};
 }})});
 const result=await f.runtime.runNodeApply(request());assert.equal(result.status,'SUCCEEDED');
 assert.deepEqual(observed,{native_columns:['Id'],count:0});
});
test('read-only target refusal is NOT_APPLIED with confirmed cleanup and no graph retry',async()=>{
 const f=fixture();f.adapter.observe=async()=>{throw Error('Prepared workflow changed');};
 const result=await f.runtime.runNodeApply(request());
 assert.equal(result.status,'NOT_APPLIED');assert.equal(result.effect_possible,false);assert.equal(result.cleanup_complete,true);
 assert.equal(result.output.node,null);assert.deepEqual(f.calls,['source']);
 assert.ok(f.events.some(e=>e.phase==='node_phase_refused'&&e.receipt.phase==='target'&&e.receipt.effect_possible===false));
 const count=f.calls.length;await f.runtime.runNodeApply(request());assert.equal(f.calls.length,count);
});
test('occupied existing export explains upstream recovery without duplicating the export or replacing its input',async()=>{
 for(const variant of ['different source','different output','same connection','preserve input']){
  const f=fixture(),ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
  f.handlers.set('exports.text',f.handler);
  f.graph.nodes.push({ref:ref('source'),type:'imports.text',label:'Source',position:{x:96,y:96},inputs:[],outputs:[0,1]},
   {ref:ref('other'),type:'imports.text',label:'Other',position:{x:96,y:256},inputs:[],outputs:[0]},
   {ref:ref('export'),type:'exports.text',label:'Saved export',position:{x:320,y:96},inputs:[0],outputs:[]});
  f.graph.links.push({source:'source',output:0,target:'export',input:0});
  const before=structuredClone(f.graph),r=request();
  r.target={kind:'existing',type:'exports.text',ref:ref('export')};
  r.inputs=variant==='preserve input'?[]:[{source:ref(variant==='different source'?'other':'source'),output:variant==='different output'?1:0,input:0}];
  const outcome=await f.runtime.runNodeApply(r),conflict=variant.startsWith('different');
  const reply=compactNodeResult({operation_id:r.operation_id,state:'settled',outcome});
  assert.deepEqual(f.graph,before);assert.ok(!f.events.some(e=>e.phase==='node_target_effect_prepared'));
  if(conflict){
   assert.equal(reply.status,'NOT_APPLIED');assert.equal(reply.effect_possible,false);assert.equal(reply.cleanup_complete,true);
   assert.equal(reply.error.code,'NODE_APPLY_STOPPED');
   assert.match(reply.error.message,/Requested input is occupied by an unowned link/);
   assert.match(reply.error.message,/does not replace existing connections/);
   assert.match(reply.error.message,/correct the existing upstream chain/);
   assert.match(reply.error.message,/same Export with inputs:\[\].*NEW operation_id/);
   assert.match(reply.error.message,/Do not create a second Export/);
   assert.ok(!reply.error.message.includes('target.kind:"new"'));
   assert.match(reply.error.message,/different destination.*new Export/);
   assert.match(reply.next_step.instruction,/No node mutation or browser recovery is required/);
   assert.deepEqual(f.calls,['source']);
   assert.equal((await f.runtime.runNodeApply(r)).error.message,outcome.error.message);
   assert.deepEqual(f.calls,['source']);
  }else{
   assert.equal(reply.status,'SUCCEEDED',JSON.stringify(reply));assert.equal(reply.error,null);
   assert.ok(f.calls.includes('configure'));assert.ok(!JSON.stringify(reply).includes('target.kind:"new"'));
  }
 }
});
test('lost target mutation response retains ambiguity and pending cleanup',async()=>{
 const f=fixture();f.adapter.mutate=async()=>{throw Error('lost gesture response');};
 const result=await f.runtime.runNodeApply(request());
 assert.equal(result.status,'AMBIGUOUS');assert.equal(result.effect_possible,true);assert.equal(result.cleanup_complete,false);
 assert.ok(!f.events.some(e=>e.phase==='node_phase_refused'));
});
test('apply owns the accepted graph driver, inspect and replay under one ID',async()=>{
 const f=fixture(),result=await f.runtime.runNodeApply(request());
 assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.node.node_id,'new');assert.equal(result.output.output.status,'not_refreshed');
 assert.deepEqual(f.calls,['source','create','mapping','open','configure','mapping','finish']);
 assert.ok(f.events.some(e=>e.phase==='node_target_checkpoint'&&e.operation_id==='apply'));
 assert.ok(f.events.some(e=>e.phase==='node_checkpoint'&&e.operation_id==='apply'));
 assert.equal((await f.runtime.inspect({operationId:'apply'})).output.state,'resolved');
 const count=f.calls.length;assert.deepEqual(await f.runtime.runNodeApply(request()),result);assert.equal(f.calls.length,count);
 f.runtime.assertPreparationAllowed();assert.ok(!f.runtime.tools.some(t=>t.name.includes('node_apply')));
});
test('add_only creates any admitted palette type through the graph without a configuration handler',async()=>{
 const f=fixture({wrapDrivers:()=>{throw Error('Configuration driver must not be constructed');}});
 const args={...request(),target:{...request().target,type:'transform.sorting'},mode:'add_only',
  finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false}};
 await f.runtime.startNodeApply(args);
 const job=await f.runtime.waitNodeApply(args.operation_id,{timeoutMs:1000});
 assertJob(job);
 assert.equal(job.outcome.status,'SUCCEEDED',JSON.stringify(job.outcome));
 assert.equal(job.outcome.output.configuration.status,'not_requested');
 assert.deepEqual(job.outcome.output.node,{document_id:'doc',workflow_id:'wf',node_id:'new'});
 assert.deepEqual(f.calls,['create']);
 await f.runtime.startNodeApply(args);
 assert.deepEqual(f.calls,['create']);
});

function addOnlyWindowFixture(browserRecovery){
 const f=fixture({browserRecovery}),mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{
  await mutate(effect);
  if(effect.parameters.add_only){
   f.graph.nodes[0].locked=false;
   return {status:'AMBIGUOUS',cleanup_complete:false,add_only_window_pending:true,add_only_window_node_id:'new'};
  }
  return {status:'SUCCEEDED',cleanup_complete:true};
 };
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,
  document_id:'doc',workflow_ref:workflow});
 f.adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:false,
  receipt:{status:'AMBIGUOUS',cleanup_complete:false,add_only_window_pending:true,add_only_window_node_id:'new'}});
 return f;
}

for(const browserRecovery of [false,true])test('add_only pending window tells the user to close it, browser recovery='+browserRecovery,async()=>{
 const f=addOnlyWindowFixture(browserRecovery);
 let windowOpen=true;
 f.adapter.verifyAddOnlyCleanup=async()=>!windowOpen;
 const args={...request(),mode:'add_only'};
 await f.runtime.startNodeApply(args);
 const job=await f.runtime.waitNodeApply(args.operation_id,{timeoutMs:1000});
 assertJob(job);
 assert.equal(job.outcome.status,'AMBIGUOUS');
 assert.equal(job.outcome.cleanup_complete,false);
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|uncertain/);
 assert.deepEqual((await f.runtime.inspect({operationId:args.operation_id})).output.recovery_options,['abandon_operation']);
 const early=await f.runtime.recover(args.operation_id,{strategy:'abandon_operation',recoveryOperationId:'early'});
 assert.equal(early.status,'AMBIGUOUS');
 assert.equal(early.output.next_step.tool,'dock_operation_inspect');
 assert.match(early.output.next_step.instruction,/ask the user to close/i);
 const waiting=await f.runtime.inspect({operationId:args.operation_id});
 assert.equal(waiting.output.next_steps[0].tool,'dock_operation_inspect');
 assert.ok(!waiting.output.next_steps.some(step=>step.tool==='dock_browser_recovery'));
 if(browserRecovery)assert.throws(()=>f.runtime.browserRecoveryBasis(args.operation_id),/No browser recovery trigger/);
 windowOpen=false;
 f.graph.nodes[0].ref.node_id='replacement';
 assert.equal((await f.runtime.recover(args.operation_id,{strategy:'abandon_operation',recoveryOperationId:'wrong-owner'})).status,'AMBIGUOUS');
 f.graph.nodes[0].ref.node_id='new';
 const afterClose=await f.runtime.inspect({operationId:args.operation_id});
 assert.ok(afterClose.output.recovery_options.includes('abandon_operation'));
 const released=await f.runtime.recover(args.operation_id,{strategy:'abandon_operation',recoveryOperationId:'release'});
 assert.equal(released.status,'SUCCEEDED',released.error?.message);
 assert.equal(released.output.original_outcome.output.node.node_id,'new');
 f.runtime.assertPreparationAllowed();
 assert.equal((await f.runtime.runNodeApply({...request(),operation_id:'new-action',
  target:{kind:'existing',type:'imports.text',ref:{document_id:'doc',workflow_id:'wf',node_id:'new'}}})).status,'SUCCEEDED');
 assert.equal(f.calls.filter(name=>name==='create').length,1);
});

test('add_only reload clears stale window advice across release, inspect and browser recovery',async()=>{
 const f=addOnlyWindowFixture(true);
 const args={...request(),mode:'add_only'};
 await f.runtime.startNodeApply(args);
 const {outcome}=await f.runtime.waitNodeApply(args.operation_id,{timeoutMs:1000});
 assert.equal(outcome.status,'AMBIGUOUS');
 assert.equal(outcome.cleanup_complete,false);

 let workflowChecks=0;
 f.adapter.verifyWorkflow=async()=>{
  workflowChecks++;
  return parseCapabilityResult({isError:true,content:[{type:'text',
   text:'Loginom account or document changed; prepare the workspace again'}]});
 };
 const refused=await f.runtime.recover(args.operation_id,{strategy:'abandon_operation',recoveryOperationId:'after-reload'});
 assert.equal(workflowChecks,1);
 assert.equal(refused.error.code,'NODE_RELEASE_REFUSED');
 assert.match(refused.error.message,/LOGINOM_IDENTITY_CHANGED/);
 assert.match(refused.output.user_action,/open the original scenario/i);
 assert.equal(refused.output.next_step,undefined);
 assert.equal(refused.output.original_operation_pending,true);

 const {output:inspection}=await f.runtime.inspect({operationId:args.operation_id});
 assert.throws(()=>f.runtime.browserRecoveryBasis(args.operation_id),/No browser recovery trigger/);
 const handoff=await f.runtime.browserRecoveryHandoff(args.operation_id);
 assert.deepEqual({next_steps:inspection.next_steps,handoff},{
  next_steps:[],
  handoff:{stopped:false,reason:'The original target receipt has no confirmed completion and cleanup'},
 });
 assert.deepEqual(inspection.recovery_options,[]);
 assert.equal(inspection.user_action,refused.output.user_action);
 assert.equal(f.runtime.hasUnsettledWork(),true);
 assert.deepEqual(f.calls,['create']);
});

test('validation and missing drivers cannot create a graph or journal effects',async()=>{
 const f=fixture();f.handler.validate=()=>{throw Error('unsupported schema')};await assert.rejects(f.runtime.runNodeApply(request()),/unsupported/);
 assert.equal(f.events.length,0);assert.equal(f.calls.length,0);
});

const admissionHandlers=createCandidateNodeSupport({}).nodeApplyHandlers;
const inputSource={document_id:'doc',workflow_id:'wf',node_id:'source'};
const targetRef={...inputSource,node_id:'existing'};
const admissionRequest=(type,mode,parameters)=>({
 ...request(),target:{kind:'new',type},mode,parameters,inputs:[{source:inputSource,output:0,input:0}],
});
async function assertAdmissionRefusal(r,error){
 const f=fixture();
 f.handlers.set(r.target.type,admissionHandlers.get(r.target.type));
 await assert.rejects(f.runtime.runNodeApply(r),error);
 assert.deepEqual(f.events,[]);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.graph.nodes,[]);
}

test('fresh CrossTable mapping accepts a valid name or a label-only edit and retained requests can replay',()=>{
 const type='transform.cross_table';
 const r={...admissionRequest(type,'pivot',{}),target:{kind:'existing',type,ref:targetRef},inputs:[],finish:'execute'};
 const field={source:{kind:'configured_field',name:'C_1'},label:'2026-01'};
 for(const layout of ['fields','changes']){
  const mapped=edit=>({...r,mappings:[{direction:'output',port:0,[layout]:[edit]}]});
  assert.doesNotThrow(()=>validateNodeApplyRequest(mapped({...field,name:'M_2026_01'}),admissionHandlers,{fresh:true}));
  assert.doesNotThrow(()=>validateNodeApplyRequest(mapped(field),admissionHandlers,{fresh:true}));
  const retained=mapped({...field,name:'2026-01'});
  assert.throws(()=>validateNodeApplyRequest(retained,admissionHandlers,{fresh:true}),/Invalid parameters\.mappings/);
  assert.doesNotThrow(()=>validateNodeApplyRequest(retained,admissionHandlers,{fresh:false}));
 }
});

test('tabular name rules do not apply to mappings with kind',()=>{
 const type='transform.sorting';
 const r={...admissionRequest(type,'keys',{}),target:{kind:'existing',type,ref:targetRef},inputs:[],
  mappings:[{kind:'control',direction:'input',port:0,fields:[{source:{kind:'configured_field',name:'Limit'},name:'User-limit'}]}]};
 assert.doesNotThrow(()=>validateNodeApplyRequest(r,admissionHandlers,{fresh:true}));
});

test('LGD export requires the matching variables link for a new destination binding before target',async()=>{
 const settings={compression:'lz4',checksum:'none',overwrite:'reject'};
 const r=admissionRequest('exports.lgd','native',{lgd_export:{...settings,bindings:{destination:{variable:'Path'}}}});
 const link={source:inputSource,output:0,kind:'variables',input:0};
 for(const candidate of [r,{...r,variable_inputs:[]}]){
  await assertAdmissionRefusal(candidate,/destination binding requires variables input 0/);
 }
 await assertAdmissionRefusal({...r,variable_inputs:[{...link,kind:'control'}]},
  /Invalid parameters\.variable_inputs: Unsupported control input 0/);
 await assertAdmissionRefusal({...r,variable_inputs:[{...link,input:1}]},
  /Invalid parameters\.variable_inputs: Unsupported variables input 1/);
 assert.doesNotThrow(()=>validateNodeApplyRequest({...r,variable_inputs:[link]},admissionHandlers,{fresh:true}));
 assert.doesNotThrow(()=>validateNodeApplyRequest({...r,target:{kind:'existing',type:r.target.type,ref:targetRef},inputs:[]},admissionHandlers,{fresh:true}));
 const literal={lgd_export:{...settings,destination:'/test-2/output.lgd'}};
 assert.doesNotThrow(()=>validateNodeApplyRequest({...r,parameters:literal},admissionHandlers,{fresh:true}));
});

for(const [operator,operand] of [['>','value'],['in','values']])test('new filter requires a control link for a variable '+operand+' before target',async()=>{
 const condition={field:{kind:'input_field',name:'Amount'},type:'integer',operator,[operand]:{kind:'variable',name:'Limit'}};
 const r=admissionRequest('transform.filter_data','conditions',{groups:[[condition]]});
 const link={source:inputSource,output:0,kind:'control',input:0};
 for(const variant of [r,{...r,variable_inputs:[],bindings:[]}]){
  await assertAdmissionRefusal(variant,/filter variable operands require control input 0/);
 }
 await assertAdmissionRefusal({...r,variable_inputs:[{...link,kind:'variables'}]},
  /Invalid parameters\.variable_inputs: Unsupported variables input 0/);
 assert.doesNotThrow(()=>validateNodeApplyRequest({...r,variable_inputs:[link]},admissionHandlers,{fresh:true}));
 assert.doesNotThrow(()=>validateNodeApplyRequest({...r,target:{kind:'existing',type:r.target.type,ref:targetRef},inputs:[]},admissionHandlers,{fresh:true}));
 assert.doesNotThrow(()=>validateNodeApplyRequest({...r,finish:'close'},admissionHandlers,{fresh:true}));
 const literal={groups:[[{...condition,[operand]:operand==='value'?5:[5]}]]};
 assert.doesNotThrow(()=>validateNodeApplyRequest({...r,parameters:literal},admissionHandlers,{fresh:true}));
});

test('new filter with explicit bindings remains admissible with a control link',()=>{
 const r=admissionRequest('transform.filter_data','conditions',{groups:[[{field:{kind:'input_field',name:'Amount'},type:'integer',operator:'>'}]]});
 r.bindings=[{parameter:'/groups/0/0/value',variable:{kind:'control',input:0,name:'Limit'}}];
 r.variable_inputs=[{source:inputSource,output:0,kind:'control',input:0}];
 assert.doesNotThrow(()=>validateNodeApplyRequest(r,admissionHandlers,{fresh:true}));
});

for(const [type,mode,parameters] of [
 ['transform.date_time','calendar',{fields:[{field:{kind:'input_field',name:'A'},transformations:[{operation:'year',name:'Year',label:'Year'}]}]}],
 ['transform.sliding_window','lag',{windows:[{field:'A',history:1,horizon:0}],incomplete_records:'keep_incomplete'}],
 ['preprocessing.smoothing','hodrick_prescott',{smoothing:[{field:'A',lambda:1}]}],
 ['preprocessing.sampling','sequential',{count:5,position:'first'}],
 ['preprocessing.data_partition','sequential',{train_count:5,test_count:3,allocation_order:'test_train_unused'}],
])test(type+' refuses Close with a table input mapping before target',async()=>{
 const r=admissionRequest(type,mode,parameters);
 const mappings=[{direction:'input',port:0,fields:[{source:{kind:'configured_field',name:'A'},name:'Renamed'}]}];
 const close={...r,finish:'close',mappings};
 await assertAdmissionRefusal(close,/Close cannot commit input mappings/);
 const existing={...close,target:{kind:'existing',type,ref:targetRef},parameters:{},inputs:[]};
 await assertAdmissionRefusal(existing,/Close cannot commit input mappings/);
 assert.doesNotThrow(()=>validateNodeApplyRequest({...close,mappings:[]},admissionHandlers));
 assert.doesNotThrow(()=>validateNodeApplyRequest({...r,mappings},admissionHandlers));
 if(type.startsWith('transform.')||type==='preprocessing.smoothing'){
  const output=[{direction:'output',port:0,autosync:false}];
  assert.doesNotThrow(()=>validateNodeApplyRequest({...close,mappings:output},admissionHandlers));
 }
});

test('same ID cannot be shared with graph operation or changed handler',async()=>{
 const f=fixture();await f.runtime.runNodeApply(request());
 const {document_id,workflow_ref,target,inputs}=request();
 await assert.rejects(f.runtime.runNodeTarget({document_id,workflow_ref,target,inputs},{operationId:'apply'}),/already used/);
 f.handler.revision='2';await assert.rejects(f.runtime.runNodeApply(request()),/different parameters or handler/);
});
test('lost finish cannot be repeated, abandoned, or repaired through generic UI',async()=>{
 const f=fixture();f.drivers.finish=async()=>{f.calls.push('finish');throw Error('lost reply')};
 const r=await f.runtime.runNodeApply(request());assert.equal(r.status,'AMBIGUOUS');assert.equal(r.output.pending_phase,'finish');
 const count=f.calls.length;assert.equal((await f.runtime.runNodeApply(request())).status,'AMBIGUOUS');
 const state=(await f.runtime.inspect({operationId:'apply'})).output;
 assert.equal(state.state,'pending');assert.deepEqual(state.recovery_options,[]);assert.equal(state.internal_resume_available,false);
 await assert.rejects(f.runtime.runNodeApply(request(),{resume:true}),/unresolved phase/);
 await assert.rejects(f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'repair'}),/Release proof unavailable/);
 await assert.rejects(f.runtime.uiAct({verb:'click',ref:'ui-1'},{operationId:'gesture',observationId:'obs',recoveryOperationId:'apply'}),/original node phase/);
 await assert.rejects(f.runtime.runNodeApply({...request(),operation_id:'other'}),/pending/);
 assert.equal(f.calls.length,count);assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
});
for (const browserRecovery of [false,true]) test('unsupported export input checkpoint explains the next model step, recovery flag '+browserRecovery,async()=>{
 const f=fixture({browserRecovery});
 f.handlers.set('exports.text',{...f.handler,fileOutput:true});
 f.drivers.mapPorts=async()=>{f.calls.push('mapping');throw Error('Initial bound observation is no longer current or ready');};
 const r=request();r.target.type='exports.text';
 await f.runtime.startNodeApply(r);
 const stopped=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:1000});
 assert.equal(stopped.outcome.status,'AMBIGUOUS');assert.equal(stopped.outcome.phase,'input_mapping');
 const count=f.calls.length;
 const inspected=compactActionResult(await f.runtime.inspect({operationId:r.operation_id}));
 assert.equal(inspected.output.state,'pending');assert.equal(inspected.output.cleanup_confirmed,false);
 assert.deepEqual(inspected.output.recovery_options,[]);assert.equal(inspected.output.internal_resume_available,false);
 assert.equal(inspected.output.next_step.tool,undefined);
 assert.match(inspected.output.next_step.instruction,/exports.text.*input_mapping/);
 assert.match(inspected.output.next_step.instruction,/operation_id and error/);
 assert.match(inspected.output.next_step.instruction,/No dock_node_resume or dock_operation_recover strategy/);
 assert.match(inspected.output.next_step.instruction,/package persistence remain unverified/);
 await assert.rejects(f.runtime.recover(r.operation_id,{strategy:'abandon_operation',recoveryOperationId:'repair'}),/Release proof unavailable/);
 assert.throws(()=>f.runtime.startNodeApply({operation_id:r.operation_id},{resume:true}),/unresolved phase/);
 await assert.rejects(f.runtime.runNodeApply({...r,operation_id:'other'}),/pending/);
 assert.equal(f.calls.length,count);assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
});
test('export input guidance preserves an admitted release and browser recovery',async()=>{
 for (const browserRecovery of [false,true]) {
  const f=fixture({browserRecovery});
  f.handlers.set('exports.text',{...f.handler,fileOutput:true});
  f.drivers.mapPorts=async()=>{throw Error('Initial bound observation is no longer current or ready');};
  f.drivers.releasePending=async()=>{throw Error('not invoked by inspection');};
  // A separate browser verifier admits this phase outside native release.
  if(browserRecovery){f.drivers.releasePendingPhases=['finish'];f.drivers.recoveryReleasePending=f.drivers.releasePending;}
  const r=request();r.target.type='exports.text';
  await f.runtime.startNodeApply(r);await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:1000});
  const inspected=await f.runtime.inspect({operationId:r.operation_id});
  assert.equal(inspected.output.next_step,undefined);
  assert.equal(inspected.output.next_steps[0].tool,browserRecovery?'dock_browser_recovery':'dock_operation_recover');
  assert.deepEqual(inspected.output.recovery_options,browserRecovery?[]:['abandon_operation']);
 }
});
for (const fault of ['transport','other_type','other_phase']) test('export checkpoint advice does not classify '+fault,async()=>{
 const f=fixture({wrapDrivers:(context,drivers)=>({...drivers,mapPorts:async()=>{
  if(fault==='other_phase')return {verified:true,cleanup_complete:true};
  if(fault==='transport')context.operation.transportUncertain=true;
  throw Error('stopped');
 },openWizard:async()=>{throw Error('stopped');}})});
 f.handlers.set('exports.text',{...f.handler,fileOutput:true});
 const r=request();if(fault!=='other_type')r.target.type='exports.text';
 await f.runtime.startNodeApply(r);await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:1000});
 const inspected=await f.runtime.inspect({operationId:r.operation_id});
 assert.equal(inspected.output.state,'pending');assert.equal(inspected.output.next_step,undefined);
});
test('a save behind a retained ambiguous configure returns that node outcome, not a phantom active call',async()=>{
 const f=fixture({pinnedActions:actions});
 f.handler.configure=async()=>{f.calls.push('configure');throw Error('Node procedure readiness timeout: editor; no mutation was authorized')};
 const r=await f.runtime.runNodeApply(request());assert.equal(r.status,'AMBIGUOUS');assert.equal(r.output.pending_phase,'configure');
 const count=f.calls.length;
 const saved=await f.runtime.run('package.save_checkpoint',{path:'/user/abc.lgp',conflict_policy:'replace'},{operationId:'save'});
 assert.equal(saved.operation_id,'apply');assert.equal(saved.status,'AMBIGUOUS');assert.equal(saved.error.code,'NODE_APPLY_STOPPED');
 await assert.rejects(f.runtime.run('package.save_checkpoint',{path:'/user/abc.lgp',conflict_policy:'replace'},{operationId:'apply'}),/different parameters/);
 const refused=f.runtime.requestFailure(Error('Use the enclosing node procedure to resume this internal phase'));
 assert.equal(refused.operation_id,'apply');assert.deepEqual(refused.output.available_actions,[]);
 assert.equal(f.calls.length,count);
});
test('concurrent inspection cannot release the gate before a cancelled call completes',async()=>{
 const f=fixture(),controller=new AbortController();let release;
 f.handler.configure=async()=>{await new Promise(r=>{release=r});return {verified:true,cleanup_complete:true}};
 const task=f.runtime.runNodeApply(request(),{signal:controller.signal});
 for(let i=0;!release&&i<100;i++)await new Promise(r=>setImmediate(r));assert.ok(release);controller.abort();
 assert.equal((await f.runtime.inspect({operationId:'apply'})).output.state,'pending');
 await assert.rejects(f.runtime.runNodeApply({...request(),operation_id:'other'}),/running/);
 release();const r=await task;assert.equal(r.status,'AMBIGUOUS');assert.equal(r.cleanup_complete,true);assert.ok(!f.calls.includes('finish'));
 // Only an explicit checked continuation can finish an interrupted operation.
 const resumed=await f.runtime.runNodeApply(request(),{resume:true});assert.equal(resumed.status,'SUCCEEDED');
 assert.equal(f.calls.filter(c=>c==='create').length,1);assert.equal(f.calls.filter(c=>c==='finish').length,1);
});
test('unknown graph mutation keeps enclosing node phase pending',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;f.adapter.mutate=async e=>{await mutate(e);throw Error('lost graph reply')};
 const r=await f.runtime.runNodeApply(request());assert.equal(r.output.pending_phase,'target');
 const count=f.calls.length;await f.runtime.inspect({operationId:'apply'});assert.equal(f.calls.length,count);assert.ok(!f.calls.includes('open'));
});
test('late workflow receipt permits only explicit continuation without another activation',async()=>{
 const f=fixture();let available=false;
 const receipt={status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:true,document_id:'doc',workflow_ref:workflow};
 f.adapter.activateWorkflow=async()=>{f.calls.push('activate');throw Error('lost reply');};
 f.adapter.readWorkflowReceipt=async()=>({output:{state:available?'completed':'running',receipt}});
 f.adapter.verifyWorkflow=async()=>({...receipt,effect_possible:false});
 const paused=await f.runtime.runNodeApply(request());assert.equal(paused.output.pending_phase,'workflow');
 await f.runtime.inspect({operationId:'apply'});assert.deepEqual(f.calls,['source','activate']);
 available=true;const inspected=await f.runtime.inspect({operationId:'apply'});
 assert.equal(inspected.output.internal_resume_available,true);assert.equal(inspected.output.state,'pending');
 assert.deepEqual(f.calls,['source','activate']);
 const resumed=await f.runtime.runNodeApply(request(),{resume:true});assert.equal(resumed.status,'SUCCEEDED');
 assert.equal(f.calls.filter(c=>c==='activate').length,1);assert.equal(f.calls.filter(c=>c==='create').length,1);
 assert.equal(f.events.filter(e=>e.phase==='node_phase_completed'&&e.receipt.phase==='workflow').length,1);
 assert.ok(f.events.some(e=>e.phase==='node_continuation_checked'&&e.boundary==='workflow'&&e.verified));
});
test('workflow recovery rejects unknown, foreign, unclean and replaced live documents',async()=>{
 for(const variant of ['unknown','foreign','unclean','replaced','source']){
  const f=fixture();const receipt={status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:true,document_id:'doc',workflow_ref:workflow};
  f.adapter.activateWorkflow=async()=>{throw Error('lost reply');};
  f.adapter.readWorkflowReceipt=async()=>({output:{state:variant==='unknown'?'unknown':'completed',receipt:{...receipt,
   ...(variant==='foreign'?{document_id:'other'}:{}),...(variant==='unclean'?{cleanup_complete:false}:{})}}});
  f.adapter.verifyWorkflow=async()=>({...receipt,effect_possible:false,...(variant==='replaced'?{document_id:'other'}:{})});
  let changed=false;
  if(variant==='source')f.drivers.verifySource=async()=>({verified:true,cleanup_complete:true,source:changed?'changed':'original'});
  await f.runtime.runNodeApply(request());changed=true;
  if(variant==='source')assert.notEqual((await f.runtime.runNodeApply(request(),{resume:true})).status,'SUCCEEDED');
  else await assert.rejects(f.runtime.runNodeApply(request(),{resume:true}),/unresolved phase/);
  assert.ok(!f.calls.includes('create'));
 }
});
test('workflow inspection holds the gate and never extends an expired original deadline',async()=>{
 let time=1000,release;const f=fixture({now:()=>time});
 const receipt={status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:true,document_id:'doc',workflow_ref:workflow};
 f.adapter.activateWorkflow=async()=>{throw Error('lost reply');};
 f.adapter.readWorkflowReceipt=async()=>{await new Promise(r=>{release=r});return {output:{state:'completed',receipt}};};
 f.adapter.verifyWorkflow=async()=>({...receipt,effect_possible:false});
 await f.runtime.runNodeApply(request());const inspecting=f.runtime.inspect({operationId:'apply'});
 for(let i=0;!release&&i<100;i++)await new Promise(r=>setImmediate(r));assert.ok(release);
 await assert.rejects(f.runtime.runNodeApply({...request(),operation_id:'other'}),/running/);
 time=40000;release();await inspecting;
 const result=await f.runtime.runNodeApply(request(),{resume:true});assert.notEqual(result.status,'SUCCEEDED');
 assert.ok(!f.calls.includes('create'));
});
test('unacknowledged workflow receipt recovery retains the unresolved phase',async()=>{
 const f=fixture(),receipt={status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:true,document_id:'doc',workflow_ref:workflow};
 f.adapter.activateWorkflow=async()=>{throw Error('lost reply');};
 f.adapter.readWorkflowReceipt=async()=>({output:{state:'completed',receipt}});
 f.adapter.verifyWorkflow=async()=>({...receipt,effect_possible:false});
 await f.runtime.runNodeApply(request());f.failRecord('node_phase_completed');
 await assert.rejects(f.runtime.inspect({operationId:'apply'}),/disk unavailable/);
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);assert.ok(!f.calls.includes('create'));
});
test('refused continuation preserves accepted phases and node without further effects',async()=>{
 const f=fixture(),controller=new AbortController();
 f.handler.configure=async()=>{controller.abort();return {verified:true,cleanup_complete:true}};
 f.drivers.verifyContinuation=async()=>false;
 const paused=await f.runtime.runNodeApply(request(),{signal:controller.signal});
 const before=f.calls.length,refused=await f.runtime.runNodeApply(request(),{resume:true});
 assert.equal(refused.status,'AMBIGUOUS');assert.equal(refused.cleanup_complete,true);
 assert.deepEqual(refused.output.phases,paused.output.phases);assert.deepEqual(refused.output.node,paused.output.node);
 assert.deepEqual(refused.output.execution,paused.output.execution);assert.deepEqual(refused.output.output,paused.output.output);
 assert.equal(f.calls.length,before);assert.deepEqual(await f.runtime.runNodeApply(request()),refused);
});
test('checkpoint delivery journal failure is recoverable without repeating configuration',async()=>{
 const f=fixture();f.failRecord('completed');const first=await f.runtime.runNodeApply(request());assert.equal(first.error.code,'EVIDENCE_WRITE_FAILED');
 assert.equal(first.output.node.node_id,'new');assert.equal(first.output.configuration.status,'applied');
 assert.equal(first.output.status,'AMBIGUOUS');assert.equal(first.cleanup_complete,true);
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);const count=f.calls.length;
 f.failRecord(null);assert.equal((await f.runtime.inspect({operationId:'apply'})).output.outcome.status,'SUCCEEDED');
 assert.equal(f.calls.length,count);f.runtime.assertPreparationAllowed();
});

test('background node status and timed waits retain one worker and expose only accepted progress',async()=>{
 const f=fixture();let release;
 f.handler.configure=async()=>{f.calls.push('configure');await new Promise(r=>{release=r});return {verified:true,cleanup_complete:true};};
 const start=f.runtime.startNodeApply(request());assert.equal(start.state,'running');assert.equal(start.operation_id,'apply');
 assertJob(start);
 for(let i=0;!release&&i<100;i++)await new Promise(r=>setImmediate(r));assert.ok(release);
 const count=f.calls.length,events=f.events.length;
 const status=f.runtime.nodeApplyStatus('apply');assert.equal(status.progress.pending_phase,'configure');
 assertJob(status);
 assert.equal(status.progress.cleanup_complete,false);assert.equal(status.progress.execution.status,'not_requested');
 assert.deepEqual(await f.runtime.waitNodeApply('apply',{timeoutMs:1}),status);
 assert.deepEqual(f.runtime.startNodeApply(request()),status);assert.equal(f.calls.length,count);assert.equal(f.events.length,events);
 // Public reads must not replace the observation context used by the worker.
 await assert.rejects(f.runtime.observe(),/background node operation is running/);
 await assert.rejects(f.runtime.inspect({operationId:'apply'}),/background node operation is running/);
 const rejected=f.runtime.requestFailure(Error('competing request'));
 assert.equal(rejected.request_rejected,true);
 assert.equal(rejected.output.active_node_job.operation_id,'apply');
 assert.equal(rejected.output.active_node_job.state,'running');
 assert.throws(()=>f.runtime.startNodeApply({...request(),operation_id:'competing'}),/Another node operation is running/);
 assert.throws(()=>f.runtime.nodeApplyStatus('competing'),/Unknown/);
 assert.equal(f.calls.length,count);assert.equal(f.events.length,events);
 status.progress.accepted_phases.push('forged');assert.ok(!f.runtime.nodeApplyStatus('apply').progress.accepted_phases.includes('forged'));
 const controller=new AbortController(),wait=f.runtime.waitNodeApply('apply',{timeoutMs:10000,signal:controller.signal});controller.abort();
 await assert.rejects(wait);assert.equal(f.runtime.nodeApplyStatus('apply').cancel_requested,false);
 await assert.rejects(f.runtime.runNodeApply({...request(),operation_id:'other'}),/running/);
 release();const done=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});assert.equal(done.state,'settled');assert.equal(done.outcome.status,'SUCCEEDED');
 assert.equal(f.runtime.requestFailure(Error('later request')).output.active_node_job,undefined);
 assertJob(done);
 assert.equal(f.calls.filter(x=>x==='configure').length,1);assert.equal(f.calls.filter(x=>x==='finish').length,1);
 assert.deepEqual(f.runtime.startNodeApply(request()),done);
 assert.throws(()=>f.runtime.startNodeApply({...request(),target:{...request().target,label:'Changed'}}),/different parameters/);
});

test('background cancellation holds the browser gate until cleanup and explicit resume uses the accepted phases',async()=>{
 const f=fixture();let release;
 f.handler.configure=async()=>{f.calls.push('configure');await new Promise(r=>{release=r});return {verified:true,cleanup_complete:true};};
 f.runtime.startNodeApply(request());
 for(let i=0;!release&&i<100;i++)await new Promise(r=>setImmediate(r));assert.ok(release);
 const cancelled=f.runtime.cancelNodeApply('apply');assert.equal(cancelled.state,'running');assert.equal(cancelled.cancel_requested,true);
 assert.equal(cancelled.server_stop_requested,false);assert.throws(()=>f.runtime.assertPreparationAllowed(),/running/);
 assert.equal(f.runtime.startNodeApply(request(),{resume:true}).attempt,1);
 release();const stopped=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(stopped.state,'settled');assert.equal(stopped.outcome.status,'AMBIGUOUS');assert.equal(stopped.outcome.cleanup_complete,true);
 assert.equal(stopped.progress.pending_phase,null);assert.ok(!f.calls.includes('finish'));
 const count=f.calls.length;await f.runtime.inspect({operationId:'apply'});assert.equal(f.calls.length,count);
 assert.equal(f.runtime.startNodeApply({operation_id:'apply'},{resume:true}).attempt,2);
 const done=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});assert.equal(done.outcome.status,'SUCCEEDED');
 assert.equal(f.calls.filter(x=>x==='create').length,1);assert.equal(f.calls.filter(x=>x==='configure').length,1);assert.equal(f.calls.filter(x=>x==='finish').length,1);
});

test('an unresumable pending configure is refused at admission without a phantom running attempt',async()=>{
 const f=fixture();f.handler.configure=async()=>{f.calls.push('configure');throw Error('Node procedure readiness timeout: editor; no mutation was authorized')};
 f.runtime.startNodeApply(request());
 const stopped=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(stopped.outcome.status,'AMBIGUOUS');assert.equal(stopped.progress.pending_phase,'configure');
 assert.throws(()=>f.runtime.startNodeApply({operation_id:'apply'},{resume:true}),/unresolved phase/);
 const status=f.runtime.nodeApplyStatus('apply');
 assert.equal(status.attempt,1);assert.equal(status.state,'settled');assert.equal(status.error,null);assert.deepEqual(status.outcome,stopped.outcome);
 assert.equal(f.calls.filter(x=>x==='configure').length,1);
});

test('background failed worker is settled and cannot silently restart or accept a changed handler',async()=>{
 const f=fixture();f.failRecord('prepared');f.runtime.startNodeApply(request());
 const failed=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});assert.equal(failed.state,'settled');assert.equal(failed.error.code,'NODE_WORKER_REJECTED');
 assert.equal(failed.outcome,null);assert.equal(f.calls.length,0);assert.deepEqual(f.runtime.startNodeApply(request()),failed);
 assertJob(failed);
 f.handler.revision='changed';assert.throws(()=>f.runtime.startNodeApply(request()),/different parameters/);
 assert.throws(()=>f.runtime.nodeApplyStatus('unknown'),/Unknown/);await assert.rejects(f.runtime.waitNodeApply('apply',{timeoutMs:Infinity}),/timeout/);
});

test('server stop retains the gate through confirmed cancellation and preserves configured partial result',async()=>{
 const f=fixture(),r={...request(),finish:'execute'};let entered=false,finishStop;
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'execute',execution_started:true,execution_id:'doc:root:1'});
 f.drivers.waitExecution=async ctx=>{
  entered=true;assert.equal(ctx.signal.aborted,false);
  await new Promise(resolve=>ctx.stopSignal.addEventListener('abort',resolve,{once:true}));
  assert.equal(ctx.signal.aborted,false);f.calls.push('server_cancel');
  await new Promise(resolve=>{finishStop=resolve});
  return {verified:true,cleanup_complete:true,status:'cancelled',stop_verified:true,owner_verified:true,execution_id:'doc:root:1'};
 };
 f.drivers.readOutput=async()=>assert.fail('Cancelled execution must not read output');
 f.runtime.startNodeApply(r);
 for(let i=0;!entered&&i<100;i++)await new Promise(resolve=>setImmediate(resolve));assert.ok(entered);
 const before=f.runtime.nodeApplyStatus('apply');assert.equal(before.server_stop_requested,false);
 const requested=f.runtime.stopNodeApply('apply');assert.equal(requested.server_stop_requested,true);assert.equal(requested.cancel_requested,false);
 assert.equal(f.runtime.stopNodeApply('apply').server_stop_requested,true);
 for(let i=0;!finishStop&&i<100;i++)await new Promise(resolve=>setImmediate(resolve));assert.ok(finishStop);
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/running/);
 await assert.rejects(f.runtime.runNodeApply({...r,operation_id:'other'}),/running/);
 assert.equal((await f.runtime.waitNodeApply('apply',{timeoutMs:1})).state,'running');
 finishStop();const done=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(done.state,'settled');assert.equal(done.outcome.status,'FAILED');
 assert.equal(done.outcome.error.code,'NODE_EXECUTION_CANCELLED');
 assertJob(done);
 const result=done.outcome.output;assert.equal(result.configuration.status,'applied');assert.equal(result.execution.status,'cancelled');
 assert.equal(result.node.node_id,'new');assert.equal(result.output.status,'not_refreshed');assert.equal(result.package_saved,false);
 assert.equal(result.checkpoint_kind,'local_node_stopped');assert.ok(f.events.some(e=>e.phase==='node_checkpoint'&&e.result.execution.status==='cancelled'));
 f.runtime.assertPreparationAllowed();const count=f.calls.length;
 assert.deepEqual(f.runtime.startNodeApply(r,{resume:true}),done);assert.deepEqual(f.runtime.stopNodeApply('apply'),done);
 assert.equal((await f.runtime.runNodeApply(r)).output.execution.status,'cancelled');assert.equal(f.calls.length,count);
});

test('server stop refuses an execution that has not been identified',async()=>{
 const f=fixture();let release;
 f.handler.configure=async()=>{await new Promise(r=>{release=r});return {verified:true,cleanup_complete:true}};
 f.runtime.startNodeApply(request());for(let i=0;!release&&i<100;i++)await new Promise(r=>setImmediate(r));
 assert.throws(()=>f.runtime.stopNodeApply('apply'),/identified execution/);
 assert.equal(f.runtime.nodeApplyStatus('apply').server_stop_requested,false);
 release();await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
});

test('unknown server stop preserves the unresolved execution and prevents another run',async()=>{
 const f=fixture(),r={...request(),finish:'execute'};let entered=false;
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'execute',execution_started:true,execution_id:'doc:root:1'});
 f.drivers.waitExecution=async ctx=>{entered=true;await new Promise(resolve=>ctx.stopSignal.addEventListener('abort',resolve,{once:true}));throw Error('Unknown stop receipt');};
 f.runtime.startNodeApply(r);for(let i=0;!entered&&i<100;i++)await new Promise(resolve=>setImmediate(resolve));
 f.runtime.stopNodeApply('apply');const done=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(done.outcome.status,'AMBIGUOUS');assert.equal(done.outcome.output.pending_phase,'execute');
 assertJob(done);
 assert.equal(done.outcome.output.execution.execution_id,'doc:root:1');assert.equal(done.outcome.cleanup_complete,false);
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
 // The old outcome would read as an answer to the stop, while the run may go on.
 assert.throws(()=>f.runtime.stopNodeApply('apply'),/not confirmed as stopped/);assert.deepEqual(f.runtime.nodeApplyStatus('apply'),done);
 await assert.rejects(f.runtime.runNodeApply({...r,operation_id:'other'}),/pending/);
});

test('public schema retains complete no-effect state and journal failure recovery snapshots',async()=>{
 for(const phase of ['node_apply_prepared','completed']) {
  const f=fixture();f.failRecord(phase);f.runtime.startNodeApply(request());
  const done=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});assertJob(done);
  assert.equal(done.state,'settled');assert.equal(done.outcome.output.package_saved,false);
  if(phase==='node_apply_prepared') {
   assert.equal(done.outcome.status,'NOT_APPLIED');assert.equal(done.outcome.effect_possible,false);
   assert.equal(done.outcome.output.node,null);assert.equal(f.calls.length,0);
  }else {
   assert.equal(done.outcome.output.node.node_id,'new');assert.equal(done.outcome.error.code,'EVIDENCE_WRITE_FAILED');
   const count=f.calls.length;f.failRecord(null);await f.runtime.inspect({operationId:'apply'});
   assert.equal(f.calls.length,count);
  }
 }
});

test('cached node operation cannot change from embedded to separate wizard placement',async()=>{
 const f=fixture();await f.runtime.runNodeApply(request());f.handler.output_wizard='separate';
 await assert.rejects(f.runtime.runNodeApply(request()),/different parameters/);
});
test('background node operation identity includes separate wizard placement',async()=>{
 const f=fixture();f.runtime.startNodeApply(request());await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 f.handler.output_wizard='separate';assert.throws(()=>f.runtime.startNodeApply(request()),/different parameters/);
});

for(const mismatch of ['missing_upload','digest'])test('real source preflight '+mismatch+' releases the session before any browser call',async()=>{
 const {verifyTextImportSource,validateTextImportNodeParameters}=await import('../lib/text-import-node.mjs');
 const r=request();r.parameters={source:{artifact_id:'a',upload_operation_id:'upload',bytes:12,sha256:'a'.repeat(64)},settings:{
  source:{source_path:'/user/data.csv',encoding:'UTF-8',rows_to_skip:0,first_line_as_title:true},
  format:{delimiter:';',text_qualifier:'"',null_marker:'NULL',decimal_separator:'.'},
  columns:[{name:'A',label:'A',type:'integer',data_kind:'Дискретный',used:true}]}};
 const artifact={artifact_id:'a',bytes:12,sha256:'a'.repeat(64)},proof={...artifact,status:'SUCCEEDED',verification_id:'verify',bytes_verified:true,upload_completion_verified:true,destination:'/user/data.csv'};
 const uploads=[{operation_id:'upload',artifact,outcome:{status:'SUCCEEDED',cleanup_complete:true,operation_id:'upload',action_key:'artifact.upload',output:{...proof,server_copy_verification:proof}}}];
 const f=fixture();f.handler.validate=validateTextImportNodeParameters;
 f.drivers.verifySource=async p=>{f.calls.push('source');return verifyTextImportSource(p,uploads);};
 const bad=structuredClone(r);bad.operation_id='bad-source';
 if(mismatch==='missing_upload')bad.parameters.source.upload_operation_id='typo';else bad.parameters.source.sha256='b'.repeat(64);
 const failed=await f.runtime.runNodeApply(bad);
 assert.equal(failed.status,'NOT_APPLIED');assert.equal(failed.effect_possible,false);assert.equal(failed.cleanup_complete,true);assert.equal(failed.output.pending_phase,null);
 assert.deepEqual(f.calls,['source']);f.runtime.assertPreparationAllowed();
 assert.ok(f.events.some(e=>e.phase==='node_phase_refused'&&e.receipt.phase==='source'));
 await f.runtime.runNodeApply(bad);assert.deepEqual(f.calls,['source']);
 assert.equal((await f.runtime.runNodeApply(r)).status,'SUCCEEDED');assert.equal(f.calls.filter(c=>c==='create').length,1);
});

for(const ending of ['completed','cancelled'])test('cancel during execute wait resumes the same execution and can finish '+ending,async()=>{
 let operation,waitEntered,attempt=0;const f=fixture({wrapDrivers:(ctx,drivers)=>{operation=ctx.operation;return drivers;}});
 const r={...request(),finish:'execute'};
 f.drivers.finish=async()=>{f.calls.push('finish');operation.cleanupConfirmed=true;return {verified:true,cleanup_complete:true,mode:'execute',execution_id:'doc:root:1'};};
 f.drivers.waitExecution=async ctx=>{
  attempt++;waitEntered=true;f.calls.push('wait');
  if(attempt===1){await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}));const error=new Error('read wait cancelled');
   error.nodeExecutionWaitPause={execution_id:ctx.execution.execution_id,read_only:true,cleanup_complete:true};throw error;}
  if(ending==='cancelled')await new Promise(resolve=>ctx.stopSignal.addEventListener('abort',resolve,{once:true}));
  return {verified:true,cleanup_complete:true,status:ending,execution_id:ctx.execution.execution_id,...(ending==='cancelled'?{owner_verified:true,stop_verified:true}:{})};
 };
 f.drivers.readOutput=async(read,ctx)=>({verified:true,cleanup_complete:true,status:'complete',ports:[],evidence_ref:'read',execution_id:ctx.execution.execution_id});
 f.runtime.startNodeApply(r);
 for(let i=0;!waitEntered&&i<100;i++)await new Promise(resolve=>setImmediate(resolve));assert.ok(waitEntered);
 f.runtime.cancelNodeApply('apply');const paused=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});assertJob(paused);
 assert.equal(paused.outcome.status,'AMBIGUOUS');assert.equal(paused.outcome.cleanup_complete,true);assert.equal(paused.progress.pending_phase,null);
 assert.equal(paused.progress.execution.execution_id,'doc:root:1');assert.ok(operation.nodeApply.execution_wait);
 const originalDeadline=operation.nodeApply.execution_wait.deadline;
 await assert.rejects(f.runtime.runNodeApply({...r,operation_id:'other'}),/remains pending/);
 const count=f.calls.length;const inspected=await f.runtime.inspect({operationId:'apply'});assert.equal(inspected.output.cleanup_confirmed,true);assert.equal(f.calls.length,count);
 waitEntered=false;assert.equal(f.runtime.startNodeApply(r,{resume:true}).attempt,2);
 if(ending==='cancelled'){
  for(let i=0;!waitEntered&&i<100;i++)await new Promise(resolve=>setImmediate(resolve));assert.ok(waitEntered);
  f.runtime.stopNodeApply('apply');
 }
 const done=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});assertJob(done);
 assert.equal(done.outcome.output.execution.status,ending);assert.equal(done.outcome.cleanup_complete,true);
 assert.equal(f.calls.filter(c=>c==='create').length,1);assert.equal(f.calls.filter(c=>c==='configure').length,1);assert.equal(f.calls.filter(c=>c==='finish').length,1);
 assert.equal(operation.nodeApply.execution_wait,undefined);
 const waits=f.events.filter(e=>e.phase==='node_phase_prepared'&&e.receipt.phase==='execute');
 assert.equal(waits.length,2);assert.ok(waits[1].receipt.deadline<=originalDeadline);f.runtime.assertPreparationAllowed();
});

for(const fault of ['unknown_transport','cleanup_missing','foreign_execution','journal_failure','untyped_abort'])test('execute wait refuses unsafe pause: '+fault,async()=>{
 let operation,entered;const f=fixture({wrapDrivers:(ctx,drivers)=>{operation=ctx.operation;return drivers;}}),r={...request(),finish:'execute'};
 f.drivers.finish=async()=>{operation.cleanupConfirmed=fault!=='cleanup_missing';return {verified:true,cleanup_complete:true,mode:'execute',execution_id:'doc:root:1'};};
 f.drivers.waitExecution=async ctx=>{
  entered=true;await new Promise(resolve=>ctx.signal.addEventListener('abort',resolve,{once:true}));
  if(fault==='unknown_transport')operation.transportUncertain=true;
  const error=new Error('interrupted');if(fault!=='untyped_abort')error.nodeExecutionWaitPause={read_only:true,cleanup_complete:true,execution_id:fault==='foreign_execution'?'other':'doc:root:1'};
  throw error;
 };
 if(fault==='journal_failure')f.failRecord('node_phase_paused');
 f.runtime.startNodeApply(r);for(let i=0;!entered&&i<100;i++)await new Promise(resolve=>setImmediate(resolve));assert.ok(entered);
 f.runtime.cancelNodeApply('apply');const done=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(done.outcome.status,'AMBIGUOUS');assert.equal(done.outcome.cleanup_complete,false);assert.equal(done.progress.pending_phase,'execute');
 await assert.rejects(f.runtime.runNodeApply(r,{resume:true}),/unresolved phase/);
});

test('verified unchanged workflow followed by typed preflight refusal frees the gate without creating a node',async()=>{
 let invalid=true;
 const f=fixture({wrapDrivers:(_context,drivers)=>({...drivers,beforeTarget:async()=>{
  if(invalid){const error=Error('missing input');error.nodePhaseRefusal={phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};throw error;}
 }})});
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:request().document_id,workflow_ref:request().workflow_ref,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 const refused=await f.runtime.runNodeApply(request());assert.equal(refused.status,'NOT_APPLIED');assert.equal(refused.effect_possible,false);assert.equal(refused.cleanup_complete,true);assert.equal(refused.output.node,null);assert.equal(f.graph.nodes.length,0);
 invalid=false;const corrected=await f.runtime.runNodeApply({...request(),operation_id:'corrected'});assert.equal(corrected.status,'SUCCEEDED');assert.equal(f.graph.nodes.length,1);
});

for(const changedGraph of [false,true])test('inactive Import binding source after workflow activation keeps release available; changed graph='+changedGraph,async()=>{
 const source={document_id:'doc',workflow_id:'wf',node_id:'vars'};
 const config={targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'};
 let previewReceipt;
 const f=fixture({execute:async code=>{
  assert.match(code,/"receipt_read":true/);
  return {status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',operation_id:'apply',phase:'receipt',
   effect_possible:false,error:null,trace:[],output:{state:'completed',receipt:previewReceipt}};
 },wrapDrivers:(options,drivers)=>{
  const importOptions={...options,execute:async()=>{
   const step=f.events.findLast(event=>event.phase==='node_step_prepared');
   assert.equal(step.action.verb,'user_runtime_read');
   previewReceipt={status:'SUCCEEDED',action_key:'node.variables.user_runtime_read.internal',action_revision:'1',
    operation_id:step.internal_operation_id,phase:'user_runtime_read',effect_possible:false,cleanup_complete:true,error:null,trace:[],
    output:{verified:true,cleanup_complete:true,effect_possible:false,source_active:false,independent_readback:false,
     node_context:{...source,verified:true,surface:'graph',locked:false}}};
   return previewReceipt;
  }};
  return {...drivers,beforeTarget:ctx=>prepareImportBinding(importOptions,ctx,config),
   settleBeforeTarget:(receipt,ctx)=>settleImportBindingBeforeTarget(importOptions,ctx,config,receipt)};
 }});
 f.handlers.set('imports.text',admissionHandlers.get('imports.text'));
 f.graph.interaction_ready=true;
 f.graph.nodes.push({ref:source,type:'variables.user',inputs:[],outputs:[],locked:false,
  variable_outputs:[{kind:'variables',port:4,port_guid:'vars-out'}]});
 const ownedWorkflow={status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,cleanup_complete:true};
 f.adapter.verifyWorkflow=async()=>({...ownedWorkflow,effect_possible:false});
 f.adapter.activateWorkflow=async()=>({...ownedWorkflow,effect_possible:true});
 const r={...request(),variable_inputs:[{source,kind:'variables',input:0,output:4}],
  parameters:{
   source:{kind:'verified_delivery',artifact_id:'registry',upload_operation_id:'registry-upload'},
   settings:{
    source:{encoding:'UTF-8',rows_to_skip:0,first_line_as_title:true},
    format:{delimiter:';',decimal_separator:'.',null_marker:'?',text_qualifier:'"'},
    columns:[{name:'Id',label:'Id',type:'integer',data_kind:'Непрерывный',used:true}],
   },
  },
  bindings:[{parameter:'/settings/source/source_path',variable:{kind:'variables',input:0,name:'RegistryPath'}}]};
 await f.runtime.startNodeApply(r);
 const job=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:1000});
 assertJob(job);
 assert.equal(job.outcome.error.code,'BINDING_SOURCE_UNVERIFIED');
 assert.equal(job.outcome.status,'AMBIGUOUS');
 assert.equal(job.outcome.effect_possible,true);
 assert.equal(job.outcome.output.pending_phase,'target');
 assert.deepEqual((await f.runtime.inspect({operationId:r.operation_id})).output.recovery_options,['abandon_operation']);
 if(changedGraph)f.graph.nodes[0].label='Changed';
 const released=await f.runtime.recover(r.operation_id,{strategy:'abandon_operation',recoveryOperationId:'release'});
 if(changedGraph){
  assert.equal(released.error.code,'NODE_RELEASE_REFUSED');
  assert.match(released.error.message,/Pre-target graph differs/);
  assert.throws(()=>f.runtime.assertPreparationAllowed());
 }else{
  assert.equal(released.status,'SUCCEEDED',released.error?.message);
  const original=released.output.original_outcome;
  assert.equal(original.status,'FAILED');
  assert.equal(original.effect_possible,true);
  assert.equal(original.output.pending_phase,null);
  assert.equal(original.output.node,null);
  f.runtime.assertPreparationAllowed();
 }
 assert.deepEqual(f.calls,['source']);
});

for(const fault of ['denied_port','lost_observation'])test('Calculator source preflight preserves the actual pre-gesture boundary: '+fault,async()=>{
 let invalid=true,gestures=0;
 const source={document_id:'doc',workflow_id:'wf',node_id:'source'},port={index:0,native_index:0,active:true,port_guid:'source-output',tid:'MF;TF-1;Graph;Source;Output_Data-0'};
 const context={...source,verified:true,surface:'graph',locked:false};
 const state={origin:'http://localhost',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'doc'},scan:{complete:true},wizard:{status:'absent'},prepared_node_context:context,
  ui:{masks:[],dialogs:[],truncated:{elements:false,masks:false,dialogs:false},elements:[{tid:port.tid,ref:'source-port',allowed_actions:[]}]}};
 const f=fixture({wrapDrivers:({operation},drivers)=>({...drivers,beforeTarget:ctx=>invalid?preflightCalculatorSource({operation,
  onRecord:async event=>structuredClone(event),receiptOptions:()=>{gestures++;assert.fail('No gesture is authorized');},execute:async code=>{
   if(fault==='lost_observation')throw Error('lost browser observation');
   return code.includes('readOutputContext')?{verified:true,node_context:context,ports:[port],execution_freshness_verified:false}:{status:'SUCCEEDED',output:structuredClone(state)};
  }},ctx,{targetOrigin:'http://localhost',targetBuild:'7.4.2'}):undefined})});
 f.handlers.set('transform.calculator',{...f.handler,modes:['expression']});
 f.graph.nodes.push({ref:source,type:'imports.text',inputs:[],outputs:[0]});
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 const r={...request(),target:{kind:'new',type:'transform.calculator',label:'Parse items'},inputs:[{source,output:0,input:0}],mode:'expression',parameters:{expressions:[]}};
 const refused=await f.runtime.runNodeApply(r);
 assert.equal(gestures,0);assert.equal(f.graph.nodes.length,1);assert.equal(refused.output.node,null);
 assert.equal(refused.cleanup_complete,fault==='denied_port');
 if(fault==='denied_port'){
  assert.equal(refused.status,'NOT_APPLIED');assert.equal(refused.effect_possible,false);assert.equal(refused.output.pending_phase,null);
  assert.match(refused.error.message,/Upstream port is not interactable/);
  f.runtime.assertPreparationAllowed();
  invalid=false;const corrected=await f.runtime.runNodeApply({...request(),operation_id:'corrected'});
  assert.equal(corrected.status,'SUCCEEDED',JSON.stringify(corrected));assert.equal(f.graph.nodes.length,2);
 }else{
  assert.equal(refused.status,'AMBIGUOUS');assert.equal(refused.output.pending_phase,'target');
  assert.throws(()=>f.runtime.assertPreparationAllowed());
 }
});

test('invalid filter output leaves the direct link intact and releases the node gate',async()=>{
 const source={document_id:'doc',workflow_id:'wf',node_id:'import'};
 const target={document_id:'doc',workflow_id:'wf',node_id:'result'};
 const port={index:0,native_index:0,active:true,port_guid:'import-output',tid:'MF;TF-1;Graph;Import;Output_Data-0'};
 const context={...source,verified:true,surface:'graph',locked:false};
 const state={origin:'http://localhost',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'doc'},scan:{complete:true},
  wizard:{status:'absent'},prepared_node_context:context,ui:{masks:[],dialogs:[],truncated:{elements:false,masks:false,dialogs:false},elements:[]}};
 const f=fixture({wrapDrivers:({operation},drivers)=>({...drivers,beforeTarget:ctx=>preflightFilterSource({operation,
  onRecord:async event=>structuredClone(event),receiptOptions:()=>assert.fail('The rejected port cannot authorize a preview gesture'),
  execute:async code=>code.includes('readOutputContext')
   ?{verified:true,node_context:context,ports:[port],execution_freshness_verified:false}
   :{status:'SUCCEEDED',output:structuredClone(state)}},ctx,{targetOrigin:'http://localhost',targetBuild:'7.4.2'})})});
 f.handlers.set('transform.filter_data',{...f.handler,modes:['conditions']});
 f.graph.nodes.push({ref:source,type:'imports.text',inputs:[],outputs:[0]},
  {ref:target,type:'transform.calculator',inputs:[0],outputs:[0]});
 f.graph.links.push({source:source.node_id,target:target.node_id,input:0,output:0});
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 const graphBefore=structuredClone(f.graph);
 const result=await f.runtime.runNodeApply({...request(),target:{kind:'new',type:'transform.filter_data',label:'Filter'},mode:'conditions',
  inputs:[{source,output:1,input:0}],parameters:{groups:[[{field:{kind:'input_field',name:'date'},type:'string',operator:'starts_with',value:'2026-',case_sensitive:true}]]}});
 assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
 assert.equal(result.effect_possible,false);
 assert.equal(result.cleanup_complete,true);
 assert.match(result.error.message,/Exact upstream filter port required/);
 assert.equal(result.output.node,null);
 assert.deepEqual(f.graph,graphBefore);
 f.runtime.assertPreparationAllowed();
});

const prefixes={enabled:false,name:'',label:''};
// A saved input is read and closed, then the preview of a REQUESTED source is refused: that stopped phase still needs its
// release. Refusals of the request against the saved inputs themselves are clean («saved inputs» below).
for(const [type,mode,preflight,parameters,sourceLabel] of [
 ['replace_columns','external',preflightReplacementSource,{output_mode:'replace',rules:[
  {field:{kind:'input_field',name:'Code'},type:'string',case_sensitive:true,other:{mode:'keep'},
   external:{port:1,value:'Value',replacement:'Replacement',information:[],unused:[]}}]},'replacement_input_1'],
 ['union_data','append_all',preflightUnion,{prefixes,tables:[{port:1,fields:[{source:'Code',main:'Code'}]}]},'union_input_1'],
 ['col_union_data','positional',preflightColUnion,{},'col_union_input_1'],
 ['enrich_data','left',preflightEnrich,{enrichment:{prefixes,tables:[{port:1,keys:[{main:'Code',lookup:'Code'}]}]}},'enrich_input_1'],
])for(const scenario of type==='union_data'?['settled','inactive','missing receipt','unconfirmed cleanup','changed graph',
 'changed graph between reads','lost Close reply','lost Close reply with late receipt','repainted node']:['settled'])
test(type+' preflight after cancelling input 0: '+scenario,async()=>{
 const wasActive=scenario!=='inactive';
 const nodeType='transform.'+type;
 const source={document_id:'doc',workflow_id:'wf',node_id:'import'};
 const target={document_id:'doc',workflow_id:'wf',node_id:'transform'};
 const rootTid=workflow.prefix+';WizrdMCF';
 const port={index:0,native_index:0,active:true,port_guid:'import-output',tid:workflow.prefix+';Graph;Import;Output_Data-0'};
 const field={name:'Code',label:'Code',type:'string',record_id:'code'};
 const graphContext=node=>({...node,verified:true,surface:'graph',locked:false});
 const lostClose=scenario.startsWith('lost Close reply');
 let active=wasActive,inputPort,mutation,closeReceipt,closeCalls=0,receiptReads=0;
 let receiptFault=scenario==='lost Close reply with late receipt'?'missing receipt':scenario;
 const config={targetOrigin:'http://localhost',targetBuild:'7.4.2'};
 const f=fixture({pinnedActions:actions,execute:async code=>{
  if(code.includes('action_key:"node.apply.transport"'))
   return {status:'SUCCEEDED',output:{value:await executePreflight(code)}};
  assert.match(code,/"receipt_read":true/);
  assert.ok(closeReceipt&&code.includes(JSON.stringify(closeReceipt.operation_id)));
  receiptReads++;
  return {status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',phase:'observed',
   operation_id:'apply',effect_possible:false,error:null,trace:[],output:receiptFault==='missing receipt'?{state:'missing'}:
    {state:'completed',receipt:{...closeReceipt,cleanup_complete:receiptFault!=='unconfirmed cleanup'}}};
 },wrapDrivers:({operation,receiptOptions,execute},drivers)=>({...drivers,beforeTarget:ctx=>preflight({operation,
  onRecord:async event=>structuredClone(event),
  // D32: Ungroup reads its inputs only after their source ran in this session; this scenario starts from that state.
  ...(type==='ungroup_data'?{nodeHistory:()=>[{cleanup_confirmed:true,outcome:{status:'SUCCEEDED',cleanup_complete:true,
   output:{node:source,cleanup_complete:true,execution:{status:'completed',execution_id:'import-run'}}}}]}:{}),
  receiptOptions:(id,actionKey,signature)=>{
   mutation={operation_id:id,action_key:actionKey};
   return receiptOptions(id,actionKey,signature);
  },execute},ctx,config)})});
 const executePreflight=async code=>{
   const wizardContext={...target,verified:true,surface:'wizard',tid:rootTid,locked:false,input_port:inputPort};
   if(mutation){
    const receipt={...mutation,status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};
    mutation=undefined;
    if(receipt.action_key==='node.input_port.open.internal'){
     assert.equal(active,wasActive);
     active=false;
     inputPort={direction:'input',port:0,native_index:0,port_guid:'transform-input',opening_operation_id:receipt.operation_id};
     const trace=wasActive?[{event:'input_port_deactivation_issued'}]:[];
     trace.push({event:'input_port_wizard_verified'});
     return {...receipt,output:{...inputPort,...target,verified:true,surface:'wizard'},trace};
    }
    assert.equal(receipt.action_key,'ui.act');
    assert.ok(inputPort);
    assert.ok(code.includes('"action":{"verb":"click","ref":"ui-close"}'));
    closeCalls++;
    inputPort=undefined;
    closeReceipt={...receipt,action_revision:'1',phase:'verified',output:{},error:null,trace:[]};
    if(lostClose)throw Error('Close reply lost');
    return closeReceipt;
   }
   if(code.includes('async page => (async function readGraph'))return structuredClone(f.graph);
   if(code.includes('async function readNodeMapping'))return {verified:true,inventory_complete:true,source_identity_verified:true,
    mapping_wizard:'TuneDataSourceMappingWizard',node_context:wizardContext,source_fields:[field],target_fields:[{...field,source:field}]};
   if(code.includes('readOutputContext'))return {verified:true,node_context:graphContext(source),ports:[port]};
   const owner=code.includes(JSON.stringify(source))?source:target;
   const wizard=inputPort?{status:'observed',stage:'input_mapping',root_tid:rootTid,root_ref:'ui-wizard'}:{status:'absent'};
   const elements=inputPort?[{tid:rootTid+';btnClose',ref:'ui-close',allowed_actions:['click']}]:[];
   return {status:'SUCCEEDED',output:{origin:'http://localhost',loginom_build:'7.4.2',workflow_ref:workflow,
    dom_epoch:{document:'doc'},scan:{complete:true},wizard,prepared_node_context:inputPort?wizardContext:graphContext(owner),
    ui:{masks:[],dialogs:[],truncated:{elements:false,masks:false,dialogs:false},elements}}};
 };
 const {validate}=createCandidateNodeSupport(config).nodeApplyHandlers.get(nodeType);
 f.handlers.set(nodeType,{...f.handler,modes:[mode],validate});
 f.graph.nodes.push({ref:source,type:'imports.text',inputs:[],outputs:[0,1],locked:false},
  {ref:target,type:nodeType,inputs:[0,1],outputs:[0],locked:false});
 const replaceExisting=type==='replace_columns';
 const connected=replaceExisting?[0,1]:[0];
 f.graph.links.push(...connected.map(input=>({source:source.node_id,target:target.node_id,input,output:0})));
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 const before=structuredClone(f.graph);

 const inputs=[{source,output:1,input:1,...(replaceExisting?{replace_existing:true}:{})}];
 await f.runtime.startNodeApply({...request(),target:{kind:'existing',type:nodeType,ref:target},mode,inputs,parameters});
 const {outcome:result}=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(active,false,JSON.stringify(result.error));
 assert.equal(inputPort,undefined);
 assert.deepEqual(f.graph,before);
 const lateReceipt=scenario==='lost Close reply with late receipt';
 assert.match(result.error?.message,lateReceipt?/Close reply lost/:
  new RegExp('Exact upstream '+sourceLabel+' port required'));
 assert.equal(result.status,wasActive?'AMBIGUOUS':'NOT_APPLIED');
 assert.equal(result.effect_possible,wasActive);
 assert.equal(result.cleanup_complete,!wasActive);
 assert.equal(result.output.pending_phase,wasActive?'target':null);
 if(!wasActive)return f.runtime.assertPreparationAllowed();
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
 if(lostClose)assert.ok(receiptReads>0);
 const graphChanged=scenario.startsWith('changed graph');
 if(scenario==='changed graph')f.graph.nodes[0].label='Manual edit';
 if(scenario==='repainted node')f.graph.nodes[1].dom_epoch=2;
 const retainedGraph=structuredClone(f.graph);
 const save=await f.runtime.run('package.save_checkpoint',{path:'/user/abc.lgp',conflict_policy:'replace'},{operationId:'blocked-save'});
 assert.equal(save.operation_id,'apply');
 assert.equal(save.status,'AMBIGUOUS');
 if(scenario==='changed graph between reads'){
  const observe=f.adapter.observe;
  f.adapter.observe=async(...args)=>{
   const first=await observe(...args);
   f.graph.nodes[0].label='Manual edit';
   return first;
  };
  retainedGraph.nodes[0].label='Manual edit';
 }
 if(lateReceipt)receiptFault='settled';
 const recover=id=>f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:id});
 let released=await recover('release');
 assert.ok(receiptReads>0);
 if(graphChanged||['missing receipt','unconfirmed cleanup'].includes(scenario)){
  assert.equal(released.status,'AMBIGUOUS');
  assert.equal(released.output.original_operation_pending,true);
  if(scenario==='changed graph between reads')assert.match(released.error.message,/Graph changed during pre-target release/);
  assert.match(released.output.next_step?.instruction??'',/Save As/);
  assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
  assert.deepEqual(f.graph,retainedGraph);
  assert.deepEqual(f.calls,['source']);
  if(graphChanged)return;
  receiptFault='settled';
  released=await recover('release-after-confirmation');
 }
 assert.equal(released.status,'SUCCEEDED',released.error?.message);
 assert.equal(released.output.goal_verified,false);
 const original=released.output.original_outcome;
 assert.equal(original.status,'FAILED');
 assert.equal(original.effect_possible,true);
 assert.equal(original.cleanup_complete,true);
 assert.deepEqual(original.output.node,target);
 assert.equal(original.output.pending_phase,null);
 assert.equal(original.output.package_saved,false);
 assert.equal(closeCalls,1);
 assert.equal(active,false);
 assert.deepEqual(f.graph,retainedGraph);
 assert.deepEqual(f.calls,['source']);
 f.runtime.assertPreparationAllowed();
});

// Live: in a reopened package a source that has not run gives the next node only a part of its fields, all of them linked.
// Every edit of an existing node first runs such sources; nodes with several inputs then check the request against their
// saved inputs before anything changes.
const column=(name,type='string',data_kind='Дискретный')=>({name,label:name,type,data_kind});
const savedInputKinds={
 join_data:{mode:'inner',preflight:preflightJoin,fields:[[column('Code'),column('Sum','real','Непрерывный')],[column('Code'),column('Name')]],
  parameters:key=>({keys:[{left:key,right:'Code'}],case_sensitive:true,include_joined_keys:false})},
 union_data:{mode:'append_all',preflight:preflightUnion,fields:[[column('Code'),column('Sum','real','Непрерывный')],[column('Code')]],
  parameters:key=>({prefixes,tables:[{port:1,fields:[{source:key,main:'Code'}]}]})},
 col_union_data:{mode:'positional',preflight:preflightColUnion,fields:[[column('Code'),column('Sum','real','Непрерывный')],[column('Code')]],parameters:()=>({})},
 enrich_data:{mode:'left',preflight:preflightEnrich,fields:[[column('Code'),column('Sum','real','Непрерывный')],[column('Code'),column('Name')]],
  parameters:key=>({enrichment:{prefixes,tables:[{port:1,keys:[{main:key,lookup:'Code'}]}]}})},
 replace_columns:{mode:'external',preflight:preflightReplacementSource,fields:[[column('Code')],[column('Value'),column('Replacement')]],
  parameters:key=>({output_mode:'replace',rules:[{field:{kind:'input_field',name:key},type:'string',case_sensitive:true,other:{mode:'keep'},
   external:{port:1,value:'Value',replacement:'Replacement',information:[],unused:[]}}]})},
 ungroup_data:{mode:'shares',preflight:preflightUngroup,fields:[[column('Group'),column('Total','real','Непрерывный')],
   [column('Group'),column('Item'),column('Share','real','Непрерывный')]],
  parameters:key=>({ungroup:{keys:[{total:key==='Code'?'Group':key,support:'Group'}],value_field:'Total',item_field:'Item',share_field:'Share',rounding:{format:'none'},balance:'none'}})},
};
async function savedInputs(type,{inactive=[],cascade=false,run='completed',key='Code',deactivates=true,parameters,replaced,fields}={}){
 const kind=savedInputKinds[type],nodeType='transform.'+type,config={targetOrigin:'http://localhost',targetBuild:'7.4.2'};
 const sources=[{document_id:'doc',workflow_id:'wf',node_id:'left'},{document_id:'doc',workflow_id:'wf',node_id:'right'}];
 const target={document_id:'doc',workflow_id:'wf',node_id:'transform'},rootTid=workflow.prefix+';WizrdMCF';
 const graphContext={...target,verified:true,surface:'graph',locked:false};
 const fresh={document_id:'doc',workflow_id:'wf',node_id:'fresh'},previewRoot=workflow.prefix+';ModelForm;PreviewWindow',freshPort='MF;TF-1;Graph;fresh;Output_Data-0';
 if(replaced!==undefined)sources.push(fresh);
 const count={opens:0,closes:0},ports=[],runs=[],idle=new Set(inactive);let open,opened,mutation,preview=false,active=deactivates;
 const stored=port=>kind.fields[port].map((f,index)=>({...f,index,record_id:'r'+port+index,field_id:'f'+port+index}));
 const mapping=port=>{
  const all=stored(port),full={source_fields:all,target_fields:all.map(f=>({...f,source:f}))};
  // Until its source runs, only the first field is known, and it looks complete: linked, nothing empty.
  return idle.has(sources[port].node_id)?{source_fields:full.source_fields.slice(0,1),target_fields:full.target_fields.slice(0,1)}:full;
 };
 const read=code=>{
  const wizardContext={...target,verified:true,surface:'wizard',tid:rootTid,locked:false,input_port:opened};
  if(mutation){
   const receipt={...mutation,status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};mutation=undefined;
   if(receipt.action_key==='node.input_port.open.internal'){
    open=Number(/"port":(\d+)/.exec(code)[1]);count.opens++;ports.push(open);
    const trace=active?[{event:'input_port_deactivation_issued'}]:[];active=false;trace.push({event:'input_port_wizard_verified'});
    opened={direction:'input',port:open,native_index:open,port_guid:'in-'+open,opening_operation_id:receipt.operation_id};
    return {...receipt,output:{...opened,...target,verified:true,surface:'wizard'},trace};
   }
   if(code.includes('"ref":"ui-fresh"'))preview=code.includes('"key":"F3"');
   else if(code.includes('"ref":"ui-preview-close"'))preview=false;
   else{count.closes++;open=undefined;}
   return {...receipt,action_revision:'1',phase:'verified',output:{},error:null,trace:[]};
  }
  if(code.includes('async page => (async function readGraph'))return structuredClone(f.graph);
  const asked=sources.find(source=>code.includes(JSON.stringify(source)));
  if(code.includes('readOutputContext'))return {verified:true,node_context:{...asked,verified:true,surface:'graph',locked:false},
   ports:[{index:0,native_index:0,active:!idle.has(asked.node_id),port_guid:'out-'+asked.node_id,tid:'MF;TF-1;Graph;'+asked.node_id+';Output_Data-0'}]};
  if(code.includes('async function readNodePreviewSchema'))return preview?{verified:true,settings_changed:false,inventory_complete:true,node_id:'fresh',
   port_guid:'out-fresh',port:0,root_tid:previewRoot,fields:fields.map((name,index)=>({index,record_id:'p'+index,name,label:name,type:name==='Share'?'real':'string'}))}:{verified:false,reason:'preview_absent'};
  if(code.includes('async function readNodeMapping'))return {verified:true,inventory_complete:true,source_identity_verified:true,
   mapping_wizard:'TuneDataSourceMappingWizard',node_context:wizardContext,...mapping(open)};
  const wizard=open===undefined?{status:'absent'}:{status:'observed',stage:'input_mapping',root_tid:rootTid,root_ref:'ui-wizard'};
  return {status:'SUCCEEDED',output:{origin:'http://localhost',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'doc'},scan:{complete:true},
   wizard,prepared_node_context:open!==undefined?wizardContext:asked?{...asked,verified:true,surface:'graph',locked:false}:graphContext,
   ...asked===fresh?{nodes:[{node_ref:{workflow_ref:workflow,node_label:'fresh'},bounding_box:{},ports:[{tid:freshPort,ui_ref:'ui-fresh'}]}]}:{},
   ui:{masks:[],dialogs:[],truncated:{elements:false,masks:false,dialogs:false},elements:[...open===undefined?[]:[{tid:rootTid+';btnClose',ref:'ui-close',allowed_actions:['click']}],
     ...asked!==fresh?[]:[{tid:freshPort,ref:'ui-fresh',kind:'port',allowed_actions:['click','press']},
      ...preview?[{tid:previewRoot+';p.h;close',ref:'ui-preview-close',allowed_actions:['click']}]:[]]]}}};
 };
 const runner={
  createDriver:()=>({prepare:async()=>{},waitCompleted:async()=>run==='completed'
   ?{verified:true,owner_verified:true,status:'completed',execution_id:'source-run'}
   :{verified:true,failure_verified:true,cleanup_complete:true,status:'failed',execution_id:'source-run',error:{message:'Файл не найден'}}}),
  finishGraph:async(channel,driver,mode,node)=>{runs.push(node.node_id);if(run==='completed'){idle.delete(node.node_id);if(cascade)idle.clear();}return {execution_id:'source-run'};},
 };
 const f=fixture({execute:async code=>code.includes('action_key:"node.apply.transport"')?{status:'SUCCEEDED',output:{value:read(code)}}:assert.fail('unexpected call'),
  wrapDrivers:({operation,receiptOptions,execute},drivers)=>{
   const options={operation,execute,now:Date.now,onRecord:async event=>structuredClone(event),
    receiptOptions:(id,actionKey,signature)=>{mutation={operation_id:id,action_key:actionKey};return receiptOptions(id,actionKey,signature);}};
   // The runtime sets the request on the operation before it builds the drivers.
   return withSourceActivation({...drivers,beforeTarget:ctx=>kind.preflight(options,ctx,config)},options,{...config,...runner});
  }});
 const {validate}=createCandidateNodeSupport(config).nodeApplyHandlers.get(nodeType);
 f.handlers.set(nodeType,{...f.handler,modes:[kind.mode],validate});
 f.graph.nodes.push(...sources.map(ref=>({ref,label:ref.node_id,type:'imports.text',inputs:[],outputs:[0],locked:false})),{ref:target,type:nodeType,inputs:[0,1],outputs:[0],locked:false});
 f.graph.links.push(...sources.filter(s=>s!==fresh).map((s,input)=>({source:s.node_id,target:target.node_id,input,output:0})));
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 f.adapter.mutate=async effect=>{
  const {edge}=effect.parameters;f.calls.push(effect.kind);
  f.graph.links=[...f.graph.links.filter(l=>l.input!==edge.input),...effect.kind==='connect'?[edge]:[]];
  return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
 };
 const r={...request(),target:{kind:'existing',type:nodeType,ref:target},mode:kind.mode,
  inputs:replaced===undefined?[]:[{source:fresh,output:0,input:replaced,replace_existing:true}],parameters:parameters??kind.parameters(key)};
 const result=await f.runtime.runNodeApply(r);
 return {f,result,count,ports,runs,target};
}

for(const type of Object.keys(savedInputKinds))
test('source activation: '+type+' runs each inactive source once, then the edit sees the whole schema',async()=>{
 const {result,count,runs}=await savedInputs(type,{inactive:['left','right']});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(runs,['left','right']);assert.deepEqual(count,{opens:2,closes:2});
});
for(const type of Object.keys(savedInputKinds))
test('source activation: '+type+' with active sources starts no run',async()=>{
 const {result,runs}=await savedInputs(type);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(runs,[]);
});
test('source activation: a source activated through a common ancestor is not run again',async()=>{
 const {result,runs}=await savedInputs('join_data',{inactive:['left','right'],cascade:true});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(runs,['left']);
});
test('source activation: a source that cannot run is a clean refusal before any change',async()=>{
 const {f,result,count,runs}=await savedInputs('join_data',{inactive:['left'],run:'failed'});
 assert.equal(result.status,'FAILED',JSON.stringify(result.error));
 assert.equal(result.cleanup_complete,true);assert.equal(result.output.pending_phase,null);assert.equal(result.output.node,null);
 assert.match(result.error.message,/source node «left» feeding this node could not run.*Файл не найден/);
 assert.equal(result.output.next_step.tool,'dock_node_apply');assert.match(result.output.next_step.instruction,/settings were not changed/);
 assert.deepEqual(runs,['left']);assert.equal(count.opens,0);f.runtime.assertPreparationAllowed();
});
for(const type of Object.keys(savedInputKinds).filter(t=>t!=='col_union_data'))
for(const deactivates of [true,false])
test('saved inputs: '+type+' with an absent field is a clean failure naming it, node active='+deactivates,async()=>{
 const {f,result,runs,target}=await savedInputs(type,{key:'Cod',deactivates});
 assert.equal(result.status,'FAILED',JSON.stringify(result.error));
 assert.equal(result.cleanup_complete,true);assert.equal(result.output.pending_phase,null);assert.equal(result.output.node,null);
 assert.match(result.error.message,/Visible input fields: input 0: (Code|Group)/);
 assert.equal(result.output.next_step.tool,'dock_node_apply');
 assert.equal(result.output.next_step.original_operation_id,'apply');
 assert.ok(result.output.next_step.instruction.includes(JSON.stringify(target)));
 assert.deepEqual(runs,[]);f.runtime.assertPreparationAllowed();
 const compact=compactNodeResult({operation_id:'apply',state:'settled',outcome:result});
 assert.equal(compact.status,'FAILED');assert.equal(compact.next_step.instruction,result.output.next_step.instruction);
 assert.match(compact.error.message,/Visible input fields/);
 // The Desktop write gate admits the corrected request.
 let settled=false;
 const graph={document_id:'doc',workflow_ref:workflow,complete:true,interaction_ready:true,nodes:[],links:[],foreign_links:[]};
 const gate=createStepRetry({workspace:()=>({document_id:'doc',workflow_ref:workflow}),receipt:id=>settled&&id==='apply'?result:undefined,rebound:()=>null,unsettled:()=>false,busy:()=>false,
  confirmedSave:()=>false,label:()=>'',observe:async()=>({status:'READY',document_id:'doc',workflow_ref:workflow,graph,package_ref:{path:'/p.lgp'},modified:true})});
 const step=gate.admit('dock_node_apply',{operation_id:'apply'});settled=true;
 await gate.finish('dock_node_apply',{operation_id:'apply'},{structuredContent:result},step.step,new AbortController().signal);
 assert.equal(gate.admit('dock_node_apply',{operation_id:'corrected'}).blocked,undefined);
});
// Live 28.12: a finished enrichment was given a new source for one input and a key that only the new source has. The key was looked
// for in the fields of the old source, so the correction the person had chosen was refused.
const replacedInput={
 join_data:{fields:['NewCode','Name'],parameters:key=>({keys:[{left:'Code',right:key}],case_sensitive:true,include_joined_keys:false})},
 union_data:{fields:['NewCode'],parameters:key=>({prefixes,tables:[{port:1,fields:[{source:key,main:'Code'}]}]})},
 col_union_data:{fields:['NewCode'],parameters:()=>({})},
 enrich_data:{fields:['NewCode','Name'],parameters:key=>({enrichment:{prefixes,tables:[{port:1,keys:[{main:'Code',lookup:key}]}]}})},
 replace_columns:{fields:['NewCode','Replacement'],parameters:key=>({output_mode:'replace',rules:[{field:{kind:'input_field',name:'Code'},type:'string',case_sensitive:true,
  other:{mode:'keep'},external:{port:1,value:key,replacement:'Replacement',information:[],unused:[]}}]})},
 ungroup_data:{fields:['Team','Item','Share'],parameters:key=>({ungroup:{keys:[{total:'Group',support:key==='NewCode'?'Team':key}],value_field:'Total',item_field:'Item',share_field:'Share',
  rounding:{format:'none'},balance:'none'}})},
};
for(const [type,{fields,parameters}] of Object.entries(replacedInput))
test('a replaced input is checked against its new source, the others as they are saved: '+type,async()=>{
 const {f,result,ports}=await savedInputs(type,{replaced:1,fields,parameters:parameters('NewCode')});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.deepEqual(ports,[0]);assert.deepEqual(f.calls.filter(c=>['remove_link','connect'].includes(c)),['remove_link','connect']);
 assert.deepEqual(f.graph.links.map(l=>[l.source,l.input]),[['left',0],['fresh',1]]);
});
for(const type of Object.keys(replacedInput).filter(t=>t!=='col_union_data'))
test('a key that the new source lacks as well is refused with the fields of that source: '+type,async()=>{
 const {fields,parameters}=replacedInput[type],{f,result}=await savedInputs(type,{replaced:1,fields,parameters:parameters('Absent')});
 assert.equal(result.status,'FAILED',JSON.stringify(result.error));assert.equal(result.cleanup_complete,true);assert.equal(result.output.pending_phase,null);
 assert.match(result.error.message,new RegExp('Visible input fields: input 0: (?:Code|Group).*; input 1 \\(new source\\): '+fields.join(', ')+'$'));
 assert.deepEqual(f.graph.links.map(l=>l.source),['left','right']);assert.ok(!f.calls.includes('remove_link'));f.runtime.assertPreparationAllowed();
});
test('saved inputs: the absent join key is named',async()=>{
 const {result}=await savedInputs('join_data',{key:'Cod'});
 assert.match(result.error.message,/Join key is absent or ambiguous: input 0 has no single field "Cod"/);
});

// Live 28.12: a new enrichment with three inputs was made while the source of its third input was selected, so Loginom drew that link to
// input 0 itself. Its removal stopped before the delete command; the release was refused and the conversation stayed locked.
for(const seen of ['at once','only by the release'])test('a stopped removal of a link that Loginom drew itself is released with the node and its links, settled '+seen,async()=>{
 const f=fixture(),ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id}),ids=['main','sums','replies'];
 f.handlers.set('transform.enrich_data',{...f.handler,modes:['left']});
 f.graph.nodes.push(...ids.map(id=>({ref:ref(id),type:'transform.calculator',label:id,position:{x:16,y:16},inputs:[0],outputs:[0],locked:false})));
 const receipt={status:'AMBIGUOUS',effect_possible:true,deletion_unconfirmed:true,cleanup_complete:true,
  error:'Owned link selection or graph changed before deletion: the delete command changed (toolbar → unavailable)'};
 const done={status:'SUCCEEDED',cleanup_complete:true,effect_possible:true},made=()=>f.graph.nodes.find(n=>n.ref.node_id==='new');
 f.adapter.wait=async()=>{};
 f.adapter.mutate=async({kind,parameters:p})=>{
  f.calls.push(kind);
  if(kind==='create'){
   f.graph.nodes.push({ref:ref('new'),type:p.type,label:'Дополнение данных',position:p.position,inputs:[0,1],outputs:[0],locked:false});
   f.graph.links.push({source:'replies',output:0,target:'new',input:0});
  }else if(kind==='rename')made().label=p.label;
  else{if(seen!=='at once')f.graph.interaction_ready=false;return structuredClone(receipt);}
  return done;
 };
 f.adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:true,receipt});
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 await f.runtime.startNodeApply({...request(),target:{kind:'new',type:'transform.enrich_data',label:'Показатели',position:{x:320,y:280}},mode:'left',
  inputs:ids.map((id,input)=>({source:ref(id),output:0,input}))});
 let {outcome}=await f.runtime.waitNodeApply('apply',{timeoutMs:5000});
 const removals=f.calls.filter(c=>c==='remove_link').length;
 if(seen==='at once')assert.match(outcome.error.message,/^Graph gesture refused before effect: Owned link selection/);
 else{
  assert.equal(outcome.status,'AMBIGUOUS');assert.equal(outcome.output.pending_phase,'target');f.graph.interaction_ready=true;
  const released=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release'});
  assert.equal(released.status,'SUCCEEDED',JSON.stringify(released.error));outcome=released.output.original_outcome;
 }
 assert.equal(removals,seen==='at once'?2:1);assert.deepEqual(f.calls.slice(0,3),['source','create','rename']);assert.equal(f.calls.length,3+removals);
 const {output}=outcome;
 assert.equal(output.status,'FAILED');assert.deepEqual(output.node,ref('new'));assert.equal(output.pending_phase,null);
 assert.deepEqual(output.warnings.map(w=>w.slice(0,w.indexOf('.'))),[
  ...ids.map((id,input)=>'The scheme has no link from output 0 of «'+id+'» ('+id+') to input '+input+' of this node'),
  'Loginom itself linked output 0 of «replies» (replies) to input 0 of this node when it was made, and that link is still there']);
 assert.match(output.warnings.at(-1),/replace_existing:true.*remove_inputs/);
 assert.deepEqual(f.graph.links,[{source:'replies',output:0,target:'new',input:0}]);
 f.runtime.assertPreparationAllowed();
});

test('fresh reopened graph is bound before source schema preflight',async()=>{
 let bound=false,preflightReads=0;
 const f=fixture({wrapDrivers:(_context,drivers)=>({...drivers,beforeTarget:async()=>{assert.equal(bound,true);preflightReads++;}})});
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 const observe=f.adapter.observe;f.adapter.observe=async(...args)=>{bound=true;return observe(...args);};
 assert.equal((await f.runtime.runNodeApply(request())).status,'SUCCEEDED');assert.equal(preflightReads,1);
});

test('foreign graph cannot reach source preflight after workflow verification',async()=>{
 let preflightReads=0;
 const f=fixture({wrapDrivers:(_context,drivers)=>({...drivers,beforeTarget:async()=>{preflightReads++;}})});
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 f.adapter.observe=async()=>({...f.graph,document_id:'foreign'});
 assert.notEqual((await f.runtime.runNodeApply(request())).status,'SUCCEEDED');assert.equal(preflightReads,0);assert.equal(f.graph.nodes.length,0);
});

for(const corruptAck of [false,true])test('completed target inspection uses real journal ACK with URL/Cyrillic label, corrupt='+corruptAck,async t=>{
 const directory=await mkdtemp(join(tmpdir(),'lab1041-runtime-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const journal=createExecutionJournal({directory,metadata:{sessionId:'offline-lab1041'}});
 let lost=false;
 const f=fixture({record:async event=>{
  const saved=await journal(event);
  if(event.phase==='node_phase_completed'&&event.receipt.phase==='target'&&!lost){lost=true;throw Error('lost target phase ACK');}
  if(corruptAck&&event.phase==='node_target_reconciled')saved.result.node.label='corrupt-label';
  return saved;
 }});
 const r=request(),label='Итог https://example.org/путь_Кириллица';delete r.target.label;
 const mutate=f.adapter.mutate;f.adapter.mutate=async effect=>{const result=await mutate(effect);if(effect.kind==='create')f.graph.nodes[0].label=label;return result;};
 assert.equal((await f.runtime.runNodeApply(r)).status,'AMBIGUOUS');
 const count=f.calls.length;
 if(corruptAck)await assert.rejects(f.runtime.inspect({operationId:'apply'}),/journal acknowledgement differs/);
 else assert.equal((await f.runtime.inspect({operationId:'apply'})).output.internal_resume_available,true);
 assert.equal(f.calls.length,count);assert.equal(f.graph.nodes[0].label,label);
 assert.ok(f.events.some(event=>event.phase==='node_target_reconciled'));
});

function targetRecoveryFixture({fault='rename',...options}={}){
 const f=fixture(options),mutate=f.adapter.mutate;let lose=true;
 const workflowReceipt={status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id:'doc',workflow_ref:workflow};
 f.adapter.activateWorkflow=async()=>structuredClone(workflowReceipt);
 f.adapter.verifyWorkflow=async()=>structuredClone(workflowReceipt);
 f.adapter.mutate=async e=>{
  const result=await mutate(e);
  if(e.kind==='create')f.graph.nodes[0].label='Imported';
  if(e.kind==='rename')f.graph.nodes[0].label=e.parameters.label;
  if(e.kind===fault&&lose){lose=false;throw Error('lost graph reply after effect');}
  return result;
 };
 return f;
}
test('composite target inspect verifies create/rename receipts without repeating effects or releasing the gate',async()=>{
 for(const fault of ['create','rename']){
  const f=targetRecoveryFixture({fault});
  const paused=await f.runtime.runNodeApply(request());assert.equal(paused.output.pending_phase,'target');
  const count=f.calls.length;
  const inspected=await f.runtime.inspect({operationId:'apply'});
  assert.equal(inspected.output.internal_resume_available,true);assert.equal(f.calls.length,count);
  assert.ok(!f.calls.includes('open'));assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
  await assert.rejects(f.runtime.runNodeApply({...request(),operation_id:'other'}),/pending/);
  await f.runtime.inspect({operationId:'apply'});assert.equal(f.calls.length,count);
  const resumed=await f.runtime.runNodeApply(request(),{resume:true});assert.equal(resumed.status,'SUCCEEDED');
  assert.equal(f.calls.filter(c=>c==='create').length,1);assert.equal(f.calls.filter(c=>c==='rename').length,1);
  assert.equal(f.calls.filter(c=>c==='open').length,1);f.runtime.assertPreparationAllowed();
  assert.equal(f.events.filter(e=>e.phase==='node_target_reconciled').length,1);
 }
});
test('composite target recovery rejects unknown cleanup, wrong labels and foreign graph effects',async()=>{
 for(const variant of ['unknown','unclean','label','epoch','foreign']){
  const f=targetRecoveryFixture();f.graph.dom_epoch=1;
  await f.runtime.runNodeApply(request());
  if(variant==='unknown')f.adapter.reconcile=async()=>({verified:false,cleanup_complete:true});
  if(variant==='unclean')f.adapter.reconcile=async()=>({verified:true,cleanup_complete:false});
  if(variant==='label')f.graph.nodes[0].label='Wrong';
  if(variant==='epoch')f.graph.dom_epoch=2;
  if(variant==='foreign')f.graph.links.push({source:'other',output:0,target:'new',input:0});
  const count=f.calls.length,inspected=await f.runtime.inspect({operationId:'apply'});
  assert.equal(inspected.output.internal_resume_available,false);
  await assert.rejects(f.runtime.runNodeApply(request(),{resume:true}),/unresolved phase/);
  assert.equal(f.calls.length,count);assert.ok(!f.calls.includes('open'));
 }
});
test('target graph and source are checked again before explicit composite resume',async()=>{
 for(const variant of ['graph','source']){
  const f=targetRecoveryFixture();let changed=false;
  f.drivers.verifySource=async()=>({verified:true,cleanup_complete:true,source:changed?'changed':'original'});
  await f.runtime.runNodeApply(request());await f.runtime.inspect({operationId:'apply'});
  if(variant==='graph')f.graph.nodes[0].label='External edit';else changed=true;
  const count=f.calls.length,result=await f.runtime.runNodeApply(request(),{resume:true});
  assert.equal(result.status,'AMBIGUOUS');assert.equal(f.calls.length,count);assert.ok(!f.calls.includes('open'));
 }
});
test('target recovery journal failure and concurrent inspection retain the original gate',async()=>{
 const f=targetRecoveryFixture();await f.runtime.runNodeApply(request());f.failRecord('node_target_reconciled');
 await assert.rejects(f.runtime.inspect({operationId:'apply'}),/disk unavailable/);
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);assert.ok(!f.calls.includes('open'));
 f.failRecord(null);let release;const observe=f.adapter.observe;
 f.adapter.observe=async()=>{await new Promise(r=>{release=r});return observe();};
 const inspecting=f.runtime.inspect({operationId:'apply'});
 for(let i=0;!release&&i<100;i++)await new Promise(r=>setImmediate(r));assert.ok(release);
 await assert.rejects(f.runtime.runNodeApply({...request(),operation_id:'other'}),/running/);
 release();await inspecting;assert.ok(!f.calls.includes('open'));
});
test('recovered target never extends the original configuration deadline',async()=>{
 let time=1000;const f=targetRecoveryFixture({now:()=>time});
 await f.runtime.runNodeApply(request());time=40000;
 await f.runtime.inspect({operationId:'apply'});
 const count=f.calls.length,result=await f.runtime.runNodeApply(request(),{resume:true});
 assert.equal(result.status,'AMBIGUOUS');assert.equal(f.calls.length,count);assert.ok(!f.calls.includes('open'));
});

test('source deactivation proof cannot become a no-effect refusal when later palette preflight fails',async()=>{
 const f=fixture({wrapDrivers:(_context,drivers)=>({...drivers,beforeTarget:async()=>({verified:true,cleanup_complete:true,effect_possible:true})})});
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 f.adapter.preflight=async()=>{throw Error('Component unavailable');};
 const result=await f.runtime.runNodeApply(request());
 assert.equal(result.status,'AMBIGUOUS');assert.equal(result.effect_possible,true);
 assert.equal(result.output.pending_phase,'target');assert.equal(f.graph.nodes.length,0);
});

const inspectedSourceProof=()=>({verified:true,cleanup_complete:true,effect_possible:true,settings_changed:false,
 target_refusal:{phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'missing_values_preflight_completed'}});
function refusedAfterSource(proof=inspectedSourceProof()){
 const f=fixture({wrapDrivers:(_context,drivers)=>({...drivers,beforeTarget:async()=>proof})});
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,document_id:'doc',workflow_ref:workflow,effect_possible:false,cleanup_complete:true});
 f.adapter.activateWorkflow=f.adapter.verifyWorkflow;
 const mutate=f.adapter.mutate;
 f.adapter.mutate=async e=>e.parameters.position?.x===320?{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:'Requested drop surface is not reachable'}:mutate(e);
 return f;
}
test('verified source activity effect and refused graph settle FAILED, preserving ID and allowing a corrected new request',async()=>{
 const f=refusedAfterSource(),r=request();
 await f.runtime.startNodeApply(r);const job=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:1000});assertJob(job);
 assert.equal(job.outcome.status,'FAILED');assert.equal(job.outcome.effect_possible,true);assert.equal(job.outcome.cleanup_complete,true);
 assert.equal(job.outcome.output.pending_phase,null);assert.equal(job.outcome.output.node,null);assert.equal(f.graph.nodes.length,0);
 f.runtime.assertPreparationAllowed();assert.equal((await f.runtime.inspect({operationId:r.operation_id})).output.state,'resolved');
 const count=f.calls.length;assert.equal((await f.runtime.runNodeApply(r)).status,'FAILED');assert.equal(f.calls.length,count);
 assert.throws(()=>f.runtime.startNodeApply({...r,target:{...r.target,position:{x:500,y:280}}},{resume:true}),/different parameters/);
 await assert.rejects(f.runtime.runNodeApply(r,{resume:true}),/original inspected/);
 const corrected={...r,operation_id:'corrected',target:{...r.target,position:{x:500,y:280}}};
 assert.equal((await f.runtime.runNodeApply(corrected)).status,'SUCCEEDED');assert.equal(f.graph.nodes.length,1);
});
// D19b: this FAILED refusal named no request, so step-retry left it check_required and the Desktop write gate kept the
// write unknown, refusing the corrected request (LOGINOM_CALL_UNCERTAIN) as in D19.
test('the refused target after a verified source check names its corrected NEW request and releases its step',async()=>{
 const f=refusedAfterSource(),r=request(),signal=AbortSignal.timeout(2000),scope={document_id:r.document_id,workflow_ref:r.workflow_ref};
 const step=createStepRetry({workspace:()=>scope,observe:async()=>null,
  busy:()=>f.runtime.stepCheckBusy(),unsettled:()=>f.runtime.hasUnsettledWork(),
  receipt:id=>f.runtime.stepReceipt(id),rebound:id=>f.runtime.stepReboundScope(id),
  checkContinuation:async()=>null,settleUnapplied:async()=>false,confirmedSave:()=>null,label:()=>r.target.label});
 const admitted=step.admit('dock_node_apply',r);
 const refused=await f.runtime.runNodeApply(r),next=refused.output.next_step;
 assert.equal(refused.status,'FAILED');assert.equal(refused.output.node,null);
 assert.deepEqual([next?.tool,next?.original_operation_id],['dock_node_apply',r.operation_id]);
 assert.ok(next.instruction.startsWith('No node was created')&&next.instruction.endsWith('target:'+JSON.stringify(r.target)+'.'),next.instruction);
 const reply=await step.finish('dock_node_apply',r,{structuredContent:refused},admitted.step,signal);
 assert.deepEqual(reply._meta.loginomFields.step,{outcome:'released',retryAvailable:false,reason:'partial_effect',persistence:'unknown',save:null});
});
for(const [label,change] of [
 ['missing proof',p=>delete p.target_refusal],['unverified source',p=>p.verified=false],
 ['unfinished source cleanup',p=>p.cleanup_complete=false],['settings changed',p=>p.settings_changed=true],
 ['foreign verification',p=>p.target_refusal.verification='other'],
 ['unfinished refusal cleanup',p=>p.target_refusal.cleanup_complete=false],
 ['unknown settings',p=>p.target_refusal.settings_unchanged=false],
])test('target refusal retains uncertainty for '+label,async()=>{
 const proof=inspectedSourceProof();change(proof);const f=refusedAfterSource(proof);
 const r=await f.runtime.runNodeApply(request());assert.equal(r.status,'AMBIGUOUS');
 assert.equal(r.output.pending_phase,'target');assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|uncertain/);
});
test('known source inspection cannot clear a lost target gesture reply',async()=>{
 const f=refusedAfterSource();f.adapter.mutate=async()=>{throw Error('reply lost');};
 const r=await f.runtime.runNodeApply(request());assert.equal(r.status,'AMBIGUOUS');assert.equal(r.cleanup_complete,false);
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|uncertain/);
});
test('refusal journal failure keeps the operation pending',async()=>{
 const f=refusedAfterSource();f.failRecord('node_phase_refused');
 const r=await f.runtime.runNodeApply(request());assert.equal(r.status,'AMBIGUOUS');assert.equal(r.cleanup_complete,false);
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/pending|uncertain/);
});

test('clipped explicit coordinates refuse before any source, browser or journal effect; corrected omission is accepted',async()=>{
 const f=fixture();const bad=request();bad.target.position={x:8,y:8};
 await assert.rejects(f.runtime.runNodeApply(bad),/target\.position\.x.*64/);
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.events,[]);assert.equal(f.graph.nodes.length,0);
 const corrected=request();corrected.operation_id='corrected-edge';delete corrected.target.position;
 f.adapter.choosePosition=async()=>({x:104,y:200});
 const result=await f.runtime.runNodeApply(corrected);assert.equal(result.status,'SUCCEEDED');assert.equal(f.graph.nodes.length,1);
 assert.deepEqual(f.graph.nodes[0].position,{x:104,y:200});
});

test('public node inspect/resume recovers a lost precondition refusal without repeating the created node',async()=>{
 const f=fixture(),r=request(),mutate=f.adapter.mutate;let refused;
 f.handlers.set('transform.sorting',{...f.handler,modes:['keys']});r.target.type='transform.sorting';r.mode='keys';
 const source={document_id:'doc',workflow_id:'wf',node_id:'source'};
 f.graph.nodes.push({ref:source,type:'imports.text',label:'Original',position:{x:80,y:80},inputs:[],outputs:[0]});
 r.inputs=[{source,output:0,input:0}];
 f.adapter.mutate=async e=>{
  if(e.kind==='connect'){
   if(!refused){refused={status:'FAILED',action_key:'link.create',operation_id:e.id,phase:'preconditions',effect_possible:false,cleanup_complete:true,error:{code:'CAPABILITY_ERROR'}};throw Error('lost refusal reply');}
   f.calls.push('connect');f.graph.links.push(e.parameters.edge);return {status:'SUCCEEDED',cleanup_complete:true};
  }
  const result=await mutate(e);if(e.kind==='create')f.graph.nodes.find(n=>n.ref.node_id==='new').inputs=[0];return result;
 };
 f.adapter.reconcile=async()=>({completed:true,verified:false,cleanup_complete:true,receipt:refused});
 const initial=await f.runtime.runNodeApply(r);assert.equal(initial.output.pending_phase,'target');
 const count=f.calls.length;await f.runtime.inspect({operationId:r.operation_id});
 assert.equal(f.calls.length,count);assert.equal(f.calls.includes('open'),false);
 const result=await f.runtime.runNodeApply(r,{resume:true});assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(f.calls.filter(c=>c==='create').length,1);assert.equal(f.calls.filter(c=>c==='connect').length,1);
 assert.equal(f.graph.nodes.length,2);assert.equal(f.graph.links.length,1);
});

for(const fault of [null,'cleanup','foreign','table','execution','inbound','transport','journal'])test('JavaScript 212x4 full refusal frees the gate only after workflow return: '+fault,async()=>{
 const f=fixture({wrapDrivers:(context,drivers)=>({...drivers,
  finish:async mode=>({verified:true,cleanup_complete:true,mode,execution_started:mode==='execute',execution_id:mode==='execute'?'exec':null}),
  waitExecution:async()=>({verified:true,cleanup_complete:true,status:'completed',execution_id:'exec'}),
  readOutput:async(read,ctx)=>{
   context.operation.cleanupConfirmed=true;
   if(read.coverage!=='full')return {verified:true,cleanup_complete:true,execution_id:ctx.execution.execution_id,status:'partial',evidence_ref:'sample',
    ports:[{port:0,port_guid:'port',fresh:true,execution_id:ctx.execution.execution_id,schema:[],row_count:212,sample:[],sample_rows:0,sample_complete:false,
     precision:{numbers_verified:true,limitations:[],strings:'exact'}}]};
   const returned={verified:true,source_table:{view_guid:'view',port_guid:'port',table_tid:'table'},
    node_context:{...ctx.node,verified:true,surface:'graph'},execution_started:false,reopen_performed:false};
   const refusal={phase:'read',status:'FAILED',verification:'javascript_full_bound_refused',effect_possible:false,
    cleanup_complete:true,settings_unchanged:true,proof:{table:structuredClone(returned.source_table),row_count:212,sample_rows:100,execution:structuredClone(ctx.execution),returned}};
   if(fault==='cleanup')returned.verified=false;
   if(fault==='foreign')returned.node_context.node_id='other';
   if(fault==='table')returned.source_table.port_guid='other';
   if(fault==='execution')refusal.proof.execution.execution_id='other';
   if(fault==='inbound')refusal.proof.row_count=100;
   if(fault==='transport')context.operation.transportUncertain=true;
   const error=Error('JavaScript full output has 212 rows; limit is 100. Read a sample of at most 100 rows or verify the downloaded CSV Export.');
   error.nodePhaseRefusal=refusal;throw error;
  }})});
 f.handlers.set('programming.javascript',{...f.handler,modes:['script'],fullUiOutput:true});
 const p=request();p.target.type='programming.javascript';p.mode='script';p.finish='execute';
 p.read={ports:[0],sample_rows:100,require_exact_numbers:true,coverage:'full'};
 if(fault==='journal')f.failRecord('node_phase_refused');
 const r=await f.runtime.runNodeApply(p);
 assert.equal(new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema)(r.output).valid,true);
 assert.equal(r.status,fault?'AMBIGUOUS':'FAILED',JSON.stringify(r));assert.equal(r.cleanup_complete,!fault);
 if(fault){assert.throws(()=>f.runtime.assertPreparationAllowed());await assert.rejects(f.runtime.runNodeApply({...request(),operation_id:'next'}),/pending/);}
 else{
  assert.match(r.output.error.message,/212.*100/);assert.match(r.output.next_step.instruction,/sample.*CSV/);
  assert.equal(r.output.pending_phase,null);assert.equal(r.output.execution.status,'completed');
  assert.equal(r.output.output.status,'not_refreshed');
  assert.equal((await f.runtime.inspect({operationId:'apply'})).output.state,'resolved');
  f.runtime.assertPreparationAllowed();
  const next=await f.runtime.runNodeApply({...p,operation_id:'next',target:{kind:'existing',type:'programming.javascript',ref:r.output.node},read:{ports:[0],sample_rows:100,require_exact_numbers:true}});assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
  assert.ok(f.events.some(e=>e.phase==='node_phase_refused'&&e.receipt.effect_possible===false));
 }
});

for(const fault of [null,'build','cleanup','foreign','execution','inbound','transport','journal'])test('native full refusal frees the runtime gate only with owned cleanup: '+fault,async()=>{
 const f=fixture({wrapDrivers:(context,drivers)=>({...drivers,
  finish:async mode=>({verified:true,cleanup_complete:true,mode,execution_started:mode==='execute',execution_id:mode==='execute'?'exec':null}),
  waitExecution:async()=>({verified:true,cleanup_complete:true,status:'completed',execution_id:'exec'}),
  readOutput:async(read,ctx)=>{
   context.operation.cleanupConfirmed=true;
   const binding={refusal:{code:'NATIVE_FULL_BOUND_EXCEEDED'},port:0,...ctx.node,
    port_guid:'port',execution:structuredClone(ctx.execution),row_count:2,schema:Array.from({length:10},(_,i)=>({name:'C'+i}))};
   const refusal={phase:'read',status:'FAILED',verification:'native_full_bound_refused',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
    proof:{binding,closed:{verified:true,cleanup_complete:true,preview_closed:true,port_guid:'port',node_context:{...ctx.node,verified:true,surface:'graph'}}}};
   if(fault==='build'){refusal.verification='native_full_build_refused';binding.refusal.code='NATIVE_FULL_BUILD_UNSUPPORTED';
    refusal.proof={binding,node_context:{...ctx.node,verified:true,surface:'graph'}};}
   if(fault==='cleanup')refusal.proof.closed.preview_closed=false;
   if(fault==='foreign')refusal.proof.closed.node_context.node_id='other';
   if(fault==='execution')binding.execution.execution_id='other';
   if(fault==='inbound')binding.schema.length=8;
   if(fault==='transport')context.operation.transportUncertain=true;
   const error=Error('Exact full bound is 50 rows by 8 columns');error.nodePhaseRefusal=refusal;throw error;
  }} )});
 f.handlers.set('transform.cross_table',{...f.handler,modes:['pivot']});
 const p=request();p.target.type='transform.cross_table';p.mode='pivot';p.finish='execute';p.read={ports:[0],sample_rows:50,require_exact_numbers:true,coverage:'full'};
 if(fault==='journal')f.failRecord('node_phase_refused');
 const r=await f.runtime.runNodeApply(p);
 const clean=!fault||fault==='build';
 assert.equal(r.status,clean?'FAILED':'AMBIGUOUS');assert.equal(r.cleanup_complete,clean);
 if(!clean){assert.throws(()=>f.runtime.assertPreparationAllowed());await assert.rejects(f.runtime.runNodeApply({...request(),operation_id:'next'}),/pending/);}
 else{
  assert.match(r.output.next_step.instruction,/saving or another action is allowed/);
  assert.equal(r.output.pending_phase,null);assert.equal((await f.runtime.inspect({operationId:'apply'})).output.state,'resolved');
  f.runtime.assertPreparationAllowed();const next=await f.runtime.runNodeApply({...p,operation_id:'next',target:{kind:'existing',type:'transform.cross_table',ref:r.output.node},finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false}});assert.equal(next.status,'SUCCEEDED');
  assert.ok(f.events.some(e=>e.phase==='node_phase_refused'&&e.receipt.verification===(fault==='build'?'native_full_build_refused':'native_full_bound_refused')));
 }
});

test('terminal readback refusal releases the runtime gate and remains stable through inspect and replay',async()=>{
 const f=fixture(),r=request();
 f.handler.configurationReadback=()=>{throw Error('Sorting readback: derived source coverage');};
 f.runtime.startNodeApply(r);
 const job=await f.runtime.waitNodeApply(r.operation_id,{timeoutMs:1000});
 assert.equal(job.state,'settled');assert.equal(job.outcome.status,'FAILED');
 assert.equal(job.outcome.error.code,'NODE_CONFIGURATION_READBACK_FAILED');
 assert.equal(f.runtime.hasUnsettledWork(),false);
 assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
 const calls=[...f.calls],inspected=await f.runtime.inspect({operationId:r.operation_id});
 assert.deepEqual(inspected.output.outcome,job.outcome);assert.equal(inspected.output.state,'resolved');assert.deepEqual(f.calls,calls);
 assertJob(job);
 const again=await f.runtime.runNodeApply(r);assert.deepEqual(again,job.outcome);assert.deepEqual(f.calls,calls);
 assert.ok(f.events.some(e=>e.phase==='node_checkpoint'&&e.result.status==='FAILED'));
});

for(const variant of ['autolinks','late-foreign-link','unsettled'])test('add_only proves the quiet unconnected graph: '+variant,async()=>{
 const f=fixture(),mutate=f.adapter.mutate,observe=f.adapter.observe;
 const scoped=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
 const input={source:'source',output:0,target:'new',input:0,native_link_guid:'auto-input'};
 const output={source:'new',output:0,target:'sink',input:0,native_link_guid:'auto-output'};
 const variable={source:'source',output:0,target:'new',input:0,kind:'variables',native_link_guid:'auto-variable'};
 const old={source:'source',output:0,target:'sink',input:0};
 f.graph.nodes.push(...['source','sink'].map(name=>({ref:scoped(name),type:'transform.calculator',label:name,inputs:[0],outputs:[0]})));
 f.graph.links.push(old);
 f.graph.variable_links=[];
 f.adapter.mutate=async effect=>{
  if(effect.kind==='create'){
   const result=await mutate(effect);
   if(variant==='autolinks'){
    f.graph.links.push(input,output);
    f.graph.variable_links.push(variable);
   }
   return {...result,after:structuredClone(f.graph),drop_link_guids:[input,output,variable].map(link=>link.native_link_guid)};
  }
  const link=effect.parameters.edge,field=link.kind==='variables'?'variable_links':'links';
  f.graph[field]=f.graph[field].filter(e=>JSON.stringify(e)!==JSON.stringify(link));
  return mutate(effect);
 };
 let readsAfterCreate=0;
 f.adapter.observe=async()=>{
  const graph=await observe();
  if(f.calls.includes('create')&&++readsAfterCreate===2){
   if(variant==='late-foreign-link')graph.foreign_links=['unowned-tid'];
   if(variant==='unsettled')graph.interaction_ready=false;
  }
  return graph;
 };
 const result=await f.runtime.runNodeApply({...request(),mode:'add_only'});
 if(variant==='autolinks'){
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.calls,['create','remove_link','remove_link','remove_link']);
  assert.deepEqual(f.graph.links,[old]);
  assert.deepEqual(f.graph.variable_links,[]);
 }else{
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.match(result.error.message,/Complete quiet graph/);
 }
});

test('add_only rechecks the inspected graph before resuming and never repeats the drop',async()=>{
 const f=targetRecoveryFixture({fault:'create'});
 const args={...request(),mode:'add_only'};
 const paused=await f.runtime.runNodeApply(args);
 assert.equal(paused.status,'AMBIGUOUS');
 assert.equal((await f.runtime.inspect({operationId:args.operation_id})).output.internal_resume_available,true);
 const reads=[],observe=f.adapter.observe;
 f.adapter.observe=async(...parameters)=>{
  reads.push(f.calls.length);
  return observe(...parameters);
 };
 f.graph.foreign_links.push('late-foreign-link');
 const resumed=await f.runtime.runNodeApply(args,{resume:true});
 assert.equal(resumed.status,'AMBIGUOUS');
 assert.match(resumed.error.message,/Partial node target graph changed/);
 assert.deepEqual(reads,[f.calls.length]);
 assert.equal(f.calls.filter(call=>call==='create').length,1);
});

test('add_only foreign native window blocks graph confirmation until dismissed',async()=>{
 let open=false;
 const f=fixture({wrapAdapter:(adapter,options)=>{
  const observe=adapter.observe;
  return {...adapter,observe:async(...args)=>{
   if(open&&options.requireNoNativeWindow)throw Object.assign(Error('Graph is blocked by an Ext window'),{code:'NODE_ADD_ONLY_GRAPH_BLOCKED'});
   return observe(...args);
  }};
 }});
 const mutate=f.adapter.mutate;
 const receipt={status:'AMBIGUOUS',cleanup_complete:true,effect_possible:true};
 f.adapter.mutate=async effect=>{
  await mutate(effect);
  f.graph.nodes[0].locked=false;
  open=true;
  return receipt;
 };
 f.adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:true,receipt});
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,
  document_id:'doc',workflow_ref:workflow});
 const args={...request(),mode:'add_only'};
 await f.runtime.startNodeApply(args);
 const {outcome:interrupted}=await f.runtime.waitNodeApply(args.operation_id,{timeoutMs:1000});
 assert.equal(interrupted.status,'AMBIGUOUS');
 assert.match(interrupted.error.message,/Graph is blocked/);
 const stillOpen=await f.runtime.inspect({operationId:args.operation_id});
 assert.notEqual(stillOpen.output.internal_resume_available,true);
 assert.equal((await f.runtime.recover(args.operation_id,{strategy:'abandon_operation',recoveryOperationId:'foreign-open'})).status,'AMBIGUOUS');
 open=false;
 await f.runtime.inspect({operationId:args.operation_id});
 const released=await f.runtime.recover(args.operation_id,{strategy:'abandon_operation',recoveryOperationId:'foreign-closed'});
 assert.equal(released.status,'SUCCEEDED',released.error?.message);
 assert.equal(released.output.original_outcome.output.node.node_id,'new');
 assert.doesNotThrow(()=>f.runtime.assertPreparationAllowed());
 assert.deepEqual(f.calls,['create']);
});

test('add_only releases rather than resuming when a user linked the node after closing the wizard',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;
 const source={document_id:'doc',workflow_id:'wf',node_id:'source'};
 f.graph.nodes.push({ref:source,type:'imports.text',label:'Source',inputs:[],outputs:[0],locked:false});
 const receipt={status:'AMBIGUOUS',cleanup_complete:false,add_only_window_pending:true,add_only_window_node_id:'new'};
 let closed=false;
 f.adapter.mutate=async effect=>{
  const result=await mutate(effect);
  if(effect.kind!=='create')return result;
  f.graph.nodes.at(-1).locked=false;
  return receipt;
 };
 f.adapter.verifyWorkflow=async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,
  document_id:'doc',workflow_ref:workflow});
 f.adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:false,receipt});
 f.adapter.verifyAddOnlyCleanup=async()=>closed;
 const args={...request(),mode:'add_only'};
 await f.runtime.startNodeApply(args);
 assert.equal((await f.runtime.waitNodeApply(args.operation_id,{timeoutMs:1000})).outcome.status,'AMBIGUOUS');
 const link={source:'source',output:0,target:'new',input:0,native_link_guid:'user-link'};
 f.graph.links.push(link);
 closed=true;
 const inspected=await f.runtime.inspect({operationId:args.operation_id});
 assert.equal(inspected.output.internal_resume_available,false);
 await assert.rejects(f.runtime.runNodeApply(args,{resume:true}),/Resume requires/);
 assert.deepEqual(f.calls,['create']);
 assert.deepEqual(f.graph.links,[link]);
 const released=await f.runtime.recover(args.operation_id,{strategy:'abandon_operation',recoveryOperationId:'keep-user-link'});
 assert.equal(released.status,'SUCCEEDED',released.error?.message);
 assert.equal(released.output.original_outcome.output.configuration.status,'unknown');
 assert.deepEqual(f.graph.links,[link]);
});

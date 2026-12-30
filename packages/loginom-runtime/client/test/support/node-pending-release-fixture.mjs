import assert from 'node:assert/strict';
import {createActionRuntime} from '../../lib/executor.mjs';
import {createStepRetry} from '../../lib/step-retry.mjs';
import {actions} from './executor-fixture.mjs';

const node={document_id:'doc',workflow_id:'wf',node_id:'new'};
const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const graphOf=()=>({complete:true,document_id:'doc',workflow_ref:workflow,
 nodes:[{ref:node,type:'imports.text',label:'Source',position:{x:320,y:280},inputs:[],outputs:[0]}],links:[],foreign_links:[]});

const request=()=>({operation_id:'apply',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
 target:{kind:'new',type:'imports.text',label:'Source',position:{x:320,y:280}},inputs:[],mode:'delimited',parameters:{},mappings:[],finish:'execute',
 read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
function fixture({release:releaseDriver,type='imports.text',browserRecovery=false,receiptSequence,protectOperation,retainedWorkspace,personTouched,execute=async()=>{throw Error('Unexpected public transport');}}={}) {
 const calls=[],events=[],graph={complete:true,document_id:'doc',workflow_ref:workflow,nodes:[],links:[],foreign_links:[]};
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},positionMatches:(n,p)=>JSON.stringify(n.position)===JSON.stringify(p),
  reconcile:async()=>({verified:true,cleanup_complete:true}),mutate:async e=>{calls.push(e.kind);if(e.kind==='create')graph.nodes.push({ref:node,
   type:e.parameters.type,label:'Source',position:e.parameters.position,inputs:[],outputs:[0]});return {status:'SUCCEEDED',cleanup_complete:true};}};
 const ok=(name,extra={})=>async()=>{calls.push(name);return {verified:true,cleanup_complete:true,effect_possible:false,...extra};};
 const drivers={verifySource:ok('source'),mapPorts:ok('mapping'),openWizard:ok('open'),
  finish:async mode=>{calls.push('finish');return {verified:true,cleanup_complete:true,mode,effect_possible:true,
   execution_id:mode==='execute'?'exec':null,execution_started:mode==='execute'};},
  waitExecution:async()=>{calls.push('execute');return {verified:true,cleanup_complete:true,status:'completed',execution_id:'exec'};},
  readOutput:ok('read',{status:'complete',execution_id:'exec',evidence_ref:'evidence',ports:[]}),verifyContinuation:async()=>true,
  ...(releaseDriver?{releasePending:async state=>{calls.push('release:'+state.pending.phase);return releaseDriver(state);}}:{})};
 const handler={revision:'1',modes:['delimited'],validate:()=>{},configure:ok('configure')};
 let context;
 const runtime=createActionRuntime({pinned:{actions,selectors:new Map(),pins:{}},allowCandidate:true,execute,browserRecovery,receiptSequence,protectOperation,retainedWorkspace,personTouched,
  nodeTargetAdapterFactory:()=>adapter,nodeApplyHandlers:new Map([[type,handler]]),nodeApplyDriverFactory:value=>{context=value;return drivers;},
  onRecord:async e=>{events.push(e);return e;}});
 return {runtime,calls,events,drivers,handler,adapter,context:()=>context};
}

const proved=({wizard_closed=false,read_view_restored=false}={})=>()=>({verified:true,cleanup_complete:true,effect_possible:wizard_closed||read_view_restored,
 node_context:{...node,verified:true,surface:'graph',locked:false},graph:graphOf(),cleanup:{wizard_closed,read_view_restored,views_returned:false}});

const stop=async(f,phase)=>{
 const key=phase==='read'?'readOutput':'finish',original=f.drivers[key];let first=true;
 f.drivers[key]=async(...args)=>{if(!first)return original(...args);first=false;f.calls.push(phase);
  throw Object.assign(Error('Local node cancellation requested'),{receipt:{status:'AMBIGUOUS'}});};
 f.runtime.startNodeApply(request());
 const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(job.outcome.status,'AMBIGUOUS');assert.equal(job.outcome.output.pending_phase,phase);
 return job;
};

async function stoppedFinishWithRelease() {
 const f=fixture({release:proved()});
 const job=await stop(f,'finish');
 const recover=recoveryOperationId=>f.runtime.recover(job.operation_id,{strategy:'abandon_operation',recoveryOperationId});
 return {...f,job,recover};
}

async function stoppedFinishWithGuard({receiptState='completed',beforeTarget=false,release=false}={}) {
 const input=request(),id=input.operation_id,scope={document_id:node.document_id,workflow_ref:workflow};
 const browserReceipt={operation_id:id+':finish',action_key:'ui.act',action_revision:'1',status:'SUCCEEDED',
  phase:'observed',effect_possible:true,cleanup_complete:true,output:{},error:null,trace:[]};
 const f=fixture({...(release&&{release:proved()}),execute:async code=>{
  assert.match(code,/"receipt_read":true/);
  return {...browserReceipt,operation_id:id,action_key:'operation.receipt',output:{state:receiptState,receipt:browserReceipt}};
 }});
 const {runtime}=f,signal=new AbortController().signal;
 let wizardOpen=true;
 const graph=graphOf();
 graph.interaction_ready=true;
 graph.nodes[0].locked=false;
 const inspect=()=>runtime.inspect({operationId:id,signal,observeOnly:true});
 const guard=createStepRetry({
  workspace:()=>scope,
  observe:async()=>wizardOpen?{status:'UNAVAILABLE'}:{...scope,status:'READY',modified:true,package_ref:{path:'/Draft.lgp'},graph},
  busy:runtime.stepCheckBusy,unsettled:runtime.hasUnsettledWork,receipt:runtime.stepReceipt,rebound:runtime.stepReboundScope,
  markEditedDraft:runtime.markEditedDraft,isEditedDraft:runtime.isEditedDraft,settleEditedDraft:runtime.settleEditedDraft,
  settleQuietStep:runtime.settleQuietStep,
  inspectReleasedDraft:async()=>({structuredContent:await inspect()}),
  checkContinuation:async()=>null,settleUnapplied:async()=>false,confirmedSave:()=>null,label:()=>input.target.label,
 });
 const admitted=guard.admit('dock_node_apply',input);
 if(beforeTarget)f.drivers.beforeTarget=async()=>{f.context().operation.nodeEffectPossible=true;throw Error('Active executable variable node required');};
 const job=beforeTarget?(f.runtime.startNodeApply(input),await f.runtime.waitNodeApply(id,{timeoutMs:1000})):await stop(f,'finish');
 f.context().operation.lastReceipt={id:browserReceipt.operation_id,operation_id:browserReceipt.operation_id,
  action_key:browserReceipt.action_key,signature:'finish-fixture'};
 await guard.finish('dock_node_wait',{operation_id:id},{structuredContent:job},admitted.step,signal);
 return {runtime,guard,id,signal,job,closeWizard(){wizardOpen=false;},async inspect(){
  const reply=await guard.finish('dock_operation_inspect',{operation_id:id},{structuredContent:await inspect()},undefined,signal);
  return reply.structuredContent;
 }};
}

async function stoppedFinishWithEditedDraft() {
 const f=await stoppedFinishWithGuard();
 f.runtime.markEditedDraft(f.id,'wizard_input_event');
 return f;
}

export {stoppedFinishWithGuard,node,workflow,graphOf,request,fixture,proved,stop,stoppedFinishWithRelease,stoppedFinishWithEditedDraft};

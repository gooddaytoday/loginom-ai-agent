import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,win32} from 'node:path';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {captureExecutionBaseline} from '../lib/node-execution-evidence.mjs';
import {applyNode} from '../lib/node-apply.mjs';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
import {nodeResultReply} from '../lib/node-result-reply.mjs';
import {loginomFeedMetadata} from '../lib/user-results.mjs';
import {withLoginomMetadata} from '../lib/loginom-feed-metadata.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {nativeDriverAddressCases,nativeFieldBoundaryCases,nativeIntervalRegressionCases,nativeJsonAuthFirstCase,nativeJsonKeyRegressionNames,nativeProtectedTailCases,
 nativeRedactionRegressionCases} from './support/native-error-redaction-cases.mjs';

// l667lin-diag:661–737: successful native Train, then a toast outside
// the toolbar root for every sample. DOM template: manual train-toast.json.
const defaultMessage='Количество строк (2) в обучающем наборе не должно быть меньше количества коэффициентов (4) модели';
function replay(fault,verb='train',options={}) {
 const message=options.message??defaultMessage;
 let clock=1,launched=false,closed=false;const records=[],actions=[],nativeReads=[];
 const node={document_id:'doc',workflow_id:'wf',node_id:options.nodeId??'node'};
 const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const context={...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Прогноз_Y',locked:false};
 const terminal={verified:true,state:'failed',source:'native_progress_record',terminal:true,can_cancel:false};
 const processes={verified:true,inventory_complete:true,root_id:'root',show_completed:true,node_context:context,processes:[
  {process_id:'1',record_id:'old',parent_id:null,state:'completed',error:false},
  {process_id:'2',record_id:'new',parent_id:null,state:'pending_or_failed',error:true,error_details:message,children_loaded:true,progress_state:terminal},
  {process_id:'2.1',record_id:'child',parent_id:'2',state:'pending_or_failed',error:true,error_details:message,caption:'Прогноз Y',progress_state:terminal,
   owner:{verified:true,node_id:fault==='owner'?'other':node.node_id,source:'native_process_model_identity'}}]};
 if(options.omitGroupDetails)processes.processes[1].error_details_omitted=true;
 if(options.omitChildDetails)processes.processes[2].error_details_omitted=true;
 if(fault==='stale')processes.processes=processes.processes.slice(0,1);
 // l667diag4:731–840: both old roots remain; Train validation creates no process.
 if(options.preProcess)processes.processes=[
  {process_id:'1',record_id:'2858',parent_id:null,state:'completed',error:false},
  {process_id:'1.1',record_id:'2859',parent_id:'1',state:'completed',error:false},
  {process_id:'2',record_id:'3150',parent_id:null,state:'completed',error:false},
  {process_id:'2.1',record_id:'3151',parent_id:'2',state:'completed',error:false}];
 // D18 (A13 №2): an earlier Execute of the same node failed before this launch and left
 // its root group failed in the history (process 16: «Активация узлов» → «Итоги по регионам»).
 const priorProgress=kind=>kind==='running'?{...terminal,state:'running',terminal:false,can_cancel:true}:terminal;
 const priorRoot=(snapshot,kind)=>{for(const i of [2,3])snapshot.processes[i]={...snapshot.processes[i],state:'pending_or_failed',error:true,progress_state:priorProgress(kind)};};
 if(options.priorRoot)priorRoot(processes,options.priorRoot==='failed_after_baseline'?'failed':options.priorRoot);
 if(fault==='root')processes.root_id='other';
 if(fault==='running')processes.processes[1].progress_state={...terminal,state:'running',terminal:false,can_cancel:true};
 const state=()=>({origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'browser',revision:1},scan:{complete:true},
  prepared_node_context:context,wizard:{status:'absent'},ui:{masks:options.loadingRace&&launched&&clock<(options.loadingUntil??401)?[{ref:'graph-mask',kind:clock<(options.toastAt??0)?'busy':'modal_background',target_tid:'MF;TF-1;ModelForm',dialog_ref:null,graph_loading_owner_ref:'graph'}]:[],dialogs:launched&&clock>=(options.toastAt??0)&&!closed&&!(options.autoExpire&&clock>=(options.toastUntil??(options.loadingRace?601:201)))?[{ref:'ui-toast',identity:{anchor_tid:'toast',path:[]},title:'Ошибка',text:'[outside selected root]'}]:[],
   truncated:{dialogs:false,masks:false},elements:[{ref:'ui-launch',tid:'mn;mniTeachNode',label:'Обучить узел',allowed_actions:[verb==='train'?'click':verb]},
    {ref:'ui-progress',tid:'MF;cntMain;tlbMainToolbar;btnProgress',signature:{tag:'a'},enabled:true,allowed_actions:['click']} ]}});
 const operation={id:'own',deadline:30000,action:{action_key:'node.apply',revision:'1'},nativeErrorRedactor:options.redactor};
 if(options.preProcess||options.exclusive!==undefined)operation.exclusiveNodeExecution=()=>options.exclusive!==false;
 const channel=createNodeProcedure({operation,settleReportedErrorToast:options.settleReportedErrorToast,preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},targetOrigin:'http://example.test',targetBuild:'7.4.2',
  now:()=>clock,monotonicNow:()=>clock,wait:async ms=>{clock+=ms},record:async r=>{records.push(structuredClone(r));return options.record?options.record(r):structuredClone(r)},
  wrapMutation:(code,reference)=>({code,reference}),execute:async code=>{
   if(typeof code==='string') {
    if(code.includes('async function readNodeProcesses(')){
     const masked=state().ui.masks.length>0;
     const result=options.consoleNotReady&&(masked||options.consoleStillUnready)
      ?{verified:false,reason:'console_not_ready',node_context:context}:processes;
     nativeReads.push({clock,masked,result:structuredClone(result)});
     return structuredClone(result);
    }
    const output=state();
    if(launched&&clock>=201)options.changeState?.(output);
    if(code.includes('"node_error_toast_observation":true')&&output.ui.dialogs.length){
     const toastMessage=fault==='text'?'Other error':options.toastMessage??message;
     if(toastMessage.length<=4096)
      output.ui.dialogs[0].error_toast={kind:fault==='info'?'info':'error',caption:fault==='caption'?'Other:':'Прогноз Y:',message:toastMessage};
     else output.ui.dialogs[0].error_toast_diagnostic={failed_conditions:['message_bounded']};
     output.ui.elements.push({ref:'ui-close',tid:'toast;p.h;close',signature:{tag:'div',dialog_ref:'ui-toast'},enabled:true,allowed_actions:['click']});
    }
    return {status:'SUCCEEDED',output};
   }
   const action=records.findLast(r=>r.phase==='node_step_prepared').action;actions.push(action);
   if(action.ref==='ui-launch')launched=true;
   else {assert.equal(action.ref,'ui-close');closed=true;}
   return {status:'SUCCEEDED',action_key:'ui.act',operation_id:code.reference.id,cleanup_complete:true,effect_possible:true,output:state()};
  }});
 return {channel,actions,records,nativeReads,operation,node,get clock(){return clock},advance:ms=>{clock+=ms},async run(){
  await channel.observe({condition:'native launch available',readTraining:verb==='train',ready:()=>true});
  if(options.priorRoot){const before=structuredClone(processes);if(options.priorRoot==='failed_after_baseline')priorRoot(before,'running');
   await channel.bindExecutionBaseline(captureExecutionBaseline(before,node));}
  else if(fault!=='no-baseline')await channel.bindExecutionBaseline?.({root_id:'root',node,roots:options.preProcess
   ?[{process_id:'1',record_id:'2858',completed:true},{process_id:'2',record_id:'3150',completed:true}]
   :[{process_id:'1',record_id:'old',completed:true}],launch_verified:false});
  if(fault!=='no-launch')await channel.act({verb:verb==='train'?'click':verb,ref:'ui-launch'});
  if(options.stopAfterLaunch)return;
  return channel.observe({condition:'prepared node available for process console',readProcessControls:true,...(options.loadingRace||options.settleConsole?{settleProcessConsole:{ref:'ui-progress',signature:{tag:'a'},quiet:true}}:{}),ready:()=>fault!=='no-launch'});
 }};
}

const message=defaultMessage;
for(const verb of ['train','execute_graph_node','execute_wizard'])test('own '+verb+' error toast returns Loginom text before readiness timeout and closes only its toast',async()=>{
 const f=replay(undefined,verb);await assert.rejects(f.run(),e=>e.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED'&&e.message===message);
 assert.ok(f.clock<15000);assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch','ui-close']);
 assert.ok(f.records.some(r=>r.phase==='node_execution_error_toast_observed'));
 await assert.rejects(f.channel.act({verb:'click',ref:'ui-launch'}),/fresh internal observation/);
});
for(const verb of ['train','execute_graph_node','execute_wizard'])test('l667diag4 pre-process '+verb+' error reports native text without dismiss or process claim',async()=>{
 const f=replay(undefined,verb,{preProcess:true});
 await assert.rejects(f.run(),e=>e.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED'
  &&e.message==='Loginom сообщил после запуска: '+message
  &&e.nodeExecutionFailure.native.source==='loginom_post_launch_error_toast'
  &&e.nodeExecutionFailure.native.execution_id===undefined);
 assert.ok(f.clock<15000);assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
 const saved=f.records.find(r=>r.phase==='node_execution_error_toast_observed');
 assert.equal(saved.failure.native.message,message);assert.equal(saved.failure.native.attribution,'own_action_wait');
 await assert.rejects(f.channel.act({verb:'click',ref:'ui-launch'}),/fresh internal observation/);
});
// D18 live A13 №2 (ses_d84f64095ffe5aMudPl3HzulOU, events 2677–2679): the repeat Execute of «Итоги по регионам»
// got Loginom's pre-process toast «Порт "Входной источник данных" не настроен» while the history still held the
// group of the first failed Execute. The toast stayed unattributed, the console settlement saw the dialog and the
// operation ended AMBIGUOUS «Owned process console settlement context changed».
test('D18 a pre-process error toast is reported although an earlier terminal failed group stays in the history',async()=>{
 const f=replay(undefined,'execute_graph_node',{preProcess:true,priorRoot:'failed',settleConsole:true,message:'Порт "Входной источник данных" не настроен'});
 await assert.rejects(f.run(),e=>e.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED'
  &&e.message==='Loginom сообщил после запуска: Порт "Входной источник данных" не настроен'
  &&e.nodeExecutionFailure.native.attribution==='own_action_wait');
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});
for(const priorRoot of ['running','failed_after_baseline'])test('D18 a '+priorRoot+' earlier group still refuses the pre-process attribution',async()=>{
 const f=replay(undefined,'execute_graph_node',{preProcess:true,priorRoot});
 await assert.rejects(f.run(),e=>!e.nodeExecutionFailure);assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
 assert.ok(f.records.some(r=>r.report_failed_conditions?.includes('no_new_execution')));
});
test('pre-process error cannot be attributed without exclusive session ownership',async()=>{
 const f=replay(undefined,'train',{preProcess:true,exclusive:false});
 await assert.rejects(f.run(),e=>!e.nodeExecutionFailure);assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
 assert.ok(f.records.some(r=>r.report_failed_conditions?.includes('exclusive_operation')));
});
test('ordinary release waits for the reported notification to expire without any toast action',async()=>{
 const f=replay(undefined,'train',{preProcess:true,autoExpire:true});
 await assert.rejects(f.run(),e=>e.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED');
 const state=await f.channel.observe({condition:'stopped node release surface',releaseWizard:true,
  settleWizard:{graph_only:true,node:{document_id:'doc',workflow_id:'wf',node_id:'node'},deadline:30000},
  ready:s=>s.wizard.status==='absent'&&s.ui.dialogs.length===0});
 assert.equal(state.ui.dialogs.length,0);assert.equal(f.clock,201);
 assert.ok(f.records.some(r=>r.phase==='node_reported_error_toast_wait'));
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});
for(const fault of ['info','root','no-baseline'])test('pre-process fallback preserves refusal for '+fault,async()=>{
 const f=replay(fault,'train',{preProcess:true});
 await assert.rejects(f.run(),e=>!e.nodeExecutionFailure);assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});
test('a new group with unproved child cannot use the report-only fallback even with the session gate',async()=>{
 const f=replay('owner','train',{exclusive:true});
 await assert.rejects(f.run(),e=>!e.nodeExecutionFailure);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
 assert.ok(f.records.some(r=>r.report_failed_conditions?.includes('no_new_execution')));
});
test('the console placeholder confirms failure but cannot prove error-toast ownership, even if its text matches',async()=>{
 const message='[сообщение слишком длинное]';
 const f=replay(undefined,'train',{message,omitChildDetails:true,settleReportedErrorToast:true});
 await assert.rejects(f.run(),error=>error.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED'
  &&error.nodeExecutionFailure.native.source==='native_child_error_details'&&error.nodeExecutionFailure.native.message===message);
 assert.deepEqual(f.actions.map(action=>action.ref),['ui-launch']);
});
for(const owner of [true,false])test('an oversized open toast preserves native failure and only links a proved node: '+owner,async()=>{
 const message='[сообщение слишком длинное]';
 const f=replay(owner?undefined:'owner','execute_graph_node',{message,omitGroupDetails:true,omitChildDetails:true,
  nodeId:'fc94c88b-6b37-451b-9d57-a9378122d8a3',
  toastMessage:'Synthetic diagnostic '.repeat(240),loadingRace:true,consoleNotReady:true,autoExpire:true,
  exclusive:true,settleReportedErrorToast:true});
 const result=await applyToast(f);
 assert.equal(result.status,'FAILED');
 assert.equal(result.cleanup_complete,true);
 assert.deepEqual(waitReply(result)._meta.loginom.error,{code:'NODE_EXECUTION_FAILED',source:'loginom',message,
  ...(owner?{attribution:'verified_node',node:f.node}:{attribution:'after_launch'})});
 assert.deepEqual(f.actions.map(action=>action.ref),['ui-launch']);
});
test('oversized details and an open notification do not make a running group a failure',async()=>{
 const f=replay('running','train',{message:'[сообщение слишком длинное]',omitGroupDetails:true,omitChildDetails:true});
 await assert.rejects(f.run(),error=>!error.nodeExecutionFailure);
 assert.deepEqual(f.actions.map(action=>action.ref),['ui-launch']);
});
for(const fault of ['info','caption','text','owner','stale','root','running','no-baseline'])test('unproved toast retains the existing timeout and no dismissal: '+fault,async()=>{
 const f=replay(fault);await assert.rejects(f.run(),e=>!e.nodeExecutionFailure);assert.equal(f.actions.length,1);
 const failed={info:'toast_error_kind',caption:'toast_caption_matches',text:'toast_message_matches',owner:'failed_owned_child',
  stale:'new_execution_group',root:'new_execution_group',running:'failed_owned_child','no-baseline':'launch_bound'}[fault];
 const refused=f.records.find(r=>r.phase==='node_observation_context_refused'&&r.failed_conditions?.includes(failed));
 assert.ok(refused,'the failed ownership condition and its observation must be durable');
 assert.equal(refused.outcome.output.ui.dialogs[0].identity.anchor_tid,'toast');
 if(fault!=='no-baseline')assert.ok(refused.native_processes);
 if(['owner','stale','root','running'].includes(fault))assert.ok(refused.native_proof_error?.condition);
});
test('baseline owner refusal is journaled before rejection without any gesture',async()=>{
 const f=replay();
 await assert.rejects(f.channel.bindExecutionBaseline({root_id:'root',roots:[],node:{document_id:'doc',workflow_id:'wf',node_id:'other'}}),/baseline owner differs/);
 const refused=f.records.find(r=>r.stage==='error_toast_baseline');
 assert.deepEqual(refused.failed_conditions,['owner']);assert.equal(refused.baseline.node.node_id,'other');assert.equal(f.actions.length,0);
});

// LAB-692 throw1-1:392: Loginom renders stack newlines as <br>, whose
// textContent omits the newline while retaining the following indentation.
for(const fault of [undefined,'text','caption','owner'])test('multiline JavaScript error preserves strict toast ownership: '+fault,async()=>{
 const message='Error: LAB669 intentional execution failure\n   at Anonymous function (<main>:1:1)\n   at module (<main>:1:1)';
 const f=replay(fault,'execute_graph_node',{message,toastMessage:message.replaceAll('\n','')});
 await assert.rejects(f.run(),e=>fault?!e.nodeExecutionFailure:
  e.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED'&&e.message===message.replaceAll('\n',''));
 assert.deepEqual(f.actions.map(a=>a.ref),fault?['ui-launch']:['ui-launch','ui-close']);
});

test('LAB-807 own graph mask plus pre-process toast waits then reports the native error without another gesture',async()=>{
 const f=replay(undefined,'train',{preProcess:true,loadingRace:true,autoExpire:true});
 await assert.rejects(f.run(),e=>e.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED'
  &&e.nodeExecutionFailure.native.message===defaultMessage);
 assert.ok(f.clock>=401&&f.clock<601);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
 assert.equal(f.records.filter(r=>r.phase==='node_execution_error_toast_observed').length,1);
});
test('LAB-807 release first seeing the unreported toast waits for expiry instead of failing its first attempt',async()=>{
 const f=replay(undefined,'train',{preProcess:true,loadingRace:true,autoExpire:true,stopAfterLaunch:true});
 await f.run(); // Preserve the stopped finish's unreported launch evidence.
 f.advance(400); // The graph mask has cleared but the same toast remains.
 const state=await f.channel.observe({condition:'stopped node release surface',releaseWizard:true,
  settleWizard:{graph_only:true,node:{document_id:'doc',workflow_id:'wf',node_id:'node'},deadline:30000},
  ready:s=>s.wizard.status==='absent'&&s.ui.dialogs.length===0});
 assert.equal(state.ui.dialogs.length,0);
 assert.ok(f.clock>=601&&f.clock<30000);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});

for(const field of ['document_id','workflow_id','node_id'])test('toast mask wait refuses changed '+field,async()=>{
 const f=replay(undefined,'train',{preProcess:true,loadingRace:true,
  changeState:s=>{s.prepared_node_context[field]='other'}});
 await assert.rejects(f.run(),/Prepared node binding is missing or changed/);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});
for(const field of ['ref','graph_loading_owner_ref','target_tid'])test('toast mask wait refuses changed mask '+field,async()=>{
 const f=replay(undefined,'train',{preProcess:true,loadingRace:true,
  changeState:s=>{if(s.ui.masks.length)s.ui.masks[0][field]='other'}});
 await assert.rejects(f.run(),e=>!e.nodeExecutionFailure);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});
test('toast mask wait retains the original deadline and never clicks under a stuck mask',async()=>{
 const f=replay(undefined,'train',{preProcess:true,loadingRace:true,loadingUntil:40000});
 await assert.rejects(f.run(),e=>e.name==='NodeReadinessTimeout');
 assert.equal(f.clock,30000);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});
test('toast plus graph mask cannot wait on an unowned pre-process failure',async()=>{
 const f=replay(undefined,'train',{preProcess:true,loadingRace:true,exclusive:false});
 await assert.rejects(f.run(),e=>!e.nodeExecutionFailure);
 assert.equal(f.records.some(r=>r.phase==='node_execution_error_toast_mask_wait'),false);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});

// LAB-811 run 1:705–715: Train receipt, busy graph samples, then the same
// graph mask plus an error toast; native history is console_not_ready until clear.
test('LAB-811 masked console_not_ready waits for the graph before proving the native error',async()=>{
 const f=replay(undefined,'train',{preProcess:true,loadingRace:true,consoleNotReady:true,
  toastAt:601,loadingUntil:1001,toastUntil:1201,autoExpire:true});
 await assert.rejects(f.run(),e=>e.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED'
  &&e.nodeExecutionFailure.native.message===defaultMessage);
 assert.ok(f.clock>=1001&&f.clock<1201);
 assert.ok(f.records.some(r=>r.phase==='node_execution_error_toast_mask_wait'));
 assert.ok(f.nativeReads.length>0);
 assert.ok(f.nativeReads.every(r=>!r.masked&&r.result.verified===true));
 assert.equal(f.records.filter(r=>r.phase==='node_execution_error_toast_observed').length,1);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});
test('LAB-811 cannot report an error if native history remains unready after the mask clears',async()=>{
 const f=replay(undefined,'train',{preProcess:true,loadingRace:true,consoleNotReady:true,consoleStillUnready:true});
 await assert.rejects(f.run(),e=>!e.nodeExecutionFailure);
 assert.ok(f.records.some(r=>r.phase==='node_execution_error_toast_mask_wait'));
 assert.ok(f.nativeReads.length>0);
 assert.ok(f.nativeReads.every(r=>!r.masked));
 assert.equal(f.records.some(r=>r.phase==='node_execution_error_toast_observed'),false);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch']);
});

for(const delayed of [false,true])test('JavaScript reported error closes its still-visible toast before release '+delayed,async()=>{
 const f=replay(undefined,'execute_graph_node',{preProcess:true,settleReportedErrorToast:true,loadingRace:delayed});
 await assert.rejects(f.run(),e=>e.nodeExecutionFailure?.code==='NODE_EXECUTION_FAILED');
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch','ui-close']);
 const state=await f.channel.observe({condition:'release after recorded failure',releaseWizard:true,
  settleWizard:{graph_only:true,node:{document_id:'doc',workflow_id:'wf',node_id:'node'},deadline:30000},ready:s=>!s.ui.dialogs.length});
 assert.equal(state.ui.dialogs.length,0);assert.equal(f.actions.filter(a=>a.ref==='ui-launch').length,1);
});

async function applyToast(fixture,record=async entry=>entry,{unconfirmedCleanup=false}={}){
 const {node}=fixture,ok=async()=>({verified:true,cleanup_complete:true});
 const request={operation_id:'own',contract_revision:'1.0.0',document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]},
  target:{kind:'new',type:'programming.javascript',position:{x:100,y:100}},inputs:[],mode:'script',parameters:{},mappings:[],finish:'execute',
  read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:1000,execute_ms:1000,total_ms:10000}};
 const drivers={verifySource:ok,prepareTarget:async()=>({...await ok(),node}),mapPorts:ok,openWizard:ok,finish:()=>fixture.run(),
  releasePending:async()=>{if(unconfirmedCleanup)throw Error('Unknown cleanup');
   await fixture.channel.observe({condition:'release recorded error',releaseWizard:true,settleWizard:{graph_only:true,node,deadline:10000},ready:state=>!state.ui.dialogs.length});
   return {verified:true,cleanup_complete:true,node_context:node,cleanup:{wizard_closed:false}};}};
 return applyNode({request,operation:fixture.operation,drivers,handlers:new Map([['programming.javascript',{revision:'1',modes:['script'],validate:()=>{},configure:ok}]]),record,now:()=>1});
}

function waitReply(result){
 const tool='dock_node_wait';
 const reply=nodeResultReply({operation_id:result.operation_id,state:'settled',outcome:{status:result.status,error:result.error,output:result}},
  {userProfile:true,tool});
 return withLoginomMetadata(reply,{receipt:loginomFeedMetadata(reply,{tool})});
}

test('apply runtime releases a recorded JavaScript failure with a persistently visible toast',async()=>{
 const f=replay(undefined,'execute_graph_node',{preProcess:true,settleReportedErrorToast:true});
 const result=await applyToast(f);
 assert.equal(result.status,'FAILED');assert.equal(result.error.code,'NODE_EXECUTION_FAILED');assert.equal(result.cleanup_complete,true);assert.equal(result.pending_phase,null);assert.ok(result.next_step);
 assert.deepEqual(f.actions.map(a=>a.ref),['ui-launch','ui-close']);
 assert.deepEqual(waitReply(result)._meta.loginom.error,
  {code:'NODE_EXECUTION_FAILED',source:'loginom',attribution:'after_launch',message:defaultMessage});
});

test('a post-launch failure remains confirmed when the prefixed journal message cuts before its mask',async context=>{
 const directory=await mkdtemp(join(tmpdir(),'loginom-toast-'));
 context.after(()=>rm(directory,{recursive:true,force:true}));
 const redactor=createRedactor([],{sanitizeNativeErrors:true}),record=createExecutionJournal({directory,metadata:{},redactor});
 const prefix='Loginom сообщил после запуска: ';
 const stem='x'.repeat(1000-prefix.length-' token= '.length)+' token=';
 const message=stem+' "qz7left qz7right" при чтении';
 const fixture=replay(undefined,'execute_graph_node',{preProcess:true,settleReportedErrorToast:true,redactor,record,message});
 const result=await applyToast(fixture,record);
 assert.equal(result.status,'FAILED');
 assert.equal(result.error.code,'NODE_EXECUTION_FAILED');
 const expected=stem+' [redacted] при чтении';
 assert.deepEqual(waitReply(result)._meta.loginom.error,
  {code:'NODE_EXECUTION_FAILED',source:'loginom',attribution:'after_launch',message:expected});
 const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
 assert.doesNotMatch(journal,/qz7left|qz7right/);
 const observed=journal.trimEnd().split('\n').map(line=>JSON.parse(line)).find(entry=>entry.phase==='node_execution_error_toast_observed');
 assert.equal(observed.failure.message,prefix+stem);
 assert.equal(observed.failure.native.message,expected);
});

for(const [label,message,expected,secrets] of [...nativeDriverAddressCases,...nativeRedactionRegressionCases])test('driver diagnostic preserves native failure and masks sensitive values: '+label,async context=>{
 const directory=await mkdtemp(join(tmpdir(),'loginom-toast-'));
 context.after(()=>rm(directory,{recursive:true,force:true}));
 const redactor=createRedactor([],{sanitizeNativeErrors:true}),record=createExecutionJournal({directory,metadata:{},redactor});
 const fixture=replay(undefined,'execute_graph_node',{preProcess:true,settleReportedErrorToast:true,redactor,record,message});
 const result=await applyToast(fixture,record);
 assert.equal(result.status,'FAILED');
 assert.equal(result.error.code,'NODE_EXECUTION_FAILED');
 assert.equal(result.cleanup_complete,true);
 const metadata=waitReply(result)._meta.loginom.error;
 assert.equal(metadata.attribution,'after_launch');
 assert.equal(metadata.message,expected);
 const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
 for(const secret of secrets??message.match(/qz7\w+/g)) assert.ok(!journal.includes(secret),secret);
 const released=journal.trimEnd().split('\n').map(line=>JSON.parse(line)).find(entry=>entry.phase==='node_operation_released');
 assert.equal(released.result.error.native.message,expected);
});

for(const [label,message,expected,hidden] of [
 ['multiword directory',String.raw`Open C:\Program Files (x86)\Private\sales.csv permission-canary`,
  'Open [путь скрыт]',['Program Files','Private','permission-canary']],
 ['filename followed by a relative path','Open /srv/private/sales.csv access/denied',
  'Open [путь скрыт]',['/srv/private','access/denied']],
 ['encoded known value','Open file:///srv/private/fixture%2bkey',
  'Open [путь скрыт]/[redacted]',['/srv/private','fixture%2bkey']],
 ['dotted directory with a qualifier',String.raw`Open C:\Data\Jane.Doe (Finance)\Private\sales.csv permission-canary`,
  'Open [путь скрыт]',['Jane.Doe','Finance','Private','permission-canary']],
 ['directory with square brackets',String.raw`Open C:\Data\Q1 [Archive]\Private\sales.csv permission-canary`,
  'Open [путь скрыт]',['Q1','Archive','Private','permission-canary']],
 ['dotted directory with nested parentheses',String.raw`Open C:\Data\Jane.Doe (Finance (West))\Private\sales.csv`,
  'Open [путь скрыт]',['Jane.Doe','Finance','West','Private']],
 ['file URI with parentheses in the filename and an ordinary query',
  'Open file:///srv/private/sales(2026).csv?view=quarterly#internal-notes',
  'Open [путь скрыт]/sales(2026).csv',['/srv/private','quarterly','internal-notes']],
 ['file URI with parentheses in the filename and a credential query',
  'Open file:///srv/private/sales(2026).csv?token=fixture-query#internal-notes',
  'Open [путь скрыт]/sales(2026).csv',['/srv/private','fixture-query','internal-notes']],
 ['encoded ordinary letters in a known value','Open file:///srv/private/%66ixture%2Bkey',
  'Open [путь скрыт]/[redacted]',['/srv/private','%66ixture%2Bkey']],
 ['file URI with ordinary query and fragment','Open file:///srv/private/sales.csv?view=quarterly#internal-notes',
  'Open [путь скрыт]/sales.csv',['/srv/private','quarterly','internal-notes']],
 ['file URI with a credential query','Open file:///srv/private/sales.csv?token=fixture-query#internal-notes',
  'Open [путь скрыт]/sales.csv',['/srv/private','fixture-query','internal-notes']],
 ['encoded URL tail','https%3A%2F%2Ffixture.test%2Fprivate@example.test',
  'https%3A%2F%2Ffixture.test',['private@example.test']],
])test('a confirmed native failure stays masked in the model reply, v1 and JSONL: '+label,async context=>{
 const directory=await mkdtemp(join(tmpdir(),'loginom-toast-'));
 context.after(()=>rm(directory,{recursive:true,force:true}));
 const redactor=createRedactor(['fixture+key'],{sanitizeNativeErrors:true}),record=createExecutionJournal({directory,metadata:{},redactor});
 const fixture=replay(undefined,'execute_graph_node',{preProcess:true,settleReportedErrorToast:true,redactor,record,message});
 const result=await applyToast(fixture,record);
 assert.equal(result.status,'FAILED');
 assert.equal(result.cleanup_complete,true);
 const reply=waitReply(result);
 const modelText=reply.content[0].text;
 const modelError=JSON.parse(modelText).error;
 assert.equal(modelError.native.message,expected);
 assert.equal(modelError.message,'Loginom сообщил после запуска: '+expected);
 assert.deepEqual(reply._meta.loginom.error,
  {code:'NODE_EXECUTION_FAILED',source:'loginom',attribution:'after_launch',message:expected});
 const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
 for(const fragment of hidden) {
  assert.ok(!modelText.includes(fragment),fragment);
  assert.ok(!journal.includes(fragment),fragment);
 }
 const released=journal.trimEnd().split('\n').map(line=>JSON.parse(line)).find(entry=>entry.phase==='node_operation_released');
 assert.equal(released.result.error.message,'Loginom сообщил после запуска: '+expected);
 assert.equal(released.result.error.native.message,expected);
});

const jsonValue='qz7private';
const jsonToastCases=['masterKey','api_key','password','secretkey',...nativeJsonKeyRegressionNames].map(key=>
 ['JSON key '+key,'{'+JSON.stringify(key)+':'+JSON.stringify(jsonValue)+' ,"status":403}',[jsonValue],{[key]:'[redacted]',status:403}]);
const intervalToastCases=[...nativeIntervalRegressionCases,nativeJsonAuthFirstCase].map(([label,message,secrets,keep])=>[label,message,secrets,undefined,keep]);
for(const [label,message,secrets,expectedJson,keep] of [...jsonToastCases,...nativeFieldBoundaryCases,...nativeProtectedTailCases,...intervalToastCases])test('a post-launch field survives the release journal: '+label,async context=>{
 const directory=await mkdtemp(join(tmpdir(),'loginom-toast-'));
 context.after(()=>rm(directory,{recursive:true,force:true}));
 const redactor=createRedactor([],{sanitizeNativeErrors:true}),record=createExecutionJournal({directory,metadata:{},redactor});
 const fixture=replay(undefined,'execute_graph_node',{preProcess:true,settleReportedErrorToast:true,redactor,record,message});
 const result=await applyToast(fixture,record);
 assert.equal(result.status,'FAILED');
 assert.equal(result.error.code,'NODE_EXECUTION_FAILED');
 assert.equal(result.cleanup_complete,true);
 const metadata=waitReply(result)._meta.loginom.error;
 assert.equal(metadata.attribution,'after_launch');
 const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
 const released=journal.trimEnd().split('\n').map(line=>JSON.parse(line)).find(entry=>entry.phase==='node_operation_released');
 for(const secret of secrets) assert.deepEqual({v1:metadata.message.includes(secret),jsonl:journal.includes(secret)},{v1:false,jsonl:false});
 if(keep) assert.ok(metadata.message.includes(keep));
 if(expectedJson) assert.deepEqual(JSON.parse(metadata.message),expectedJson);
 assert.equal(released.result.error.message,'Loginom сообщил после запуска: '+metadata.message);
 assert.equal(released.result.error.native.message,metadata.message);
});

test('an owned failed child yields a redacted native error and exact node identity even if cleanup is unconfirmed',async context=>{
 const directory=await mkdtemp(join(tmpdir(),'loginom-toast-'));
 context.after(()=>rm(directory,{recursive:true,force:true}));
 const redactor=createRedactor(['fixture-known-value']),record=createExecutionJournal({directory,metadata:{},redactor});
 const profile=join(directory,'Profile One','session.json'),windowsProfile=win32.join('C:\\','Users',"Fixture's Profile",'AppData','cache');
 const fixture=replay(undefined,'execute_graph_node',{nodeId:'fc94c88b-6b37-451b-9d57-a9378122d8a3',redactor,record,
  message:`Сбой: fixture-known-value; "${profile}"; "${windowsProfile}"; https://user:fixture-url-value@example.test/f/path-value?token=query-value; token=bare-value`});
 const result=await applyToast(fixture,record,{unconfirmedCleanup:true});
 assert.equal(result.status,'AMBIGUOUS');assert.equal(result.cleanup_complete,false);
 const reply=waitReply(result),native=reply._meta?.loginom?.error;
 assert.equal(reply._meta.loginom.v,1);
 assert.equal(native?.attribution,'verified_node');assert.deepEqual(native.node,fixture.node);
 assert.equal(native.message,'Сбой: [redacted]; "[путь скрыт]/session.json"; "[путь скрыт]\\cache"; https://example.test token= [redacted]');
 assert.doesNotMatch(JSON.stringify(reply),/fixture-known-value|Profile One|Fixture's Profile|fixture-url-value|path-value|query-value|bare-value/);
});

// The journal must return the sanitized failure unchanged, or the durable
// acknowledgement fails and the verified failure becomes NODE_APPLY_STOPPED.
for(const [label,message] of [
 ['quoted value', 'Сбой узла: token="qz7a qz7b" при чтении'],
 ['quoted value in parentheses', 'Сбой узла (access_token="qz7a qz7b"), повторите запуск'],
 ['bare fragment token', 'Сбой узла: callback#access_token=qz7a&state=1'],
 ['key field with an auth scheme', 'Сбой узла: X-Auth-Token: Bearer qz7opaque'],
])test('a verified native failure survives the redacting journal: '+label,async context=>{
 const directory=await mkdtemp(join(tmpdir(),'loginom-toast-'));
 context.after(()=>rm(directory,{recursive:true,force:true}));
 const redactor=createRedactor(['fixture-known-value'],{sanitizeNativeErrors:true}),record=createExecutionJournal({directory,metadata:{},redactor});
 const fixture=replay(undefined,'execute_graph_node',{nodeId:'fc94c88b-6b37-451b-9d57-a9378122d8a3',redactor,record,message});
 const reply=waitReply(await applyToast(fixture,record,{unconfirmedCleanup:true}));
 assert.equal(reply._meta?.loginom?.error?.attribution,'verified_node');
 assert.doesNotMatch(JSON.stringify(reply),/qz7/);
});

test('an unowned native notification does not turn a routine runtime error into a Loginom failure',async()=>{
 const fixture=replay('owner','execute_graph_node',{nodeId:'fc94c88b-6b37-451b-9d57-a9378122d8a3'});
 const error=waitReply(await applyToast(fixture))._meta?.loginom?.error;
 assert.equal(error?.source,'runtime');assert.equal(error.attribution,undefined);assert.equal(error.node,undefined);
});

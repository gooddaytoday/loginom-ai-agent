import test from 'node:test';
import assert from 'node:assert/strict';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {releaseNodeApply} from '../lib/node-apply.mjs';
import {nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
import {createActionRuntime,withBrowserReceipt} from '../lib/executor.mjs';
import {chromium} from 'playwright';
import {runInNewContext} from 'node:vm';
import {chromiumSandbox} from './support/chromium-fixture.mjs';
import {actions} from './support/executor-fixture.mjs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createExecutionJournal} from '../lib/execution-journal.mjs';

const node={document_id:'doc',workflow_id:'flow',node_id:'export'};
const workflow={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
 navigation_path:[{tid:'path',label:'Scenario'}]};
const phases=['input_mapping','open','configure','output_mapping','finish','execute'];
const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);

function fixture(phase='configure',fault,{wizard=true,executionStatus='pending',confirmation=false,wizardStage='text_export_params'}={}) {
 let open=wizard,question=false,action,graphReads=0,clock=Date.now();const gestures=[],events=[];
 const request={operation_id:'apply-export',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
  target:{kind:'existing',type:'exports.text',ref:node},inputs:[],mode:'delimited',parameters:{},mappings:[],finish:'execute',
  read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const operation={id:'apply-export',action:{action_key:'node.apply',revision:'1'},parameters:request,deadline:1,
  transportUncertain:fault==='transport',lastReceipt:{id:'apply-export:n1'},
  nodeApply:{request,node,pending:{phase,deadline:1},phases:[],signature:'signature',deadline:1,
   execution:{status:executionStatus,execution_id:'original-exec'},output:{status:'not_refreshed',evidence_ref:null,ports:[]}},
  nodeTargetAdapter:{observe:async()=>{
   graphReads++;
   return {complete:fault!=='incomplete',document_id:fault==='document'?'other':'doc',workflow_ref:workflow,
    nodes:fault==='missing'?[]:[{ref:node,type:'exports.text',label:'Export',position:{x:320+(fault==='graph'&&graphReads>1?8:0),y:280},inputs:[0],outputs:[]}],
    links:fault==='links'&&graphReads>1?[{source:'changed'}]:[],foreign_links:[]};
  }}};
 const snapshot=()=>({origin:'http://test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'browser',revision:1},scan:{complete:true},
  prepared_node_context:{...node,node_id:fault==='foreign'?'other':'export',verified:true,surface:open?'wizard':'graph',locked:open||fault==='locked',
   ...(open&&phase==='input_mapping'?{input_port:{direction:'input',port:0,native_index:0,port_guid:'input',opening_operation_id:'apply-export:n1'}}:{})},
  wizard:open?{status:'observed',root_ref:'ui-w',root_tid:'W',stage:phase==='input_mapping'?'input_mapping':wizardStage,owner_context:{status:'observed',node:{tid:'owner'}}}:{status:'absent'},
  ui:{elements:question?['yes','no'].map(name=>({tid:'msgbox;tlb;'+name,ref:'ui-'+name,label:name==='yes'?'Да':'Нет',signature:{dialog_ref:'ui-question'},allowed_actions:name==='yes'?['click','confirm_wizard_close']:['click']}))
    :open?[{tid:'W;btnClose',ref:'ui-close',allowed_actions:['click']}]:[],
   dialogs:question?[{ref:'ui-question',title:'Подтвердить',text:'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет'}]:fault==='dialog'?[{ref:'ui-other-dialog'}]:[],
   masks:fault==='mask'?[{ref:'ui-other-mask'}]:[],truncated:{elements:false,dialogs:false,masks:false}}});
 const record=async e=>{events.push(e);if(e.phase==='node_step_prepared')action=e;
  return fault==='journal'&&e.phase==='node_operation_released'?null:structuredClone(e);};
 const support=createCandidateNodeSupport({targetOrigin:'http://test',targetBuild:'7.4.2'});
 const drivers=support.nodeApplyDriverFactory({operation,onRecord:record,
  now:()=>clock+=['locked','dialog','mask'].includes(fault)?5000:0,
  receiptOptions:(id,key,signature)=>({id,action_key:key,signature}),
  readReceipt:async()=>fault==='receipt'?{state:'pending'}:{state:'completed',receipt:{cleanup_complete:fault!=='cleanup'}},
  execute:async()=>{
   if(!action)return {status:'SUCCEEDED',output:snapshot()};
   const current=action;action=null;gestures.push(current.action);
   if(fault==='lost')throw Error('Lost Close reply');
   if(question){
    assert.deepEqual(current.action,{verb:'confirm_wizard_close',ref:'ui-yes'});
    if(fault==='lost_confirmation')throw Error('Lost confirmation reply');
    question=false;open=false;
   }else{
    assert.deepEqual(current.action,{verb:'click',ref:'ui-close'});
    if(confirmation)question=true;else open=false;
   }
   return {status:'SUCCEEDED',operation_id:current.internal_operation_id,action_key:'ui.act',cleanup_complete:true,effect_possible:true,output:snapshot()};
  }});
 return {operation,drivers,gestures,events,run:signal=>releaseNodeApply({operation,handlers:support.nodeApplyHandlers,drivers,record,signal})};
}

for(const phase of phases)test('text export releases stopped '+phase+' with own Close and unknown export state',async()=>{
 const f=fixture(phase),r=await f.run();
 assert.equal(r.checkpoint_kind,'local_node_released');assert.equal(r.cleanup_complete,true);assert.equal(r.pending_phase,null);
 assert.deepEqual(r.configuration,{status:'unknown'});assert.deepEqual(r.execution,{status:'unknown',execution_id:'original-exec'});
 assert.equal(r.package_saved,false);assert.equal(r.persisted_package_verified,false);
 assert.deepEqual(r.output,{status:'not_refreshed',evidence_ref:null,ports:[]});
 const checked=validate(r);assert.equal(checked.valid,true,checked.errorMessage);
 assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-close'}]);assert.equal(f.operation.nodeApply.pending,null);
 assert.ok(f.events.some(e=>e.phase==='node_operation_released'&&e.receipt.proof.cleanup.wizard_closed));
 assert.deepEqual(f.drivers.releasePendingPhases,phases);
 assert.equal(f.operation.nodeApply.deadline,1);assert.equal(f.events.find(e=>e.phase==='node_operation_released').receipt.deadline,1);
 assert.equal(r.next_step.tool,'dock_action_run');assert.match(r.next_step.instruction,/package.save_checkpoint/);
 assert.match(r.next_step.instruction,/Do not[\s\S]*repeat[\s\S]*export/);
});

test('release of an export already back on its graph never opens or commits a wizard',async()=>{
 const f=fixture('execute',undefined,{wizard:false}),r=await f.run();
 assert.deepEqual(f.gestures,[]);assert.equal(r.configuration.status,'unknown');assert.equal(r.execution.status,'unknown');
});
test('export page cancellation confirms only the exact owned Close question',async()=>{
 for(const wizardStage of ['text_export_params','text_export_format','done']){
  const f=fixture('configure',undefined,{confirmation:true,wizardStage}),r=await f.run();
  assert.equal(r.configuration.status,'unknown');assert.deepEqual(f.gestures,[{verb:'click',ref:'ui-close'},{verb:'confirm_wizard_close',ref:'ui-yes'}]);
 }
});
test('a lost export Close confirmation retains uncertainty without replay',async()=>{
 const f=fixture('configure','lost_confirmation',{confirmation:true});await assert.rejects(f.run());
 assert.equal(f.operation.transportUncertain,true);assert.equal(f.operation.nodeApply.pending.phase,'configure');
 assert.equal(f.gestures.length,2);
});
test('verified finish or previous execution cannot promote an unverified export release',async()=>{
 for(const status of ['pending','completed','failed','cancelled']){
  const f=fixture('execute',undefined,{wizard:false,executionStatus:status});
  f.operation.nodeApply.phases.push({phase:'finish',status:'verified',receipt_id:'apply-export:finish',value:{}});
  const r=await f.run();assert.deepEqual(r.configuration,{status:'unknown'});assert.equal(r.execution.status,'unknown');
 }
});
for(const fault of ['foreign','graph','links','document','incomplete','missing','transport','receipt','cleanup','lost','journal'])
 test('text export release refuses '+fault+' and retains the pending operation',async()=>{
  const f=fixture('configure',fault);await assert.rejects(f.run());
  assert.equal(f.operation.nodeApply.pending.phase,'configure');assert.equal(f.operation.nodeApply.result,undefined);
  assert.ok(f.gestures.every(g=>g.verb==='click'&&g.ref==='ui-close'));
  if(['foreign','transport','receipt','cleanup'].includes(fault))assert.deepEqual(f.gestures,[]);
  if(fault==='lost'){assert.equal(f.gestures.length,1);assert.equal(f.operation.transportUncertain,true);}
 });
for(const fault of ['locked','dialog','mask'])test('text export release cannot clean a running or blocked graph: '+fault,async()=>{
 const f=fixture('execute',fault,{wizard:false});await assert.rejects(f.run());
 assert.deepEqual(f.gestures,[]);assert.equal(f.operation.nodeApply.pending.phase,'execute');
});
test('download, target and unrelated phases are not admitted to export release',async()=>{
 for(const phase of ['source','workflow','target','read','node_finish','materialization_execute']){
  const f=fixture(phase);await assert.rejects(f.run(),/stopped text export phase/);
  assert.deepEqual(f.gestures,[]);assert.equal(f.operation.deadline,1);
 }
});
test('text export release checks cancellation before observing or closing',async()=>{
 const f=fixture(),c=new AbortController();c.abort(Error('release cancelled'));
 await assert.rejects(f.run(c.signal),/release cancelled/);assert.deepEqual(f.gestures,[]);assert.equal(f.operation.deadline,1);
});

async function stoppedRuntime(phase,{browserRecovery=false,blocked=false,record=async e=>e,lostOpening,missingDraft=false}={}) {
 const calls=[],events=[];
 const state={blocked,open:false,draft:'original'};
 const graph={complete:true,document_id:'doc',workflow_ref:workflow,nodes:[{
  ref:node,type:'exports.text',label:'Export',position:{x:320,y:280},inputs:[0],outputs:[]}],links:[],foreign_links:[]};
 const support=createCandidateNodeSupport({targetOrigin:'http://test',targetBuild:'7.4.2'});
 const snapshot={origin:'http://test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'browser',revision:1},scan:{complete:true},
  prepared_node_context:{...node,tid:'Export',verified:true,surface:'graph',locked:false},wizard:{status:'absent'},
  ui:{elements:[],dialogs:[],masks:[],truncated:{elements:false,dialogs:false,masks:false}}};
 const ok=async()=>({verified:true,cleanup_complete:true,effect_possible:false});
 const stop=name=>{calls.push(name);if(name===phase)throw Error('Stopped export '+phase);};
 const runtime=createActionRuntime({pinned:{actions,selectors:new Map(),pins:{}},allowCandidate:true,browserRecovery,
  targetOrigin:'http://test',targetBuild:'7.4.2',onRecord:async e=>{events.push(e);return record(e);},
  retainedWorkspace:{origin:'http://test',pathname:'/app',expectedBuild:'7.4.2',sessionId:'session'},
  execute:async code=>{
   if(code.includes("action_key:'workspace.step'")&&code.includes('verifyRetainedDraft')){
    const draft=!state.open?false:state.capturedDraft===undefined?'snapshot_missing'
     :state.draft===state.capturedDraft||'wizard_input_event';
    return {status:'SUCCEEDED',output:{draft}};
   }
   if(state.blocked)throw Error('Blocking dialog');
   const step=events.find(e=>e.phase==='node_step_prepared'&&e.action.verb==='open_input_port');
   const port={...node,direction:'input',port:0,native_index:0,port_guid:'input',opening_operation_id:step?.internal_operation_id};
   if(lostOpening&&code.includes('"receipt_read":true')){
    const opened=['wizard','click-timeout','opened'].includes(lostOpening),verified=lostOpening==='opened';
    const readingClose=state.closeReceipt&&code.includes(JSON.stringify(state.closeReceipt.operation_id));
    if(!readingClose)assert.ok(code.includes(JSON.stringify(step.signature)));
    const receipt=readingClose?state.closeReceipt:{
     status:verified?'SUCCEEDED':opened?'AMBIGUOUS':'NOT_APPLIED',action_key:'node.input_port.open.internal',action_revision:'1',
     operation_id:lostOpening==='foreign'?'other:n1':step.internal_operation_id,phase:'port_open',
     effect_possible:opened,cleanup_complete:!opened||verified,
     output:verified?{...port,verified:true}:{verified:false,effect_possible:opened,cleanup_complete:!opened},
     error:verified?null:{code:'OUTPUT_PORT_OPEN_UNCONFIRMED',message:'Port opening deadline elapsed'},trace:opened?[
      {event:'input_port_reserved',port:0,native_index:0,port_guid:'input'},{event:'input_port_menu_issued'},
      {event:'input_port_open_issued'},...(lostOpening==='click-timeout'?[]:[{event:'input_port_open_returned'}]),
     ]:[]};
    return {status:'SUCCEEDED',action_key:'operation.inspect',action_revision:'1',operation_id:'apply-export',
     phase:'observed',effect_possible:false,error:null,trace:[],output:lostOpening==='running'?{state:'running'}:{state:'completed',receipt}};
   }
   const result=value=>({status:'SUCCEEDED',output:{value}});
   const rebind=code.includes('"reconcile_only":true'),releasePort=code.includes('"release_opening":{');
   if(rebind||releasePort){
    if(rebind&&(lostOpening==='click-timeout'||!state.open||state.foreignWizard))throw Error('Port wizard owner could not be verified');
    if(releasePort&&(state.portChanged||state.open))throw Error('Original native input could not be released');
    return result({...port,verified:true,cleanup_complete:true,status:'SUCCEEDED',surface:rebind?'wizard':'graph',
     phase:rebind?'verified':'released'});
   }
   if(lostOpening&&code.includes('"receipt_namespace"')){
    const action=events.findLast(e=>e.phase==='node_step_prepared');
    calls.push(action.action.verb);
    if(action.action.verb==='open_input_port'){
     state.open=['wizard','click-timeout','opened'].includes(lostOpening);
     if(state.open&&!missingDraft&&code.includes('"retained_workspace"'))state.capturedDraft=state.draft;
     throw Error('MCP error -32001: Request timed out');
    }
    assert.deepEqual(action.action,{verb:'click',ref:'ui-close'});
    if(state.capturedDraft!==undefined)assert.ok(code.includes('"release_draft"'));
    assert.equal(state.open,true);state.open=false;
    state.closeReceipt={status:'SUCCEEDED',operation_id:action.internal_operation_id,action_key:'ui.act',action_revision:'1',
     phase:'verified',cleanup_complete:true,effect_possible:true,output:structuredClone(snapshot),error:null,trace:[]};
    return result(state.closeReceipt);
   }
   const output=structuredClone(snapshot);
   if(state.open){
    Object.assign(output.prepared_node_context,{surface:'wizard',locked:true,input_port:port});
    output.wizard={status:'observed',root_ref:'ui-w',root_tid:'W',stage:'input_mapping',owner_context:{status:'observed',node:{tid:'owner'}}};
    output.ui.elements=[{tid:'W;btnClose',ref:'ui-close',allowed_actions:['click']}];
   }
   return result({status:'SUCCEEDED',output});
  },
  nodeTargetAdapterFactory:()=>({verifyWorkflow:async value=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id:value.document_id,workflow_ref:value.workflow_ref}),
   observe:async()=>structuredClone(graph),preflight:ok,positionMatches:()=>true}),
  nodeApplyHandlers:support.nodeApplyHandlers,nodeApplyDriverFactory:options=>({
   ...support.nodeApplyDriverFactory(options),verifySource:ok,
   ...(!lostOpening?{mapPorts:async()=>{stop('input_mapping');return ok();}}:{}),openWizard:ok,
   configureExport:async()=>{stop('configure');return ok();},
   finish:async mode=>({verified:true,cleanup_complete:true,mode,execution_id:'exec',execution_started:true}),
   waitExecution:async()=>{stop('execute');return {verified:true,cleanup_complete:true,status:'completed',execution_id:'exec'};},
   readOutput:async()=>{stop('read');throw Error('No downloaded file');},
  })});
 runtime.startNodeApply({operation_id:'apply-export',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
  target:{kind:'existing',type:'exports.text',ref:node},inputs:[],mode:'delimited',parameters:{},mappings:[],finish:'execute',
  read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}});
 const job=await runtime.waitNodeApply('apply-export',{timeoutMs:1000});
 assert.equal(job.outcome.output.pending_phase,phase,JSON.stringify(job));
 return {runtime,calls,events,state,graph};
}

for(const lostOpening of ['completed','wizard','running','foreign'])test('public export recovery after a lost input-port reply: '+lostOpening,async()=>{
 const f=await stoppedRuntime('input_mapping',{lostOpening});
 const advice=(await f.runtime.inspect({operationId:'apply-export',observeOnly:true})).output;
 assert.equal(advice.state,'pending');
 if(['completed','wizard'].includes(lostOpening)){
  assert.deepEqual(advice.recovery_options,['abandon_operation']);
  const released=await f.runtime.recover('apply-export',{strategy:'abandon_operation',recoveryOperationId:'release-export'});
  assert.equal(released.status,'SUCCEEDED',JSON.stringify(released));
  assert.equal(released.output.original_outcome.phase,'node_released');
  assert.deepEqual(released.output.original_outcome.output.configuration,{status:'unknown'});
  assert.equal(f.runtime.hasUnsettledWork(),false);
  f.runtime.assertPreparationAllowed();
 }else{
  assert.equal(advice.effect_state,'unknown');
  assert.deepEqual(advice.recovery_options,[]);
  await assert.rejects(f.runtime.recover('apply-export',{strategy:'abandon_operation',recoveryOperationId:'release-export'}),/unconfirmed/);
  assert.equal(f.runtime.hasUnsettledWork(),true);
 }
 assert.deepEqual(f.calls,lostOpening==='wizard'?['open_input_port','click']:['open_input_port']);
});

test('public export browser recovery releases a completed opening after the wizard was closed',async()=>{
 const f=await stoppedRuntime('input_mapping',{lostOpening:'wizard',browserRecovery:true});
 f.state.open=false;
 f.state.portChanged=true;
 const refused=await f.runtime.recover('apply-export',{strategy:'abandon_operation',recoveryOperationId:'release-export'});
 assert.equal(refused.error.code,'NODE_RELEASE_REFUSED');
 const basis=f.runtime.browserRecoveryBasis('apply-export');
 assert.equal((await f.runtime.browserRecoveryHandoff('apply-export')).stopped,true);

 f.state.portChanged=false;
 const recovered=await f.runtime.verifyBrowserRecovery({operationId:'apply-export',step:basis.step,attested:{actions_performed:['closed the input wizard']}});
 assert.equal(recovered.status,'continuable',JSON.stringify(recovered));
 assert.equal(recovered.original_operation.phase,'node_released');
 assert.deepEqual(recovered.original_operation.configuration,{status:'unknown'});
 assert.equal(f.runtime.hasUnsettledWork(),false);
 f.runtime.assertPreparationAllowed();
 assert.deepEqual(f.calls,['open_input_port']);
});

const abandonExport=(f,id)=>f.runtime.recover('apply-export',{strategy:'abandon_operation',recoveryOperationId:id});
const recoverClosedExport=async f=>{
 const {step}=f.runtime.browserRecoveryBasis('apply-export');
 assert.equal((await f.runtime.browserRecoveryHandoff('apply-export')).stopped,true);
 return f.runtime.verifyBrowserRecovery({operationId:'apply-export',step,attested:{actions_performed:['checked the graph']}});
};

for(const missingDraft of [false,true])test('LAB-2875 keeps the edited input wizard after a lost opening reply, missing snapshot='+missingDraft,async()=>{
 const f=await stoppedRuntime('input_mapping',{lostOpening:'opened',missingDraft,browserRecovery:true});
 f.state.draft='manual value';
 const {output}=await f.runtime.inspect({operationId:'apply-export',observeOnly:true});
 assert.deepEqual(output.recovery_options,[]);
 assert.deepEqual(output.retained_draft_check,{status:'changed',check:missingDraft?'snapshot_missing':'wizard_input_event'});
 await assert.rejects(abandonExport(f,'keep-edited-draft'),/save or discard.*Loginom wizard/);
 assert.equal(f.state.open,true);
 assert.equal(f.state.draft,'manual value');
 assert.equal(f.runtime.hasUnsettledWork(),true);
 assert.equal((await f.runtime.browserRecoveryHandoff('apply-export')).stopped,false);
 f.state.open=false;
 assert.equal(await f.runtime.settleEditedDraft('apply-export',f.graph,AbortSignal.timeout(1000),async()=>true),'partial_effect');
 assert.equal((await f.runtime.inspect({operationId:'apply-export',observeOnly:true})).output.state,'resolved');
 assert.equal(f.runtime.hasUnsettledWork(),false);
 assert.deepEqual(f.calls,['open_input_port']);
});

test('LAB-2875 browser receipt snapshots the original input wizard before a lost reply', {
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER,
},async t=>{
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,chromiumSandbox});
 t.after(()=>browser.close());
 const origin='http://loginom.test',sessionId='session',build='7.4.2',openingId='apply-export:n1';
 const binding={document_id:node.document_id,node,workflow_ref:{...workflow,navigation_path:['Server','Package','Workflow']
  .map((label,i)=>({label,tid:workflow.prefix+';cnrNaviMode;b.s_'+i}))}};
 for(const fault of ['unchanged','edited','absent opening'])await t.test(fault,async t=>{
  const page=await browser.newPage();
  t.after(()=>page.close());
  await page.route(origin+'/app',route=>route.fulfill({contentType:'text/html',body:
   '<div class="x-tab-active" data-tid="'+workflow.tab_tid+'">tab</div>'
   +binding.workflow_ref.navigation_path.map(({tid,label})=>'<span data-tid="'+tid+'">'+label+'</span>').join('')
   +'<div id="wizard" data-tid="'+workflow.prefix+';WizrdMCF"><input id="setting" value="original"></div>'}));
  await page.goto(origin+'/app');
  await page.evaluate(({binding,build,sessionId,openingId,hasOpening})=>{
   class PackageTreeNode {}
   class WorkFlowTreeNode {}
   class ModelNodeTreeNode {}
   class ModelInputPortsTreeNode {}
   class ModelPortTreeNode {}
   class WizardTreeNode {}
   class ModelForm {}
   class WizardModelComponentForm {}
   const tab=document.querySelector('.x-tab-active'),root=document.querySelector('#wizard');
   const pkg=Object.assign(new PackageTreeNode(),{Package:{},HasRunningNodes:()=>false});
   const scenario=Object.assign(new WorkFlowTreeNode(),{ParentNode:pkg});
   const nodeTree=Object.assign(new ModelNodeTreeNode(),{ParentNode:scenario,FGuid:binding.node.node_id,FModelNode:{}});
   const group=Object.assign(new ModelInputPortsTreeNode(),{ParentNode:nodeTree});
   const port={FGuid:'input',FPortIndex:0,data:{},parent:{FGuid:nodeTree.FGuid,data:nodeTree.FModelNode,FIconCls:'bg-vendor-icon-exporttextfile'}};
   const portTree=Object.assign(new ModelPortTreeNode(),{ParentNode:group,FIndex:0,FModelNodePort:port.data});
   const collection={FItems:[portTree],FParentNode:group};
   group.FSubNodes=collection;nodeTree.FInputPortsRootNode=group;portTree.FCollection=collection;
   const wizardTree=Object.assign(new WizardTreeNode(),{ParentNode:portTree});
   const socket={},wizard=Object.assign(new WizardModelComponentForm(),{FModelSocket:socket,FView:{el:{dom:root}}});
   const card={Controller:{Node:{data:{node:wizardTree}},FController:wizard}};
   const connection={Connected:true,UserName:'test',Session:{}};
   globalThis.bg={app:{Version:build,PackageTreeNode,WorkFlowTreeNode,ModelNodeTreeNode,ModelInputPortsTreeNode,
    ModelPortTreeNode,WizardTreeNode,ModelForm,Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection},
     Items:{Workspace:{getActiveTab:()=>card}}}}}}};
   const scope={document_id:binding.document_id,workflow_id:binding.workflow_ref.workflow_id,node_id:binding.node.node_id};
   globalThis.__loginomDockPreparationV1={document,id:binding.document_id,receipts:new Map([['prepare',{
    phase:'verified',workflowId:scope.workflow_id,tab,packageNode:pkg,nodeTargetWorkflowNode:scenario,
    request:JSON.stringify({session:sessionId}),crumbs:binding.workflow_ref.navigation_path,
    stepSession:{connection,nativeSession:connection.Session,account:connection.UserName},
   }]]),inputPortOpenReceipts:new Map(hasOpening?[[openingId,{...scope,operation_id:openingId,phase:'verified',
    direction:'input',portIndex:0,nativeIndex:0,portGuid:port.FGuid,port,node:port.parent,nodeData:nodeTree.FModelNode,
    portData:port.data,workflow:scenario,packageNode:pkg,wizard,wizardRoot:root,portTree,nodeTree,
    portCollection:collection,wizardIndex:0,enginePort:socket}]]:[])};
   const ui={document,epoch:'ui-doc',ids:new WeakMap([[tab,'tab']]),revision:0,
    captureMutations(records){this.revision+=records.length;}};
   ui.observer=new MutationObserver(records=>ui.captureMutations(records));
   ui.observer.observe(document.documentElement,{subtree:true,childList:true,attributes:true,characterData:true});
   globalThis[Symbol.for('loginom-dock.workspace-ui.identity.v1')]=ui;
  },{binding,build,sessionId,openingId,hasOpening:fault!=='absent opening'});
  const execute=code=>runInNewContext('('+code+')')(page);
  const options={receipt_namespace:'draft',receipt_id:openingId,receipt_signature:'opening',operation_id:openingId};
  const receipt={status:'SUCCEEDED',action_key:'node.input_port.open.internal',action_revision:'1',phase:'port_open',
   operation_id:openingId,cleanup_complete:true,output:{verified:true,port:0,native_index:0,port_guid:'input'}};
  await execute(withBrowserReceipt('('+JSON.stringify(receipt)+')',{...options,
   retained_workspace:{origin,pathname:'/app',expectedBuild:build,sessionId,binding}}));
  if(fault==='edited')await page.locator('#setting').fill('manual value');
  const recovered=await execute(withBrowserReceipt('null',{...options,receipt_read:true}));
  assert.equal(recovered.output.state,'completed');
  const closed=await execute(withBrowserReceipt("page.locator('#wizard').evaluate(root=>{root.remove();return {status:'SUCCEEDED'};})",{
   ...options,receipt_id:'close',receipt_signature:'close',
   release_draft:{ticket:'draft/'+openingId,action_key:'ui.act'}}));
  if(fault==='unchanged'){
   assert.equal(closed.status,'SUCCEEDED');
   assert.equal(await page.locator('#wizard').count(),0);
  }else{
   assert.equal(closed.status,'NOT_APPLIED');
   assert.equal(await page.locator('#setting').inputValue(),fault==='edited'?'manual value':'original');
  }
 });
});

for(const browserRecovery of [false,true])test('public export review checks the original input after successful opening and wizard closure: browser='+browserRecovery,async()=>{
 const f=await stoppedRuntime('input_mapping',{lostOpening:'opened',browserRecovery});
 f.state.open=false;
 f.state.portChanged=true;
 if(browserRecovery)assert.equal((await abandonExport(f,'release-open')).error?.code,'NODE_RELEASE_REFUSED');
 const result=browserRecovery?await recoverClosedExport(f):await abandonExport(f,'release-changed');
 assert.equal(result.status,browserRecovery?'unresolved':'AMBIGUOUS',JSON.stringify(result));
 assert.equal(f.runtime.hasUnsettledWork(),true);
 assert.throws(()=>f.runtime.assertPreparationAllowed());
 f.state.portChanged=false;
 if(browserRecovery)await f.runtime.stopBrowserRecovery({operationId:'apply-export',uncertain:false});
 const restored=browserRecovery?await recoverClosedExport(f):await abandonExport(f,'release-original');
 assert.equal(restored.status,browserRecovery?'continuable':'SUCCEEDED',JSON.stringify(restored));
 assert.equal(f.runtime.hasUnsettledWork(),false);
 assert.deepEqual(f.calls,['open_input_port']);
});

for(const browserRecovery of [false,true])test('public export review retries the original input proof after a settled Close: browser='+browserRecovery,async()=>{
 const f=await stoppedRuntime('input_mapping',{lostOpening:'wizard',browserRecovery});
 f.state.portChanged=true;
 assert.equal((await abandonExport(f,'release-first')).error?.code,'NODE_RELEASE_REFUSED');
 assert.equal(f.state.open,false,'the original wizard was closed');
 const result=browserRecovery?await recoverClosedExport(f):await abandonExport(f,'release-second');
 assert.equal(result.status,browserRecovery?'unresolved':'AMBIGUOUS',JSON.stringify(result));
 assert.equal(f.runtime.hasUnsettledWork(),true);
 assert.throws(()=>f.runtime.assertPreparationAllowed());
 f.state.portChanged=false;
 if(browserRecovery)await f.runtime.stopBrowserRecovery({operationId:'apply-export',uncertain:false});
 const restored=browserRecovery?await recoverClosedExport(f):await abandonExport(f,'release-third');
 assert.equal(restored.status,browserRecovery?'continuable':'SUCCEEDED',JSON.stringify(restored));
 assert.equal(f.runtime.hasUnsettledWork(),false);
 assert.deepEqual(f.calls,['open_input_port','click']);
});

test('public export review still requires the original input proof when checking an edited draft',async()=>{
 const f=await stoppedRuntime('input_mapping',{lostOpening:'wizard'});
 f.state.portChanged=true;
 assert.equal((await abandonExport(f,'release-first')).error?.code,'NODE_RELEASE_REFUSED');
 assert.equal(f.state.open,false,'the original wizard was closed');
 f.runtime.markEditedDraft('apply-export');
 const check=()=>f.runtime.settleEditedDraft('apply-export',f.graph,new AbortController().signal,async()=>true).catch(()=>false);
 assert.equal(await check(),false);
 assert.equal(f.runtime.hasUnsettledWork(),true);
 assert.throws(()=>f.runtime.assertPreparationAllowed());
 f.state.portChanged=false;
 assert.equal(await check(),'partial_effect');
 assert.equal(f.runtime.hasUnsettledWork(),false);
 assert.deepEqual(f.calls,['open_input_port','click']);
});

for(const foreignWizard of [false,true])test('public export review preserves an unwitnessed wizard after a timed-out native click: foreign='+foreignWizard,async()=>{
 const f=await stoppedRuntime('input_mapping',{lostOpening:'click-timeout'});
 f.state.foreignWizard=foreignWizard;
 const advice=(await f.runtime.inspect({operationId:'apply-export'})).output;
 assert.deepEqual(advice.recovery_options,['abandon_operation']);
 const result=await abandonExport(f,'release-timeout');
 assert.equal(result.error?.code,'NODE_RELEASE_REFUSED',JSON.stringify(result));
 assert.equal(f.runtime.hasUnsettledWork(),true);
 assert.equal(f.state.open,true);
 if(!foreignWizard){
  f.state.open=false;
  assert.equal((await abandonExport(f,'release-after-manual-close')).status,'SUCCEEDED');
  assert.equal(f.runtime.hasUnsettledWork(),false);
 }
 assert.deepEqual(f.calls,['open_input_port']);
});

for(const phase of ['configure','execute'])test('public export '+phase+' refusal offers abandon and settles without repeating the phase',async()=>{
 const f=await stoppedRuntime(phase),advice=(await f.runtime.inspect({operationId:'apply-export'})).output;
 assert.deepEqual(advice.recovery_options,['abandon_operation']);
 const released=await f.runtime.recover('apply-export',{strategy:'abandon_operation',recoveryOperationId:'release-export'});
 assert.equal(released.status,'SUCCEEDED',JSON.stringify(released));const result=released.output.original_outcome;
 assert.equal(result.status,'FAILED');assert.equal(result.phase,'node_released');
 assert.deepEqual(result.output.configuration,{status:'unknown'});assert.equal(result.output.execution.status,'unknown');
 assert.equal(result.output.next_step.tool,'dock_action_run');assert.equal(f.runtime.hasUnsettledWork(),false);
 f.runtime.assertPreparationAllowed();assert.equal(f.calls.filter(c=>c===phase).length,1);
 assert.deepEqual(await f.runtime.recover('apply-export',{strategy:'abandon_operation',recoveryOperationId:'release-export'}),released);
 assert.throws(()=>f.runtime.startNodeApply({operation_id:'apply-export'},{resume:true}),/released/);
});
test('an unsettled export read never gains generic browser recovery or draft release',async()=>{
 const f=await stoppedRuntime('read',{browserRecovery:true});
 const advice=(await f.runtime.inspect({operationId:'apply-export'})).output;
 assert.deepEqual(advice.recovery_options,[]);assert.equal(advice.next_steps.some(s=>s.tool==='dock_browser_recovery'),false);
 assert.throws(()=>f.runtime.browserRecoveryBasis('apply-export'),/No browser recovery trigger/);
 assert.equal(f.runtime.hasUnsettledWork(),true);assert.equal(f.calls.filter(c=>c==='read').length,1);
});
test('browser recovery verifies an export release without inferring settings, execution or a file',async()=>{
 const f=await stoppedRuntime('configure',{browserRecovery:true,blocked:true});
 const refused=await f.runtime.recover('apply-export',{strategy:'abandon_operation',recoveryOperationId:'release-export'});
 assert.equal(refused.error.code,'NODE_RELEASE_REFUSED');assert.equal(refused.output.next_step.reason,'NODE_RELEASE_REFUSED');
 const basis=f.runtime.browserRecoveryBasis('apply-export');assert.equal(basis.step.kind,'node');
 assert.equal((await f.runtime.browserRecoveryHandoff('apply-export')).stopped,true);
 f.state.blocked=false;
 const result=await f.runtime.verifyBrowserRecovery({operationId:'apply-export',step:basis.step,attested:{actions_performed:['closed blocking dialog']}});
 assert.equal(result.status,'continuable');assert.equal(result.next_step.tool,'dock_action_run');
 assert.deepEqual(result.original_operation.configuration,{status:'unknown'});assert.equal(result.original_operation.execution.status,'unknown');
 assert.equal(f.runtime.hasUnsettledWork(),false);assert.equal(f.calls.filter(c=>c==='configure').length,1);
 const receipt=f.events.find(e=>e.phase==='browser_recovery_receipt').receipt;
 assert.equal(receipt.file_artifacts,undefined);assert.equal(receipt.configuration.status,'unknown');
});

for(const phase of ['input_mapping','configure'])for(const browserRecovery of [false,true])
 test('text export '+phase+' release survives the real redacted fsync journal, browser='+browserRecovery,async()=>{
 const directory=await mkdtemp(join(tmpdir(),'export-release-journal-'));
 try{
  const record=createExecutionJournal({directory,metadata:{sessionId:'test',clientRevision:'test'}});
  const f=await stoppedRuntime(phase,{browserRecovery,blocked:browserRecovery,record});
  if(browserRecovery){
   const refused=await f.runtime.recover('apply-export',{strategy:'abandon_operation',recoveryOperationId:'release-export'});
   assert.equal(refused.error.code,'NODE_RELEASE_REFUSED');
   const basis=f.runtime.browserRecoveryBasis('apply-export');
   assert.equal((await f.runtime.browserRecoveryHandoff('apply-export')).stopped,true);
   f.state.blocked=false;
   const result=await f.runtime.verifyBrowserRecovery({operationId:'apply-export',step:basis.step,attested:{actions_performed:['inspected quiet graph']}});
   assert.equal(result.status,'continuable',JSON.stringify(result));
  }else{
   const result=await f.runtime.recover('apply-export',{strategy:'abandon_operation',recoveryOperationId:'release-export'});
   assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  }
  const saved=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  const release=saved.find(e=>e.phase==='node_operation_released');
  assert.deepEqual(release.result,f.events.find(e=>e.phase==='node_operation_released').result);
  assert.equal(release.result.next_step.tool,'dock_action_run');
  assert.match(release.result.next_step.instruction,/package.save_checkpoint/);
  assert.equal(release.result.configuration.status,'unknown');assert.equal(release.result.execution.status,'unknown');
  assert.equal(release.result.package_saved,false);assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.equal(f.calls.filter(c=>c===phase).length,1);
  f.runtime.assertPreparationAllowed();
 }finally{await rm(directory,{recursive:true,force:true});}
});

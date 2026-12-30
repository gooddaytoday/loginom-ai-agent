import test from 'node:test';
import {readFileSync} from 'node:fs';
const journalReceipt=JSON.parse(readFileSync(new URL('./fixtures/d68c-sort-preview-deadline.json',import.meta.url)));
import assert from 'node:assert/strict';
import {createSortingNodeSupport} from '../lib/sorting-node.mjs';
import {createJoinNodeSupport} from '../lib/join-node.mjs';
import {createActionRuntime,withBrowserReceipt} from '../lib/executor.mjs';
import {NODE_RELEASE_BUDGET_MS} from '../lib/node-pending-release.mjs';
import {createNodeProcedure,NodeReadinessTimeout} from '../lib/node-procedure.mjs';
import {openOwnedNativePreview} from '../lib/collapse-native-output.mjs';
import {preflightGroupingSource} from '../lib/grouping-preflight.mjs';

function fixture(fault='none',{join=false}={}){
 const workflow={workflow_id:'workflow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'path',label:'Scenario'}]},
  node={document_id:'doc',workflow_id:'workflow',node_id:'source'},
  binding={document_id:'doc',workflow_ref:workflow,node},root='MF;TF-1;ModelForm;PreviewWindow',
  tid='MF;TF-1;Graph;Source;Output_Data-0',port={index:0,active:true,port_guid:'output-guid',tid},
  owner={...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Source',locked:false};
 const request={document_id:'doc',workflow_ref:workflow,target:{kind:'new',type:'transform.sorting'},
  inputs:[{source:node,output:0,input:0}],mappings:[],parameters:{keys:[{field:{kind:'input_field',name:'SKU'},direction:'ASC',case_sensitive:true}]}};
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,dom_epoch:'document',
  nodes:[{ref:node,type:'imports.text',label:'Source',locked:false,position:{x:100,y:100},inputs:[],outputs:[0]}],links:[],foreign_links:[]};
 if(join)Object.assign(request,{target:{kind:'new',type:'transform.join_data'},inputs:[0,1].map(input=>({source:node,output:0,input})),
  parameters:{keys:[{left:'SKU',right:'SKU'}],case_sensitive:true,include_joined_keys:false}});
 let operation={id:'group',parameters:request,deadline:10000,action:{action_key:'node.apply',revision:'1'},
  nodeApply:{request,node:null,pending:{phase:'target'}}},records=[],actions=[],receipts=new Map();
 let preview=false,busy=0,time=1000,release=false,previewReads=0;
 // The hint of the port comes up over it after the selecting click and leaves by itself five seconds later.
 let hintFrom=Infinity,moved=false,clicks=0,stopped=false,freed=false;
 const hinted=()=>time>=hintFrom&&(fault==='hint_stays'||time<hintFrom+5000);
 // Run 08a: the source at the left of a long scheme whose view stands at its right end.
 let shown=!fault.startsWith('away'),reveals=0;
 const away={interaction:fault==='away_beyond'?{state:'point_not_observed',point:null,beyond_diagram:true,
  covering:[{tag:'div',tid:null,anchor_tid:null,role:'presentation'}]}:{state:'outside_viewport',point:null}};
 // Run 02c: the click that selects the port (of input 1, once input 0 has been read) is refused before the act.
 const refusing=()=>fault==='away_refused'&&shown||fault.startsWith('click_')&&clicks>=(join?1:0)&&fault!=='click_ambiguous'&&(fault!=='click_hint'||time<6000);
 const loading=()=>busy>0||fault==='slow_loading'&&time<21000||fault==='late_settle'&&time<50000||['journal_deadline','schema_timeout'].includes(fault)&&!release||fault==='never_ready';
 const state=()=>({origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,
  dom_epoch:{document:'document',revision:1},wizard:{status:'absent'},prepared_node_context:owner,scan:{complete:true},
  nodes:[{bounding_box:{x:100,y:100,width:50,height:50},node_id:'source',node_ref:{node_label:'Source',workflow_ref:workflow},ports:[{tid,ui_ref:'ui-port'}]}],
  ui:{elements:[{ref:'ui-graph',tid:'MF;TF-1;ModelForm;cmpDiagram'},
   ...(fault.startsWith('away')||fault==='unselected_remembered'?[{ref:'ui-body',tid:owner.tid,graph_node:{part:'body'},allowed_actions:['click'],...(shown?{interaction:{state:'point_observed',point:{x:400,y:300}}}:away)}]:[]),
   {ref:'ui-port',tid,kind:'port',allowed_actions:['click','press'],...(shown?{}:away),...(!fault.startsWith('hint')&&fault!=='click_hint'?{}:{interaction:hinted()||fault==='click_hint'&&refusing()
    ?{state:'point_not_observed',point:null,covering:[{tag:'i',tid:null,anchor_tid:null,role:null}]}:{state:'point_observed',point:{x:1485.5,y:808.5}}})},
   ...(preview?[{ref:'ui-preview',tid:root},{ref:'ui-close',tid:root+';p.h;close',allowed_actions:['click'],...(fault.startsWith('twin')?{signature:{dialog_ref:fault==='twin_foreign'?'other':'ui-preview'}}:{})}]:[])],
   // With a second, hidden window of the same name in the page the name no longer identifies the dialog.
   dialogs:preview?[{ref:'ui-preview',identity:{anchor_tid:fault.startsWith('twin')?null:root}}]:[],
   masks:preview&&loading()?[{kind:'busy',dialog_ref:'ui-preview',target_tid:root+';PreviewForm;DataSetForm'}]:[],
   truncated:{dialogs:false,masks:false,elements:false}}});
 const config={targetOrigin:'http://example.test',targetBuild:'7.4.2',wait:async ms=>{time+=ms;}},ctx={deadline:10000};
 const options={operation,now:()=>time,onRecord:async e=>{
  records.push(structuredClone(e));return fault==='ack'&&e.phase==='grouping_preview_released'?{}:{...e,recorded_at:'fixture'};
 },receiptOptions:(id,action_key,signature)=>{
  operation.lastReceipt={id,operation_id:id,action_key,signature};return {};
 },readReceipt:async ref=>fault==='running'?{state:'running'}:{state:'completed',receipt:receipts.get(ref.id)},execute:async code=>{
  if(code.includes('"receipt_read":true'))return {status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',
   operation_id:operation.id,phase:'observed',effect_possible:false,cleanup_complete:true,error:null,trace:[],
   output:{state:fault==='running'?'running':'completed',receipt:receipts.get(operation.lastReceipt.id)}};
  if(code.includes('async function readOutputContext'))return {verified:true,ports:[port],node_context:owner,
   ...(fault.startsWith('unselected')?{selected_port_guid:(fault==='unselected_remembered'?freed==='port':clicks>=(fault==='unselected_once'?2:Infinity))?port.port_guid:null}:{})};
  if(code.includes('async function readNodePreviewSchema')){
   previewReads++;
   if(fault==='read_error')throw Error('Preview transport failed');
   if(fault==='wrong_timeout')throw new NodeReadinessTimeout('different readiness condition');
   if(fault==='late_after_deadline')time=60001;
   if(fault==='late_ready')time=1000+NODE_RELEASE_BUDGET_MS+1;
   const pending=loading();busy--;
   if(pending)return {verified:false,reason:'preview_schema_inventory'};
   return preview?{verified:true,settings_changed:false,node_id:fault==='foreign_preview'?'other':'source',
    port_guid:'output-guid',port:0,root_tid:root,fields:[{name:'SKU',type:'string',label:'SKU'}],inventory_complete:true}:{verified:false};
  }
  if(code.includes('async function revealPreparedGraphNode')){
   reveals++;shown=fault!=='away_stuck';
   const id=operation.lastReceipt.id,r={status:shown?'SUCCEEDED':'FAILED',operation_id:id,action_key:'node.viewport.reveal.internal',action_revision:'1',phase:'node_viewport',
    effect_possible:true,cleanup_complete:true,trace:[],output:{verified:shown,graph_unchanged:true,fully_visible:shown,settings_applied:false,node},
    error:shown?null:{code:'NODE_VIEWPORT_NOT_REVEALED',message:'Prepared node viewport: node not revealed'}};
   receipts.set(id,structuredClone(r));return r;
  }
  const task=JSON.parse(code.match(/(\{"mode":.*"kind":"workspace-ui"\})/s)[1]);
  if(release&&fault==='deadline')time=10001;
  if(task.mode==='observe'&&fault==='lost_after_click'&&stopped&&!release)throw new NodeReadinessTimeout('selected upstream output preview command');
  if(task.mode==='observe')return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,output:state()};
  actions.push(task.action);
  if(task.action.verb==='click'&&task.action.ref==='ui-body')freed='body';else if(task.action.ref==='ui-port'&&freed==='body')freed='port';
  const r={status:'SUCCEEDED',operation_id:task.operation_id,action_key:'ui.act',action_revision:'1',phase:'applied',
   cleanup_complete:true,effect_possible:true,output:state(),trace:[],error:null};
  if(!shown||refusing()&&task.action.ref==='ui-port'&&task.action.verb==='click'){
   stopped=true;
   Object.assign(r,{status:'NOT_APPLIED',phase:'preconditions',effect_possible:false,error:{code:'UI_REFERENCE_OBSCURED',message:'The observed control has no verified visible interaction point'},
    trace:[{event:'ui_action_failed',at_ms:100,code:'UI_REFERENCE_OBSCURED'}]});
   receipts.set(r.operation_id,structuredClone(r));return r;
  }
  if(task.action.ref==='ui-port'&&task.action.verb==='click'&&clicks++>=(join?1:0)&&['click_ambiguous','lost_after_click'].includes(fault)){
   stopped=true;
   if(fault==='click_ambiguous')Object.assign(r,{status:'AMBIGUOUS',phase:'applying',error:{code:'UI_DEADLINE_EXCEEDED',message:'Observed UI action deadline exceeded'}});
   receipts.set(r.operation_id,structuredClone(r));return r;
  }
  if(task.action.key==='F3'&&(fault.startsWith('away')||fault.startsWith('unselected')||fault.startsWith('click_')||fault==='lost_after_click')){preview=true;receipts.set(r.operation_id,structuredClone(r));return r;}
  if(task.action.key==='F3'&&fault.startsWith('hint')&&hintFrom===Infinity)hintFrom=time;
  if(task.action.key==='F3'&&fault.startsWith('hint')&&hinted()){
   const error=fault!=='hint_at_once'&&!moved?{code:'UI_EPOCH_CHANGED',message:'The document changed since this observation'}
    :{code:'UI_REFERENCE_OBSCURED',message:'The observed control has no verified visible interaction point'};
   moved=true;Object.assign(r,{status:'NOT_APPLIED',phase:'preconditions',effect_possible:false,output:state(),error,
    trace:[{event:'ui_observation_started',at_ms:0},{event:'ui_action_failed',at_ms:116,code:error.code}]});
  }else if(task.action.key==='F3'&&fault.startsWith('hint'))preview=true;
  else if(task.action.key==='F3'&&fault.startsWith('twin')&&fault!=='twin_failed'){preview=true;busy=1;}
  else if(task.action.key==='F3'){
   if(['late_settle','late_after_deadline','journal_deadline'].includes(fault))time=28800;
   preview=fault!=='no_preview';busy=fault==='loading'?1:0;
   if(fault==='transport')throw Error('Transport lost');
   Object.assign(r,{status:'AMBIGUOUS',phase:['late_settle','late_after_deadline'].includes(fault)?'observing':'applying',error:{code:'UI_DEADLINE_EXCEEDED',message:'Observed UI action deadline exceeded'},
    trace:[{event:'ui_preconditions_verified',verb:'press',refs:[task.action.ref]},...(['late_settle','late_after_deadline'].includes(fault)?[{event:'ui_gesture_applied',verb:'press'}]:[]),{event:'ui_action_failed',at_ms:27800,code:'UI_DEADLINE_EXCEEDED'}]});
   if(fault==='browser_failed')r.error.code='UI_BROWSER_CALL_FAILED';
   if(fault==='schema_timeout')Object.assign(r,{status:'SUCCEEDED',phase:'applied',error:null});
   if(fault==='primary_failed')Object.assign(r,{status:'FAILED',effect_possible:false});
   if(fault==='primary_not_applied')Object.assign(r,{status:'NOT_APPLIED',effect_possible:false,error:{code:'PREVIEW_REFUSED',message:'No gesture applied'}});
   if(fault==='journal_deadline'){Object.assign(r,structuredClone(journalReceipt),{operation_id:task.operation_id});r.trace.find(e=>e.event==='ui_preconditions_verified').refs=[task.action.ref];}
  }else if(task.action.ref==='ui-close'){
   if(fault==='close_failure')r.status='AMBIGUOUS';else preview=false;
  }
  receipts.set(r.operation_id,structuredClone(r));return r;
 }};
 const adapter=operation.nodeTargetAdapter={observe:async()=>{
  // The scheme cannot be read under an open window, and once here while the check settles its own stop.
  if(preview)throw Error('Graph is blocked');
  if(stopped&&!release&&(fault.endsWith('_unread')||fault==='click_changed'))throw Error('Graph is blocked');
  const g=structuredClone(graph);
  if(release&&fault==='click_changed')g.nodes[0].position={x:900,y:100};
  if(release&&fault==='foreign_effect')g.nodes[0].label='Changed';
  if(release&&fault==='locked')g.nodes[0].locked=true;
  return g;
 },preflight:async()=>{},activateWorkflow:async()=>({verified:true,cleanup_complete:true,effect_possible:false}),
 verifyWorkflow:async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id:'doc',workflow_ref:workflow})};
 const drivers=createSortingNodeSupport(config).nodeApplyDriverFactory(options);
 return {operation,records,actions,options,config,binding,reveals:()=>reveals,beginRelease:()=>{release=true;},clock:()=>time,previewReads:()=>previewReads,publicRuntime(){
  const type=request.target.type,support=join?createJoinNodeSupport:createSortingNodeSupport;
  return createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},now:()=>time,
   targetOrigin:config.targetOrigin,targetBuild:config.targetBuild,execute:options.execute,onRecord:options.onRecord,
   nodeTargetAdapterFactory:()=>adapter,
   nodeApplyHandlers:new Map([[type,{revision:'1',modes:['keys'],validate:()=>{},configure:()=>assert.fail('No target configuration')}]]),
   nodeApplyDriverFactory:({operation:current,readReceipt})=>{
    operation=current;options.operation=current; if(readReceipt)options.readReceipt=readReceipt;
    const currentDrivers=support(config).nodeApplyDriverFactory(options);
    return {...currentDrivers,
     // Inject only the read clock for long waits; the immediate regression
     // keeps the production factory hook as well as the executor's budget.
     
     verifySource:async()=>({verified:true,cleanup_complete:true,effect_possible:false})};
   }});
 },request:{...request,operation_id:'group',contract_revision:'1.0.0',mode:'keys',finish:'execute',
  read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:60000,execute_ms:60000,total_ms:180000}},
 async preflight(){operation.deadline=60000;return drivers.beforeTarget({deadline:60000});},
 async stop(){await assert.rejects(drivers.beforeTarget(ctx),/did not confirm|Transport lost/);release=true;},
  release:()=>drivers.releaseBeforeTarget?.(ctx),
  releaseTarget:()=>releaseNodeTarget({operation,adapter:operation.nodeTargetAdapter,record:options.onRecord,
   readReceipt:options.readReceipt,deadline:10000,now:()=>time})};
}

for(const fault of ['none','slow_loading','journal_deadline','browser_failed','schema_timeout','primary_failed','primary_not_applied'])test('D68c production runtime.recover releases exact failed Sort F3 without replay: '+fault,async()=>{
 const f=fixture(fault),runtime=f.publicRuntime();runtime.startNodeApply(f.request);
 const job=await runtime.waitNodeApply('group',{timeoutMs:1000});assert.equal(job.outcome.status,'AMBIGUOUS');
 f.beginRelease();
 const result=await runtime.recover('group',{strategy:'abandon_operation',recoveryOperationId:'release'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));assert.equal(result.output.goal_verified,false);
 assert.notEqual(result.output.original_outcome.status,'SUCCEEDED');
 assert.equal(f.actions.filter(a=>a.key==='F3').length,1);assert.equal(f.actions.filter(a=>a.ref==='ui-close').length,1);
});
for(const fault of ['foreign_preview','foreign_effect','locked','close_failure','ack','transport','running','read_error','late_ready','never_ready','wrong_timeout'])
test('D68c production release refuses unproved Sort preview: '+fault,async()=>{
 const f=fixture(fault),runtime=f.publicRuntime();runtime.startNodeApply(f.request);await runtime.waitNodeApply('group',{timeoutMs:1000});
 if(fault==='transport'){await assert.rejects(runtime.recover('group',{strategy:'abandon_operation',recoveryOperationId:'release'}),/Release proof unavailable/);return;}
 f.beginRelease();
 const result=await runtime.recover('group',{strategy:'abandon_operation',recoveryOperationId:'release'});
 assert.notEqual(result.status,'SUCCEEDED');assert.equal(f.actions.filter(a=>a.key==='F3').length,1);
});
// Hunt run 09a, 27.12.2026: the press on the port moved the scheme under the pointer, nothing was selected, and F3 opened a window
// that asks to choose a node. The check stopped there and kept the operation.
// Hunt finding 110: after a refused check Loginom ignored every press on the port that had just been previewed, three requests in a row.
for(const source of ['sorting','grouping'])test('a port that Loginom does not select again is selected after its node: '+source,async()=>{
 const f=fixture('unselected_remembered');f.operation.deadline=60000;
 if(source==='grouping')f.operation.parameters.parameters={group_by:[{kind:'input_field',name:'SKU'}],measures:[]};
 await(source==='sorting'?f.preflight():preflightGroupingSource(f.options,{deadline:60000},f.config));
 assert.deepEqual(f.actions.map(a=>[a.verb,a.ref]).slice(0,4),[['click','ui-port'],['click','ui-body'],['click','ui-port'],['press','ui-port']]);
});
for(const source of ['sorting','grouping'])for(const fault of ['unselected_once','unselected_always'])test('a source port is selected before its preview is opened: '+source+' '+fault,async()=>{
 const f=fixture(fault);f.operation.deadline=60000;
 if(source==='grouping')f.operation.parameters.parameters={group_by:[{kind:'input_field',name:'SKU'}],measures:[]};
 const run=()=>source==='sorting'?f.preflight():preflightGroupingSource(f.options,{deadline:60000},f.config);
 const count=verb=>f.actions.filter(a=>a.verb===verb&&a.ref==='ui-port').length;
 if(fault==='unselected_once'){
  assert.equal((await run()).verified,true);assert.deepEqual([count('click'),count('press')],[2,1]);
 }else{
  await assert.rejects(run(),error=>{assert.match(error.message,/could not be selected/);
   assert.deepEqual(error.nodePhaseRefusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});return true;});
  assert.deepEqual([count('click'),count('press')],[3,0]);
 }
});
test('D68c late completed F3 settles read-only at 50 s within the original 60 s deadline',async()=>{
 const f=fixture('late_settle');const proof=await f.preflight();assert.equal(proof.verified,true);
 assert.ok(f.clock()>=50000&&f.clock()<60000);assert.equal(f.actions.filter(a=>a.key==='F3').length,1);
 assert.equal(f.actions.filter(a=>a.ref==='ui-close').length,1);
 assert.equal(f.records.filter(r=>r.phase==='upstream_preview_settled').length,1);
 assert.equal(f.records.find(r=>r.outcome?.error?.code==='UI_DEADLINE_EXCEEDED').outcome.status,'AMBIGUOUS');
 assert.ok(f.records.some(r=>r.phase==='node_observation_timeout'&&r.condition==='settle the dispatched upstream schema preview'));
});
test('late F3 readiness returned after the original deadline cannot authorize continuation or Close',async()=>{
 const f=fixture('late_after_deadline');await assert.rejects(f.preflight());
 assert.equal(f.actions.filter(a=>a.key==='F3').length,1);assert.equal(f.actions.filter(a=>a.ref==='ui-close').length,0);
 assert.equal(f.records.filter(r=>r.phase==='upstream_preview_settled').length,0);
});
// Run 12d: a node in the bottom right corner of the diagram. The click selects its port, the pointer stays there, and the
// hint of the port has no other place than over the whole node, so F3 was refused before the gesture every time.
for(const [fault,refusals] of [['hint_after_move',['UI_EPOCH_CHANGED','UI_REFERENCE_OBSCURED']],['hint_at_once',['UI_REFERENCE_OBSCURED']]])
test('F3 waits until the hint of the selected port leaves the port: '+fault,async()=>{
 const f=fixture(fault),proof=await f.preflight();
 assert.equal(proof.verified,true);assert.deepEqual(proof.schema.map(c=>c.name),['SKU']);
 const refused=f.records.filter(r=>r.phase==='node_step_completed'&&r.outcome.status==='NOT_APPLIED');
 assert.deepEqual(refused.map(r=>r.outcome.error.code),refusals);
 assert.equal(f.actions.filter(a=>a.key==='F3').length,refusals.length+1);
 assert.equal(f.actions.filter(a=>a.verb==='click'&&a.ref==='ui-port').length,1);
 assert.ok(f.clock()>=6000&&f.clock()<8000,'waited '+f.clock());
});
// Run 02c: the join read input 0, then the click on the source of input 1 was refused before the act. Nothing had changed, yet
// the outcome was called unknown, and every release refused it.
const finished=async(f,runtime=f.publicRuntime())=>{runtime.startNodeApply(f.request);return {runtime,outcome:(await runtime.waitNodeApply('group',{timeoutMs:1000})).outcome};};
const released=(f,runtime)=>{f.beginRelease();return runtime.recover('group',{strategy:'abandon_operation',recoveryOperationId:'release'});};
for(const [name,fault,options] of [['the click on the only source',"click_refused"],['the click on the second source after the first was read','click_refused',{join:true}],
 ['the click on a source that was brought into view','away_refused'],['F3 under a hint that never leaves','hint_stays']])
test('a check stopped by a gesture that was refused before the act ends without effect: '+name,async()=>{
 const f=fixture(fault,options),{runtime,outcome}=await finished(f);
 assert.deepEqual([outcome.status,outcome.effect_possible,outcome.cleanup_complete],['NOT_APPLIED',false,true],JSON.stringify(outcome.error));
 assert.equal(outcome.error.cause.code,'UI_REFERENCE_OBSCURED');assert.doesNotMatch(outcome.error.message,/inspect before retry/);
 assert.match(outcome.error.message,/scheme is unchanged/);assert.match(outcome.output.next_step.instruction,/NEW operation_id/);
 assert.equal(outcome.output.pending_phase,null);assert.equal(runtime.hasUnsettledWork(),false);
 assert.equal(f.actions.filter(a=>a.ref==='ui-close').length,options?.join?1:0);
});
test('a check that could read nothing more after a confirmed click ends without effect',async()=>{
 const f=fixture('lost_after_click',{join:true}),{runtime,outcome}=await finished(f);
 assert.deepEqual([outcome.status,outcome.effect_possible,outcome.cleanup_complete],['NOT_APPLIED',false,true],JSON.stringify(outcome.error));
 assert.match(outcome.error.message,/readiness timeout.*scheme is unchanged/);assert.equal(outcome.output.pending_phase,null);assert.equal(runtime.hasUnsettledWork(),false);
});
test('the click on the source waits until a hint leaves its port',async()=>{
 const f=fixture('click_hint'),proof=await f.preflight();
 assert.equal(proof.verified,true);assert.ok(f.clock()>=6000&&f.clock()<8000,'waited '+f.clock());
});
for(const [name,fault,options] of [['refused click, the scheme could not be read at once','click_unread',{join:true}]])
test('a stopped check whose steps are all confirmed or refused before the act is released: '+name,async()=>{
 const f=fixture(fault,options),{runtime,outcome}=await finished(f);
 assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome.error));
 const result=await released(f,runtime);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));assert.equal(result.output.original_outcome.output.node,null);
});
for(const [name,fault,message] of [['a click with an unknown outcome','click_ambiguous',/no settled checkpoint/],['the scheme has changed','click_changed',/differs from its settled checkpoint/]])
test('a stopped check stays held: '+name,async()=>{
 const f=fixture(fault,{join:true}),{runtime,outcome}=await finished(f);
 assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome.error));
 const result=await released(f,runtime);
 assert.equal(result.error?.code,'NODE_RELEASE_REFUSED',JSON.stringify(result));assert.match(result.error.message,message);
});
test('Any other refusal of F3 is not repeated',async()=>{
 const f=fixture('primary_not_applied');await assert.rejects(f.preflight());
 assert.equal(f.actions.filter(a=>a.key==='F3').length,1);
});
test('The exact output preview waits for the hint in the same way',async()=>{
 const f=fixture('hint_at_once'),{operation,options}=f;operation.deadline=60000;
 const channel=createNodeProcedure({operation,execute:options.execute,record:options.onRecord,now:options.now,...f.config,preparedNodeContext:f.binding,
  wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...options.receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
 const opened=await openOwnedNativePreview(channel,{node:f.binding.node});
 assert.equal(opened.preview.verified,true);assert.equal(f.actions.filter(a=>a.key==='F3').length,2);
});

// Run 03b: inside a submodel the page also holds the hidden preview window of the outer scenario.
test('an own preview window is known by its Close button when its name is not unique, also while it loads',async()=>{
 const f=fixture('twin'),proof=await f.preflight();
 assert.equal(proof.verified,true);assert.equal(f.previewReads()>=2,true);assert.equal(f.actions.filter(a=>a.ref==='ui-close').length,1);
});
test('an own preview window with a name that is not unique is closed by the release',async()=>{
 const f=fixture('twin_failed'),runtime=f.publicRuntime();runtime.startNodeApply(f.request);
 assert.equal((await runtime.waitNodeApply('group',{timeoutMs:1000})).outcome.status,'AMBIGUOUS');
 f.beginRelease();
 const result=await runtime.recover('group',{strategy:'abandon_operation',recoveryOperationId:'release'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));assert.equal(f.actions.filter(a=>a.ref==='ui-close').length,1);
});
test('an unnamed dialog without the Close button of the preview stays a blocker',async()=>{
 const f=fixture('twin_foreign');await assert.rejects(f.preflight(),/blocked by a mask or dialog/);
 assert.equal(f.actions.filter(a=>a.ref==='ui-close').length,0);
});

const nativeChannel=f=>createNodeProcedure({operation:f.operation,execute:f.options.execute,record:f.options.onRecord,now:f.options.now,...f.config,preparedNodeContext:f.binding,
 wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...f.options.receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
for(const [name,check] of [
 ['sorting and every other table preflight',f=>f.preflight()],
 ['grouping',f=>{f.operation.deadline=60000;f.operation.parameters.parameters={group_by:[{kind:'input_field',name:'SKU'}],measures:[{field:{kind:'input_field',name:'SKU'},function:'count',name:'Rows',label:'Rows'}]};return preflightGroupingSource(f.options,{deadline:60000},f.config);}],
 ['exact output',f=>{f.operation.deadline=60000;return openOwnedNativePreview(nativeChannel(f),{node:f.binding.node});}],
]){for(const fault of ['away','away_beyond'])test('a source out of the view is shown before its port is clicked: '+name+', '+fault,async()=>{
 const f=fixture(fault);await check(f);
 assert.equal(f.reveals(),1);assert.deepEqual(f.actions.slice(0,2).map(a=>a.key??a.verb+' '+a.ref),['click ui-port','F3']);
});}
test('a source that cannot be shown is refused before any effect and leaves nothing to release',async()=>{
 const f=fixture('away_stuck'),runtime=f.publicRuntime();runtime.startNodeApply(f.request);
 const job=await runtime.waitNodeApply('group',{timeoutMs:1000});
 assert.equal(job.outcome.status,'NOT_APPLIED',JSON.stringify(job.outcome.error));assert.equal(job.outcome.effect_possible,false);assert.equal(job.outcome.cleanup_complete,true);
 assert.match(job.outcome.error.message,/source node cannot be brought into view.*target\.position/s);assert.equal(f.actions.length,0);
});

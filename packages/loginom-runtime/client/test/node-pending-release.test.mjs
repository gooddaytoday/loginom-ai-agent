import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {parseCapabilityResult,withBrowserReceipt} from '../lib/executor.mjs';
import {createProtectedOperation} from '../../src/protected-operation.mjs';
import {nodeResultReply} from '../lib/node-result-reply.mjs';
import {loginomFeedMetadata,userResultSchema} from '../lib/user-results.mjs';
import {createStorageBinding,withStorageIdentity} from '../lib/storage-policy.mjs';
import {releasePendingNode,verifyRecoveredPendingNode,proveFinishLaunchRefused,NodeReleaseBlocked} from '../lib/node-pending-release.mjs';
import {buildNodeReadRequest} from '../lib/node-read-contract.mjs';
import {applyNode,releaseNodeApply} from '../lib/node-apply.mjs';
import {validateSortingInputParameters,validateSortingParameters} from '../lib/sorting-parameters.mjs';
import {nodeJobResultSchema} from '../lib/node-result-schema.mjs';
import {runRestStep} from '../lib/rest-step.mjs';
import {runExportNext} from '../lib/text-export-procedure.mjs';
import {createNodeProcedure,NodeProcedureStepError} from '../lib/node-procedure.mjs';
import {node,workflow,graphOf,request,fixture,proved,stop,stoppedFinishWithRelease} from './support/node-pending-release-fixture.mjs';
import {portOpeningFixture} from './support/port-opening-fixture.mjs';

const validateJob=new AjvJsonSchemaValidator().getValidator(nodeJobResultSchema);
const assertJob=job=>{const result=validateJob(job);assert.equal(result.valid,true,result.errorMessage);};
function surface({wizard=false,foreign=false,locked=false,dialog=false,mask=false,menu=false,views=false,variableMapping=false,jsonList=false,context=node}={}) {
 let open=wizard,visualizers=views,list=jsonList;const gestures=[];const path=[{tid:'MF;TF-1;path',label:'Сценарий'}];
 const jsonRoot='W;JSONToTreeWizard;pedSourceColumn;ValueControl;boundlist';
 const state=()=>visualizers?{wizard:{status:'absent'},prepared_node_context:{...context,verified:true,surface:'views'},
  workflow_navigation:{status:'observed',control_ref:'ui-nav',control_tid:'MF;TF-1;path',path},
  ui:{elements:[{tid:'MF;TF-1;path',ref:'ui-nav',allowed_actions:['click']}],dialogs:dialog?[{ref:'ui-d'}]:[],masks:mask?[{ref:'ui-mask'}]:[]}}
  :open?{wizard:{status:'observed',root_ref:'ui-w',root_tid:'W',stage:jsonList?'json_tree':variableMapping?'input_mapping':'text_import_format',owner_context:{status:'observed',node:{tid:'owner'}}},
  prepared_node_context:{...context,...(foreign?{node_id:'other'}:{}),verified:true,surface:'wizard',...(variableMapping?{input_port:{direction:'input',port:0,native_index:1,port_guid:'variables',opening_operation_id:'apply:n7:port',node_icon_class:'bg-vendor-icon-calcdata'}}:{})},
  ...(list?{observation_root:{ref:'ui-list',identity:{anchor_tid:jsonRoot}}}:{}),
  ui:{elements:list?[{tid:jsonRoot+';Ответ_сервера',ref:'ui-option',role:'option',label:'Ответ сервера',allowed_actions:['click','press']}]
   :[{tid:'W;btnClose',ref:'ui-close',allowed_actions:['click']}],dialogs:[],masks:[]}}
  :{wizard:{status:'absent'},prepared_node_context:{...context,verified:true,surface:'graph',locked},navigation_context:{status:'observed',path},
   ui:{elements:[],dialogs:dialog?[{ref:'ui-d'}]:[],masks:mask?[{ref:'ui-mask'}]:[]}};
 return {gestures,close:()=>{open=false;},channel:{
  observe:async({ready,quietGraph})=>{const s=state();if(quietGraph&&menu)throw Error('A port context menu is visible');if(!ready(s))throw Error('Node procedure readiness timeout');return structuredClone(s);},
  perform:async({resolve,initialObservation})=>{const action=resolve(initialObservation);gestures.push(action);
   if(action.verb==='press'){list=false;return;}open=false;visualizers=false;}}};
}
const stopped=({graph=graphOf,receipt={state:'completed',receipt:{cleanup_complete:true}},transportUncertain=false}={})=>({
 transportUncertain,lastReceipt:{id:'apply:n7'},deadline:Date.now()+10000,
 nodeApply:{pending:{phase:'configure'},node,request:{document_id:'doc',workflow_ref:workflow}},
 nodeTargetAdapter:{observe:async()=>graph()},receipt});
const release=(operation,channel,restoreRead)=>releasePendingNode({operation,channel,restoreRead,readReceipt:async()=>operation.receipt});

for(const type of ['exports.text','exports.excel','exports.lgd'])
for(const fault of ['none','transport','pending','receipt','action','phase','trace','owner','opening','port-guid','graph','close-lost'])
 test(type+' releases only its completed owned input opening refusal: '+fault,async()=>{
  const operation=stopped();operation.id='apply';
  operation.nodeApply.pending.phase=fault==='phase'?'finish':'input_mapping';
  operation.nodeApply.request.target={type};
  operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'node.input_port.open.internal'};
  operation.releaseDraftKey='draft/apply:n7';
  operation.transportUncertain=fault==='transport';
  operation.receipt={state:fault==='pending'?'pending':'completed',receipt:{
   operation_id:fault==='receipt'?'foreign':'apply:n7',action_key:fault==='action'?'ui.act':'node.input_port.open.internal',
   status:'AMBIGUOUS',action_revision:'1',phase:'port_open',effect_possible:true,cleanup_complete:false,
   output:{verified:false,cleanup_complete:false},error:{code:'OUTPUT_PORT_OPEN_UNCONFIRMED'},
   trace:fault==='trace'?[]:[{event:'input_port_reserved',port_guid:'port',native_index:0},
    {event:'input_port_open_issued',port_guid:'port'},{event:'input_port_open_returned'}]}};
  const ui=surface({wizard:true});let reconciliations=0;
  const observe=ui.channel.observe;
  ui.channel.observe=async options=>{
   const s=await observe(options);
   if(s.wizard.status==='observed'){
    s.wizard.stage='input_mapping';
    s.prepared_node_context.input_port={direction:'input',port:0,native_index:0,port_guid:'port',
     opening_operation_id:fault==='opening'?'apply:n6':'apply:n7'};
   }
   return s;
  };
  ui.channel.reconcileInputPortOpening=async (reference,opening,{release=false}={})=>{
   reconciliations++;assert.equal(reference.operation_id,'apply:n7');
   assert.equal(release,reconciliations===2);
   assert.equal(opening.port_guid,'port');
   if(fault==='owner')throw Error('Opened port wizard owner differs');
   return {verified:true,opening_operation_id:'apply:n7',port_guid:fault==='port-guid'?'foreign':'port',port:0,native_index:0,
    surface:release?'graph':'wizard'};
  };
  if(fault==='graph')operation.nodeTargetAdapter.observe=async()=>({...graphOf(),complete:false});
  if(fault==='close-lost')ui.channel.perform=async()=>{throw Error('Close reply lost');};
  if(fault==='none'){
   const result=await release(operation,ui.channel);
   assert.equal(result.cleanup_complete,true);assert.equal(result.cleanup.wizard_closed,true);
   assert.equal(reconciliations,2);assert.deepEqual(ui.gestures,[{verb:'click',ref:'ui-close'}]);
   assert.equal(operation.receipt.receipt.cleanup_complete,false);
  }else{
   await assert.rejects(release(operation,ui.channel));
   if(fault!=='graph')assert.deepEqual(ui.gestures,[]);
   assert.ok(operation.nodeApply.pending);
   if(['transport','pending','receipt','action','phase','trace'].includes(fault))assert.equal(reconciliations,0);
  }
 });

for(const fault of [null,'loading','foreign','stage','transport','receipt','gesture','graph','foreign-toast','foreign-mask'])test('stopped union opening settles only its own newly appeared wizard before cancellation: '+fault,async()=>{
 const operation=stopped();let clock=1,closed=false,lastAction;const gestures=[];
 operation.id='apply';operation.action={action_key:'node.apply',revision:'1'};operation.deadline=10000;
 operation.nodeApply.pending={phase:'open'};operation.nodeApply.request.target={type:'variables.column_union'};
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'ui.act'};operation.transportUncertain=fault==='transport';
 const graphContext={...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Union',locked:false};
 operation.receipt={state:'completed',receipt:{operation_id:fault==='receipt'?'other':'apply:n7',action_key:'ui.act',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,
  output:{prepared_node_context:{...graphContext,pending_wizard_node:{label:'Union'}},wizard:{status:'absent'}},error:{code:'WIZARD_CONTEXT_CHANGED'},
  trace:[{event:'ui_preconditions_verified',verb:'begin_wizard'},{event:'ui_gesture_applied',verb:fault==='gesture'?'execute_wizard':'begin_wizard'}]}};
 const state=()=>({origin:'http://example.test',loginom_build:'7.4.2',authenticated:true,workflow_ref:workflow,dom_epoch:{document:'dom',revision:1},scan:{complete:true},navigation_context:{status:'observed',path:workflow.navigation_path},
  prepared_node_context:closed?graphContext:{...node,verified:true,node_id:fault==='foreign'?'other':node.node_id,surface:'wizard',tid:'MF;TF-1;WizrdMCF'},
  wizard:closed?{status:'absent'}:{status:'observed',root_ref:'ui-w',root_tid:'MF;TF-1;WizrdMCF',stage:fault==='stage'?'calculator':'variables_column_union',owner_context:{status:'observed',node:{tid:'owner'}}},
  ui:{elements:closed?[]:[{tid:'MF;TF-1;WizrdMCF;btnClose',ref:'ui-close',allowed_actions:['click']}],dialogs:[],masks:[],truncated:{elements:false,dialogs:false,masks:false}}});
 let graphReads=0;operation.nodeTargetAdapter.observe=async()=>{const graph=graphOf();graph.nodes[0].type='variables.column_union';if(fault==='graph'&&++graphReads>1)graph.links.push({source:'foreign'});return graph;};
 const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},targetOrigin:'http://example.test',targetBuild:'7.4.2',now:()=>clock,monotonicNow:()=>clock,wait:async ms=>{clock+=ms;},
  record:async e=>{if(e.phase==='node_step_prepared')lastAction=e.action;return structuredClone(e);},wrapMutation:(code,ref)=>({code,ref}),execute:async code=>{
   if(typeof code==='string'){
    const s=state();
    if(!closed&&fault==='loading'&&clock<400){s.prepared_node_context=graphContext;s.wizard={status:'absent'};s.ui.dialogs=[{identity:{anchor_tid:'toast'},title:'Информация',text:'Информация Мастера настройки для "Union" не существует. Будут отображены страницы настройки полей и/ или описания узла.'}];s.ui.masks=[{kind:'modal_background',target_tid:workflow.prefix,dialog_ref:null}];}
    else if(!closed&&fault==='loading'&&clock<1000)s.ui.masks=[{kind:'busy',ref:'ui-w',target_tid:'MF;TF-1;WizrdMCF',dialog_ref:null}];
    if(fault==='foreign-toast')s.ui.dialogs=[{identity:{anchor_tid:'toast'},title:'Информация',text:'Other node'}];
    if(fault==='foreign-mask')s.ui.masks=[{kind:'busy',ref:'other',target_tid:'Other'}];
    return {status:'SUCCEEDED',output:s};
   }
   gestures.push(lastAction);assert.deepEqual(lastAction,{verb:'click',ref:'ui-close'});closed=true;
   return {status:'SUCCEEDED',action_key:'ui.act',operation_id:code.ref.id,cleanup_complete:true,output:state(),effect_possible:true};
  }});
 if(fault&&fault!=='loading'){await assert.rejects(release(operation,channel));if(fault!=='graph')assert.deepEqual(gestures,[]);}
 else {const proof=await release(operation,channel);assert.equal(proof.cleanup_complete,true);assert.equal(proof.cleanup.wizard_closed,true);assert.deepEqual(gestures,[{verb:'click',ref:'ui-close'}]);}
});

for(const fault of [null,'closed','pending','transport','identity','action','phase','type','foreign','unknown','port-owner','mask','cancel'])test('Calculator variable mapping refusal cleanup retains exact receipt/native ownership: '+fault,async()=>{
 const s=surface({wizard:fault!=='closed',variableMapping:true,foreign:fault==='foreign'}),operation=stopped(),cancels=[];
 operation.nodeApply.pending.phase=fault==='phase'?'configure':'input_mapping';operation.nodeApply.request.target={type:fault==='type'?'transform.filter_data':'transform.calculator'};
 operation.nodeApply.request.mappings=[{direction:'input',kind:'variables',port:0,autosync:false,fields:[{source:{kind:'configured_field',name:'AsOf'}}]}];
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'node.variables.variable_mapping.internal'};
 operation.transportUncertain=fault==='transport';
 operation.receipt={state:fault==='pending'?'pending':'completed',receipt:{operation_id:fault==='identity'?'other':'apply:n7',action_key:fault==='action'?'ui.act':'node.variables.variable_mapping.internal',phase:'variable_mapping',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,output:{verified:false,cleanup_complete:false},error:{code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message:fault==='unknown'?'page.mouse.click: connection closed':'Complete connected field layout required; fields lists 1 of 15 connected variables'}}};
 // Loginom 7.4.2 shows this variable wizard with no recognized stage or owner context;
 // only the opening receipt on the prepared input port binds it to this node.
 const observe=s.channel.observe;
 s.channel.observe=async options=>{
  const state=await observe(options);
  if(state.wizard.status==='observed')Object.assign(state.wizard,{stage:null,stage_status:'unrecognized',
   title:'Настройка соответствия между переменными',owner_context:{status:'unobserved',opening_verified:false}});
  if(fault==='mask')state.ui.masks=[{kind:'busy',ref:'foreign'}];
  if(fault==='port-owner'&&state.prepared_node_context.input_port)state.prepared_node_context.input_port.opening_operation_id='other:port';
  return state;
 };
 s.channel.cancelVariablePortMapping=async(mapping,opening)=>{
  cancels.push({mapping,opening});
  if(fault==='cancel')throw Error('Owned complete variable mapping required');
  s.close();return {verified:true,cleanup_complete:true};
 };
 const cancelled=[{mapping:{direction:'input',kind:'variables',port:0},opening:'apply:n7:port'}];
 if(fault&&fault!=='closed'){
  await assert.rejects(release(operation,s.channel));assert.deepEqual(s.gestures,[]);
  assert.deepEqual(cancels,fault==='cancel'?cancelled:[]);
 }
 else {
  const proof=await release(operation,s.channel);assert.equal(proof.cleanup_complete,true);
  assert.equal(proof.cleanup.wizard_closed,!fault);assert.deepEqual(s.gestures,[]);assert.deepEqual(cancels,fault?[]:cancelled);
 }
});

// 2.3 (13.12, verify-varmap): a Filter with an explicit control-port mapping naming a variable that is not
// connected is refused inside the same native variable mapping wizard; release refused and the chat
// stayed blocked. The refusal is released like the Calculator one, bound to the Filter's own icon and kind.
for(const fault of [null,'icon','two-mappings','kind-other'])test('Filter control mapping refusal releases through its own wizard: '+(fault??'release'),async()=>{
 const s=surface({wizard:true,variableMapping:true}),operation=stopped(),cancels=[];
 operation.nodeApply.pending.phase='input_mapping';operation.nodeApply.request.target={type:'transform.filter_data'};
 const control={direction:'input',kind:'control',port:0,autosync:false,fields:[{source:{kind:'configured_field',name:'absent_var'}}]};
 operation.nodeApply.request.mappings=fault==='two-mappings'?[control,{...control,kind:'variables'}]
  :fault==='kind-other'?[{...control,kind:'table'}]:[control];
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'node.variables.variable_mapping.internal'};
 operation.receipt={state:'completed',receipt:{operation_id:'apply:n7',action_key:'node.variables.variable_mapping.internal',phase:'variable_mapping',
  status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,output:{verified:false,cleanup_complete:false},
  error:{code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message:'Unique connected variable source required: absent_var'}}};
 const observe=s.channel.observe;
 s.channel.observe=async options=>{const state=await observe(options);
  if(state.wizard.status==='observed')Object.assign(state.wizard,{stage:null,stage_status:'unrecognized',owner_context:{status:'unobserved',opening_verified:false}});
  if(state.prepared_node_context.input_port&&fault!=='icon')state.prepared_node_context.input_port.node_icon_class='bg-vendor-icon-filterdata';
  return state;};
 s.channel.cancelVariablePortMapping=async(mapping,opening)=>{cancels.push({mapping,opening});s.close();return {verified:true,cleanup_complete:true};};
 if(fault){await assert.rejects(release(operation,s.channel));assert.deepEqual(cancels,[]);return;}
 const proof=await release(operation,s.channel);
 assert.equal(proof.cleanup_complete,true);assert.equal(proof.cleanup.wizard_closed,true);assert.deepEqual(s.gestures,[]);
 assert.deepEqual(cancels,[{mapping:{direction:'input',kind:'control',port:0},opening:'apply:n7:port'}]);
});

test('a failed Calculator variable wizard cancel keeps the refusal releasable once the user closes the wizard',async()=>{
 const s=surface({wizard:true,variableMapping:true}),operation=stopped();
 operation.nodeApply.pending.phase='input_mapping';operation.nodeApply.request.target={type:'transform.calculator'};
 operation.nodeApply.request.mappings=[{direction:'input',kind:'variables',port:0,fields:[{source:{kind:'configured_field',name:'AsOf'}}]}];
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'node.variables.variable_mapping.internal'};
 operation.receipt={state:'completed',receipt:{operation_id:'apply:n7',action_key:'node.variables.variable_mapping.internal',phase:'variable_mapping',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,output:{verified:false,cleanup_complete:false},error:{code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message:'Complete connected field layout required; fields lists 1 of 15 connected variables'}}};
 const observe=s.channel.observe;
 s.channel.observe=async options=>{const state=await observe(options);
  if(state.wizard.status==='observed')Object.assign(state.wizard,{stage:null,stage_status:'unrecognized',owner_context:{status:'unobserved',opening_verified:false}});
  return state;};
 // The cancel is an owned step of its own: wrapMutation records it as the last receipt.
 const cancel={id:'apply:n9',operation_id:'apply:n9',action_key:'node.variables.variable_mapping_cancel.internal'};
 s.channel.cancelVariablePortMapping=async()=>{operation.lastReceipt=cancel;throw Error('Variable mapping control covered');};
 let cancelState='completed';
 const readReceipt=async ref=>ref.operation_id===cancel.operation_id?{state:cancelState,receipt:{...cancel,action_revision:'1',phase:'variable_mapping_cancel',
  status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,output:{verified:false,cleanup_complete:false},
  error:{code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message:'Variable mapping control covered'}}}:operation.receipt;
 await assert.rejects(releasePendingNode({operation,channel:s.channel,readReceipt}),NodeReleaseBlocked);
 s.close();cancelState='running';
 await assert.rejects(releasePendingNode({operation,channel:s.channel,readReceipt}),/cancel has not confirmed completion/);
 cancelState='completed';
 const proof=await releasePendingNode({operation,channel:s.channel,readReceipt});
 assert.equal(proof.cleanup_complete,true);assert.equal(proof.cleanup.wizard_closed,false);assert.deepEqual(s.gestures,[]);
});

test('release proves a quiet unchanged graph without a gesture',async()=>{
 const s=surface(),proof=await release(stopped(),s.channel);
 assert.equal(proof.verified,true);assert.equal(proof.cleanup_complete,true);assert.equal(proof.effect_possible,false);
 assert.deepEqual(proof.cleanup,{wizard_closed:false,read_view_restored:false,views_returned:false});assert.deepEqual(s.gestures,[]);
 assert.equal(proof.node_context.node_id,'new');assert.equal(proof.graph.nodes.length,1);
});
test('release waits for its own returned graph mask within a separate finite release deadline',async()=>{
 const s=surface(),operation=stopped();
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'ui.act'};
 operation.receipt={state:'completed',receipt:{operation_id:'apply:n7',action_key:'ui.act',cleanup_complete:true,
  status:'SUCCEEDED',output:{prepared_node_context:{...node,verified:true,surface:'graph'},wizard:{status:'absent'}}}};
 operation.nodeApply.deadline=1;operation.nodeApply.pending.deadline=1;
 let settled=false;const observe=s.channel.observe;
 s.channel.observe=async options=>{
  if(!settled){assert.equal(options.releaseWizard,true);assert.equal(options.settleWizard.graph_only,true);
   assert.equal(options.settleWizard.deadline,operation.deadline);assert.equal(options.settleWizard.node.node_id,node.node_id);settled=true;}
  return observe(options);
 };
 assert.equal((await release(operation,s.channel)).cleanup_complete,true);assert.equal(settled,true);assert.deepEqual(s.gestures,[]);
});
for(const fault of [null,'foreign','wizard','persistent'])test('release observer settles only its returned graph mask: '+fault,async()=>{
 let time=1,gestures=0;
 const operation=stopped();operation.deadline=30000;operation.action={action_key:'node.apply',revision:'1'};
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'ui.act'};
 const context={...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Source',locked:false};
 operation.receipt={state:'completed',receipt:{operation_id:'apply:n7',action_key:'ui.act',status:'SUCCEEDED',cleanup_complete:true,
  output:{prepared_node_context:context,wizard:{status:'absent'}}}};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
  prepared_node_context:context,wizard:{status:'absent'},ui:{elements:[],dialogs:[],
   masks:[{kind:'busy',ref:'model',target_tid:'MF;TF-1;ModelForm',graph_loading_owner_ref:'model',dialog_ref:null}],
   truncated:{elements:false,dialogs:false,masks:false}}};
 const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},
  targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>time,monotonicNow:()=>time,
  wait:async ms=>{time+=ms;if(!fault&&time>=20000)state.ui.masks=[];
   if(fault==='foreign')state.ui.masks[0].target_tid='foreign';
   if(fault==='wizard'){state.prepared_node_context={...context,surface:'wizard'};state.wizard={status:'observed',root_ref:'other',root_tid:'Other'};}},
  execute:async()=>({status:'SUCCEEDED',output:structuredClone(state)}),record:async e=>structuredClone(e),wrapMutation:()=>{gestures++;}});
 const run=()=>releasePendingNode({operation,channel,deadline:30000,now:()=>time,readReceipt:async()=>operation.receipt});
 if(fault)await assert.rejects(run());else{assert.equal((await run()).cleanup_complete,true);assert.ok(time>=20000);}
 assert.equal(gestures,0);assert.equal(operation.deadline,30000);
});
test('release graph reads retain the explicitly supplied deadline and clock',async()=>{
 for(const fault of [null,'before_first','after_first','before_second','after_second']) {
  let clock=1,observations=0,reads=0;const deadline=100;
  const operation=stopped(),s=surface(),observe=s.channel.observe;
  delete operation.deadline; // The driver supplies this release's budget explicitly.
  s.channel.observe=async options=>{
   observations++;operation.deadline=90000; // Later mutation cannot replace the captured bound.
   if(fault==='before_first'&&observations===2||fault==='before_second'&&observations===3)clock=deadline;
   return observe(options);
  };
  operation.nodeTargetAdapter.observe=async(_context,bound)=>{
   reads++;assert.equal(bound,deadline);
   if(fault==='after_first'&&reads===1||fault==='after_second'&&reads===2)clock=deadline;
   return graphOf();
  };
  const run=()=>releasePendingNode({operation,channel:s.channel,readReceipt:async()=>operation.receipt,deadline,now:()=>clock});
  if(fault)await assert.rejects(run(),/Original release graph deadline elapsed/);
  else assert.equal((await run()).verified,true);
  assert.equal(reads,fault==='before_first'?0:['after_first','before_second'].includes(fault)?1:2);
  assert.deepEqual(s.gestures,[]);
 }
});
test('D74 release settles only its exact ambiguous wizard receipt within the original deadline',async t=>{
 let clock=1;t.mock.method(Date,'now',()=>clock);
 for(const fault of [null,'field','page','refused_page','cancel_graph','missing_identity','receipt','graph','expired','late_graph_before','late_graph_after']) {
  clock=1;
  const s=surface({wizard:fault!=='cancel_graph'}),operation=stopped();let reads=0,settled=false;
  operation.nodeApply.deadline=Date.now()+(fault==='expired'?-1:5000);
  operation.nodeApply.pending.deadline=operation.nodeApply.deadline;
  operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7'};
  operation.receipt={state:'completed',receipt:{action_key:'ui.act',operation_id:fault==='receipt'?'other':'apply:n7',
   cleanup_complete:true,status:'AMBIGUOUS',effect_possible:true,
   error:{code:fault==='field'?'WIZARD_FIELD_NOT_CONFIRMED':fault==='cancel_graph'?'WIZARD_CANCEL_NOT_CONFIRMED':fault==='refused_page'?'WIZARD_PAGE_REFUSED':'WIZARD_STEP_NOT_CONFIRMED'},
   trace:[{event:'ui_gesture_applied',verb:fault==='field'?'set_wizard_field':fault==='cancel_graph'?'confirm_wizard_close':'wizard_step'}],
   output:{prepared_node_context:{...node,verified:true,surface:fault==='cancel_graph'?'graph':'wizard'},wizard:fault==='cancel_graph'?{status:'absent'}:{status:'observed',root_ref:'ui-w'}}}};
  if(fault==='missing_identity'){delete operation.lastReceipt.operation_id;delete operation.receipt.receipt.operation_id;}
  operation.nodeTargetAdapter.observe=async(_context,deadline)=>{
   reads++;if(fault!=='missing_identity'&&reads<=(['page','refused_page'].includes(fault)?1:2))assert.equal(deadline,operation.nodeApply.deadline);
   // Live 2026-12-23: a settings page adds two breadcrumbs, and its open wizard hides the canvas.
   if(['page','refused_page'].includes(fault)&&reads===1)throw Error('page.evaluate: Error: Workflow navigation changed');
   const g=graphOf();if(fault==='graph'&&reads>1)g.links.push({source:'foreign'});
   if(fault==='late_graph_before'&&reads===1||fault==='late_graph_after'&&reads===2)clock=operation.nodeApply.deadline;
   return g;};
  const observe=s.channel.observe;s.channel.observe=async options=>{
   if(!settled){if(fault==='missing_identity')assert.equal(options.settleWizard,undefined);
    else{assert.ok(options.settleWizard);assert.equal(options.settleWizard.deadline,operation.nodeApply.deadline);}settled=true;}
   return observe(options);
  };
  if(fault&&!['field','page','refused_page','cancel_graph','missing_identity'].includes(fault))await assert.rejects(release(operation,s.channel));
  else assert.equal((await release(operation,s.channel)).verified,true);
  if(fault&&!['field','page','refused_page','missing_identity'].includes(fault))assert.equal(s.gestures.length,0);
  if(fault==='expired')assert.equal(reads,0);
 }
});
test('release cancels only the stopped node\'s own wizard draft',async()=>{
 const s=surface({wizard:true}),proof=await release(stopped(),s.channel);
 assert.deepEqual(s.gestures,[{verb:'click',ref:'ui-close'}]);assert.equal(proof.cleanup.wizard_closed,true);assert.equal(proof.effect_possible,true);
});

// A completed REST configure call can leave its uncommitted wizard open.
// Cleanup is the purpose of release, not proof that the browser call is running.
for(const fault of [null,'pending','transport','receipt','action','phase','type','successful','foreign'])
test('stopped REST configure release: '+(fault??'owned draft'),async()=>{
 const s=surface({wizard:true,foreign:fault==='foreign'}),operation=stopped();
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'node.rest.configure.internal'};
 operation.nodeApply.request.target={type:fault==='type'?'programming.javascript':'integration.rest_request'};
 if(fault==='phase')operation.nodeApply.pending.phase='finish';
 if(fault==='transport')operation.transportUncertain=true;
 operation.receipt={state:fault==='pending'?'pending':'completed',receipt:{
  operation_id:fault==='receipt'?'other':'apply:n7',action_key:fault==='action'?'node.rest.connection.internal':'node.rest.configure.internal',
  phase:'configure',status:fault==='successful'?'SUCCEEDED':'AMBIGUOUS',effect_possible:true,cleanup_complete:false,
  output:{verified:false,effect_possible:true,cleanup_complete:false,error:'REST request: operation deadline exceeded'},
  error:{code:'REST_STEP_UNCONFIRMED',message:'REST request: operation deadline exceeded'},
 }};
 if(fault){await assert.rejects(release(operation,s.channel));assert.deepEqual(s.gestures,[]);}
 else{
  const proof=await release(operation,s.channel);
  assert.equal(proof.cleanup_complete,true);assert.equal(proof.cleanup.wizard_closed,true);
  assert.deepEqual(s.gestures,[{verb:'click',ref:'ui-close'}]);
 }
});
test('release leaves the stopped node\'s visualizers through the observed scenario control',async()=>{
 const s=surface({views:true}),proof=await release(stopped(),s.channel);
 assert.deepEqual(s.gestures,[{verb:'click',ref:'ui-nav'}]);assert.equal(proof.cleanup.views_returned,true);assert.equal(proof.effect_possible,true);
});

for(const fault of [null,'pending','transport','identity','action','phase','foreign','dialog','graph'])
test('completed Export Next permits only owned draft cancellation: '+fault,async()=>{
 const s=surface({wizard:true,foreign:fault==='foreign'}),operation=stopped();
 operation.nodeApply.request.target={type:'exports.text'};
 operation.lastReceipt={id:'apply:export-next',operation_id:'apply:export-next',action_key:'node.export.next'};
 operation.receipt={state:fault==='pending'?'running':'completed',receipt:{
  action_key:fault==='action'?'artifact.upload':'node.export.next',operation_id:fault==='identity'?'other':'apply:export-next',
  phase:'export_next',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,output:{},trace:[],error:{code:'EXPORT_NEXT_UNCONFIRMED'}}};
 if(fault==='transport')operation.transportUncertain=true;
 if(fault==='phase')operation.nodeApply.pending.phase='finish';
 if(fault==='dialog'){const observe=s.channel.observe;s.channel.observe=async o=>({...await observe(o),ui:{dialogs:[{}],masks:[]}});}
 if(fault==='graph'){let reads=0;operation.nodeTargetAdapter.observe=async()=>{const g=graphOf();if(reads++)g.links.push({source:'foreign'});return g;};}
 if(fault){await assert.rejects(release(operation,s.channel));assert.equal(s.gestures.length,fault==='graph'?1:0);}
 else{const proof=await release(operation,s.channel);assert.equal(proof.cleanup.wizard_closed,true);assert.deepEqual(s.gestures,[{verb:'click',ref:'ui-close'}]);}
});

for(const verb of ['wizard_step','set_wizard_field','finish_wizard','execute_wizard'])
test('completed uncertain wizard draft never admits a commit gesture: '+verb,async()=>{
 const s=surface({wizard:true}),operation=stopped();operation.nodeApply.request.target={type:'transform.sort'};
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'ui.act'};
 operation.receipt={state:'completed',receipt:{operation_id:'apply:n7',action_key:'ui.act',phase:'postconditions',
  status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,error:{code:verb==='set_wizard_field'?'WIZARD_FIELD_NOT_CONFIRMED':'WIZARD_STEP_NOT_CONFIRMED'},
  output:{prepared_node_context:{...node,verified:true,surface:'wizard'},wizard:{status:'observed',root_ref:'ui-w'}},trace:[{event:'ui_gesture_applied',verb}]}};
 if(['finish_wizard','execute_wizard'].includes(verb)){await assert.rejects(release(operation,s.channel));assert.deepEqual(s.gestures,[]);}
 else{assert.equal((await release(operation,s.channel)).cleanup.wizard_closed,true);assert.equal(s.gestures.length,1);}
});
test('release restores a stopped read view before checking the graph',async()=>{
 const s=surface(),order=[];
 const channel={...s.channel,observe:async o=>{order.push('observe');return s.channel.observe(o);}};
 const proof=await release(stopped(),channel,async()=>{order.push('restore');return true;});
 assert.equal(order[0],'restore');assert.equal(proof.cleanup.read_view_restored,true);
});
for(const [name,operation,options,blocked] of [
 ['foreign wizard',stopped(),{wizard:true,foreign:true},true],
 ['locked node',stopped(),{locked:true},true],
 ['open dialog',stopped(),{dialog:true},true],
 ['visible port menu',stopped(),{menu:true},true],
 ['unconfirmed last gesture',stopped({receipt:{state:'pending'}}),{},false],
 ['last gesture without cleanup',stopped({receipt:{state:'completed',receipt:{cleanup_complete:false}}}),{},false],
 ['transport uncertainty',stopped({transportUncertain:true}),{},false],
])test('release refuses: '+name,async()=>{
 const s=surface(options);
 const error=await release(operation,s.channel).then(()=>null,e=>e);
 assert.ok(error,'release must refuse');assert.equal(error instanceof NodeReleaseBlocked,blocked);
 if(blocked)assert.match(error.userAction,/Cancel/);
 assert.deepEqual(s.gestures,[]);
});
// Run 03c: the read of variables ended without the proof that its preview was closed, and the operation could not be released.
for(const fault of ['none','menu','preview','locked','identity','action','phase','native','transport','pending'])
test('a stopped read of variables is released from its quiet scheme: '+fault,async()=>{
 const operation=stopped({transportUncertain:fault==='transport'}),key='node.variables.variable_output.internal';
 operation.nodeApply.pending.phase=fault==='phase'?'configure':'read';
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:key};
 operation.receipt={state:fault==='pending'?'pending':'completed',receipt:{operation_id:fault==='identity'?'other':'apply:n7',action_key:fault==='action'?'ui.act':key,
  phase:'variable_output',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,
  output:{status:'AMBIGUOUS',verified:false,effect_possible:true,cleanup_complete:false,node_context:null,...(fault==='native'?{native_pending:true}:{})},error:null,trace:[]}};
 const s=surface({menu:fault==='menu',dialog:fault==='preview',locked:fault==='locked'});
 const [proof,error]=await release(operation,s.channel).then(v=>[v],e=>[null,e]);
 assert.deepEqual(s.gestures,[]);
 if(fault==='none'){assert.equal(proof?.verified,true,error?.message);assert.equal(proof.cleanup_complete,true);assert.equal(proof.effect_possible,false);}
 else{assert.ok(error);assert.equal(error instanceof NodeReleaseBlocked,['menu','preview','locked'].includes(fault),error.message);}
});
test('an unobservable release surface asks the user to cancel the open wizard first',async()=>{
 const s=surface();s.channel.observe=async()=>{throw Error('Workspace scan budget exceeded');};
 const error=await release(stopped(),s.channel).then(()=>null,e=>e);
 assert.ok(error instanceof NodeReleaseBlocked);assert.match(error.message,/scan budget/);
 assert.match(error.userAction,/unsaved settings[\s\S]*Cancel[\s\S]*NEW recovery_operation_id/);
});
test('release refuses a graph that changes between quiet reads',async()=>{
 let reads=0;const graph=()=>{const g=graphOf();if(reads++)g.links.push({source:'other',target:'new',input:0});return g;};
 await assert.rejects(release(stopped({graph}),surface().channel),/graph changed/);
});
for(const python of [false,true])test('browser recovery proves an already quiet graph without claiming a cleanup effect, Python='+python,async()=>{
 const s=surface(),operation=stopped();let provedInput=false;
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'ui.act'};
 operation.receipt={state:'completed',receipt:{operation_id:'apply:n7',action_key:'ui.act',cleanup_complete:false}};
 if(python){
  operation.id='apply';
  operation.nodeApply.pending.phase='input_mapping';
  operation.nodeApply.request.target={type:'programming.python'};
  operation.lastReceipt.action_key='node.input_port.open.internal';
  Object.assign(operation.receipt.receipt,{action_key:operation.lastReceipt.action_key,action_revision:'1',phase:'port_open',
   status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,output:{...node,verified:true,direction:'input',port:0,
    native_index:0,port_guid:'port',opening_operation_id:'apply:n7'}});
  s.channel.reconcileInputPortOpening=async(reference,expected,options)=>{
   assert.equal(reference.operation_id,'apply:n7');
   assert.deepEqual(expected,{surface:'wizard',port:0,native_index:0,port_guid:'port'});
   assert.deepEqual(options,{release:true});provedInput=true;
  };
 }
 const proof=await verifyRecoveredPendingNode({operation,channel:s.channel,readReceipt:async()=>operation.receipt});
 assert.equal(proof.verified,true);assert.equal(proof.cleanup_complete,true);assert.equal(proof.effect_possible,false);
 assert.deepEqual(proof.cleanup,{wizard_closed:false,read_view_restored:false,views_returned:false});
 assert.equal(provedInput,python);assert.deepEqual(s.gestures,[]);
});
test('browser recovery refuses an unsafe native surface without a cleanup gesture',async()=>{
 for(const options of [{wizard:true},{views:true},{locked:true},{dialog:true},{mask:true},{menu:true},
  ...['document_id','workflow_id','node_id'].map(k=>({context:{...node,[k]:'foreign'}}))]) {
  const s=surface(options),operation=stopped();let reads=0;
  operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'ui.act'};
  operation.receipt={state:'completed',receipt:{operation_id:'apply:n7',action_key:'ui.act',cleanup_complete:false}};
  operation.nodeTargetAdapter.observe=async()=>{reads++;return graphOf();};
  await assert.rejects(verifyRecoveredPendingNode({operation,channel:s.channel,readReceipt:async()=>operation.receipt}),
   /not on a quiet unlocked graph/,JSON.stringify(options));
  assert.equal(reads,0);assert.deepEqual(s.gestures,[]);
 }
});

test('browser recovery returns only quiet owned visualizers after a settled SOAP configure refusal',async()=>{
 for(const fault of [null,'dialog','mask','owner','receipt','action','phase']){
  const s=surface({views:true,dialog:fault==='dialog',mask:fault==='mask',
   context:fault==='owner'?{...node,node_id:'foreign'}:node});
  const operation=stopped();
  operation.nodeApply.request.target={type:'integration.soap_request'};
  const action_key=fault==='action'?'ui.act':'node.soap.configure.internal';
  operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key};
  operation.receipt={state:'completed',receipt:{operation_id:'apply:n7',action_key,
   phase:fault==='phase'?'finish':'configure',status:fault==='receipt'?'SUCCEEDED':'AMBIGUOUS',
   error:{code:'SOAP_STEP_UNCONFIRMED'}}};
  const run=()=>verifyRecoveredPendingNode({operation,channel:s.channel,readReceipt:async()=>operation.receipt});
  if(fault){
   await assert.rejects(run());
   assert.deepEqual(s.gestures,[],fault);
  }else{
   const proof=await run();
   assert.equal(proof.cleanup.views_returned,true);
   assert.equal(proof.node_context.surface,'graph');
   assert.deepEqual(s.gestures,[{verb:'click',ref:'ui-nav'}]);
  }
 }
});

test('release checks the port menu again after reading the graph',async()=>{
 const s=surface(),withMenu=surface({menu:true});
 const observe=s.channel.observe;
 s.channel.observe=options=>options.condition==='released node graph remains quiet'?withMenu.channel.observe(options):observe(options);
 await assert.rejects(release(stopped(),s.channel),/port context menu/);
 assert.deepEqual(s.gestures,[]);
});
test('browser recovery rechecks receipt, transport and port cleanup before observing the node',async()=>{
 for(const fault of ['receipt','identity','transport','port','expired']) {
  const operation=stopped(),s=surface();let reads=0;
  operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'ui.act'};
  operation.receipt={state:fault==='receipt'?'running':'completed',receipt:{operation_id:'apply:n7',
   action_key:fault==='identity'?'foreign':'ui.act',cleanup_complete:false}};
  operation.transportUncertain=fault==='transport';
  if(fault==='port')operation.portReadCleanupComplete=false;
  if(fault==='expired')operation.deadline=0;
  s.channel.observe=async()=>{reads++;assert.fail('Unsettled work cannot authorize native reads');};
  await assert.rejects(verifyRecoveredPendingNode({operation,channel:s.channel,readReceipt:async()=>operation.receipt}));
  assert.equal(reads,0);assert.deepEqual(s.gestures,[]);
 }
});
test('browser recovery refuses a graph that changes after manual cleanup',async()=>{
 let reads=0;
 const operation=stopped({graph:()=>{const g=graphOf();if(reads++)g.links.push({source:'other',target:'new',input:0});return g;}});
 operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:'ui.act'};
 operation.receipt={state:'completed',receipt:{operation_id:'apply:n7',action_key:'ui.act',cleanup_complete:false}};
 const s=surface();
 await assert.rejects(verifyRecoveredPendingNode({operation,channel:s.channel,readReceipt:async()=>operation.receipt}),/graph changed/);
 assert.equal(reads,2);assert.deepEqual(s.gestures,[]);
});

for(const nativeStatus of ['NOT_APPLIED','AMBIGUOUS'])test('check releases a lost first graph gesture only with a no-write receipt: '+nativeStatus,async()=>{
 const protection=createProtectedOperation(undefined,'http://example.test');
 const f=fixture({protectOperation:protection.begin});
 const graph={...graphOf(),nodes:[],interaction_ready:true};
 const adapter=f.adapter;
 Object.assign(adapter,{
  observe:async()=>structuredClone(graph),
  mutate:async()=>{f.calls.push('dispatch');throw Error('Reply lost');},
  reconcile:async()=>({completed:true,cleanup_complete:true,receipt:{status:nativeStatus,effect_possible:nativeStatus!=='NOT_APPLIED'}}),
 });
 f.runtime.startNodeApply(request());
 const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(job.outcome.status,'AMBIGUOUS');
 assert.equal(f.runtime.hasUnsettledWork(),true);
 assert.equal(protection.snapshot().active,true);
 const released=await f.runtime.settleUnappliedStep('apply',graph,{deadline:Date.now()+1000});
 assert.equal(released,nativeStatus==='NOT_APPLIED');
 assert.equal(f.runtime.hasUnsettledWork(),!released);
 assert.equal(protection.snapshot().active,!released);
 assert.equal(f.calls.filter(call=>call==='dispatch').length,1);
 assert.deepEqual(graph.nodes,[]);
 if(released)assert.equal(f.runtime.nodeApplyStatus('apply').outcome.status,'NOT_APPLIED');
});
test('a settled runtime wait exposes the node observed by the target phase, not the request', async()=>{
 const {runtime}=fixture();
 const input=request();
 input.finish='done';
 runtime.startNodeApply(input);
 const job=await runtime.waitNodeApply(input.operation_id,{timeoutMs:1000});
 assert.equal(job.outcome.status,'SUCCEEDED');
 const tool='dock_node_wait';
 const reply=nodeResultReply(job,{userProfile:true,tool});
 assert.deepEqual(reply.structuredContent.node,node);
 const projection=loginomFeedMetadata(reply,{tool,facts:runtime.nodeFeedFacts(input.operation_id)});
 assert.equal(projection.kind,'configure');
 assert.deepEqual(projection.node,{guid:node.node_id,label:'Source',type:'imports.text'});
});

test('execution evidence retains the same runtime ordinal range when polled again', async()=>{
 let ordinal=40;
 const runtimeId='32ef40ff-08d2-476a-ad73-1ef3feb17ce8';
 const {runtime}=fixture({receiptSequence:{id:runtimeId,next:()=>++ordinal}});
 const input=request();
 runtime.startNodeApply(input);
 const tool='dock_node_wait';
 const project=async()=>{
  const job=await runtime.waitNodeApply(input.operation_id,{timeoutMs:1000});
  const reply=nodeResultReply(job,{userProfile:true,tool});
  return loginomFeedMetadata(reply,{tool,facts:runtime.nodeFeedFacts(input.operation_id)});
 };
 const first=await project();
 assert.deepEqual(first.evidence,[{kind:'executed',executionId:'exec',scope:'activeWorkflow'}]);
 assert.deepEqual(first.receiptWindow,{runtimeId,documentId:'doc',startSequence:41,confirmedSequence:42});
 assert.equal(++ordinal,43);
 assert.deepEqual((await project()).receiptWindow,first.receiptWindow);
});
for(const fault of [null,'foreign wizard','lost browser reply','changed connection owner'])test('release after the filter value fill stops: '+fault,async()=>{
 const type='transform.filter_data',origin='http://test',build='7.4.2';
 const connection={Connected:true,UserName:'test',FRemoteSession:{},FSession:{}};
 const form={FReconnecting:false,FMapTree:{FServerConnection:connection,PackageNodes:{Count:0}}};
 const globals={document:{},location:{origin},Ext:{Msg:{cfg:{}}},__loginomDockPreparationV1:{id:'doc'},
  bg:{app:{Version:build,Application:{FInstance:{FMainForm:form}}}}};
 const binding=createStorageBinding({sessionId:'test',origin,build,documentId:'doc',account:'test',
  directories:{packages:'/test',inputs:'/test',exports:'/test'}});
 let restores=0,fills=0;
 const page={evaluate:async(fn,arg)=>vm.runInNewContext('('+fn.toString()+')(input)',{...globals,input:arg}),
  waitForFunction:async()=>{throw Error('native reconnect still pending');},
  locator:selector=>({waitFor:async()=>{},isVisible:async()=>true,count:async()=>1,click:async()=>{restores++;},getAttribute:async()=>'msgbox;p.h;p.t',
   innerText:async()=>selector.includes('p.h;p.t')?'Восстановление сессии':selector.includes('tlb;yes')
    ?'Восстановить':'Обнаружен разрыв связи. Восстановить сессию?'})};
 const snapshot={origin,loginom_build:build,workflow_ref:workflow,dom_epoch:{document:'doc'},scan:{complete:true},
  wizard:{status:'observed',root_tid:'W',root_ref:'wizard',stage:'row_filter'},
  ui:{elements:[{ref:'ui-filter-value',allowed_actions:['fill']}],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}};
 const ui=surface({wizard:true,foreign:fault==='foreign wizard'});
 const f=fixture({type,browserRecovery:true,execute:async(code,options)=>{
  const reading=code.includes('"receipt_read":true'),acting=code.includes('"mode":"act"');
  if(reading)assert.ok(options.timeout>10000);
  if(acting&&fault==='lost browser reply'){fills++;throw Error('Browser response lost after fill');}
  if(!reading&&!acting)code='async page=>({status:"SUCCEEDED",output:{value:{status:"SUCCEEDED",output:'+JSON.stringify(snapshot)+'}}})';
  try{return await vm.runInNewContext('('+withStorageIdentity(code,binding,options?.storageSession,options?.onPendingReconnect)+')')(page);}
  catch(error){return parseCapabilityResult({isError:true,content:[{type:'text',text:String(error)}]});}
 },release:()=>releasePendingNode({operation:f.context().operation,channel:ui.channel,readReceipt:f.context().readReceipt})});
 f.handler.configure=async()=>{
  const {operation,execute,onRecord,receiptOptions}=f.context();
  const channel=createNodeProcedure({operation,execute,record:onRecord,targetOrigin:origin,targetBuild:build,
   wrapMutation:(code,r)=>withBrowserReceipt('('+code+')(page)',{...receiptOptions(r.id,r.action_key,r.signature),operation_id:r.id})});
  await channel.observe({condition:'bound typed filter input',ready:()=>true});
  if(fault!=='lost browser reply'){connection.Connected=false;form.FReconnecting=true;}
  await channel.act({verb:'fill',ref:'ui-filter-value',text:'100'});
 };
 const apply=request();apply.target.type=type;f.runtime.startNodeApply(apply);
 const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(job.outcome.output.pending_phase,'configure');
 assert.equal(job.outcome.status,'AMBIGUOUS');
 assert.equal(f.runtime.hasUnsettledWork(),true);
 if(fault==='lost browser reply'){
  const inspected=await f.runtime.inspect({operationId:'apply'});
  assert.deepEqual(inspected.output.recovery_options,[]);
  assert.match(inspected.output.next_steps[0].instruction,/report.*blocked/i);
  await assert.rejects(f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-filter'}),/Release proof unavailable/);
  assert.deepEqual(ui.gestures,[]);assert.equal(fills,1);return;
 }
 assert.equal(restores,1,JSON.stringify(job.outcome.error));
 assert.equal(fills,0);
 if(fault==='changed connection owner')connection.FSession={};
 const waiting=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-before-reconnect'});
 assert.equal(waiting.status,'AMBIGUOUS');
 assert.equal(f.runtime.hasUnsettledWork(),true);
 assert.deepEqual(ui.gestures,[]);
 assert.equal(restores,1);
 if(fault==='changed connection owner'){
  assert.match(waiting.error.message,/reason=owner/);
  assert.equal(waiting.output.next_step.tool,'dock_browser_recovery');
  assert.equal(waiting.output.next_step.reason,'NODE_RELEASE_REFUSED');
  assert.deepEqual(waiting.output.next_step.arguments,{action:'start',operation_id:'apply'});
  return;
 }
 assert.equal(waiting.output.next_step.tool,undefined);
 assert.match(waiting.output.next_step.instruction,/original Loginom session to reconnect/);
 connection.Connected=true;form.FReconnecting=false;
 const inspected=await f.runtime.inspect({operationId:'apply'});
 assert.deepEqual(inspected.output.recovery_options,['abandon_operation']);
 const released=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-filter'});
 assert.equal(released.status,fault?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(released));
 assert.equal(f.runtime.hasUnsettledWork(),!!fault);
 assert.deepEqual(ui.gestures,fault?[]:[{verb:'click',ref:'ui-close'}]);
 assert.equal(restores,1);
 assert.equal(fills,0);
 if(!fault)assert.equal(released.output.original_outcome.output.configuration.status,'discarded');
});

const retainedWorkspace={origin:'http://test',pathname:'/app',expectedBuild:'7.4.2',sessionId:'session'};
const checksDraft=code=>code.includes("action_key:'workspace.step'")&&code.includes('verifyRetainedDraft');
const unchangedDraft={status:'SUCCEEDED',output:{draft:true}};

// Live 2026-12-23: a factor analysis refused by its own check left its wizard open, and every later step was told to ask
// the user to save changes they had never made.
for(const touched of [false,true,undefined])test('a running step closes the wizard it opened itself, a person who touched the window keeps it: '+touched,async()=>{
 const ui=surface({wizard:true}),since=[];
 const f=fixture({type:'transform.sorting',retainedWorkspace,personTouched:async time=>{since.push(time);return touched;},
  release:()=>releasePendingNode({operation:f.context().operation,channel:ui.channel,readReceipt:async()=>({state:'completed',receipt:{cleanup_complete:true}}),deadline:Date.now()+10000})});
 f.handler.modes=['keys'];f.handler.configure=async()=>{throw Error('Sorting: unknown field');};
 const base=request(),before=Date.now();f.runtime.startNodeApply({...base,mode:'keys',target:{...base.target,type:'transform.sorting'}});
 const {outcome}=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(outcome.error.message,'Sorting: unknown field');
 assert.equal(since.length,1);assert.ok(since[0]>=before&&since[0]<=Date.now());
 assert.deepEqual(ui.gestures,touched===false?[{verb:'click',ref:'ui-close'}]:[]);
 assert.equal(outcome.status,touched===false?'FAILED':'AMBIGUOUS');assert.equal(f.runtime.hasUnsettledWork(),touched!==false);
 assert.equal(f.runtime.isEditedDraft('apply'),false,'nothing compared the draft yet, so it is not called a person\'s edit');
});

for(const [type,stage,port,nativeIndex] of [
 ['exports.text','wizard',0,0],['exports.excel','wizard',0,0],['exports.lgd','wizard',0,0],
 ['transform.sorting','wizard',0,0],['transform.join_data','wizard',1,2],
 ['transform.sorting','menu',0,0],['transform.sorting','clean-menu',0,0],['transform.sorting','legacy-menu',0,0],
 ['programming.python','menu',0,0],['programming.python','clean-menu',0,0],
])
for(const foreign of [false,true])test('abandon_operation after '+type+' input '+stage+' failure, foreign owner='+foreign,async()=>{
 const wizard=stage==='wizard',clean=stage==='clean-menu',legacy=stage==='legacy-menu';
 const receipt={status:clean?'NOT_APPLIED':'AMBIGUOUS',action_key:'node.input_port.open.internal',action_revision:'1',operation_id:'apply:n7',
  phase:'port_open',effect_possible:!clean,cleanup_complete:clean,output:{verified:false,effect_possible:!clean,cleanup_complete:clean},
  error:{code:'OUTPUT_PORT_OPEN_UNCONFIRMED',message:'Opened port wizard owner differs'},
  trace:[{event:'input_port_reserved',port_guid:'port',native_index:nativeIndex,...((legacy||type.startsWith('exports.'))?{}:{port})},
   ...(!legacy&&!type.startsWith('exports.')?[{event:'input_port_menu_issued'}]:[]),
   ...(wizard?[{event:'input_port_open_issued',port_guid:'port'},{event:'input_port_open_returned'}]:[]),
   ...(clean?[{event:'input_port_menu_closed'}]:[])]};
 const ui=surface({wizard:wizard||foreign,foreign});const observe=ui.channel.observe;
 ui.channel.observe=async options=>{
  const s=await observe(options);
  if(s.wizard.status==='observed'){
   s.wizard.stage='input_mapping';
   s.prepared_node_context.input_port={direction:'input',port,native_index:nativeIndex,port_guid:'port',opening_operation_id:'apply:n7'};
  }
  return s;
 };
 const f=fixture({type,retainedWorkspace,execute:async code=>{
  if(checksDraft(code))return unchangedDraft;
  assert.ok(code.includes('"receipt_read":true'));
  return {status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',operation_id:'apply',phase:'observed',
   effect_possible:false,error:null,trace:[],output:{state:'completed',receipt}};
 },release:()=>releasePendingNode({operation:f.context().operation,channel:ui.channel,readReceipt:f.context().readReceipt,
  deadline:Date.now()+10000})});
 const channel=createNodeProcedure({operation:{id:'apply',deadline:Date.now()+10000,
  action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},
  targetOrigin:'http://test',targetBuild:'7.4.2',record:async e=>e,execute:async code=>{
   const finalizing=code.includes('"release_opening":');
   assert.ok(finalizing||code.includes('"reconcile_only":true'));assert.ok(code.includes('"operation_id":"apply:n7"'));
   assert.ok(code.includes('"port":'+port));
   if(foreign&&wizard)throw Error('Opened port wizard owner differs');
   return {status:'SUCCEEDED',verified:true,cleanup_complete:true,...node,direction:'input',port,native_index:nativeIndex,
    port_guid:'port',opening_operation_id:'apply:n7',surface:wizard&&!finalizing?'wizard':'graph',...(finalizing?{phase:'released'}:{})};
  }});
 ui.channel.reconcileInputPortOpening=(...args)=>channel.reconcileInputPortOpening(...args);
 f.drivers.mapPorts=async()=>{
  f.calls.push('mapping');f.context().operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:receipt.action_key};
  throw new NodeProcedureStepError(receipt);
 };
 const r=request();r.target.type=type;f.runtime.startNodeApply(r);
 const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 // Run 05c: a menu closed without a choice is settled at once, a foreign wizard on the page keeps the phase.
 if(clean&&!foreign){
  assert.deepEqual([job.outcome.status,job.outcome.output.pending_phase,job.outcome.output.cleanup_complete],['FAILED',null,true]);
  assert.equal(f.runtime.hasUnsettledWork(),false);f.runtime.assertPreparationAllowed();assert.deepEqual(ui.gestures,[]);return;
 }
 assert.equal(job.outcome.output.pending_phase,'input_mapping');assert.equal(job.outcome.status,'AMBIGUOUS');
 const released=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-input'});
 if(foreign){
  assert.equal(released.status,'AMBIGUOUS');assert.equal(released.error.code,'NODE_RELEASE_REFUSED');
  assert.equal(f.runtime.hasUnsettledWork(),true);assert.deepEqual(ui.gestures,[]);
 }else{
  assert.equal(released.status,'SUCCEEDED',JSON.stringify(released));
  assert.equal(released.output.original_outcome.output.configuration.status,wizard&&!type.startsWith('exports.')?'discarded':'unknown');
  assert.equal(released.output.original_outcome.cleanup_complete,true);assert.equal(f.runtime.hasUnsettledWork(),false);
  f.runtime.assertPreparationAllowed();assert.deepEqual(ui.gestures,wizard?[{verb:'click',ref:'ui-close'}]:[]);
  assert.deepEqual(await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-input'}),released);
 }
 assert.equal(f.calls.filter(c=>c==='mapping').length,1);assert.equal(receipt.cleanup_complete,clean);
});

for(const stage of ['menu','wizard','manual-menu','manual-wizard','unseen-menu','manual-unseen-menu','ownerless-menu','manual-ownerless-menu','closed-input-wizard','reopened-input-wizard'])test('original port release: '+stage,async()=>{
 const wizard=stage.endsWith('wizard'),manual=stage.startsWith('manual-'),binding={document_id:'doc',workflow_ref:workflow,node};
 const unseen=stage.includes('unseen'),ownerless=stage.includes('ownerless');
 const reopenedInput=stage==='reopened-input-wizard',closedInput=stage==='closed-input-wizard';
 const type=reopenedInput||closedInput?'exports.text':'transform.sorting';
 const native=portOpeningFixture('input',{binding,origin:'http://test',operationId:'apply:n7'});
 native.node.FIconCls=type==='exports.text'?'bg-vendor-icon-exporttextfile':'bg-vendor-icon-sorting';
 if(type==='exports.text'){
  const group=native.portTree.ParentNode,collection={FItems:[native.portTree],FParentNode:group};
  group.ParentNode.FInputPortsRootNode=group;group.FSubNodes=collection;
  native.portTree.FCollection=collection;
 }
 if(stage==='wizard'){
  const evaluate=native.page.evaluate;
  native.page.evaluate=async(fn,arg)=>{
   const outcome=await evaluate(fn,arg);
   if(arg.mode==='finish'&&outcome.verified){
    native.page.evaluate=evaluate;
    throw Error('Original wizard was witnessed but its browser reply was lost');
   }
   return outcome;
  };
 }
 if(stage==='manual-menu')native.graph.FPortContextMenu.hide=()=>{};
 const rightClick=native.page.mouse.click;
 if(unseen||ownerless){
  native.page.mouse.click=async(...args)=>{
   await rightClick(...args);
   native.graph.FCurrentPortMenu=null;
   if(unseen)native.menu.visible=false;
  };
 }
 const originalWorkflow=native.card.Controller.Node.data.node;
 const originalLocator=native.page.locator;
 native.page.locator=selector=>{
  const locator=originalLocator(selector),click=locator.click;
  if(unseen&&selector.includes('mniConfigurePort'))locator.waitFor=async()=>{throw Error('Port menu did not appear');};
  if(selector.includes('mniConfigurePort'))locator.click=async options=>{
   if(!wizard&&options.trial){assert.equal(native.menu.visible,true);throw Error('Configure trial refused');}
   await click(options);
   if(!options.trial){
    if(manual||closedInput||reopenedInput)throw Error('Configure click returned an error');
   }
  };
  return locator;
 };
 const failed=await native.run();
 assert.equal(failed.status,stage==='menu'?'NOT_APPLIED':'AMBIGUOUS',failed.error);
 assert.equal(native.menu.visible,stage==='manual-menu'||ownerless);
 const receipts=native.prep.inputPortOpenReceipts,original=receipts.get('apply:n7');
 if(unseen||ownerless){
  assert.equal(original.phase,'menu_issued');
  assert.equal(original.menuObserved,undefined);
  assert.ok(!failed.trace.some(e=>e.event==='input_port_menu_closed'));
 }
 const receipt={status:failed.status,action_key:'node.input_port.open.internal',action_revision:'1',operation_id:'apply:n7',
  phase:'port_open',effect_possible:failed.effect_possible,cleanup_complete:failed.cleanup_complete,output:failed,
  error:{code:'OUTPUT_PORT_OPEN_UNCONFIRMED',message:failed.error},trace:failed.trace};
 const originalWizardTree=native.card.Controller.Node.data.node;
 const closeNative=()=>{
  const activeRoot=native.card.Controller.FController.FView?.el?.dom;
  if(activeRoot)activeRoot.visible=false;
  native.wizard.FView.el.dom.visible=false;native.card.Controller.FController=native.graph;
  native.card.Controller.Node.data.node=originalWorkflow;native.flags.loading=0;
 };
 if(manual||ownerless||closedInput||reopenedInput){native.menu.visible=false;closeNative();}
 let editedWizard;
 if(reopenedInput){
  const oldRoot=native.wizard.FView.el.dom;
  const newRoot=native.el(oldRoot.tid);
  editedWizard=Object.assign(Object.create(Object.getPrototypeOf(native.wizard)),{
   FModelSocket:{},FView:{el:{dom:newRoot}},draft:'manual value'});
  native.card.Controller.FController=editedWizard;
  native.card.Controller.Node.data.node=originalWizardTree;
  const query=native.document.querySelectorAll;
  native.document.querySelectorAll=selector=>query(selector).filter(element=>element!==oldRoot);
 }
 const open=wizard&&!manual&&!closedInput;
 const ui=surface({wizard:open,variableMapping:open}),quietUI=surface(),observe=ui.channel.observe,perform=ui.channel.perform;
 ui.channel.observe=async options=>{
  if(options.quietGraph&&(unseen||ownerless))assert.equal(original.phase,'menu_issued');
  const state=await (reopenedInput&&native.card.Controller.FController===native.graph?quietUI.channel.observe(options):observe(options));
  if(state.wizard.status==='observed')state.prepared_node_context.input_port={
   direction:'input',port:0,native_index:0,port_guid:'port',opening_operation_id:'apply:n7'};
  return state;
 };
 ui.channel.perform=async options=>{
  await perform(options);
  if(editedWizard)editedWizard.draft=null;
  closeNative();
 };
 const channel=createNodeProcedure({operation:{id:'apply',deadline:Date.now()+10000,
  action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,targetOrigin:'http://test',targetBuild:'7.4.2',
  record:async e=>e,execute:code=>vm.runInNewContext('('+code+')',{Date})(native.page)});
 ui.channel.reconcileInputPortOpening=(...args)=>channel.reconcileInputPortOpening(...args);
 const f=fixture({type,browserRecovery:reopenedInput,retainedWorkspace,execute:async code=>{
  if(checksDraft(code))return unchangedDraft;
  return {status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',
   operation_id:'apply',phase:'observed',effect_possible:false,error:null,trace:[],output:{state:'completed',receipt}};
 },
 release:()=>{const release=manual?verifyRecoveredPendingNode:releasePendingNode;
  return release({operation:f.context().operation,channel:ui.channel,readReceipt:f.context().readReceipt,deadline:Date.now()+10000});}});
 f.drivers.mapPorts=async()=>{
  f.context().operation.lastReceipt={id:'apply:n7',operation_id:'apply:n7',action_key:receipt.action_key};
  if(closedInput||reopenedInput){
   f.context().operation.transportUncertain=true;
   throw Error('MCP lost the opening reply');
  }
  throw new NodeProcedureStepError(receipt);
 };
 const apply=request();apply.target.type=type;f.runtime.startNodeApply(apply);
 const {outcome}=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 if(stage==='menu'){
  // Run 05c: the refused opening is settled at once by the same proof that a release by hand would use.
  assert.deepEqual([outcome.status,outcome.output.pending_phase,outcome.output.cleanup_complete],['FAILED',null,true]);
  assert.deepEqual(ui.gestures,[]);
 }else assert.equal(outcome.output.pending_phase,'input_mapping');
 if(closedInput||reopenedInput)assert.deepEqual((await f.runtime.inspect({operationId:'apply'})).output.recovery_options,['abandon_operation']);
 const result=stage==='menu'?undefined:await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-sort'});
 if(reopenedInput){
  assert.equal(result.error?.code,'NODE_RELEASE_REFUSED',JSON.stringify(result));
  assert.equal(native.card.Controller.FController,editedWizard);
  assert.equal(editedWizard.draft,'manual value');
  assert.deepEqual(ui.gestures,[]);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.throws(()=>f.runtime.assertPreparationAllowed());
  assert.equal((await f.runtime.browserRecoveryHandoff('apply')).stopped,false);
  closeNative();
  const afterUserClose=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-after-manual-close'});
  assert.equal(afterUserClose.status,'SUCCEEDED',JSON.stringify(afterUserClose));
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(ui.gestures,[]);
  return;
 }
 if(closedInput)assert.deepEqual(ui.gestures,[]);
 if(result)assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.equal(f.runtime.hasUnsettledWork(),false);
 f.runtime.assertPreparationAllowed();
 assert.equal(original.phase,'released');
 native.page.locator=originalLocator;
 native.page.mouse.click=rightClick;
 Object.assign(native.task,{operation_id:'new-apply:n7',deadline:Date.now()+10000});
 const reopened=await native.run();
 assert.equal(reopened.status,'SUCCEEDED',reopened.error);
 assert.equal(reopened.port_guid,'port');
 assert.equal(receipts.get('apply:n7'),original);
 assert.equal(receipts.get('new-apply:n7').phase,'verified');
 assert.equal(native.gestures.length,wizard?4:3);
});

const menuReserved={event:'input_port_reserved',port:0,native_index:0,port_guid:'port'};
const stoppedPortReceipt=()=>({operation_id:'apply:n7',action_key:'node.input_port.open.internal',
 phase:'port_open',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,
 output:{verified:false,cleanup_complete:false},error:{code:'OUTPUT_PORT_OPEN_UNCONFIRMED'},
 trace:[{...menuReserved},{event:'input_port_menu_issued'}]});
for(const fault of ['wizard claiming menu cleanup','missing reservation'])test('browser recovery rejects a stopped input receipt with '+fault,async()=>{
 const operation=stopped(),receipt=stoppedPortReceipt();
 operation.id='apply';operation.nodeApply.pending.phase='input_mapping';
 operation.lastReceipt={id:receipt.operation_id,operation_id:receipt.operation_id,action_key:receipt.action_key};
 operation.receipt={state:'completed',receipt};
 if(fault==='wizard claiming menu cleanup')receipt.trace.push(
  {event:'input_port_open_issued'},{event:'input_port_open_returned'},{event:'input_port_menu_closed'});
 else receipt.trace.shift();
 const {channel}=surface();
 let observations=0,reconciliations=0;
 const observe=channel.observe;
 channel.observe=async options=>{observations++;return observe(options);};
 channel.reconcileInputPortOpening=async()=>{reconciliations++;};
 await assert.rejects(verifyRecoveredPendingNode({operation,channel,readReceipt:async()=>operation.receipt}),
  /The stopped input port receipt changed before browser recovery/);
 assert.equal(observations,0);
 assert.equal(reconciliations,0);
});

for(const [fault,corrupt] of Object.entries({
 'operation phase':(r,op)=>{op.nodeApply.pending.phase='configure';},
 'reference action':(r,op)=>{op.lastReceipt.action_key='ui.act';r.action_key='ui.act';},
 'reference type':(r,op)=>{r.operation_id=7;op.lastReceipt.operation_id=7;op.lastReceipt.id=7;},
 'reference id':(r,op)=>{op.lastReceipt.id='apply:n8';},
 'operation prefix':(r,op)=>{op.id='foreign';},
 'receipt id':r=>{r.operation_id='apply:n8';},
 'receipt action':r=>{r.action_key='ui.act';},
 'receipt phase':r=>{r.phase='configure';},
 'verified outcome':r=>{r.output.verified=true;},
 'foreign error':r=>{r.error.code='UNRELATED';},
 'missing trace':r=>{delete r.trace;},
 'non-array trace':r=>{r.trace={};},
 'duplicate reservation':r=>{r.trace.push({...menuReserved});},
 'missing reservation':r=>{r.trace.shift();},
 'non-integer port':r=>{r.trace[0].port='0';},
 'negative port':r=>{r.trace[0].port=-1;},
 'large port':r=>{r.trace[0].port=100;},
 'non-integer native index':r=>{r.trace[0].native_index='0';},
 'negative native index':r=>{r.trace[0].native_index=-1;},
 'large native index':r=>{r.trace[0].native_index=100;},
 'non-string guid':r=>{r.trace[0].port_guid=7;},
 'empty guid':r=>{r.trace[0].port_guid='';},
 'unknown legacy port':r=>{delete r.trace[0].port;r.trace[0].native_index=1;},
 'duplicate menu gesture':r=>{r.trace.push({event:'input_port_menu_issued'});},
 'unexpected cleanup claim':r=>{r.trace.push({event:'input_port_menu_closed'});},
 'unexpected status':r=>{r.status='FAILED';},
 'unexpected effect':r=>{r.effect_possible=false;},
 'unexpected inner cleanup':r=>{r.output.cleanup_complete=true;},
 'unreturned open gesture':r=>{r.trace.push({event:'input_port_open_issued'});},
 'unexpected returned open':r=>{r.trace.push({event:'input_port_open_returned'});},
}))test('stopped input opening rejects '+fault+' before native reconciliation',async()=>{
 const operation=stopped();
 operation.id='apply';operation.nodeApply.pending.phase='input_mapping';
 const receipt=stoppedPortReceipt();
 operation.lastReceipt={id:receipt.operation_id,operation_id:receipt.operation_id,action_key:receipt.action_key};
 operation.receipt={state:'completed',receipt};
 corrupt(receipt,operation);
 const {channel,gestures}=surface();let calls=0;
 channel.reconcileInputPortOpening=async()=>{calls++;throw Error('Untrusted native reconciliation');};
 const malformed=['reference type','missing trace','non-array trace'].includes(fault);
 if(malformed)await assert.rejects(release(operation,channel),/last browser gesture.*no confirmed cleanup/);
 else await assert.rejects(release(operation,channel));
 assert.equal(calls,0);
 assert.deepEqual(gestures,[]);
});

for(const [fault,corrupt] of Object.entries({
 status:r=>{r.status='FAILED';},
 effect:r=>{r.effect_possible=true;},
 cleanup:r=>{r.cleanup_complete=false;},
 'inner effect':r=>{r.output.effect_possible=true;},
 'inner cleanup':r=>{r.output.cleanup_complete=false;},
 'no close trace':r=>{r.trace.pop();},
 'no menu trace':r=>{r.trace.splice(1,1);},
 'duplicate close trace':r=>{r.trace.push({event:'input_port_menu_closed'});},
}))test('clean input opening release rejects '+fault,async()=>{
 const operation=stopped();
 operation.id='apply';operation.nodeApply.pending.phase='input_mapping';
 const receipt=stoppedPortReceipt();
 Object.assign(receipt,{status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
 Object.assign(receipt.output,{effect_possible:false,cleanup_complete:true});
 receipt.trace.push({event:'input_port_menu_closed'});
 operation.lastReceipt={id:receipt.operation_id,operation_id:receipt.operation_id,action_key:receipt.action_key};
 operation.receipt={state:'completed',receipt};
 corrupt(receipt);
 const {channel}=surface();let calls=0;
 channel.reconcileInputPortOpening=async()=>{calls++;return {surface:'graph',port_guid:'port'};};
 await assert.rejects(release(operation,channel),/cleanup receipt identity changed/);
 assert.equal(calls,0);
});

for(const [key,value] of Object.entries({
 status:'NOT_APPLIED',verified:false,cleanup_complete:false,opening_operation_id:'apply:n8',
 direction:'output',port:1,native_index:1,port_guid:'foreign',surface:'wizard',phase:'verified',
 document_id:'foreign',workflow_id:'foreign',node_id:'foreign',
}))test('released input owner refuses a changed '+key,async()=>{
 const binding={document_id:'doc',workflow_ref:workflow,node};
 const expected={port:0,native_index:0,port_guid:'port',surface:'wizard'};
 const owner={status:'SUCCEEDED',verified:true,cleanup_complete:true,opening_operation_id:'apply:n7',
  direction:'input',...expected,surface:'graph',phase:'released',...node,[key]:value};
 const channel=createNodeProcedure({operation:{id:'apply',deadline:Date.now()+10000,action:{action_key:'node.apply',revision:'1'}},
  preparedNodeContext:binding,targetOrigin:'http://test',targetBuild:'7.4.2',record:async e=>e,execute:async()=>owner});
 await assert.rejects(channel.reconcileInputPortOpening({id:'apply:n7',operation_id:'apply:n7',action_key:'node.input_port.open.internal'},
  expected,{release:true}),/owner could not be reconciled/);
});

for(const fault of [
 'none','opened','already-closed','refused-before-click','refused-with-wizard','refused-with-effect','invalid-owner-delivered','closed-locked-graph',
 'foreign-owner','wrong-port','wrong-live-opening','wrong-success-port','wrong-ambiguous-port',
 'running','missing','foreign-receipt','wrong-receipt-owner','wrong-receipt-opening','wrong-receipt-status','incomplete-cleanup',
])test('Python release after an input opening stops: '+fault,async()=>{
 const id='apply:n7',action_key='node.input_port.open.internal';
 const port={direction:'input',port:0,native_index:0,port_guid:'port',opening_operation_id:id};
 const quiet=['already-closed','refused-before-click','refused-with-effect','closed-locked-graph'].includes(fault);
 const delivered=quiet||['invalid-owner-delivered','refused-with-wizard'].includes(fault);
 const closes=['none','opened'].includes(fault);
 const canRelease=closes||['already-closed','refused-before-click'].includes(fault);
 const receipt={status:'AMBIGUOUS',action_key,action_revision:'1',operation_id:fault==='foreign-receipt'?'other:n7':id,
  phase:'port_open',effect_possible:true,cleanup_complete:false,output:{verified:false,cleanup_complete:false},
  error:{code:'OUTPUT_PORT_OPEN_UNCONFIRMED',message:'Output port opening deadline'},
  trace:[{event:'input_port_reserved',port_guid:'port',native_index:0},{event:'input_port_open_issued',port_guid:'port'},
   {event:'input_port_open_returned'}]};
 if(['opened','already-closed','closed-locked-graph','invalid-owner-delivered','wrong-success-port','wrong-receipt-owner',
  'wrong-receipt-opening','wrong-receipt-status','incomplete-cleanup'].includes(fault)){
  Object.assign(receipt,{status:'SUCCEEDED',cleanup_complete:true,error:null,output:{verified:true,...node,...port}});
 }
 if(['refused-before-click','refused-with-wizard','refused-with-effect'].includes(fault))Object.assign(receipt,{status:'NOT_APPLIED',
  effect_possible:fault==='refused-with-effect',cleanup_complete:true,output:{verified:false,cleanup_complete:true},trace:[],
  error:{code:'OUTPUT_PORT_OPEN_UNCONFIRMED',message:'Port opening blocked'}});
 if(['wrong-receipt-owner','invalid-owner-delivered'].includes(fault))receipt.output.node_id='other-node';
 if(fault==='wrong-receipt-opening')receipt.output.opening_operation_id='apply:n8';
 if(fault==='wrong-receipt-status')receipt.status='FAILED';
 if(fault==='incomplete-cleanup')receipt.cleanup_complete=false;
 if(fault==='wrong-success-port')receipt.output.port_guid='other-port';
 if(fault==='wrong-ambiguous-port')receipt.trace[0].port_guid='other-port';
 const ui=surface({wizard:!quiet,foreign:fault==='foreign-owner',locked:fault==='closed-locked-graph'});
 const observe=ui.channel.observe;
 ui.channel.observe=async options=>{
  const s=await observe(options);
  if(s.wizard.status==='observed'){
   s.wizard.stage='input_mapping';
   s.prepared_node_context.input_port={...port,node_icon_class:'bg-vendor-icon-python',port_guid:fault==='wrong-port'?'other':'port',
    opening_operation_id:fault==='wrong-live-opening'?'apply:n8':id};
  }
  return s;
 };
 let rebinds=0,finalized=0;
 ui.channel.reconcileInputPortOpening=async(ref,expected,{release=false}={})=>{
  assert.equal(ref.operation_id,id);
  assert.deepEqual(expected,{surface:'wizard',port:0,native_index:0,
   port_guid:['wrong-success-port','wrong-ambiguous-port'].includes(fault)?'other-port':'port'});
  if(release){
   assert.deepEqual(ui.gestures,closes?[{verb:'click',ref:'ui-close'}]:[]);
   finalized++;
   return {verified:true,...port,surface:'graph',phase:'released'};
  }
  rebinds++;
  if(quiet)throw Error('Opened port wizard owner differs');
  return {verified:true,...port,surface:'wizard'};
 };
 const f=fixture({type:'programming.python',retainedWorkspace,execute:async code=>{
  if(checksDraft(code))return unchangedDraft;
  assert.ok(code.includes('"receipt_read":true'));assert.ok(code.includes('"receipt_id":"apply:n7"'));
  assert.ok(code.includes('"receipt_signature":"opening-signature"'));
  return {status:'SUCCEEDED',action_key:'operation.inspect',action_revision:'1',operation_id:'apply',phase:'observed',
   effect_possible:false,error:null,trace:[],output:['running','missing'].includes(fault)?{state:fault}:{state:'completed',receipt}};
 },release:()=>releasePendingNode({operation:f.context().operation,channel:ui.channel,readReceipt:f.context().readReceipt,
  deadline:Date.now()+10000})});
 f.drivers.mapPorts=async()=>{
  f.context().receiptOptions(id,action_key,'opening-signature');
  f.context().operation.transportUncertain=!delivered;
  if(delivered){
   f.context().operation.cleanupConfirmed=receipt.cleanup_complete===true;
   if(receipt.status!=='SUCCEEDED')throw new NodeProcedureStepError(receipt);
   throw Object.assign(Error('Read-only readiness stopped after input opening'),{receipt:{status:'AMBIGUOUS'}});
  }
  throw Error('MCP error -32001: Request timed out');
 };
 const r=request();r.target.type='programming.python';f.runtime.startNodeApply(r);
 const {outcome}=await f.runtime.waitNodeApply('apply',{timeoutMs:1000}),settled=fault==='refused-before-click';
 assert.equal(outcome.output.pending_phase,settled?null:'input_mapping');
 if(settled)assert.deepEqual([outcome.status,rebinds],['FAILED',0]);
 else  if(['running','missing','foreign-receipt','wrong-receipt-owner','wrong-receipt-opening','wrong-receipt-status','incomplete-cleanup'].includes(fault)){
  const inspected=await f.runtime.inspect({operationId:'apply'});
  assert.deepEqual(inspected.output.recovery_options,[]);
  await assert.rejects(f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-python'}),/Release proof unavailable/);
  assert.equal(rebinds,0);
 }else{
  if(fault==='none'){
   const inspected=await f.runtime.inspect({operationId:'apply'});
   assert.deepEqual(inspected.output.recovery_options,['abandon_operation']);
   assert.equal(rebinds,0);
  }
  const released=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-python'});
  assert.equal(released.status,canRelease?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(released));
  if(canRelease)assert.equal(released.output.original_outcome.cleanup_complete,true);
  if(['wrong-success-port','wrong-ambiguous-port'].includes(fault))assert.match(released.error.message,/opening port identity changed/);
  assert.equal(rebinds,delivered?0:1);
 }
 assert.equal(f.runtime.hasUnsettledWork(),!canRelease);
 assert.deepEqual(ui.gestures,closes?[{verb:'click',ref:'ui-close'}]:[]);
 assert.equal(finalized,closes||fault==='already-closed'?1:0);
});

for(const fault of [null,'foreign','transport','cleanup'])test('JSON configure refusal releases only its own settled draft: '+fault,async()=>{
 const ui=surface({wizard:true,jsonList:true,foreign:fault==='foreign'});
 const f=fixture({type:'trees.from_json',release:()=>releasePendingNode({operation:f.context().operation,channel:ui.channel,
  readReceipt:async()=>({state:'completed',receipt:{operation_id:'apply:picker',action_key:'ui.act',cleanup_complete:fault!=='cleanup'}}),deadline:Date.now()+10000})});
 f.handler.configure=async()=>{const op=f.context().operation;op.transportUncertain=fault==='transport';
  op.lastReceipt={id:'apply:picker',operation_id:'apply:picker',action_key:'ui.act'};
  throw Error('Node procedure readiness timeout: JSON column option; no mutation was authorized');};
 const r=request();r.target.type='trees.from_json';f.runtime.startNodeApply(r);
 const result=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 if(fault){assert.equal(result.outcome.output.pending_phase,'configure');assert.equal(f.runtime.hasUnsettledWork(),true);assert.deepEqual(ui.gestures,[]);return;}
 assert.equal(result.outcome.status,'FAILED');assert.equal(result.outcome.cleanup_complete,true);
 assert.equal(result.outcome.output.configuration.status,'discarded');assert.equal(result.outcome.output.pending_phase,null);
 assert.match(result.outcome.output.error.message,/JSON column option/);assert.equal(result.outcome.output.error.code,'NODE_APPLY_STOPPED');
 assert.deepEqual(ui.gestures,[{verb:'press',ref:'ui-option',key:'Escape'},{verb:'click',ref:'ui-close'}]);
 assert.equal(f.runtime.hasUnsettledWork(),false);f.runtime.assertPreparationAllowed();
 f.handler.configure=async()=>({verified:true,cleanup_complete:true,effect_possible:false});
 f.runtime.startNodeApply({...r,operation_id:'next',target:{kind:'existing',type:'trees.from_json',ref:node},finish:'done'});
 assert.equal((await f.runtime.waitNodeApply('next',{timeoutMs:1000})).outcome.status,'SUCCEEDED');
});

// The links of a discarded step stay. Only its target phase tells whether it drew any: one that was there takes no action.
for(const linked of [false,true])test('the reply of a discarded step tells whether it may have changed the links: '+linked,async()=>{
 const source={...node,node_id:'source'},edge={source:'source',output:0,target:'new',input:0};
 const graph={...graphOf(),nodes:[{ref:source,type:'imports.text',label:'Up',position:{x:80,y:280},inputs:[],outputs:[0]},
  {ref:node,type:'trees.from_json',label:'Source',position:{x:320,y:280},inputs:[0],outputs:[0]}],links:linked?[]:[edge]};
 const ui=surface({wizard:true,jsonList:true});
 const f=fixture({type:'trees.from_json',release:()=>releasePendingNode({operation:f.context().operation,channel:ui.channel,
  readReceipt:async()=>({state:'completed',receipt:{operation_id:'apply:picker',action_key:'ui.act',cleanup_complete:true}}),deadline:Date.now()+10000})});
 f.adapter.observe=async()=>structuredClone(graph);
 f.adapter.mutate=async e=>{assert.equal(e.kind,'connect');graph.links.push(edge);return {status:'SUCCEEDED',cleanup_complete:true};};
 f.handler.configure=async()=>{f.context().operation.lastReceipt={id:'apply:picker',operation_id:'apply:picker',action_key:'ui.act'};
  throw Error('Node procedure readiness timeout: JSON column option; no mutation was authorized');};
 const r={...request(),target:{kind:'existing',type:'trees.from_json',ref:node},inputs:[{source,output:0,input:0}]};f.runtime.startNodeApply(r);
 const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000}),reply=nodeResultReply(job,{userProfile:true}).structuredContent;
 assert.equal(reply.configuration?.status,'discarded',JSON.stringify(job));
 assert.deepEqual(reply.phases,[{phase:'target',effect_possible:linked}]);
 const checked=new AjvJsonSchemaValidator().getValidator(userResultSchema)(reply);
 assert.equal(checked.valid,true,checked.errorMessage);
});

for(const classified of [false,true])test('a completed REST configure failure releases its draft and admits the next node operation (automatic='+classified+')',async()=>{
 const ui=surface({wizard:true});
 const receipt={status:'AMBIGUOUS',action_key:'node.rest.configure.internal',action_revision:'1',operation_id:'apply:n1',
  phase:'configure',effect_possible:true,cleanup_complete:false,trace:[],
  output:{verified:false,cleanup_complete:false,effect_possible:true,error:'REST request: requested query bindings timed out',
   ...(classified?{failure:{code:'REST_CONFIGURE_STEP_TIMEOUT',step:'requested query bindings',control:'W;ParamLinks'}}:{})},
  error:{code:'REST_STEP_UNCONFIRMED',message:'REST request: operation deadline exceeded'}};
 const f=fixture({type:'integration.rest_request',execute:async code=>code.includes('"receipt_read":true')
  ?{status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',operation_id:'apply',phase:'observed',effect_possible:false,
    error:null,trace:[],output:{state:'completed',receipt}}
  :{status:'SUCCEEDED',output:{value:receipt}},
  release:()=>releasePendingNode({operation:f.context().operation,channel:ui.channel,
    readReceipt:f.context().readReceipt,deadline:Date.now()+10000})});
 f.handler.configure=(_parameters,_mode,ctx)=>runRestStep(f.context(),{...ctx,document_id:'doc',workflow_ref:workflow,node,
  deadline:Date.now()+10000},'configure',()=> 'async()=>({})',{},{});
 const r=request();r.target.type='integration.rest_request';
 f.runtime.startNodeApply(r);
 const stopped=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 if(classified){
  assert.equal(stopped.outcome.status,'FAILED',JSON.stringify(stopped));
  assert.equal(stopped.outcome.output.pending_phase,null);
  assert.equal(stopped.outcome.output.error.code,'REST_CONFIGURE_STEP_TIMEOUT');
  assert.equal(stopped.outcome.output.configuration.status,'discarded');
  assert.equal(stopped.outcome.cleanup_complete,true);assertJob(stopped);
 }else{
  assert.equal(stopped.outcome.output.pending_phase,'configure');assert.equal(stopped.outcome.cleanup_complete,false);
  assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
  const released=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-rest'});
  assert.equal(released.status,'SUCCEEDED',JSON.stringify(released));
  assert.equal(released.output.original_outcome.output.configuration.status,'discarded');
 }
 assert.deepEqual(ui.gestures,[{verb:'click',ref:'ui-close'}]);
 assert.equal(f.runtime.hasUnsettledWork(),false);f.runtime.assertPreparationAllowed();
 f.handler.configure=async()=>({verified:true,cleanup_complete:true,effect_possible:false});
 f.runtime.startNodeApply({...r,operation_id:'next',target:{kind:'existing',type:'integration.rest_request',ref:node},finish:'done'});
 assert.equal((await f.runtime.waitNodeApply('next',{timeoutMs:1000})).outcome.status,'SUCCEEDED');
 assert.equal(f.events.filter(e=>e.phase==='node_step_prepared'&&e.action.verb==='rest_configure').length,1);
});

test('a completed Export Next refusal automatically releases its own draft and admits another node',async()=>{
 const ui=surface({wizard:true});
 const receipt={status:'AMBIGUOUS',action_key:'node.export.next',action_revision:'1',operation_id:'apply:export-next',
  phase:'export_next',effect_possible:true,cleanup_complete:false,trace:[],output:{},error:{code:'EXPORT_NEXT_UNCONFIRMED',message:'EXPORT_NEXT_UNCONFIRMED'}};
 const f=fixture({type:'exports.text',execute:async code=>code.includes('"receipt_read":true')
  ?{status:'SUCCEEDED',action_key:'operation.receipt',action_revision:'1',operation_id:'apply',phase:'observed',effect_possible:false,error:null,trace:[],output:{state:'completed',receipt}}
  :{status:'SUCCEEDED',output:{value:receipt}},
  release:()=>releasePendingNode({operation:f.context().operation,channel:ui.channel,readReceipt:f.context().readReceipt,deadline:Date.now()+10000})});
 f.handler.configure=async(_p,_m,ctx)=>{
  await runExportNext({operation_id:'apply:export-next',deadline:Date.now()+10000},ctx,f.context());
  throw Error('Export Next or overwrite decision uncertain');
 };
 const r=request();r.target.type='exports.text';f.runtime.startNodeApply(r);
 const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(job.outcome.status,'FAILED',JSON.stringify(job));assert.equal(job.outcome.output.pending_phase,null);
 assert.equal(job.outcome.output.configuration.status,'unknown');assert.equal(job.outcome.output.execution.status,'unknown');
 assert.equal(job.outcome.output.next_step.tool,'dock_action_run');assert.equal(job.outcome.output.package_saved,false);
 assert.deepEqual(ui.gestures,[{verb:'click',ref:'ui-close'}]);assert.equal(f.runtime.hasUnsettledWork(),false);f.runtime.assertPreparationAllowed();
 f.handler.configure=async()=>({verified:true,cleanup_complete:true,effect_possible:false});
 f.runtime.startNodeApply({...r,operation_id:'next',target:{kind:'existing',type:'exports.text',ref:node},finish:'done'});
 assert.equal((await f.runtime.waitNodeApply('next',{timeoutMs:1000})).outcome.status,'SUCCEEDED');
 assert.equal(f.events.filter(e=>e.phase==='text_export_next_prepared').length,1);
});

test('a stopped finish is released once and unblocks preparation, saving and new node work',async()=>{
 const f=await stoppedFinishWithRelease();
 const advice=(await f.runtime.inspect({operationId:'apply'})).output;
 assert.deepEqual(advice.recovery_options,['abandon_operation']);
 assert.deepEqual(advice.next_steps[0].arguments,{operation_id:'apply',strategy:'abandon_operation'});
 assert.deepEqual(advice.next_steps[0].required_fields,['recovery_operation_id']);
 assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
 const blocked=await f.runtime.run('package.save_checkpoint',{path:'/user/abc.lgp',conflict_policy:'replace'},{operationId:'save-0'});
 assert.equal(blocked.operation_id,'apply');assert.equal(blocked.status,'AMBIGUOUS');
 const released=await f.recover('release-1');
 assert.equal(released.status,'SUCCEEDED');assert.equal(released.output.resolution,'released_after_proof');assert.equal(released.output.goal_verified,false);
 const outcome=released.output.original_outcome.output;
 assert.equal(outcome.status,'FAILED');assert.equal(outcome.checkpoint_kind,'local_node_released');assert.equal(outcome.released_phase,'finish');
 assert.equal(outcome.cleanup_complete,true);assert.equal(outcome.pending_phase,null);assert.deepEqual(outcome.node,node);
 assert.deepEqual(outcome.execution,{status:'unknown',execution_id:null});assert.deepEqual(outcome.configuration,{status:'unknown'});
 assert.equal(outcome.next_step.tool,'dock_node_apply');assert.match(outcome.next_step.instruction,/NEW operation_id[\s\S]*"kind":"existing"/);
 assert.equal(f.calls.filter(c=>c==='finish').length,1);assert.deepEqual(f.calls.filter(c=>c.startsWith('release:')),['release:finish']);
 assert.ok(f.events.some(e=>e.phase==='node_operation_released'&&e.receipt.phase==='finish'&&e.result.checkpoint_kind==='local_node_released'));
 const job=f.runtime.nodeApplyStatus('apply');assertJob(job);assert.equal(job.outcome.status,'FAILED');assert.equal(job.outcome.phase,'node_released');
 assert.equal(f.runtime.hasUnsettledWork(),false);f.runtime.assertPreparationAllowed();
 assert.equal((await f.runtime.inspect({operationId:'apply'})).output.state,'resolved');
 assert.deepEqual(await f.recover('release-1'),released);
 assert.throws(()=>f.runtime.startNodeApply({operation_id:'apply'},{resume:true}),/released/);
 // Before release a save only redelivers the stopped node outcome; afterwards it is admitted as its own operation.
 const saved=await f.runtime.run('package.save_checkpoint',{path:'/user/abc.lgp',conflict_policy:'replace'},{operationId:'save-1'}).catch(error=>error);
 assert.equal(saved.operation_id,'save-1',String(saved.message??''));
 f.runtime.startNodeApply({...request(),operation_id:'next',target:{kind:'existing',type:'imports.text',ref:node},finish:'done'});
 assert.equal((await f.runtime.waitNodeApply('next',{timeoutMs:1000})).outcome.status,'SUCCEEDED');
});
test('a refused release names the user action and keeps the original operation pending',async()=>{
 const f=fixture({release:()=>{throw new NodeReleaseBlocked('A Loginom wizard of another node is open','Ask the user to close it with Cancel.');}});
 await stop(f,'finish');
 const refused=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-1'});
 assert.equal(refused.status,'AMBIGUOUS');assert.equal(refused.phase,'release_refused');assert.equal(refused.error.code,'NODE_RELEASE_REFUSED');
 assert.equal(refused.output.user_action,'Ask the user to close it with Cancel.');assert.equal(refused.output.original_operation_pending,true);
 assert.deepEqual(await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-1'}),refused);
 assert.equal((await f.runtime.inspect({operationId:'apply'})).output.state,'pending');
 assert.equal(f.runtime.hasUnsettledWork(),true);assert.throws(()=>f.runtime.assertPreparationAllowed(),/uncertain/);
 assert.ok(!f.events.some(e=>e.phase==='node_operation_released'));
});
test('only abandon_operation may release a stopped node operation',async()=>{
 const f=fixture({release:proved()});await stop(f,'finish');
 await assert.rejects(f.runtime.recover('apply',{strategy:'restore_control',recoveryOperationId:'repair'}),/Only abandon_operation can release a stopped node operation; every other strategy is refused/);
 assert.ok(!f.calls.some(c=>c.startsWith('release:')));
});
test('a released stopped read keeps its completed execution and applied configuration',async()=>{
 const f=fixture({release:proved({read_view_restored:true})});await stop(f,'read');
 const released=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-read'});
 const outcome=released.output.original_outcome.output;
 assert.equal(outcome.released_phase,'read');assert.deepEqual(outcome.execution,{status:'completed',execution_id:'exec'});
 assert.equal(outcome.configuration.status,'applied');assert.match(outcome.warnings.join(' '),/Table view/);
 assert.equal(f.calls.filter(c=>c==='execute').length,1);assertJob(f.runtime.nodeApplyStatus('apply'));
});
test('a released configure that cancelled its own draft reports discarded settings',async()=>{
 const f=fixture({release:proved({wizard_closed:true})});
 f.handler.configure=async()=>{f.calls.push('configure');throw Object.assign(Error('UI_EPOCH_CHANGED'),{receipt:{status:'AMBIGUOUS'}});};
 f.runtime.startNodeApply(request());await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 const outcome=(await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-c'})).output.original_outcome.output;
 assert.equal(outcome.released_phase,'configure');assert.deepEqual(outcome.configuration,{status:'discarded'});
 assert.deepEqual(outcome.execution,{status:'not_requested',execution_id:null});assert.match(outcome.warnings[0],/draft/);
});

test('Calculator configure scan refusal retains recovery when its Close control is unavailable',async()=>{
 let closeAvailable=false,open=true;const gestures=[];
 const state=()=>({prepared_node_context:{...node,verified:true,surface:open?'wizard':'graph',locked:false},
  wizard:open?{status:'observed',stage:'calculator',root_ref:'wizard',root_tid:'W',owner_context:{status:'observed'}}:{status:'absent'},
  ui:{elements:closeAvailable?[{tid:'W;btnClose',ref:'close',allowed_actions:['click']}]:[],dialogs:[],masks:[]}});
 const channel={observe:async({ready})=>{const s=state();assert.ok(ready(s));return s;},
  perform:async({ready,resolve,initialObservation})=>{assert.ok(ready(initialObservation));gestures.push(resolve(initialObservation));open=false;}};
 const f=fixture({type:'transform.calculator',release:async()=>releasePendingNode({
  operation:{deadline:Date.now()+10000,nodeApply:{pending:{phase:'configure'},node,request:{target:{type:'transform.calculator'}}},
   nodeTargetAdapter:{observe:async()=>graphOf()}},channel})});
 f.handler.modes=['expression'];
 f.drivers.mapPorts=async()=>({verified:true,cleanup_complete:true,effect_possible:false,definition:{total_columns:272}});
 f.handler.configure=async()=>{throw Error('Workspace scan budget exceeded; UI_SCAN_LIMIT');};
 f.runtime.startNodeApply({...request(),target:{...request().target,type:'transform.calculator'},mode:'expression',
  read:{ports:[0],sample_rows:1,require_exact_numbers:true}});
 const stopped=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(stopped.outcome.output.pending_phase,'configure');
 assert.match(stopped.outcome.error.message,/receives 272 fields.*transform\.reform_columns/);
 assert.deepEqual(stopped.outcome.output.output,{status:'not_refreshed',evidence_ref:null,ports:[]});
 const refused=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'missing-close'});
 assert.equal(refused.error.code,'NODE_RELEASE_REFUSED');
 assert.match(refused.error.message,/wizard Close control is unavailable or ambiguous/);
 assert.equal(f.runtime.nodeApplyStatus('apply').outcome.cleanup_complete,false);
 assert.deepEqual(gestures,[]);
 closeAvailable=true;
 const released=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'available-close'});
 assert.equal(released.status,'SUCCEEDED');
 assert.equal(released.output.original_outcome.output.configuration.status,'discarded');
 assert.deepEqual(released.output.original_outcome.output.execution,{status:'not_requested',execution_id:null});
 assert.deepEqual(gestures,[{verb:'click',ref:'close'}]);
});

test('dock_node_read accepts only a release stopped at read as its source',async()=>{
 const phases=['finish','output_mapping'].map(phase=>({phase,receipt_id:'apply:'+phase,status:'verified',effect_possible:true}));
 const readback={scope:'observed_before_verified_finish',values_are:'observed_ui_values',node,receipt_ids:['apply:finish','apply:output_mapping'],
  output_mapping:{port:0,fields:[{index:0,name:'Id',label:'Id',type:'integer',data_kind:'Непрерывный',source_name:'Id'}]}};
 const source=released_phase=>({parameters:request(),outcome:{status:'FAILED',cleanup_complete:true,output:{status:'FAILED',cleanup_complete:true,
  checkpoint_kind:'local_node_released',released_phase,node,phases,execution:{status:'completed',execution_id:'exec'},
  output:{status:'not_refreshed',evidence_ref:null,ports:[]},configuration:{status:'applied',readback}}}});
 const read=buildNodeReadRequest({operation_id:'reread',source_operation_id:'apply'},source('read'));
 assert.deepEqual(read.target,{kind:'existing',type:'imports.text',ref:node});assert.deepEqual(read.read.ports,[0]);
 assert.throws(()=>buildNodeReadRequest({operation_id:'reread',source_operation_id:'apply'},source('finish')),/completed local table node/);
 // Releasing that reread itself points back to the original source, not to the reread.
 const handlers=new Map([['imports.text',{revision:'1',modes:['delimited'],validate:()=>{},configure:async()=>({})}]]);
 const operation={id:'reread',nodeApply:{signature:'sig',request:read,node,phases:[],pending:{phase:'finish',receipt_id:'reread:finish'},
  execution:{status:'not_requested',execution_id:null},output:{status:'not_refreshed',evidence_ref:null,ports:[]}}};
 const events=[];
 const result=await releaseNodeApply({operation,handlers,record:async e=>{events.push(e);return e;},
  drivers:{releasePending:proved()}});
 assert.deepEqual(result.configuration,{status:'not_requested'});assert.deepEqual(result.execution,{status:'not_requested',execution_id:null});
 assert.equal(result.next_step.tool,'dock_node_read');assert.match(result.next_step.instruction,/source_operation_id:"apply"/);
 assert.equal(operation.nodeApply.pending,null);assert.equal(events[0].phase,'node_operation_released');
});

const refusedBeforeGesture={status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,trace:[{event:'ui_observation_started'}],error:{code:'UI_EPOCH_CHANGED'}};
const succeeded={status:'SUCCEEDED',effect_possible:true,cleanup_complete:true,trace:[{event:'ui_preconditions_verified'},{event:'ui_gesture_applied'}]};
const steps=verbs=>verbs.map((verb,i)=>({step:i+1,internal_operation_id:'apply:n'+(i+1),signature:'sig'+(i+1),verb}));
const receiptsBy=map=>async ref=>map[ref.id]==='pending'?{state:'pending'}:{state:'completed',receipt:{operation_id:ref.id,action_key:'ui.act',...map[ref.id]}};

test('finish resume proof accepts selection plus launch refusals before any gesture',async()=>{
 const proof=await proveFinishLaunchRefused({steps:steps(['click','execute_graph_node','execute_graph_node']),
  readReceipt:receiptsBy({'apply:n1':succeeded,'apply:n2':refusedBeforeGesture,'apply:n3':refusedBeforeGesture})});
 assert.equal(proof.launch_effect,false);assert.deepEqual(proof.receipts.map(r=>r.refused_before_gesture),[false,true,true]);
 assert.equal((await proveFinishLaunchRefused({steps:[],readReceipt:async()=>assert.fail('no receipt to read')})).verified,true);
});
for(const [name,verbs,map] of [
 ['an applied launch',['execute_graph_node'],{'apply:n1':succeeded}],
 ['an applied deactivation',['deactivate_graph_node','execute_graph_node'],{'apply:n1':succeeded,'apply:n2':refusedBeforeGesture}],
 ['a launch refused after its preconditions',['execute_graph_node'],{'apply:n1':{...refusedBeforeGesture,trace:[{event:'ui_preconditions_verified'}]}}],
 ['an unsettled selection',['click','execute_graph_node'],{'apply:n1':'pending','apply:n2':refusedBeforeGesture}],
 ['a selection without cleanup',['click'],{'apply:n1':{...succeeded,cleanup_complete:false}}],
])test('finish resume proof refuses '+name,async()=>{
 await assert.rejects(proveFinishLaunchRefused({steps:steps(verbs),readReceipt:receiptsBy(map)}),/settled receipt|may have taken effect/);
});

test('a stopped finish resumes under its original boundary after a no-effect launch proof',async()=>{
 const f=fixture({release:proved()});let verified=0;
 f.drivers.verifyPendingFinish=async state=>{verified++;assert.equal(state.pending.phase,'finish');return {verified:true,launch_effect:false,receipts:[]};};
 await stop(f,'finish');
 const pendingBoundary=structuredClone((await f.runtime.inspect({operationId:'apply'})).output.outcome.output.pending_phase);
 const advice=(await f.runtime.inspect({operationId:'apply'})).output;
 assert.equal(pendingBoundary,'finish');assert.deepEqual(advice.recovery_options,['resume','abandon_operation']);
 assert.deepEqual(advice.next_steps.map(s=>s.tool),['dock_node_resume','dock_operation_recover']);
 f.runtime.startNodeApply({operation_id:'apply'},{resume:true});
 const resumed=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(resumed.outcome.status,'SUCCEEDED',JSON.stringify(resumed.outcome?.error??resumed.error));assert.equal(verified,1);
 assert.deepEqual(f.calls.filter(c=>['configure','finish','execute'].includes(c)),['configure','finish','finish','execute']);
 assert.ok(f.events.some(e=>e.phase==='node_finish_recovery_checked'&&e.recovery.launch_effect===false));
 assert.equal(f.events.filter(e=>e.phase==='node_phase_prepared'&&e.receipt.phase==='finish').length,1);
 assert.ok(!f.calls.some(c=>c.startsWith('release:')));f.runtime.assertPreparationAllowed();
});
test('a refused finish proof keeps the operation and leaves only release',async()=>{
 const f=fixture({release:proved()});
 f.drivers.verifyPendingFinish=async()=>{throw Error('A finish launch or deactivation may have taken effect; release the operation instead');};
 await stop(f,'finish');
 f.runtime.startNodeApply({operation_id:'apply'},{resume:true});
 const rejected=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(rejected.outcome.status,'AMBIGUOUS');assert.equal(rejected.outcome.output.pending_phase,'finish');
 assert.match(rejected.outcome.error.message,/may have taken effect/);
 assert.deepEqual((await f.runtime.inspect({operationId:'apply'})).output.recovery_options,['abandon_operation']);
 assert.throws(()=>f.runtime.startNodeApply({operation_id:'apply'},{resume:true}),/Resume requires/);
 assert.equal(f.calls.filter(c=>c==='finish').length,1);
 const released=await f.runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:'release-1'});
 assert.equal(released.status,'SUCCEEDED');
});

// #281 reached final readback with no pending phase and could not release.
// The retained input must instead stop before input Done, using normal release.
test('Sorting with the retained unbound OrderPosition stops in input_mapping and releases its own draft at once',async()=>{
 const ui=surface({wizard:true}),op={...stopped(),id:'sort-retained'};delete op.nodeApply;
 const native={source_fields:[{record_id:'s',name:'Debt',type:'real'}],
  target_fields:[{name:'OrderPosition',type:'integer',source:null},{name:'Debt',type:'real',source:{record_id:'s',name:'Debt',type:'real'}}]};
 const handlers=new Map([['transform.sorting',{revision:'1',modes:['keys'],validate:validateSortingParameters,configure(){assert.fail('Sorting must not configure');},
  configurationReadback(){assert.fail('Unbound input must never reach final readback');}}]]);
 const calls=[],verified=async()=>({verified:true,cleanup_complete:true,effect_possible:false});
 const drivers={verifySource:verified,prepareTarget:async()=>({...await verified(),node}),
  async mapPorts(){calls.push('input_mapping');validateSortingInputParameters({}, {fields:null},native);assert.fail('Invalid input must not be committed');},
  async openWizard(){assert.fail('Sorting configuration must not open');},
  finish:verified,waitExecution:verified,readOutput:verified,
  releasePending:()=>releasePendingNode({operation:op,channel:ui.channel,readReceipt:async()=>op.receipt})};
 const request={operation_id:op.id,contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,
  target:{kind:'existing',type:'transform.sorting',ref:node},inputs:[],mode:'keys',parameters:{},mappings:[],finish:'execute',
  read:{ports:[0],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const record=async e=>structuredClone(e);
 const released=await applyNode({request,operation:op,handlers,drivers,record});
 assert.equal(released.status,'FAILED');assert.match(released.error.message,/Sorting input source is missing or changed: OrderPosition/);
 assert.deepEqual(calls,['input_mapping']);assert.ok(!op.nodeApply.phases.some(p=>['configure','finish','read'].includes(p.phase)));
 assert.equal(released.released_phase,'input_mapping');assert.equal(released.pending_phase,null);
 assert.equal(released.cleanup_complete,true);assert.equal(released.execution.status,'not_requested');
 assert.equal(released.configuration.status,'discarded');assert.deepEqual(ui.gestures,[{verb:'click',ref:'ui-close'}]);
 assert.equal(op.nodeApply.pending,null);assert.deepEqual(calls,['input_mapping']);
});

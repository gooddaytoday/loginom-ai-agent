import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {createTabularTransformNodeSupport} from '../lib/calculator-node.mjs';
import {neuralNetRegType,requireNeuralNetReg,validateNeuralNetRegParameters} from '../lib/neural-net-reg-parameters.mjs';
import {applyNode} from '../lib/node-apply.mjs';
import {dispatchNodeApi,neuralNetRegParametersSchema,nodeApiTools} from '../lib/node-api.mjs';
import {createNodeExecutionProcedure,trainConfiguredNode} from '../lib/node-execution-procedure.mjs';
import {NODE_RELEASE_BUDGET_MS,releasePendingNode} from '../lib/node-pending-release.mjs';
import {createRedactor} from '../lib/redact.mjs';
const node={document_id:'doc',workflow_id:'flow',node_id:'node'};
const button='MF;cntMain;tlbMainToolbar;btnProgress',grid='ConsoleForm;ProgressForm;trpProgress;grd;tbl';

// LAB-713 main-execution-events.jsonl:323-330: completed/loaded root,
// visible process cell, no expander or child yet. At :358 both are present.
for(const fault of [undefined,'root','record','node'])test('empty import waits for its own group children: '+fault,async()=>{
 let opened=false,menu=false,launched=false,children=false,selected=false,shown=false;
 const actions=[],el=(tid,allowed_actions=['click'])=>({tid,ref:tid,signature:{tid},allowed_actions});
 const state=()=>({prepared_node_context:{...node,verified:true,surface:'graph'},wizard:{status:'absent'},navigation_context:{status:'observed'},
  node_outputs:{verified:true,node_selected:shown},
  node_processes:{verified:true,inventory_complete:true,show_completed:true,root_id:children&&fault==='root'?'foreign':'root',
   node_context:{...node,verified:true,node_id:children&&fault==='node'?'foreign':node.node_id},processes:launched?[
    {process_id:'1',record_id:children&&fault==='record'?'foreign':'group',parent_id:null,state:'completed',error:false,
     rendered:true,process_tid:'group-row',children_loaded:true,expanded:children?true:null,expander_tid:children?'group-expander':null},
    ...(children?[{process_id:'1.1',record_id:'child',parent_id:'1',state:'completed',error:false,rendered:true,selected,process_tid:'child-row'}]:[])]:[]},
  ui:{elements:[el(button),...(opened?[el(grid,['right_click']),el('ConsoleForm;btnClose'),el('group-row'),...(children?[el('child-row',['right_click'])]:[])]:[]),
   ...(menu?[el('mnContextMenu;mniShowCompletedProcesses',['click','press']),el('mnContextMenu;mniShowNodeToProcess',['show_process_node'])]:[])]}});
 const channel={observe:async o=>{
  if(o.condition==='execution group expansion available'){
   assert.equal(o.ready(state()),false);children=true;
  }
  const s=state();assert.ok(o.ready(s),o.condition);return structuredClone(s);
 },perform:async o=>{
  const s=state();assert.ok(o.ready(s));o.identity(s);const a=o.resolve(s);actions.push(a);
  if(a.ref===button)opened=true;if(a.ref==='ConsoleForm;btnClose')opened=false;
  if(a.verb==='right_click'){menu=true;if(a.ref==='child-row')selected=true;}
  if(a.verb==='press')menu=false;if(a.verb==='show_process_node'){shown=true;menu=false;}
  return {status:'SUCCEEDED'};
 }};
 const driver=createNodeExecutionProcedure(channel,node);await driver.prepare();launched=true;await driver.identify();actions.length=0;
 if(fault)await assert.rejects(driver.waitCompleted());
 else assert.equal((await driver.waitCompleted()).owner_verified,true);
 assert.equal(actions.some(a=>a.ref==='group-expander'||a.verb==='execute_graph_node'),false);
 if(fault)assert.equal(actions.length,0);
});

test('confirmed launch polls past baseline groups before identifying the new group',async()=>{
 // LAB-713 :354-370 scopes reads to ConsoleForm; the toolbar is only
 // observed after Close. The subsequent graph/output read omits it again.
 let opened=true,menu=false,launched=false,captured=false,identifySamples=0;
 const baselineGroups=['7','8'].map(process_id=>({process_id,record_id:'old-'+process_id,parent_id:null,state:'completed',error:false}));
 const el=(tid,allowed_actions=['click'])=>({tid,ref:tid,signature:{tid},allowed_actions});
 const state=()=>({prepared_node_context:{...node,verified:true,surface:'graph'},
  node_processes:{verified:true,inventory_complete:true,show_completed:true,root_id:'root',node_context:{...node,verified:true},processes:[...baselineGroups,
   ...(identifySamples>=3?[{process_id:'9',record_id:'group',parent_id:null,state:'completed',error:false}]:[])]},
  ui:{elements:opened?[el(grid,['right_click']),el('ConsoleForm;btnClose'),...(menu?[el('mnContextMenu;mniShowCompletedProcesses',['click','press'])]:[])]:[el(button)]}});
 const channel={get launchConfirmed(){return launched;},observe:async o=>{
  if(!opened&&!launched&&o.readProcessControls)captured=true;
  if(o.pollExecution){
   while(identifySamples<3){
    identifySamples++;
    const s=state();
    if(o.ready(s))return s;
   }
  }
  const s=state();assert.ok(o.ready(s),o.condition);return s;
 },perform:async o=>{
  const s=state();assert.ok(o.ready(s));const a=o.resolve(s);
  if(a.ref===button){assert.equal(captured,true);assert.deepEqual(o.settleProcessConsole,{ref:button,signature:{tid:button}});opened=true;}
  if(a.verb==='right_click')menu=true;if(a.verb==='press')menu=false;if(a.ref==='ConsoleForm;btnClose')opened=false;
  return {status:'SUCCEEDED'};
 }};
 const driver=createNodeExecutionProcedure(channel,node);
 const baseline=await driver.prepare();
 assert.deepEqual(baseline.roots.map(p=>p.process_id),['7','8']);
 launched=true;
 assert.equal((await driver.identify()).group_id,'9');
 assert.equal(identifySamples,3);
});
async function fixture({hide=true,replace=false,lost=false,failure=false,closeFault=false,failedChild=false,
 training=false,trainUnknown=false,verifyFailedChild=false,ownerNode='node',childState='failed',showMismatch=false,changedError=false,replaceAtMenu=false,deadlineFault=false,cachedGroup=false,groupFault,repaintGroup=false,paintFault,
 failureMessage='Missing own CSV',unsettled=false}={}){
 let opened=true,launched=false,selected=false,menu=false,shown=false,trainMenu=false,groupVisible=!cachedGroup,groupExpanded=!cachedGroup;
 let painted=!repaintGroup;
 const observations=[],actions=[],el=(tid,allowed_actions=['click'])=>({tid,ref:tid,allowed_actions});
 const state=()=>({prepared_node_context:{...node,...(showMismatch&&shown?{node_id:'foreign'}:{}),verified:true,surface:'graph',locked:false,tid:'graph-node'},wizard:{status:'absent'},navigation_context:{status:'observed'},
  node_outputs:{verified:true,node_selected:shown||training},
  node_processes:{verified:opened,inventory_complete:true,show_completed:true,root_id:groupVisible&&groupFault==='root'||painted&&paintFault==='root'?'foreign':'root',node_context:{...node,verified:true,surface:'graph',...(painted&&paintFault==='node'?{node_id:'foreign'}:{})},processes:launched?[
   {process_id:'1',record_id:groupVisible&&groupFault==='record'||painted&&paintFault==='record'?'foreign':'group',parent_id:null,state:failure?'pending_or_failed':'completed',error:failure,children_loaded:true,expanded:groupVisible?groupExpanded:null,rendered:painted,process_tid:'group-row',expander_tid:groupVisible?'group-expander':null,...(failure?{error_details:failureMessage,progress_state:{verified:true,state:'failed',terminal:!unsettled,can_cancel:false,source:'native_progress_record'}}:{})},
   {process_id:'1.1',record_id:replace&&shown||replaceAtMenu&&menu&&selected?'replaced':'child',parent_id:'1',state:'completed',error:false,rendered:true,selected,process_tid:'child-row',
    ...(failedChild?{state:'pending_or_failed',error:true,error_details:changedError&&shown?'Changed child error':'Own JS sentinel error',
      progress_state:{verified:true,state:childState,terminal:true,can_cancel:false,source:'native_progress_record'},
      owner:{verified:true,node_id:ownerNode,source:'native_process_model_identity'}}:{})}]:[]},
  ui:{dialogs:[],masks:[],elements:[el(button),{...el('graph-node',training?['right_click','execute_graph_node']:['right_click']),graph_node:{part:'body'},graph_execution:{node_id:node.node_id}},{...el('graph-node;Label;Label',['right_click']),graph_node:{part:'label'}},...(trainMenu?[{...el('mn;mniTrain'),label:'Обучить узел'}]:[]),...(opened?[el(grid,['right_click']),el('ConsoleForm;btnClose'),...(!cachedGroup||groupVisible?[el('child-row',['right_click'])]:[]),...(repaintGroup?[el('group-row'),el('group-expander')]:[]),...(cachedGroup?[{...el('ConsoleForm;ProgressForm;trpProgress;treepanel;tree',['scroll']),process_grid:{grid_id:'tree'},scroll:{ref:'ConsoleForm;ProgressForm;trpProgress;treepanel;tree',top:groupVisible?96:0,max_top:96}},...(groupVisible?[el('group-row'),el('group-expander')]:[])]:[])]:[]),
   ...(menu?[el('mnContextMenu;mniShowCompletedProcesses',['click','press']),el('mnContextMenu;mniShowNodeToProcess',['show_process_node'])]:[])]}});
 const channel={observe:async o=>{observations.push(o);if(deadlineFault&&o.condition==='new process selects the prepared graph node')throw Error('Original deadline expired');
  if(o.condition==='execution group rendering settled'){
   assert.equal(o.readProcesses,true);assert.equal(o.ready(state()),false);
   if(paintFault==='deadline')throw Error('Original deadline expired');
   painted=true;
  }
  const s=state();assert.ok(o.ready(s),o.condition);return structuredClone(s);},perform:async o=>{
  const s=state();assert.ok(o.ready(s));o.identity(s);const a=o.resolve(s);actions.push(a);
  if(a.verb==='scroll'){if(groupFault==='unknown')throw Error('Unknown scroll reply');groupVisible=true;}
  if(a.ref==='group-expander')groupExpanded=true;
  if(a.ref==='graph-node')trainMenu=true;
  if(a.ref==='mn;mniTrain'){trainMenu=false;launched=true;if(trainUnknown)throw Error('Unknown training reply');}
  if(a.verb==='right_click'){menu=true;if(a.ref==='child-row')selected=true;}
  if(a.verb==='press')menu=false;
  if(a.verb==='show_process_node'){shown=true;opened=!hide;menu=false;if(lost)throw Error('lost Show reply');}
  if(a.ref===button)opened=true;
  if(a.ref==='ConsoleForm;btnClose'){opened=false;if(launched&&closeFault)throw Error('Lost cleanup reply');}
  return {status:'SUCCEEDED'};
 }};
 if(training)return {actions,channel,run:()=>trainConfiguredNode(channel,node)};
 const driver=createNodeExecutionProcedure(channel,node,{verifyFailedChild});await driver.prepare();launched=true;await driver.identify();actions.length=0;
 return {driver,actions,observations};
}
for(const hide of [false,true])test('completion verifies the same process after Show Node, hidden console: '+hide,async()=>{
 const f=await fixture({hide}),r=await f.driver.waitCompleted();assert.equal(r.execution_id,'doc:root:1');assert.equal(r.owner_verified,true);
 assert.equal(f.actions.filter(a=>a.ref===button).length,hide?1:0);
 assert.equal(f.actions.filter(a=>a.verb==='show_process_node').length,1);
 assert.equal(f.actions.some(a=>a.verb==='execute_graph_node'),false);
});

test('an expanded loaded group reuses the terminal observation before Show Node',async()=>{
 const f=await fixture();
 assert.equal((await f.driver.waitCompleted()).owner_verified,true);
 assert.ok(f.observations.some(o=>o.condition==='one new node execution group'&&o.pollExecution===true));
 assert.ok(f.observations.some(o=>o.condition==='new node execution completed'&&o.pollExecution===true));
 assert.ok(!f.observations.some(o=>o.condition==='execution child processes loaded'));
 assert.equal(f.actions.filter(a=>a.verb==='show_process_node').length,1);
});
test('reopening cannot accept a replaced execution child',async()=>{
 const f=await fixture({replace:true});await assert.rejects(f.driver.waitCompleted(),/selected requested node process/);
 assert.equal(f.actions.filter(a=>a.ref===button).length,1);
});
test('unknown Show result never triggers another gesture',async()=>{
 const f=await fixture({lost:true});await assert.rejects(f.driver.waitCompleted(),/lost Show reply/);
 assert.deepEqual(f.actions.map(a=>a.verb),['right_click','show_process_node']);
});

test('long completed history refreshes before baseline and retains every server process',async()=>{
 let opened=true,checked=true,menu=false,generation=0;
 const old=Array.from({length:30},(_,i)=>({process_id:String(i+1),parent_id:null,caption:'Activation',state:'completed',error:false}));
 const actions=[],el=(tid,allowed_actions=['click'])=>({tid,ref:tid,allowed_actions});
 const state=()=>({prepared_node_context:{...node,verified:true},node_processes:{verified:true,inventory_complete:true,show_completed:checked,root_id:'root-'+generation,node_context:{...node,verified:true},processes:checked?old.map((p,i)=>({...p,record_id:generation+':'+i})):[]},ui:{elements:[el(button),...(opened?[el(grid,['right_click']),el('ConsoleForm;btnClose')]:[]),...(menu?[el('mnContextMenu;mniShowCompletedProcesses',['click','press'])]:[])]}});
 const channel={observe:async o=>{const s=state();assert.ok(o.ready(s),o.condition);return structuredClone(s);},perform:async o=>{const s=state();assert.ok(o.ready(s));const a=o.resolve(s);actions.push(a);if(a.verb==='right_click')menu=true;if(a.ref==='mnContextMenu;mniShowCompletedProcesses'){assert.equal(a.verb,'click');checked=!checked;menu=false;generation++;}if(a.ref==='ConsoleForm;btnClose')opened=false;}};
 const driver=createNodeExecutionProcedure(channel,node),baseline=await driver.prepare();
 assert.equal(baseline.root_id,'root-2');assert.equal(baseline.roots.length,30);
 assert.ok(baseline.roots.every(p=>p.record_id.startsWith('2:')));
 assert.equal(actions.filter(a=>a.ref==='mnContextMenu;mniShowCompletedProcesses').length,2);
 assert.equal(actions.some(a=>a.verb==='execute_graph_node'),false);
});

for(const closeFault of [false,true])test('failed group cleans only its console and preserves uncertain cleanup: '+closeFault,async()=>{
 const f=await fixture({failure:true,closeFault});
 if(closeFault)await assert.rejects(f.driver.waitCompleted(),/Lost cleanup reply/);
 else {const r=await f.driver.waitCompleted();assert.equal(r.status,'failed');assert.equal(r.cleanup_complete,true);assert.equal(r.error.message,'Missing own CSV');assert.equal(r.owner_verified,undefined);}
 assert.deepEqual(f.actions.map(a=>a.ref),['ConsoleForm;btnClose']);
});

for(const hide of [false,true])test('opt-in failed child uses one Show Node and preserves console cleanup, hidden: '+hide,async()=>{
 const f=await fixture({failure:true,failedChild:true,verifyFailedChild:true,hide}),r=await f.driver.waitCompleted();
 assert.equal(r.status,'failed');assert.equal(r.owner_verified,true);assert.equal(r.error.message,'Own JS sentinel error');
 assert.equal(r.process_id,'1.1');assert.equal(r.cleanup_complete,true);
 assert.equal(f.actions.filter(a=>a.verb==='show_process_node').length,1);
 assert.equal(f.actions.filter(a=>a.ref==='ConsoleForm;btnClose').length,1);
 assert.equal(f.actions.some(a=>a.verb==='execute_graph_node'),false);
});

for(const [name,options] of Object.entries({upstream:{failedChild:false},single_foreign:{ownerNode:'foreign'},
 parent_failed:{childState:'parent_failed'},replaced_before_show:{replaceAtMenu:true},replaced_after_show:{replace:true},
 changed_error:{changedError:true},show_mismatch:{showMismatch:true},lost_show:{lost:true},deadline:{deadlineFault:true},
 lost_cleanup:{closeFault:true}}))test('opt-in failed child refuses '+name+' without executing or replaying Show Node',async()=>{
 const f=await fixture({failure:true,failedChild:true,verifyFailedChild:true,...options});
 await assert.rejects(f.driver.waitCompleted());
 assert.equal(f.actions.some(a=>a.verb==='execute_graph_node'),false);
 const shows=f.actions.filter(a=>a.verb==='show_process_node').length;assert.ok(shows<=1);
 const actions=f.actions.length;await assert.rejects(f.driver.waitCompleted());assert.equal(f.actions.length,actions);
});

for(const trainUnknown of [false,true])test('native training settles its owned process or stops after an unknown reply: '+trainUnknown,async()=>{
 const f=await fixture({training:true,trainUnknown});
 if(trainUnknown)await assert.rejects(f.run(),/Unknown training reply/);
 else {const result=await f.run();assert.equal(result.status,'trained');assert.deepEqual(result.node,node);assert.equal(result.execution_id,'doc:root:1');}
 assert.equal(f.actions.filter(a=>a.ref==='mn;mniTrain').length,1);
 assert.equal(f.actions.filter(a=>a.ref==='graph-node;Label;Label').length,0,'label context menu cannot train a node');
 assert.equal(f.actions.some(a=>a.verb==='execute_graph_node'),false);
});

async function publicNeuralTrain(options){
 const token='fixture-marker';
 const f=await fixture({training:true,failure:true,failureMessage:'Missing own CSV for '+token,...options});
 const source={...node,node_id:'source'};
 const request={operation_id:'train-regression',contract_revision:'1.0.0',document_id:node.document_id,
  workflow_ref:{workflow_id:node.workflow_id,prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
   navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Сервер',label:'Scenario'}]},
  target:{kind:'new',type:neuralNetRegType,position:{x:96,y:80}},
  inputs:[{source,output:0,input:0}],mode:'manual',parameters:{input_field:'X',target_field:'Y',seed:1729},
  mappings:[],finish:'execute',read:{ports:[0],sample_rows:10,require_exact_numbers:true},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const graph={complete:true,document_id:node.document_id,workflow_ref:request.workflow_ref,nodes:[{ref:node},{ref:source}],
  links:[{source:source.node_id,target:node.node_id,input:0,output:0}]};
 const operation={id:request.operation_id,parameters:request,nodeTargetAdapter:{observe:async()=>graph}};
 const journal=[];
 let lastReceipt;
 const channel={...f.channel,async perform(options){
  try{
   const outcome=await f.channel.perform(options);
   operation.lastReceipt={operation_id:operation.id+':n'+f.actions.length,action_key:'ui.act'};
   lastReceipt={...outcome,...operation.lastReceipt,cleanup_complete:true};
   return lastReceipt;
  }catch(error){operation.transportUncertain=true;throw error;}
 }};
 const verified=extra=>({verified:true,cleanup_complete:true,effect_possible:false,...extra});
 // Use the real finish and release drivers with the same console transport
 // fixture as the execution tests. Earlier configuration phases are settled.
 const tabular=vm.runInNewContext('('+createTabularTransformNodeSupport.toString()+')',{
  createNodeProcedure:()=>channel,releasePendingNode,NODE_RELEASE_BUDGET_MS,createNodeExecutionProcedure,verified,
  calculatorConfigurationReadback:()=>{},calculatorParametersSchema:{},validateCalculatorParameters:()=>{},
 });
 const sourceText=readFileSync(new URL('../lib/neural-net-reg-node.mjs',import.meta.url),'utf8')
  .replace(/^import .*;\n/gm,'').replace(/^export /gm,'');
 const create=vm.runInNewContext(sourceText+'\ncreateNeuralNetRegNodeSupport;',{
  createTabularTransformNodeSupport:tabular,neuralNetRegType,neuralNetRegParametersSchema,requireNeuralNetReg,
  validateNeuralNetRegParameters,createNodeExecutionProcedure,createRedactor,
  configureNeuralNetReg:()=>assert.fail('Configuration already settled'),
  neuralNetRegReadback:()=>assert.fail('Training never reached Execute'),
 });
 const support=create({redactor:createRedactor([token])});
 const record=async event=>{journal.push(event);return event;};
 const drivers={...support.nodeApplyDriverFactory({operation,now:()=>1,onRecord:record,
  readReceipt:async()=>({state:'completed',receipt:lastReceipt})}),
  prepareTarget:async()=>verified({node}),mapPorts:async()=>verified(),openWizard:async()=>verified(),
  configureCalculator:async()=>verified(),finish:async()=>verified({mode:'done',settings_applied:true,execution_started:false}),
  waitExecution:()=>assert.fail('Regression must stop at Train'),
 };
 const runtime={tools:nodeApiTools,startNodeApply:request=>applyNode({
  request,operation,handlers:support.nodeApplyHandlers,drivers,record,now:()=>1,
 })};
 const result=await dispatchNodeApi(runtime,'dock_node_apply',request);
 assert.equal(f.actions.filter(action=>action.ref==='mn;mniTrain').length,1,result.error?.message);
 assert.equal(f.actions.some(action=>action.verb==='execute_graph_node'),false);
 return {result,journal,actions:f.actions};
}

test('public NeuralNetReg Train reports a verified failure after console cleanup',async()=>{
 const {result,journal,actions}=await publicNeuralTrain();
 assert.equal(result.status,'FAILED',JSON.stringify(result.error));
 assert.deepEqual({...result.error},{code:'NODE_EXECUTION_FAILED',message:'Missing own CSV for [redacted]'});
 assert.equal(result.cleanup_complete,true);
 assert.equal(result.pending_phase,null);
 assert.equal(result.output.status,'not_refreshed');
 assert.equal(actions.slice(actions.findIndex(action=>action.ref==='mn;mniTrain')).filter(action=>action.ref==='ConsoleForm;btnClose').length,1);
 assert.equal(journal.filter(event=>event.phase==='node_operation_released'&&event.receipt.phase==='finish').length,1);
});

for(const fault of ['trainUnknown','closeFault','unsettled'])test('public NeuralNetReg Train retains uncertainty after '+fault,async()=>{
 const {result,journal}=await publicNeuralTrain({[fault]:true});
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.pending_phase,'finish');
 assert.equal(result.cleanup_complete,false);
 assert.equal(result.output.status,'not_refreshed');
 assert.equal(journal.some(event=>event.phase==='node_operation_released'),false);
});

// LAB-109 s3: process 15 / record 3400 has matching cached split-grid cells,
// rendered=true, loaded=true, but no visible row or annotated expander.
test('cached rendered execution group is scrolled into view before its expander is required',async()=>{
 const f=await fixture({cachedGroup:true}),r=await f.driver.waitCompleted();
 assert.equal(r.owner_verified,true);assert.equal(r.cleanup_complete,true);
 assert.equal(f.actions.filter(a=>a.verb==='scroll').length,1);
 assert.equal(f.actions.filter(a=>a.ref==='group-expander').length,1);
 assert.equal(f.actions.findIndex(a=>a.verb==='scroll')<f.actions.findIndex(a=>a.ref==='group-expander'),true);
 assert.equal(f.actions.some(a=>a.verb==='execute_graph_node'),false);
});
// LAB-1910 main:140-142 and LAB-1895 r6 main:636-638: Status=completed
// precedes the matching progress cell's completed class; row/expander exist.
for(const paintFault of [undefined,'root','record','node','deadline'])test('completed group waits for its bound progress repaint: '+paintFault,async()=>{
 const f=await fixture({repaintGroup:true,paintFault});
 if(paintFault){await assert.rejects(f.driver.waitCompleted());assert.equal(f.actions.length,0);}
 else {const r=await f.driver.waitCompleted();assert.equal(r.owner_verified,true);assert.equal(r.cleanup_complete,true);}
 assert.equal(f.observations.filter(o=>o.condition==='execution group rendering settled').length,1);
 assert.equal(f.actions.some(a=>a.verb==='scroll'||a.ref==='group-expander'||a.verb==='execute_graph_node'),false);
});
for(const groupFault of ['root','record','unknown'])test('cached group reveal refuses '+groupFault+' without expansion or launch replay',async()=>{
 const f=await fixture({cachedGroup:true,groupFault});await assert.rejects(f.driver.waitCompleted());
 assert.equal(f.actions.filter(a=>a.verb==='scroll').length,1);
 assert.equal(f.actions.some(a=>a.ref==='group-expander'||a.verb==='execute_graph_node'||a.verb==='show_process_node'),false);
});

for(const hide of [false,true])test('console consumers obtain one fresh inventory without a discarded visibility read: '+hide,async()=>{
 const f=await fixture({hide});await f.driver.waitCompleted();
 assert.equal(f.observations.filter(o=>o.condition==='process console visible').length,0,
  'prepare, identify and Show Node must use their consumer read as the inventory refresh');
 for(const condition of ['process console menu settled','one new node execution group','new process selects the prepared graph node']) {
  const reads=f.observations.filter(o=>o.condition===condition);assert.equal(reads.length,1);
  assert.equal(reads[0].readProcesses,true,'control-only visibility cannot replace inventory');
  assert.equal(reads[0].ready({ui:{elements:[]}}),false,'native cache alone cannot prove a visible console');
 }
 const menu=f.observations.find(o=>o.condition==='process console menu settled');
 assert.equal(typeof menu.confirmIdentity,'function','the two matching menu samples remain required');
 assert.equal(f.actions.filter(a=>a.verb==='show_process_node').length,1);
});

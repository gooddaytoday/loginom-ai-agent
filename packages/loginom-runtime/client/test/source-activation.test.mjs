import test from 'node:test';
import assert from 'node:assert/strict';
import {activateSources,withSourceActivation} from '../lib/source-activation.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {preflightVariablesToTable} from '../lib/variables-vartodata-preflight.mjs';
import {fixture as runtimeFixture,request as runtimeRequest} from './support/node-pending-release-fixture.mjs';

const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const config={targetOrigin:'http://localhost',targetBuild:'7.4.2'};
const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
const node=(id,type='transform.calculator',extra={})=>({ref:ref(id),type,label:id,locked:false,inputs:[0],outputs:[0],...extra});
const link=(source,target,input=0)=>({source,output:0,target,input});

// The browser is replaced at its boundary: the port activity it reads, and the run of a graph node.
function fixture({nodes,links=[],variable_links,foreign={foreign_links:[]},request={},inactive=[]}){
 const runs=[],idle=new Set(inactive);
 const parameters={document_id:'doc',workflow_ref:workflow,target:{kind:'existing',type:'transform.calculator',ref:ref('edited')},inputs:[],mappings:[],
  mode:'expression',parameters:{expressions:[]},finish:'execute',...request};
 const execute=async code=>{
  const owner=nodes.find(n=>code.includes(JSON.stringify(n.ref))).ref,context={...owner,verified:true,surface:'graph',locked:false};
  const port={index:0,native_index:0,active:!idle.has(owner.node_id),port_guid:'out',tid:'MF;TF-1;Graph;'+owner.node_id+';Output_Data-0'};
  return code.includes('readOutputContext')?{verified:true,node_context:context,ports:[port],variable_ports:[port]}
   :{status:'SUCCEEDED',output:{origin:config.targetOrigin,loginom_build:config.targetBuild,workflow_ref:workflow,dom_epoch:{document:'doc'},scan:{complete:true},
    wizard:{status:'absent'},prepared_node_context:context,ui:{masks:[],dialogs:[],truncated:{elements:false,masks:false,dialogs:false},elements:[]}}};
 };
 const options={operation:{id:'apply',parameters,action:{action_key:'node.apply',revision:'1'},deadline:Date.now()+60000,nodeTargetAdapter:{observe:async()=>structuredClone({nodes,links,variable_links,...foreign})}},
  execute,now:Date.now,onRecord:async event=>structuredClone(event),receiptOptions:()=>assert.fail('Reading activity needs no gesture')};
 const runner={createDriver:()=>({prepare:async()=>{},waitCompleted:async()=>({verified:true,owner_verified:true,status:'completed',execution_id:'run'})}),
  finishGraph:async(channel,driver,mode,target)=>{runs.push(target.node_id);idle.delete(target.node_id);return {execution_id:'run'};}};
 return {options,runs,runner,run:()=>activateSources(options,{deadline:Date.now()+60000},{...config,...runner})};
}

test('only the source is run: the edited node may be the broken one',async()=>{
 const f=fixture({nodes:[node('source'),node('edited')],links:[link('source','edited')],inactive:['source','edited']});
 await f.run();
 assert.deepEqual(f.runs,['source']);
});

// Run 10a: the request named a node of another scenario as the source. Nothing was pressed, yet the step ended without a known outcome.
for(const [name,request] of [['an edited node',{}],['a new node',{target:{kind:'new',type:'transform.group_data',label:'Итог'}}]])
test('a source that is not in this scenario is refused at once, before anything is read: '+name,async()=>{
 const f=fixture({nodes:[node('old'),node('edited')],links:[link('old','edited')],request:{inputs:[{source:ref('elsewhere'),output:0,input:0}],...request}});
 const drivers=withSourceActivation({beforeTarget:async()=>assert.fail('no read of a node that is not there')},f.options,{...config,...f.runner});
 await assert.rejects(drivers.beforeTarget({deadline:Date.now()+60000}),error=>{
  assert.match(error.message,/elsewhere is not in this scenario/);
  assert.deepEqual([error.nodePhaseRefusal.status,error.nodePhaseRefusal.effect_possible,error.nodePhaseRefusal.cleanup_complete],['NOT_APPLIED',false,true]);return true;});
 assert.deepEqual(f.runs,[]);
});

// The nodes below a script take its fields only from a run they can name, so the run made for the edit has to leave them.
for(const unread of [false,true])test('the script run before an edit leaves the fields of its fresh output'+(unread?', and an unreadable output does not stop the step':''),async()=>{
 const f=fixture({nodes:[node('script','programming.javascript'),node('edited')],links:[link('script','edited')],inactive:['script']});
 const execution={verified:true,owner_verified:true,status:'completed',execution_id:'run',process_id:'2.1',process_record_id:'record'};
 f.runner.createDriver=()=>({prepare:async()=>{},waitCompleted:async()=>execution});
 const read=f.options.execute,schema=[{index:0,name:'Amount',label:'Amount',type:'integer'}];
 f.options.execute=async code=>!code.includes('completed_execution_port_source')?read(code)
  :{...await read('readOutputContext'+code),cleanup_complete:true,...(unread?{verified:false,reason:'port'}
   :{output:{port:0,port_guid:'out',fresh:true,execution_id:'run',freshness_basis:'completed_execution_port_source',schema,row_count:3}})};
 await f.run();
 assert.deepEqual(f.runs,['script']);
 assert.deepEqual(f.options.operation.scriptsRun?.map(r=>[r.node,r.operation_id,r.execution_id,r.output.schema])??[],unread?[]:[[ref('script'),'apply','run',schema]]);
});

test('a source named by the request replaces the present link',async()=>{
 const f=fixture({nodes:[node('old'),node('new'),node('edited')],links:[link('old','edited')],inactive:['old','new'],
  request:{inputs:[{source:ref('new'),output:0,input:0}]}});
 await f.run();
 assert.deepEqual(f.runs,['new']);
});

test('the source of a variable input is run too',async()=>{
 const f=fixture({nodes:[node('table'),node('vars','variables.from_table'),node('edited')],links:[link('table','edited')],
  variable_links:[{...link('vars','edited'),kind:'variables'}],inactive:['vars']});
 await f.run();
 assert.deepEqual(f.runs,['vars']);
});

test('scenario variables, boundary and locked nodes are left as they are',async()=>{
 const f=fixture({nodes:[node('user','variables.user'),node('boundary','control.supernode_output',{boundary_role:'input'}),node('busy','transform.calculator',{locked:true}),node('edited')],
  links:[link('user','edited'),link('boundary','edited',1),link('busy','edited',2)],inactive:['user','boundary','busy']});
 await f.run();
 assert.deepEqual(f.runs,[]);
});

// Going on with an idle source would read a part of its fields and could save the input without the rest.
const refused=(error,label,runs)=>{
 const {instruction,...refusal}=error?.nodePhaseRefusal??{};
 assert.deepEqual(refusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
 assert.match(error.message,new RegExp('«'+label+'».*Nothing was changed'));
 // The next step says the same as the error, and names what the run would set off.
 assert.ok(error.message.endsWith(instruction),instruction);assert.match(instruction,/same request with finish:"execute" and a NEW operation_id/);
 if(runs)assert.ok(error.message.includes(runs),error.message);
 return true;
};
for(const type of ['integration.rest_request','integration.soap_request','programming.javascript','programming.python','exports.text','imports.database','control.supernode','control.loop','bg-vendor-icon-unknown'])
for(const finish of ['done','execute'])
test('a source behind '+type+' is run only when the request executes: finish '+finish,async()=>{
 const f=fixture({nodes:[node('origin',type),node('middle'),node('edited')],links:[link('origin','middle'),link('middle','edited')],
  inactive:['middle'],request:{finish}});
 if(finish==='done')await assert.rejects(f.run(),error=>refused(error,'middle'));else await f.run();
 assert.deepEqual(f.runs,finish==='done'?[]:['middle']);
});

test('kinds that only compute or read a file do not stop finish done',async()=>{
 for(const type of ['bg-vendor-icon-forecast','bg-vendor-icon-uniontree','bg-vendor-icon-importxml']){
  const f=fixture({nodes:[node('origin',type),node('middle'),node('edited')],links:[link('origin','middle'),link('middle','edited')],inactive:['middle'],request:{finish:'done'}});
  await f.run();assert.deepEqual(f.runs,['middle'],type);
 }
});

test('the refusal promises a question only for exports, and never advises to run a node that itself acts outside',async()=>{
 const refusal=async(type,edited='transform.calculator')=>{
  const f=fixture({nodes:[node('origin',type),node('middle'),node('edited',edited)],links:[link('origin','middle'),link('middle','edited')],inactive:['middle'],
   request:{finish:'done',target:{kind:'existing',type:edited,ref:ref('edited')}}});
  return (await f.run().then(()=>assert.fail('refusal expected'),e=>e)).nodePhaseRefusal.instruction;
 };
 assert.match(await refusal('exports.text'),/asks the user about exports itself/);
 for(const type of ['integration.rest_request','integration.soap_request','programming.python','imports.database']){
  const text=await refusal(type);assert.match(text,/run without a question/,type);assert.doesNotMatch(text,/asks the user/,type);
 }
 for(const edited of ['exports.text','integration.rest_request','programming.python']){
  const text=await refusal('imports.database',edited);
  assert.doesNotMatch(text,/same request with finish:"execute"/,edited);assert.match(text,/«middle» alone.*finish:"execute".*then repeat this request/,edited);
 }
});

test('an edit behind a source that cannot run waits, and the rest of the work goes on',async()=>{
 const f=fixture({nodes:[node('base','imports.database'),node('edited')],links:[link('base','edited')],inactive:['base']});
 f.runner.createDriver=()=>({prepare:async()=>{},waitCompleted:async()=>({verified:true,status:'failed',failure_verified:true,cleanup_complete:true,execution_id:'run',error:{message:'Нет связи с сервером'}})});
 await assert.rejects(f.run(),/Нет связи с сервером.*this edit has to wait: go on with the other work and name it in the summary/);
});

// Live 2026-12-27: Loginom refused to start the source of a new Join and said why in its own error window. No node was known
// yet, so the step stayed without an outcome, its release was refused twice and the agent gave up on the unsaved draft.
const port='Порт "Присоединяемая таблица" не настроен';
const notStarted=(native={})=>Object.assign(Error('Loginom сообщил после запуска: '+port),{nodeExecutionFailure:{code:'NODE_EXECUTION_FAILED',
 message:'Loginom сообщил после запуска: '+port,native:{source:'loginom_post_launch_error_toast',message:port,node:ref('source'),
  launch_operation_id:'apply:n20',attribution:'own_action_wait',...native}}});
async function newNodeBehind(failure,after={},errorWindow=0){
 let skew=0,shown=0;
 const f=fixture({nodes:[node('source')],inactive:['source']}),r=runtimeFixture({type:'transform.calculator'});
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,nodes:[node('source')],links:[],foreign_links:[]};
 Object.assign(r.adapter,{observe:async()=>structuredClone(graph),verifyWorkflow:async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,
  effect_possible:false,document_id:'doc',workflow_ref:workflow}),mutate:async e=>{r.calls.push(e.kind);
  graph.nodes.push({ref:ref('created'),type:e.parameters.type,label:'Итог',position:e.parameters.position,locked:false,inputs:[0],outputs:[0]});return {status:'SUCCEEDED',cleanup_complete:true};}});
 const request=(operation_id,inputs)=>({...runtimeRequest(),operation_id,workflow_ref:workflow,inputs,
  target:{kind:'new',type:'transform.calculator',label:'Итог',position:{x:320,y:280}}});
 r.drivers.beforeTarget=ctx=>{
  const {operation}=r.context(),options={...f.options,operation,now:()=>Date.now()+skew,execute:async code=>{
   const state=await f.options.execute(code);
   if(launched&&state.output&&shown++<errorWindow)state.output.ui.dialogs=[{ref:'ui-toast',identity:{anchor_tid:'toast',path:[]}}];
   return state;
  }};
  let launched=false;
  return withSourceActivation({beforeTarget:async()=>{throw refusal('calculator preflight requires an active source output');}},options,{...config,wait:async ms=>{skew+=ms;},
   createDriver:()=>({prepare:async()=>{},waitCompleted:()=>assert.fail('The launch was refused')}),finishGraph:async()=>{
    launched=true;
    // The launch gesture itself is confirmed; Loginom answered it with the error window.
    Object.assign(operation,{nodeEffectPossible:true,cleanupConfirmed:true,...after});operation.nodeApply.target_preflight_effect_possible=true;
    throw failure;
   }}).beforeTarget(ctx);
 };
 const run=async(id,...inputs)=>{r.runtime.startNodeApply(request(id,inputs));return (await r.runtime.waitNodeApply(id,{timeoutMs:1000})).outcome;};
 return {...r,run,outcome:await run('apply',{source:ref('source'),output:0,input:0}),shown:()=>shown};
}
test('a source Loginom refuses to start ends the new node with a known failure, and the next step is accepted',async()=>{
 const f=await newNodeBehind(notStarted(),{},3),{outcome}=f;
 // A Save under the error window ends without an outcome, so the step waits until it is gone.
 assert.ok(f.shown()>3,String(f.shown()));
 assert.equal(outcome.status,'FAILED',JSON.stringify(outcome.error));
 assert.deepEqual([outcome.cleanup_complete,outcome.output.pending_phase,outcome.output.node],[true,null,null]);
 assert.match(outcome.error.message,/«source».*could not run.*Порт "Присоединяемая таблица" не настроен.*Fix that source first/);
 assert.deepEqual([outcome.error.code,outcome.error.native.message,outcome.error.native.node],['NODE_EXECUTION_FAILED',port,ref('source')]);
 assert.match(outcome.output.next_step.instruction,/^No node was created.*no inspection or release is needed/);
 assert.equal(f.runtime.hasUnsettledWork(),false);assert.ok(!f.calls.includes('create'));
 f.drivers.beforeTarget=undefined;
 const next=await f.run('apply-next');
 assert.equal(next.status,'SUCCEEDED',JSON.stringify(next.error));
});
for(const [name,failure,after,errorWindow] of [
 ['a stop without an answer from Loginom',Error('Node procedure readiness timeout: one new node execution group')],
 ['a lost browser call',notStarted(),{transportUncertain:true}],
 ['a launch whose cleanup is not confirmed',notStarted(),{cleanupConfirmed:false}],
 ['an error of another node',notStarted({node:ref('other')})],
 ['an error window that stays open',notStarted(),{},Infinity],
])test('the outcome stays unknown after '+name,async()=>{
 const {outcome,runtime}=await newNodeBehind(failure,after,errorWindow);
 assert.deepEqual([outcome.status,outcome.output.pending_phase],['AMBIGUOUS','target']);assert.equal(runtime.hasUnsettledWork(),true);
});

// Loginom runs the first node of an execution-order link before the second, an export included.
const order=(source,target,ends=true)=>({foreign_links:['MF;TF-1;Graph;Отчёт | копия|Output_Order|'+target+'|Input_Order'],...(ends?{foreign_link_ends:[{source,target}]}:{})});
for(const [name,foreign,idle] of [
 ['an export ordered before the source',order('export','middle'),true],
 ['an export ordered before the start of the chain',order('export','origin'),true],
 ['an order link that could not be bound to its nodes',order('export','other',false),true],
 ['an export ordered before another branch',order('export','other'),false],
 ['a calculation ordered before the source',order('other','middle'),false],
 ['a connection that could not be bound',{foreign_links:['MF;TF-1;Graph;База|Output_Connection-0|other|Input_Connection-0']},false],
])test('finish done and '+name,async()=>{
 const f=fixture({nodes:[node('export','exports.text'),node('origin','imports.text'),node('other'),node('middle'),node('edited')],
  links:[link('origin','middle'),link('middle','edited')],foreign,inactive:['middle'],request:{finish:'done'}});
 if(idle)await assert.rejects(f.run(),error=>refused(error,'middle'));else await f.run();
 assert.deepEqual(f.runs,idle?[]:['middle']);
});

// The submodel is built with finish done and runs only from outside, so its output is connected to a node that has not run.
const boundary=node('in','bg-vendor-icon-nullvendor',{boundary_role:'input',label:'Входной узел'});
for(const origin of ['transform.calculator','integration.rest_request'])
test('finish done connects the output of a submodel to an inner node that has not run, behind '+origin,async()=>{
 const f=fixture({nodes:[boundary,node('origin',origin),node('inner'),node('out','control.supernode_output',{boundary_role:'output'})],links:[link('in','origin'),link('origin','inner')],inactive:['inner'],
  request:{finish:'done',mode:'tabular_boundary',parameters:{},target:{kind:'existing',type:'control.supernode_output',ref:ref('out')},inputs:[{source:ref('inner'),output:0,input:0}]}});
 await f.run();
 assert.deepEqual(f.runs,[]);
});
test('in a reopened package an inner edit behind a node that has not run is refused: what the submodel pulls in is unknown',async()=>{
 const run=async(type,placed=[])=>{
  const f=fixture({nodes:[boundary,node('origin',type),node('inner'),node('edited')],links:[link('in','origin'),link('origin','inner'),link('inner','edited')],inactive:['inner'],request:{finish:'done'}});
  f.options.operation.configuredHere=id=>placed.includes(id);
  const error=await f.run().then(()=>null,e=>e);assert.deepEqual(f.runs,[]);return {error,skipped:f.options.operation.skippedSource};
 };
 assert.ok(refused((await run('transform.sorting')).error,'inner','what feeds this submodel from outside'));
 assert.ok(refused((await run('programming.python')).error,'inner','«origin»'));
 // Built in this window: the step goes on, and the later steps know that this source has not run.
 assert.deepEqual(await run('programming.python',['inner']),{error:null,skipped:true});
 assert.deepEqual(await run('transform.sorting',['inner']),{error:null,skipped:true});
});
// Seen on the stand: the reopened submodel showed a new inner Calculator 4 of 7 fields, all linked, though the outer source had run.
test('a new node on the input of a reopened submodel is refused before it is created, until the submodel has run',async()=>{
 const run=async({finish='done',active=false,built=false,source='in',variables=false}={})=>{
  const input={source:ref(source),output:0,input:0};
  const f=fixture({nodes:[boundary,node('calc')],inactive:active?[]:['in'],request:{finish,target:{kind:'new',type:'transform.calculator',label:'Итог'},...(variables?{inputs:[],variable_inputs:[{...input,kind:'variables'}]}:{inputs:[input]})}});
  f.options.operation.submodelConfiguredHere=()=>built;let created=0;
  const drivers=withSourceActivation({beforeTarget:async()=>{created++;return {verified:true};}},f.options,{...config,...f.runner});
  const error=await drivers.beforeTarget({deadline:Date.now()+60000}).then(()=>null,e=>e);assert.deepEqual(f.runs,[]);
  return {error,created};
 };
 for(const finish of ['done','execute']){
  const {error,created}=await run({finish}),{instruction,...refusal}=error.nodePhaseRefusal;
  assert.equal(created,0);assert.deepEqual(refusal,{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
  assert.ok(error.message.endsWith(instruction));assert.match(error.message,/shows only a part of its fields.*No node was created/);
  // Both ways, in the order to try them, each with a mode the submodel accepts.
  assert.match(instruction,/direction:"leave".*1\) .*control\.supernode.*mode:"tabular_boundary".*finish:"execute".*2\) Only if .*output is not connected.*replace_existing:true.*finish:"done".*Then enter the submodel again/);
  // What the application does not ask about comes before the first run; a submodel that cannot run ends the matter.
  assert.match(instruction,/Look at the nodes inside it.*REST, SOAP, code \(Python, JavaScript\) or database import.*ask the user before running.*without a question from the application.*direction:"leave"/);
  assert.match(instruction,/a NEW operation_id\. If neither way works .*its source fails, or nothing feeds it.*has to wait for the user: do not repeat the request.*name it in the summary\.$/);
  assert.ok(Buffer.byteLength(error.message)<1200,String(Buffer.byteLength(error.message)));
 }
 // Variables of a submodel keep their saved definitions.
 for(const options of [{active:true},{built:true},{source:'calc'},{variables:true}])assert.deepEqual(await run(options),{error:null,created:1},JSON.stringify(options));
});
// The order of control.supernode.md in a new draft: a database import placed with Done feeds the submodel, a node follows it.
test('a scenario built step by step with finish done is not refused for its own steps',async()=>{
 const nodes=[node('base','imports.database'),node('sub','control.supernode'),node('after')];
 for(const [target,type,inputs,links] of [
  ['sub','control.supernode',[{source:ref('base'),output:0,input:0}],[]],
  ['after','transform.calculator',[{source:ref('sub'),output:0,input:0}],[link('base','sub')]],
 ]){
  const f=fixture({nodes,links,inactive:['base','sub'],request:{finish:'done',target:{kind:'existing',type,ref:ref(target)},inputs}});
  f.options.operation.configuredHere=()=>true;
  await f.run();assert.deepEqual(f.runs,[],target);assert.equal(f.options.operation.skippedSource,true);
  f.options.operation.configuredHere=()=>false;
  await assert.rejects(f.run(),error=>refused(error,target==='sub'?'base':'sub'));
 }
});

test('a source that has run needs no second run, whatever stands before it',async()=>{
 const f=fixture({nodes:[node('export','exports.text'),node('middle'),node('edited')],links:[link('middle','edited')],foreign:order('export','middle'),request:{finish:'done'}});
 await f.run();
 assert.deepEqual(f.runs,[]);
});

test('a step that needs no source is not wrapped',()=>{
 const drivers={},existing={kind:'existing',type:'transform.calculator',ref:ref('edited')};
 const base={target:existing,inputs:[],mappings:[],parameters:{expressions:[]},finish:'execute'};
 const wrapped=(request,extra)=>withSourceActivation(drivers,{operation:{parameters:{...base,...request}}},config,extra)!==drivers;
 assert.equal(wrapped({}),true);
 for(const request of [{target:{kind:'new',type:'transform.calculator'}},{finish:'close'},{remove_inputs:[0]},{finish:'done',parameters:{},target:{...existing,label:'Renamed'}}])
  assert.equal(wrapped(request),false,JSON.stringify(request));
 assert.equal(wrapped({},{readOnly:true}),false);
 assert.equal(wrapped({target:{kind:'new',type:'variables.column_union'}}),true);
});

for(const type of ['transform.calculator','transform.filter_data','transform.join_data','transform.date_time','transform.reform_columns','transform.group_data','transform.union_data','transform.replace_columns','preprocessing.smoothing','exports.text'])
test('every node type goes through the one activation place: '+type,()=>{
 const operation={parameters:{target:{kind:'existing',type,ref:ref('edited')},inputs:[],mappings:[],parameters:{x:1},finish:'execute',mode:'x'}};
 const drivers=createCandidateNodeSupport(config).nodeApplyDriverFactory({operation,execute:async()=>{},onRecord:async e=>e,now:Date.now,receiptOptions:()=>({})});
 assert.match(drivers.beforeTarget.toString(),/activateSources/);
});

const refusal=message=>Object.assign(Error(message),{nodePhaseRefusal:{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}});
for(const [name,request,messages,expected] of [
 ['runs the source it was refused for and goes on',{},['calculator preflight requires an active source output'],{runs:['source'],calls:2}],
 ['costs nothing when its source has run',{},[],{runs:[],calls:1}],
 ['is refused for anything else at once',{},['Join key is absent or ambiguous'],{runs:[],calls:1,error:/Join key/}],
 ['may not start a program for finish done, and the refusal names the way',{finish:'done',source:'programming.python'},
  ['calculator preflight requires an active source output'],{runs:[],calls:1,error:/finish:"execute" and a NEW operation_id/}],
])test('a new node '+name,async()=>{
 const {source='transform.calculator',...rest}=request;
 const f=fixture({nodes:[node('source',source)],inactive:['source'],request:{target:{kind:'new',type:'transform.calculator',label:'Итог'},inputs:[{source:ref('source'),output:0,input:0}],...rest}});
 let calls=0;
 const drivers=withSourceActivation({beforeTarget:async()=>{const message=messages[calls++];if(message)throw refusal(message);return {verified:true};}},f.options,{...config,...f.runner});
 const run=drivers.beforeTarget({deadline:Date.now()+60000});
 if(expected.error)await assert.rejects(run,expected.error);else assert.deepEqual(await run,{verified:true});
 assert.deepEqual(f.runs,expected.runs);assert.equal(calls,expected.calls);
});

test('a confirmed source run leaves a later refusal clean and counts as a run of that source',async()=>{
 const f=fixture({nodes:[node('vars','variables.from_table'),node('edited','variables.to_table')],variable_links:[{...link('vars','edited'),kind:'variables'}],
  inactive:['vars'],request:{target:{kind:'existing',type:'variables.to_table',ref:ref('edited')},mode:'columns',parameters:{}}});
 const {operation}=f.options;
 Object.assign(operation,{nodeApply:{pending:{phase:'target'}}});
 operation.nodeTargetAdapter.observe=(observe=>async()=>({...await observe(),complete:true,document_id:'doc',workflow_ref:workflow}))(operation.nodeTargetAdapter.observe);
 await assert.rejects(preflightVariablesToTable({operation},{deadline:Date.now()+1000}),/не выполнен в этой сессии/);
 await f.run();
 assert.deepEqual(f.runs,['vars']);assert.notEqual(operation.nodeApply.target_preflight_effect_possible,true);
 assert.equal((await preflightVariablesToTable({operation},{deadline:Date.now()+1000})).verified,true);
});

// Hunt run 03d: the stopped step had run the source, then its workflow got a new identifier. The next request was told to run it again.
test('a source whose output Loginom shows as active counts as run, whoever ran it',async()=>{
 const f=fixture({nodes:[node('vars','variables.calculator'),node('edited','variables.to_table')],variable_links:[{...link('vars','edited'),kind:'variables'}],
  request:{target:{kind:'existing',type:'variables.to_table',ref:ref('edited')},mode:'columns',parameters:{}}});
 const {operation}=f.options;
 operation.nodeTargetAdapter.observe=(observe=>async()=>({...await observe(),complete:true,document_id:'doc',workflow_ref:workflow}))(operation.nodeTargetAdapter.observe);
 await f.run();assert.deepEqual(f.runs,[]);
 assert.equal((await preflightVariablesToTable({operation,nodeHistory:()=>[]},{deadline:Date.now()+1000})).verified,true);
});

for(const [name,request,runs] of [
 ['a union of variables',{target:{kind:'new',type:'variables.column_union'},variable_inputs:[{source:ref('middle'),output:0,input:0,kind:'variables'}],parameters:{}},true],
 ['an existing union of variables',{target:{kind:'existing',type:'variables.column_union',ref:ref('edited')},variable_inputs:[{source:ref('middle'),output:0,input:0,kind:'variables'}],parameters:{}},true],
 ['a new CrossTable',{target:{kind:'new',type:'transform.cross_table'},inputs:[{source:ref('middle'),output:0,input:0}],parameters:{row_keys:[]}},true],
 ['a new Missing values node',{target:{kind:'new',type:'preprocessing.data_recovery'},inputs:[{source:ref('middle'),output:0,input:0}],parameters:{}},true],
 ['a new Calculator',{target:{kind:'new',type:'transform.calculator'},inputs:[{source:ref('middle'),output:0,input:0}]},false],
])test('finish done and '+name+' behind a REST that has already run',async()=>{
 // The check of these nodes can run their source once more, though its output is active.
 for(const [origin,finish] of [['integration.rest_request','done'],['integration.rest_request','execute'],['imports.text','done']]){
  const f=fixture({nodes:[node('origin',origin),node('middle'),node('edited',request.target.type)],links:[link('origin','middle')],request:{finish,...request}});
  let checked=0;const run=withSourceActivation({beforeTarget:async()=>{checked++;return {verified:true};}},f.options,{...config,...f.runner}).beforeTarget({deadline:Date.now()+60000});
  if(runs&&finish==='done'&&origin!=='imports.text'){await assert.rejects(run,error=>refused(error,'middle','«origin»'));assert.equal(checked,0);}
  else{await run;assert.equal(checked,1);}
 }
});

for(const kind of ['new','existing'])for(const [name,nodes,links] of [
 ['a REST placed in this window',[node('rest','integration.rest_request'),node('vars','variables.from_table')],[link('rest','vars')]],
 ['the input of a submodel',[boundary,node('vars','variables.from_table')],[link('in','vars')]],
])test('finish done and '+kind+' manual union of variables behind '+name+': its check would run the source',async()=>{
 const f=fixture({nodes:[...nodes,node('edited','variables.column_union')],links,inactive:['vars'],request:{finish:'done',mode:'append_variables',
  target:kind==='new'?{kind,type:'variables.column_union'}:{kind,type:'variables.column_union',ref:ref('edited')},parameters:{column_union:{mapping:'manual'}},
  variable_inputs:[{source:ref('vars'),output:0,input:0,kind:'variables'}]}});
 f.options.operation.configuredHere=()=>true;let checked=0;
 const run=()=>withSourceActivation({beforeTarget:async()=>{checked++;return {verified:true};}},f.options,{...config,...f.runner}).beforeTarget({deadline:Date.now()+60000});
 await assert.rejects(run(),error=>refused(error,'vars'));assert.equal(checked,0);assert.deepEqual(f.runs,[]);
 // The automatic check runs even a source that has run.
 f.options.operation.parameters.parameters={};
 await assert.rejects(run(),error=>refused(error,'vars'));assert.equal(checked,0);
});

test('tree conversions keep their own source route',()=>{
 const drivers={},operation={parameters:{target:{kind:'existing',type:'trees.to_table',ref:ref('edited')},inputs:[],mappings:[],parameters:{x:1},finish:'execute'}};
 assert.equal(withSourceActivation(drivers,{operation},config),drivers);
});

test('a new union of variables runs the sources whose output is idle',async()=>{
 const f=fixture({nodes:[node('a','variables.from_table'),node('b','variables.calculator')],inactive:['a'],
  request:{target:{kind:'new',type:'variables.column_union'},variable_inputs:[{source:ref('a'),output:0,input:0,kind:'variables'},{source:ref('b'),output:0,input:1,kind:'variables'}]}});
 await f.run();
 assert.deepEqual(f.runs,['a']);
});

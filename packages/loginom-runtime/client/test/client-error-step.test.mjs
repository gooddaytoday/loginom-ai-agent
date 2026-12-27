import test from 'node:test';
import assert from 'node:assert/strict';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {releasePendingNode} from '../lib/node-pending-release.mjs';
import {createNodeTargetBrowserAdapter} from '../lib/node-target-browser.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {fixture as applyFixture,request,stop,proved,node as created} from './support/node-pending-release-fixture.mjs';
import {linkPage,runtime as saveRuntime} from './support/executor-fixture.mjs';
import {compactActionResult} from '../lib/user-results.mjs';

// Hunt run 12e, 2026-12-27: after seven deletions Loginom's client failed while the next step selected its node. The window asks
// nothing, yet the step, its inspection and its release were all refused under it.
const text="Cannot read properties of null (reading 'parentElement')",buttons=['Технические подробности','Сообщить об ошибке','OK'];
const node={document_id:'doc',workflow_id:'wf',node_id:'node'};
const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const scheme=()=>({complete:true,document_id:'doc',workflow_ref:workflow,nodes:[{ref:node,type:'transform.group_data',label:'Итоги',inputs:[0],outputs:[0]},
 {ref:{...node,node_id:'source'},type:'imports.text',label:'Файл',inputs:[],outputs:[0]}],links:[{source:'source',output:0,target:'node',input:0}],foreign_links:[]});
const closing=code=>code.includes('function closeClientErrorWindow');
function step({surface='graph',answer='closed',after=scheme(),baseline=scheme(),native=true,again=false,said=text}={}){
 let open=true,answers=0;const events=[],gestures=[];
 const operation={id:'apply',action:{action_key:'node.apply',revision:'1'},deadline:60000,lastReceipt:{id:'apply:n18',action_key:'ui.act',operation_id:'apply:n18'},
  nodeApply:{node,pending:{phase:'finish'},request:{document_id:'doc',workflow_ref:workflow,target:{type:'transform.group_data'}}},
  targetPhase:{final_graph:baseline},nodeTargetAdapter:{observe:async()=>{if(open&&!again)throw Error('Graph is blocked');return structuredClone(after);}}};
 const state=()=>({origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'browser',revision:1},scan:{complete:true},
  prepared_node_context:{...node,verified:true,surface,locked:false},
  wizard:surface==='graph'?{status:'absent'}:{status:'observed',root_ref:'ui-wizard',root_tid:'W',stage:'grouping',owner_context:{status:'observed',node:{tid:'n'}}},
  ui:{truncated:{elements:false,dialogs:false,masks:false},masks:[],elements:[{ref:'ui-node',tid:'node',allowed_actions:['click']}],
   dialogs:open?[{ref:'ui-error',title:'',text:'[outside selected root]',identity:{anchor_tid:'msgbox-1',path:[]},...(native?{native_error:true}:{})}]:[]}});
 const channel=createNodeProcedure({operation,now:()=>1,wait:async()=>{},preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},
  targetOrigin:'http://example.test',targetBuild:'7.4.2',record:async e=>{events.push(e);return structuredClone(e);},wrapMutation:(code,ref)=>({code,ref}),
  execute:async code=>{
   if(typeof code!=='string'){gestures.push(code.ref);throw Error('Unexpected gesture');}
   if(closing(code)){answers++;if(answer instanceof Error)throw answer;
    if(code.includes('"answered":['+JSON.stringify(said)))return {status:'returned',text:said};
    if(answer==='closed'||answer==='returned')open=answer==='returned'||again;return {status:answer,...(answer==='other'?{}:{text:said})};}
   if(code.includes('function readBlockingWindows'))return {status:'observed',windows:[{ref:'ui-error',status:'observed',title:'Loginom 7.4.2',text:said,buttons}]};
   return {status:'SUCCEEDED',output:state()};
  }});
 return {operation,channel,events,gestures,answers:()=>answers,observe:()=>channel.observe({condition:'selected node execution state',ready:s=>s.ui.dialogs.length===0})};
}
test('a step goes on after the client error is closed and the scheme is the same',async()=>{
 const f=step(),before=structuredClone(f.operation.lastReceipt),seen=await f.observe();
 assert.deepEqual(seen.ui.dialogs,[]);assert.equal(f.answers(),1);assert.deepEqual(f.gestures,[]);
 // The gesture before the window stays the last one of the step, and its refusal under the window is in the journal first.
 assert.deepEqual(f.operation.lastReceipt,before);
 const phases=f.events.map(e=>e.phase);
 assert.ok(phases.indexOf('node_observation_context_refused')<phases.indexOf('client_error_window'));
 assert.equal(f.events.find(e=>e.phase==='client_error_window').text,text);
 assert.ok(!phases.includes('node_step_prepared'));
});
for(const [name,options,reason] of [
 ['a node is gone',{after:{...scheme(),nodes:scheme().nodes.slice(0,1)}},/changed/],
 ['a link is gone',{after:{...scheme(),links:[]}},/changed/],
 ['the scheme is read in part',{after:{...scheme(),complete:false}},/changed/],
 ['nothing is known to compare with',{baseline:null},/changed/],
 ['a wizard is open',{surface:'wizard'},/wizard/],
])test('a step stops after the client error when '+name,async()=>{
 const f=step(options);
 await assert.rejects(f.observe(),error=>{
  assert.match(error.message,reason);assert.ok(error.message.includes('«'+text+'»'),error.message);
  // The window is gone: nobody is asked to answer it.
  assert.equal(error.windowWords,undefined);return true;
 });
 assert.equal(f.answers(),1);assert.deepEqual(f.gestures,[]);
});
test('the same client error right after OK stops the step and is said',async()=>{
 for(const options of [{answer:'returned'},{again:true}]){
  const f=step(options);
  await assert.rejects(f.observe(),error=>/came back/.test(error.message)&&error.windowWords.includes('«OK»'));
  assert.ok(f.answers()<=2);assert.deepEqual(f.gestures,[]);
 }
});
test('another window stays with the person',async()=>{
 for(const options of [{native:false},{answer:'other',said:'Ошибка подключения к базе данных'},{answer:Error('lost')}]){
  const f=step(options);
  await assert.rejects(f.observe(),error=>error.windowWords.includes('«OK»')&&/blocked by a mask or dialog/.test(error.message));
  assert.equal(f.answers(),options.native===false?0:1);assert.equal(f.operation.clientErrors,undefined);
 }
});
test('no click while a browser call may still run',async()=>{
 const f=step();f.operation.transportUncertain=true;await assert.rejects(f.observe());assert.equal(f.answers(),0);
});
test('the release closes the client error itself and proves the quiet graph',async()=>{
 const f=step(),proof=await releasePendingNode({operation:f.operation,channel:f.channel,
  readReceipt:async()=>({state:'completed',receipt:{operation_id:'apply:n18',action_key:'ui.act',status:'SUCCEEDED',cleanup_complete:true}})});
 assert.equal(proof.verified,true);assert.equal(proof.cleanup_complete,true);assert.equal(f.answers(),1);assert.deepEqual(f.gestures,[]);
});

const graphReader=(...replies)=>{
 let reads=0,answers=0;const answer=replies.pop();
 const adapter=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',pinned:{},answerClientError:async()=>{answers++;return answer;},
  execute:async code=>{if(code.includes('waitForFunction'))return true;reads++;const reply=replies.shift();if(reply instanceof Error)throw reply;return reply;}});
 return {adapter,reads:()=>reads,answers:()=>answers};
};
test('the scheme is read again after the client error is closed',async()=>{
 const f=graphReader(Error('page.evaluate: Error: Graph is blocked'),scheme(),{status:'closed',text});
 assert.deepEqual(await f.adapter.observe({document_id:'doc',workflow_ref:workflow},Date.now()+5000),scheme());
 assert.equal(f.reads(),2);assert.equal(f.answers(),1);
});
test('a client error that came back is named instead of a bare «Graph is blocked»',async()=>{
 const f=graphReader(Error('Graph is blocked'),scheme(),{status:'returned',text});
 await assert.rejects(f.adapter.observe({document_id:'doc',workflow_ref:workflow},Date.now()+5000),error=>/came back/.test(error.message)&&error.message.includes(text));
 assert.equal(f.reads(),1);
});

// Between the steps: the window is closed before the first look at the scheme, once for each start, inspection and release.
function between({status='closed'}={}){
 let answers=0;const log=[];
 const execute=async code=>{if(!closing(code))throw Error('Unexpected public transport');answers++;log.push('answer');
  return {status:'SUCCEEDED',action_key:'node.target.transport',action_revision:'1',phase:'observed',effect_possible:false,error:null,trace:[],
   output:{value:status==='absent'?{status}:{status,text}}};};
 return {execute,log,answers:()=>answers};
}
const names=value=>JSON.stringify(value).includes(text);
test('a step closes the client error before it starts and says so',async()=>{
 const b=between(),f=applyFixture({execute:b.execute}),source=f.drivers.verifySource;
 f.drivers.verifySource=async(...args)=>{b.log.push('source');return source(...args);};
 f.runtime.startNodeApply(request());const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(job.outcome.status,'SUCCEEDED');assert.deepEqual(b.log.slice(0,2),['answer','source']);assert.equal(b.answers(),1);
 assert.ok(names(job.outcome.output.warnings));assert.ok(f.events.some(e=>e.phase==='client_error_window'&&e.moment==='start'&&e.text===text));
});
test('no error, no sentence',async()=>{
 const b=between({status:'absent'}),f=applyFixture({execute:b.execute});
 f.runtime.startNodeApply(request());const job=await f.runtime.waitNodeApply('apply',{timeoutMs:1000});
 assert.equal(job.outcome.status,'SUCCEEDED');assert.ok(!names(job));assert.ok(!f.events.some(e=>e.phase==='client_error_window'));
});
test('the inspection and the release of a stopped step close it as well and say so',async()=>{
 const b=between({status:'absent'}),f=applyFixture({release:proved(),execute:async code=>{const reply=await b.execute(code);if(b.answers()>1)reply.output.value={status:'closed',text};return reply;}});
 const job=await stop(f,'finish');assert.equal(b.answers(),1);
 const inspected=await f.runtime.inspect({operationId:job.operation_id});
 assert.equal(b.answers(),2);assert.ok(names(inspected.output.warnings));assert.equal(inspected.output.state,'pending');
 const released=await f.runtime.recover(job.operation_id,{strategy:'abandon_operation',recoveryOperationId:'release'});
 assert.equal(b.answers(),3);assert.equal(released.output.resolution,'released_after_proof');assert.ok(names(released.output));
 // Loginom's own error settles nothing: what the stopped step did stays unconfirmed.
 assert.equal(released.output.original_outcome.status,'FAILED');assert.equal(released.output.original_outcome.effect_possible,true);
 assert.deepEqual(f.events.filter(e=>e.phase==='client_error_window').map(e=>e.moment),['inspect','release']);
});
test('a refused release names the error that came back',async()=>{
 const b=between({status:'returned'}),f=applyFixture({release:()=>{throw Error('The Loginom workspace could not be observed for release');},execute:b.execute});
 const job=await stop(f,'finish'),refused=await f.runtime.recover(job.operation_id,{strategy:'abandon_operation',recoveryOperationId:'release'});
 assert.equal(refused.error.code,'NODE_RELEASE_REFUSED');assert.match(refused.output.warnings[0],/came back/);
});
test('closing the window is no edit of a retained draft',async()=>{
 const b=between(),f=applyFixture({release:proved(),execute:b.execute,personTouched:async()=>false});
 const job=await stop(f,'finish');await f.runtime.inspect({operationId:job.operation_id});
 assert.equal(f.runtime.isEditedDraft(job.operation_id),false);
});
test('a deletion closes the client error before it starts and says so',async()=>{
 const b=between(),graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,nodes:[{ref:created,type:'imports.text',label:'Source',position:{x:1,y:1},inputs:[],outputs:[0],locked:false}],links:[],foreign_links:[]};
 const adapter={observe:async()=>{b.log.push('observe');return structuredClone(graph);},positionMatches:()=>true,reconcile:async()=>({verified:true,cleanup_complete:true}),
  mutate:async()=>{graph.nodes=[];return {status:'SUCCEEDED',cleanup_complete:true};}};
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},execute:b.execute,onRecord:async e=>e,nodeTargetAdapterFactory:()=>adapter});
 const reply=await runtime.deleteNode({operation_id:'delete',document_id:'doc',workflow_ref:workflow,node:created});
 assert.equal(reply.outcome.status,'SUCCEEDED',JSON.stringify(reply));assert.deepEqual(b.log.slice(0,2),['answer','observe']);assert.equal(b.answers(),1);
 assert.ok(names(reply.outcome.output.warnings));
});
test('a Save closes the client error before it starts and says so',async()=>{
 const page=linkPage(),b=between(),engine=saveRuntime(page,{retainedWorkspace:{},execute:async code=>{if(closing(code))return b.execute(code);b.log.push('save');return page.execute(code);}});
 const result=await engine.run('package.save_checkpoint',{path:'/user/data/packages/after-error.lgp',conflict_policy:'fail'},{operationId:'save'});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));assert.deepEqual(b.log,['answer','save','save']);
 assert.ok(names(compactActionResult(result).output.warnings));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {createActionRuntime} from '../lib/executor.mjs';

const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
const node={document_id:'doc',workflow_id:'wf',node_id:'created'},ok=()=>({verified:true,cleanup_complete:true,effect_possible:false});
const refused=code=>Error('Pinned browser capability call failed ['+code+'] (reason=dialog)');
// `where`: the step whose browser call the outage meets. `late`: what the page answers for that call once the session is back.
function fixture({where,fault,late}){
 const state={down:false,events:[],calls:[],collected:0,released:0},pin=()=>({pinned:{actions:new Map(),selectors:new Map(),pins:{}}});
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:workflow,dom_epoch:1,nodes:[],links:[],foreign_links:[]};
 const answer=(output,extra={})=>({status:'SUCCEEDED',action_key:'loginom.connection',action_revision:'1',phase:'observed',effect_possible:false,cleanup_complete:true,error:null,trace:[],output,...extra});
 const adapter={observe:async()=>structuredClone(graph),verifyWorkflow:async()=>({...ok(),status:'SUCCEEDED',document_id:'doc',workflow_ref:workflow}),
  activateWorkflow:async()=>ok(),preflight:async()=>{},positionMatches:()=>true,reconcile:async()=>ok(),
  mutate:async effect=>{graph.nodes.push({ref:node,type:'imports.text',label:'Target',position:effect.parameters.position,inputs:[],outputs:[0],locked:false});return {status:'SUCCEEDED',cleanup_complete:true};}};
 const runtime=createActionRuntime({...pin(),provenLoss:async()=>state.gone===true,
  closeLostWorkspace:async({operationId})=>{assert.equal(state.closed,undefined);state.closed=operationId;return reopen;},lastLoginomReply:()=>state.down?Date.UTC(2026,11,28,0,44):Date.now(),
  execute:async(code,options)=>{
   if(code.includes("method:'HEAD'")){if(state.gone)throw refused('LOGINOM_IDENTITY_CHANGED');state.noticed?.();return answer({reachable:!state.down});}
   if(code.includes('capability_run')){state.collected++;assert.ok(code.includes(state.runId));if(late===undefined)throw Error('MCP error -32001: Request timed out');return answer({value:late});}
   if(code.includes('gone()'))throw refused('LOGINOM_DISCONNECTED');
   if(!/read\(\)|gesture\(/.test(code))return answer({value:{status:'absent'}});
   state.calls.push(code);state.runId=options.runId;state.down=true;
   if(['back','gone'].includes(fault)){
    // The outage lasts until the watch has noticed it, and is over before the step ends, with the session or without it.
    await new Promise(resolve=>{state.noticed=resolve;});state.down=false;state.gone=fault==='gone';
   }
   throw fault==='refused'?refused('LOGINOM_DISCONNECTED'):Error('MCP error -32001: Request timed out');},
  nodeTargetAdapterFactory:()=>adapter,nodeApplyHandlers:new Map([['imports.text',{revision:'1',modes:['test'],validate:()=>{},configure:async()=>ok()}]]),
  nodeApplyDriverFactory:({operation,execute,receiptOptions})=>{state.operation=operation;
   const call=async code=>{try{return await execute(code,{timeout:20000});}catch(error){operation.transportUncertain=true;operation.cleanupConfirmed=false;throw error;}};
   return {verifySource:async()=>ok(),mapPorts:async()=>ok(),verifyContinuation:async()=>true,
    openWizard:async()=>{if(where==='wizard'){operation.receiptTrail=[operation.lastReceipt={id:'apply:n1',operation_id:'apply:n1',action_key:'ui.act',signature:'a'}];
     receiptOptions('apply:n2','ui.act','b');await call('async page=>gesture("apply:n2")');}return {...ok(),wizard_open:true};},
    finish:async()=>({...ok(),mode:'execute',settings_applied:true,execution_id:'run',execution_started:true}),waitExecution:async()=>({...ok(),status:'completed',execution_id:'run'}),
    readOutput:async()=>{operation.portReadCleanupComplete=false;try{return await call('async page=>read()');}finally{if(fault==='cleanup')await call('async page=>gone()').catch(()=>{});}},
    releasePending:async()=>{if(operation.transportUncertain||operation.portReadCleanupComplete===false)throw Error('The last browser call has not confirmed completion');state.released++;return {...ok(),node_context:node,cleanup:{wizard_closed:false,read_view_restored:false,views_returned:false}};}};},
  onRecord:async event=>{state.events.push(event);return event;}});
 const request={operation_id:'apply',contract_revision:'1.0.0',document_id:'doc',workflow_ref:workflow,target:{kind:'new',type:'imports.text',label:'Target',position:{x:320,y:280}},
  inputs:[],mode:'test',parameters:{},mappings:[],finish:'execute',read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const recover=id=>runtime.recover('apply',{strategy:'abandon_operation',recoveryOperationId:id});
 return {state,runtime,request,recover,async stop(){runtime.startNodeApply(request);return (await runtime.waitNodeApply('apply',{timeoutMs:5000})).outcome;}};
}
const lostSentence=/^Нет связи с Loginom с \d\d:\d\d\. Ничего не сломано/;

test('a step that met the outage says so in its own code and names the way on',async()=>{
 const f=fixture({where:'read'}),outcome=await f.stop();
 assert.equal(outcome.status,'AMBIGUOUS',JSON.stringify(outcome));assert.equal(outcome.error.code,'LOGINOM_CONNECTION_LOST');assert.match(outcome.error.message,lostSentence);
 assert.match(outcome.error.cause.message,/Request timed out|Нет связи/);assert.equal(outcome.output.next_step.tool,'dock_operation_recover');
 const seen=await f.runtime.inspect({operationId:'apply'});
 assert.equal(seen.output.connection.status,'lost');assert.deepEqual(seen.output.next_steps.map(s=>s.tool),['dock_operation_recover']);
});
for(const [fault,code,sentence] of [['back','LOGINOM_CONNECTION_LOST',/^Связь с Loginom пропадала с \d\d:\d\d до \d\d:\d\d, шаг прервался/],
 ['gone','LOGINOM_SESSION_LOST',/^Loginom закрыл прежний сеанс этого окна: изменения .* потеряны/]])test('a step broken off by an outage that is over says so: '+fault,async t=>{
 t.mock.timers.enable({apis:['setTimeout','Date'],now:Date.UTC(2026,11,28,1)});const f=fixture({where:'read',fault}),turns=async until=>{for(let i=0;i<300&&!until();i++)await new Promise(setImmediate);};
 f.runtime.startNodeApply(f.request);await turns(()=>f.state.noticed);t.mock.timers.tick(10000);
 await turns(()=>f.runtime.nodeApplyStatus('apply').state==='settled');
 const {outcome}=f.runtime.nodeApplyStatus('apply');assert.equal(outcome.error.code,code);
 assert.match(outcome.error.message,sentence);assert.match(outcome.error.cause.message,/timed out|Нет связи/);
});
test('a read whose answer was lost is released once the page has finished it, and is not repeated',async()=>{
 const f=fixture({where:'read',late:{verified:true,cleanup_complete:true,output:{}}});await f.stop();f.state.down=false;
 const result=await f.recover('release');assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.deepEqual([f.state.calls.length,f.state.collected,f.state.released],[1,1,1]);assert.equal(f.runtime.hasUnsettledWork(),false);
});
test('a cleanup that the guard refused does not vouch for the read before it',async()=>{
 const f=fixture({where:'read',fault:'cleanup'});await f.stop();f.state.down=false;
 await assert.rejects(f.recover('release'),/last browser call is unconfirmed/);assert.deepEqual([f.state.collected,f.state.released],[1,0]);
});
test('a read that the page has not finished keeps the step until it does',async()=>{
 const f=fixture({where:'read'});await f.stop();f.state.down=false;
 await assert.rejects(f.recover('release'),/last browser call is unconfirmed/);assert.equal(f.state.released,0);assert.equal(f.runtime.hasUnsettledWork(),true);
 const seen=await f.runtime.inspect({operationId:'apply'});assert.match(seen.output.next_steps[0].instruction,/inspect it again in a minute/);
});
test('a gesture that the guard refused did not run: the receipt before it is the last one',async()=>{
 const f=fixture({where:'wizard',fault:'refused'}),outcome=await f.stop();assert.equal(outcome.error.code,'LOGINOM_CONNECTION_LOST');
 f.state.down=false;const result=await f.recover('release');assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.equal(f.state.operation.lastReceipt.id,'apply:n1');assert.deepEqual([f.state.calls.length,f.state.collected],[1,0]);
});
for(const [name,id,released] of [['its own receipt','apply:n2',1],['a foreign receipt','other',0]])test('a gesture whose reply was lost is judged by '+name,async()=>{
 const f=fixture({where:'wizard',late:{status:'SUCCEEDED',operation_id:id,action_key:'ui.act',cleanup_complete:true,effect_possible:true}});await f.stop();f.state.down=false;
 await f.recover('release').catch(()=>{});assert.equal(f.state.released,released);assert.equal(f.state.calls.length,1);
});
const reopen={tool:'dock_prepare',arguments:{intent:'open_package',package_path:'/user/Продажи.lgp'},instruction:'open it'};
test('a step whose workspace is gone is closed, and the way on is the last saved file',async()=>{
 const f=fixture({where:'read'});await f.stop();f.state.gone=true;
 const seen=await f.runtime.inspect({operationId:'apply'});assert.equal(seen.output.connection.status,'session_lost');assert.match(seen.output.connection.message,/изменения .* потеряны/);
 assert.deepEqual(seen.output.next_steps.map(step=>step.tool),['dock_operation_recover']);assert.equal(f.runtime.hasUnsettledWork(),true);assert.equal(f.state.closed,undefined);
 const result=await f.recover('release');assert.deepEqual([result.status,result.output.resolution,result.next_step],['SUCCEEDED','workspace_lost',reopen]);
 assert.equal(result.output.original_outcome.error.code,'LOGINOM_SESSION_LOST');assert.equal(result.output.original_outcome.effect_possible,false);
 assert.deepEqual([f.state.closed,f.state.released,f.state.calls.length,f.runtime.hasUnsettledWork()],['apply',0,1,false]);
 assert.deepEqual(await f.recover('release'),result,'a repeated call gets the same answer');assert.equal(f.state.closed,'apply');
});
test('a session that is not proved lost closes nothing',async()=>{
 const f=fixture({where:'read'});await f.stop();f.state.down=false;await assert.rejects(f.recover('release'),/last browser call is unconfirmed/);
 assert.equal(f.state.closed,undefined);assert.equal(f.runtime.hasUnsettledWork(),true);
});

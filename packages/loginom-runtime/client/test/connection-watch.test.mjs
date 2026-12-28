import test from 'node:test';
import assert from 'node:assert/strict';
import {createConnectionWatch,sessionLossCode} from '../lib/connection-recovery.mjs';

const minute=60000,start=Date.UTC(2026,11,28,0,44,31);
const refusal=(code,detail)=>Error('Pinned browser capability call failed ['+code+']'+(detail?' (reason='+detail+')':''));
// The window of Loginom and its clock. `down`: from when to when the server cannot be reached.
function loginom(t,{down=[Infinity,Infinity],answers=()=>true,probe,provenLoss}={}){
 t.mock.timers.enable({apis:['setTimeout','Date'],now:start});
 const seen={probes:[],reply:start},at=()=>Date.now()-start,reachable=()=>at()<down[0]||at()>=down[1];
 const watch=createConnectionWatch({now:()=>Date.now(),provenLoss,lastReply:()=>{if(reachable()&&answers())seen.reply=Date.now();return seen.reply;},
  execute:async code=>{assert.match(code,/method:'HEAD'/);seen.probes.push(at());if(probe)return probe(at());return {status:'SUCCEEDED',output:{reachable:reachable()}};}});
 const run=async(promise,ms)=>{let done;promise.then(value=>{done={value};},error=>{done={error};});
  for(let passed=0;passed<ms&&!done;passed+=1000){t.mock.timers.tick(1000);for(let i=0;i<12;i++)await Promise.resolve();}
  return done;};
 return {watch,seen,run,at};
}
const after=(ms,value)=>new Promise(resolve=>setTimeout(resolve,ms,value));

test('while Loginom keeps answering nothing is asked, however long the call lasts',async t=>{
 const f=loginom(t);assert.deepEqual(await f.run(f.watch.during(()=>after(4*minute,'read')),5*minute),{value:'read'});assert.deepEqual(f.seen.probes,[]);
});
test('a silent but reachable Loginom is only slow',async t=>{
 const f=loginom(t,{answers:()=>false});assert.deepEqual(await f.run(f.watch.during(()=>after(3*minute,'read')),4*minute),{value:'read'});
 assert.ok(f.seen.probes.length>0&&f.seen.probes.length<=18,f.seen.probes.join());assert.equal(f.watch.since(),null);
});
test('an outage of five minutes is waited out and the call goes on by itself',async t=>{
 const f=loginom(t,{down:[0,5*minute]});let calls=0;
 // Loginom finishes the waiting request once its session is back.
 const call=()=>{calls++;return after(5*minute+20000,'read');};
 const done=f.run(f.watch.during(call),7*minute);await after(0);assert.deepEqual(await done,{value:'read'});assert.equal(calls,1);assert.equal(f.watch.since(),null);
 assert.ok(f.watch.outageSince(start).to>=start+5*minute);assert.equal(f.watch.outageSince(Date.now()+1),null,'a step begun later has nothing to do with it');
});
test('a connection that stays away ends the call with its own code and one sentence for the person',async t=>{
 const f=loginom(t,{down:[0,Infinity]}),{error}=await f.run(f.watch.during(()=>new Promise(()=>{})),8*minute);
 assert.equal(error.code,'LOGINOM_CONNECTION_LOST');assert.ok(f.at()<=6*minute+30000,'ended after '+f.at());
 const clock=new Date(start).toLocaleTimeString('ru-RU',{hour:'2-digit',minute:'2-digit'});
 assert.ok(error.message.startsWith('Нет связи с Loginom с '+clock+'. Ничего не сломано'),error.message);assert.ok(error.message.length<=240);
});
test('the deadline of the step ends the wait earlier and keeps its own reason as the cause',async t=>{
 const f=loginom(t,{down:[0,Infinity]}),late=Error('MCP error -32001: Request timed out');
 const {error}=await f.run(f.watch.during(()=>after(2*minute).then(()=>{throw late;})),3*minute);
 assert.equal(error.code,'LOGINOM_CONNECTION_LOST');assert.equal(error.cause,late);
});
test('a window that came back without its session ends the call at once',async t=>{
 const f=loginom(t,{down:[0,2*minute],probe:ms=>{if(ms<2*minute)return {status:'SUCCEEDED',output:{reachable:false}};throw refusal('LOGINOM_IDENTITY_CHANGED');}});
 const {error}=await f.run(f.watch.during(()=>new Promise(()=>{})),5*minute);assert.equal(error.code,'LOGINOM_SESSION_LOST');assert.match(error.message,/изменения после последнего сохранения пакета потеряны/);
 assert.ok(f.at()<2*minute+20000,String(f.at()));
});
test('a call that the guard refused did not start',async t=>{
 const f=loginom(t),{error}=await f.run(f.watch.during(async()=>{throw refusal('LOGINOM_DISCONNECTED','dialog');}),1000);
 assert.equal(error.notStarted,true);assert.match(error.message,/LOGINOM_DISCONNECTED/);assert.notEqual(f.watch.since(),null);
});
test('any other failure stays what it was',async t=>{
 const f=loginom(t),other=Error('Observed control is detached'),{error}=await f.run(f.watch.during(async()=>{throw other;}),1000);
 assert.equal(error,other);assert.equal(error.notStarted,undefined);
});
test('before a release a short outage is waited out, a long one is named, a reloaded window is told apart',async t=>{
 const back=loginom(t,{down:[0,30000]});assert.deepEqual(await back.run(back.watch.restored({waitMs:minute}),2*minute),{value:'here'});assert.ok(back.at()>=30000);
 t.mock.timers.reset();const away=loginom(t,{down:[0,Infinity]});assert.deepEqual(await away.run(away.watch.restored({waitMs:minute}),2*minute),{value:'lost'});assert.ok(away.at()<=minute);
 t.mock.timers.reset();const gone=loginom(t,{probe:async()=>{throw refusal('LOGINOM_IDENTITY_CHANGED');}});assert.deepEqual(await gone.run(gone.watch.restored(),1000),{value:'gone'});
});
test('without the time of the last reply nothing is judged',async()=>{
 const watch=createConnectionWatch({execute:()=>assert.fail('nothing to ask')});
 assert.equal(await watch.during(async()=>'read'),'read');assert.equal(await watch.look(),'here');assert.equal(await watch.restored(),'here');
});

test('a dead window whose server answers is no outage: the call ends at once and nothing waits for a return',async t=>{
 const f=loginom(t,{answers:()=>false,probe:()=>{throw refusal('LOGINOM_DISCONNECTED','dialog');},provenLoss:async()=>true});
 const {error}=await f.run(f.watch.during(()=>new Promise(()=>{})),5*minute);assert.equal(error.code,'LOGINOM_SESSION_LOST');assert.ok(f.at()<20000,String(f.at()));
 assert.equal(await f.watch.look({force:true}),'gone');
});
test('a changed window is not called lost while the loss is not proved',async t=>{
 const f=loginom(t,{probe:()=>{throw refusal('LOGINOM_IDENTITY_CHANGED');},provenLoss:async()=>false});assert.equal(await f.watch.look({force:true}),null);
});

// The page of Loginom as the proof sees it. `later`: how it looks the second time.
async function loss({form={FMapTree:{FServerConnection:{Connected:false}}},login=false,document_id='doc',reloaded=false,answer={ok:true},owner,later}={}){
 const state={form,login,asked:0,pressed:0},app={get FMainForm(){return state.form;}};
 const page={evaluate:async(run,input)=>{
  const saved=['bg','document','location','performance','fetch','setTimeout','__loginomDockPreparationV1'].map(key=>[key,Object.getOwnPropertyDescriptor(globalThis,key)]);
  const set=(key,value)=>Object.defineProperty(globalThis,key,{value,configurable:true,writable:true});
  try{
   set('bg',{app:{Application:{FInstance:app}}});set('location',{origin:'https://loginom.example',href:'https://loginom.example/app/'});
   set('document',{querySelector:selector=>({checkVisibility:()=>selector==='[data-tid="LoginForm;Login;edtUsername"]'&&state.login,click:()=>{state.pressed++;}})});set('performance',{getEntriesByType:()=>[{type:reloaded?'reload':'navigate'}]});
   set('__loginomDockPreparationV1',{id:document_id,connectionGuard:new Map(owner?[['s',{connection:owner}]]:[])});
   set('fetch',async()=>{state.asked++;if(!answer)throw Error('offline');return answer;});set('setTimeout',done=>{Object.assign(state,later);done();});
   return await run(input);
  }finally{for(const [key,descriptor] of saved)if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];}
 }};
 const outcome=await (0,eval)('('+sessionLossCode({origin:'https://loginom.example',document_id:'doc'})+')')(page);return {...outcome,asked:state.asked,pressed:state.pressed};
}
const closed=flags=>({FReconnecting:false,OfferReconnect(){throw Error('the proof opens nothing');},...flags,FMapTree:{FServerConnection:{Connected:false}}}),alive={FReconnecting:false,FMapTree:{FServerConnection:{Connected:true}}};
for(const [name,options,lost] of [
 ['the server closed it in good order without a reason',{form:closed()},'closed'],
 ['signed out by its own reconnect',{form:null,login:true},'signed_out'],
 ['signed out, and the sign-in page is not drawn yet',{form:null,later:{login:true}},'signed_out'],
 ['a page without a form and without a sign-in',{form:null},null],
 ['another sign-in took the session',{form:closed({FDisconnectedByLogin:true})},'other_sign_in'],
 ['an administrator closed it',{form:closed({FDisconnectedByDispatcher:true})},'administrator'],
 ['it stood idle for too long',{form:closed({FDisconnectedByIdleTimeout:true})},'idle'],
 ['the person signed in again in the same window',{form:alive,owner:{}},'signed_in_again'],
 ['the window was reloaded',{form:alive,document_id:'other',reloaded:true},'reloaded'],
 ['the session is alive',{form:alive},null],
 ['Loginom still offers to restore it',{form:closed({FReconnecting:true})},null],
 ['the server does not answer',{form:null,login:true,answer:null},null],
 ['the server answers with an error',{form:null,login:true,answer:{ok:false}},null],
 ['it came back between the two looks',{form:closed(),later:{form:alive}},null],
 ['a foreign document that nobody reloaded',{form:alive,document_id:'other'},null],
])test('the loss of a session is proved by two looks: '+name,async()=>{
 const seen=await loss(options);assert.equal(seen.lost,lost);assert.equal(seen.asked,options.form===alive&&!lost||options.form?.FReconnecting?0:1);
 assert.equal(seen.alive,(options.later?.form??options.form)===alive);assert.equal(seen.pressed,0,'the proof only reads');
});

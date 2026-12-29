import test from 'node:test';
import assert from 'node:assert/strict';
import {createContext,runInContext} from 'node:vm';
import {createRequire} from 'node:module';
import {keepLargeFunctions,withCodeLibrary} from '../lib/browser-code-library.mjs';
import {runBrowserCapability} from '../lib/browser-unload-dialog.mjs';
import {parseCapabilityResult,withBrowserReceipt} from '../lib/executor.mjs';
import {makeWorkspaceUiCode,workspaceUiCapability} from '../lib/workspace-ui.mjs';

const text=(value,isError)=>({content:[{type:'text',text:value}],...(isError?{isError}:{})});
// The browser server compiles every program in a new context and answers with its result as JSON.
function server(){
  const state={page:{},texts:[],refuse:false};
  state.client={async callTool({name,arguments:args}){
    if(name!=='browser_run_code_unsafe')return text('### Page\n');
    state.texts.push(args.code);
    if(state.refuse&&args.code.includes("return 'kept'"))return text('### Error\nTool "browser_run_code_unsafe" does not handle the modal state.',true);
    return runInContext('('+args.code+')',createContext({}))(state.page).then(value=>text('### Result\n'+JSON.stringify(value)),error=>text('### Error\n'+error,true));
  }};
  return state;
}
async function gesture(page,task){page.done=(page.done??0)+1;return {status:'SUCCEEDED',action_key:'ui.act',action_revision:'1',operation_id:task.id,phase:'done',
  effect_possible:true,cleanup_complete:true,output:{seen:task.id},error:null,trace:[]};}
const code=id=>`async page=>(${gesture.toString()})(page, ${JSON.stringify({id})})`;

// Finding 108, 27.12.2026: the process of a conversation held 3 GB after an hour and died after two and a half.
test('a function goes to the browser server once per page, later calls carry only their arguments',async()=>{
  const f=server(),client=withCodeLibrary(f.client,[gesture]);
  for(const id of ['a','b','c'])assert.equal(parseCapabilityResult(await runBrowserCapability(client,code(id),{timeout:2000})).output.seen,id);
  assert.equal(f.page.done,3);
  assert.equal(f.texts.filter(t=>t.includes(gesture.toString())).length,1);
  // Another page: the call that found no functions there had not started.
  f.page={};assert.equal(parseCapabilityResult(await runBrowserCapability(client,code('d'),{timeout:2000})).output.seen,'d');
  assert.equal(f.page.done,1);assert.equal(f.texts.filter(t=>t.includes(gesture.toString())).length,2);
});
test('a page that cannot take the function runs the full program once',async()=>{
  const f=server(),client=withCodeLibrary(f.client,[gesture]);f.refuse=true;
  assert.equal(parseCapabilityResult(await runBrowserCapability(client,code('a'),{timeout:2000})).output.seen,'a');
  assert.equal(f.page.done,1);
  f.refuse=false;await runBrowserCapability(client,code('b'),{timeout:2000});assert.equal(f.page.done,2);
  assert.equal(f.texts.at(-1).includes(gesture.toString()),false);
});
test('an observation of the workspace is a short program after the first one',async()=>{
  const f=server(),client=withCodeLibrary(f.client,[workspaceUiCapability]),options={mode:'observe',expected_origin:'http://example.test',expected_build:'7.4.2'};
  for(const operation_id of ['a','b'])await client.callTool({name:'browser_run_code_unsafe',arguments:{code:makeWorkspaceUiCode({...options,operation_id})}}).catch(()=>{});
  assert.ok(f.texts[0].length>400000);assert.ok(f.texts.slice(1).every(t=>t.length<60000),f.texts.map(t=>t.length).join());
});
test('the requests that the browser server collects are dropped, a page without them is left alone',async()=>{
  const f=server(),client=withCodeLibrary(f.client,[gesture]),tab={_requests:Array(300).fill({}),_recentEventEntries:Array(500).fill({})};
  await client.callTool({name:'browser_run_code_unsafe',arguments:{code:code('a')}});
  f.page[Symbol('tabSymbol')]=tab;await client.callTool({name:'browser_run_code_unsafe',arguments:{code:code('b')}});
  assert.deepEqual([tab._requests.length,tab._recentEventEntries.length,f.page.done],[0,0,2]);
});
test('a receipt on the page is text: an object of its program would keep the whole program',async()=>{
  const f=server(),options={receipt_namespace:'n',receipt_id:'g1',receipt_signature:'s',operation_id:'g1'};
  const perform=withBrowserReceipt(`(${gesture.toString()})(page,{id:"g1"})`,options),call=async c=>parseCapabilityResult(await f.client.callTool({name:'browser_run_code_unsafe',arguments:{code:c}}));
  const first=await call(perform);assert.deepEqual(await call(perform),first);assert.equal(f.page.done,1);
  const ledger=f.page[Symbol.for('loginom-dock.operation-receipts.v1')];
  assert.deepEqual([...ledger.values()].map(value=>typeof value),['string']);
  assert.deepEqual((await call(withBrowserReceipt('null',{...options,receipt_read:true}))).output,{state:'completed',receipt:first});
  assert.equal((await call(withBrowserReceipt('null',{...options,receipt_read:true,receipt_signature:'other'}))).output.state,'identity_mismatch');
});

// 29.12.2026: every reading of the screen sent the Loginom window the same 436 KB function, the browser library parsed it and the window
// compiled it again. On an older processor that was a third of a step.
const large=`/*${'x'.repeat(20000)}*/`,reader=(0,eval)(`(async ({add,node}={})=>{${large}
  globalThis.started=(globalThis.started??0)+1;if(add==='fail')throw Error('own failure '+add);
  return {sum:(add??0)+1,started:globalThis.started,title:document.title,...(node?{tag:node.tagName}:{})};})`);
async function browserPage(t){
  const {chromium}=createRequire(import.meta.url)('playwright-core'),browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,args:['--no-sandbox']});
  t.after(()=>browser.close());const page=await browser.newPage();await page.setContent('<title>one</title><p id=a>');
  const sent=[],through=name=>{const call=page[name].bind(page);page[name]=(fn,arg)=>{sent.push(String(fn).length);return call(fn,arg);};};through('evaluate');through('evaluateHandle');
  keepLargeFunctions(page);keepLargeFunctions(page);return {page,sent};
}
const skip=process.env.LOGINOM_DOCK_TEST_BROWSER?false:'needs a browser';
test('a large function goes to the window once, each call carries its argument',{skip},async t=>{
  const {page,sent}=await browserPage(t);
  for(let i=1;i<=4;i++)assert.deepEqual(await page.evaluate(reader,{add:i}),{sum:i+1,started:i,title:'one'});
  assert.equal(sent.filter(n=>n>20000).length,1);
  assert.equal((await page.evaluate(reader)).sum,1);
  assert.equal((await page.evaluate(reader,{node:await page.$('#a')})).tag,'P');
  // Two at once share one sending; a small function and a text go as before.
  const twin=(0,eval)('('+String(reader).replace('own failure','twin failure')+')');await Promise.all([page.evaluate(twin,{add:1}),page.evaluate(twin,{add:2})]);
  assert.equal(sent.filter(n=>n>20000).length,2);
  assert.equal(await page.evaluate(x=>x*2,4),8);assert.equal(await page.evaluate('1+1'),2);
});
test('a failure inside a large function is its own and is not run again',{skip},async t=>{
  const {page}=await browserPage(t);
  await assert.rejects(page.evaluate(reader,{add:'fail'}),/page\.evaluate: Error: own failure fail/);
  assert.equal(await page.evaluate('started'),1);
});
test('a failure of the page that reads like a lost reference is not run again',{skip},async t=>{
  const {page}=await browserPage(t);
  for(const [i,words] of ['JSHandle is disposed!','JSHandles can be evaluated only in the context they were created!','no object with guid handle@1','arg.handles[0]: no object with guid handle@1'].entries()){
    const fn=(0,eval)(`(()=>{${large} globalThis.runs=(globalThis.runs??0)+1;throw Error(${JSON.stringify(words)});})`);
    await assert.rejects(page.evaluate(fn),error=>error.message.includes(words));assert.equal(await page.evaluate('runs'),i+1);
  }
});
test('a changed address without a new document sends no function again',{skip},async t=>{
  const {page,sent}=await browserPage(t);let moved=0;page.on('framenavigated',()=>moved++);
  await page.route('http://example.test/**',route=>route.fulfill({contentType:'text/html',body:'<title>one</title>'}));await page.goto('http://example.test/');
  for(let i=0;i<5;i++){await page.evaluate(reader,{add:1});await page.evaluate(n=>history.replaceState(null,'','/'+n),i);await page.waitForTimeout(20);}
  assert.equal(moved,6);
  assert.equal(sent.filter(n=>n>20000).length,1);
});
test('another document gets the function again, and a call that lost it runs once',{skip},async t=>{
  const {page,sent}=await browserPage(t);
  await page.evaluate(reader,{add:1});await page.goto('data:text/html,<title>two</title>');
  assert.deepEqual(await page.evaluate(reader,{add:1}),{sum:2,started:1,title:'two'});
  // The reference is lost without a navigation that was noticed.
  for(const handle of page[Symbol.for('loginom-dock.page-functions.v1')].values())await (await handle).dispose();
  assert.deepEqual(await page.evaluate(reader,{add:5}),{sum:6,started:2,title:'two'});
  assert.deepEqual(await page.evaluate(reader,{add:5}),{sum:6,started:3,title:'two'});
  assert.ok(sent.filter(n=>n>20000).length<=4);
});
test('a page that cannot keep a function gets its text',async()=>{
  const calls=[],page={mainFrame:()=>null,on(){},evaluateHandle:async()=>{throw Error('refused');},evaluate:async(fn,arg)=>{calls.push(String(fn).length);return arg;}};
  keepLargeFunctions(page);assert.equal(await page.evaluate(reader,7),7);assert.equal(await page.evaluate(reader,8),8);
  assert.ok(calls.length===2&&calls.every(n=>n>20000));
});
test('the browser server prepares the page together with the first function',async()=>{
  const f=server(),client=withCodeLibrary(f.client,[gesture]);f.page={mainFrame:()=>null,on(){},evaluate:async()=>1,evaluateHandle:async()=>1};
  await runBrowserCapability(client,code('a'),{timeout:2000});assert.ok(f.page[Symbol.for('loginom-dock.page-functions.v1')]);
});

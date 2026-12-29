import test from 'node:test';
import assert from 'node:assert/strict';
import {createContext,runInContext} from 'node:vm';
import {withCodeLibrary} from '../lib/browser-code-library.mjs';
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

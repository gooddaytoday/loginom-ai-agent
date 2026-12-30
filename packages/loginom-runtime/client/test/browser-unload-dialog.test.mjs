import test from 'node:test';
import assert from 'node:assert/strict';
import {createContext,runInContext} from 'node:vm';
import {collectRunCode,runBrowserCapability} from '../lib/browser-unload-dialog.mjs';
import {parseCapabilityResult} from '../lib/executor.mjs';

const outcome=id=>({status:'SUCCEEDED',action_key:'ui.act',action_revision:'1',operation_id:id,phase:'done',
  effect_possible:true,cleanup_complete:true,output:{},error:null,trace:[]});
const text=(value,isError)=>({content:[{type:'text',text:value}],...(isError?{isError}:{})});
const modal=kind=>text(`### Page\n- Page URL: https://loginom.example/app/\n### Modal state\n- ["${kind}" dialog with message ""]: can be handled by browser_handle_dialog`);

// The Playwright server answers as soon as a dialog appears; the submitted code keeps running on the same page.
function fixture({open=null,during=[],kind='beforeunload'}={}) {
  const page={},calls=[],state={open,clicks:0};let notify;
  const show=()=>{state.open=kind;notify?.();};
  page.click=async()=>{state.clicks++;for(const at of during)if(at===state.clicks)show();
    while(state.open)await new Promise(r=>setTimeout(r,2));};
  return {page,calls,state,browser:{async callTool({name,arguments:args}) {
    calls.push(name);
    if(name==='browser_handle_dialog'){
      if(!state.open)return text('### Error\nError: No dialog visible',true);
      assert.deepEqual(args,{accept:false});state.open=null;return text('### Page\n');
    }
    if(state.open)return modal(state.open);
    const dialog=new Promise(resolve=>{notify=()=>resolve(modal(state.open));});
    // The server runs submitted code in an empty VM context: no timers and no Node globals.
    const run=runInContext('('+args.code+')',createContext({}))(page).then(value=>text('### Result\n'+JSON.stringify(value)),error=>text('### Error\n'+error,true));
    return Promise.race([run,dialog]);
  }}};
}
const step=`async page=>{await page.click();return ${JSON.stringify(outcome('step'))};}`;

test('a leave-page dialog during a step is declined and the same step delivers its result once',async()=>{
  const f=fixture({during:[1]}),declined=[];
  const response=await runBrowserCapability(f.browser,step,{timeout:2000},{onDeclined:event=>{declined.push(event);}});
  assert.equal(parseCapabilityResult(response).operation_id,'step');
  assert.equal(f.state.clicks,1);
  assert.equal(f.state.open,null);
  assert.deepEqual(declined,[{started:true}]);
});

test('a dialog left open before the step is declined first and the step still runs exactly once',async()=>{
  const f=fixture({open:'beforeunload'}),declined=[];
  const response=await runBrowserCapability(f.browser,step,{timeout:2000},{onDeclined:event=>{declined.push(event);}});
  assert.equal(parseCapabilityResult(response).operation_id,'step');
  assert.equal(f.state.clicks,1);
  assert.deepEqual(declined,[{started:false}]);
});

test('a step that fails after the dialog keeps its own error',async()=>{
  const f=fixture({during:[1]});
  const response=await runBrowserCapability(f.browser,"async page=>{await page.click();throw Error('step failed');}",{timeout:2000});
  assert.throws(()=>parseCapabilityResult(response),/Pinned browser capability call failed/);
  assert.equal(f.state.clicks,1);
});

test('any other dialog is left to its owner and the step stays uncertain',async()=>{
  const f=fixture({during:[1],kind:'confirm'});
  const response=await runBrowserCapability(f.browser,step,{timeout:2000});
  assert.throws(()=>parseCapabilityResult(response),/returned no typed result/);
  assert.deepEqual(f.calls,['browser_run_code_unsafe']);
  f.state.open=null;
});

test('a page that keeps asking to leave ends uncertain without repeating the step',async()=>{
  const f=fixture({during:[1]}),decline=f.browser.callTool;
  f.browser.callTool=async request=>{const reply=await decline(request);if(request.name==='browser_handle_dialog')f.state.open='beforeunload';return reply;};
  const response=await runBrowserCapability(f.browser,step,{timeout:2000});
  assert.throws(()=>parseCapabilityResult(response),/returned no typed result/);
  assert.equal(f.state.clicks,1);
  f.state.open=null;
});

test('a run named by its caller outlives the checks made since, and its late result is collected',async()=>{
  const f=fixture(),slow='async page=>page.answer',late=outcome('read');let answer;
  f.page.answer=new Promise(resolve=>{answer=resolve;});
  const pending=runBrowserCapability(f.browser,slow,{runId:'read'});answer(late);await pending;
  for(let i=0;i<12;i++)await runBrowserCapability(f.browser,step,{});
  const response=await runBrowserCapability(f.browser,collectRunCode('read'),{});
  assert.equal(parseCapabilityResult(response).operation_id,'read');
});

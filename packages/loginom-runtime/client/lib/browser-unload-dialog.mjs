import {randomUUID} from 'node:crypto';

// Playwright MCP answers as soon as a dialog appears, while the submitted code
// keeps running. The run is therefore retained on the Playwright Page, outside
// the web application, so its own result can be collected afterwards.
// Runs named by their caller are kept apart: the checks made since would push out the one that is asked for later.
const store=named=>`page[Symbol.for('loginom-dock.capability-runs.v1${named?'.named':''}')]`;
const retained=(id,code,named)=>`async page=>{
  const runs=${store(named)}??=new Map();
  const run=Promise.resolve().then(()=>(${code})(page)),entry={run,settled:false};
  for(const [key,value] of runs){if(runs.size<8)break;if(value.settled)runs.delete(key);}
  runs.set(${JSON.stringify(id)},entry);
  run.then(()=>{entry.settled=true;},()=>{entry.settled=true;});
  return run;
}`;
const collect=(id,named)=>`async page=>{
  const entry=${store(named)}?.get(${JSON.stringify(id)});
  return entry?entry.run:{capability_run:'not_started'};
}`;
// The result of a call whose reply was no longer waited for. The page still holds it, and it may have ended since.
export const collectRunCode=id=>collect(id,true);
const body=response=>(response?.content??[]).filter(block=>block.type==='text'&&typeof block.text==='string').map(block=>block.text).join('\n');
const leavePageDialog=response=>{
  const dialogs=body(response).split(/(?:^|\n)### Modal state\n/)[1]?.match(/^- \["[a-z]+" dialog with message /gm);
  return dialogs?.length===1&&dialogs[0].startsWith('- ["beforeunload" ');
};
const notStarted=response=>/^### Result\n\{"capability_run":"not_started"\}(?:\n|$)/.test(body(response));

// A request to leave the Loginom page must not end the agent's work: decline it,
// stay on the page and wait for the same run. The code is submitted again only
// when the page proves that the first submission never started.
export async function runBrowserCapability(browser,code,{runId,...options}={},{onDeclined,now=Date.now}={}) {
  const id=runId??randomUUID(),until=now()+(options.timeout??60000);
  const call=(name,args)=>browser.callTool({name,arguments:args},undefined,{...options,timeout:Math.max(1,until-now())});
  const submit=()=>call('browser_run_code_unsafe',{code:retained(id,code,!!runId)});
  let response=await submit(),reported=false;
  for(let attempt=0;attempt<5&&leavePageDialog(response)&&now()<until;attempt++) {
    await call('browser_handle_dialog',{accept:false});
    const next=await call('browser_run_code_unsafe',{code:collect(id,!!runId)});
    const started=!notStarted(next);
    if(!reported&&!leavePageDialog(next)){reported=true;await onDeclined?.({started});}
    response=started?next:await submit();
  }
  return response;
}

import assert from 'node:assert/strict';
import test from 'node:test';
import {chromium} from 'playwright-core';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

test('SCN-03 exposes a dedicated, prepared user-profile operation for removing one data link', () => {
  const operation = findStudioOp('dock_scenario_link_remove');
  assert.ok(operation, 'The user profile has no operation to remove just the observed scenario link');
  assert.equal(operation.enabled({userProfile:true}), true);
  assert.equal(operation.enabled({userProfile:false}), false);
  assert.equal(operation.tool.annotations.destructiveHint, true);
  assert.deepEqual(operation.tool.inputSchema.required, ['operation_id', 'document_id', 'workflow_id', 'link_tid']);
});

const origin='http://scenario.test';
const prefix='MF;TF-1';
const request={operation_id:'remove-link',document_id:'document',workflow_id:'workflow',
  link_tid:prefix+';Graph;Сортировка|Output_Data-0|Фильтр_строк|Input_Data-0'};

async function fixture(t,variant,tabPrefix=prefix,customNodes={from:'Сортировка',to:'Фильтр_строк'}) {
  const linkTid=`${prefix};Graph;${customNodes.from}|Output_Data-0|${customNodes.to}|Input_Data-0`;
  const req={...request,link_tid:linkTid};
  const workflow={workflow_id:req.workflow_id,tab_tid:'scenario-tab',prefix:tabPrefix,
    navigation_path:[{tid:tabPrefix+';cnrNaviMode;b.s_1',label:'Сценарий'}]};
  const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox:true,args:['--no-proxy-server']});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',body:`<!doctype html>
    <div class="x-tab-active" data-tid="${workflow.tab_tid}">Package</div>
    <div data-tid="${workflow.navigation_path[0].tid}">Сценарий</div>
    <div data-tid="${tabPrefix};ModelForm">
    <div data-tid="${tabPrefix};ModelForm;tlbModel"><button data-tid="${tabPrefix};ModelForm;btnRemoveSelected">Remove</button></div>
    <svg data-tid="${tabPrefix};ModelForm;cmpDiagram" width="640" height="160">
      <path d="M 40,40 L 160,40" stroke="black" stroke-width="8" data-tid="${linkTid}"/>
      <path d="M 220,80 L 340,80" stroke="black" stroke-width="8"/>
      <circle cx="40" cy="40" r="4" data-tid="${prefix};Graph;${customNodes.from};Output_Data-0"/>
      <circle cx="160" cy="40" r="4" data-tid="${prefix};Graph;${customNodes.to};Input_Data-0"/>
    </svg>
    </div>
    <svg data-tid="MF;TF-5;ModelForm;cmpDiagram" width="640" height="160"></svg>
    <div role="dialog" hidden>
      <p data-tid="msgbox;cnt;cnt;cmp">Удалить выделенную связь?</p>
      <button data-tid="msgbox;tlb;yes">Yes</button>
    </div>`}));
  await page.goto(origin+'/app/');
  await page.evaluate(({request,workflow,variant})=>{
    const byTid=tid=>[...document.querySelectorAll('[data-tid]')].find(el=>el.getAttribute('data-tid')===tid);
    const container=document.querySelector('svg');
    const edge=byTid(request.link_tid),other=container.querySelectorAll('path')[1];
    const [out,inlet]=container.querySelectorAll('circle');
    const foreignShape={'foreign-link':edge,'foreign-source-port':out,'foreign-target-port':inlet}[variant];
    if(foreignShape) document.querySelectorAll('svg')[1].append(foreignShape);
    const node=(id,label)=>({FGuid:id,FLabel:{FRawValue:label},FCell:{geometry:{x:1,y:2}},FPorts:[{FCollection:[]}]});
    const nodes=[node('sorting','Сортировка'),node('filter','Фильтр строк'),node('other','Группировка')];
    const render=new Map();
    const port=(owner,id,direction,element)=>{
      const value={FGuid:id,parent:owner,FType:direction,FSubType:1,FCell:{parent:owner.FCell,edges:[]}};
      owner.FPorts[0].FCollection.push(value);
      if(element)render.set(value.FCell,element);
      return value;
    };
    const link=(id,source,target,element)=>{
      const cell={edge:true,source:source.FCell,target:target.FCell};
      source.FCell.edges.push(cell);
      target.FCell.edges.push(cell);
      render.set(cell,element);
      return {FGuid:id,FSourcePort:source,FTargetPort:target,FCell:cell};
    };
    const source=port(nodes[0],'output',1,out),target=port(nodes[1],'input',0,inlet);
    const requested=link('requested',source,target,edge);
    const links=[requested,link('unrelated',source,port(nodes[2],'other-input',0),other)];
    const events=[];
    let selection=[];
    globalThis.fixtureState=()=>({events,links:links.map(l=>l.FGuid),nodes:nodes.map(n=>n.FGuid),
      ports:nodes.map(n=>n.FPorts[0].FCollection.map(p=>p.FGuid))});
    edge.addEventListener('click',()=>{
      events.push('select');
      selection=variant==='mixed-selection'?[requested.FCell,nodes[2].FCell]:[requested.FCell];
    });
    const dialog=document.querySelector('[role=dialog]');
    document.querySelector('button').addEventListener('click',()=>{
      events.push('toolbar');
      container.parentElement.classList.add('bg-mask-message');
      dialog.hidden=false;
      if(variant==='different-dialog')dialog.querySelector('p').textContent='Удалить выделенный узел?';
      if(variant==='selection-changed')selection=[nodes[2].FCell];
    });
    dialog.querySelector('button').addEventListener('click',()=>{
      events.push('confirm');
      links.shift();
      for(const port of [source,target])port.FCell.edges=port.FCell.edges.filter(cell=>cell!==requested.FCell);
      edge.remove();
      container.parentElement.classList.remove('bg-mask-message');
      dialog.hidden=true;
      if(variant==='lost-port')nodes[1].FPorts[0].FCollection.pop();
    });
    const nativeWorkflow={},connection={Connected:true,UserName:'worker',Session:{}};
    const diagram={FNodes:{FCollection:nodes},FLinks:{FCollection:links},FmxGraph:{container,
      getSelectionCells:()=>selection,getModel:()=>({contains:cell=>links.some(l=>l.FCell===cell)}),
      view:{getState:cell=>({shape:{node:render.get(cell)}})}}};
    class ModelForm { FDiagram=diagram; }
    const controller={Node:{data:{node:nativeWorkflow}},FController:new ModelForm()};
    const main={FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}};
    globalThis.bg={app:{Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:main}}}};
    globalThis.__loginomDockPreparationV1={id:request.document_id,document,receipts:new Map([['prepared',{
      phase:'verified',workflowId:workflow.workflow_id,stepWorkflowNode:nativeWorkflow,packageNode:{},
      tab:byTid(workflow.tab_tid),request:JSON.stringify({session:'session'}),
      stepSession:{account:'worker',connection,nativeSession:connection.Session}}]])};
  },{request:req,workflow,variant});
  const metadata={workspaceReady:true,sessionId:'session',workflowRef:workflow,
    workspacePreparation:{operation_id:'prepared',state:{status:'READY',document_id:request.document_id,
      workflow_ref:workflow,loginom_account:'worker',target:{loginom_build:'7.4.2'}}}};
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata,loginomUrl:origin+'/app/'},
    execute:async code=>{
      const result=await new Function('page','return ('+code+')(page)')(page);
      if(variant==='lost-reply' && code.includes('function browserReceipt(') && !code.includes('"receipt_read":true'))
        throw Error('Lost browser reply');
      return result;
    }});
  const run=args=>runtime.runStudioOp(findStudioOp('dock_scenario_link_remove'),args);
  return {run,runtime,state:()=>page.evaluate(()=>globalThis.fixtureState())};
}

for (const tabPrefix of [prefix,'MF;TF-4']) test(`SCN-03 removes only the requested link with active tab ${tabPrefix}`,async t=>{
  const f=await fixture(t,undefined,tabPrefix);
  const before=await f.state();
  const result=await f.run(request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.link_tid,request.link_tid);
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(await f.run(request),result);
  assert.deepEqual(await f.state(),{...before,events:['select','toolbar','confirm'],links:['unrelated']});
});

for (const [variant,code] of [
  ['foreign-link','SCENARIO_LINK_NOT_UNIQUE'],
  ['foreign-source-port','SCENARIO_LINK_ENDPOINT_CHANGED'],
  ['foreign-target-port','SCENARIO_LINK_ENDPOINT_CHANGED'],
]) test('SCN-03 leaves the graph untouched for '+variant,async t=>{
  const f=await fixture(t,variant,'MF;TF-4');
  const before=await f.state();
  const result=await f.run(request);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,code);
  assert.deepEqual(await f.state(),before);
});

test('SCN-03 reconciles a lost reply from the original operation by reading the graph',async t=>{
  const f=await fixture(t,'lost-reply');
  assert.equal((await f.run(request)).status,'AMBIGUOUS');
  const observed=await f.runtime.inspect({operationId:request.operation_id});
  assert.equal(observed.output.state,'resolved',JSON.stringify(observed));
  assert.equal(observed.output.outcome.status,'SUCCEEDED');
  assert.deepEqual((await f.state()).events,['select','toolbar','confirm']);
});

test('SCN-03 refuses a missing link before touching the canvas',async t=>{
  const f=await fixture(t);
  const outcome=await f.run({...request,link_tid:request.link_tid.replace('Input_Data-0','Input_Data-1')});
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual((await f.state()).events,[]);
});

test('SCN-03 removes an observed link whose node keys contain semicolons',async t=>{
  const customNodes={from:'Source;_one',to:'Дубликаты;_in:_Key'};
  const semicolonRequest={...request,
    link_tid:`${prefix};Graph;${customNodes.from}|Output_Data-0|${customNodes.to}|Input_Data-0`};
  const f=await fixture(t,undefined,prefix,customNodes);
  const before=await f.state();
  const result=await f.run(semicolonRequest);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.link_tid,semicolonRequest.link_tid);
  assert.deepEqual(await f.state(),{...before,events:['select','toolbar','confirm'],links:['unrelated']});
});

test('SCN-03 rejects control characters in link_tid before touching the canvas',async t=>{
  const f=await fixture(t,undefined,prefix,{from:'Sort',to:'Filter'});
  const before=await f.state();
  await assert.rejects(
    f.run({...request,link_tid:`${prefix};Graph;Sor\t|Output_Data-0|Filter|Input_Data-0`}),
    /Supply the exact observed table-data link/,
  );
  assert.deepEqual(await f.state(),before);
});

for (const [variant,events] of [
  ['mixed-selection',['select']],
  ['selection-changed',['select','toolbar']],
  ['different-dialog',['select','toolbar']],
  ['lost-port',['select','toolbar','confirm']],
]) {
  test('SCN-03 holds the original operation when verification detects '+variant,async t=>{
    const f=await fixture(t,variant);
    const result=await f.run(request);
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.deepEqual((await f.state()).events,events);
    assert.equal(f.runtime.hasUnsettledWork(),true);
    assert.deepEqual(await f.run(request),result);
    await assert.rejects(f.run({...request,operation_id:'try-again'}),/pending Dock operation/);
    assert.deepEqual((await f.state()).events,events);
  });
}

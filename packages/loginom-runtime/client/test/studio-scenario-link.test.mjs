import assert from 'node:assert/strict';
import test from 'node:test';
import {isDeepStrictEqual} from 'node:util';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {readGraph} from '../lib/node-target-browser.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {makeWorkspacePrepareCode} from '../lib/workspace.mjs';
import {nestedWorkspacePage} from './support/nested-workspace-page.mjs';

const request = {
  operation_id: 'connect', document_id: 'document', workflow_id: 'workflow',
  source_node_id: 'sorting', target_node_id: 'filter',
};
const workflow_ref = {workflow_id:'workflow', prefix:'MF;TF', tab_tid:'tab', navigation_path:[]};
const edge = {source:'sorting', output:0, target:'filter', input:0};

function fixture(links = [], {postDropReadFailures=0,postDropInspectFailures=0} = {}) {
  const metadata = {
    workspaceReady:true, sessionId:'session', workflowRef:workflow_ref,
    workspacePreparation:{operation_id:'open', state:{
      status:'READY', document_id:request.document_id, workflow_ref, loginom_account:'worker',
      package_ref:{read_only:false}, target:{loginom_build:'7.4.2'},
    }},
  };
  const graph = {
    document_id:request.document_id, workflow_ref, complete:true, interaction_ready:true,
    nodes:[
      {ref:{node_id:'sorting'}, label:'Сортировка', outputs:[0]},
      {ref:{node_id:'filter'}, label:'Фильтр строк', inputs:[0]},
    ],
    native_bindings:[
      {node_id:'sorting', label:'Сортировка', outputs:[0]},
      {node_id:'filter', label:'Фильтр_строк', inputs:[0]},
    ],
    links, foreign_links:[], dom_epoch:1,
  };
  const gestures = [];
  const target = {x:200,y:40};
  let now = Date.now();
  const page = {
    mouse:{
      move:async()=>{},
      down:async()=>gestures.push('down'),
      up:async()=>{gestures.push('up'); graph.links = [...graph.links, {...edge,native_link_guid:'added'}];},
    },
    waitForTimeout:async ms=>{now+=ms;},
    evaluateHandle:async (inspect,args)=>{
      const ports=await page.evaluate(inspect,args);
      return {evaluate:async read=>read({ports}),dispose:async()=>{}};
    },
    evaluate:async (_read,args)=>{
      if (args.types) {
        if (gestures.includes('up') && postDropReadFailures>0) {
          postDropReadFailures--;
          throw Error('Graph read interrupted after drop');
        }
        return structuredClone(graph);
      }
      if (args.context) return {state:'ready',point:target,target_ready:true};
      if (!args.geometry && gestures.includes('up') && postDropInspectFailures>0) {
        postDropInspectFailures--;
        throw Error('Native link inspection interrupted after drop');
      }
      return {source:{x:50,y:40},target,
        incoming:graph.links.filter(link=>link.target===edge.target).map(link=>link.native_link_guid)};
    },
  };
  const runtime = createActionRuntime({
    pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata, loginomUrl:'https://studio.example/app/'},
    execute:async code=>structuredClone(await runInNewContext(code,{Date:{now:()=>now}})(page)),
  });
  return {runtime, gestures, graph};
}

test('a prepared user workflow can link existing table ports with one drag and graph readback', async ()=>{
  const op = findStudioOp('dock_scenario_link');
  assert.ok(op?.enabled({userProfile:true}), 'user profile has no link-only Studio operation');
  const {runtime,gestures,graph} = fixture();
  const result = await runtime.runStudioOp(op,request);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.source_node_id,request.source_node_id);
  assert.equal(result.output.target_node_id,request.target_node_id);
  assert.deepEqual(graph.links,[{...edge,native_link_guid:'added'}]);
  assert.deepEqual(await runtime.runStudioOp(op,request),result);
  assert.deepEqual(gestures,['down','up']);
  assert.equal(runtime.hasUnsettledWork(),false);
});

test('a different existing connection on table input 0 is preserved', async ()=>{
  const taken = {...edge,source:'another-node',native_link_guid:'existing'};
  const {runtime,gestures,graph} = fixture([taken]);
  const result = await runtime.runStudioOp(findStudioOp('dock_scenario_link'),request);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.deepEqual(graph.links,[taken]);
  assert.deepEqual(gestures,[]);
});

for (const [observation,failures] of [
  ['graph read',{postDropReadFailures:1}],
  ['native link inspection',{postDropInspectFailures:1}],
]) test('one interrupted '+observation+' after the drop can settle the link without another gesture', async ()=>{
  const op = findStudioOp('dock_scenario_link');
  const other = {source:'another-node',output:0,target:'sorting',input:0,native_link_guid:'existing'};
  const {runtime,gestures,graph} = fixture([other],failures);
  const nodes = structuredClone(graph.nodes);
  const result = await runtime.runStudioOp(op,request);
  const inspected = await runtime.inspect({operationId:request.operation_id});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify({result,state:inspected.output.state,links:graph.links,gestures}));
  assert.equal(inspected.output.state,'resolved');
  assert.equal(runtime.hasUnsettledWork(),false);
  assert.equal((await runtime.runStudioOp(op,{...request,operation_id:'next-link'})).status,'SUCCEEDED');
  assert.deepEqual(graph.links,[other,{...edge,native_link_guid:'added'}]);
  assert.deepEqual(graph.nodes,nodes);
  assert.deepEqual(gestures,['down','up']);
});

for (const [observation,failures] of [
  ['graph',{postDropReadFailures:Infinity}],
  ['native link identity',{postDropInspectFailures:Infinity}],
]) test('unreadable post-drop '+observation+' at the deadline keeps Dock pending after one drag', async ()=>{
  const op = findStudioOp('dock_scenario_link');
  const {runtime,gestures,graph} = fixture([],failures);
  const result = await runtime.runStudioOp(op,request);
  assert.equal(result.status,'AMBIGUOUS');
  assert.match(result.error.message,/deadline elapsed/);
  assert.equal(result.effect_possible,true);
  assert.equal(result.cleanup_complete,false);
  assert.equal(runtime.hasUnsettledWork(),true);
  assert.equal((await runtime.inspect({operationId:request.operation_id})).output.state,'pending');
  assert.deepEqual(await runtime.runStudioOp(op,request),result);
  await assert.rejects(runtime.runStudioOp(op,{...request,operation_id:'retry-link'}),/pending Dock operation/);
  assert.deepEqual(graph.links,[{...edge,native_link_guid:'added'}]);
  assert.deepEqual(gestures,['down','up']);
});

const maskFailures={
  'deadline':/deadline elapsed/,
  'foreign dialog':/Close the Studio dialog/,
  'foreign mask':/Close the Studio dialog/,
  'receipt changed':/diagram changed/,
  'gesture changed':/gesture changed/,
  'port changed':/table ports changed/,
};
const disconnects=['press','ready','press with replacement','ready with replacement',
  'press with programmatic','press with duplicate','press with synthetic'];
for (const direction of ['enter','leave']) for (const windowState of [
  'hidden picker','temporary ModelForm mask','owned target icon','foreign target icon',...disconnects,...Object.keys(maskFailures),
  'open picker','unowned picker','.x-window','[role="alertdialog"]','[aria-modal="true"]','.bg-dialog',
]) {
  test('linking after '+direction+' on a package opened through the file picker ('+windowState+')', async ()=>{
    const linkMask = windowState==='temporary ModelForm mask'||maskFailures[windowState] ? windowState : null;
    const [phase,foreignStart] = windowState.split(' with ');
    const disconnectAt = disconnects.includes(windowState)?phase:null;
    const replaceDrag = foreignStart==='replacement';
    const targetIcon=windowState.endsWith('target icon')?windowState.split(' ')[0]:null;
    const browser = nestedWorkspacePage({tablePorts:true,linkMask,disconnectAt,replaceDrag,
      dragStart:replaceDrag?undefined:foreignStart,targetIcon});
    const op = findStudioOp('dock_scenario_link');
    const loginomUrl = 'https://app.loginom.ai/app/';
    const navigate = (ref,operationId) => browser.execute(makeWorkspacePrepareCode({
      loginomUrl, compatibility:{profile_id:'native',loginom_build:'7.4.2',platform:'linux',browser:'chromium'},
      intent:'existing_workflow', workflowRef:{...ref,document_id:'doc'}, operationId,sessionId:'session',
      graphNavigation:operationId==='enter'
        ?{direction:'enter',node_ref:{document_id:'doc',workflow_id:ref.workflow_id,node_id:'supernode'}}
        :{direction:'leave'},
    }));
    const preparedRuntime = state => createActionRuntime({
      pinned:{actions:new Map(),selectors:new Map()},
      studioWorkspace:{metadata:{workspaceReady:true,sessionId:'session',workflowRef:state.workflow_ref,
        workspacePreparation:{operation_id:state.operation_id,state}}, loginomUrl},
      execute:async code=>structuredClone(await browser.execute(code)),
    });
    const linkRequest = state => ({...request,document_id:state.document_id,workflow_id:state.workflow_ref.workflow_id});
    const entered = await navigate(browser.ref,'enter');
    assert.equal(entered.status,'READY',JSON.stringify(entered));
    const state = direction==='enter'?entered:await navigate(entered.workflow_ref,'leave');
    assert.equal(state.status,'READY',JSON.stringify(state));
    const read = () => readGraph(browser.page,{request:{document_id:state.document_id,workflow_ref:state.workflow_ref},
      types:{},origin:new URL(loginomUrl).origin,build:'7.4.2',track_link_guids:true});
    const before = structuredClone(await read());
    assert.equal(before.links.length,1);
    if (direction==='leave') {
      const stale = await preparedRuntime(entered).runStudioOp(op,linkRequest(entered));
      assert.equal(stale.status,'NOT_APPLIED');
      assert.deepEqual(browser.gestures,[]);
      assert.deepEqual(browser.moves,[]);
      assert.deepEqual(structuredClone(await read()),before);
    }

    if (windowState==='open picker') browser.pickerComponent.hidden=false;
    if (windowState==='unowned picker') delete browser.receipt.openDialogElement;
    if (!disconnectAt && !linkMask && !targetIcon && !windowState.endsWith('picker')) browser.windows.push({
      selector:windowState,
      closest:()=>null,
      getBoundingClientRect:()=>({x:300,y:200,width:240,height:180}),
    });
    const clicks = browser.clicks();
    const runtime = preparedRuntime(state);
    const originalSession=browser.recovery().session;
    const originalLinks=browser.rawLinks();
    const result = await runtime.runStudioOp(op,linkRequest(state));
    assert.equal(browser.pressObservationStopped(),true);
    if (disconnectAt) {
      assert.deepEqual(browser.recovery(),{open:true,declined:false,session:originalSession});
      assert.deepEqual(browser.rawLinks(),originalLinks);
      assert.equal(browser.clicks(),clicks);
      assert.equal(result.status,'AMBIGUOUS');
      assert.equal(result.cleanup_complete,false);
      assert.equal((await runtime.inspect({operationId:request.operation_id})).output.state,'pending');
      assert.deepEqual(await runtime.runStudioOp(op,linkRequest(state)),result);
      await assert.rejects(runtime.runStudioOp(op,{...linkRequest(state),operation_id:'retry-link'}),/pending Dock operation/);
      assert.deepEqual(browser.gestures,foreignStart?['down']:['down','cancel','up']);
      if (foreignStart) assert.equal(browser.replacementHeld(),true);
      return;
    }
    if (maskFailures[windowState]) browser.clearLinkBlockers();
    const after = structuredClone(await read());
    assert.equal(browser.clicks(),clicks);
    if (maskFailures[windowState] || targetIcon==='foreign') {
      assert.equal(browser.maskShown(),Boolean(linkMask));
      assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
      assert.match(result.error.message,maskFailures[windowState]??/Both table ports must be visible and reachable/);
      assert.equal(result.cleanup_complete,false);
      assert.deepEqual(after,before);
      assert.equal((await runtime.inspect({operationId:request.operation_id})).output.state,'pending');
      assert.deepEqual(await runtime.runStudioOp(op,linkRequest(state)),result);
      await assert.rejects(runtime.runStudioOp(op,{...linkRequest(state),operation_id:'retry-link'}),/pending Dock operation/);
      assert.deepEqual(browser.gestures,windowState==='gesture changed'?['down']:['down','cancel','up']);
      return;
    }
    if (windowState!=='hidden picker' && !linkMask && !targetIcon) {
      assert.deepEqual({
        status:result.status, gestures:browser.gestures, graphUnchanged:isDeepStrictEqual(after,before),
      },{status:'NOT_APPLIED',gestures:[],graphUnchanged:true});
      assert.match(result.error.message,/Close the Studio dialog/);
      assert.equal(result.effect_possible,false);
      assert.deepEqual(browser.moves,[]);
      return;
    }

    assert.equal(browser.maskShown(),Boolean(linkMask));
    assert.equal(result.status,'SUCCEEDED',JSON.stringify({result,gestures:browser.gestures,
      graphUnchanged:isDeepStrictEqual(after,before),pending:runtime.hasUnsettledWork()}));
    const added = {...edge,native_link_guid:direction==='enter'?'link-inner':'link-outer'};
    assert.deepEqual(after.links.filter(link=>link.native_link_guid===added.native_link_guid),[added]);
    assert.deepEqual({...after,links:after.links.filter(link=>link.native_link_guid!==added.native_link_guid)},before);
    const next = await runtime.runStudioOp(op,{...linkRequest(state),operation_id:'next-link'});
    assert.equal(next.status,'SUCCEEDED');
    assert.equal((await runtime.inspect({operationId:'next-link'})).output.state,'resolved');
    assert.deepEqual(structuredClone(await read()),after);
    assert.deepEqual(structuredClone(browser.moves),[[20,20],[60,20,{steps:16}]]);
    assert.deepEqual(browser.gestures,['down','up']);
  });
}

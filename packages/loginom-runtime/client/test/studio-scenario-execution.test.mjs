import assert from 'node:assert/strict';
import test from 'node:test';
import {runInNewContext} from 'node:vm';
import {actionReply} from '../lib/bridge.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {makePackageCleanupCode,parsePackageCleanupResult} from '../lib/package-cleanup.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {compactActionResult} from '../lib/user-results.mjs';
import {closeManagedResources} from '../../src/managed-resources-close.mjs';
import {diagnosticTailCases, quotedUrlDiagnostics, runtimeBoundaryDiagnostics} from './support/quoted-url-diagnostics.mjs';

const ids={document_id:'document',workflow_id:'scenario'};
const workflow_ref={workflow_id:ids.workflow_id,prefix:'MF;TF',tab_tid:'scenario-tab',navigation_path:[]};
const op=()=>findStudioOp('dock_scenario_execution');
const collection=items=>({get Count(){return items.length;},Items:index=>items[index]});

function fixture({loseReply=false,origin='https://studio.example',poll}={}) {
  const calls=[];
  const nodes=[],links=[],serverLinks=[];
  const addNode=(id,icon,label=id,status=2)=>{
    const node={FGuid:id,FIconCls:'bg-vendor-icon-'+icon,FRunning:false,FLabel:{FRawValue:label},data:{
      Guid:id,DisplayName:Promise.resolve(label),Status:Promise.resolve(status),Locked:false,
      Activate:async(mode,timing)=>{
        assert.deepEqual([mode,timing],[0,2]);
        calls.push(['activate',id]);
        node.FRunning=true;
        node.data.Status=Promise.resolve(4);
      },
    }};
    nodes.push(node);
    return node;
  };
  const addLink=(from,to)=>{
    const port=(node,type)=>({parent:node,FType:type});
    links.push({FGuid:'link-'+links.length,FSourcePort:port(from,1),FTargetPort:port(to,0)});
    const nativePort=node=>({Parent:{ParentNode:node.data}});
    serverLinks.push({SourcePort:nativePort(from),TargetPort:nativePort(to)});
  };
  const tab={isConnected:true,classList:{contains:cls=>cls==='x-tab-active'},getAttribute:()=>workflow_ref.tab_tid};
  const canvas={isConnected:true,getBoundingClientRect:()=>({width:800,height:580})};
  class ModelForm {}
  class WorkFlowTreeNode {}
  class PackageTreeNode {}
  const packageNode=Object.assign(new PackageTreeNode(),{ReadOnly:false});
  const tree=Object.assign(new WorkFlowTreeNode(),{ParentNode:packageNode});
  const nativeWorkflow={
    Nodes:{get Count(){return nodes.length;},Items:index=>nodes[index].data},
    ServiceNodes:collection([]),
    Links:collection(serverLinks),ServiceLinks:collection([]),
  };
  const diagram={FNodes:{FCollection:nodes},FLinks:{FCollection:links},FmxGraph:{container:canvas},data:nativeWorkflow};
  const model=Object.assign(new ModelForm(),{FWorkFlow:nativeWorkflow,FDiagram:diagram});
  const card={Controller:{Node:{data:{node:tree}},FController:model}};
  const conn={Connected:true,UserName:'test-user',Session:{}};
  const main={Items:{Workspace:{getActiveTab:()=>card}},FMapTree:{FServerConnection:conn},
    Save:()=>calls.push(['save']),SaveAs:()=>calls.push(['save as'])};
  const tabSelector='[data-tid="scenario-tab"]';
  const canvasSelector='[data-tid="MF;TF;ModelForm;cmpDiagram"]';
  const document={querySelectorAll:selector=>selector===tabSelector?[tab]:selector===canvasSelector?[canvas]:[],
    contains:element=>element===tab&&tab.isConnected};
  const receipt={phase:'verified',workflowId:ids.workflow_id,tab,packageNode,stepWorkflowNode:tree,
    request:JSON.stringify({session:'session',intent:'new_draft'}),packageInventoryBefore:0,
    stepSession:{connection:conn,nativeSession:conn.Session,account:conn.UserName}};
  const app={Version:'7.4.2',ModelForm,WorkFlowTreeNode,PackageTreeNode,Application:{FInstance:{FMainForm:main}}};
  let time=Date.now();
  const browser={Date:{now:()=>time},document,location:{origin,pathname:'/app/'},getComputedStyle:()=>({visibility:'visible'}),
    Out:class {},TextEncoder,URL,Map,crypto:globalThis.crypto,bg:{
    app,TBGNodeActivateMode:{namSynchronous:1,namAsynchronous:2},TBGProcessingMode:{pmExecute:0},
  },__loginomDockPreparationV1:{document,id:ids.document_id,receipts:new Map([['open',receipt]])},
  clearTimeout,setTimeout:(resolve,ms)=>{
    if (ms!==100) return setTimeout(resolve,ms);
    time+=poll?.()??ms;
    if (!poll) for(const node of nodes)node.FRunning=false;
    resolve();
  }};
  const page={evaluate:(fn,args)=>runInNewContext('('+fn.toString()+')',browser)(args)};
  const metadata={workspaceReady:true,sessionId:'session',workflowRef:workflow_ref,
    workspacePreparation:{operation_id:'open',state:{...ids,status:'READY',workflow_ref,loginom_account:conn.UserName,
      package_ref:{read_only:false},target:{loginom_build:'7.4.2'}}}};
  const runtime=createActionRuntime({now:()=>time,pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata,loginomUrl:origin+'/app/'},
    execute:async code=>{
      if (code.includes('function workspaceUiCapability(')) return {
        status:'SUCCEEDED',action_key:'workspace.observe',action_revision:'1',operation_id:'observe',
        phase:'observed',effect_possible:false,error:null,trace:[],
        output:{origin,loginom_build:'7.4.2',authenticated:true,workflow_ref,ui:{elements:[]}},
      };
      const result=await runInNewContext(code,{Date:{now:()=>time}})(page);
      if (loseReply && code.includes('function browserReceipt(') && !code.includes('"receipt_read":true')) throw Error('Native operation reply was lost');
      return structuredClone(result);
    }});
  const run=(mode,params={})=>runtime.runStudioOp(op(),{...ids,operation_id:mode,mode,...params});
  return {run,runtime,calls,addNode,addLink,nativeWorkflow,diagram,browser,main,packageNode,tab,page};
}

test('SCN-13 activates existing Calculator and JavaScript nodes asynchronously and waits for server status',async()=>{
  assert.ok(op()?.enabled({userProfile:true}), 'Studio execution tool is missing from the user profile');
  const {run,addNode,calls}=fixture();
  for(const [id,icon,label] of [['calc','calcdata','Калькулятор'],['js','javascript','JavaScript']]){
    const node=addNode(id,icon,label);
    const outcome=await run('activate_node',{operation_id:id,node_id:id,...(id==='js'?{confirm_external_effects:true}:{})});
    assert.equal(outcome.status,'SUCCEEDED',JSON.stringify(outcome));
    assert.equal(outcome.output.nodes.find(n=>n.node_id===id)?.status,4);
    assert.equal(node.FRunning,false);
  }
  assert.deepEqual(calls,[['activate','calc'],['activate','js']]);
});

test('SCN-13 names a hidden export ancestor before execution and requires a new confirmed operation',async()=>{
  const {run,addNode,addLink,calls,diagram}=fixture();
  const sink=addNode('export','dbexport','Запись в БД');
  const intermediate=addNode('mid','groupdata');
  const target=addNode('calc','calcdata');
  addLink(sink,intermediate);
  addLink(intermediate,target);
  diagram.FLinks.FCollection.shift();
  const result=await run('activate_node',{node_id:'calc'});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.error.code,'EXTERNAL_EFFECTS_CONFIRMATION_REQUIRED');
  assert.deepEqual(result.output.risky_node_ids,['export']);
  assert.deepEqual(calls,[]);
  await assert.rejects(run('activate_node',{node_id:'calc',confirm_external_effects:true}),/ID conflicts/);
  const confirmed=await run('activate_node',{operation_id:'confirmed',node_id:'calc',confirm_external_effects:true});
  assert.equal(confirmed.status,'SUCCEEDED',JSON.stringify(confirmed));
  assert.deepEqual(calls,[['activate','calc']]);
});

for (const icon of ['javascript','custom-derived','unknown']) {
  test('SCN-13 requires confirmation for an inactive '+icon+' ancestor',async()=>{
    const {run,addNode,addLink,calls}=fixture();
    const ancestor=addNode('ancestor',icon);
    if (icon==='custom-derived') ancestor.data.VendorMetadata={IsDerivedVendor:true};
    const target=addNode('calc','calcdata');
    addLink(ancestor,target);

    const denied=await run('activate_node',{node_id:'calc'});
    assert.equal(denied.status,'NOT_APPLIED',JSON.stringify(denied));
    assert.equal(denied.effect_possible,false);
    assert.equal(denied.error.code,'EXTERNAL_EFFECTS_CONFIRMATION_REQUIRED');
    assert.deepEqual(denied.output.risky_node_ids,['ancestor']);
    assert.deepEqual(calls,[]);

    const confirmed=await run('activate_node',{operation_id:'confirmed',node_id:'calc',confirm_external_effects:true});
    assert.equal(confirmed.status,'SUCCEEDED',JSON.stringify(confirmed));
    assert.deepEqual(calls,[['activate','calc']]);
  });
}

test('SCN-42 checks side branches and previously active REST nodes before activating subsequent nodes',async()=>{
  const {run,addNode,addLink,calls,nativeWorkflow}=fixture();
  const target=addNode('calc','calcdata','Калькулятор',4);
  const rest=addNode('rest','restclient','REST',4);
  const side=addNode('side','exportnative','Экспорт');
  addLink(target,rest);
  addLink(side,rest);
  target.data.DeactivateNode=async timing=>{
    assert.equal(timing,1);
    calls.push(['deactivate branch']);
    target.data.Status=rest.data.Status=Promise.resolve(2);
  };
  nativeWorkflow.ActivateFrom=async(data,mode,timing)=>{
    assert.equal(data,target.data);
    assert.deepEqual([mode,timing],[0,2]);
    calls.push(['activate from']);
    for (const n of [target,rest,side]) n.data.Status=Promise.resolve(4);
  };
  const refusal=await run('activate_from',{node_id:'calc'});
  assert.equal(refusal.error?.code,'EXTERNAL_EFFECTS_CONFIRMATION_REQUIRED');
  assert.deepEqual(new Set(refusal.output.risky_node_ids),new Set(['rest','side']));
  assert.deepEqual(calls,[]);
  const accepted=await run('activate_from',{operation_id:'confirmed-from',node_id:'calc',confirm_external_effects:true});
  assert.equal(accepted.status,'SUCCEEDED',JSON.stringify(accepted));
  assert.deepEqual(calls,[['deactivate branch'],['activate from']]);
});

test('SCN-42 executes the canvas and reports a stable server error rather than success',async()=>{
  const {run,addNode,calls,nativeWorkflow}=fixture();
  const calc=addNode('calc','calcdata'),ml=addNode('ml','neuralnet');
  nativeWorkflow.ActivateAll=async(mode,timing)=>{
    assert.deepEqual([mode,timing],[0,2]);
    calls.push(['activate all']);
    calc.data.Status=Promise.resolve(4);
    ml.FRunning=true;
    ml.data.Status=Promise.resolve(3);
  };
  const result=await run('activate_all');
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.result,'failed');
  assert.deepEqual(result.output.nodes,[{node_id:'calc',status:4},{node_id:'ml',status:3}]);
  assert.equal(ml.FRunning,false);
  assert.deepEqual(calls,[['activate all']]);
});

test('SCN-42 detects external effects inside a closed submodel before canvas execution',async()=>{
  const {run,addNode,calls,nativeWorkflow,browser}=fixture();
  const submodel=addNode('sub','modelgeneric','Подмодель');
  const rest={Guid:'inside',GlobalNodeID:'nested-rest',DisplayName:'REST',Vendor:{Guid:'restclient'}};
  submodel.data.Component={Engine:{Model:{WorkFlow:{Nodes:collection([rest]),ServiceNodes:collection([])}}}};
  browser.bg.app.IconsRegistry={GetVendorInfoIconCls:vendor=>'bg-vendor-icon-'+vendor.Guid};
  nativeWorkflow.ActivateAll=()=>calls.push(['activate all']);
  const result=await run('activate_all');
  assert.equal(result.error?.code,'EXTERNAL_EFFECTS_CONFIRMATION_REQUIRED');
  assert.deepEqual(result.output.risky_node_ids,['nested-rest']);
  assert.deepEqual(result.output.risky_node_preview,[{node_id:'nested-rest',label:'REST'}]);
  assert.deepEqual(calls,[]);
});

test('SCN-15 deactivates the selected branch while preserving its active ancestor',async()=>{
  const {run,addNode,addLink,calls}=fixture();
  const ancestor=addNode('source','importtextfile','Источник',4);
  const target=addNode('calc','calcdata','Калькулятор',4);
  const descendant=addNode('js','javascript','JavaScript',4);
  addLink(ancestor,target);
  addLink(target,descendant);
  target.data.Deactivate=async timing=>{
    assert.equal(timing,1);
    calls.push(['deactivate calc']);
    target.data.Status=descendant.data.Status=Promise.resolve(2);
  };
  const result=await run('deactivate_node',{node_id:'calc'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(await ancestor.data.Status,4);
  assert.equal(await target.data.Status,2);
  assert.equal(await descendant.data.Status,2);
  assert.deepEqual(calls,[['deactivate calc']]);
});

function submodelDeactivationFixture({initialSubmodelStatus=4,submodelStatus=initialSubmodelStatus,neighborStatus=4,rejectWorkflow=false}={}){
  const {run,runtime,addNode,addLink,calls,nativeWorkflow}=fixture();
  const submodel=addNode('sub','modelgeneric','Подмодель',initialSubmodelStatus);
  const reference=addNode('connection-ref','modelconnectionreference','Ссылка SQLite',4);
  const child={Guid:'inside',Status:Promise.resolve(4)};
  const connection={Status:1}, parentConnection={Status:1};
  const innerFlow={Nodes:collection([child]),ServiceNodes:collection([]),
    DeactivateAllAsync:async()=>{
      calls.push(['inner workflow']);
      child.Status=Promise.resolve(2);
      if (submodelStatus!==initialSubmodelStatus) submodel.data.Status=Promise.resolve(submodelStatus);
      if (neighborStatus!==4) reference.data.Status=Promise.resolve(neighborStatus);
      if (rejectWorkflow) throw Error('Studio rejected submodel deactivation');
    }};
  submodel.data.Component=Promise.resolve({Engine:Promise.resolve({Model:Promise.resolve({
    WorkFlow:innerFlow,Connections:{DeactivateAllAsync:async()=>{calls.push(['inner connections']);}},
  })})});
  nativeWorkflow.DeactivateAllAsync=async()=>{
    calls.push(['canvas']);
    submodel.data.Status=reference.data.Status=Promise.resolve(2);
  };
  return {run,runtime,addNode,addLink,calls,child,submodel,reference,connection,parentConnection,innerFlow};
}

test('SCN-35 deactivates subnodes and then the canvas using only their own scopes',async t=>{
  for (const submodelStatus of [4,2]) await t.test(`submodel status 4 → ${submodelStatus}`,async()=>{
    const {run,calls,submodel,reference,connection,parentConnection}=submodelDeactivationFixture({submodelStatus});
    const nested=await run('deactivate_subnodes',{node_id:'sub'});
    assert.equal(nested.status,'SUCCEEDED',JSON.stringify(nested));
    assert.equal(nested.output.result,'completed');
    assert.deepEqual(nested.output.nodes,[{node_id:'inside',status:2}]);
    assert.equal(await submodel.data.Status,submodelStatus);
    assert.equal(await reference.data.Status,4);
    const all=await run('deactivate_all');
    assert.equal(all.status,'SUCCEEDED',JSON.stringify(all));
    assert.equal(await reference.data.Status,2);
    assert.equal(connection.Status,1);
    assert.equal(parentConnection.Status,1);
    assert.deepEqual(calls,[['inner connections'],['inner workflow'],['canvas']]);
  });
});

function linkedSubmodelDeactivationFixture(submodelStatus=2){
  const model=submodelDeactivationFixture({submodelStatus});
  const {addNode,addLink,submodel,innerFlow}=model;
  const source=addNode('source','importtextfile','Source',4);
  const parent=addNode('parent','calcdata','Child',4);
  const tail=addNode('tail','calcdata','Tail',4);
  addLink(source,parent);
  addLink(parent,submodel);
  addLink(submodel,tail);
  const deactivate=innerFlow.DeactivateAllAsync;
  innerFlow.DeactivateAllAsync=async()=>{
    await deactivate();
    tail.data.Status=Promise.resolve(2);
  };
  return {...model,source,parent,tail};
}

test('SCN-35 confirms the submodel deactivation when its active consumer also becomes inactive',async()=>{
  const {run,calls,submodel,reference,source,parent,tail}=linkedSubmodelDeactivationFixture();
  const result=await run('deactivate_subnodes',{node_id:'sub'});
  assert.equal(await submodel.data.Status,2);
  assert.equal(await tail.data.Status,2);
  for (const node of [source,parent,reference]) assert.equal(await node.data.Status,4);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.result,'completed');
  assert.deepEqual(result.output.nodes,[{node_id:'inside',status:2}]);
  assert.deepEqual(calls,[['inner connections'],['inner workflow']]);
});

test('SCN-35 keeps unexpected changes during a linked cascade unconfirmed',async t=>{
  const makeInactive=node=>{node.data.Status=Promise.resolve(2);};
  const cases=[
    ['ancestor deactivation',({parent})=>makeInactive(parent)],
    ['consumer enters an error state',({tail})=>{tail.data.Status=Promise.resolve(3);}],
    ['active shell with deactivated consumer',()=>{},4],
    ['an active subnode remains active',({child})=>{child.Status=Promise.resolve(4);}],
    ['a native data link changed',({addLink,tail,reference})=>addLink(tail,reference)],
  ];
  for (const [name,afterDeactivate,shellStatus] of cases) await t.test(name,async()=>{
    const model=linkedSubmodelDeactivationFixture(shellStatus);
    const {run,innerFlow,calls}=model;
    const deactivate=innerFlow.DeactivateAllAsync;
    innerFlow.DeactivateAllAsync=async()=>{
      await deactivate();
      afterDeactivate(model);
    };
    const result=await run('deactivate_subnodes',{node_id:'sub'});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.error.code,'SCENARIO_EXECUTION_UNCONFIRMED');
    assert.deepEqual(calls,[['inner connections'],['inner workflow']]);
  });
});

test('SCN-35 leaves unexpected outer status changes unconfirmed',async t=>{
  const cases=[
    ['neighbor 4 → 2 along with the submodel', {submodelStatus:2,neighborStatus:2}],
    ['submodel 4 → 3', {submodelStatus:3}],
    ['submodel 3 → 2', {initialSubmodelStatus:3,submodelStatus:2}],
  ];
  for (const [name,options] of cases) await t.test(name,async()=>{
    const {run,runtime,calls}=submodelDeactivationFixture(options);
    const result=await run('deactivate_subnodes',{node_id:'sub'});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.error.code,'SCENARIO_EXECUTION_UNCONFIRMED');
    const observed=await runtime.observe({scope:'all'});
    const proof=await runtime.recover('deactivate_subnodes',{strategy:'accept_observed_state',
      recoveryOperationId:'recovery',observationId:observed.output.observation_id});
    assert.equal(proof.output.result,'observed');
    assert.deepEqual(calls,[['inner connections'],['inner workflow']]);
  });
});

test('SCN-35 recovers a rejected submodel deactivation as observed after partial effects',async()=>{
  const {run,runtime,calls,child,submodel,reference}=submodelDeactivationFixture({submodelStatus:2,rejectWorkflow:true});
  const result=await run('deactivate_subnodes',{node_id:'sub'});
  assert.equal(await child.Status,2);
  assert.equal(await submodel.data.Status,2);
  assert.equal(await reference.data.Status,4);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'SCENARIO_EXECUTION_UNCONFIRMED');
  const observed=await runtime.observe({scope:'all'});
  const proof=await runtime.recover('deactivate_subnodes',{strategy:'accept_observed_state',
    recoveryOperationId:'recovery',observationId:observed.output.observation_id});
  assert.equal(proof.status,'SUCCEEDED',JSON.stringify(proof));
  assert.equal(proof.output.result,'observed');
  assert.deepEqual(proof.output.nodes,[{node_id:'inside',status:2}]);
  assert.deepEqual(calls,[['inner connections'],['inner workflow']]);
});

function installProcesses(main,childNodes) {
  const root={childNodes};
  const store={getRoot:()=>root};
  const progress={FTreeStore:store,FShowCompletedProcesses:false,
    Items:{trpProgress:{getStore:()=>store},mniCancelAllProcesses:{handler:()=>assert.fail('cancelled all processes')}},
    DoActionStop:record=>record.data.Process.Cancel()};
  const panel={isVisible:()=>true};
  panel.Controller={View:panel,FProgressForm:progress};
  main.FConsolePanel=panel;
  return progress;
}

function installCollapsedProcesses(main,rows) {
  const children=[];
  const progress=installProcesses(main,children);
  const panel=main.FConsolePanel;
  const group={data:{id:'9',Status:0,CanCancelProcess:true,ProgressBarCls:'bg-progress-ptpsProcessing',leaf:false,loaded:false},
    isModel:true,childNodes:[],isExpanded:()=>group.data.loaded,
    expand:()=>{
      group.data.loaded=true;
      group.childNodes=rows;
    }};
  panel.collapsed=true;
  panel.Controller.FProgressForm=null;
  panel.expand=()=>{
    panel.collapsed=false;
    panel.Controller.FProgressForm=progress;
    children.push(group);
  };
  panel.collapse=()=>{
    panel.collapsed=true;
    panel.Controller.FProgressForm=null;
    children.pop();
    group.data.loaded=false;
    group.childNodes=[];
  };
  return group;
}

test('SCN-35 waits for the async process row and cancels it with the console collapsed',async()=>{
  let elapsed=0;
  const rows=[];
  const {run,addNode,calls,main}=fixture({poll:()=>{
    elapsed+=100;
    if (elapsed===200) node.FRunning=true;
    if (elapsed===700) rows.push({data,isModel:true,childNodes:[]});
    return 100;
  }});
  const node=addNode('script','javascript');
  node.data.Activate=async()=>{calls.push(['activate','script']);};
  const data={id:'9.1',ModelNode:node.data,Status:0,CanCancelProcess:true,ProgressBarCls:'bg-progress-ptpsProcessing',Process:{
    GetState:()=>({Number:data.id,Status:data.Status}),
    Cancel:()=>{
      calls.push(['cancel',data.id]);
      data.Status=4;
      node.FRunning=false;
    },
  }};
  installCollapsedProcesses(main,rows);

  const started=await run('activate_node',{node_id:'script',confirm_external_effects:true,wait_ms:0});
  assert.equal(started.status,'SUCCEEDED',JSON.stringify(started));
  assert.equal(started.output.result,'running');
  assert.equal(started.output.process_id,'9.1');
  assert.equal(started.output.process_node_id,'script');
  assert.ok(elapsed>=700 && elapsed<5_000);
  assert.equal(main.FConsolePanel.collapsed,true);
  const missing=await run('cancel_process',{operation_id:'missing-process',process_id:'987654321'});
  assert.equal(missing.status,'NOT_APPLIED');
  assert.equal(missing.effect_possible,false);
  const stopped=await run('cancel_process',{process_id:started.output.process_id,node_id:started.output.process_node_id});
  assert.equal(stopped.output.result,'cancelled',JSON.stringify(stopped));
  assert.equal(main.FConsolePanel.collapsed,true);
  assert.deepEqual(calls,[['activate','script'],['cancel','9.1']]);
});

for (const mode of ['activate_all','activate_from']) {
  test('SCN-35 waits for one cancellable row after '+mode+' with wait_ms=0',async()=>{
    let elapsed=0;
    const rows=[];
    const {run,addNode,addLink,calls,main,nativeWorkflow}=fixture({poll:()=>{
      elapsed+=100;
      if (elapsed===200){
        first.FRunning=remaining.FRunning=true;
        rows.push(...processRows);
      }
      if (elapsed===400){
        first.FRunning=false;
        first.data.Status=Promise.resolve(4);
        rows.shift();
      }
      return 100;
    }});
    const first=addNode('first','calcdata'),remaining=addNode('remaining','calcdata');
    addLink(first,remaining);
    const processRows=[first,remaining].map((node,index)=>{
      const data={id:'9.'+(index+1),ModelNode:node.data,Status:1,CanCancelProcess:true,Process:{
        GetState:()=>({Number:data.id,Status:data.Status}),
        Cancel:()=>{
          calls.push(['cancel',data.id]);
          data.Status=4;
          node.FRunning=false;
        },
      }};
      return {data,isModel:true,childNodes:[]};
    });
    installProcesses(main,rows);
    nativeWorkflow.ActivateAll=()=>calls.push(['activate all']);
    nativeWorkflow.ActivateFrom=()=>calls.push(['activate from']);

    const started=await run(mode,{wait_ms:0,...(mode==='activate_from'?{node_id:'first'}:{})});
    assert.equal(started.status,'SUCCEEDED',JSON.stringify(started));
    assert.equal(started.output.result,'running');
    assert.equal(started.output.process_id,'9.2');
    assert.equal(started.output.process_node_id,'remaining');
    assert.equal(elapsed,400);
    const stopped=await run('cancel_process',{process_id:started.output.process_id,node_id:started.output.process_node_id});
    assert.equal(stopped.output.outcome,'canceled',JSON.stringify(stopped));
    assert.deepEqual(calls,[[mode==='activate_from'?'activate from':'activate all'],['cancel','9.2']]);
    assert.equal(remaining.FRunning,false);
  });
}

for (const [status,result] of [[4,'completed'],[3,'failed']]) {
  test('SCN-35 waits for the new '+result+' result when retrying a failed node',async()=>{
    let elapsed=0;
    const {run,addNode}=fixture({poll:()=>{
      elapsed+=100;
      if (elapsed===200) node.FRunning=true;
      if (elapsed===400) node.data.Status=status;
      if (elapsed===700) node.FRunning=false;
      return 100;
    }});
    const node=addNode('calc','calcdata','Calculator',3);
    node.data.Activate=async()=>{};

    const receipt=await run('activate_node',{node_id:'calc',wait_ms:0});
    assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
    assert.equal(receipt.output.result,result);
    assert.deepEqual(receipt.output.nodes,[{node_id:'calc',status}]);
    assert.ok(elapsed>=700);
  });
}

test('SCN-35 bounds the wait when Studio reports running without a cancellable row',async()=>{
  let elapsed=0;
  const {run,addNode,main}=fixture({poll:()=>{
    elapsed+=100;
    return 100;
  }});
  const node=addNode('calc','calcdata');
  installProcesses(main,[]);
  node.data.Activate=async()=>{node.FRunning=true;};

  const receipt=await run('activate_node',{node_id:'calc',wait_ms:0});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.output.result,'running');
  assert.equal(receipt.output.process_id,undefined);
  assert.deepEqual(receipt.trace,[{event:'running_process_row_unavailable',
    panel_found:true,progress_found:true,row_count:0,group_count:0,running_statuses:[]}]);
  assert.ok(elapsed>=5_000 && elapsed<5_200);
});

for (const [processStatus,nodeStatus,outcome] of [[3,4,'completed'],[5,3,'failed'],[7,3,'failed']]) {
  test('SCN-43 returns the actual '+outcome+' outcome when the exact process stops during cancellation ('+processStatus+')',async()=>{
    const {run,addNode,runtime,main}=fixture();
    const node=addNode('calc','calcdata');
    node.FRunning=true;
    const data={id:'8.1',ModelNode:node.data,Status:1,CanCancelProcess:true};
    data.Process={
      GetState:()=>({Number:data.id,Status:data.Status}),
      Cancel:()=>{
        data.Status=processStatus;
        node.FRunning=false;
        node.data.Status=Promise.resolve(nodeStatus);
        throw Error('Process already stopped');
      },
    };
    installProcesses(main,[{data,isModel:true,childNodes:[]}]);
    const receipt=await run('cancel_process',{process_id:data.id,node_id:'calc'});
    assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
    assert.equal(receipt.output.outcome,outcome);
    assert.equal(receipt.output.process_status,processStatus);
    assert.deepEqual(receipt.output.nodes,[{node_id:'calc',status:nodeStatus}]);
    assert.equal(runtime.hasUnsettledWork(),false);
  });
}

test('SCN-43 observes completion before dispatch without stopping a finished process',async()=>{
  const {run,addNode,main}=fixture();
  const node=addNode('calc','calcdata');
  node.FRunning=true;
  const data={id:'8.1',ModelNode:node.data,Status:1,CanCancelProcess:true};
  data.Process={
    GetState:()=>{
      data.Status=3;
      node.FRunning=false;
      node.data.Status=4;
      return {Number:data.id,Status:data.Status};
    },
    Cancel:()=>assert.fail('stopped a finished process'),
  };
  installProcesses(main,[{data,isModel:true,childNodes:[]}]);
  const receipt=await run('cancel_process',{process_id:data.id,node_id:'calc'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.effect_possible,false);
  assert.equal(receipt.output.outcome,'completed');
});

for (const wait_ms of [0,undefined]) {
  test('SCN-42 releases a long native launch for exact cancellation with '+(wait_ms??'default')+' wait',async()=>{
    const {run,addNode,calls,runtime,main}=fixture({poll:()=>5_000});
    const node=addNode('calc','calcdata');
    const data={id:'9.1',ModelNode:node.data,Status:1,CanCancelProcess:true};
    let finishLaunch;
    data.Process={
      GetState:()=>({Number:data.id,Status:data.Status}),
      Cancel:()=>{
        calls.push(['cancel',data.id]);
        data.Status=4;
        node.FRunning=false;
        finishLaunch();
      },
    };
    installProcesses(main,[{data,isModel:true,childNodes:[]}]);
    node.data.Activate=()=>{
      calls.push(['activate','calc']);
      node.FRunning=true;
      return new Promise(resolve=>{finishLaunch=resolve;});
    };

    const started=await run('activate_node',{node_id:'calc',...(wait_ms===undefined?{}:{wait_ms})});
    assert.equal(started.status,'SUCCEEDED',JSON.stringify(started));
    assert.equal(started.output.result,'running');
    assert.equal(started.output.process_id,'9.1');
    assert.deepEqual(started.output.nodes,[{node_id:'calc',status:2,running:true}]);
    assert.equal(started.cleanup_complete,true);
    assert.equal(runtime.hasUnsettledWork(),false);
    const stopped=await run('cancel_process',{process_id:started.output.process_id,node_id:'calc'});
    assert.equal(stopped.output.outcome,'canceled',JSON.stringify(stopped));
    assert.deepEqual(calls,[['activate','calc'],['cancel','9.1']]);
  });
}

for (const cancelAt of ['shutdown','late process','in session','replaced process','first Stop fails'])
test('CLI shutdown handles a released scenario launch with cancellation '+cancelAt,async()=>{
  const firstStopFails=cancelAt==='first Stop fails';
  const lateProcess=cancelAt==='late process';
  const lateRows=[];
  let cleanupStarted=false;
  const {run,addNode,calls,main,nativeWorkflow,packageNode,tab,page,browser}=fixture({poll:()=>{
    if (lateProcess && cleanupStarted && !lateRows.length) lateRows.push(...rows);
    return 5_000;
  }});
  const nodes=[addNode('calc','calcdata')];
  if (firstStopFails) nodes.push(addNode('calc2','calcdata'));
  let finishLaunch;
  const running=()=>nodes.some(node=>node.FRunning);
  const rows=nodes.map((node,index)=>{
    const data={id:'9.'+(index+1),ModelNode:node.data,Status:1,CanCancelProcess:true};
    data.Process={
      GetState:()=>({Number:data.id,Status:data.Status}),
      Cancel:async()=>{
        calls.push(['cancel',data.id]);
        const alreadyCompleted=firstStopFails && index===0;
        data.Status=alreadyCompleted?3:4;
        node.FRunning=false;
        if (!running()) finishLaunch();
        if (alreadyCompleted) throw Error('Process already completed');
      },
    };
    return {data,isModel:true,childNodes:[]};
  });
  const [{data}]=rows;
  if (lateProcess) {
    data.Status=0;
    data.ProgressBarCls='bg-progress-ptpsNotResponding';
    installCollapsedProcesses(main,lateRows);
  } else installProcesses(main,rows);
  const activate=()=>{
    calls.push(firstStopFails?['activate all']:['activate','calc']);
    for (const node of nodes) node.FRunning=true;
    return new Promise(resolve=>{finishLaunch=resolve;});
  };
  nodes[0].data.Activate=nativeWorkflow.ActivateAll=activate;
  const started=firstStopFails?await run('activate_all',{wait_ms:0}):await run('activate_node',{node_id:'calc',wait_ms:0});
  assert.equal(started.output.result,'running');
  if (firstStopFails) assert.deepEqual(started.output.nodes.filter(node=>node.running).map(node=>node.node_id),['calc','calc2']);
  else assert.equal(started.output.process_id,lateProcess?undefined:data.id);
  if (cancelAt==='in session') {
    const stopped=await run('cancel_process',{process_id:data.id,node_id:'calc'});
    assert.equal(stopped.output.outcome,'canceled',JSON.stringify(stopped));
  }
  if (cancelAt==='replaced process') data.Process={...data.Process,
    Cancel:()=>calls.push(['unexpected replacement cancel'])};

  const map=main.FMapTree;
  packageNode.Package={};
  packageNode.HasRunningNodes=map.HasRunningNodes=running;
  map.PackageNodes={get Count(){return tab.isConnected?1:0;},Items:()=>packageNode};
  map.FServerConnection.Session.IsPackageModified=async()=>false;
  map.ClosePackage=async target=>{
    assert.equal(target,packageNode);
    assert.equal(running(),false,'native package close ran before all processes stopped');
    calls.push(['close']);
    tab.isConnected=false;
    return true;
  };
  let loggedOut=false;
  page.locator=query=>({
    locator:()=>page.locator(query),
    waitFor:async({state})=>assert.ok(state==='detached'?!tab.isConnected:loggedOut),
    innerText:async()=>map.FServerConnection.UserName,
    isVisible:async()=>!loggedOut,
    click:async()=>{if(query.includes('btnLogOut')){calls.push(['logout']);loggedOut=true;}},
  });
  page.waitForTimeout=ms=>ms<=100?new Promise(resolve=>setTimeout(resolve,ms)):new Promise(()=>{});
  page.waitForFunction=async fn=>{
    for (let i=0;i<8;i++) if (await page.evaluate(fn)) return;
    assert.fail('native close did not settle');
  };
  const options={sessionId:'session',documentId:ids.document_id,account:map.FServerConnection.UserName,
    packagePath:null,loginomUrl:'https://studio.example/app/',loginomBuild:'7.4.2',tabTid:workflow_ref.tab_tid,
    unsavedDraft:true,cliDiscard:'no_mutations',timeoutMs:cancelAt==='replaced process'?100:firstStopFails?1000:8000};
  // Cleanup shares a wall-clock deadline between the runner and browser.
  browser.Date=Date;
  const cleanupCode=makePackageCleanupCode(options);
  let cleanup;
  cleanupStarted=true;
  const shutdown=closeManagedResources({bridge:{close:async()=>{
    const raw=await runInNewContext('('+cleanupCode+')')(page);
    cleanup=parsePackageCleanupResult({content:[{type:'text',text:JSON.stringify(raw)}]},options);
    return {package_cleanup:{...cleanup,policy:'unsaved_draft'},browser_transport_closed:true,
      browser_process_terminated:true,clipboard_leases_retained:0};
  }}},[]);
  if (cancelAt==='replaced process') {
    await assert.rejects(shutdown,/LOGINOM_RUNTIME_CLEANUP_FAILED/);
    assert.equal(cleanup.reason,'RUNNING_NODES');
    assert.deepEqual(calls,[['activate','calc']]);
    return;
  }
  await shutdown.catch(error=>assert.fail(JSON.stringify({message:error.message,cleanup,calls})));
  assert.equal(cleanup.status,'SUCCEEDED');
  assert.deepEqual(calls,firstStopFails?[['activate all'],['cancel','9.1'],['cancel','9.2'],['close'],['logout']]:
    [['activate','calc'],['cancel','9.1'],['close'],['logout']]);
});

test('SCN-43 cancels only the exact running node process and verifies native cancellation',async()=>{
  const {run,addNode,calls,main}=fixture();
  const target=addNode('target','javascript','Duplicate'),other=addNode('other','javascript','Duplicate');
  target.FRunning=other.FRunning=true;
  const row=(id,node)=>{
    const data={id,ModelNode:node.data,Status:1,CanCancelProcess:true};
    data.Process={
      GetState:()=>Promise.resolve({Number:id,Status:data.Status}),
      Cancel:async()=>{
        calls.push(['cancel',id]);
        data.Status=4;
        data.CanCancelProcess=false;
        node.FRunning=false;
      },
    };
    return {data,isModel:true,childNodes:[]};
  };
  const chosen=row('7.1',target),sibling=row('7.2',other);
  const group=row('7',{data:null,FRunning:true});
  group.data.loaded=true;
  group.childNodes=[chosen,sibling];
  const groupCancel=group.data.Process.Cancel;
  group.data.Process.Cancel=async()=>{await groupCancel();other.FRunning=false;sibling.data.Status=4;};
  const progress=installProcesses(main,[group]);
  const mismatch=await run('cancel_process',{operation_id:'mismatch',node_id:'other',process_id:'7.1'});
  assert.equal(mismatch.status,'NOT_APPLIED',JSON.stringify(mismatch));
  assert.deepEqual(calls,[]);
  const result=await run('cancel_process',{node_id:'target',process_id:'7.1'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.process_status,4);
  assert.deepEqual(result.output.nodes,[{node_id:'target',status:2}]);
  assert.equal(sibling.data.Status,1);
  assert.equal(progress.FShowCompletedProcesses,false);
  assert.deepEqual(calls,[['cancel','7.1']]);
  other.FRunning=true;
  const groupResult=await run('cancel_process',{operation_id:'group',process_id:'7'});
  assert.equal(groupResult.status,'SUCCEEDED',JSON.stringify(groupResult));
  assert.deepEqual(groupResult.output.nodes,[{node_id:'other',status:2}]);
  assert.deepEqual(calls,[['cancel','7.1'],['cancel','7']]);
});

test('SCN-43 reads the full server error without a filter change or opening a MessageBox',async()=>{
  for (const checked of [false,true]){
    const {run,addNode,calls,main,browser}=fixture({origin:checked?'https://studio.example':'http://studio.example'});
    if (!checked) browser.crypto={};
    const node=addNode('js','javascript','JavaScript',3);
    const message='Error: bad input',stack='at <main>\n'+'\u0000😀'.repeat(1200)+'\n at module';
    const progress={FShowCompletedProcesses:checked};
    main.FConsolePanel={Controller:{FProgressForm:progress}};
    node.data.GetLastActivateExceptionInfo=async (ref,time)=>{
      ref.$={ExceptionClass:'ScriptException',Message:message,StackTrace:stack,InnerExceptions:[]};
      time.$=1;
      return true;
    };
    let diagnostic='',next={};
    for (let i=0;i<5;i++){
      const receipt=await run('read_error',{operation_id:'error-'+i,node_id:'js',...next});
      assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
      assert.equal(receipt.effect_possible,false);
      assert.equal(receipt.cleanup_complete,true);
      assert.equal(receipt.output.exception_class,'ScriptException');
      const reply=compactActionResult(receipt);
      assert.ok(Buffer.byteLength(JSON.stringify({...actionReply(reply,{userProfile:true}),structuredContent:reply}))<46000);
      diagnostic+=receipt.output.diagnostic;
      if (receipt.output.next_error_offset===undefined) break;
      next={error_offset:receipt.output.next_error_offset,error_ref:receipt.output.error_ref};
    }
    assert.equal(diagnostic,message+'\n'+stack);
    assert.equal(progress.FShowCompletedProcesses,checked);
    assert.deepEqual(calls,[]);
  }
});

test('SCN-42 redacts filesystem paths and inline secrets before paging and computing error_ref',async()=>{
  const {run,addNode,calls}=fixture();
  const node=addNode('js','javascript','JavaScript',3);
  const paths=[['','home','analyst','secret','data.csv'].join('/'),
    ['C:','Users','analyst','report.xlsx'].join('\\'),String.raw`\\test-server\share\fixture.csv`];
  const prefix='x'.repeat(2590)+' ';
  node.data.GetLastActivateExceptionInfo=async (ref,time)=>{
    ref.$={ExceptionClass:'ScriptException',Message:`${prefix}Failed to open "${paths[0]}"`,
      StackTrace:`at "${paths[1]}" from "${paths[2]}"`,
      InnerExceptions:[{Message:'options password='+'topsecret'+' pwd="fake value" Bearer fake~token'}]};
    time.$=1;
    return true;
  };
  const first=await run('read_error',{node_id:'js',error_offset:0});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.ok(first.output.next_error_offset);
  paths[0]=paths[0].replace('data.csv','different.csv');
  const second=await run('read_error',{operation_id:'next-error-page',node_id:'js',
    error_offset:first.output.next_error_offset,error_ref:first.output.error_ref});
  assert.equal(second.status,'SUCCEEDED',JSON.stringify(second));
  assert.equal(second.output.next_error_offset,undefined);
  assert.equal(first.output.diagnostic+second.output.diagnostic,
    prefix+'Failed to open "[redacted-path]"\nat "[redacted-path]" from "[redacted-path]"\n'+
    'options password= [redacted] pwd= [redacted] [redacted]');
  assert.deepEqual(calls,[]);
});

test('SCN-42 redacts unquoted paths with spaces and parentheses before paging errors and console rows',async()=>{
  const {run,addNode,calls,main}=fixture();
  const node=addNode('js','javascript','JavaScript',3);
  const messages=[
    ['Failed to open ',['C:','Program Files (x86)','Loginom'],'\\','client.lgp',': access denied'],
    ['Cannot read ',['','','fileserver','Project Files'],'\\','report.v1. (draft).csv','; read failed','report.v1. (final).csv'],
    ['could not open ',['','srv','Project Files'],'/','report.v1. (draft).csv','\nStack:','report.v1. (final).csv'],
    ['Cannot open ',['','srv','Project Files'],'/','report.v1 (draft).csv',', check permissions','report.v1 (final).csv'],
    ['Failed to open ',['C:','Program Files (x86)','Loginom'],'\\','report.v1. (draft).csv','','report.v1. (final).csv'],
  ];
  const lines=renamed=>messages.map(([before,directory,separator,file,after,renamedFile='renamed-'+file])=>
    before+directory.join(separator)+separator+(renamed?renamedFile:file)+after);
  const expected=messages.map(([before,,,,after])=>before+'[redacted-path]'+after);
  const prefix='x'.repeat(2590)+' ';
  let renamed=false;
  node.data.GetLastActivateExceptionInfo=async (ref,time)=>{
    ref.$={ExceptionClass:'ScriptException',Message:prefix+lines(renamed).join('\n')};
    time.$=1;
    return true;
  };
  const panel={collapsed:false};
  const store={getRange:()=>lines(renamed).map(Message=>({data:{ModelNode:node.data,Message}}))};
  panel.Controller={View:panel,Items:{grdConsole:{getStore:()=>store}}};
  main.FConsolePanel=panel;

  const first=await run('read_error',{node_id:'js'});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.equal(first.output.next_error_offset,2600);
  assert.match(first.output.error_ref,/^[0-9a-f]{16}$/);
  const next=await run('read_error',{operation_id:'same-error-next-page',node_id:'js',
    error_offset:first.output.next_error_offset,error_ref:first.output.error_ref});
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
  assert.equal(next.output.next_error_offset,undefined);
  assert.equal(first.output.diagnostic+next.output.diagnostic,prefix+expected.join('\n'));
  assert.deepEqual(first.output.console,{status:'observed',rows:expected});
  renamed=true;
  const renamedFirst=await run('read_error',{operation_id:'renamed-error-first-page',node_id:'js'});
  assert.equal(renamedFirst.status,'SUCCEEDED',JSON.stringify(renamedFirst));
  assert.deepEqual(renamedFirst.output,first.output);
  const renamedNext=await run('read_error',{operation_id:'renamed-error-next-page',node_id:'js',
    error_offset:first.output.next_error_offset,error_ref:first.output.error_ref,console_offset:0});
  assert.equal(renamedNext.status,'SUCCEEDED',JSON.stringify(renamedNext));
  assert.equal(renamedNext.output.diagnostic,next.output.diagnostic);
  assert.deepEqual(renamedNext.output.console,first.output.console);
  assert.deepEqual(calls,[]);
});

test('SCN-42 preserves the sentence after an unquoted path',async()=>{
  const {run,addNode,calls}=fixture();
  const node=addNode('js','javascript','JavaScript',3);
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'ScriptException',Message:'Open /srv/input.csv. Check permissions.'};
    return true;
  };
  const receipt=await run('read_error',{node_id:'js'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.output.diagnostic,'Open [redacted-path]. Check permissions.');
  assert.deepEqual(calls,[]);
});

test('SCN-42 redacts 60,000- and 120,000-character paths with and without Unicode line separators',async t=>{
  for (const length of [60_000,120_000]){
    for (const lineSeparators of ['', '\u2028\u2029']){
      const {run,addNode,calls}=fixture();
      const node=addNode('js','javascript','JavaScript',3);
      const directory='/srv/',part='x.v1. (draft).csv ',suffix='.csv'+lineSeparators;
      const stem=directory+part.repeat(Math.floor((length-directory.length-suffix.length)/part.length));
      const message=stem.padEnd(length-suffix.length,'x')+suffix;
      let start;
      node.data.GetLastActivateExceptionInfo=async ref=>{
        ref.$={ExceptionClass:'ScriptException',Message:message};
        start=performance.now();
        return true;
      };
      const receipt=await run('read_error',{node_id:'js'});
      const elapsed=performance.now()-start;
      t.diagnostic(`${length} characters, ${lineSeparators?'with':'without'} line separators: ${elapsed.toFixed(2)} ms`);
      assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
      assert.equal(receipt.output.diagnostic,'[redacted-path]'+lineSeparators);
      assert.ok(elapsed<50,`expected under 50 ms, took ${elapsed.toFixed(2)} ms`);
      assert.deepEqual(calls,[]);
    }
  }
});

test('SCN-43 redacts server credentials before splitting the diagnostic into pages',async()=>{
  const {run,addNode}=fixture();
  const node=addNode('rest','restrequest','REST',3);
  const signature='fake-presigned-request-signature';
  const url='https://fake-user:fake-password@example.test/path?keep=42&X-Amz-Signature='+signature+
    '&X-Amz-Credential=fake-signing-credential%2Fscope&X-Amz-Security-Token=fake-session-token'+
    '&X-Auth-Token=fake-query-token&access_token=fake-access-token&sig=fake-short-signature';
  const headers=['Proxy-Authorization','Set-Cookie','X-Api-Key','Api-Key',
    'X-Auth-Token','x-access-token','X-CSRF-Token','X-Amz-Signature','X-Amz-Credential','X-Amz-Security-Token',
    'X-Auth-Service.Id','X-Recovery-Secret','X-Server-Password','Service-ApiKey-Id'];
  const prefix='x'.repeat(2600-url.indexOf(signature)-3)+' ';
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'RestException',Message:prefix+url,
      StackTrace:['at request','Authorization: Bearer fake-bearer-value','Cookie: name=fake-cookie-value',
        ...headers.map(name=>name+': fake-value with suffix'),
        'status=500&X-Amz-Signature=fake-fragment-signature&keep=42','at scenario'].join('\n')};
    return true;
  };

  const first=await run('read_error',{node_id:'rest'});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.ok(first.output.next_error_offset);
  const second=await run('read_error',{operation_id:'next-error-page',node_id:'rest',
    error_offset:first.output.next_error_offset,error_ref:first.output.error_ref});
  assert.equal(second.status,'SUCCEEDED',JSON.stringify(second));
  assert.equal(second.output.next_error_offset,undefined);
  assert.equal(first.output.diagnostic+second.output.diagnostic,
    prefix+'https://example.test/path?keep=42&X-Amz-Signature=%5Bredacted%5D&X-Amz-Credential=%5Bredacted%5D'+
    '&X-Amz-Security-Token=%5Bredacted%5D&X-Auth-Token=%5Bredacted%5D&access_token=%5Bredacted%5D&sig=%5Bredacted%5D\n'+
    ['at request','Authorization: [redacted]','Cookie: [redacted]',...headers.map(name=>name+': [redacted]'),
      'status=500&X-Amz-Signature= [redacted]&keep=42','at scenario'].join('\n'));
});

test('SCN-42 masks dotted response headers in the browser diagnostic',async()=>{
  const {run,addNode}=fixture();
  const node=addNode('js','javascript','JavaScript',3);
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'ScriptException',
      Message:'response.headers.Set-Cookie: '+'fictional-value\nresponse.status: 500'};
    return true;
  };

  const receipt=await run('read_error',{node_id:'js'});
  assert.equal(receipt.status,'SUCCEEDED');
  assert.ok(receipt.output.diagnostic==='response.headers.Set-Cookie: [redacted]\nresponse.status: 500',
    'mask the response header value and retain the following status');
});

test('SCN-43 reads and paginates a loading console, then restores its collapsed panel and Processes tab',async()=>{
  let loading=false,polls=0,storeFailed=false,visible=true;
  const {run,addNode,calls,main}=fixture({poll:()=>{
    assert.equal(active,consoleTab);
    assert.equal(panel.collapsed,false);
    loading=false;
    polls++;
    return 100;
  }});
  const node=addNode('js','javascript','JavaScript',3);
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'ScriptException',Message:'script failed'};
    return true;
  };
  const path=['','home','analyst','failed.csv'].join('/');
  const rows=Array.from({length:6},(_,i)=>({data:{ModelNode:node.data,
    Message:i+' could not open '+path+' pwd='+'fake-value'}}));
  const store={isLoading:()=>loading,getRange:()=>{
    assert.equal(panel.collapsed,false);
    assert.equal(active,consoleTab);
    assert.equal(loading,false);
    if (storeFailed) throw Error('Store read failed');
    return rows;
  }};
  const processesTab={},tabs={getActiveTab:()=>active,setActiveTab:tab=>{
    active=tab;
    if (tab===consoleTab) loading=true;
  }};
  let active=processesTab;
  const consoleTab={ownerCt:tabs},grid={ownerCt:consoleTab,getStore:()=>store};
  const panel={collapsed:true,isVisible:()=>visible,show:()=>{visible=true;},hide:()=>{visible=false;},expand:()=>{
    assert.equal(visible,true);
    panel.collapsed=false;
    panel.Controller.Items.grdConsole=grid;
  },collapse:()=>{
    assert.equal(active,processesTab);
    panel.collapsed=true;
    delete panel.Controller.Items.grdConsole;
  }};
  const menuItem={checked:true,setChecked:checked=>calls.push(['completed filter',checked])};
  const progress={FShowCompletedProcesses:true,Items:{mniShowCompletedProcesses:menuItem}};
  panel.Controller={View:panel,Items:{},FProgressForm:progress};
  main.FConsolePanel=panel;

  const first=await run('read_error',{node_id:'js'});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.equal(first.effect_possible,false);
  assert.deepEqual(first.output.console,{status:'observed',
    rows:Array.from({length:5},(_,i)=>i+' could not open [redacted-path] pwd= [redacted]'),next_offset:5});
  assert.equal(panel.collapsed,true);
  assert.equal(active,processesTab);
  const second=await run('read_error',{operation_id:'next-console-page',node_id:'js',
    console_offset:first.output.console.next_offset});
  assert.equal(second.status,'SUCCEEDED',JSON.stringify(second));
  assert.deepEqual(second.output.console,{status:'observed',rows:['5 could not open [redacted-path] pwd= [redacted]']});
  assert.equal(panel.collapsed,true);
  assert.equal(active,processesTab);
  storeFailed=true;
  visible=false;
  const failed=await run('read_error',{operation_id:'console-store-failed',node_id:'js'});
  assert.equal(failed.status,'SUCCEEDED',JSON.stringify(failed));
  assert.equal(failed.output.diagnostic,'script failed');
  assert.deepEqual(failed.output.console,{status:'unobserved',rows:[]});
  assert.equal(visible,false);
  assert.equal(panel.collapsed,true);
  assert.equal(active,processesTab);
  assert.equal(progress.FShowCompletedProcesses,true);
  assert.equal(menuItem.checked,true);
  assert.equal(polls,3);
  assert.deepEqual(calls,[]);
});

test('SCN-43 waits for rows in an initially empty nested console and restores the panel after each page',async()=>{
  let polls=0,loadRows=true;
  const {run,addNode,calls,main,browser}=fixture({poll:()=>{
    assert.equal(panel.collapsed,false);
    if (++polls===2 && loadRows) store.data.items=records;
    return 100;
  }});
  const node=addNode('js','javascript','JavaScript',3);
  const other=addNode('other','javascript','Other',3);
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={Message:'script failed'};
    return true;
  };
  const path=['','srv','input.csv'].join('/');
  const records=Array.from({length:7},(_,i)=>({data:{ModelNode:node.data,
    Message:i+' failed to open '+path+': pwd=fake-example'}}));
  records.splice(2,0,{data:{ModelNode:other.data,Message:'Unrelated error'}});
  const store={data:{items:[]},isLoading:()=>false,getRange:()=>store.data.items};
  const query=browser.document.querySelectorAll;
  const mask={isConnected:true,getBoundingClientRect:()=>({width:10,height:10})};
  browser.document.querySelectorAll=selector=>panel.collapsed===false && polls===1 && selector.includes('.x-mask-msg')
    ?[mask]:query(selector);
  const transitions=[];
  const panel={collapsed:true,expand:animate=>{
    transitions.push(['expand',animate]);
    panel.collapsed=false;
    polls=0;
  },collapse:(direction,animate)=>{
    transitions.push(['collapse',direction,animate]);
    panel.collapsed=true;
    store.data.items=[];
  }};
  panel.Controller={View:panel,FConsoleForm:{Items:{grdConsole:{getStore:()=>store}}}};
  main.FConsolePanel=panel;

  const expected=Array.from({length:7},(_,i)=>i+' failed to open [redacted-path]: pwd= [redacted]');
  const first=await run('read_error',{node_id:'js'});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.equal(first.effect_possible,false);
  assert.deepEqual(first.output.console,{status:'observed',rows:expected.slice(0,5),next_offset:5});
  assert.equal(panel.collapsed,true);
  panel.FConsoleForm={FLogGrid:{Store:store}};
  delete panel.Controller.FConsoleForm;
  delete store.getRange;
  const second=await run('read_error',{operation_id:'next-nested-console-page',node_id:'js',
    console_offset:first.output.console.next_offset});
  assert.equal(second.status,'SUCCEEDED',JSON.stringify(second));
  assert.deepEqual(second.output.console,{status:'observed',rows:expected.slice(5)});
  assert.equal(panel.collapsed,true);
  loadRows=false;
  const empty=await run('read_error',{operation_id:'empty-nested-console',node_id:'js'});
  assert.equal(empty.status,'SUCCEEDED',JSON.stringify(empty));
  assert.deepEqual(empty.output.console,{status:'unobserved',rows:[]});
  assert.equal(panel.collapsed,true);
  assert.deepEqual(transitions,Array.from({length:3},()=>[['expand',false],['collapse',null,false]]).flat());
  assert.deepEqual(calls,[]);
});

for (const [gridState,gridRows] of [
  ['contains an unattributed message',[{data:{Message:'Node B failed'}}]],
  ['is empty',[]],
]) {
  test('SCN-43 pages matching process errors when the flat console '+gridState,async()=>{
    const processRows=[];
    const {run,addNode,calls,main}=fixture({poll:()=>{
      assert.equal(panel.collapsed,false);
      assert.equal(active,consoleTab);
      if (!processRows.length) processRows.push(...loadedRows);
      return 100;
    }});
    const node=addNode('a','javascript','Node A',3);
    const other=addNode('b','javascript','Node B',3);
    node.data.GetLastActivateExceptionInfo=async ref=>{
      ref.$={Message:'Node A failed'};
      return true;
    };
    const errors=Array.from({length:6},(_,i)=>'Node A process error '+i);
    const loadedRows=['Node B failed',...errors].map((ErrorDetails,index)=>({
      isModel:true,childNodes:[],data:{ModelNode:index===0?other.data:node.data,ErrorDetails},
    }));
    installProcesses(main,processRows);
    const panel=main.FConsolePanel;
    const processesTab={};
    let active=processesTab;
    const tabs={getActiveTab:()=>active,setActiveTab:tab=>{active=tab;}};
    const consoleTab={ownerCt:tabs};
    const store={getRange:()=>gridRows};
    panel.Controller.FConsoleForm={View:consoleTab,FLogGrid:{getStore:()=>store}};
    panel.collapsed=true;
    panel.expand=()=>{panel.collapsed=false;};
    panel.collapse=()=>{
      assert.equal(active,processesTab);
      panel.collapsed=true;
      processRows.length=0;
    };

    const first=await run('read_error',{node_id:'a'});
    assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
    assert.deepEqual(first.output.console,{status:'observed',rows:errors.slice(0,5),next_offset:5});
    assert.equal(panel.collapsed,true);
    assert.equal(active,processesTab);
    const second=await run('read_error',{operation_id:'next-process-error-page',node_id:'a',
      console_offset:first.output.console.next_offset});
    assert.equal(second.status,'SUCCEEDED',JSON.stringify(second));
    assert.deepEqual(second.output.console,{status:'observed',rows:errors.slice(5)});
    assert.equal(panel.collapsed,true);
    assert.equal(active,processesTab);
    assert.deepEqual(calls,[]);
  });
}

test('SCN-43 waits for the matching native process error and restores the hidden panel',async()=>{
  let pendingRoot;
  const {run,addNode,calls,main}=fixture({poll:()=>{
    if (pendingRoot) {
      pendingRoot.childNodes.push(group);
      pendingRoot=null;
    }
    return 100;
  }});
  const node=addNode('js','javascript','JavaScript',3);
  const unrelated=addNode('other','javascript','Other',3);
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={Message:'script failed'};
    return true;
  };
  const file=['C:','Users','analyst','fixture.txt'].join('\\');
  const row={isModel:true,childNodes:[],data:{ModelNode:node.data,ErrorDetails:'Cannot read '+file}};
  const other={isModel:true,childNodes:[],data:{ModelNode:unrelated.data,ErrorDetails:'Unrelated error'}};
  const group=installCollapsedProcesses(main,[row,other]);
  const panel=main.FConsolePanel;
  const expand=panel.expand;
  panel.expand=()=>{
    expand();
    pendingRoot=panel.Controller.FProgressForm.FTreeStore.getRoot();
    pendingRoot.childNodes.pop();
  };
  let visible=false;
  panel.isVisible=()=>visible;
  panel.show=()=>{visible=true;};
  panel.hide=()=>{visible=false;};
  group.collapse=()=>{
    assert.equal(panel.collapsed,false);
    group.data.loaded=false;
    group.childNodes=[];
  };

  const receipt=await run('read_error',{node_id:'js'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.deepEqual(receipt.output.console,{status:'observed',rows:['Cannot read [redacted-path]']});
  assert.equal(panel.collapsed,true);
  assert.equal(visible,false);
  assert.deepEqual(calls,[]);
});

for (const mode of ['activate_node','deactivate_node','cancel_process']) {
  test('inspect and recover verify an ambiguous '+mode+' without repeating the mutation',async()=>{
    const {run,runtime,addNode,calls,main}=fixture();
    const node=addNode('calc','calcdata','Calculator',mode==='deactivate_node'?4:2);
    const params={operation_id:'original',node_id:'calc'};
    let status=await node.data.Status,failRead=false;
    Object.defineProperty(node.data,'Status',{get(){
      if (failRead) {failRead=false;throw Error('Temporary native status failure');}
      return status;
    }});
    node.data.Activate=()=>{calls.push(mode);status=4;failRead=true;};
    node.data.Deactivate=()=>{calls.push(mode);status=2;failRead=true;};
    if (mode==='cancel_process'){
      node.FRunning=true;
      const data={id:'8.1',Status:1,ModelNode:node.data,CanCancelProcess:true};
      data.Process={
        GetState:()=>({Number:data.id,Status:data.Status}),
        Cancel:()=>{calls.push(mode);data.Status=4;node.FRunning=false;failRead=true;},
      };
      installProcesses(main,[{data,isModel:true,childNodes:[]}]);
      params.process_id=data.id;
    }

    const original=await run(mode,params);
    assert.equal(original.status,'AMBIGUOUS',JSON.stringify(original));
    const inspection=await runtime.inspect({operationId:'original'});
    assert.equal(inspection.output.state,'pending');
    assert.deepEqual(inspection.output.recovery_options,['accept_observed_state']);
    await assert.rejects(run('read_error',{node_id:'calc'}),/pending Dock operation/);

    const observed=await runtime.observe({scope:'all'});
    const proof=await runtime.recover('original',{strategy:'accept_observed_state',
      recoveryOperationId:'recovery',observationId:observed.output.observation_id});
    assert.equal(proof.status,'SUCCEEDED',JSON.stringify(proof));
    assert.deepEqual(proof.output.nodes,[{node_id:'calc',status}]);
    if (mode==='cancel_process') assert.equal(proof.output.outcome,'canceled');
    const {recovery_operation_id,...originalProof}=proof;
    assert.deepEqual(await run(mode,params),originalProof);
    assert.deepEqual(calls,[mode]);
    assert.equal(runtime.hasUnsettledWork(),false);
  });
}

test('recovery releases an expired deactivation with the observed state when its postcondition is unproven',async()=>{
  const {run,runtime,addNode,calls}=fixture({poll:()=>3_000});
  const node=addNode('calc','calcdata','Calculator',4);
  node.data.Deactivate=()=>{calls.push('deactivate');throw Error('Native command interrupted');};
  const receipt=await run('deactivate_node',{operation_id:'original',node_id:'calc'});
  assert.equal(receipt.status,'AMBIGUOUS');
  assert.equal((await runtime.inspect({operationId:'original'})).output.state,'pending');
  const observed=await runtime.observe({scope:'all'});
  const proof=await runtime.recover('original',{strategy:'accept_observed_state',
    recoveryOperationId:'recovery',observationId:observed.output.observation_id});
  assert.equal(proof.output.result,'observed');
  assert.deepEqual(proof.output.nodes,[{node_id:'calc',status:4}]);
  assert.deepEqual(calls,['deactivate']);
  assert.equal(runtime.hasUnsettledWork(),false);
});

test('an uncertain reply is retained and cannot start another execution',async()=>{
  const {run,runtime,addNode,calls}=fixture({loseReply:true});
  addNode('js','javascript');
  const args={operation_id:'original',node_id:'js',confirm_external_effects:true};
  const original=await run('activate_node',args);
  assert.equal(original.status,'AMBIGUOUS',JSON.stringify(original));
  assert.deepEqual(await run('activate_node',args),original);
  await assert.rejects(run('activate_node',{...args,operation_id:'another'}),/pending Dock operation/);
  assert.deepEqual(calls,[['activate','js']]);
  const inspection=await runtime.inspect({operationId:'original'});
  assert.equal(inspection.output.state,'resolved');
  assert.deepEqual(calls,[['activate','js']]);
});

test('SCN-42 redacts ODBC pwd/password values and forward-slash UNC paths without corrupting URLs',async()=>{
  const {run,addNode,calls}=fixture();
  const node=addNode('odbc','odbcexport','ODBC',3);
  const lines=[
    'Driver={ODBC};Server=db;Uid=sa;Pwd={example password};',
    'Driver={ODBC};Server=db;Uid=sa;Password={a b c};',
    'Driver={ODBC};Server=db;Uid=sa;Pwd={a}}b c};',
    'Driver={ODBC};Server=db;Uid=sa;Pwd=example phrase;',
    'Driver={ODBC};Server=db;Uid=sa;Pwd=example&phrase',
    'Cannot open //host/share/dir/secret.lgp now',
    'Cannot open "//host/share/dir/secret.lgp" now',
    'http://example.invalid/a https://example.invalid/a file:///tmp/a',
    'Cannot open //example.invalid/share/Finance,2026/report.lgp now',
    'Open /srv/report,2026.csv, /srv/next.csv, check permissions',
    'Open C:\\Finance, 2026\\report.lgp now',
  ];
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'OdbcException',Message:lines.join('\n')};
    return true;
  };
  const receipt=await run('read_error',{node_id:'odbc'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  const out=receipt.output.diagnostic.split('\n');
  assert.equal(out.length,lines.length);
  for (const [index,leak] of [[0,'password};'],[1,'b c};'],[2,'}}b c};'],[3,'phrase;'],[4,'&phrase']]) {
    assert.ok(!out[index].includes(leak),`leaked ${leak} in ${out[index]}`);
    assert.match(out[index],/\[redacted\]/);
  }
  assert.equal(out[5],'Cannot open [redacted-path] now');
  assert.equal(out[6],'Cannot open "[redacted-path]" now');
  assert.equal(out[7],'http://example.invalid/a https://example.invalid/a [redacted-path]');
  assert.equal(out[8],'Cannot open [redacted-path] now');
  assert.equal(out[9],'Open [redacted-path], [redacted-path], check permissions');
  assert.equal(out[10],'Open [redacted-path] now');
  assert.deepEqual(calls,[]);
});

test('SCN-42 masks an OAuth user code in read_error',async()=>{
  const {run,addNode}=fixture();
  const node=addNode('js','js','JS',3);
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'RequestException',Message:'https://example.invalid/activate?user_code=FIXTURE1'};
    return true;
  };
  const receipt=await run('read_error',{node_id:'js'});
  assert.equal(receipt.status,'SUCCEEDED',JSON.stringify(receipt));
  assert.equal(receipt.output.diagnostic,'https://example.invalid/activate?user_code=%5Bredacted%5D');
});

test('SCN-42 redacts adjacent fields and compact URL lists in read_error',async()=>{
  const {run,addNode}=fixture();
  const node=addNode('js','js','JS',3);
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'RequestException',Message:quotedUrlDiagnostics.map(([,input])=>input).join('\n')};
    return true;
  };
  const receipt=await run('read_error',{node_id:'js'});
  assert.equal(receipt.status,'SUCCEEDED');
  assert.deepEqual(receipt.output.diagnostic.split('\n'),quotedUrlDiagnostics.map(([,,expected])=>expected));
});

test('SCN-42 redacts ODBC, URL and OAuth diagnostic tails in read_error',async()=>{
  const {run,addNode}=fixture();
  const node=addNode('js','js','JS',3);
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'RequestException',Message:diagnosticTailCases.map(([,input])=>input).join('\n')};
    return true;
  };
  const receipt=await run('read_error',{node_id:'js'});
  assert.equal(receipt.status,'SUCCEEDED');
  assert.deepEqual(receipt.output.diagnostic.split('\n'),diagnosticTailCases.map(([,,expected])=>expected));
});

test('SCN-42 redacts runtime credential boundaries in read_error',async()=>{
  const {run,addNode}=fixture();
  const node=addNode('js','js','JS',3);
  const json='{"user_code":"FIXTUREVALUE","error_code":"E42","status_code":500}';
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'RequestException',Message:[json,...runtimeBoundaryDiagnostics.map(([,input])=>input)].join('\n')};
    return true;
  };
  let receipt=await run('read_error',{node_id:'js'});
  assert.equal(receipt.status,'SUCCEEDED');
  let diagnostic=receipt.output.diagnostic;
  while (receipt.output.next_error_offset!==undefined){
    const {next_error_offset,error_ref}=receipt.output;
    assert.equal(next_error_offset,diagnostic.length);
    receipt=await run('read_error',{operation_id:`runtime-boundaries-${next_error_offset}`,
      node_id:'js',error_offset:next_error_offset,error_ref});
    assert.equal(receipt.status,'SUCCEEDED');
    assert.ok(receipt.output.diagnostic.length>0);
    diagnostic+=receipt.output.diagnostic;
  }
  const [jsonDiagnostic,...lines]=diagnostic.split('\n');
  assert.doesNotMatch(jsonDiagnostic,/FIXTUREVALUE/);
  assert.match(jsonDiagnostic,/"error_code":"E42","status_code":500/);
  assert.equal(lines.join('\n'),runtimeBoundaryDiagnostics.map(([,,expected])=>expected).join('\n'));
});

test('SCN-42 hides ODBC password tails without consuming the next field or line',async()=>{
  const {run,addNode}=fixture();
  const node=addNode('odbc','odbcexport','ODBC',3);
  node.data.GetLastActivateExceptionInfo=async ref=>{
    ref.$={ExceptionClass:'OdbcException',Message:[
      'PWD = {abc}};fixture};Server=db',
      'Uid=sa;Password=ab"fixture;Server=db',
      "Password=ab cd'fixture",
      'Pwd = "abc;fixture',
      'status=500',
    ].join('\n')};
    return true;
  };
  const receipt=await run('read_error',{node_id:'odbc'});
  assert.equal(receipt.status,'SUCCEEDED');
  assert.equal(receipt.output.diagnostic,[
    'PWD = [redacted];Server=db',
    'Uid=sa;Password= [redacted];Server=db',
    'Password= [redacted]',
    'Pwd = [redacted]',
    'status=500',
  ].join('\n'));
});

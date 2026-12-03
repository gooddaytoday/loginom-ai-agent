import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { makeModuleScenarioCode } from '../lib/module-scenario.mjs';

const origin='https://studio.example';
const prefix='MF;TF-1';
const tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
const base='Сервер>Пакеты>Пакет';
const crumbTid=path=>prefix+';cnrNaviMode;b.s_'+path;
const moduleTid=prefix+';PackageListForm;headercontainer;title_Контроль';
const targetTid=prefix+';ListViewForm;MapTreeForm;colNavigation_'+base+'>Контроль>Сценарий';
const graphTid=prefix+';ModelForm;cmpDiagram';

function fixture({lostReply=false}={}) {
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelForm {}
  const pkg=new PackageTreeNode(), module={ParentNode:pkg}, targetModule={ParentNode:pkg};
  const source=Object.assign(new WorkFlowTreeNode(),{ParentNode:module});
  const target=Object.assign(new WorkFlowTreeNode(),{ParentNode:targetModule});
  module.FWorkflowNode=source;
  targetModule.FWorkflowNode=target;
  const connection={Connected:true, Session:{}, UserName:'worker'};
  const tabController={Node:{data:{node:source}},FController:new ModelForm()};
  const tabEl=element(tabTid,'',true);
  const pkgCrumb=element(crumbTid(base),'Пакет',false,pkg);
  const moduleCard=element(moduleTid,'Контроль');
  const scenarioRow=element(targetTid,'Сценарий');
  const graph=element(graphTid);
  tabController.FController.FDiagram={FmxGraph:{container:graph}};
  const fixedCrumbs=[element(crumbTid('Сервер'),'Сервер'),element(crumbTid('Сервер>Пакеты'),'Пакеты'),pkgCrumb];
  const unitCrumb=element(crumbTid(base+'>Модуль1'),'Модуль1',false,module);
  const targetCrumb=element(crumbTid(base+'>Контроль'),'Контроль',false,targetModule);
  const labels=[...fixedCrumbs,unitCrumb,element(crumbTid(base+'>Модуль1>Сценарий'),'Сценарий',false,source)];
  const workflowRef={workflow_id:'old',tab_tid:tabTid,prefix,navigation_path:labels.map(({tid,textContent})=>({tid,label:textContent}))};

  let controls=[...labels,graph];
  const gestures=[];
  function element(tid,textContent='',active=false,node=null) {
    return {tid,id:tid,textContent,node,isConnected:true,getAttribute:()=>tid, getBoundingClientRect:()=>({width:20,height:20}),
      classList:{contains:()=>active}};
  }
  const document={querySelectorAll(selector){
    const elems=[tabEl,...controls];
    if(selector.startsWith('[data-tid^='))return elems.filter(e=>e.tid.startsWith(JSON.parse(selector.slice(11,-1))));
    if(selector.startsWith('[data-tid='))return elems.filter(e=>e.tid===JSON.parse(selector.slice(10,-1)));
    return [];
  }};
  const state={id:'doc',document,receipts:new Map([['open',{phase:'verified',workflowId:'old',
    packageNode:pkg,tab:tabEl,crumbs:workflowRef.navigation_path,stepWorkflowNode:source,
    stepSession:{connection,nativeSession:connection.Session,account:connection.UserName},
    request:JSON.stringify({session:'session'})
  }]])};
  const ctx=vm.createContext({document,location:{origin,pathname:'/app/'},getComputedStyle:()=>({visibility:'visible',display:'block'}),
    __loginomDockPreparationV1:state, Ext:{getCmp(id){
      const e=[tabEl,...controls].find(item=>item.id===id);
      return e&&{el:{dom:e},_node:{data:{node:e.node}}};
    }},bg:{app:{Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,
      Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>({Controller:tabController})}}}}}
    }}});
  const setNode=node=>{tabController.Node.data.node=node;};
  const gesture=(tid,options)=>{
    if(options.trial)return;
    gestures.push(tid);
    switch(tid){
      case pkgCrumb.tid:
        setNode(pkg);
        controls=[...fixedCrumbs,moduleCard];
        break;
      case moduleTid:
        setNode(targetModule);
        controls=[...fixedCrumbs,targetCrumb,scenarioRow];
        break;
      case targetTid:
        setNode(target);
        controls=[...fixedCrumbs,targetCrumb,element(crumbTid(base+'>Контроль>Сценарий'),'Сценарий',false,target),graph];
        if(lostReply)throw Error('Click acknowledgement lost');
        break;
      default:
        assert.fail('Unexpected UI gesture');
    }
  };
  const page={evaluate:(fn,input)=>{ctx.input=input;return vm.runInContext('('+fn.toString()+')(input)',ctx);},
    locator:selector=>{
      const tid=JSON.parse(selector.slice(10,-1));
      return {click:async options=>gesture(tid,options),dblclick:async options=>gesture(tid,options)};
    },waitForTimeout:async()=>{}};
  return {gestures,state,run:()=>vm.runInNewContext('('+makeModuleScenarioCode({
    origin,pathname:'/app/',build:'7.4.2',sessionId:'session',documentId:'doc',workflowRef,sourceOperation:'open',
    operationId:'switch',moduleName:'Контроль',timeoutMs:1000
  })+')')(page)};
}

test('MOD-05 activates another module’s scenario and issues a reference to its graph',async()=>{
  const {run,gestures,state}=fixture();
  const result=await run();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(Array.from(result.output.workflow_ref.navigation_path,c=>c.label).slice(-2),['Контроль','Сценарий']);
  assert.notEqual(result.output.workflow_ref.workflow_id,'old');
  assert.equal(state.receipts.get('open').phase,'superseded');
  assert.equal(state.receipts.get('switch').navigationSource,state.receipts.get('open'));
  assert.deepEqual(gestures,[crumbTid(base),moduleTid,targetTid]);
});

test('MOD-05 reports an unknown gesture outcome and never issues it again',async()=>{
  const {run,gestures,state}=fixture({lostReply:true});
  const result=await run();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(result.effect_possible,true);
  assert.equal(state.receipts.get('open').phase,'verified');
  assert.equal((await run()).status,'NOT_APPLIED');
  assert.deepEqual(gestures,[crumbTid(base),moduleTid,targetTid]);
});

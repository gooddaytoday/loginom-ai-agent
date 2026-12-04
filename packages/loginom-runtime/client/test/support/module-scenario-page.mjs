import assert from 'node:assert/strict';
import vm from 'node:vm';

const origin='https://studio.example';
const prefix='MF;TF-1';
const tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
const base='Сервер>Пакеты>Пакет';
const crumbTid=path=>prefix+';cnrNaviMode;b.s_'+path;
const moduleTid=prefix+';PackageListForm;cntTile;ListView;headercontainer;title_Контроль';
const targetTid=prefix+';ListViewForm;MapTreeForm;colNavigation_'+base+'>Контроль>Сценарий';
const graphTid=prefix+';ModelForm;cmpDiagram';

export function modulePage({lostClick=false,duplicate=false,changeOwner=false,foreignControl=null}={}) {
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelForm {}
  class ListViewForm {}
  const pkg=new PackageTreeNode(), module={ParentNode:pkg}, targetModule={ParentNode:pkg};
  const source=Object.assign(new WorkFlowTreeNode(),{ParentNode:module});
  const target=Object.assign(new WorkFlowTreeNode(),{ParentNode:targetModule});
  module.FWorkflowNode=source;
  targetModule.FWorkflowNode=target;
  const connection={Connected:true, Session:{}, UserName:'worker',FRemoteSession:{}};
  const tabController={Node:{data:{node:source}},FController:new ModelForm()};
  const tabEl=element(tabTid,'',true);
  const pkgCrumb=element(crumbTid(base),'Пакет',false,pkg);
  const moduleCard=element(moduleTid,'Контроль');
  const scenarioRow=element(targetTid,'Сценарий');
  const graph=element(graphTid);
  tabController.FController.FDiagram={FmxGraph:{container:graph}};
  const graphForm=tabController.FController;
  const packageRoot=element(prefix+';PackageListForm'),moduleRoot=element(prefix+';ListViewForm');
  const packageForm={FView:{el:{dom:packageRoot}}};
  const moduleForm=Object.assign(new ListViewForm(),{FView:{el:{dom:moduleRoot}}});
  moduleCard.parentElement=packageRoot;
  scenarioRow.parentElement=moduleRoot;
  const fixedCrumbs=[element(crumbTid('Сервер'),'\u00a0\u00a0'),element(crumbTid('Сервер>Пакеты'),'Пакеты'),pkgCrumb];
  const unitCrumb=element(crumbTid(base+'>Модуль1'),'Модуль1',false,module);
  const targetCrumb=element(crumbTid(base+'>Контроль'),'Контроль',false,targetModule);
  const labels=[...fixedCrumbs,unitCrumb,element(crumbTid(base+'>Модуль1>Сценарий'),'Сценарий',false,source)];
  const workflowRef={workflow_id:'old',tab_tid:tabTid,prefix,navigation_path:labels.map(({tid,textContent})=>({tid,label:textContent.trim()}))};

  let controls=[...labels,graph];
  const gestures=[], blockers=[], components=new Map();
  function element(tid,textContent='',active=false,node=null) {
    return {tid,id:tid,textContent,node,isConnected:true,getAttribute:()=>tid, getBoundingClientRect:()=>({width:20,height:20}),
      contains(child){return child?.parentElement===this;},
      querySelectorAll(selector){return document.querySelectorAll(selector).filter(child=>this.contains(child));},classList:{contains:()=>active}};
  }
  const document={querySelectorAll(selector){
    if(selector.includes('.x-window'))return blockers;
    const elems=[tabEl,...controls];
    if(selector.startsWith('[data-tid^='))return elems.filter(e=>e.tid.startsWith(JSON.parse(selector.slice(11,-1))));
    if(selector.startsWith('[data-tid='))return elems.filter(e=>e.tid===JSON.parse(selector.slice(10,-1)));
    return [];
  }};
  const state={id:'doc',document,receipts:new Map([['open',{phase:'verified',workflowId:'old',
    packageNode:pkg,tab:tabEl,crumbs:workflowRef.navigation_path,stepWorkflowNode:source,
    stepSession:{connection,nativeSession:connection.Session,account:connection.UserName,remote:connection.FRemoteSession},
    request:JSON.stringify({session:'session',intent:'new_draft',packagePath:null,workflowRef:null})
  }]])};
  const ctx=vm.createContext({document,location:{origin,pathname:'/app/'},getComputedStyle:()=>({visibility:'visible',display:'block'}),
    __loginomDockPreparationV1:state, Ext:{getCmp(id){
      if(components.has(id))return components.get(id);
      const e=[tabEl,...controls].find(item=>item.id===id);
      return e&&{el:{dom:e},_node:{data:{node:e.node}}};
    }},bg:{app:{Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,
      Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>({Controller:tabController})}}}}}
    }}});
  const setNode=node=>{tabController.Node.data.node=node;};
  const gesture=(tid,options)=>{
    if(options.trial){
      if(changeOwner&&tid===moduleTid)connection.UserName='changed';
      if(foreignControl==='module'&&tid===moduleTid)moduleCard.parentElement=element('other-package-form');
      if(foreignControl==='scenario'&&tid===targetTid)scenarioRow.parentElement=element('other-module-form');
      return;
    }
    gestures.push(tid);
    switch(tid){
      case pkgCrumb.tid:
        setNode(pkg);tabController.FController=packageForm;
        controls=[...fixedCrumbs,moduleCard,...(duplicate?[Object.assign(element(moduleTid,moduleCard.textContent),{parentElement:packageRoot})]:[])];
        break;
      case moduleTid:
        setNode(targetModule);tabController.FController=moduleForm;
        controls=[...fixedCrumbs,targetCrumb,scenarioRow];
        break;
      case targetTid:
        setNode(target);tabController.FController=graphForm;
        controls=[...fixedCrumbs,targetCrumb,element(crumbTid(base+'>Контроль>Сценарий'),'Сценарий',false,target),graph];
        if(lostClick)throw Error('Click acknowledgement lost');
        break;
      default:
        assert.fail('Unexpected UI gesture');
    }
  };
  const page={evaluate:(fn,input)=>{ctx.input=input;return vm.runInContext('('+fn.toString()+')(input)',ctx);},
    locator:selector=>{
      const tid=JSON.parse(selector.slice(10,-1));
      const e=[tabEl,...controls].find(item=>item.tid===tid);
      return {elementHandle:async()=>Object.assign(e,{click:async options=>gesture(tid,options),dblclick:async options=>gesture(tid,options),dispose:async()=>{}})};
    },waitForTimeout:async()=>{}};
  const prepared={status:'READY',target:{loginom_build:'7.4.2'},operation_id:'open',document_id:'doc',loginom_account:'worker',
    workflow_ref:workflowRef,package_ref:{path:null,persisted:false},created_draft:true};
  const metadata={sessionId:'session',workspaceReady:true,workflowRef,
    workspacePreparation:{operation_id:'open',identity:JSON.stringify({operation_id:'open',intent:'new_draft'}),state:prepared}};
  function retainPackagePicker() {
    const picker=element('OpenDialogForm'), child=element('OpenDialogForm;error');
    child.parentElement=picker;
    child.closest=selector=>selector==='[data-tid="OpenDialogForm"]'?child.parentElement:null;
    picker.matches=child.matches=()=>false;
    const native={$className:'bg.filedialog.view.OpenDialogForm',el:{dom:picker},hidden:true};
    components.set(picker.id,native);
    blockers.push(picker,child);
    const receipt=state.receipts.get('open');
    const packagePath='/unit/example.lgp';
    pkg.PackageFileName=packagePath;
    Object.assign(receipt,{openDialogElement:picker,openDialog:native,
      request:JSON.stringify({session:'session',intent:'open_package',packagePath,workflowRef:null})});
    metadata.workspacePreparation.identity=JSON.stringify({operation_id:'open',intent:'open_package',package_path:packagePath});
    Object.assign(prepared,{package_ref:{path:packagePath,persisted:true},created_draft:false});
    return {native,picker,child,receipt};
  }
  return {page,metadata,state,gestures,origin,tabController,retainPackagePicker,expectedGestures:[pkgCrumb.tid,moduleTid,targetTid]};
}

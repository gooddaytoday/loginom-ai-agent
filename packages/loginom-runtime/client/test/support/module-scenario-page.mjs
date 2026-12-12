import assert from 'node:assert/strict';
import vm from 'node:vm';

const origin='https://studio.example';
const prefix='MF;TF-1';
const tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
const base='Сервер>Пакеты>Пакет';
const crumbTid=path=>prefix+';cnrNaviMode;b.s_'+path;
const graphTid=prefix+';ModelForm;cmpDiagram';
const navigatorTid='MF;cntMain;tlbMainToolbar;btnNavigator';
const navigatorPackageTid='MF;MapTreeForm;colNavigation_'+base+';TreeText';

export const targetModuleGuid='00000000-0000-4000-8000-00000000000a';

export function modulePage({lostClick=false,duplicate=false,changeOwner=false,foreignControl=null,depth=0,fromPackage=false,sameLabel=false,
  getNodeName=ids=>ids,tabChange=null,foreignPackage=false,unboundTiles=false}={}) {
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelForm {}
  class ListViewForm {}
  const moduleLabel=sameLabel?'Модуль1':'Контроль', moduleKey=sameLabel?'Модуль1-4':moduleLabel;
  const tilePrefix=prefix+';PackageListForm;cntTile;ListView;headercontainer;title_';
  const moduleTid=tilePrefix+moduleKey;
  const targetTid=prefix+';ListViewForm;MapTreeForm;colNavigation_'+base+'>'+moduleKey+'>Сценарий';
  const pkg=new PackageTreeNode();
  const module={ParentNode:pkg,DisplayName:'Модуль1',GetNodeName:()=>getNodeName(['Unit1','00000000-0000-4000-8000-000000000001'])};
  const targetModule={ParentNode:pkg,DisplayName:moduleLabel,GetNodeName:()=>getNodeName(['Unit2',targetModuleGuid])};
  const source=Object.assign(new WorkFlowTreeNode(),{ParentNode:module});
  const target=Object.assign(new WorkFlowTreeNode(),{ParentNode:targetModule});
  module.FWorkflowNode=source;
  targetModule.FWorkflowNode=target;
  pkg.FSubNodes={FItems:[module,targetModule]};
  const connection={Connected:true, Session:{}, UserName:'worker',FRemoteSession:{}};
  const tabController={Node:{data:{node:source}},FController:new ModelForm()};
  let activePrefix=prefix,tabEl=element(tabTid,'',true);
  let card={tab:{el:{dom:tabEl}},Controller:tabController};
  function replaceTab(newCard) {
    tabEl.isConnected=false;
    if(newCard)activePrefix='MF;TF-2';
    tabEl=element(newCard?tabTid.replace(/-1$/,'-2'):tabTid,'',true);
    card=newCard?{tab:{el:{dom:tabEl}},Controller:{...card.Controller}}
      :Object.assign(card,{tab:{el:{dom:tabEl}}});
  }
  const pkgCrumb=element(crumbTid(base),'Пакет',false,pkg);
  const originalCard=element(tilePrefix+'Модуль1','Модуль1',false,unboundTiles?null:module);
  const moduleCard=element(moduleTid,moduleLabel,false,unboundTiles?null:targetModule);
  const scenarioRow=element(targetTid,'Сценарий');
  const graph=element(graphTid);
  const navigator=element(navigatorTid), navigatorTree=element('MF;MapTreeForm;tree');
  const navigatorPackage=element(navigatorPackageTid,'Пакет',false,pkg);
  const navigatorExpander=element(navigatorPackageTid.replace(';TreeText',';TreeExpander'),'',false,pkg);
  const navigatorUnit=element(navigatorPackageTid.replace(';TreeText','>Модуль1;TreeText'),'Модуль1',false,module);
  const navigatorTarget=element(navigatorPackageTid.replace(';TreeText','>'+moduleKey+';TreeText'),moduleLabel,false,targetModule);
  navigatorPackage.parentElement=navigatorTree;
  navigatorExpander.parentElement=navigatorTree;
  navigatorUnit.parentElement=navigatorTree;
  navigatorTarget.parentElement=navigatorTree;
  tabController.FController.FDiagram={FmxGraph:{container:graph}};
  const graphForm=tabController.FController;
  const packageRoot=element(prefix+';PackageListForm'),moduleRoot=element(prefix+';ListViewForm');
  const packageForm={FView:{el:{dom:packageRoot}}};
  const moduleForm=Object.assign(new ListViewForm(),{FView:{el:{dom:moduleRoot}}});
  moduleCard.parentElement=packageRoot;
  originalCard.parentElement=packageRoot;
  const packageControls=[packageRoot,originalCard,moduleCard];
  scenarioRow.parentElement=moduleRoot;
  const fixedCrumbs=[element(crumbTid('Сервер'),'\u00a0\u00a0'),element(crumbTid('Сервер>Пакеты'),'Пакеты'),pkgCrumb];
  const unitCrumb=element(crumbTid(base+'>Модуль1'),'Модуль1',false,module);
  const targetCrumb=element(crumbTid(base+'>'+moduleKey),moduleLabel,false,targetModule);
  const labels=[...fixedCrumbs,unitCrumb,element(crumbTid(base+'>Модуль1>Сценарий'),'Сценарий',false,source)];
  const workflowRef={workflow_id:'old',tab_tid:tabTid,prefix,navigation_path:labels.map(({tid,textContent})=>({tid,label:textContent.trim()}))};

  let controls=[...labels,graph], preparedNode=source;
  if(fromPackage){
    tabController.Node.data.node=pkg;
    tabController.FController=packageForm;
    controls=[...fixedCrumbs,...packageControls,navigator];
  }
  if(depth){
    let active=source;
    const fullCrumbs=[...labels];
    let path=base+'>Модуль1>Сценарий';
    for(let i=1;i<=depth;i++){
      const composite={ParentNode:active};
      const unit={ParentNode:composite};
      active=Object.assign(new WorkFlowTreeNode(),{ParentNode:unit});
      for(const [label,node] of [['Подмодель'+i,composite],['Модуль',unit],['Сценарий',active]]){
        path+='>'+label;
        fullCrumbs.push(element(crumbTid(path),label,false,node));
      }
    }
    if(depth>1){
      preparedNode=active;
      workflowRef.navigation_path=fullCrumbs.map(({tid,textContent})=>({tid,label:textContent.trim()}));
    }
    tabController.Node.data.node=active;
    controls=[...fixedCrumbs.slice(0,2),graph,navigator];
  }
  const gestures=[], blockers=[], components=new Map();
  let expanded=false;
  const navigatorControls=()=>unboundTiles?[navigatorTree,navigatorPackage,navigatorExpander,
    ...(expanded?[navigatorUnit,navigatorTarget]:[])]:[navigatorTree,navigatorPackage];
  for(const root of [navigatorTree,packageRoot])components.set(root.id,{el:{dom:root},
    findItemByChild:child=>root.contains(child)?child:null,getRecord:item=>({data:{node:item.node},
      isExpanded:()=>expanded})});
  function element(tid,textContent='',active=false,node=null) {
    return {get tid(){return tid.startsWith(prefix+';')?activePrefix+tid.slice(prefix.length):tid;},
      id:tid,textContent,node,isConnected:true,getAttribute(){return this.tid;},getBoundingClientRect:()=>({width:20,height:20}),
      contains(child){return child===this||child?.parentElement===this;},
      querySelectorAll(selector){return document.querySelectorAll(selector).filter(child=>this.contains(child));},classList:{contains:()=>active}};
  }
  const document={contains:e=>e?.isConnected===true,querySelectorAll(selector){
    if(selector.includes('.x-window'))return blockers;
    if(selector.includes('.x-mask-msg'))return blockers.filter(e=>e.matches('.x-mask-msg'));
    const elems=[tabEl,...controls];
    if(selector.startsWith('[data-tid^='))return elems.filter(e=>e.tid.startsWith(JSON.parse(selector.slice(11,-1))));
    if(selector.startsWith('[data-tid='))return elems.filter(e=>e.tid===JSON.parse(selector.slice(10,-1)));
    return [];
  }};
  const state={id:'doc',document,receipts:new Map([['open',{phase:'verified',workflowId:'old',
    packageNode:pkg,tab:tabEl,crumbs:workflowRef.navigation_path,stepWorkflowNode:preparedNode,
    stepSession:{connection,nativeSession:connection.Session,account:connection.UserName,remote:connection.FRemoteSession},
    request:JSON.stringify({session:'session',intent:'new_draft',packagePath:null,workflowRef:null})
  }]])};
  const ctx=vm.createContext({document,location:{origin,pathname:'/app/'},getComputedStyle:()=>({visibility:'visible',display:'block'}),setTimeout,clearTimeout,
    __loginomDockPreparationV1:state, Ext:{getCmp(id){
      if(components.has(id))return components.get(id);
      const e=[tabEl,...controls].find(item=>item.id===id);
      return e&&{el:{dom:e},_node:{data:{node:e.node}}};
    }},bg:{app:{Version:'7.4.2',PackageTreeNode,WorkFlowTreeNode,ModelForm,
      Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:connection},Items:{Workspace:{getActiveTab:()=>card}}}}}
    }}});
  if(tabChange==='entry')replaceTab(true);
  const setNode=node=>{card.Controller.Node.data.node=node;};
  const gesture=(control,options,kind)=>{
    const tid=control.id;
    if(options.trial){
      if(changeOwner&&tid===moduleTid)connection.UserName='changed';
      if(foreignControl==='module'&&tid===moduleTid)moduleCard.parentElement=element('other-package-form');
      if(foreignControl==='scenario'&&tid===targetTid)scenarioRow.parentElement=element('other-module-form');
      return;
    }
    gestures.push(control.tid);
    switch(tid){
      case navigatorTid:
        controls.push(...navigatorControls());
        if(tabChange==='navigator')replaceTab(false);
        break;
      case navigatorExpander.id:
        assert.equal(expanded,false);
        expanded=true;
        controls.push(navigatorUnit,navigatorTarget);
        break;
      case navigatorPackageTid:
      case pkgCrumb.id:
        if(tabChange==='package')replaceTab(true);
        setNode(foreignPackage?new PackageTreeNode():pkg);
        card.Controller.FController=packageForm;
        controls=[...fixedCrumbs,...packageControls,navigator,...(duplicate?[Object.assign(element(moduleTid,moduleCard.textContent),{parentElement:packageRoot})]:[])];
        break;
      case navigatorTarget.id:
      case moduleTid:
        if(tid===navigatorTarget.id)assert.equal(kind,'click');
        setNode(targetModule);card.Controller.FController=moduleForm;
        controls=[...fixedCrumbs,targetCrumb,scenarioRow];
        break;
      case targetTid:
        setNode(target);card.Controller.FController=graphForm;
        controls=[...fixedCrumbs,targetCrumb,element(crumbTid(base+'>'+moduleKey+'>Сценарий'),'Сценарий',false,target),graph];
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
      return {elementHandle:async()=>Object.assign(e,{click:async options=>gesture(e,options,'click'),dblclick:async options=>gesture(e,options,'dblclick'),dispose:async()=>{}})};
    },waitForTimeout:async()=>{}};
  const prepared={status:'READY',target:{loginom_build:'7.4.2'},operation_id:'open',document_id:'doc',loginom_account:'worker',
    workflow_ref:workflowRef,package_ref:{path:null,persisted:false},created_draft:true};
  const metadata={sessionId:'session',workspaceReady:true,workflowRef,
    workspacePreparation:{operation_id:'open',identity:JSON.stringify({operation_id:'open',intent:'new_draft'}),state:prepared}};
  function retainPackagePicker({mask=false}={}) {
    const picker=element('OpenDialogForm'), child=element('OpenDialogForm;error');
    child.parentElement=picker;
    child.closest=selector=>selector==='[data-tid="OpenDialogForm"]'?child.parentElement:null;
    picker.matches=()=>false;
    child.matches=selector=>mask&&selector.includes('.x-mask-msg');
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
  const packageGestures=fromPackage?[]:depth?[navigatorTid,navigatorPackageTid]:[pkgCrumb.tid];
  const targetGestures=(unboundTiles?[navigatorTid,navigatorExpander.id,navigatorTarget.id,targetTid]:[moduleTid,targetTid]).map(tid=>tid.startsWith(prefix+';')&&(tabChange==='package'||tabChange==='entry')
    ?'MF;TF-2'+tid.slice(prefix.length):tid);
  return {page,metadata,state,gestures,origin,tabController,retainPackagePicker,expectedGestures:[...packageGestures,...targetGestures]};
}

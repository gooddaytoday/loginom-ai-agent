import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';
import {matchVariableClipboard,packageCopyInventory} from '../lib/studio-ops/variables-copy-package.mjs';

const toolName = 'dock_variables_copy';
const prefix='MF;TF-1';
const workflow = {workflow_id:'flow',prefix,tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  navigation_path:[{tid:prefix+';cnrNaviMode;b.s_Draft',label:'Draft'},{tid:prefix+';cnrNaviMode;b.s_Draft>Scenario',label:'Сценарий'}]};
const source = {node_id:'from',port_guid:'source-port'};
const target = {node_id:'to',port_guid:'target-port'};
const input = {operation_id:'copy',document_id:'doc',workflow_id:'flow',source,target};
const studioSearches = {
  wizardKind:'TuneVariablesMappingWizard',sourceWizardKind:'VariablesEditValuesWizard',
  targetInput:true,sourceSearch:{value:''},targetSearch:{value:''},
};
const workspace = (browserWindowMode,packagePath=null) => ({
  loginomUrl:'https://studio.example/studio/',
  metadata:{browserWindowMode,sessionId:'session',workspaceReady:true,workflowRef:workflow,workspacePreparation:{
    operation_id:'prepare',state:{status:'READY',document_id:'doc',workflow_ref:workflow,loginom_account:'worker',
      target:{loginom_build:'7.4.2'},package_ref:{path:packagePath,read_only:false,persisted:!!packagePath},created_draft:!packagePath},
  }},
});

test('clipboard tool admission requires both isolated CLI configuration and headless metadata', () => {
  const op = findStudioOp(toolName);
  assert.ok(op, 'variables-copy operation is registered');
  assert.equal(op.enabled({userProfile:true}),false);
  assert.equal(op.enabled({userProfile:true,config:{closeSavedPackageOnShutdown:false}}),false);
  assert.equal(op.enabled({userProfile:false,config:{closeSavedPackageOnShutdown:true}}),false);
  assert.equal(op.enabled({userProfile:true,config:{closeSavedPackageOnShutdown:true}}),true);
  for (const mode of [undefined,'headed']) {
    assert.throws(() => op.prepare(input,{studioWorkspace:workspace(mode)}), /headless/);
  }
  assert.equal(op.prepare(input,{studioWorkspace:workspace('headless')}).browserTask.origin,'https://studio.example');
});

test('VARS-89 verifies native TSV with doubled quotes, LF and tab through the package',()=>{
  const text='  "строка"\nΩ\t  ';
  const encoded='"  ""строка""\nΩ\t  "';
  const row = (name,type,encoded,rawText,metadata=[])=>({name,type,encoded,rawText,metadata});
  const rows=[
    row('Text',5,encoded,text,[['Description','две\nстроки'],['Hidden',true]]),
    row('IntMin',4,'-9223372036854775808'),
    row('IntMax',4,'9223372036854775807'),
    row('Dynamic',6,encoded,text),
    row('Empty',5,''),
    row('Unset',5,'?'),
  ];
  const tsv=[
    'Name\tDataType\tValue\tDescription\tHidden',
    'Text\tstring\t'+encoded+'\t"две\nстроки"\ttrue',
    'IntMin\tinteger\t-9223372036854775808\t\tfalse',
    'IntMax\tinteger\t9223372036854775807\t\tfalse',
    'Dynamic\tvariant\t'+encoded+'\t\tfalse',
    'Empty\tstring\t\t\tfalse',
    'Unset\tstring\t?\t\tfalse',
  ].join('\n');
  const types=['','boolean','datetime','float','integer','string','variant'];
  const match=value=>matchVariableClipboard(value,rows,types,true);
  assert.deepEqual(match(tsv),rows.map(({name})=>name.toUpperCase()));
  for (const [from,to] of [
    ['""строка""','"строка"'], ['\nΩ',' Ω'], ['Ω\t','Ω '], ['9223372036854775807','9223372036854775808'],
    ['Unset\tstring\t?','Unset\tstring\t'], ['DataType','Type'], ['\ttrue','\tfalse'],
  ]) assert.equal(match(tsv.replace(from,to)),null);
});

test('package copy requires a complete owned local store',()=>{
  const f=createStudioFixture();
  class PackageVariablesForm {}
  class CollectionProxy { enablePaging=false; }
  const root=f.addElement(f.document.body,'div',{tid:'PackageVariablesForm'});
  const element=f.addElement(root,'div',{tid:'PackageVariablesForm;grdPackageVariables'});
  const record={data:{Name:'Item'}};
  const store=f.makeStore([record]);
  store.getProxy=()=>new CollectionProxy();
  const grid={el:{dom:element},getStore:()=>store};
  const model=Object.assign(new PackageVariablesForm(),{
    FRestricted:false,FView:{el:{dom:root}},FVariablesStore:store,Items:{grdPackageVariables:grid},
  });
  const args={opening:{packagePage:true,side:'target'},pkg:f.pkg,active:{ParentNode:f.pkg},model,
    app:{PackageVariablesForm},root,proxyClass:CollectionProxy};
  assert.deepEqual(packageCopyInventory(args).items,[record]);
  store.getRemoteFilter=()=>true;
  assert.throws(()=>packageCopyInventory(args),/Complete package variable store/);
});

function fixture({deactivation=false,deactivationLineBreak=false,closeConfirmation=false,lazyPortIndex=false,sourceStatus=1,targetStatus=1,
  targetLocked=false,targetLockPollsAfterDone=0,finalTargetClose,
  submodels=false,portValues,workflow,packagePath=null,loadingWizard=false,svgOverlay=false,separatePortSvg=false,sourceInput=false,targetInput=false,
  sourceControl=false,targetControl=false,wrongControlGroup=false,
  staggeredGrid=false,filteredGrid=false,sourceSearch,targetSearch,wizardKind='VariablesEditValuesWizard',sourceWizardKind=wizardKind,
  nestedGrid=false,linksMode=false,staggeredNavigation=false,stalledEntry=null,stalledGrid=false,
  closeDelay=0,closeBodyMask=false,closeMessageMask=null,closeForeignMask=false,closeDialogText,
  copyNotice,conflictForeignMask=false,conflictLookalike=false,multilineConflict=false,conflictMessageSuffix='',partialAbort=false,compactConflicts=false,
  packageSearch,sortPackageLabels=false,loseControlLink,uniqueResults={}}) {
  const {prefix,tab_tid,navigation_path}=workflow, tab=document.createElement('button');
  tab.className='x-tab-active';
  tab.dataset.tid=tab_tid;
  tab.textContent='Draft';
  document.body.append(tab);
  const surface=document.body.appendChild(document.createElement('main'));
  const overlay=document.body.appendChild(document.createElement('aside'));
  overlay.dataset.tid='MF';
  const components=new Map();
  let nextId=0;
  const make=(parent,tag,tid,label='',fields={})=>{
    const el=parent.appendChild(document.createElement(tag));
    el.id='component-'+(++nextId);
    el.dataset.tid=tid;
    el.textContent=label;
    const cmp={el:{dom:el},...fields};
    components.set(el.id,cmp);
    return cmp;
  };
  const button=(parent,tid,label,click)=>{
    const el=make(parent,'button',tid,label).el.dom;
    el.onclick=click;
    return el;
  };
  const modalMask=parent=>{
    const mask=parent.appendChild(document.createElement('div'));
    mask.className='x-mask';
    mask.style.height='1px';
    return mask;
  };
  const messageBox=(maskOwner=overlay)=>{
    modalMask(maskOwner);
    const dialog=make(overlay,'div','msgbox').el.dom;
    dialog.className='x-message-box';
    dialog.setAttribute('role','dialog');
    return dialog;
  };
  window.Ext={getCmp:id=>components.get(id)};
  class PackageTreeNode {}
  class WorkFlowTreeNode {}
  class ModelForm {}
  class PackageListForm {}
  class PackageVariablesForm {}
  class CollectionProxy { enablePaging=false; }
  class WizardTreeNode {}
  class WizardModelComponentForm {}
  const pkg=Object.assign(new PackageTreeNode(),{ReadOnly:false,PackageFileName:packagePath,DisplayName:'Draft',
    Package:{},HasRunningNodes:()=>false});
  const scenario=Object.assign(new WorkFlowTreeNode(),{ParentNode:pkg});
  for (const [i,{tid,label}] of navigation_path.entries()) {
    const crumb=make(document.body,'button',tid,label,{_node:{data:{node:i===0?pkg:scenario}}});
    if (i===1) crumb.el.dom.onclick=()=>showGraph();
  }
  const controller={Node:{data:{node:scenario}}};
  const card={Controller:controller};
  const conn={Connected:true,UserName:'worker',Session:{}};
  const main={Items:{Workspace:{getActiveTab:()=>card}},FMapTree:{FServerConnection:conn}};
  window.bg={GetValueType:value=>typeof value==='string'?5:undefined,
    ext:{CollectionProxy},
    app:{Version:'7.4.2',Application:{FInstance:{FMainForm:main}},PackageTreeNode,WorkFlowTreeNode,ModelForm,
      PackageListForm,PackageVariablesForm,WizardTreeNode}};
  window.__loginomDockPreparationV1={id:'doc',document,receipts:new Map([['prepare',{
    phase:'verified',workflowId:'flow',tab,packageNode:pkg,boundPackagePath:packagePath,nodeTargetWorkflowNode:scenario,
    packageInventoryBefore:0,crumbs:navigation_path,
    stepSession:{account:'worker',connection:conn,nativeSession:conn.Session},
    request:JSON.stringify({session:'session',intent:packagePath?'open_package':'new_draft',packagePath}),
  }]])};
  const variable=(Name,DisplayValue,DataType=5)=>({Name,DisplayName:Name,DataType,DisplayValue,ValueIsNull:DisplayValue===null,OriginType:1});
  const values=portValues ? {
    'source-port':portValues.source.map(row=>variable(...row)),
    'target-port':portValues.target.map(row=>variable(...row)),
  } : {
    'source-port':[variable('AreaTag','synthetic-east'),variable('Limit',11,4),variable('Added','synthetic-new')],
    'target-port':[variable('areatag','synthetic-west'),variable('Limit','two'),variable('Keep','synthetic-neighbor')],
  };
  if (loseControlLink) values['target-port'].find(row=>row.Name==='Keep').ConnectedRecord={
    isModel:true,data:{ID:7,Name:'InputKeep'},
  };
  values.package=[{...variable('PackageOnly','из пакета'),DataValue:'из пакета',DisplayName:'Своя метка',
    Description:'Описание',Hidden:true,Readonly:true}];
  const packageNode={ParentNode:pkg};
  const treeRecords=new Map([pkg,scenario].map(node=>[node,{data:{node}}]));
  controller.FMapStore={GetNodeByRef:node=>treeRecords.get(node)};
  controller.DoShowNode=async record=>{
    if (record.data.node===pkg) {
      surface.replaceChildren();
      controller.Node.data.node=pkg;
      const root=make(surface,'section',prefix+';PackageListForm').el.dom;
      controller.FController=Object.assign(new PackageListForm(),{FView:{el:{dom:root}}});
      const tile=make(root,'button',prefix+';PackageListForm;cntTile;ListView;headercontainer;title_Переменные','Переменные').el.dom;
      tile.ondblclick=()=>open(null);
    } else if (record.data.node===scenario) showGraph();
  };
  const counters={copy:0,paste:0,done:0,save:0,saveAs:0,deactivate:0,dialogChoices:[]};
  const state=window.state={values,counters,tsv:null,refusals:0};
  const clipboardTypes=['','boolean','datetime','float','integer','string','variant'];
  const avatar=button(document.body,'MF;cntMain;tlbMainToolbar;btnAvatar','worker',()=>{
    const menu=make(overlay,'div','MF;AppMenuForm').el.dom;
    make(menu,'header','MF;AppMenuForm;p.h;p.t','worker');
    button(menu,'MF;AppMenuForm;btnLogOut','Выйти',()=>{
      document.body.replaceChildren();
      make(document.body,'div','LoginForm;Login;edtUsername').el.dom.append(document.createElement('input'));
    });
  });
  Object.assign(main.FMapTree,{
    PackageNodes:{Count:1,Items:()=>pkg},
    HasRunningNodes:()=>false,
    ClosePackage:async(closeTarget,skipGuard,processAfterCall)=>{
      if (closeTarget!==pkg||skipGuard||!processAfterCall) throw Error('Wrong cleanup owner');
      return new Promise(resolve=>{
        const close=()=>{
          main.FMapTree.PackageNodes.Count=0;
          tab.remove();
          surface.replaceChildren();
          overlay.replaceChildren();
          avatar.focus();
          resolve(true);
        };
        if (!counters.done) return close();
        const dialog=make(overlay,'div','msgbox').el.dom;
        dialog.className='x-message-box';
        make(dialog,'div','msgbox;cnt;cnt;cmp','Сохранить изменения в пакете Draft?');
        button(dialog,'msgbox;tlb;yes','Да',()=>counters.save++);
        button(dialog,'msgbox;tlb;no','Нет',close);
      });
    },
  });
  conn.Session.IsPackageModified=async()=>counters.done>0;
  const sameIds=submodels==='nested';
  const node=(id,guid,status)=> {
    const n={FGuid:sameIds?'variables':id,FIconCls:'bg-vendor-icon-modelvariables',FCell:{},FLocked:false,data:{}};
    const port={FGuid:sameIds?'variables-port':guid,FType:1,FSubType:3,FStatus:status,FPortIndex:4,
      FCell:{parent:n.FCell},parent:n,data:{}};
    n.FPorts=[{FCollection:[port]}];
    return n;
  };
  const [from,to]=[node('from','source-port',sourceStatus),node('to','target-port',targetStatus)];
  let targetLockPolls=0;
  let finalCloseHandled=false;
  Object.defineProperty(to,'FLocked',{get:()=>{
    if (targetLockPolls===0) return targetLocked;
    targetLockPolls--;
    return true;
  }});
  if (sourceInput) Object.assign(from.FPorts[0].FCollection[0],{FType:0,FPortIndex:1});
  if (targetInput) Object.assign(to.FPorts[0].FCollection[0],{FType:0,FPortIndex:1});
  if (sourceControl) Object.assign(from.FPorts[0].FCollection[0],{FType:0,FSubType:4});
  if (targetControl) Object.assign(to.FPorts[0].FCollection[0],{FType:0,FSubType:4});
  const scopes=new Map([[scenario,{model:new ModelForm(),nodes:[from,to]}]]);
  if (submodels) {
    const paths=sameIds?['sub-target']:['sub-source','sub-target'];
    const parents=paths.map(FGuid=>{
      const owner={FGuid,FIconCls:'bg-vendor-icon-modelgeneric',FCell:{},data:{}};
      owner.FEnterLabel={parent:owner,FCell:{parent:owner.FCell}};
      const treeNode={ParentNode:scenario,FGuid,FModelNode:owner.data};
      owner.workflow=Object.assign(new WorkFlowTreeNode(),{ParentNode:treeNode});
      scopes.set(owner.workflow,{model:new ModelForm(),nodes:[FGuid==='sub-target'?to:from]});
      return owner;
    });
    scopes.get(scenario).nodes=sameIds?[from,...parents]:parents;
  }
  let graphWorkflow=scenario;
  function showGraph() {
    surface.replaceChildren();
    overlay.replaceChildren();
    const {model,nodes}=scopes.get(graphWorkflow);
    controller.Node.data.node=graphWorkflow;
    controller.FController=model;
    const graph=make(surface,'section',prefix+';ModelForm;cmpDiagram').el.dom;
    const states=new Map();
    model.FDiagram={FNodes:{FCollection:nodes},FmxGraph:{container:graph,view:{getState:cell=>states.get(cell)},
      getCellAt:(x,y)=>{
        const root=graph.getBoundingClientRect();
        return nodes.flatMap(n=>n.FPorts?.[0].FCollection??[]).find(p=>{
          const el=states.get(p.FCell).shape.node;
          const box=el.getBoundingClientRect();
          return x>=box.left-root.left&&x<=box.right-root.left&&y>=box.top-root.top&&y<=box.bottom-root.top;
        })?.FCell;
      }}};
    for (const n of nodes) {
      const tid=prefix+';Graph;'+n.FGuid;
      const body=make(graph,'div',tid,n.FGuid).el.dom;
      states.set(n.FCell,{shape:{node:body}});
      if (n.workflow) {
        const label=button(graph,tid+';GenericEnterLabel;Label','Открыть подмодель',()=>{
          if (stalledEntry==='owner') {
            surface.replaceChildren();
            controller.Node.data.node=n.workflow.ParentNode;
            controller.FController=null;
          }
          if (stalledEntry) return;
          if (staggeredNavigation) {
            controller.Node.data.node=n.workflow.ParentNode;
            graphWorkflow=n.workflow;
            setTimeout(()=>{
              surface.replaceChildren();
              controller.Node.data.node=graphWorkflow;
              setTimeout(showGraph,150);
            },150);
            return;
          }
          graphWorkflow=n.workflow;
          showGraph();
        });
        states.set(n.FEnterLabel.FCell,{text:{node:label}});
        continue;
      }
      const port=n.FPorts[0].FCollection[0];
      const portTid=tid+';'+(port.FSubType===4?'Input_ControlVar':(port.FType===0?'Input':'Output')+'_Var-'+port.FPortIndex);
      let element,gestureTarget,shapeNode;
      const splitSvg=separatePortSvg&&graphWorkflow!==scenario;
      if (svgOverlay||splitSvg) {
        const svgChild=(parent,tag,attributes)=>{
          const el=parent.appendChild(document.createElementNS('http://www.w3.org/2000/svg',tag));
          for (const [key,value] of Object.entries(attributes)) el.setAttribute(key,value);
          return el;
        };
        const svg=svgChild(graph,'svg',{width:48,height:24});
        element=svgChild(svg,'rect',{width:48,height:24,'data-tid':portTid});
        shapeNode=svgChild(svg,'rect',{width:48,height:24,fill:'gray'});
        // The centre is covered by HTML, while off-centre points hit the sibling SVG overlay.
        const centre=svgChild(svg,'foreignObject',{x:20,y:8,width:8,height:8});
        centre.appendChild(document.createElement('div')).style.height='8px';
        gestureTarget=svg;
      } else {
        element=button(graph,portTid,'Variables',()=>{});
        gestureTarget=element;
      }
      states.set(port.FCell,{shape:{node:splitSvg?shapeNode:element}});
      gestureTarget.oncontextmenu=event=>{
        event.preventDefault();
        model.FCurrentPortMenu=port;
        const menu=make(overlay,'div','mn','',{hide:()=>overlay.replaceChildren()});
        menu.el.dom.className='x-menu';
        model.FPortContextMenu=menu;
        button(menu.el.dom,'mn;mniConfigurePort','Настроить',()=>{
          overlay.replaceChildren();
          if (!deactivation) return open(port);
          model.FPortContextMenu=null;
          model.FCurrentPortMenu=null;
          const dialog=messageBox();
          make(dialog,'header','msgbox;p.h;p.t','Loginom 7.4.2');
          const message=make(dialog,'div','msgbox;cnt;cnt;cmp').el.dom;
          message.append('Настройка порта приведет к деактивации узла.',
            deactivationLineBreak?document.createElement('br'):' ',
            'Вы действительно хотите начать настраивать порт?');
          button(dialog,'msgbox;tlb;yes','Да',()=>counters.deactivate++);
          button(dialog,'msgbox;tlb;no','Да, больше не спрашивать',()=>counters.deactivate++);
          button(dialog,'msgbox;tlb;cancel','Нет',()=>{
            state.refusals++;
            overlay.replaceChildren();
          });
        });
      };
    }
    if (graphWorkflow!==scenario) button(graph,prefix+';Graph;LeaveSubmodelLabel;Label','Выйти из подмодели',()=>{
      const ownerTree=graphWorkflow.ParentNode;
      graphWorkflow=scenario;
      if (staggeredNavigation) {
        surface.replaceChildren();
        controller.Node.data.node=scenario;
        setTimeout(showGraph,150);
        return;
      }
      if (sameIds) {
        surface.replaceChildren();
        controller.Node.data.node=ownerTree;
        controller.FController=null;
        return;
      }
      showGraph();
    });
  }

  function open(port) {
    surface.replaceChildren();
    const packagePage=!port;
    const base=prefix+(packagePage?';PackageVariablesForm':';WizrdMCF');
    const root=make(surface,'section',base,'',{$className:packagePage?'bg.app.view.PackageVariablesForm':'bg.wizards.view.WizardForm'}).el.dom;
    const key=packagePage?'package':port.parent===from?'source-port':'target-port';
    const formTid=packagePage?base:base+';'+(key==='source-port'?sourceWizardKind:wizardKind);
    const form=packagePage?root:make(root,'div',formTid).el.dom;
    const wiz=formTid+';';
    const gridTid=packagePage?wiz+'grdPackageVariables':wiz+(nestedGrid?'GridPanel;':'')+'grdTargetColumns';
    const records=structuredClone(values[key])
      .map((data,Index)=>({data:staggeredGrid?data:{...data,Index:packagePage?data.Index??Index:Index},isModel:true}));
    const search=packagePage?packageSearch:key==='source-port'?sourceSearch:targetSearch;
    const rows=search?.value?records.filter(({data})=>data.DisplayName.includes(search.value)):records;
    const gridOrder=()=>packagePage&&sortPackageLabels
      ? rows.toSorted((a,b)=>a.data.DisplayName.localeCompare(b.data.DisplayName)) : rows;
    let gridRows=gridOrder();
    const inventory=filteredGrid?{items:[...records,{}]}:search||staggeredGrid?{items:records}:undefined;
    let selected=packagePage && search?.staleSelection ? records.slice() : [];
    const store={
      getData:()=>({items:gridRows,getSource:()=>inventory}),
      getCount:()=>rows.length,isLoading:()=>false,isFiltered:()=>!!search,
      getRemoteFilter:()=>search?.remote??false,
      isLoaded:()=>true,getProxy:()=>new CollectionProxy(),
      getFilters:()=>({items:search?[{getDisabled:()=>!search.value}]:[]}),
    };
    const selection={select:records=>{selected=records;},getSelection:()=>selected};
    const mountGrid=()=>make(form,'div',gridTid,'Variables',{getStore:()=>store,getSelectionModel:()=>selection});
    if (staggeredGrid) {
      setTimeout(mountGrid,200);
      const disabled=button(root,wiz+'btnDisabled','Disabled',()=>{});
      disabled.disabled=true;
      const localMask=disabled.appendChild(document.createElement('span'));
      localMask.className='x-mask';
      localMask.textContent=' ';
      localMask.style.cssText='display:block;width:1px;height:1px';
    } else if (linksMode) {
      let enabled=false;
      const radio=make(form,'div',wiz+'rbLinks','',{getValue:()=>enabled}).el.dom;
      button(radio,wiz+'rbLinks;DisplayEl','Связи',()=>{
        if (enabled) throw Error('Links mode already active');
        enabled=true;
        mountGrid();
      });
    } else if (!stalledGrid && !packagePage) mountGrid();
    const deleteColumn=make(root,'div',wiz+'colTargetDelete','',{disabled:true,$className:'Ext.grid.column.Action'});
    const deleteMask=deleteColumn.el.dom.appendChild(document.createElement('div'));
    deleteMask.className='x-mask';
    deleteMask.style.height='1px';
    const loadingMask=loadingWizard?make(root,'div',wiz+'loading','Loading').el.dom:null;
    if (loadingMask) loadingMask.className='x-mask-msg';
    if (packagePage) {
      if (search?.value) make(root,'div',wiz+'edtFilter','Поиск',{getValue:()=>search.value});
      controller.Node.data.node=packageNode;
      controller.FController=Object.assign(new PackageVariablesForm(),{
        FView:{el:{dom:root}},FRestricted:false,Items:{grdPackageVariables:mountGrid()},FVariablesStore:store,
      });
    } else {
      const nodeTree={ParentNode:graphWorkflow,FGuid:port.parent.FGuid,FModelNode:port.parent.data};
      const group={ParentNode:nodeTree};
      const portTree={FModelNodePort:port.data,FIndex:lazyPortIndex?null:port.FPortIndex,ParentNode:group};
      if (lazyPortIndex) group.FSubNodes={FItems:[{},{},{},{},portTree]};
      if (port.FSubType===4) {
        const otherGroup={ParentNode:nodeTree};
        nodeTree.FInputPortsRootNode=wrongControlGroup?group:otherGroup;
        nodeTree.FServiceInputPortsRootNode=wrongControlGroup?otherGroup:group;
        group.FSubNodes={FParentNode:group,FItems:[{},portTree]};
        portTree.FCollection=group.FSubNodes;
        portTree.FIndex=1;
      } else if (port.FType===0) {
        nodeTree.FInputPortsRootNode=group;
        group.FSubNodes={FParentNode:group,FItems:[portTree]};
        portTree.FCollection=group.FSubNodes;
        portTree.FIndex=null;
      }
      controller.Node.data.node=Object.assign(new WizardTreeNode(),{ParentNode:portTree});
      controller.FController=Object.assign(new WizardModelComponentForm(),{FView:{el:{dom:root}},FModelSocket:{}});
      window.replaceVariableWizard=()=>open(port);
    }
    const persistPackage=()=>{
      if (packagePage) values[key]=rows.map(({data})=>({...data,DataValue:data.DisplayValue}));
    };
    button(form,wiz+'btnCopy','Копировать',async()=>{
      counters.copy++;
      if (copyNotice==='modal-error') {
        const dialog=messageBox();
        dialog.classList.add('bg-dialog');
        dialog.setAttribute('aria-modal','true');
        make(dialog,'div','msgbox;cnt;cnt;cmp','Ошибка копирования');
        setTimeout(()=>overlay.replaceChildren(),500);
        return;
      }
      if (copyNotice==='info') {
        root.classList.add('bg-mask-message');
        const toast=make(document.body,'div','toast','',{$className:'Ext.window.Toast'}).el.dom;
        toast.className='x-window x-toast bg-notify-msg-color-info';
        make(toast,'header','toast;p.h;p.t','Информация');
        const message=make(toast,'div','toast;cnt;cnt;cmp').el.dom;
        message.className='bg-notify-msg-text';
        setTimeout(()=>{message.textContent='Скопировано '+selected.length+' запись(и/ей)';},25);
        setTimeout(()=>root.classList.remove('bg-mask-message'),90);
        await new Promise(resolve=>setTimeout(resolve,130));
      }
      const extra=selected.some(({data})=>data.DisplayName!==data.Name || data.Description || data.Hidden || data.Readonly);
      const header=extra?'Label\tName\tDataType\tValue\tDescription\tHidden\tReadonly':'Name\tDataType\tValue';
      state.tsv=header+'\n'+selected.map(({data})=>{
        const {Name,DisplayName,DataType,DisplayValue,ValueIsNull,Description,Hidden,Readonly}=data;
        const escaped=ValueIsNull?'?':DisplayValue && (DataType===5 || DataType===6)
          ? '"' + DisplayValue.replaceAll('"','""') + '"' : String(DisplayValue);
        const basic=[Name,clipboardTypes[DataType],escaped];
        return (extra?[DisplayName,...basic,Description??'',Hidden??false,Readonly??false]:basic).join('\t');
      }).join('\n');
      await navigator.clipboard.writeText(state.tsv);
    });
    button(form,wiz+'btnPaste','Вставить',async()=>{
      counters.paste++;
      const tsv=await navigator.clipboard.readText();
      const fields=/("(?:[^"]|"")*"|[^\t\n]*)([\t\n]|$)/gy;
      const records=[];
      let record=[];
      for (;;) {
        const [,field,separator]=fields.exec(tsv);
        record.push(field);
        if (separator==='\t') continue;
        records.push(record);
        if (!separator) break;
        record=[];
      }
      const [header,...lines]=records;
      const extra=header[0]==='Label';
      const unquote=value=>value.startsWith('"')?value.slice(1,-1).replaceAll('""','"'):value;
      const incoming=lines.map(line=>{
        const [name,type,field]=line;
        const [label,extendedName,extendedType,extendedValue,description,hidden,readonly]=line;
        const dataType=extra?extendedType:type;
        const value=extra?extendedValue:field;
        const displayed=value==='?'?null
          : dataType==='boolean'?value==='true'
          : dataType==='float'||dataType==='integer'&&Number.isSafeInteger(Number(value))?Number(value)
          : unquote(value);
        const data=variable(extra?extendedName:name,displayed,clipboardTypes.indexOf(dataType));
        if (extra) Object.assign(data,{DisplayName:unquote(label),Description:unquote(description),Hidden:hidden==='true',Readonly:readonly==='true'});
        if (packagePage) data.DataValue=displayed;
        return data;
      });
      const apply=(data,policy)=>{
        const old=rows.find(row=>row.data.Name.toUpperCase()===data.Name.toUpperCase());
        if (!old || policy==='unique') {
          if (old) {
            const [Name,DisplayName]=uniqueResults[data.Name];
            data={...data,Name,DisplayName};
          }
          rows.push({data:{...data,Index:rows.length},isModel:true});
        } else if (policy==='replace') {
          Object.assign(old.data,data);
          if (packagePage) window.afterPackageReplace?.(rows);
        }
        gridRows=gridOrder();
        if (key==='target-port' && loseControlLink==='paste')
          rows.find(({data})=>data.Name==='Keep').data.ConnectedRecord=null;
        persistPackage();
      };
      const conflicts=incoming.filter(data=>rows.some(row=>row.data.Name.toUpperCase()===data.Name.toUpperCase()));
      const display=(index)=>{
        if (index===conflicts.length) {
          for (const data of incoming.filter(data=>!conflicts.includes(data))) apply(data);
          return;
        }
        const data=conflicts[index];
        const dialog=messageBox();
        delete dialog.dataset.tid;
        dialog.classList.add('x-window');
        Object.assign(components.get(dialog.id),{$className:'Ext.window.MessageBox',xtype:'messagebox'});
        if (!conflictLookalike) root.classList.add('bg-mask-message');
        if (conflictForeignMask) {
          const mask=modalMask(overlay);
          mask.className='bg-mask-message';
        }
        make(dialog,'header','msgbox;p.h;p.t','Конфликт переменных с одинаковыми именами');
        const conflictSeparator=multilineConflict?'\n':' ';
        const summary = 'Переменная с именем '+data.Name+' уже существует.';
        const conflictCounters = ['Всего конфликтов: '+conflicts.length+'.','Осталось решить: '+(conflicts.length-index)+'.'];
        const details = compactConflicts && conflicts.length===1 ? [] : conflictCounters;
        const message=make(dialog,'div','msgbox;cnt;cnt;cmp').el.dom;
        if (compactConflicts) {
          for (const [lineIndex,line] of [summary,...details].entries()) {
            if (lineIndex) message.append(document.createElement('br'));
            message.append(line);
          }
          if (!details.length) message.append(document.createElement('br'));
          if (conflictMessageSuffix) message.append(conflictMessageSuffix);
        } else message.textContent=[summary,...details].join(conflictSeparator)+conflictMessageSuffix;
        const base='msgbox;cnt;cnt;cnt;';
        let policy='unique',applyAll=false;
        for (const [i,[choice,label]] of Object.entries([
          ['unique','Добавить как новую запись с уникальным именем.'],
          ['replace','Изменить существующую запись.'],
          ['skip','Пропустить вставку записи.'],
        ])) {
          const radio=make(dialog,'button',base+'radiogroup;radiofield'+(i==='0'?'':'-'+i),label,{getValue:()=>choice===policy});
          radio.el.dom.onclick=()=>{policy=choice;};
        }
        if (!compactConflicts || conflicts.length-index>1) {
          const check=make(dialog,'button',base+'chb','Применить ко всем конфликтам',{getValue:()=>applyAll});
          check.el.dom.onclick=()=>{applyAll=!applyAll;};
        }
        const closeConflict=()=>{
          root.classList.remove('bg-mask-message');
          overlay.replaceChildren();
        };
        button(dialog,'msgbox;tlb;cancel','Прервать',()=>{
          closeConflict();
          if (partialAbort) {
            const additions=incoming.filter(data=>!conflicts.includes(data));
            apply(additions[0]);
            setTimeout(()=>{
              apply(additions[1]);
              const notice=make(document.body,'aside','paste-warning','Добавлено 2 из 3').el.dom;
              notice.className='x-window bg-notify-msg-color-warning';
            },150);
          }
        });
        button(dialog,'msgbox;tlb;ok','Разрешить конфликт',()=>{
          counters.dialogChoices.push([policy,applyAll]);
          closeConflict();
          const affected=applyAll?conflicts.slice(index):[data];
          for (const conflict of affected) apply(conflict,policy);
          display(index+affected.length);
        });
      };
      display(0);
    });
    button(root,base+';btnClose','Закрыть',()=>{
      loadingMask?.remove();
      const finishClose=()=>{
        showGraph();
        if (key!=='target-port' || !counters.done || finalCloseHandled || !finalTargetClose) return;
        finalCloseHandled=true;
        targetLockPolls=finalTargetClose==='locked'?Infinity:3;
        if (finalTargetClose==='data') port.data={};
        if (finalTargetClose==='workflow') controller.Node.data.node=new WorkFlowTreeNode();
      };
      if (!closeConfirmation) return finishClose();
      const confirm=()=>{
        const bodyMask=closeBodyMask?modalMask(document.body):null;
        const dialog=messageBox(closeBodyMask?root:overlay);
        if (closeMessageMask==='root') root.classList.add('bg-mask-message');
        if (closeMessageMask==='root-x-mask-msg') root.classList.add('bg-mask-message','x-mask-msg');
        if (closeMessageMask==='replacement') {
          window.replaceVariableWizard();
          surface.firstElementChild.classList.add('bg-mask-message');
        }
        if (closeForeignMask) {
          const mask=overlay.appendChild(document.createElement('div'));
          mask.className='bg-mask-message';
          mask.style.height='1px';
        }
        make(dialog,'div','msgbox;cnt;cnt;cmp',closeDialogText??'Вы действительно хотите закрыть мастер настройки?');
        button(dialog,'msgbox;tlb;yes','Да',()=>{
          bodyMask?.remove();
          finishClose();
        });
        button(dialog,'msgbox;tlb;no','Нет',()=>overlay.replaceChildren());
      };
      if (closeDelay) setTimeout(confirm,closeDelay);
      else confirm();
    });
    button(root,base+';btnDone','Готово',()=>{
      counters.done++;
      values[key]=rows.map(({data:{Index,...value}})=>value);
      if (key==='target-port' && loseControlLink==='readback')
        values[key].find(row=>row.Name==='Keep').ConnectedRecord=null;
      targetLockPolls=targetLockPollsAfterDone;
      showGraph();
    });
    button(root,base+';btnSave','Сохранить',()=>counters.save++);
    button(root,base+';btnSaveAs','Сохранить как',()=>counters.saveAs++);
  }
  showGraph();
}

async function browserFixture(t,options={}) {
  const {chromium}=await import('playwright');
  const browser=await chromium.launch({chromiumSandbox:true,executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER});
  t.after(()=>browser.close());
  const context=await browser.newContext();
  const grants=[];
  const grant=context.grantPermissions.bind(context);
  context.grantPermissions=async (...args)=>{grants.push(args);return grant(...args);};
  const page=await context.newPage();
  const session=workspace('headless',options.packagePath);
  if (options.loginomUrl) session.loginomUrl=options.loginomUrl;
  const url=session.loginomUrl;
  await page.route(url,route=>route.fulfill({contentType:'text/html',body:'<body></body>'}));
  await page.goto(url);
  await page.evaluate(fixture,{...options,workflow});
  const op=findStudioOp(toolName);
  const run=(request,timeout=14_000)=>{
    const {browserTask}=op.prepare({...input,...request},{studioWorkspace:session});
    return new Function('page','return '+op.browserCode({...browserTask,operationId:'copy',deadline:Date.now()+timeout}))(page);
  };
  const read=()=>page.evaluate(()=>({
    ...window.state, wizard:!!document.querySelector('[data-tid="MF;TF-1;WizrdMCF"]'),
    dialog:!!document.querySelector('.x-message-box'),
    masked:!!document.querySelector('body > .x-mask, [data-tid="MF"] > .x-mask, [data-tid$=";WizrdMCF"] > .x-mask'),
    inSubmodel:!!document.querySelector('[data-tid="MF;TF-1;Graph;LeaveSubmodelLabel;Label"]'),
  }));
  return {page,context,grants,run,read};
}

test('VARS-94/99 compact conflict supports abort and keeps both nonconflicting inserts',async t=>{
  const f=await browserFixture(t,{compactConflicts:true,partialAbort:true,portValues:{
    source:[['First','one'],['Conflict','new'],['Last','three']],
    target:[['Conflict','original'],...Array.from({length:125},(_,i)=>['Row'+i,'original'])],
  }});
  const result=await f.run({conflict_policy:'abort'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.conflict_aborted,true);
  assert.deepEqual(result.output.copied_names,['First','Last']);
  const {values,counters}=await f.read();
  assert.equal(values['target-port'].length,128);
  assert.equal(values['target-port'][0].DisplayValue,'original');
  assert.equal(counters.paste,1);
});

test('VARS-98 resolves the last conflict after Studio removes the apply-all checkbox',async t=>{
  const f=await browserFixture(t,{compactConflicts:true});
  const result=await f.run({conflict_decisions:[{name:'AreaTag',policy:'skip'},{name:'Limit',policy:'replace'}]});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual((await f.read()).counters.dialogChoices,[['skip',false],['replace',false]]);
});

for (const [Name,DisplayName,status] of [
  ['Var_4','Var_4','SUCCEEDED'],
  ['Var_0032','Var_0032','AMBIGUOUS'],
  ['Var_4','Var_003','AMBIGUOUS'],
  ['VAR_4','Var_4','AMBIGUOUS'],
]) {
  test(`VARS-94/98 mixed conflicts in a 127-row package [${Name}, ${DisplayName}] → ${status}`,async t=>{
    const targetRows=Array.from({length:127},(_,i)=>['Var_'+String(i+1).padStart(3,'0'),'original']);
    const f=await browserFixture(t,{compactConflicts:true,uniqueResults:{Var_003:[Name,DisplayName]},portValues:{
      source:[['Var_001','replacement'],['Var_002','ignored'],['Var_003','new']],target:targetRows,
    }});
    await f.page.evaluate(()=>{
      const {values}=window.state;
      values.package=values['target-port'].map(row=>({...row,DataValue:row.DisplayValue}));
    });
    const result=await f.run({target:{package_variables:true},conflict_decisions:[
      {name:'Var_001',policy:'replace'},{name:'Var_002',policy:'skip'},{name:'Var_003',policy:'unique'},
    ]});
    assert.equal(result.status,status,JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
    const {values,counters,dialog}=await f.read();
    assert.deepEqual(counters.dialogChoices,[['replace',false],['skip',false],['unique',false]]);
    assert.equal(counters.paste,1);
    assert.equal(counters.save+counters.saveAs,0);
    assert.equal(dialog,false);
    if (status==='AMBIGUOUS') {
      assert.equal(result.error.code,'VARIABLES_COPY_UNCONFIRMED');
      return;
    }
    assert.deepEqual(result.output.copied_names,['Var_001','Var_4']);
    assert.deepEqual(values.package.map(row=>[row.Name,row.DataValue]),[
      ['Var_001','replacement'],...targetRows.slice(1),['Var_4','new'],
    ]);
    assert.equal(values.package.at(-1).DisplayName,'Var_4');
  });
}

for (const [name,label,occupied,Name,DisplayName] of [
  ['Rate1','Rate1','Rate2','Rate3','Rate3'],
  ['Var_003','Var_003','VAR_4','Var_5','Var_5'],
  ['Rate','Ставка',null,'Rate2','Ставка2'],
  ['Rate1','Ставка',null,'Rate2','Ставка'],
  ['Rate','Ставка 1',null,'Rate2','Ставка 1'],
  ['Rate1','Ставка 5',null,'Rate2','Ставка 5'],
  ['Rate1','Ставка 1',null,'Rate2','Ставка 2'],
  ['Rate1','Ставка 01',null,'Rate2','Ставка 2'],
]) {
  test(`VARS-94 unique package transfer [${name}, ${label}] → [${Name}, ${DisplayName}]`,async t=>{
    const f=await browserFixture(t,{uniqueResults:{[name]:[Name,DisplayName]},portValues:{
      source:[],target:[[name,'original'],...(occupied?[[occupied,'occupied']]:[])],
    }});
    await f.page.evaluate(({name,label})=>{
      Object.assign(window.state.values.package[0],{Name:name,DisplayName:label});
    },{name,label});
    const result=await f.run({source:{package_variables:true},conflict_policy:'unique'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.copied_names,[Name]);
    const {values,counters}=await f.read();
    assert.equal(values['target-port'].at(-1).DisplayName,DisplayName);
    assert.equal(counters.save+counters.saveAs,0);
  });
}

test('VARS-76/83 transfers verified rows between the package page and a port in both directions',async t=>{
  const f=await browserFixture(t,{});
  const {client}=await startDock(t,f);
  const packagePage={package_variables:true};
  const copy=async (operation_id,parameters)=>(await client.callTool({name:toolName,arguments:{
    ...input,...parameters,operation_id,
  }})).structuredContent;
  const fromPackage=await copy('copy-from-package',{source:packagePage,variable_names:['PackageOnly']});
  assert.equal(fromPackage.status,'SUCCEEDED',JSON.stringify(fromPackage));
  assert.deepEqual(fromPackage.output.copied_names,['PackageOnly']);
  const intoPackage=await copy('copy-into-package',{target:packagePage,variable_names:['AreaTag']});
  assert.equal(intoPackage.status,'SUCCEEDED',JSON.stringify(intoPackage));
  assert.deepEqual(intoPackage.output.copied_names,['AreaTag']);
  const {values,counters,wizard,dialog}=await f.read();
  assert.equal(values['target-port'].at(-1).DisplayValue,'из пакета');
  assert.equal(values['target-port'].at(-1).DisplayName,'Своя метка');
  assert.equal(values['target-port'].at(-1).Description,'Описание');
  assert.equal(values['package'].at(-1).DisplayValue,'synthetic-east');
  assert.deepEqual([counters.copy,counters.paste,counters.done,counters.save,counters.saveAs],[2,2,1,0,0]);
  assert.equal(wizard||dialog,false);
});

test('VARS-89 pastes both quoted multiline and tabbed strings from the package',async t=>{
  const f=await browserFixture(t,{portValues:{source:[],target:[['BeforeText','already copied'],['Neighbor','unchanged']]}});
  const text='  "строка"\nΩ  ', tabText='  "строка"\tΩ  ';
  await f.page.evaluate(({text,tabText})=>{
    const values=window.state.values;
    values.package=[
      ['BeforeText','already copied'],['PackageNeighbor','unchanged'],['Text',text],['TabText',tabText],
    ].map(([Name,DataValue])=>({Name,DisplayName:Name,DataValue,DisplayValue:DataValue,DataType:5}));
  },{text,tabText});
  const before=(await f.read()).values;
  const result=await f.run({source:{package_variables:true},variable_names:['Text','TabText']},12_000);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Text','TabText']);
  const {values,tsv,counters}=await f.read();
  assert.equal(tsv,'Name\tDataType\tValue\nText\tstring\t"  ""строка""\nΩ  "\nTabText\tstring\t"  ""строка""\tΩ  "');
  assert.deepEqual(values.package,before.package);
  assert.deepEqual(values['target-port'].slice(0,2),before['target-port']);
  assert.deepEqual(values['target-port'].slice(2).map(row=>[row.Name,row.DataType,row.DisplayValue]),
    [['Text',5,text],['TabText',5,tabText]]);
  assert.deepEqual([counters.copy,counters.paste,counters.done,counters.save,counters.saveAs],[1,1,1,0,0]);
});

test('VARS-83/85 verifies exact Int64, NULL and string Variant through the package clipboard',async t=>{
  const f=await browserFixture(t,{portValues:{source:[],target:[]}});
  const source=[
    ['IntMin','-9223372036854775808',4],['IntMax','9223372036854775807',4],
    ['Unset',null,5],['Dynamic','  "строка"\tΩ  ',6],
  ];
  await f.page.evaluate(source=>{
    window.state.values.package=source.map(([Name,DisplayValue,DataType])=>({
      Name,DisplayName:Name,DataType,DisplayValue,ValueIsNull:DisplayValue===null,
      DataValue:DataType===4?BigInt(DisplayValue):DisplayValue,
    }));
  },source);
  const before=await f.read();
  const result=await f.run({source:{package_variables:true}});
  const after=await f.read();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(after.values['target-port'].map(row=>[row.Name,row.DisplayValue,row.DataType]),source);
  assert.deepEqual(after.values.package,before.values.package);
  assert.deepEqual([after.counters.copy,after.counters.paste,after.counters.done,after.counters.save,after.counters.saveAs],
    [1,1,1,0,0]);
});

test('VARS-82 copies only the visible package row despite a stale hidden selection',async t=>{
  const f=await browserFixture(t,{packageSearch:{value:'Своя',staleSelection:true}});
  await f.page.evaluate(()=>{
    window.state.values.package.push({Name:'Hidden',DisplayName:'Hidden',DataType:5,DisplayValue:'hidden',DataValue:'hidden',Hidden:true});
  });
  const result=await f.run({source:{package_variables:true}});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['PackageOnly']);
  assert.equal((await f.read()).values.package.length,2);
});

for (const destination of ['package','target-port']) {
  for (const size of [127,128]) {
    test(`VARS-100 copy to ${destination} with ${size} rows checks the destination limit before Paste`,async t=>{
      const targetRows=Array.from({length:size},(_,i)=>['Row'+i,'original']);
      const f=await browserFixture(t,{compactConflicts:true,portValues:{
        source:[['Added','new'],['Row0','replacement'],['Last','new'],['Row1','ignored']],target:targetRows,
      }});
      if (destination==='package') await f.page.evaluate(()=>{
        const {values}=window.state;
        values.package=values['target-port'].map(row=>({...row,DataValue:row.DisplayValue}));
      });
      const {client}=await startDock(t,f);
      const endpoint=destination==='package'?{package_variables:true}:target;
      const copy=async (operation_id,variable_names,parameters={})=>(await client.callTool({
        name:toolName,arguments:{...input,operation_id,target:endpoint,variable_names,...parameters},
      })).structuredContent;
      const before=(await f.read()).values[destination];
      const refuse=async (...args)=>{
        const result=await copy(...args);
        const {values,counters,wizard,dialog,masked}=await f.read();
        assert.equal(counters.paste,0,JSON.stringify(result));
        assert.equal(counters.copy,0);
        assert.deepEqual(values[destination],before);
        assert.ok(!wizard && !dialog && !masked);
        assert.equal(await f.page.locator('[data-tid$=";PackageVariablesForm"]').count(),0);
        assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
        assert.equal(result.error.code,'VARIABLES_COPY_TARGET_LIMIT');
        assert.equal(result.effect_possible,false);
        assert.equal(result.cleanup_complete,true);
      };
      if (size===127) {
        await refuse('abort-over-limit',['Added','Row0','Last'],{conflict_policy:'abort'});
        const result=await copy('copy-at-limit',['Added']);
        assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
        assert.deepEqual(result.output.copied_names,['Added']);
        const {values,counters}=await f.read();
        assert.equal(values[destination].length,128);
        assert.equal(values[destination].at(-1).Name,'Added');
        assert.equal(counters.paste,1);
      } else {
        await refuse('copy-over-limit',['Added']);
        await refuse('unique-over-limit',['Row0'],{conflict_policy:'unique'});
        await refuse('mixed-over-limit',['Row0','Row1'],{
          conflict_decisions:[{name:'Row0',policy:'unique'},{name:'Row1',policy:'replace'}],
        });
        const next=await copy('mixed-at-limit',['Row0','Row1'],{
          conflict_decisions:[{name:'row0',policy:'replace'},{name:'ROW1',policy:'skip'}],
        });
        assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
        assert.deepEqual(next.output.copied_names,['Row0']);
        const after=await f.read();
        assert.equal(after.values[destination].length,128);
        assert.equal(after.values[destination][0].DisplayValue,'replacement');
        assert.equal(after.values[destination][1].DisplayValue,'original');
        assert.deepEqual(after.counters.dialogChoices,[['replace',false],['skip',false]]);
        assert.equal(after.counters.paste,1);
      }
      const {counters}=await f.read();
      assert.equal(counters.save+counters.saveAs,0);
    });
  }
}

test('VARS-100 refuses a malformed native type before writing any package rows',async t=>{
  const f=await browserFixture(t,{portValues:{
    source:[['First','one'],['Invalid','bad'],['Last','three']],target:[],
  }});
  await f.page.evaluate(()=>{
    const write=navigator.clipboard.writeText.bind(navigator.clipboard);
    navigator.clipboard.writeText=value=>write(value.replace('Invalid\tstring\t','Invalid\tinvalid_type\t'));
  });
  const before=await f.read();
  const result=await f.run({target:{package_variables:true}},12_000);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  const {values,counters}=await f.read();
  assert.deepEqual(values.package,before.values.package);
  assert.equal(counters.paste+counters.done+counters.save+counters.saveAs,0);
});

test('VARS-100 abort into the package verifies the two inserts and the unchanged conflict',async t=>{
  const f=await browserFixture(t,{compactConflicts:true,partialAbort:true,portValues:{
    source:[['First','one'],['PackageOnly','replacement'],['Last','three']],
    target:[],
  }});
  await f.page.evaluate(()=>{
    const {package:rows}=window.state.values;
    for (let i=0;i<125;i++) rows.push({Name:'Row'+i,DisplayName:'Row'+i,DataType:5,DataValue:'keep',DisplayValue:'keep'});
  });
  const before=await f.read();
  const result=await f.run({target:{package_variables:true},conflict_policy:'abort'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.conflict_aborted,true);
  assert.deepEqual(result.output.copied_names,['First','Last']);
  const {values,counters,dialog}=await f.read();
  assert.equal(values.package.length,128);
  assert.equal(values.package[0].DataValue,before.values.package[0].DataValue);
  assert.deepEqual(values.package.slice(1,126).map(row=>row.DataValue),before.values.package.slice(1).map(row=>row.DataValue));
  assert.deepEqual(values.package.slice(-2).map(row=>row.DataValue),['one','three']);
  assert.deepEqual([counters.paste,counters.done,counters.save,counters.saveAs],[1,0,0,0]);
  assert.equal(dialog,false);
});

test('VARS-94 refuses a compact conflict lookalike with a foreign mask',async t=>{
  const f=await browserFixture(t,{compactConflicts:true,conflictForeignMask:true,portValues:{
    source:[['Conflict','new']],target:[['Conflict','old']],
  }});
  const result=await f.run({conflict_policy:'abort'});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  const {values,counters,dialog}=await f.read();
  assert.equal(values['target-port'][0].DisplayValue,'old');
  assert.deepEqual([counters.paste,counters.done,dialog],[1,0,true]);
});

test('overlapping names without a policy refuse before clipboard access or writes',async t=>{
  const packagePath='/fixtures/Variables.lgp';
  const f=await browserFixture(t,{packagePath,...studioSearches});
  const {bridge,client}=await startDock(t,f,{packagePath});
  const before=await f.read();
  const {structuredContent:result}=await client.callTool({name:toolName,arguments:input});
  assert.equal(result?.status,'NOT_APPLIED',JSON.stringify({result,wizard:(await f.read()).wizard}));
  assert.equal(result.error.code,'VARIABLES_COPY_CONFLICT');
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(result.output.conflicting_names,['AreaTag','Limit']);
  assert.match(result.error.message,/unique.*replace.*skip/);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),before);
  const shutdown=await bridge.close();
  assert.equal(shutdown.package_cleanup.status,'SUCCEEDED',JSON.stringify(shutdown));
  assert.equal(shutdown.package_cleanup.package_closed,true);
  assert.equal(shutdown.package_cleanup.logged_out,true);
});

test('ordinary HTTP refuses before a port gesture or clipboard permission',async t=>{
  const f=await browserFixture(t,{loginomUrl:'http://studio.example/studio/'});
  const before=await f.read();
  let gestures=0;
  const click=f.page.mouse.click.bind(f.page.mouse);
  f.page.mouse.click=async(...args)=>{gestures++;return click(...args);};
  const result=await f.run({conflict_policy:'replace'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VARIABLES_COPY_CLIPBOARD_UNAVAILABLE');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(gestures,0);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),before);
});

for (const [policy,applyAll,choices,expected] of [
  ['skip',false,[['skip',false],['skip',false]],[['areatag','synthetic-west'],['Limit','two'],['Keep','synthetic-neighbor'],['Added','synthetic-new']]],
  ['replace',undefined,[['replace',true]],[['AreaTag','synthetic-east'],['Limit',11],['Keep','synthetic-neighbor'],['Added','synthetic-new']]],
  ['unique',true,[['unique',true]],[['areatag','synthetic-west'],['Limit','two'],['Keep','synthetic-neighbor'],['AreaTag2','synthetic-east'],['Limit2',11],['Added','synthetic-new']]],
]) {
  for (const [format,multilineConflict] of [['single-line',false],['multiline',true]]) {
    test('native variable copy with '+policy+' and a '+format+' conflict message',async t=>{
      const packagePath='/fixtures/Variables.lgp';
      const f=await browserFixture(t,{packagePath,...studioSearches,closeConfirmation:true,closeMessageMask:'root',
        multilineConflict,compactConflicts:applyAll===false && multilineConflict,
        uniqueResults:{AreaTag:['AreaTag2','AreaTag2'],Limit:['Limit2','Limit2']}});
      const {bridge,client}=await startDock(t,f,{packagePath});
      const before=await f.read();
      const {structuredContent:result}=await client.callTool({name:toolName,arguments:{
        ...input,conflict_policy:policy,...(applyAll===undefined?{}:{apply_all:applyAll}),
      }});
      assert.equal(result?.status,'SUCCEEDED',JSON.stringify({result,wizard:(await f.read()).wizard}));
      assert.equal(result.cleanup_complete,true);
      assert.equal(result.output.package_saved,false);
      assert.deepEqual(result.output.conflicting_names,['AreaTag','Limit']);
      const after=await f.read();
      assert.deepEqual(after.values['source-port'],before.values['source-port']);
      assert.deepEqual(after.values['target-port'].map(row=>[row.Name,row.DisplayValue]),expected);
      assert.deepEqual(after.values['target-port'][2],before.values['target-port'][2]);
      assert.deepEqual(f.grants,[[['clipboard-read','clipboard-write'],{origin:'https://studio.example'}]]);
      assert.equal(after.tsv,'Name\tDataType\tValue\nAreaTag\tstring\t"synthetic-east"\nLimit\tinteger\t11\nAdded\tstring\t"synthetic-new"');
      assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:choices});
      assert.equal(after.wizard||after.dialog||after.masked,false);
      assert.equal(JSON.stringify(result).includes('synthetic-'),false);
      assert.equal(await f.page.evaluate(()=>navigator.clipboard.readText()),'');
      const shutdown=await bridge.close();
      assert.equal(shutdown.package_cleanup.status,'SUCCEEDED',JSON.stringify(shutdown));
      assert.equal(shutdown.package_cleanup.package_closed,true);
      assert.equal(shutdown.package_cleanup.logged_out,true);
      assert.equal(shutdown.clipboard_leases_retained,0);
      assert.equal((await f.read()).counters.save+(await f.read()).counters.saveAs,0);
    });
  }
}

for (const [direction,options,request,destination,name,value,type] of [
  ['package to Input_ControlVar',{targetControl:true,wizardKind:'TuneVariablesMappingWizard'},
    {source:{package_variables:true}},'target-port','PackageOnly','из пакета',5],
  ['Input_ControlVar to package',{sourceControl:true,sourceWizardKind:'TuneVariablesMappingWizard'},
    {target:{package_variables:true}},'package','ControlValue',77,4],
  ['Input_ControlVar to Output_Var-4',{sourceControl:true,sourceWizardKind:'TuneVariablesMappingWizard'},
    {},'target-port','ControlValue',77,4],
]) {
  test('service control port copies '+direction,async t=>{
    const f=await browserFixture(t,{...options,portValues:{
      source:[['ControlValue',77,4]],target:[['Existing',77,4]],
    }});
    const result=await f.run(request);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(result.output.copied_names,[name]);
    const {values,counters,wizard,dialog}=await f.read();
    const row=values[destination].at(-1);
    assert.deepEqual([row.Name,row.DisplayValue,row.DataType],[name,value,type]);
    assert.deepEqual([counters.copy,counters.paste,counters.save,counters.saveAs],[1,1,0,0]);
    assert.equal(wizard||dialog,false);
  });
}

test('service control port refuses a wizard owned by the regular input group',async t=>{
  const f=await browserFixture(t,{targetControl:true,wrongControlGroup:true,wizardKind:'TuneVariablesMappingWizard'});
  const before=await f.read();
  const result=await f.run({source:{package_variables:true}});
  const {values,counters}=await f.read();
  assert.equal(counters.paste,0,JSON.stringify(result));
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'VARIABLES_COPY_UNCONFIRMED');
  assert.match(result.error.message,/stage=opened reason=STAGE_FAILED/);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(values,before.values);
  assert.deepEqual([counters.done,counters.save,counters.saveAs],[0,0,0]);
});

test('VARS-77 copies to a visible native control-variable input without activating it',async t=>{
  const f=await browserFixture(t,{...studioSearches,targetControl:true});
  const result=await f.run({conflict_policy:'skip'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  const after=await f.read();
  assert.equal(after.counters.done,1);
  assert.equal(after.counters.deactivate+after.counters.save+after.counters.saveAs,0);
});

for (const stage of ['preserve','paste','readback']) {
  test('VARS-77 verifies the control-input connection through '+stage,async t=>{
    const f=await browserFixture(t,{...studioSearches,targetControl:true,loseControlLink:stage});
    const result=await f.run({variable_names:['Added']},12_000);
    assert.equal(result.status,stage==='preserve'?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.effect_possible,true);
    const {values,counters}=await f.read();
    const keep=values['target-port'].find(row=>row.Name==='Keep');
    assert.equal(keep.DisplayValue,'synthetic-neighbor');
    assert.equal(keep.ConnectedRecord?.data.ID,stage==='readback'?undefined:7);
    assert.deepEqual([counters.copy,counters.paste,counters.done,counters.save,counters.saveAs],
      [1,1,stage==='paste'?0:1,0,0]);
  });
}

for (const damage of [null,'neighbor','extra','index']) {
  test('package replace checks rows after a label reorder'+(damage?' with '+damage+' changed':''),async t=>{
    const f=await browserFixture(t,{sortPackageLabels:true});
    await f.page.evaluate(damage=>{
      const {values}=window.state;
      values['source-port'].find(row=>row.Name==='Added').DisplayName='Alpha';
      const sample=values.package[0];
      values.package=[
        {...sample,Name:'Added',DisplayName:'Zulu',Index:4},
        {...sample,Name:'Before',DisplayName:'Beta',Index:1},
        {...sample,Name:'After',DisplayName:'Omega',Index:9},
      ];
      if (damage) window.afterPackageReplace=rows=>{
        if (damage==='neighbor') rows[1].data.DisplayValue='changed';
        if (damage==='extra') rows.push({isModel:true,data:{...sample,Name:'Extra',Index:10}});
        if (damage==='index') rows[0].data.Index=8;
      };
    },damage);
    const before=(await f.read()).values.package;
    const result=await f.run({target:{package_variables:true},variable_names:['Added'],conflict_policy:'replace'},12_000);
    assert.equal(result.status,damage?'AMBIGUOUS':'SUCCEEDED',JSON.stringify(result));
    const {values,counters}=await f.read();
    assert.deepEqual([counters.copy,counters.paste,counters.done,counters.save,counters.saveAs],[1,1,0,0,0]);
    if (!damage) {
      assert.deepEqual(result.output.copied_names,['Added']);
      assert.deepEqual(values.package.slice(1),before.slice(1));
      const {Index,DisplayName,DataValue}=values.package[0];
      assert.deepEqual([Index,DisplayName,DataValue],[4,'Alpha','synthetic-new']);
    }
  });
}

test('VARS-94 skips one conflict and replaces another in the same transfer',async t=>{
  const packagePath='/fixtures/Variables.lgp';
  const f=await browserFixture(t,{packagePath});
  const {client}=await startDock(t,f,{packagePath});
  const before=await f.read();
  const {structuredContent:result}=await client.callTool({name:toolName,arguments:{...input,conflict_decisions:[
    {name:'AREATAG',policy:'skip'},{name:'limit',policy:'replace'},
  ]}});
  assert.equal(result?.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Limit','Added']);
  const after=await f.read();
  assert.deepEqual(after.values['target-port'][0],before.values['target-port'][0]);
  assert.equal(after.values['target-port'][1].DisplayValue,11);
  assert.deepEqual(after.counters.dialogChoices,[['skip',false],['replace',false]]);
  assert.equal(after.counters.paste,1);
});

test('VARS-99 aborts the owned conflict and verifies both nonconflicting rows after the port reopens',async t=>{
  const packagePath='/fixtures/Variables.lgp';
  const f=await browserFixture(t,{packagePath,partialAbort:true,portValues:{
    source:[['First','one'],['Conflict','new'],['Last','two']],
    target:[['Conflict','old']],
  }});
  const {client}=await startDock(t,f,{packagePath});
  const before=await f.read();
  const {structuredContent:result}=await client.callTool({name:toolName,arguments:{...input,conflict_policy:'abort'}});
  assert.equal(result?.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.conflict_aborted,true);
  assert.deepEqual(result.output.copied_names,['First','Last']);
  const after=await f.read();
  assert.deepEqual(after.values['target-port'].slice(0,before.values['target-port'].length),before.values['target-port']);
  assert.deepEqual(after.values['target-port'].slice(-2).map(row=>row.Name),['First','Last']);
  assert.equal(after.counters.paste,1);
  assert.equal(after.counters.done,1);
  assert.equal(after.counters.save+after.counters.saveAs,0);
  assert.equal(await f.page.evaluate(()=>navigator.clipboard.readText()),'');
});

test('native skip with apply all copies through a rendering information toast and a transient mask',async t=>{
  const packagePath='/fixtures/Variables.lgp';
  const f=await browserFixture(t,{packagePath,...studioSearches,closeConfirmation:true,closeMessageMask:'root',
    copyNotice:'info'});
  const {client}=await startDock(t,f,{packagePath});
  await f.page.evaluate(()=>{
    const read=navigator.clipboard.readText.bind(navigator.clipboard);
    window.copyClipboardReads=[];
    navigator.clipboard.readText=async()=>{
      const value=await read();
      if (document.querySelector('[data-tid="toast"]')) window.copyClipboardReads.push(Boolean(value));
      return value;
    };
  });
  const {structuredContent:result}=await client.callTool({name:toolName,arguments:{...input,conflict_policy:'skip',apply_all:true}});
  const after=await f.read();
  assert.equal(result?.status,'SUCCEEDED',JSON.stringify({result,wizard:after.wizard}));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(result.output.copied_names,['Added']);
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[['skip',true]]});
  assert.equal(after.wizard||after.dialog||after.masked,false);
  assert.ok((await f.page.evaluate(()=>window.copyClipboardReads)).includes(true));
  assert.equal(await f.page.locator('.bg-notify-msg-color-info').count(),1);
  assert.equal(await f.page.evaluate(()=>navigator.clipboard.readText()),'');
});

test('a modal Copy error refuses before Paste and closes the source after the error clears',async t=>{
  const f=await browserFixture(t,{copyNotice:'modal-error'});
  const before=await f.read();
  const result=await f.run({conflict_policy:'skip'});
  const after=await f.read();
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.match(result.error.message,/stage=clipboard detail=copy_modal reason=STAGE_FAILED/);
  assert.deepEqual(after.values,before.values);
  assert.deepEqual(after.counters,{copy:1,paste:0,done:0,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
  assert.equal(after.wizard||after.dialog||after.masked,false);
  assert.equal(await f.page.evaluate(()=>navigator.clipboard.readText()),'');
});

for (const field of ['value','type']) {
  test('refuses Copy TSV with a changed '+field+' and the same names',async t=>{
    const f=await browserFixture(t);
    const before=await f.read();
    await f.page.evaluate(field=>{
      const write=navigator.clipboard.writeText.bind(navigator.clipboard);
      navigator.clipboard.writeText=value=>write(field==='value'
        ? value.replace('"synthetic-new"','"synthetic-other"')
        : value.replace('Limit\tinteger\t11','Limit\tfloat\t11'));
    },field);
    const result=await f.run({conflict_policy:'skip'},13_000);
    const after=await f.read();
    assert.equal(after.counters.copy,1);
    assert.equal(after.counters.paste,0);
    assert.equal(result.status,'NOT_APPLIED');
    assert.equal(result.cleanup_complete,true);
    assert.deepEqual(after.values,before.values);
    assert.equal(after.counters.save+after.counters.saveAs,0);
  });
}

for (const [phase,readNumber,paste] of [['after the first read',1,0],['at the native Paste read',3,1]]) {
  test('a clipboard change '+phase+' leaves the target unchanged',async t=>{
    const f=await browserFixture(t,{portValues:{source:[['Added','synthetic-new']],target:[['Keep','synthetic-neighbor']]}});
    const before=await f.read();
    await f.page.evaluate(({readNumber,paste})=>{
      const read=navigator.clipboard.readText.bind(navigator.clipboard);
      const write=navigator.clipboard.writeText.bind(navigator.clipboard);
      let reads=0;
      navigator.clipboard.readText=async()=>{
        const value=await read();
        if (++reads!==readNumber) return value;
        const changed=value.replace('"synthetic-new"','"synthetic-other"');
        await write(changed);
        window.changedClipboard=true;
        return paste?changed:value;
      };
    },{readNumber,paste});
    const result=await f.run({},13_000);
    const after=await f.read();
    assert.equal(await f.page.evaluate(()=>window.changedClipboard),true);
    assert.equal(result.status,paste?'AMBIGUOUS':'NOT_APPLIED');
    assert.equal(result.cleanup_complete,true);
    assert.equal(after.counters.paste,paste);
    assert.equal(after.counters.done+after.counters.save+after.counters.saveAs,0);
    assert.deepEqual(after.values,before.values);
    assert.equal(after.wizard,false);
  });
}

test('copies Studio TSV types and verifies the pasted DisplayValue fields',async t=>{
  const source=[
    ['Words','synthetic\t"quoted"\\text',5],['NullString',null,5],['Question','?',5],['Empty','',5],
    ['LargeInteger','-9007199254740993',4],['SmallInteger','-42',4],['Decimal','12.5',3],
    ['Disabled','false',1],['Enabled',true,1],['Timestamp','2026-01-02T03:04:05',2],
    ['Dynamic','synthetic "variant"\ttext',6],
  ];
  const f=await browserFixture(t,{portValues:{source,target:[]}});
  const result=await f.run({});
  const after=await f.read();
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(after.counters.paste,1);
  assert.deepEqual(after.values['target-port'].map(row=>[row.Name,row.DisplayValue,row.DataType]),
    source.map(([name,value,type])=>[name,({SmallInteger:-42,Decimal:12.5,Disabled:false})[name]??value,type]));
  assert.equal(after.counters.save+after.counters.saveAs,0);
});

test('refuses selected values with an unconfirmed embedded LF before using the clipboard',async t=>{
  const f=await browserFixture(t,{portValues:{source:[['Lines','synthetic\nline']],target:[]}});
  const result=await f.run({});
  const after=await f.read();
  assert.equal(result.status,'NOT_APPLIED');
  assert.deepEqual(f.grants,[]);
  assert.equal(after.counters.copy+after.counters.paste,0);
  assert.equal(after.wizard,false);
});

for (const [obstruction,options] of [
  ['a foreign mask',{conflictForeignMask:true}],
  ['foreign text in a multiline conflict message',{multilineConflict:true,conflictMessageSuffix:'\nДополнительный текст.'}],
]) {
  test(obstruction+' prevents resolving or aborting the target variable conflict',async t=>{
    const f=await browserFixture(t,options);
    const before=await f.read();
    const result=await f.run({conflict_policy:'skip',apply_all:true});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.effect_possible,true);
    assert.equal(result.cleanup_complete,false);
    assert.match(result.error.message,/stage=paste-result reason=STAGE_FAILED.*cleanup_stage=surface/);
    const after=await f.read();
    assert.equal(after.dialog,true);
    assert.deepEqual(after.values,before.values);
    assert.deepEqual(after.counters,{copy:1,paste:1,done:0,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
  });
}

test('a conflict lookalike without the wizard mask cannot be resolved or aborted',async t=>{
  const f=await browserFixture(t,{conflictLookalike:true});
  const before=await f.read();
  const result=await f.run({conflict_policy:'replace'});
  const after=await f.read();
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(after.counters.paste,1);
  assert.deepEqual(after.counters.dialogChoices,[]);
  assert.equal(after.dialog,true);
  assert.equal(after.counters.done+after.counters.save+after.counters.saveAs,0);
  assert.deepEqual(after.values,before.values);
});

test('unique verifies equal-valued conflicts with overlapping name prefixes',async t=>{
  const rows=[['X','same'],['X2','same']];
  const f=await browserFixture(t,{portValues:{source:rows,target:rows},
    uniqueResults:{X:['X3','X3'],X2:['X4','X4']}});
  const result=await f.run({conflict_policy:'unique'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['X3','X4']);
  const after=await f.read();
  assert.deepEqual(after.values['target-port'].map(row=>[row.Name,row.DisplayValue]),[...rows,['X3','same'],['X4','same']]);
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[['unique',true]]});
  assert.equal(after.wizard||after.dialog,false);
});

test('copy without overlap confirms both owned masked wizards and accepts variable names ignoring case',async t=>{
  const f=await browserFixture(t,{wizardKind:'TuneVariablesMappingWizard',sourceWizardKind:'VariablesEditValuesWizard',
    targetInput:true,closeConfirmation:true,closeMessageMask:'root'});
  const result=await f.run({variable_names:['added']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  assert.deepEqual(result.output.conflicting_names,[]);
  const after=await f.read();
  assert.equal(after.tsv,'Name\tDataType\tValue\nAdded\tstring\t"synthetic-new"');
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
  assert.equal(after.wizard||after.dialog||after.masked,false);
});

test('copy waits for the target to unlock after Done before reading it back',async t=>{
  const f=await browserFixture(t,{targetLockPollsAfterDone:3});
  const result=await f.run({variable_names:['Added']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.copy_applied,true);
  const after=await f.read();
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
});

test('VARS-84 waits for the final Close to unlock the target before the next copy',async t=>{
  const f=await browserFixture(t,{finalTargetClose:'unlock',closeConfirmation:true});
  await f.page.evaluate(()=>{
    const sample=window.state.values.package[0];
    window.state.values.package=[
      {...sample,Name:'BeforeText',DisplayName:'BeforeText'},
      {...sample,Name:'NextText',DisplayName:'NextText'},
    ];
  });
  const request={source:{package_variables:true}};
  const first=await f.run({...request,variable_names:['BeforeText']});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.equal(first.cleanup_complete,true);
  const next=await f.run({...request,variable_names:['NextText']});
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
  assert.deepEqual(next.output.copied_names,['NextText']);
  const {counters,wizard}=await f.read();
  assert.deepEqual([counters.copy,counters.paste,counters.done,counters.save,counters.saveAs],[2,2,2,0,0]);
  assert.equal(wizard,false);
});

for (const finalTargetClose of ['data','workflow','locked']) {
  test('VARS-84 reports the committed effect and incomplete cleanup after final Close: '+finalTargetClose,async t=>{
    const f=await browserFixture(t,{finalTargetClose});
    const result=await f.run({variable_names:['Added']},13_000);
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.effect_possible,true);
    assert.equal(result.cleanup_complete,false);
    const {values,counters,wizard}=await f.read();
    assert.equal(values['target-port'].find(row=>row.Name==='Added')?.DisplayValue,'synthetic-new');
    assert.deepEqual([counters.copy,counters.paste,counters.done,counters.save,counters.saveAs],[1,1,1,0,0]);
    assert.equal(wizard,false);
  });
}

test('refuses an initially locked target before any write',async t=>{
  const f=await browserFixture(t,{targetLocked:true});
  const before=await f.read();
  const result=await f.run({variable_names:['Added']});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.match(result.error.message,/stage=port detail=port_locked reason=STAGE_FAILED/);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),before);
});

test('refuses a port with an unsupported status',async t=>{
  const f=await browserFixture(t,{sourceStatus:3});
  const before=await f.read();
  const result=await f.run({conflict_policy:'replace'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),before);
});

test('editable variable ports with statuses 0 and 2 can copy without activation',async t=>{
  const f=await browserFixture(t,{sourceStatus:0,targetStatus:2});
  const result=await f.run({variable_names:['Added']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  const after=await f.read();
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
  assert.equal(after.wizard||after.dialog,false);
});

test('a variable wizard with a lazy port index binds to its slot in the parent collection',async t=>{
  const f=await browserFixture(t,{lazyPortIndex:true});
  const result=await f.run({variable_names:['Added']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  assert.equal(result.cleanup_complete,true);
  assert.equal((await f.read()).wizard,false);
});

test('copy waits for the variable grid, accepts its full source and ignores a disabled button mask',async t=>{
  const f=await browserFixture(t,{staggeredGrid:true});
  const result=await f.run({variable_names:['Added']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  const after=await f.read();
  assert.equal(after.wizard||after.dialog,false);
  assert.equal(after.counters.done,1);
});

for (const [label,options] of [
  ['edit values',{}],
  ['tune mapping with a nested grid',{wizardKind:'TuneVariablesMappingWizard',nestedGrid:true}],
  ['tune mapping with a links switch',{wizardKind:'TuneVariablesMappingWizard',linksMode:true}],
]) {
  test(`copies variables through the ${label} wizard`,async t=>{
    const f=await browserFixture(t,options);
    const result=await f.run({variable_names:['Added']},12_000);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.copied_names,['Added']);
    const after=await f.read();
    assert.equal(after.wizard||after.dialog,false);
    assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
  });
}

test('copy refuses an incomplete variable inventory before clipboard access',async t=>{
  const packagePath='/fixtures/Variables.lgp';
  const f=await browserFixture(t,{filteredGrid:true,packagePath,closeConfirmation:true,closeDelay:100,closeBodyMask:true,
    closeMessageMask:'root'});
  const {bridge,client}=await startDock(t,f,{packagePath});
  const before=await f.read();
  const {structuredContent:result}=await client.callTool({name:toolName,arguments:{...input,variable_names:['Added']}});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.match(result.error.message,/stage=grid detail=source_filtered/);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),before);
  const shutdown=await bridge.close();
  assert.equal(shutdown.package_cleanup.status,'SUCCEEDED',JSON.stringify(shutdown));
  assert.equal(shutdown.package_cleanup.package_closed,true);
  assert.equal(shutdown.package_cleanup.logged_out,true);
  assert.equal((await f.read()).counters.save+(await f.read()).counters.saveAs,0);
});

test('skip copies through both Studio 7.4.2 wizards with empty DisplayName searches',async t=>{
  const f=await browserFixture(t,{...studioSearches,nestedGrid:true,closeConfirmation:true,closeMessageMask:'root'});
  const before=await f.read();
  const result=await f.run({conflict_policy:'skip',apply_all:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  assert.equal(result.output.package_saved,false);
  const after=await f.read();
  assert.deepEqual(after.values['source-port'],before.values['source-port']);
  assert.deepEqual(after.values['target-port'],[
    ...before.values['target-port'],before.values['source-port'].find(row=>row.Name==='Added'),
  ]);
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[['skip',true]]});
  assert.equal(after.wizard||after.dialog,false);
});

test('empty DisplayName search accepts an explicitly empty destination inventory',async t=>{
  const f=await browserFixture(t,{wizardKind:'TuneVariablesMappingWizard',targetInput:true,targetSearch:{},
    portValues:{source:[['Added','new']],target:[]}});
  const before=await f.read();
  const result=await f.run({});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  const after=await f.read();
  assert.deepEqual(after.values['target-port'],before.values['source-port']);
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
  assert.equal(after.wizard||after.dialog,false);
});

for (const [label,search,side] of [
  ['a source search hiding rows',{value:'Area'},'sourceSearch'],
  ['a target search hiding rows',{value:'Area'},'targetSearch'],
  ['a remote filter',{value:'',remote:true},'targetSearch'],
]) {
  test(`refuses ${label} and discards the owned wizard without clipboard access`,async t=>{
    const f=await browserFixture(t,{...studioSearches,[side]:search,
      closeConfirmation:true,closeDelay:100,closeBodyMask:true,closeMessageMask:'root'});
    await f.page.evaluate(()=>{
      for (const method of ['readText','writeText']) navigator.clipboard[method]=()=>{
        window.state.clipboardCalls++;
        throw Error('Clipboard used before inventory was proved');
      };
      window.state.clipboardCalls=0;
    });
    const before=await f.read();
    const result=await f.run({conflict_policy:'skip'});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.match(result.error.message,/stage=grid detail=source_filtered/);
    assert.deepEqual(f.grants,[]);
    assert.deepEqual(await f.read(),before);
  });
}

test('a refused inventory cannot close a replacement wizard for the same port',async t=>{
  const f=await browserFixture(t,{wizardKind:'TuneVariablesMappingWizard',targetInput:true,targetSearch:{value:'Area'}});
  const before=await f.read();
  const evaluate=f.page.evaluate.bind(f.page);
  f.page.evaluate=async(fn,arg)=>{
    const value=await evaluate(fn,arg);
    if (arg?.stage==='grid' && value?.refused) await evaluate(()=>window.replaceVariableWizard());
    return value;
  };
  const result=await f.run({conflict_policy:'skip'});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,false);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),{...before,wizard:true});
});

test('Close refuses the masked confirmation if its click did not reach the wizard',async t=>{
  const f=await browserFixture(t,{closeConfirmation:true,closeMessageMask:'root'});
  const before=await f.read();
  const evaluateHandle=f.page.evaluateHandle.bind(f.page);
  f.page.evaluateHandle=async(fn,arg)=>{
    const handle=await evaluateHandle(fn,arg);
    if (arg?.stage==='close') handle.click=async()=>{
      await handle.evaluate(el=>el.click());
      throw Error('Trusted Close click did not reach the wizard');
    };
    return handle;
  };
  const result=await f.run({conflict_policy:'skip'});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,false);
  assert.match(result.error.message,/stage=close reason=STAGE_FAILED.*cleanup_stage=surface/);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),{...before,wizard:true,dialog:true,masked:true});
});

test('Close refuses unverified message backgrounds and reports where cleanup stopped',async t=>{
  const wizardMask='[data-tid$=";WizrdMCF"].bg-mask-message';
  const foreignMask='[data-tid="MF"] > .bg-mask-message';
  for (const [label,options,selector] of [
    ['foreign mask',{closeForeignMask:true},foreignMask],
    ['own and foreign masks',{closeMessageMask:'root',closeForeignMask:true},foreignMask],
    ['x-mask-msg on root',{closeMessageMask:'root-x-mask-msg'},wizardMask+'.x-mask-msg'],
    ['replacement wizard with the same TID',{closeMessageMask:'replacement'},wizardMask],
    ['external dialog',{closeMessageMask:'root',closeDialogText:'Выполняется внешняя операция'},wizardMask],
  ]) await t.test(label,async t=>{
    const f=await browserFixture(t,{filteredGrid:true,closeConfirmation:true,...options});
    const before=await f.read();
    const result=await f.run({conflict_policy:'skip'});
    assert.equal(result.status,'AMBIGUOUS');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,false);
    assert.deepEqual(f.grants,[]);
    assert.deepEqual(await f.read(),{...before,wizard:true,dialog:true,masked:true});
    assert.equal(await f.page.locator(selector).count(),1);
    assert.match(result.error.message,/stage=grid detail=source_filtered reason=STAGE_FAILED/);
    assert.match(result.error.message,/cleanup_stage=closing\b/);
  });
});

test('Input_Var-1 with a lazy port index copies from slot zero and clears the clipboard',async t=>{
  const f=await browserFixture(t,{sourceInput:true});
  const before=await f.read();
  const result=await f.run({variable_names:['Added']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  assert.equal(result.cleanup_complete,true);
  const after=await f.read();
  assert.deepEqual(after.values['source-port'],before.values['source-port']);
  assert.deepEqual(after.values['target-port'],[
    ...before.values['target-port'],before.values['source-port'].find(row=>row.Name==='Added'),
  ]);
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
  assert.equal(after.wizard||after.dialog,false);
  assert.equal(await f.page.evaluate(()=>navigator.clipboard.readText()),'');
});

test('a sibling SVG overlay permits an off-centre hit on the same variable cell',async t=>{
  const f=await browserFixture(t,{svgOverlay:true});
  const result=await f.run({variable_names:['Added']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  assert.equal((await f.read()).wizard,false);
});

test('copies to a submodel port whose TID is on a different SVG element from the mxGraph shape',async t=>{
  const f=await browserFixture(t,{submodels:'nested',separatePortSvg:true});
  const root={node_id:'variables',port_guid:'variables-port'};
  const result=await f.run({source:root,target:{...root,submodel_path:['sub-target']},variable_names:['Added']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  const after=await f.read();
  assert.equal(after.inSubmodel||after.wizard||after.dialog,false);
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
});

for (const [nestedStatus,reverse] of [[0,false],[2,true]]) {
  test(`root and submodel variable ports with identical GUIDs can copy (nested status ${nestedStatus})`,async t=>{
    const f=await browserFixture(t,{submodels:'nested',sourceStatus:0,targetStatus:nestedStatus});
    const before=await f.read();
    const root={node_id:'variables',port_guid:'variables-port'};
    const nested={...root,submodel_path:['sub-target']};
    const name=reverse?'Keep':'Added';
    const result=await f.run({source:reverse?nested:root,target:reverse?root:nested,variable_names:[name]});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.copied_names,[name]);
    const after=await f.read();
    const [from,to]=reverse?['target-port','source-port']:['source-port','target-port'];
    assert.deepEqual(after.values[from],before.values[from]);
    assert.deepEqual(after.values[to],[...before.values[to],before.values[from].find(row=>row.Name===name)]);
    assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
    assert.equal(after.wizard||after.dialog||after.inSubmodel,false);
  });
}

test('copy waits for the submodel and parent diagrams during navigation',async t=>{
  const f=await browserFixture(t,{submodels:'nested',staggeredNavigation:true});
  const root={node_id:'variables',port_guid:'variables-port'};
  const result=await f.run({source:root,target:{...root,submodel_path:['sub-target']},variable_names:['Added']});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Added']);
  const after=await f.read();
  assert.equal(after.inSubmodel||after.wizard||after.dialog,false);
  assert.equal(after.counters.done,1);
});

for (const [stage,detail,options] of [
  ['arrive','arrive_enter_owner',{stalledEntry:'graph'}],
  ['arrive','arrive_enter_owner',{stalledEntry:'owner'}],
  ['grid','grid_missing_edit',{stalledGrid:true,closeConfirmation:true,closeDelay:2300,closeBodyMask:true}],
]) {
  test(`deadline during ${stage}${options.stalledEntry?' at the '+options.stalledEntry:' with a body mask during Close'} discards owned UI and confirms no Paste from the root graph`,async t=>{
    const f=await browserFixture(t,{submodels:'nested',...options});
    const before=await f.read();
    const root={node_id:'variables',port_guid:'variables-port'};
    const result=await f.run({source:root,target:{...root,submodel_path:['sub-target']},variable_names:['Added']},12_000);
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.match(result.error.message,new RegExp(`stage=${stage} detail=${detail} reason=DEADLINE`));
    assert.deepEqual(await f.read(),before);
    await f.page.locator('[data-tid="MF;TF-1;ModelForm;cmpDiagram"]').waitFor();
  });
}

async function startDock(t,f,{cli=true,mode='headless',packagePath=null}={}) {
  const directory=await mkdtemp(join(tmpdir(),'studio-variables-copy-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const {metadata,loginomUrl}=workspace(mode,packagePath);
  const resources=packagePath?(await createBundledSkillFixture(t)).resources:undefined;
  const version=release.actionManifestUri.split('/').at(-2);
  const prepared=packagePath?{
    ...metadata.workspacePreparation.state,authenticated:true,target_verified:true,effect_possible:true,operation_id:'prepare',
    session_id:metadata.sessionId,
    target:JSON.parse(await readFile(new URL(`../../executor/catalog-releases/${version}/manifest.json`,import.meta.url),'utf8')).compatibility,
  }:null;
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const {code}=params.arguments;
    const value=prepared&&code.includes('async function prepareWorkspace')?prepared:await Function('return ('+code+')')()(f.page);
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  await browser.connect(serverTransport);
  t.after(()=>browser.close());
  Object.assign(metadata,{client:'test',clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),
    targetIdentity:{loginom_build:'7.4.2'}});
  Object.assign(metadata.workspacePreparation,{attempted:true,identity:JSON.stringify({
    intent:packagePath?'open_package':'new_draft',operation_id:'prepare',package_path:packagePath,workflow_ref:null,
  })});
  const bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
    closeSavedPackageOnShutdown:cli,loginomUrl,stateDir:directory,resources,
    actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
  {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'inputs')}),save:async()=>{}},
  {browserTransport});
  t.after(()=>bridge.close());
  const client=new Client({name:'studio-agent',version:'1'});
  t.after(()=>client.close());
  const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
  if (packagePath) {
    const reply=await client.callTool({name:'dock_prepare',arguments:{intent:'open_package',package_path:packagePath}});
    assert.equal(metadata.workspaceReady,true,reply.content[0]?.text.slice(0,800));
  }
  return {bridge,client,directory};
}

test('VARS-84 refuses the port deactivation prompt with a line break',async t=>{
  const f=await browserFixture(t,{deactivation:true,deactivationLineBreak:true});
  const before=await f.read();
  const result=await f.run();
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'VARIABLES_COPY_PORT_UNAVAILABLE');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(await f.read(),{...before,refusals:1});
});

test('refuses the masked deactivation prompt and CLI closes the saved package cleanly',async t=>{
  const packagePath='/fixtures/Variables.lgp';
  const f=await browserFixture(t,{deactivation:true,packagePath});
  const {bridge,client}=await startDock(t,f,{packagePath});
  const before=await f.read();
  const reply=await client.callTool({name:toolName,arguments:{...input,conflict_policy:'replace'}});
  const result=reply.structuredContent;
  assert.equal(result?.status,'NOT_APPLIED',JSON.stringify(reply));
  assert.equal(result.error.code,'VARIABLES_COPY_PORT_UNAVAILABLE');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),{...before,refusals:1});
  const shutdown=await bridge.close();
  assert.equal(shutdown.package_cleanup.status,'SUCCEEDED',JSON.stringify(shutdown));
  assert.equal(shutdown.package_cleanup.policy,'opened_saved_package');
  assert.equal(shutdown.package_cleanup.package_path,packagePath);
  assert.equal(shutdown.package_cleanup.package_closed,true);
  assert.equal(shutdown.package_cleanup.logged_out,true);
  assert.equal((await f.read()).counters.save+(await f.read()).counters.saveAs,0);
});

for (const [stage,options,refusals] of [
  ['configure',{deactivation:true},1],
  ['close',{closeConfirmation:true,closeBodyMask:true,closeMessageMask:'root'},0],
]) {
  test(`cleans up the owned masked dialog if the ${stage} click reply is lost`,async t=>{
    const f=await browserFixture(t,options);
    const before=await f.read();
    const evaluateHandle=f.page.evaluateHandle.bind(f.page);
    f.page.evaluateHandle=async(fn,arg)=>{
      const handle=await evaluateHandle(fn,arg);
      if (arg?.stage===stage) {
        const click=handle.click.bind(handle);
        handle.click=async options=>{
          await click(options);
          throw Error('Lost the reply after opening the prompt');
        };
      }
      return handle;
    };
    const result=await f.run({conflict_policy:'replace'});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.effect_possible,false);
    assert.deepEqual(await f.read(),{...before,refusals});
  });
}

test('emergency Close discards the masked wizard and reports only a safe failure tag',async t=>{
  const packagePath='/fixtures/Variables.lgp';
  const f=await browserFixture(t,{packagePath,loadingWizard:true,closeConfirmation:true});
  const {bridge,client}=await startDock(t,f,{packagePath});
  const rawError='AreaTag synthetic-west /fixtures/Variables.lgp';
  const evaluate=f.page.evaluate.bind(f.page);
  f.page.evaluate=async(fn,arg)=>{
    const value=await evaluate(fn,arg);
    if (arg?.stage==='opened' && value===null) throw Error(rawError);
    return value;
  };
  const before=await f.read();
  const {structuredContent:result}=await client.callTool({name:toolName,arguments:{...input,conflict_policy:'replace'}});
  assert.equal(result?.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.match(result.error.message,/stage=opened reason=STAGE_FAILED/);
  assert.doesNotMatch(JSON.stringify(result),/AreaTag|synthetic-west|Variables\.lgp/);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),before);
  const shutdown=await bridge.close();
  assert.equal(shutdown.package_cleanup.status,'SUCCEEDED',JSON.stringify(shutdown));
  assert.equal(shutdown.package_cleanup.package_closed,true);
  assert.equal(shutdown.package_cleanup.logged_out,true);
});

test('large replace fits the full MCP reply and retains every name in the local receipt',async t=>{
  const names=Array.from({length:128},(_,i)=>'V'+String(i).padStart(127,'0'));
  const f=await browserFixture(t,{portValues:{
    source:names.map(name=>[name,'new']),
    target:names.map(name=>[name,'old']),
  }});
  const {bridge,client,directory}=await startDock(t,f);
  const reply=await client.callTool({name:toolName,arguments:{...input,conflict_policy:'replace'}});
  assert.equal(reply.structuredContent?.status,'SUCCEEDED',reply.content[0]?.text.slice(0,800));
  const replyBytes=Buffer.byteLength(JSON.stringify(reply));
  assert.ok(replyBytes<=46000,`MCP reply is ${replyBytes} bytes`);
  t.diagnostic(`Full MCP reply: ${replyBytes} bytes`);
  assert.deepEqual(JSON.parse(reply.content[0].text),reply.structuredContent);
  const summary=reply.structuredContent.output;
  assert.equal(summary.truncated,true);
  assert.equal(summary.copied_count,128);
  assert.equal(summary.conflicting_count,128);
  assert.equal(summary.copy_applied,true);
  assert.equal(summary.package_saved,false);

  const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
  const receipt=journal.trimEnd().split('\n').map(line=>JSON.parse(line))
    .find(record=>record.phase==='studio_op_completed'&&record.operation_id==='copy').outcome;
  const full=receipt.trace.find(entry=>entry.event==='variables_copy_full_names');
  assert.deepEqual(full.copied_names,names);
  assert.deepEqual(full.conflicting_names,names);
  const inspection=await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'copy'}});
  assert.ok(Buffer.byteLength(JSON.stringify(inspection))<=46000);
  assert.equal(JSON.parse(inspection.content[0].text).output.state,'resolved');

  const after=await f.read();
  assert.deepEqual(after.values['target-port'].map(row=>[row.Name,row.DisplayValue]),names.map(name=>[name,'new']));
  assert.deepEqual(after.counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[['replace',true]]});
  const shutdown=await bridge.close();
  assert.equal(shutdown.package_cleanup.status,'SUCCEEDED',JSON.stringify(shutdown));
  assert.equal(shutdown.package_cleanup.logged_out,true);
  assert.equal(shutdown.browser_transport_closed,true);
  assert.equal((await f.read()).counters.save+(await f.read()).counters.saveAs,0);
});

test('Desktop does not advertise the clipboard tool, and a headed session refuses before opening a port',async t=>{
  const f=await browserFixture(t);
  const before=await f.read();
  const desktop=await startDock(t,f,{cli:false,mode:'headed'});
  assert.equal((await desktop.client.listTools()).tools.some(tool=>tool.name===toolName),false);
  await assert.rejects(desktop.client.callTool({name:toolName,arguments:input}),/Unknown Dock tool/);
  const cli=await startDock(t,f,{mode:'headed'});
  assert.equal((await cli.client.listTools()).tools.some(tool=>tool.name===toolName),true);
  assert.match((await cli.client.callTool({name:toolName,arguments:input})).content[0].text,/isolated headless CLI/);
  assert.deepEqual(f.grants,[]);
  assert.deepEqual(await f.read(),before);
});

test('after an unconfirmed Done, recovery waits for the target to unlock and CLI closes without saving',async t=>{
  const f=await browserFixture(t,{targetLockPollsAfterDone:2});
  const {bridge,client}=await startDock(t,f);
  const evaluateHandle=f.page.evaluateHandle.bind(f.page);
  f.page.evaluateHandle=async(fn,arg)=>{
    const handle=await evaluateHandle(fn,arg);
    if (arg?.stage==='done') {
      const click=handle.click.bind(handle);
      handle.click=async options=>{
        await click(options);
        throw Error('Lost the reply to the native Done click');
      };
    }
    return handle;
  };
  const initial=await client.callTool({name:toolName,arguments:{...input,conflict_policy:'replace'}});
  assert.equal(initial.structuredContent?.status,'AMBIGUOUS',JSON.stringify(initial));
  const pending=JSON.parse((await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'copy'}})).content[0].text).output;
  assert.equal(pending.state,'pending');
  assert.deepEqual(pending.recovery_options,['accept_observed_state']);
  const observed=JSON.parse((await client.callTool({name:'dock_workspace_observe',arguments:{}})).content[0].text);
  assert.equal(observed.status,'SUCCEEDED',JSON.stringify(observed));
  assert.equal(observed.output.operation.operation_id,'copy');
  const recovered=JSON.parse((await client.callTool({name:'dock_operation_recover',arguments:{
    operation_id:'copy',recovery_operation_id:'recover-copy',strategy:'accept_observed_state',observation_id:observed.output.observation_id,
  }})).content[0].text);
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.equal(recovered.output.copy_applied,true);
  assert.equal(recovered.output.package_saved,false);
  assert.deepEqual((await f.read()).counters,{copy:1,paste:1,done:1,save:0,saveAs:0,deactivate:0,dialogChoices:[['replace',true]]});
  assert.equal(bridge.hasUnsettledWork(),false);
  const shutdown=await bridge.close();
  assert.equal(shutdown.package_cleanup.status,'SUCCEEDED',JSON.stringify(shutdown));
  assert.equal(shutdown.package_cleanup.logged_out,true);
  assert.equal(shutdown.package_cleanup.unsaved_mutations_discarded,true);
  assert.equal(shutdown.browser_transport_closed,true);
  assert.equal(shutdown.clipboard_leases_retained,0);
  assert.equal((await f.read()).counters.save+(await f.read()).counters.saveAs,0);
});

test('copy between variable ports in sibling submodels returns to the original graph',async t=>{
  const f=await browserFixture(t,{submodels:true});
  const result=await f.run({
    source:{...source,submodel_path:['sub-source']},target:{...target,submodel_path:['sub-target']},
    variable_names:['Limit'],conflict_policy:'replace',
  });
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.copied_names,['Limit']);
  const after=await f.read();
  const limit=after.values['target-port'].find(row=>row.Name==='Limit');
  assert.equal(limit.DisplayValue,11);
  assert.equal(limit.DataType,4);
  assert.equal(after.inSubmodel||after.wizard||after.dialog,false);
});

test('a failed Paste closes the masked conflict and recovery checks the unchanged port',async t=>{
  const f=await browserFixture(t,{closeConfirmation:true,closeMessageMask:'root',multilineConflict:true});
  const {client}=await startDock(t,f);
  const before=await f.read();
  const evaluateHandle=f.page.evaluateHandle.bind(f.page);
  f.page.evaluateHandle=async(fn,arg)=>{
    const handle=await evaluateHandle(fn,arg);
    if (arg?.stage==='paste') {
      const click=handle.click.bind(handle);
      handle.click=async options=>{
        await click(options);
        await f.page.locator('.x-message-box').waitFor();
        throw Error('Lost the Paste reply before resolving the conflict');
      };
    }
    return handle;
  };
  const initial=await client.callTool({name:toolName,arguments:{...input,conflict_policy:'unique'}});
  assert.equal(initial.structuredContent?.status,'AMBIGUOUS',JSON.stringify(initial));
  assert.equal(initial.structuredContent.cleanup_complete,true);
  assert.match(initial.structuredContent.error.message,/stage=paste reason=STAGE_FAILED/);
  assert.equal(await f.page.evaluate(()=>navigator.clipboard.readText()),'');
  await f.page.evaluate(()=>navigator.clipboard.writeText('isolated-check'));
  const pending=JSON.parse((await client.callTool({name:'dock_operation_inspect',arguments:{operation_id:'copy'}})).content[0].text).output;
  assert.equal(pending.state,'pending');
  const interrupted=await f.read();
  assert.equal(interrupted.wizard||interrupted.dialog||interrupted.masked,false);
  const observed=JSON.parse((await client.callTool({name:'dock_workspace_observe',arguments:{}})).content[0].text);
  assert.equal(observed.status,'SUCCEEDED',JSON.stringify(observed));
  const recovered=JSON.parse((await client.callTool({name:'dock_operation_recover',arguments:{
    operation_id:'copy',recovery_operation_id:'recover-abort',strategy:'accept_observed_state',observation_id:observed.output.observation_id,
  }})).content[0].text);
  const after=await f.read();
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.equal(recovered.output.copy_applied,false);
  assert.equal(recovered.output.package_saved,false);
  assert.equal(await f.page.evaluate(()=>navigator.clipboard.readText()),'isolated-check');
  assert.deepEqual(after.values,before.values);
  assert.equal(after.wizard||after.dialog,false);
  assert.deepEqual(after.counters,{copy:1,paste:1,done:0,save:0,saveAs:0,deactivate:0,dialogChoices:[]});
});

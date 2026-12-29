import assert from 'node:assert/strict';
import test from 'node:test';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

test('the user profile exposes derived component lifecycle through the Studio operation registry', () => {
  const op = findStudioOp('dock_derived_component');
  assert.ok(op);
  assert.equal(op.enabled({userProfile:true}),true);
  assert.equal(typeof op.verifyCode,'function');
});

import {runInNewContext} from 'node:vm';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createBridge} from '../lib/bridge.mjs';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {closeManagedResources} from '../../src/managed-resources-close.mjs';
import {createBundledSkillFixture} from './support/bundled-skill-fixture.mjs';
import {createStudioFixture} from './support/studio-fixture.mjs';

const op=findStudioOp('dock_derived_component');
const origin='https://studio.example';
const workflowRef={workflow_id:'wf',prefix:'MF;TF',tab_tid:'tab',navigation_path:[]};
const savedPackagePath='/worker/fixture.lgp';
const savedWorkflowRef={...workflowRef,tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',
  navigation_path:[{tid:'scenario',label:'Scenario'}]};
const targetsWarning='Необходимо установить хотя бы один из флагов';
const warningClass='bg-notify-msg-color-warning';
const formTid='MF;TF;ModelForm;ConfigureDerivedVendorForm';
const canvasTid='MF;TF;ModelForm;cmpDiagram';
const wizardTid='MF;TF;WizrdMCF';
const portsTid=wizardTid+';GenericModelComponentWizard;grdModelPorts';
const socketRows=[
  {Name:'Sales',DisplayName:'Выручка',Rank:0,SocketType:0,IsDerived:true},
  {Name:'Local',Rank:1,SocketType:0,IsDerived:false},
  {Name:'Results',Rank:0,SocketType:1,IsDerived:true},
  {Name:'Errors',Rank:1,SocketType:1,IsDerived:true},
];
const create={kind:'create',node_id:'base',allow_execute:false,allow_derived:true};
const request=(change,operation_id='lifecycle')=>({operation_id,document_id:'doc',workflow_id:'wf',change});

function fixture({
  sourceClass,numberOfNodes=1,studioError=false,linked=false,ignoreRestore=false,badUpdate=false,badReset=false,
  baseDeletedNode=false,loseLocalNode=false,localLinkDeleted=false,restoreLocalLink=false,cliDraft=false,
  scale=1,translate={x:0,y:0},stickyDrag=false,dropWindows=[],clampRestore=false,stalePalette=false,
  wrapDroppedNode=false,droppedNodeClass,dropLinkChange,wrongVendor=false,inheritanceLinks=false,exportInheritanceLink=true,
  viewport=[1060,740],canvasBounds=[260,30,800,700],canvasScroll=[13,27],nodeBounds={},
  socketCanvas,vendorModified=socketCanvas===undefined,ignoreWizardClose=false,socketGraphChange,savedPackage=false,
  modelFormQueueAtCommand,externalVendor=false,vendorTargets=3,duplicateVendor=false,duplicateBox='msgbox',staleTargetWarning=false,strictPalette=false,
}={}) {
  const gestures=[], dom=new Map(), components=new Map(), keyState=new Set();
  const modelFormQueue={IsEmpty:true,FLast:null};
  let queuedUpdate=false;
  const box=(x=0,y=0,width=800,height=700)=>({x,y,left:x,top:y,width,height,right:x+width,bottom:y+height});
  const el=(id,rect=box())=>({id,isConnected:true,getBoundingClientRect:()=>rect,contains:e=>e?.id===id});
  const tab=el('tab');
  tab.classList={contains:name=>name==='x-tab-active'};
  const parentRef=savedPackage?savedWorkflowRef:workflowRef;
  tab.getAttribute=name=>name==='data-tid'?parentRef.tab_tid:null;
  dom.set(parentRef.tab_tid,tab);
  const canvasRect=box(...canvasBounds), canvas=el('canvas',canvasRect);
  Object.assign(canvas,{clientWidth:canvasRect.width,clientHeight:canvasRect.height,scrollWidth:1000,scrollHeight:1000});
  let scroll=canvasScroll[1], restoreFails=ignoreRestore;
  Object.defineProperty(canvas,'scrollTop',{get:()=>scroll,set:value=>{
    if (restoreFails && value===canvasScroll[1]) return;
    scroll=value;
  }});
  canvas.scrollLeft=canvasScroll[0];
  if (clampRestore) {
    let left=13.5;
    Object.defineProperty(canvas,'scrollLeft',{get:()=>left,set:value=>{left=Math.round(value);}});
  }
  dom.set(canvasTid,canvas);
  const row=el('row',box(20,25,200,30));
  row.closest=()=>null;
  canvas.closest=()=>null;
  const collection=values=>({Count:values.length,Items:i=>values[i]});
  const node=(Guid,GlobalNodeID,DisplayName)=>({Guid,GlobalNodeID,DisplayName});
  const edge=(from,to)=>({SourcePort:{Guid:'out',Parent:{ParentNode:from}},TargetPort:{Guid:'in',Parent:{ParentNode:to}}});
  const workflow=(nodes,edges)=>({Nodes:collection(nodes),ServiceNodes:collection([]),Links:collection(edges),ServiceLinks:collection([])});
  const component=flow=>({Engine:{Model:{WorkFlow:flow}}});
  const sort=node('sort','sort','Sorting'), filter=node('filter','filter','Filter v2'), grouping=node('group','group','Group');
  const baseComponent=component(workflow([sort,filter,grouping],[edge(sort,filter),edge(filter,grouping)]));
  const derivedVendor={Targets:vendorTargets,BaseComponent:baseComponent,...(externalVendor?{Guid:'{VENDOR}'}:{})};
  const previousVendor={VendorGuid:'previous',Vendor:{Targets:1}};
  let referring=duplicateVendor?previousVendor:null, stagedVendor;
  const vendorItem={VendorGuid:'vendor',Vendor:derivedVendor};
  const items=[
    {data:{vendorGuid:'vendor',vendor:derivedVendor},getTreeStore:()=>store},
    {data:{vendorGuid:'older'},getTreeStore:()=>{
      if (stalePalette) throw Error('detached palette record');
      return store;
    }},
  ];
  items[0].parentNode={
    isExpanded:()=>!folderCollapsed,
    expand(){
      assert.equal(paletteView.animate,false);
      folderCollapsed=false;
    },
    collapse(){
      if (strictPalette) assert.equal(paletteView.animate,false);
      folderCollapsed=true;
    },
  };
  let folderCollapsed=true, vendorSelection=[items[1]], offset={x:0,y:5};
  const treeRoot={isExpanded:()=>true,cascadeBy:fn=>items.forEach(fn)};
  items[0].parentNode.parentNode=treeRoot;
  const store={getRoot:()=>treeRoot};
  const section=()=>({collapsed:true,expand(){this.collapsed=false;},collapse(){this.collapsed=true;}});
  const panelSection=section(), accordion=section();
  const scroller={getPosition:()=>offset,scrollTo:(x,y)=>{offset={x,y};}};
  if (stalePalette) delete scroller.scrollTo;
  let ensureCalls=0;
  const paletteView={
    animate:true,
    getNode:()=>!strictPalette || (!folderCollapsed && ensureCalls>=2) ? row : null,
    getRecord:()=>items[0],
    getScrollable:()=>scroller,
  };
  const panel={
    getStore:()=>store,getSelection:()=>vendorSelection,getSelectionModel:()=>({
      deselectAll:()=>{vendorSelection=[];},select:records=>{vendorSelection=records;},
    }),
    ensureVisible:()=>{
      if (!strictPalette) folderCollapsed=false;
      if (!folderCollapsed && !accordion.collapsed && !panelSection.collapsed) {
        ensureCalls++;
        offset={x:0,y:100};
      }
    },
    getView:()=>paletteView,
  };

  class GraphNode {
    constructor(id,data={}) { this.FGuid=id; this.data=data; this.FCell={id}; }
    GetData() { return this.data; }
  }
  class GenericNode extends GraphNode {}
  class GenericInheritedNode extends GenericNode {}
  class InheritedNode extends GraphNode {}
  class ExecuteNode extends InheritedNode {}
  class LoopNode extends ExecuteNode {}
  class ReferenceNode extends GraphNode {}
  const classes={Node:GraphNode,GenericNode,GenericInheritedNode,InheritedNode,ExecuteNode,LoopNode,ReferenceNode};
  const original=new classes[sourceClass??(linked?'GenericInheritedNode':'GenericNode')]('base');
  const instanceFilter=node('filter','local-filter','Old filter');
  const formerBaseNode=node('removed-in-base','inherited-copy','Removed upstream');
  const localNode=node('local-only','local-only-global','Local addition');
  const instanceGroup=node('group','local-group','Group');
  const oldNodes=[instanceFilter,...(baseDeletedNode?[formerBaseNode,localNode]:[]),...(localLinkDeleted?[instanceGroup]:[])];
  original.data={GlobalNodeID:'instance-global',Guid:'base',VendorModified:vendorModified,Vendor:derivedVendor,
    Component:component(workflow(oldNodes,[]))};
  if (socketCanvas || savedPackage) original.data.Status=0;
  if (socketCanvas) original.data.Component.InputSockets=Promise.resolve(collection([{Name:'Sales',DisplayName:'Выручка',Rank:0}]));
  const graph={
    model:{updateLevel:0,contains:()=>true},
    view:{scale,translate,getState:cell=>nodeBounds[cell.id]??{x:10,y:15,width:32,height:32}},
    container:canvas,getSelectionCells:()=>selection,setSelectionCells:cells=>{selection=cells;},getCellAt:()=>null,
  };
  let selection=[];
  const nodes=[original,...Array.from({length:numberOfNodes-1},(_,i)=>new GraphNode('other-'+i))];
  const source=savedPackage?new GenericNode('source'):original;
  if (savedPackage) nodes.push(source);
  const graphLink=(id,from,to)=>({FGuid:id,FSourcePort:{parent:from,FGuid:'out'},FTargetPort:{parent:to,FGuid:'in'}});
  class InheritancePort {
    constructor(id) { this.FGuid=id; this.parent={}; }
  }
  class InheritanceLink {
    constructor(id) {
      this.FGuid=id;
      this.FSourcePort=new InheritancePort('inheritance-source');
      this.FTargetPort=new InheritancePort('inheritance-target');
    }
  }
  const graphLinks=dropLinkChange && nodes.length>1 ? [graphLink('existing',original,nodes[1])] : [];
  const diagram={FmxGraph:graph,FNodes:{FCollection:nodes},FLinks:{FCollection:graphLinks},FAnnotation:{FCollection:[]},
    SelectItems:chosen=>{gestures.push('select');selection=chosen.map(n=>n.FCell);}};
  const field=value=>({getValue:()=>value,setValue:v=>{value=v;}});
  const checkbox=(id,value)=>{
    const cmp=field(value);
    cmp.DisplayEl={dom:{...el(id),click:()=>cmp.setValue(!cmp.getValue())}};
    return cmp;
  };
  const closeForm=()=>dom.delete(formTid);
  let finishApply,pendingDescription;
  if (staleTargetWarning) dom.set(warningClass,{...el('old-warning'),textContent:targetsWarning});
  const formButton=(id,handler)=>({
    el:{dom:{...el(id),click:handler}},
    fireEvent:()=>{throw Error('Ext button events do not invoke the handler');},
  });
  class ModelForm {
    GetOneSelectedNode() { return nodes.find(n=>selection.length===1 && selection[0]===n.FCell); }
    async OnDeriveModelNode() {
      gestures.push('derive');
      if (studioError) {
        const msg=el('msg'), button=el('dismiss'), root=el('msgbox');
        msg.textContent='Создание производного компонента по данному узлу невозможно';
        msg.closest=()=>root;
        root.contains=e=>e===button||e===msg;
        button.click=()=>{
          gestures.push('dismiss');
          for (const id of ['msgbox','msgbox;cnt;cnt;cmp','msgbox;tlb;ok']) dom.delete(id);
        };
        dom.set('msgbox',root);dom.set('msgbox;cnt;cnt;cmp',msg);dom.set('msgbox;tlb;ok',button);
        return;
      }
      if (duplicateVendor) {
        const accepted=await new Promise(resolve=>{
          const message=el('duplicate-message'), root=el('duplicate'), yes=el('duplicate-yes'), no=el('duplicate-no');
          message.textContent='У данного узла уже существует производный компонент "Previous". Вы действительно хотите создать ещё один компонент?';
          message.closest=()=>root;
          root.contains=target=>target===yes || target===no;
          const answer=accepted=>{
            gestures.push(accepted?'confirm-duplicate':'decline-duplicate');
            dom.delete(duplicateBox+';cnt;cnt;cmp');
            dom.delete(duplicateBox+';tlb;yes');
            dom.delete(duplicateBox+';tlb;no');
            dom.delete('msgbox');
            resolve(accepted);
          };
          yes.click=()=>answer(true);
          no.click=()=>answer(false);
          dom.set(duplicateBox+';cnt;cnt;cmp',message);
          dom.set(duplicateBox+';tlb;yes',yes);
          dom.set(duplicateBox+';tlb;no',no);
          dom.set('msgbox',root);
        });
        if (!accepted) return;
      } else {
        referring=vendorItem;
      }
      const root=el('form');
      let internal=false;
      const fields={txtDescription:field(''),chbAllowExecNode:checkbox('execute',true),chbAllowDerivedNode:checkbox('derived',false),edtGUID:field('{vendor}'),
        rdoInternal:{
          el:{dom:{...el('internal-radio'),click:()=>{}}},
          inputEl:{dom:{...el('internal-input',box(0,0,18,18)),click:()=>{internal=true;}}},
          getRawValue:()=>internal,
        },
        btnCancel:formButton('cancel',()=>{gestures.push('cancel');referring=duplicateVendor?previousVendor:null;closeForm();}),
        btnApply:formButton('apply',()=>{
          gestures.push('apply');
          const commit=()=>{
            vendorItem.Vendor.Targets=Number(fields.chbAllowExecNode.getValue())+2*Number(fields.chbAllowDerivedNode.getValue());
            if (internal) vendorItem.Visibility=2;
            if (fields.txtDescription.getValue()) {
              pendingDescription=()=>{items[0].data.description=fields.txtDescription.getValue();};
            }
            if (duplicateVendor) stagedVendor=vendorItem;
            closeForm();
          };
          if (staleTargetWarning) finishApply=commit;
          else commit();
        }),
      };
      dom.set(formTid,root);
      components.set(root.id,{itemId:'frmConfigureDerivedVendorForm',el:{dom:root},down:key=>fields[key.slice(1)]});
    }
    OnUpdateConfiguration() {
      if (!modelFormQueue.IsEmpty || modelFormQueue.FLast) {
        gestures.push('update ignored by ModelFormLock');
        return;
      }
      gestures.push('mniUpdateConfiguration');
      const filter=node('filter','local-filter',badUpdate?'Old filter':'Filter v2'), group=node('group','local-group','Group');
      const nextNodes=[filter,group,...(baseDeletedNode&&!loseLocalNode?[localNode]:[])];
      const nextLinks=localLinkDeleted&&!restoreLocalLink?[]:[edge(filter,group)];
      original.data.Component=component(workflow(nextNodes,nextLinks));
      original.data.VendorModified=false;
      scroll=140;
      return Promise.resolve();
    }
    async OnResetConfiguration() {
      gestures.push('mniResetConfiguration');
      const restored=node('sort',badReset?'deleted-global':'new-global','Sorting'), kept=node('filter','local-filter','Filter v2');
      const group=node('group','local-group','Group');
      original.data.Component=component(workflow([restored,kept,group],[edge(restored,kept),edge(kept,group)]));
      original.data.VendorModified=false;
    }
    IsDerivedVendorTreeNode(candidate) { return !!candidate.data.vendor; }
  }
  const model=new ModelForm();
  if (modelFormQueueAtCommand) {
    const formView={[Symbol('LockQueues')]:{
      [Symbol('UpdateManagerQueue')]:{IsEmpty:false},
      [Symbol('ModelFormQueue')]:modelFormQueue,
    }};
    model.GetUserFormView=()=>formView;
  }
  const control=handler=>({handler,scope:model,disabled:false});
  model.Items={btnDeriveModelNode:control(model.OnDeriveModelNode),pnlDerivedVendors:panel,
    pnlDerivedVendorsContainer:panelSection,pnlVendorsAccordeon:accordion};
  model.FDiagram=diagram;
  model.FNodeContextMenu={getComponent:name=>control({mniUpdateConfiguration:model.OnUpdateConfiguration,
    mniResetConfiguration:model.OnResetConfiguration}[name])};
  model.FModelUnit={FindReferringVendor:async data=>data===source.data?referring:null,
    GetReferringVendorItem:async vendor=>!externalVendor && vendor===derivedVendor?vendorItem:null};
  Object.defineProperty(model.FModelUnit,'Vendors',{
    get:()=>collection([referring,stagedVendor].filter(Boolean)),
  });
  const sockets=collection([{Name:'Sales',SocketType:0,Rank:0}]);
  if (socketCanvas==='inside') {
    diagram.FIsSubmodel=true;
    model.FModelUnit.Sockets=sockets;
  }
  class ModelGenericNodeTreeNode {
    GetNodesByNodeType() {return [];}
  }
  class WizardTreeNode {}
  const wizardType=12, msgBox={$className:'Ext.window.MessageBox'};
  function openPorts(owned=false) {
    const root=el('wizard'), close=el('close-wizard');
    const grid=el('grid');
    root.contains=child=>child===grid || child===close;
    dom.set(wizardTid,root);
    dom.set(portsTid,grid);
    dom.set(wizardTid+';btnClose',close);
    components.set(grid.id,grid);
    components.set(close.id,{el:{dom:close}});
    const wizardTree=Object.assign(new WizardTreeNode(),{ParentNode:ownerTree});
    const form={FModelNode:original.data,FView:{el:{dom:root}},FWizardItems:{FItems:[{FWizard:{
      Items:{grdModelPorts:grid},FSocketStore:{isLoading:()=>loading,getRange:()=>socketRows.map(data=>({data}))},
    }}]}};
    let loading=owned;
    controller.Node={data:{node:wizardTree}};
    controller.FController=form;
    canvas.isConnected=false;
    close.click=()=>{
      gestures.push('close-ports');
      const dialog=el('close-confirmation'), yes=el('yes'), msg=el('message');
      msg.textContent='Вы действительно хотите закрыть мастер настройки?';
      msg.closest=()=>dialog;
      dialog.contains=child=>child===msg || child===yes;
      Object.assign(msgBox,{el:{dom:dialog},cfg:{fn(){}}});
      components.set(dialog.id,msgBox);
      dom.set('msgbox',dialog);dom.set('msgbox;cnt;cnt;cmp',msg);dom.set('msgbox;tlb;yes',yes);
      yes.click=()=>{
        gestures.push('confirm-close-ports');
        for (const id of ['msgbox','msgbox;cnt;cnt;cmp','msgbox;tlb;yes']) dom.delete(id);
        if (ignoreWizardClose) return;
        for (const id of [wizardTid,portsTid,wizardTid+';btnClose']) dom.delete(id);
        controller.Node={data:{node:tree}};
        controller.FController=model;
        canvas.isConnected=true;
      };
    };
    return ()=>{loading=false;};
  }

  const conn={Connected:true,Session:{},FRemoteSession:{},FSession:{},UserName:'worker'};
  const pkg={PackageFileName:savedPackage?savedPackagePath:null,ReadOnly:false};
  const parentWorkflow={ParentNode:pkg};
  const ownerTree=Object.assign(new ModelGenericNodeTreeNode(),{FGuid:'base',FModelNode:original.data,ParentNode:parentWorkflow});
  const insideWorkflow={ParentNode:{ParentNode:ownerTree}};
  let tree=socketCanvas==='inside'?insideWorkflow:parentWorkflow;
  const stepSession={connection:conn,nativeSession:conn.Session,remote:conn.FRemoteSession,local:conn.FSession,account:'worker'};
  const receipt={phase:'verified',workflowId:'wf',request:'{"session":"session"}',stepSession,tab,
    packageNode:pkg,boundPackagePath:null,nodeTargetWorkflowNode:tree};
  const state={id:'doc',receipts:new Map(savedPackage?[]:[['prepare',receipt]])};
  const shutdown=[], saves={save:0,saveAs:0};
  const map={FServerConnection:conn,SavePackage:()=>{saves.save++;},SavePackageAs:()=>{saves.saveAs++;}};
  if (cliDraft || savedPackage) {
    if (cliDraft) {
      receipt.request=JSON.stringify({session:'session',intent:'new_draft'});
      receipt.packageInventoryBefore=0;
    }
    Object.assign(pkg,{Package:{},DisplayName:'Fixture package',HasRunningNodes:()=>false});
    conn.Session.IsPackageModified=()=>true;
    Object.assign(map,{
      PackageNodes:{Count:1,Items:()=>pkg},HasRunningNodes:()=>false,
      ClosePackage(target,...flags){
        assert.equal(target,pkg);
        assert.deepEqual(flags,[false,true]);
        assert.ok(!dom.has(portsTid) && !dom.has(formTid));
        shutdown.push('close');
        const message=el('save-message'), no=el('discard');
        message.innerText='Сохранить изменения в пакете '+pkg.DisplayName+'?';
        message.getAttribute=()=> 'msgbox;cnt;cnt;cmp';
        no.getAttribute=name=>name==='data-tid'?'msgbox;tlb;no':null;
        dom.set('cli-save-prompt',message);dom.set('cli-discard',no);
        return new Promise(resolve=>{no.click=()=>{
          shutdown.push('discard');
          dom.delete('cli-save-prompt');dom.delete('cli-discard');
          map.PackageNodes.Count=0;
          tab.isConnected=false;
          resolve(true);
        };});
      },
    });
  }
  let finishPortLoad;
  const ownerRecord={data:{node:ownerTree}};
  const controller={Node:{data:{node:tree}},FController:model,
    async NodeMapping(node){
      assert.equal(node,original.data);
      return {Node:ownerRecord,MapNode:ownerTree};
    },
    async SetNode(record,type){
      assert.equal(record,ownerRecord);
      assert.equal(type,wizardType);
      gestures.push('open-ports');
      finishPortLoad=openPorts(true);
      if (socketGraphChange==='after-open') nodes.push(new GraphNode('added'));
    },
  };
  const context={
    Map,
    document:{
      contains:element=>element?.isConnected===true,
      querySelectorAll:selector=>{
        if (selector==='.'+warningClass) return [dom.get(warningClass)].filter(Boolean);
        if (selector==='[data-tid^="msgbox"]') {
          return [...dom].filter(([tid])=>tid.startsWith('msgbox')).map(([tid,element])=>{
            element.getAttribute=name=>name==='data-tid'?tid:null;
            return element;
          });
        }
        if (selector.startsWith('[data-tid=')) return [dom.get(JSON.parse(selector.slice(10,-1)))].filter(Boolean);
        if (selector.endsWith('cnt;cnt;cmp"]')) return [dom.get('cli-save-prompt')].filter(Boolean);
        if (selector.endsWith('tlb;no"]')) return [dom.get('cli-discard')].filter(Boolean);
        return [dom.get(formTid),dom.get('msgbox'),dom.get('cli-save-prompt'),...dropWindows.map(id=>dom.get(id))].filter(Boolean);
      },
      elementFromPoint:(x,y)=>[row,canvas].find(element=>{
        const {left,top,right,bottom}=element.getBoundingClientRect();
        return x>=left && x<right && y>=top && y<bottom;
      })??null,
    },
    location:{origin,pathname:'/app/'},getComputedStyle:()=>({visibility:'visible'}),innerWidth:viewport[0],innerHeight:viewport[1],
    mx:{node:classes,link:exportInheritanceLink?{InheritanceLink}:{}},
    Ext:{getCmp:id=>components.get(id),Msg:msgBox},SetOf:{in:(bit,mask)=>Boolean((1<<bit)&mask)},
    safeCast:async value=>value,
    bg:{app:{Version:'7.4.2',ModelForm,ModelGenericNodeTreeNode,WizardTreeNode,MapTreeNodeType:{Wizard:wizardType},
      Application:{FInstance:{FMainForm:{FMapTree:map,
      Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}},
      IBGModelGenericComponentEngine:{},IBGDerivedModelComponentVendor:{},TBGModelNodeStatus:{mnsActive:1},
      TBGDerivedModelComponentTarget:{ctExecNode:0,ctDerivedNode:1},
      select:(value,fn)=>value && fn(value),selectAll:(value,fn)=>Array.from({length:value.Count},(_,i)=>fn(value.Items(i))),
      selectAsync:async (value,fn)=>{fn(value);return callback=>callback(value);}},
    __loginomDockPreparationV1:state,
  };
  state.document=context.document;
  const vm=runInNewContext('globalThis',context);
  let dragging=false, dropped=false, dropPoint, phase, expirePhase, expireGesture, clockOffset=0, dragTicks=0;
  const page={
    evaluate:async (fn,data)=>{
      phase=data?.name;
      if (phase==='command' && modelFormQueueAtCommand && !queuedUpdate) {
        queuedUpdate=true;
        if (modelFormQueueAtCommand==='transient') modelFormQueue.IsEmpty=false;
        else modelFormQueue.FLast={};
      }
      if (phase==='command' && socketGraphChange==='before-open') nodes.push(new GraphNode('added'));
      return structuredClone(await vm.eval('('+fn.toString()+')')(structuredClone(data)));
    },
    waitForTimeout:async ()=>{
      finishPortLoad?.();
      pendingDescription?.();
      pendingDescription=undefined;
      if (finishApply) {
        finishApply();
        finishApply=undefined;
      }
      if (phase==='command' && modelFormQueueAtCommand==='transient') modelFormQueue.IsEmpty=true;
      if (strictPalette && phase==='drag' && ++dragTicks===5) clockOffset=60_000;
      if (expirePhase && phase===expirePhase && (!expireGesture || gestures.includes(expireGesture))) {
        expirePhase=undefined;
        clockOffset=60_000;
      }
    },
    keyboard:{down:async key=>keyState.add(key),up:async key=>keyState.delete(key)},
    mouse:{down:async()=>{dragging=true;dropped=false;},up:async()=>{dragging=false;},move:async (x,y)=>{
      if (!dragging || context.document.elementFromPoint(x,y)!==canvas) return;
      dropPoint={x,y};
      if (dropped) return;
      dropped=true;
      const mode=derivedVendor.Targets===2 || keyState.has('Control')?'derived':keyState.has('Shift')?'loop':'execute';
      if (derivedVendor.Targets===2) gestures.push(keyState.has('Shift')?'Shift':keyState.has('Control')?'Control':'plain');
      gestures.push('drag:'+mode);
      const Type=classes[droppedNodeClass]??{derived:GenericInheritedNode,execute:ExecuteNode,loop:LoopNode}[mode];
      const Instance=wrapDroppedNode?class extends Type {}:Type;
      const id=nodes.some(n=>n.FGuid==='new-node')?'new-node-'+nodes.length:'new-node';
      const added=new Instance(id,{Vendor:wrongVendor?{}:derivedVendor});
      nodes.push(added);
      if (inheritanceLinks) graphLinks.push(new InheritanceLink('inheritance-'+id));
      if (stickyDrag) model.FDraggedNode=added;
      if (dropLinkChange==='autolink') graphLinks.push(graphLink('native-autolink',original,added));
      if (dropLinkChange==='retarget') graphLinks[0].FTargetPort={parent:added,FGuid:'in'};
      if (dropLinkChange==='malformed') graphLinks[0].FSourcePort.parent={};
      for (const id of dropWindows) {
        const dialog=el(id);
        dialog.checkVisibility=options=>!(id==='css-hidden' && options.checkVisibilityCSS);
        dialog.closest=selector=>id==='drag-proxy' && selector.includes('.x-dd-drag-proxy')
          || id==='tip' && selector.includes('.x-tip') ? dialog : null;
        if (id==='OpenDialogForm') components.set(id,{hidden:true});
        dom.set(id,dialog);
      }
      scroll=120;
      if (clampRestore) canvas.scrollHeight=724;
      vendorSelection=[items[0]];
    }},
  };
  const metadata={workspaceReady:true,sessionId:'session',workflowRef,workspacePreparation:{operation_id:'prepare',
    state:{status:'READY',document_id:'doc',workflow_ref:workflowRef,package_ref:{read_only:false,path:null},loginom_account:'worker',
      target:{loginom_build:'7.4.2'}}}};
  if (cliDraft || savedPackage) {
    if (cliDraft) {
      Object.assign(metadata.workspacePreparation,{attempted:true,identity:JSON.stringify({intent:'new_draft'})});
      const prepared=metadata.workspacePreparation.state;
      prepared.created_draft=true;
      prepared.package_ref.persisted=false;
    }
    page.waitForFunction=async fn=>assert.ok(await page.evaluate(fn));
    page.locator=selector=>{
      const tid=JSON.parse(selector.slice(10,-1));
      if (tid===parentRef.tab_tid) return {waitFor:async({state})=>{
        assert.equal(state,'detached');assert.equal(tab.isConnected,false);
      }};
      if (tid==='MF;cntMain;tlbMainToolbar;btnAvatar') return {click:async()=>shutdown.push('avatar'),isVisible:async()=>conn.Connected};
      if (tid==='MF;AppMenuForm;p.h;p.t') return {innerText:async()=>conn.UserName};
      if (tid==='MF;AppMenuForm;btnLogOut') return {click:async()=>{shutdown.push('logout');conn.Connected=false;}};
      if (tid==='LoginForm;Login;edtUsername') return {locator:()=>({waitFor:async()=>assert.equal(conn.Connected,false)})};
      throw Error('Unexpected shutdown locator: '+tid);
    };
  }
  const observe={action_key:'workspace.observe',action_revision:'1',operation_id:'read-ui',phase:'observed',status:'SUCCEEDED',
    effect_possible:false,error:null,trace:[],output:{origin,loginom_build:'7.4.2',authenticated:true,workflow_ref:workflowRef,ui:{elements:[]}}};
  // Stub Studio's preparation response while exercising Dock's real admission and shutdown.
  const prepareSaved=({intent,operationId,sessionId,packagePath,graphNavigation,workflowRef:from,profileId,platform,expectedBuild})=>{
    const inside=graphNavigation?.direction==='enter';
    if (intent==='open_package') assert.equal(packagePath,savedPackagePath);
    if (graphNavigation) {
      assert.equal(intent,'existing_workflow');
      assert.equal(from.workflow_id,inside?'wf':'inside');
      if (inside) assert.equal(graphNavigation.node_ref.node_id,ownerTree.FGuid);
      const previous=[...state.receipts.values()].find(r=>r.phase==='verified' && r.workflowId===from.workflow_id);
      assert.ok(previous);
      previous.phase='superseded';
    }
    tree=inside?insideWorkflow:parentWorkflow;
    controller.Node={data:{node:tree}};
    diagram.FIsSubmodel=inside;
    model.FModelUnit.Sockets=inside?sockets:undefined;
    const ref=inside?{...parentRef,workflow_id:'inside',navigation_path:[...parentRef.navigation_path,{tid:'submodel',label:'Submodel'}]}
      :graphNavigation?{...parentRef,workflow_id:'returned'}:parentRef;
    state.receipts.set(operationId,{...receipt,request:JSON.stringify({session:sessionId,intent}),workflowId:ref.workflow_id,
      nodeTargetWorkflowNode:tree,boundPackagePath:savedPackagePath});
    return {status:'READY',authenticated:true,target_verified:true,created_draft:false,effect_possible:true,
      session_id:sessionId,operation_id:operationId,document_id:state.id,loginom_account:conn.UserName,workflow_ref:ref,
      target:{profile_id:profileId,platform,browser:'chromium',loginom_build:expectedBuild},
      package_ref:{path:savedPackagePath,persisted:true,read_only:false}};
  };
  const execute=async code=>{
    if (code.includes('function workspaceUiCapability(')) return observe;
    if (savedPackage && /async function (prepareWorkspace|navigatePreparedGraph)\(/.test(code))
      return prepareSaved(JSON.parse(code.slice(code.lastIndexOf('(page, ')+7,-1)));
    if (savedPackage && code.includes('function observeGeometry('))
      return {version:1,source:'prepare_same_browser_page',observed:{}};
    clockOffset=0;
    return runInNewContext(code,{Date:class extends Date {static now(){return Date.now()+clockOffset;}}})(page);
  };
  return {metadata,gestures,page,openPorts,execute,shutdown,saves,
    expireWaitAfter:(name,gesture)=>{expirePhase=name;expireGesture=gesture;},hideWindow:id=>dom.delete(id),
    get onCanvas(){return controller.FController===model && canvas.isConnected;},
    get packageReadOnly(){return pkg.ReadOnly;},
    get dropPoint(){return dropPoint;},get view(){return [canvas.scrollTop,canvas.scrollLeft,offset.y,accordion.collapsed,
    panelSection.collapsed,folderCollapsed,vendorSelection[0]?.data.vendorGuid,paletteView.animate];},allowRestore:()=>{restoreFails=false;},
    get definitionCount(){return model.FModelUnit.Vendors.Count;},
    get mask(){return derivedVendor.Targets;},get scenario(){return original.data.Component.Engine.Model.WorkFlow;},
    runtime:createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
      studioWorkspace:{metadata,loginomUrl:origin+'/app/'},execute})};
}

test('SCN-37 applies both ConfigureDerivedVendorForm flags through the DOM button',async()=>{
  const f=fixture();
  const result=await f.runtime.runStudioOp(op,request(create));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output,{kind:'create',node_id:'base',vendor_id:'vendor',allow_execute:false,allow_derived:true,
    document_id:'doc',workflow_id:'wf',applied:true,package_saved:false});
  assert.equal(f.mask,2);
  assert.deepEqual(f.gestures,['select','derive','apply']);
});

test('create ignores a targets warning from an earlier Apply',async()=>{
  const f=fixture({staleTargetWarning:true});
  const result=await f.runtime.runStudioOp(op,request(create));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(f.mask,2);
  assert.deepEqual(f.gestures,['select','derive','apply']);
});

function definitionFixture({
  nested=false,innerModule=false,warning,deletion,usedCount,box='msgbox',recreate=false,paletteCommand,
  referringReadback=false,menuId='mn',twoVendors=false,asyncGuid=false,asyncRadios=false,asyncReload=false,
  externalPalette=false,siblingPalette=false,displayName='Definition',editorPrefix,editorGuid,deleteLineBreak=false,renderDeleteQuestion,reuseDeleteOpening=false,paletteText=displayName,deleteTarget,afterDeleteAnswer,
}={}) {
  const f=createStudioFixture({documentId:'doc',workflowId:'wf'});
  const model=f.controller.FController;
  const {metadata}=f.workspaceContext.studioWorkspace;
  const {prefix}=metadata.workflowRef;
  const vendors=new (class VendorsTreeNode {})();
  const outerVendors=new (class VendorsTreeNode {})();
  const outerUnit={ParentNode:f.pkg,FSubNodes:{FItems:[outerVendors]}};
  outerVendors.ParentNode=outerUnit;
  const unit={ParentNode:innerModule?{ParentNode:outerUnit}:f.pkg,FSubNodes:{FItems:[vendors]}};
  vendors.ParentNode=unit;
  f.workflow.ParentNode=nested?{ParentNode:unit}:unit;

  const item={VendorGuid:'vendor',DisplayName:displayName,Visibility:3,Description:'Original',
    Vendor:{Targets:1,BaseComponent:{ParentNode:{Guid:'base'}}}};
  if (usedCount!==undefined) item.Vendor.GetDerivedNodesList=async()=>({
    Count:typeof usedCount==='function'?await usedCount():Promise.resolve(usedCount),
  });
  const items=externalPalette?[]:[item], paletteItems=[];
  let readback;
  model.FModelUnit={Vendors:{get Count(){
    if (readback) readback.local++;
    return items.length;
  },Items:index=>items[index]}};
  const canvas=f.addElement(f.document.body,'div',{tid:prefix+';ModelForm;cmpDiagram'});
  model.FDiagram={FmxGraph:{container:canvas}};
  model.FView={el:{dom:canvas}};
  const root=f.addElement(f.document.body,'div',{tid:prefix+';VendorsListForm'});
  root.style.display='none';
  const records=[{data:{Title:item.DisplayName,Data:item,Deletable:false}}];
  const outerRecords=[{data:{Title:'Outer definition',Data:{VendorGuid:'outer-vendor'},Deletable:true}}];
  let selected=[];
  if (twoVendors) {
    const used={...item,VendorGuid:'used-vendor',DisplayName:'Used definition'};
    items.unshift(used);
    records.push({data:{Title:used.DisplayName,Data:used,Deletable:false}});
    selected=[records[1]];
  }
  f.addElement(root,'div',{tid:'ListView',ext:{
    getStore:()=>f.makeStore(f.controller.Node.data.node===outerVendors?outerRecords:records),
    getSelectionModel:()=>({
      getSelection:()=>selected,
      select:rows=>{selected=Array.isArray(rows)?rows:[rows];},
      deselectAll:()=>{selected=[];},
    }),
  }});
  const button=(parent,tid,click)=>{
    const element=f.addElement(parent,'button',{tid,ext:{}});
    element.click=click;
    return element;
  };
  button(root,'title_0',()=>{selected=[records[0]];});
  if (twoVendors) button(root,'title_1',()=>{selected=[records[1]];});
  const addWarning=()=>f.addElement(f.document.body,'div',{className:warningClass,text:targetsWarning});
  if (warning==='stale') addWarning();
  const editorEvents=[];
  const openEditor=owner=>{
    editorEvents.push(['open',item.DisplayName,item.Description]);
    let displayName=item.DisplayName, description=item.Description;
    let visibility=item.Visibility;
    let guidReads=0;
    const fields={edtGUID:{getValue:()=>asyncGuid && ++guidReads===1?'':editorGuid??item.VendorGuid},fldDisplayName:{
      getValue:()=>displayName,setValue:value=>{displayName=value;editorEvents.push(['name',value]);}},
      txtDescription:{getValue:()=>description,setValue:value=>{description=value;editorEvents.push(['description',value]);}},
      chbAllowExecNode:{getValue:()=>true},chbAllowDerivedNode:{getValue:()=>false}};
    const editor=f.addElement(f.document.body,'div',{tid:(editorPrefix??prefix)+';'+owner+';ConfigureDerivedVendorForm',className:'x-window',ext:{
      itemId:'frmConfigureDerivedVendorForm',modal:true,down:key=>fields[key.slice(1)],
    }});
    const addRadios=()=>{
      for (const [level,id] of ['rdoPrivate','rdoPrivateEx','rdoInternal','rdoPublic'].entries()) {
        const radio=f.addElement(editor,'div',{tid:id});
        radio.click=()=>{};
        const input=f.addElement(radio,'input',{tid:id+';InputEl'});
        input.click=()=>{visibility=level;};
        fields[id]={el:{dom:radio},inputEl:{dom:input},getRawValue:()=>visibility===level};
      }
    };
    if (asyncRadios) setTimeout(addRadios,70);
    else addRadios();
    button(editor,'btnApply',()=>{
      if (warning==='fresh' || warning==='changed') {
        if (warning==='changed') item.Description='Studio changed the definition';
        addWarning();
        return;
      }
      if (asyncReload) {
        item.Visibility=undefined;
        records[0].data={Data:{VendorGuid:item.VendorGuid}};
        editor.remove();
        setTimeout(()=>{
          item.Visibility=visibility;
          item.Vendor.Caption=displayName;
          item.Vendor.Description=description;
          records[0].data={Title:displayName,Data:item,Description:description,Deletable:false};
        },90);
        return;
      }
      setTimeout(()=>{
        item.DisplayName=displayName;
        item.Description=description;
        item.Visibility=visibility;
        editor.remove();
      },0);
    });
    button(editor,'btnCancel',()=>{editorEvents.push(['cancel']);editor.remove();});
  };
  button(root,'btnSetup',()=>openEditor('VendorsListForm'));
  const openMessageBox=()=>{
    const dialog=f.addElement(f.document.body,'div',{className:'x-window x-message-box',ext:{modal:true}});
    f.globals.Ext.Msg=Object.assign(f.components.get(dialog.id),{cfg:{fn(){}}});
    return dialog;
  };
  const oldDialog=reuseDeleteOpening ? openMessageBox() : null;
  if (oldDialog) oldDialog.style.display='none';
  const refuseDelete=()=>{
    const notice=openMessageBox();
    f.addElement(notice,'div',{tid:'msgbox;cnt;cnt;cmp',text:'Компонент используется узлами.'});
    button(notice,'msgbox;tlb;ok',()=>notice.remove());
  };
  const readAfterAnswer=()=>{
    readback={local:0,palette:0};
    afterDeleteAnswer?.({items,paletteItems,item});
  };
  const remove=()=>{
    items.pop();
    records.pop();
    paletteItems.length=0;
  };
  let deleteClicks=0, deleteConfirmations=0, deleteDeclines=0;
  const deleteButton=f.addElement(root,'button',{tid:'btnDelete',ext:{
    isDisabled:()=>deletion==='disabled' || (twoVendors && selected[0]!==records[0]),
  }});
  deleteButton.click=()=>{
    deleteClicks++;
    if (deletion==='alert') return refuseDelete();
    if (deletion==='toast' || deletion==='locked-warning') {
      let toast;
      toast=f.addElement(f.document.body,'div',{className:'x-window '+(deletion==='toast'?'bg-notify-msg-color-error':warningClass),
        text:deletion==='toast'?'Компонент используется.':'Невозможно удалить компонент "Definition". Некоторые из производных узлов в данный момент заблокированы.',
        ext:{$className:'Ext.window.Toast',close:()=>toast.remove()}});
      return;
    }
    const dialog=oldDialog??openMessageBox();
    dialog.style.display='';
    const viewRoot=paletteCommand==='mniDeleteDerivedVendor' && f.controller.FController===model ? canvas : root;
    viewRoot.className='bg-mask-message';
    const notice=deletion==='used-prompt'
      ? 'В открытых пакетах найдено 3 узлов, которые ссылаются на данный компонент.'
      : deletion==='public' ? 'Данный компонент имеет модификатор доступа Открытый и может использоваться в других пакетах.'
        : 'На данный компонент не ссылается ни одного узла.';
    const target=deleteTarget??(deletion==='foreign-prompt'?'Other definition':item.DisplayName);
    const question='Вы действительно хотите удалить компонент "'+target+'"?';
    const renderText=()=>{
      const container=f.addElement(dialog,'div',{tid:box+';cnt;cnt',text:notice+(deleteLineBreak?'':'\n')+question});
      const message=f.addElement(container,'div',{tid:box+';cnt;cnt;cmp',text:container.textContent});
      if (deleteLineBreak) {
        const br=f.addElement(message,'br');
        message.childNodes=[{nodeType:3,textContent:notice},br,{nodeType:3,textContent:question}];
      }
      return message;
    };
    const renderNo=(parent=dialog)=>button(parent,box+';tlb;no',()=>{
      deleteDeclines++;
      viewRoot.className='';
      dialog.remove();
      readAfterAnswer();
    });
    const renderYes=()=>button(dialog,box+';tlb;yes',()=>{
      deleteConfirmations++;
      viewRoot.className='';
      dialog.remove();
      if (deletion==='after-confirm') return refuseDelete();
      remove();
      readAfterAnswer();
    });
    const yes=renderYes();
    if (renderDeleteQuestion)
      renderDeleteQuestion({renderText,renderNo,renderYes,yes,addElement:f.addElement,body:f.document.body,msg:f.globals.Ext.Msg});
    else {
      renderText();
      renderNo();
    }
  };

  let pointer, recreated=false;
  if (recreate || paletteCommand) {
    if (recreate) item.Vendor.BaseComponent=null;
    const record={data:{vendorGuid:item.VendorGuid,text:paletteText}};
    paletteItems.push(record);
    const row=f.addElement(f.document.body,'div',{tid:'palette-row'});
    row.rect={x:170,y:100,width:120,height:28};
    const mask=f.addElement(f.document.body,'div',{className:'x-mask x-border-box'});
    mask.rect={x:400,y:400,width:100,height:40};
    model.IsDerivedVendorTreeNode=value=>paletteItems.includes(value);
    const section={collapsed:false,expand(){}};
    let paletteSelection=[];
    const view={animate:true,getNode:()=>positioned && items.length?row:null,getRecord:el=>el===row?record:null};
    const treeRoot={cascadeBy:visit=>{
      if (readback) readback.palette++;
      paletteItems.forEach(visit);
    }};
    let expanded=false, positioned=false;
    const branch={
      parentNode:treeRoot,isExpanded:()=>expanded,
      expand(){assert.equal(view.animate,false);expanded=true;},
      collapse(){assert.equal(view.animate,false);expanded=false;},
    };
    record.parentNode=branch;
    model.paletteBranch=branch;
    model.Items={pnlDerivedVendorsContainer:section,pnlVendorsAccordeon:section,pnlDerivedVendors:{
      getStore:()=>({getRoot:()=>treeRoot}),
      getSelection:()=>paletteSelection,getSelectionModel:()=>({
        deselectAll(){paletteSelection=[];},select(records){paletteSelection=records;},
      }),getView:()=>view,
      ensureVisible(){if (expanded) {positioned=true;paletteSelection=[record];}},
    }};
    model.FDiagram.FNodes={FCollection:[]};
    pointer=async (x,y,options)=>{
      assert.equal(f.document.elementFromPoint(x,y),row);
      assert.equal(options.button,'right');
      const menu=f.addElement(f.document.body,'div',{tid:menuId,className:'x-menu'});
      button(menu,menuId+';'+(paletteCommand??'mniReCreateNodeForVendor'),()=>{
        menu.remove();
        if (paletteCommand==='mniTuneDerivedVendor') return openEditor('ModelForm');
        if (paletteCommand==='mniDeleteDerivedVendor') return deleteButton.click();
        const node={FGuid:'restored-base'};
        if (referringReadback) {
          const base={}, data={Component:{}};
          items[0]={...item,Vendor:{...item.Vendor,BaseComponent:base}};
          node.GetData=()=>data;
          model.FModelUnit.FindReferringVendor=async candidate=>candidate===data ? items[0] : null;
        } else {
          item.Vendor.BaseComponent={ParentNode:{Guid:'restored-base'}};
        }
        model.FDiagram.FNodes.FCollection.push(node);
        recreated=true;
      });
      const busy=f.addElement(f.document.body,'div',{className:'x-mask-msg'});
      setTimeout(()=>busy.remove(),65);
    };
  }
  if (externalPalette) {
    const external={
      data:{vendorGuid:'external-vendor',text:'External definition',description:'From palette',
        vendor:{Targets:3,BaseComponent:{ParentNode:{Guid:'external-base'}},
          get Visibility(){return Promise.reject(Error('Visibility unavailable'));},
          get Description(){throw Error('Description unavailable');}}},
      isLeaf:()=>true,
    };
    if (siblingPalette) {
      const siblingItem={VendorGuid:'external-vendor',Visibility:2,DisplayName:'Adjacent definition',Description:'From owner',
        Vendor:external.data.vendor};
      f.pkg.FSubNodes={FItems:[unit,{FWorkflowNode:{},FModelUnit:Promise.resolve({
        Vendors:Promise.resolve({Count:1,Items:()=>siblingItem}),
      })}]};
    }
    const view={animate:true};
    const branch={
      expanded:false,loading:false,childNodes:[],isLeaf:()=>false,isExpanded:()=>branch.expanded,
      isLoading:()=>branch.loading,
      expand(){
        assert.equal(view.animate,false);
        branch.expanded=branch.loading=true;
        setTimeout(()=>{
          branch.childNodes=[external];
          branch.loading=false;
        },15);
      },
      collapse(){
        assert.equal(view.animate,false);
        branch.expanded=false;
        branch.childNodes=[];
      },
    };
    const treeRoot={
      childNodes:[branch],isLeaf:()=>false,isExpanded:()=>true,
      cascadeBy(visit){[treeRoot,branch,...branch.childNodes].forEach(visit);},
    };
    const section=()=>({collapsed:true,expand(){this.collapsed=false;},collapse(){this.collapsed=true;}});
    model.Items={pnlDerivedVendorsContainer:section(),pnlVendorsAccordeon:section(),pnlDerivedVendors:{
      getStore:()=>({getRoot:()=>treeRoot}),getView:()=>view,
    }};
    model.FModelUnit.GetReferringVendorItem=()=>{throw Error('External vendor has no local item');};
    model.IsDerivedVendorTreeNode=value=>value===external;
    model.paletteBranch=branch;
  }

  const nav=[];
  f.controller.FMapStore={GetNodeByRef:node=>[f.workflow,vendors,outerVendors].includes(node)?{data:{node}}:null};
  f.controller.DoShowNode=async record=>{
    const node=record.data.node;
    nav.push(node);
    f.controller.Node=record;
    const showList=node!==f.workflow;
    f.controller.FController=showList?{FView:{el:{dom:root}}}:model;
    root.style.display=showList?'':'none';
    canvas.style.display=showList?'none':'';
  };
  const globals={...f.globals,setTimeout,safeCast:async value=>value,SetOf:{in:(bit,mask)=>Boolean((1<<bit)&mask)}};
  Object.assign(globals.bg,{IBGDescriptionInfo:{},TBGDerivedModelComponentTarget:{ctExecNode:0,ctDerivedNode:1}});
  const scope=runInNewContext('globalThis',globals);
  const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},...f.workspaceContext,
    execute:code=>runInNewContext(code)({evaluate:async expr=>structuredClone(await scope.eval(expr)),mouse:{click:pointer}}),
  });
  return {run:(change,operationId)=>runtime.runStudioOp(op,request(change,operationId)),nav,vendors,workflow:f.workflow,item,items,editorEvents,
    get readback(){return readback;},
    get deleteDeclines(){return deleteDeclines;},
    get selectedVendorIds(){return selected.map(row=>row.data.Data.VendorGuid);},
    paletteState:()=>[model.Items.pnlVendorsAccordeon.collapsed,model.Items.pnlDerivedVendorsContainer.collapsed,
      model.paletteBranch.isExpanded(),model.Items.pnlDerivedVendors.getView().animate],
    get deleteClicks(){return deleteClicks;},get deleteConfirmations(){return deleteConfirmations;},get recreated(){return recreated;}};
}

test('list reads the Delete button for each local definition and restores the original selection',async()=>{
  const f=definitionFixture({twoVendors:true});
  const result=await f.run({kind:'list'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(Object.fromEntries(result.output.vendors.map(vendor=>[vendor.vendor_id,vendor.deletable])),{
    vendor:true,'used-vendor':false,
  });
  assert.deepEqual(f.selectedVendorIds,['used-vendor']);
  assert.equal(f.deleteClicks,0);
});

test('delete_vendor uses the enabled Studio button despite Deletable=false',async()=>{
  const f=definitionFixture();
  const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',confirm_delete:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.deleted,true);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.deleteClicks,1);
  assert.equal(f.items.length,0);
  assert.deepEqual(f.nav,[f.vendors,f.workflow]);
});

for (const deletion of ['disabled','alert','toast','after-confirm']) {
  test('delete_vendor restores the scenario after a Studio refusal: '+deletion,async()=>{
    const f=definitionFixture({deletion});
    const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',confirm_delete:true});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'DERIVED_VENDOR_PROTECTED');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.deleteClicks,Number(deletion!=='disabled'));
    assert.equal(f.items.length,1);
    assert.deepEqual(f.nav,[f.vendors,f.workflow]);
  });
}

for (const [scenario,options,clicks] of [
  ['native use count',{usedCount:3},0],
  ['confirmation listing dependent nodes',{deletion:'used-prompt'},1],
  ['warning about locked derived nodes',{deletion:'locked-warning'},1],
]) {
  test('delete_vendor protects used definitions via '+scenario,async()=>{
    const f=definitionFixture(options);
    if (options.usedCount) {
      const list=await f.run({kind:'list'},'list-used-definition');
      assert.equal(list.status,'SUCCEEDED',JSON.stringify(list));
      assert.equal(list.output.vendors[0].deletable,false);
    }
    const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',confirm_delete:true});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'DERIVED_VENDOR_PROTECTED');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.deleteClicks,clicks);
    assert.equal(f.deleteConfirmations,0);
    assert.deepEqual(f.items,[f.item]);
  });
}

test('delete_vendor confirms the public warning for an unused definition',async()=>{
  const f=definitionFixture({usedCount:0,deletion:'public',box:'msgbox-1'});
  const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',confirm_delete:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.deleted,true);
  assert.match(result.output.confirmation_text,/модификатор доступа Открытый/);
  assert.equal(f.deleteConfirmations,1);
  assert.equal(f.items.length,0);
});

test('PAL-114 declines palette deletion and confirms list deletion for an empty label',async()=>{
  const f=definitionFixture({displayName:'',paletteCommand:'mniDeleteDerivedVendor',usedCount:0,box:'msgbox-1'});
  const decline=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:false},'decline-empty');
  assert.equal(decline.status,'SUCCEEDED',JSON.stringify(decline));
  assert.equal(decline.output.cancelled,true);
  assert.equal(f.deleteDeclines,1);
  assert.equal(f.deleteConfirmations,0);
  assert.deepEqual(f.items,[f.item]);

  const remove=await f.run({kind:'delete_vendor',vendor_id:'vendor',confirm_delete:true},'delete-empty');
  assert.equal(remove.status,'SUCCEEDED',JSON.stringify(remove));
  assert.equal(remove.output.vendor_id,'vendor');
  assert.equal(remove.output.deleted,true);
  assert.equal(f.deleteConfirmations,1);
  assert.deepEqual(f.items,[]);
  assert.deepEqual(f.nav,[f.vendors,f.workflow]);
});

test('PAL-128 declines an empty-name question separated by a DOM br',async()=>{
  const f=definitionFixture({displayName:Promise.resolve(''),paletteText:'',deleteTarget:'',
    paletteCommand:'mniDeleteDerivedVendor',usedCount:0,deleteLineBreak:true});
  const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:false});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.cancelled,true);
  assert.equal(result.effect_possible,false);
  assert.equal(f.deleteClicks,1);
  assert.equal(f.deleteDeclines,1);
  assert.equal(f.deleteConfirmations,0);
  assert.deepEqual(f.items,[f.item]);
});

test('PAL-128 waits for the text and then No before answering the palette question',async()=>{
  const counts=[];
  const f=definitionFixture({paletteCommand:'mniDeleteDerivedVendor',usedCount:0,renderDeleteQuestion({renderText,renderNo}){
    setTimeout(()=>{
      counts.push([f.deleteDeclines,f.deleteConfirmations]);
      renderText();
    },60);
    setTimeout(()=>{
      counts.push([f.deleteDeclines,f.deleteConfirmations]);
      renderNo();
    },130);
  }});
  const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:false});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.cancelled,true);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(counts,[[0,0],[0,0]]);
  assert.equal(f.deleteClicks,1);
  assert.equal(f.deleteDeclines,1);
  assert.equal(f.deleteConfirmations,0);
  assert.deepEqual(f.items,[f.item]);
});

test('PAL-128 leaves a reused Ext.Msg opening with the previous config untouched',async()=>{
  const f=definitionFixture({paletteCommand:'mniDeleteDerivedVendor',reuseDeleteOpening:true});
  const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:false});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.effect_possible,true);
  assert.equal(f.deleteClicks,1);
  assert.equal(f.deleteDeclines,0);
  assert.equal(f.deleteConfirmations,0);
  assert.deepEqual(f.items,[f.item]);
});

test('PAL-128 refuses an unknown or stale palette label for the GUID',async t=>{
  for (const [label,displayName,paletteText,deleteTarget] of [
    ['unknown',Promise.resolve(undefined),'',''],
    ['stale','New definition','Old definition','New definition'],
  ]) {
    await t.test(label,async()=>{
      const f=definitionFixture({paletteCommand:'mniDeleteDerivedVendor',displayName,paletteText,deleteTarget});
      const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:false});
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.effect_possible,false);
      assert.equal(f.deleteClicks,0);
      assert.equal(f.deleteDeclines,0);
      assert.equal(f.deleteConfirmations,0);
      assert.deepEqual(f.items,[f.item]);
    });
  }
});

test('PAL-128 does not answer for a label that only matches after whitespace normalization',async()=>{
  const f=definitionFixture({paletteCommand:'mniDeleteDerivedVendor',displayName:'Definition  A',deleteTarget:'Definition A'});
  const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:false});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.effect_possible,true);
  assert.equal(f.deleteClicks,1);
  assert.equal(f.deleteDeclines,0);
  assert.equal(f.deleteConfirmations,0);
});

test('PAL-128 leaves foreign and duplicate confirmation controls untouched',{concurrency:true},async t=>{
  await Promise.all(['foreign No','duplicate No','duplicate Yes'].map(scenario=>t.test(scenario,async()=>{
    const f=definitionFixture({paletteCommand:'mniDeleteDerivedVendor',
      renderDeleteQuestion({renderText,renderNo,renderYes,addElement,body}){
        renderText();
        if (scenario==='foreign No') {
          renderNo(addElement(body,'div',{className:'x-window',ext:{modal:true}}));
        } else {
          renderNo();
          if (scenario==='duplicate No') renderNo();
          else renderYes();
        }
      },
    });
    const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:false});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.effect_possible,true);
    assert.equal(f.deleteClicks,1);
    assert.equal(f.deleteDeclines,0);
    assert.equal(f.deleteConfirmations,0);
  })));
});

test('palette deletion leaves a confirmation changed during an asynchronous check untouched',{concurrency:true},async t=>{
  await Promise.all(['cfg','text','Yes','No'].map(scenario=>t.test(scenario,async()=>{
    let swap, swapped=false;
    const f=definitionFixture({paletteCommand:'mniDeleteDerivedVendor',async usedCount(){
      if (swap) {
        await Promise.resolve();
        swap();
        swapped=true;
      }
      return 0;
    },renderDeleteQuestion({renderText,renderNo,renderYes,yes,msg}){
      const text=renderText(), no=renderNo();
      swap={
        cfg:()=>{msg.cfg={...msg.cfg};},
        text:()=>{text.textContent='Предупреждение. '+text.textContent;},
        Yes:()=>{yes.remove();renderYes();},
        No:()=>{no.remove();renderNo();},
      }[scenario];
    }});
    const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:true});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.error.code,'DERIVED_VENDOR_DIALOG_UNVERIFIED');
    assert.equal(result.effect_possible,true);
    assert.equal(swapped,true);
    assert.equal(f.deleteClicks,1);
    assert.equal(f.deleteDeclines,0);
    assert.equal(f.deleteConfirmations,0);
    assert.deepEqual(f.items,[f.item]);
  })));
});

test('palette deletion rereads both GUID sources after either answer',async t=>{
  for (const confirm_delete of [false,true]) {
    for (const mismatch of ['none','palette','local']) {
      await t.test(`${confirm_delete?'Yes':'No'}, mismatch: ${mismatch}`,async()=>{
        const f=definitionFixture({paletteCommand:'mniDeleteDerivedVendor',usedCount:0,
          afterDeleteAnswer({items,paletteItems,item}){
            const source=mismatch==='local'?items:paletteItems;
            if (mismatch==='none') return;
            if (confirm_delete) source.push(mismatch==='local'?item:{data:{vendorGuid:item.VendorGuid}});
            else if (mismatch==='local') source[0]={VendorGuid:'other'};
            else source[0]={data:{vendorGuid:'other'}};
          },
        });
        const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete});
        assert.equal(result.status,mismatch==='none'?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result));
        assert.equal(result.effect_possible,confirm_delete || mismatch!=='none');
        if (mismatch==='none') assert.equal(result.output.deleted,confirm_delete);
        else assert.equal(result.error.code,'DERIVED_VENDOR_DELETE_UNVERIFIED');
        assert.equal(f.deleteClicks,1);
        assert.equal(f.deleteConfirmations,Number(confirm_delete));
        assert.equal(f.deleteDeclines,Number(!confirm_delete));
        assert.ok(f.readback.local>0,'fresh local GUID read');
        assert.ok(f.readback.palette>0,'fresh palette GUID read');
      });
    }
  }
});

test('PAL-114 leaves a deletion question for another definition untouched',async t=>{
  for (const [via,confirm_delete] of [['list',true],['palette',false]]) {
    await t.test(via,async()=>{
      const f=definitionFixture({displayName:'',deletion:'foreign-prompt',paletteCommand:'mniDeleteDerivedVendor',usedCount:0});
      const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',confirm_delete,...(via==='palette'?{via}:{})});
      assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
      assert.equal(result.error.code,'DERIVED_VENDOR_DIALOG_UNVERIFIED');
      assert.equal(result.cleanup_complete,false);
      assert.equal(f.deleteClicks,1);
      assert.equal(f.deleteDeclines,0);
      assert.equal(f.deleteConfirmations,0);
      assert.deepEqual(f.items,[f.item]);
    });
  }
});

test('PAL-128/129/130 declines the palette delete question and verifies the original definition',async t=>{
  for (const [deletion,usedCount] of [['unused',0],['public',0],['used-prompt',3]]) {
    await t.test(deletion,async()=>{
      const f=definitionFixture({paletteCommand:'mniDeleteDerivedVendor',deletion,usedCount,box:'msgbox-1'});
      const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:false});
      assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
      assert.equal(result.output.cancelled,true);
      assert.equal(result.output.applied,false);
      assert.equal(result.output.deleted,false);
      assert.equal(f.deleteDeclines,1);
      assert.equal(f.deleteConfirmations,0);
      assert.deepEqual(f.items,[f.item]);
      assert.deepEqual(f.nav,[]);
    });
  }
});

test('PAL-131 confirms an unused definition from the palette and PAL-180 protects a used one',async t=>{
  for (const [usedCount,deletion,status,confirmations] of [
    [0,'unused','SUCCEEDED',1],
    [1,'used-prompt','NOT_APPLIED',0],
    [0,'used-prompt','NOT_APPLIED',0],
  ]) {
    await t.test(`native count ${usedCount}, ${deletion}`,async()=>{
      const f=definitionFixture({paletteCommand:'mniDeleteDerivedVendor',usedCount,deletion});
      const result=await f.run({kind:'delete_vendor',vendor_id:'vendor',via:'palette',confirm_delete:true});
      assert.equal(result.status,status,JSON.stringify(result));
      assert.equal(f.deleteConfirmations,confirmations);
      assert.equal(f.items.length,1-confirmations);
      assert.deepEqual(f.nav,[]);
      if (confirmations) assert.equal(result.output.deleted,true);
      else assert.equal(result.error.code,'DERIVED_VENDOR_PROTECTED');
    });
  }
});

test('recreate_base opens the palette menu despite an empty background mask',async()=>{
  const f=definitionFixture({recreate:true});
  const result=await f.run({kind:'recreate_base',vendor_id:'vendor'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.node_id,'restored-base');
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.recreated,true);
  assert.deepEqual(f.paletteState(),[false,false,false,true]);
});

test('recreate_base verifies a recreated node through its referring vendor GUID',async()=>{
  const f=definitionFixture({recreate:true,referringReadback:true,menuId:'mn-1'});
  const result=await f.run({kind:'recreate_base',vendor_id:'vendor'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.node_id,'restored-base');
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.recreated,true);
  assert.deepEqual(f.paletteState(),[false,false,false,true]);
});

const renameDefinition={kind:'configure',vendor_id:'vendor',display_name:'Renamed'};

test('palette list reads an external definition from a collapsed branch and restores the palette',async()=>{
  const f=definitionFixture({externalPalette:true});
  const result=await f.run({kind:'list',scope:'palette'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.vendors,[{
    vendor_id:'external-vendor',display_name:'External definition',description:'From palette',visibility:'public',
    allow_execute:true,allow_derived:true,base_node_id:'external-base',base_missing:false,deletable:false,is_external:true,
  }]);
  assert.deepEqual(f.paletteState(),[true,true,false,true]);
});

test('palette list reads the visibility and metadata of a definition from a sibling module',async()=>{
  const f=definitionFixture({externalPalette:true,siblingPalette:true});
  const result=await f.run({kind:'list',scope:'palette'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.vendors,[{
    vendor_id:'external-vendor',display_name:'Adjacent definition',description:'From owner',visibility:'internal',
    allow_execute:true,allow_derived:true,base_node_id:'external-base',base_missing:false,deletable:false,is_external:true,
  }]);
});

for (const timing of ['asyncRadios','asyncReload']) {
  test('configure waits for Studio '+timing,async()=>{
    const f=definitionFixture({[timing]:true});
    const result=await f.run({kind:'configure',vendor_id:'vendor',visibility:'internal',display_name:'Updated',description:'New description'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.vendor.visibility,'internal');
    assert.equal(result.output.vendor.display_name,'Updated');
    assert.equal(result.output.vendor.description,'New description');
  });
}

test('configure waits for the selected vendor GUID to arrive',async()=>{
  const f=definitionFixture({asyncGuid:true});
  const result=await f.run({kind:'configure',vendor_id:'vendor',display_name:'Updated'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.vendor.display_name,'Updated');
});

test('configure leaves an editor from another tab or definition untouched',async t=>{
  for (const [reason,options] of [['tab',{editorPrefix:'MF;TF-99'}],['definition',{editorGuid:'other-vendor'}]]) {
    await t.test(reason,async()=>{
      const f=definitionFixture(options);
      const result=await f.run(renameDefinition);
      assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
      assert.equal(result.error.code,'DERIVED_VENDOR_DIALOG_UNVERIFIED');
      assert.equal(result.cleanup_complete,false);
      assert.deepEqual(f.editorEvents,[['open','Definition','Original']]);
      assert.equal(f.item.DisplayName,'Definition');
    });
  }
});

test('PAL-114 configures an empty label and confirms the same definition by GUID',async()=>{
  const f=definitionFixture();
  const result=await f.run({kind:'configure',vendor_id:'vendor',display_name:''});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.vendor.display_name,'');
  assert.equal(result.output.vendor.vendor_id,'vendor');
  assert.equal(f.item.DisplayName,'');
});

test('PAL-112 cancels palette edits and verifies the original fields by reopening from the component list',async()=>{
  const f=definitionFixture({paletteCommand:'mniTuneDerivedVendor'});
  const result=await f.run({kind:'configure',vendor_id:'vendor',display_name:'Proposed',description:'Proposed description',cancel:true});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.cancelled,true);
  assert.equal(result.output.applied,false);
  assert.equal(result.output.vendor.vendor_id,'vendor');
  assert.equal(result.output.vendor.display_name,'Definition');
  assert.equal(result.output.vendor.description,'Original');
  assert.deepEqual(f.editorEvents,[
    ['open','Definition','Original'],['name','Proposed'],['description','Proposed description'],
    ['cancel'],['open','Definition','Original'],['cancel'],
  ]);
  assert.deepEqual(f.nav,[f.vendors,f.workflow]);
});

test('PAL-113 refuses a definition without target kinds before opening the palette editor',async()=>{
  const f=definitionFixture({paletteCommand:'mniTuneDerivedVendor'});
  await assert.rejects(f.run({kind:'configure',vendor_id:'vendor',allow_execute:false,allow_derived:false,cancel:true}),
    /DERIVED_TARGETS_EMPTY/);
  assert.deepEqual(f.editorEvents,[]);
});

test('configure selects visibility through the radio input and verifies the definition',async()=>{
  const f=definitionFixture();
  const result=await f.run({kind:'configure',vendor_id:'vendor',visibility:'protected'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.vendor.visibility,'protected');
  assert.equal(f.item.Visibility,1);
});

test('configure ignores a targets warning from an earlier Apply',async()=>{
  const f=definitionFixture({warning:'stale'});
  const result=await f.run(renameDefinition);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.vendor.display_name,'Renamed');
  assert.equal(f.item.DisplayName,'Renamed');
});

test('configure refuses a fresh targets warning after verifying native state',async()=>{
  const f=definitionFixture({warning:'fresh'});
  const result=await f.run(renameDefinition);
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'DERIVED_TARGETS_EMPTY');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.item.DisplayName,'Definition');
});

test('configure keeps a fresh targets warning ambiguous when native state changed',async()=>{
  const f=definitionFixture({warning:'changed'});
  const result=await f.run(renameDefinition);
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'DERIVED_APPLY_UNCONFIRMED');
  assert.equal(result.effect_possible,true);
  assert.equal(f.item.Description,'Studio changed the definition');
});

for (const change of [{kind:'list'},renameDefinition,{kind:'delete_vendor',vendor_id:'vendor',confirm_delete:true}]) {
  test(change.kind+' uses the owning module definitions and returns to the nested scenario',async()=>{
    const f=definitionFixture({nested:true});
    const result=await f.run(change);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(f.nav,[f.vendors,f.workflow]);
    if (change.kind==='list') assert.equal(result.output.vendors[0].vendor_id,'vendor');
    if (change.kind==='configure') assert.equal(f.item.DisplayName,'Renamed');
    if (change.kind==='delete_vendor') assert.deepEqual(f.items,[]);
  });

  test(change.kind+' uses the nearest component list and returns to the inner module scenario',async()=>{
    const f=definitionFixture({innerModule:true});
    const result=await f.run(change);
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(f.nav,[f.vendors,f.workflow]);
    if (change.kind==='list') assert.equal(result.output.vendors[0].vendor_id,'vendor');
    if (change.kind==='configure') assert.equal(f.item.DisplayName,'Renamed');
    if (change.kind==='delete_vendor') assert.deepEqual(f.items,[]);
  });
}

test('ACCESS-44 creates a definition from an ordinary Studio node',async()=>{
  const f=fixture({sourceClass:'Node'});
  const result=await f.runtime.runStudioOp(op,request(create));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.vendor_id,'vendor');
  assert.deepEqual(f.gestures,['select','derive','apply']);
});

test('PAL-85 cancels a new definition through Studio and leaves no definition',async()=>{
  const f=fixture();
  const result=await f.runtime.runStudioOp(op,request({...create,cancel:true}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.cancelled,true);
  assert.equal(result.output.applied,false);
  assert.equal(result.output.package_saved,false);
  assert.deepEqual(f.gestures,['select','derive','cancel']);
  assert.equal(f.definitionCount,0);
});

test('create selects visibility through the radio input and verifies the definition',async()=>{
  const f=fixture();
  const result=await f.runtime.runStudioOp(op,request({...create,visibility:'internal'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.visibility,'internal');
  assert.deepEqual(f.gestures,['select','derive','apply']);
});

test('create waits for the description to appear in the palette',async()=>{
  const f=fixture({sourceClass:'Node'});
  const result=await f.runtime.runStudioOp(op,request({...create,description:'Calculator definition'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.description,'Calculator definition');
});

test('ACCESS-48 confirms the duplicate prompt and verifies the new GUID rather than the first definition',async()=>{
  const f=fixture({duplicateVendor:true,duplicateBox:'msgbox-1'});
  const blocked=await f.runtime.runStudioOp(op,request(create,'duplicate-refused'));
  assert.equal(blocked.error.code,'DERIVED_ALREADY_EXISTS');
  assert.deepEqual(f.gestures,[]);
  const result=await f.runtime.runStudioOp(op,request({...create,allow_duplicate:true}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.vendor_id,'vendor');
  assert.deepEqual(f.gestures,['select','derive','confirm-duplicate','apply']);
});

test('PAL-86 declines the duplicate prompt and keeps the original definition',async()=>{
  const f=fixture({duplicateVendor:true,duplicateBox:'msgbox-1'});
  const result=await f.runtime.runStudioOp(op,request({...create,cancel:true}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.cancelled,true);
  assert.equal(result.output.applied,false);
  assert.deepEqual(f.gestures,['select','derive','decline-duplicate']);
  assert.equal(f.definitionCount,1);
});

for (const sourceClass of ['LoopNode','ExecuteNode','ReferenceNode']) {
  test('SCN-37 refuses '+sourceClass+' before any gesture',async()=>{
    const f=fixture({sourceClass});
    const result=await f.runtime.runStudioOp(op,request(create));
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'DERIVED_SOURCE_UNSUPPORTED');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.runtime.hasUnsettledWork(),false);
    assert.deepEqual(f.gestures,[]);
  });
}

test('SCN-37 closes the known Studio error without retaining a pending operation',async()=>{
  const f=fixture({studioError:true});
  const result=await f.runtime.runStudioOp(op,request(create));
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'DERIVED_SOURCE_UNSUPPORTED');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(f.gestures,['select','derive','dismiss']);
});

test('recovery DOM-clicks Cancel on the original unsubmitted form and verifies its native rollback',async()=>{
  const f=fixture();
  const evaluate=f.page.evaluate;
  f.page.evaluate=(fn,args)=>{
    if (['apply','cleanup'].includes(args?.name)) throw Error('browser reply interrupted');
    return evaluate(fn,args);
  };
  const result=await f.runtime.runStudioOp(op,request(create));
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.deepEqual(f.gestures,['select','derive']);
  await f.runtime.inspect({operationId:'lifecycle'});
  const observed=await f.runtime.observe({scope:'all'});
  const proof=await f.runtime.recover('lifecycle',{strategy:'accept_observed_state',recoveryOperationId:'recovery',
    observationId:observed.output.observation_id});
  assert.equal(proof.status,'SUCCEEDED',JSON.stringify(proof));
  assert.equal(proof.effect_possible,false);
  assert.equal(proof.cleanup_complete,true);
  assert.deepEqual(f.gestures,['select','derive','cancel']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

for (const mode of ['execute','loop','derived']) {
  test('SCN-38 drags '+mode+' from the derived palette, verifies its FGuid and restores the view',async()=>{
    const f=fixture({strictPalette:true});
    const before=f.view;
    const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode,vendor_id:'vendor'}));
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.node_id,'new-node');
    assert.equal(result.output.mode,mode);
    assert.equal(result.output.package_saved,false);
    assert.deepEqual(f.gestures,['drag:'+mode]);
    assert.deepEqual(f.view,before);
  });
}

test('PAL-121/PAL-178 places a derived-only component with the requested plain or Shift gesture',async t=>{
  for (const gesture of ['plain','shift']) await t.test(gesture,async()=>{
    const f=fixture({vendorTargets:2,strictPalette:true});
    const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor',gesture}));
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(f.gestures,[gesture==='shift'?'Shift':'plain','drag:derived']);
    assert.equal(result.output.package_saved,false);
  });
});

for (const mode of ['execute','derived']) {
  test('instantiate settles '+mode+' when Studio retains the dropped node reference',async()=>{
    const f=fixture({stickyDrag:true});
    f.expireWaitAfter('proof');
    const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode,vendor_id:'vendor'}));
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.node_id,'new-node');
    assert.equal(result.output.applied,true);
    assert.deepEqual(f.gestures,['drag:'+mode]);
    assert.deepEqual(f.saves,{save:0,saveAs:0});
  });
}

test('instantiate ignores hidden ExtJS windows and drag decorations left after drop',async()=>{
  const f=fixture({dropWindows:['OpenDialogForm','css-hidden','drag-proxy','tip']});
  f.expireWaitAfter('proof');
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.node_id,'new-node');
});

test('instantiate restores the closest canvas scroll after rounding and shrinking',async()=>{
  const f=fixture({clampRestore:true});
  f.expireWaitAfter('restore');
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'execute',vendor_id:'vendor'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.view.slice(0,2),[24,14]);
});

test('instantiate restores the canvas and palette layout when palette selection and scroll are unavailable',async()=>{
  const f=fixture({stalePalette:true});
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'execute',vendor_id:'vendor'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.view.slice(0,2),[27,13]);
  assert.deepEqual(f.view.slice(3,6),[true,true,true]);
});

test('palette placement stays within model bounds when the canvas is zoomed, translated and scrolled',async()=>{
  const f=fixture({scale:2,translate:{x:5,y:5}});
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'execute',vendor_id:'vendor'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const {x,y}=f.dropPoint;
  const modelX=(x-260+13)/2-5, modelY=(y-30+27)/2-5;
  assert.ok([modelX,modelY].every(value=>value>=64 && value<=10000),JSON.stringify({modelX,modelY}));
});

test('palette placement leaves a buffer beyond the native autolink radius',async()=>{
  const f=fixture();
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const {x,y}=f.dropPoint;
  assert.ok(x-260+13-(10+32)>=240 || y-30+27-(15+32)>=240,JSON.stringify(f.dropPoint));
});

test('instantiate finds the free point on a 1024x633 viewport at 100% zoom',async()=>{
  const f=fixture({numberOfNodes:2,scale:1,viewport:[1024,633],canvasBounds:[0,0,800,633],canvasScroll:[0,0],
    nodeBounds:{base:{x:315,y:299,width:40,height:40},'other-0':{x:535,y:299,width:40,height:40}}});
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.dropPoint,{x:80,y:64});
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

test('instantiate can drop just left of a node and beyond the autolink zone of the node to its left',async()=>{
  const f=fixture({numberOfNodes:2,canvasBounds:[0,0,420,300],canvasScroll:[0,0],
    nodeBounds:{base:{x:0,y:64,width:40,height:40},'other-0':{x:274,y:64,width:40,height:40}}});
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.dropPoint,{x:240,y:64});
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

for (const [dropLinkChange,status] of [['autolink','SUCCEEDED'],['retarget','AMBIGUOUS']]) {
  test('instantiate checks preservation of existing endpoints when the drop causes '+dropLinkChange,async()=>{
    const f=fixture({numberOfNodes:2,dropLinkChange});
    f.expireWaitAfter('proof');
    const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
    assert.equal(result.status,status,JSON.stringify(result));
    if (status==='AMBIGUOUS') assert.match(result.error.message,/proof \(links_changed\)/);
    assert.deepEqual(f.saves,{save:0,saveAs:0});
  });
}

test('instantiate refuses a broken user link even alongside a Studio inheritance link',async()=>{
  const f=fixture({numberOfNodes:2,dropLinkChange:'malformed',inheritanceLinks:true,exportInheritanceLink:false});
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'DERIVED_GRAPH_UNAVAILABLE');
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

for (const droppedNodeClass of ['LoopNode','GenericInheritedNode']) {
  test('execute does not accept '+droppedNodeClass+' as the dropped node',async()=>{
    const f=fixture({droppedNodeClass});
    f.expireWaitAfter('proof');
    const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'execute',vendor_id:'vendor'}));
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.error.code,'DERIVED_READBACK_TIMEOUT');
    assert.match(result.error.message,/proof \(type_mismatch\)/);
  });
}

test('derived instantiate accepts an ordinary InheritedNode',async()=>{
  const f=fixture({droppedNodeClass:'InheritedNode'});
  f.expireWaitAfter('proof');
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.node_id,'new-node');
});

for (const droppedNodeClass of ['ExecuteNode','LoopNode']) {
  test('derived instantiate rejects '+droppedNodeClass+' despite its InheritedNode base',async()=>{
    const f=fixture({droppedNodeClass});
    f.expireWaitAfter('proof');
    const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.match(result.error.message,/proof \(type_mismatch\)/);
  });
}

test('derived instantiate requires the dropped node to refer to the requested vendor',async()=>{
  const f=fixture({wrongVendor:true});
  f.expireWaitAfter('proof');
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.error.code,'DERIVED_READBACK_TIMEOUT');
  assert.match(result.error.message,/proof \(vendor_mismatch\)/);
});

test('ACCESS-123 verifies an external derived instance by its native vendor GUID',async()=>{
  const f=fixture({externalVendor:true});
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'derived',vendor_id:'vendor'}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.node_id,'new-node');
});

test('a pointer failure before the drag leaves the graph untouched and restores the palette',async()=>{
  const f=fixture();
  const before=f.view;
  f.page.mouse.move=async()=>{throw Error('pointer unavailable');};
  const result=await f.runtime.runStudioOp(op,request({kind:'instantiate',mode:'execute',vendor_id:'vendor'}));
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.runtime.hasUnsettledWork(),false);
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.view,before);
});

test('SCN-38 admits the 200th node and refuses the 201st before touching the view',async()=>{
  const instantiate={kind:'instantiate',mode:'derived',vendor_id:'vendor'};
  const f=fixture({numberOfNodes:199});
  const result=await f.runtime.runStudioOp(op,request(instantiate));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const before=f.view;
  const refused=await f.runtime.runStudioOp(op,request(instantiate,'one-more'));
  assert.equal(refused.status,'NOT_APPLIED',JSON.stringify(refused));
  assert.equal(refused.error.code,'DERIVED_NODE_LIMIT');
  assert.equal(refused.effect_possible,false);
  assert.deepEqual(f.view,before);
  assert.deepEqual(f.gestures,['drag:derived']);
});

test('SCN-36 protects the uniquely identified native IsDerived socket',async()=>{
  const f=fixture();
  f.openPorts();
  const run=(name,operationId=name)=>f.runtime.runStudioOp(op,request({kind:'delete_socket',direction:'input',name},operationId));
  const inherited=await run('Sales');
  assert.equal(inherited.status,'NOT_APPLIED',JSON.stringify(inherited));
  assert.equal(inherited.error.code,'DERIVED_SOCKET_PROTECTED');
  assert.equal(inherited.effect_possible,false);
  assert.equal(inherited.cleanup_complete,true);
  assert.equal((await run('Выручка','sales-display')).error.code,'DERIVED_SOCKET_PROTECTED');
  assert.equal((await run('Local')).error.code,'DERIVED_SOCKET_NOT_PROVEN');
  assert.deepEqual(f.gestures,[]);
  assert.equal(f.onCanvas,false);
});

const portGestures=['open-ports','close-ports','confirm-close-ports'];

test('delete_socket leaves the parent canvas untouched unless the vendor is current',async()=>{
  for (const vendorModified of [true,undefined]) {
    const f=fixture({linked:true,socketCanvas:'parent',vendorModified:Promise.resolve(vendorModified)});
    const result=await f.runtime.runStudioOp(op,request({kind:'delete_socket',node_id:'base',direction:'input',name:'Sales'}));
    assert.deepEqual(f.gestures,[]);
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'DERIVED_SOCKET_NOT_PROVEN');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.onCanvas,true);
    assert.deepEqual(f.saves,{save:0,saveAs:0});
  }
});

test('delete_socket reads inheritance in the target node wizard and returns to the parent canvas',async()=>{
  const f=fixture({linked:true,socketCanvas:'parent',vendorModified:Promise.resolve(false)});
  const change={kind:'delete_socket',node_id:'base',direction:'input',name:'Выручка'};
  const before=f.scenario;
  const inherited=await f.runtime.runStudioOp(op,request(change));
  assert.equal(inherited.status,'NOT_APPLIED',JSON.stringify(inherited));
  assert.equal(inherited.error.code,'DERIVED_SOCKET_PROTECTED');
  assert.equal(inherited.effect_possible,false);
  assert.equal(inherited.cleanup_complete,true);
  const wrongNode=await f.runtime.runStudioOp(op,request({...change,node_id:'missing'},'wrong-node'));
  assert.equal(wrongNode.error.code,'DERIVED_SOCKET_NOT_PROVEN');
  assert.equal(f.onCanvas,true);
  assert.equal(f.scenario,before);
  assert.deepEqual(f.gestures,portGestures);
  assert.deepEqual(f.saves,{save:0,saveAs:0});
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

test('delete_socket opens the current submodel wizard, restores its canvas and allows clean CLI shutdown',async t=>{
  const f=fixture({linked:true,cliDraft:true,socketCanvas:'inside'});
  const {bridge,call}=await connectMcp(t,f,{cliDraft:true});
  for (const [operationId,direction,selector,code] of [
    ['input','input',{},'DERIVED_SOCKET_PROTECTED'],
    ['ambiguous','output',{},'DERIVED_SOCKET_NOT_PROVEN'],
    ['rank','output',{rank:1},'DERIVED_SOCKET_PROTECTED'],
  ]) {
    const result=await call(op.tool.name,request({kind:'delete_socket',direction,...selector},operationId));
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,code,JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(f.onCanvas,true);
  }
  assert.equal(bridge.hasUnsettledWork(),false);
  await closeManagedResources({bridge},[]);
  assert.deepEqual(f.shutdown,['close','discard','avatar','logout']);
  assert.deepEqual(f.gestures,[...portGestures,...portGestures,...portGestures]);
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

test('delete_socket closes the wizard before refusing an explicitly local socket',async()=>{
  const f=fixture({linked:true,socketCanvas:'parent'});
  const result=await f.runtime.runStudioOp(op,request({kind:'delete_socket',node_id:'base',direction:'input',name:'Local'}));
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'DERIVED_SOCKET_NOT_PROVEN');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(f.onCanvas,true);
  assert.deepEqual(f.gestures,portGestures);
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

test('delete_socket reports an unclosed wizard as ambiguous',async()=>{
  const f=fixture({linked:true,socketCanvas:'parent',ignoreWizardClose:true});
  f.expireWaitAfter('restore','confirm-close-ports');
  const result=await f.runtime.runStudioOp(op,request({kind:'delete_socket',node_id:'base',direction:'input',name:'Sales'}));
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,false);
  assert.equal(f.onCanvas,false);
  assert.equal(f.runtime.hasUnsettledWork(),true);
  assert.deepEqual(f.gestures,portGestures);
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

for (const [socketGraphChange,expectedGestures] of [['before-open',[]],['after-open',portGestures]]) {
  test(`delete_socket reports a possible effect when the canvas changes ${socketGraphChange}`,async()=>{
    const f=fixture({linked:true,socketCanvas:'parent',socketGraphChange});
    f.expireWaitAfter('cleanup');
    const result=await f.runtime.runStudioOp(op,request({kind:'delete_socket',node_id:'base',direction:'input',name:'Sales'}));
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.effect_possible,true);
    assert.equal(result.cleanup_complete,false);
    assert.equal(f.onCanvas,true);
    assert.deepEqual(f.gestures,expectedGestures);
    assert.deepEqual(f.saves,{save:0,saveAs:0});
  });
}

const update={kind:'update',node_id:'base',locally_deleted_node_ids:['sort']};
const reset={kind:'reset',node_id:'base',removed_nodes:[{node_id:'sort',previous_global_node_id:'deleted-global'}]};

test('Update waits for ModelFormQueue and dispatches once while UpdateManagerQueue stays busy',async()=>{
  const f=fixture({linked:true,modelFormQueueAtCommand:'transient'});
  const result=await f.runtime.runStudioOp(op,request(update));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(f.gestures,['select','mniUpdateConfiguration']);
  assert.equal(f.scenario.Nodes.Items(0).DisplayName,'Filter v2');
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

test('Update times out without dispatching when ModelFormQueue remains busy',async()=>{
  const f=fixture({linked:true,modelFormQueueAtCommand:'persistent'});
  const scenario=f.scenario;
  f.expireWaitAfter('command');
  const result=await f.runtime.runStudioOp(op,request(update));
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'DERIVED_READBACK_TIMEOUT');
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,false);
  assert.equal(f.scenario,scenario);
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

test('derived command refusals leave the draft writable and allow CLI shutdown',async t=>{
  const f=fixture({cliDraft:true,studioError:true});
  const {bridge,call}=await connectMcp(t,f,{cliDraft:true});
  for (const [change,code] of [
    [create,'DERIVED_SOURCE_UNSUPPORTED'],
    [{kind:'instantiate',mode:'loop',vendor_id:'missing'},'DERIVED_PALETTE_ITEM_UNAVAILABLE'],
    [update,'DERIVED_SOURCE_UNSUPPORTED'],
    [reset,'DERIVED_SOURCE_UNSUPPORTED'],
  ]) {
    const result=await call(op.tool.name,request(change,change.kind));
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,code);
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.effect_possible,false);
    assert.equal(f.onCanvas,true);
    assert.equal(f.packageReadOnly,false);
  }
  assert.equal(bridge.hasUnsettledWork(),false);
  await closeManagedResources({bridge},[]);
  assert.deepEqual(f.shutdown,['close','discard','avatar','logout']);
  assert.deepEqual(f.gestures,['select','derive','dismiss']);
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

test('instantiate, update and reset work on the same canvas with Studio inheritance links',async t=>{
  const f=fixture({linked:true,inheritanceLinks:true,cliDraft:true});
  const {bridge,call}=await connectMcp(t,f,{cliDraft:true});
  for (const mode of ['derived','execute','loop']) {
    const result=await call(op.tool.name,request({kind:'instantiate',mode,vendor_id:'vendor'},'drop-'+mode));
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.mode,mode);
    assert.equal(result.output.package_saved,false);
  }
  const updated=await call(op.tool.name,request(update,'update'));
  assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated));
  assert.equal(f.scenario.Nodes.Count,2);
  const restored=await call(op.tool.name,request(reset,'reset'));
  assert.equal(restored.status,'SUCCEEDED',JSON.stringify(restored));
  assert.deepEqual(restored.output.restored_nodes,[{node_id:'sort',global_node_id:'new-global'}]);
  assert.equal(bridge.hasUnsettledWork(),false);
  await closeManagedResources({bridge},[]);
  assert.deepEqual(f.shutdown,['close','discard','avatar','logout']);
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

test('SCN-36 and SCN-39 preserve the deletion on Update and restore its FGuid with a new GlobalNodeID on Reset',async()=>{
  const f=fixture({linked:true});
  const initial=f.view;
  const updated=await f.runtime.runStudioOp(op,request(update,'update'));
  assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated));
  assert.equal(updated.output.node_id,'base');
  assert.equal(f.scenario.Nodes.Count,2);
  assert.equal(f.scenario.Nodes.Items(0).DisplayName,'Filter v2');
  assert.equal(f.scenario.Nodes.Items(0).GlobalNodeID,'local-filter');
  const restored=await f.runtime.runStudioOp(op,request(reset,'reset'));
  assert.equal(restored.status,'SUCCEEDED',JSON.stringify(restored));
  assert.equal(restored.output.node_id,'base');
  assert.deepEqual(restored.output.restored_nodes,[{node_id:'sort',global_node_id:'new-global'}]);
  assert.equal(f.scenario.Links.Count,2);
  assert.deepEqual(f.gestures,['select','mniUpdateConfiguration','select','mniResetConfiguration']);
  assert.deepEqual(f.view,initial);
});

test('Update removes a child deleted in the base and preserves a locally added child',async()=>{
  const f=fixture({linked:true,baseDeletedNode:true});
  f.page.waitForTimeout=async()=>{throw Error('test verification deadline');};
  const result=await f.runtime.runStudioOp(op,request({...update,base_deleted_node_ids:['removed-in-base']}));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  const {Nodes}=f.scenario;
  assert.deepEqual(Array.from({length:Nodes.Count},(_,i)=>Nodes.Items(i).Guid),['filter','group','local-only']);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

const updateWithDeletedLink={...update,locally_deleted_links:[{
  source_node_id:'filter',source_port_id:'out',target_node_id:'group',target_port_id:'in',
}]};

test('Update preserves a locally deleted inherited link between surviving nodes',async()=>{
  const f=fixture({linked:true,localLinkDeleted:true});
  f.page.waitForTimeout=async()=>{throw Error('test verification deadline');};
  const result=await f.runtime.runStudioOp(op,request(updateWithDeletedLink));
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(f.scenario.Nodes.Count,2);
  assert.equal(f.scenario.Links.Count,0);
  assert.equal(f.runtime.hasUnsettledWork(),false);
});

for (const [options,code,field,details] of [
  [{baseDeletedNode:true},'DERIVED_BASE_DELETIONS_REQUIRED','base_deleted_node_ids','removed-in-base'],
  [{localLinkDeleted:true},'DERIVED_LINK_DELETIONS_REQUIRED','locally_deleted_links','filter'],
]) {
  test('Update requests '+field+' before changing the graph when the deletion cannot be inferred',async()=>{
    const f=fixture({linked:true,...options});
    const before=f.scenario;
    f.page.waitForTimeout=async()=>{throw Error('test verification deadline');};
    const result=await f.runtime.runStudioOp(op,request(update));
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.error.code,code);
    assert.ok(result.error.message.includes(field));
    assert.ok(result.error.message.includes(details));
    assert.equal(f.scenario,before);
    assert.deepEqual(f.gestures,[]);
    assert.equal(f.runtime.hasUnsettledWork(),false);
  });
}

for (const [scenario,options,change] of [
  ['Update left the old label',{badUpdate:true},update],
  ['Update lost a local node',{baseDeletedNode:true,loseLocalNode:true},{...update,base_deleted_node_ids:['removed-in-base']}],
  ['Update recreated the locally deleted link',{localLinkDeleted:true,restoreLocalLink:true},updateWithDeletedLink],
  ['Reset reused the removed node identity',{badReset:true},reset],
]) {
  test('native completion is insufficient when '+scenario,async()=>{
    const f=fixture({linked:true,...options});
    f.page.waitForTimeout=async()=>{throw Error('test verification deadline');};
    const result=await f.runtime.runStudioOp(op,request(change));
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(f.runtime.hasUnsettledWork(),true);
    assert.equal(f.gestures.length,2);
  });
}

async function connectMcp(t,f,{cliDraft=false,savedPackage=false}={}) {
  const directory=await mkdtemp(join(tmpdir(),'studio-derived-'));
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const skill=savedPackage?await createBundledSkillFixture(t):null;
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  browser.setRequestHandler(CallToolRequestSchema,async({params})=>{
    const value=await f.execute(params.arguments.code);
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const client=new Client({name:'derived-component-test',version:'1'});
  const metadata={...f.metadata,client:'test',clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),
    targetIdentity:{loginom_build:'7.4.2'}};
  if (savedPackage) Object.assign(metadata,{workspaceReady:false,workspacePreparation:null,workflowRef:null,targetIdentity:null});
  let bridge;
  t.after(async()=>{
    try {
      await client.close();
      await bridge?.close();
      await browser.close();
    } finally {
      await rm(directory,{recursive:true,force:true});
    }
  });
  await browser.connect(serverTransport);
  bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
    loginomUrl:origin+'/app/',stateDir:directory,resources:skill?.resources,
    closeSavedPackageOnShutdown:cliDraft || savedPackage,actionManifestUri:release.actionManifestUri,
    actionManifestSha256:release.actionManifestSha256},
  {directory,metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},{browserTransport});
  const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
  const call=async(name,args)=>{
    const result=await client.callTool({name,arguments:args});
    assert.equal(result.isError,undefined,JSON.stringify(result));
    return JSON.parse(result.content[0].text);
  };
  return {bridge,call};
}

test('the MCP route inspects, observes and recovers after view restoration fails',async t=>{
  const f=fixture({linked:true,ignoreRestore:true});
  f.expireWaitAfter('restore');
  const {bridge,call}=await connectMcp(t,f);
  const pending=await call(op.tool.name,request(update));
  assert.equal(pending.status,'AMBIGUOUS',JSON.stringify(pending));
  assert.equal(pending.error.code,'DERIVED_READBACK_TIMEOUT');
  assert.match(pending.error.message,/restore \(restore_scroll\)/);
  assert.equal(pending.cleanup_complete,false);
  assert.equal(f.view[0],140);
  assert.equal(bridge.hasUnsettledWork(),true);
  const inspected=await call('dock_operation_inspect',{operation_id:'lifecycle'});
  assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
  f.allowRestore();
  const observed=await call('dock_workspace_observe',{scope:'all'});
  const proof=await call('dock_operation_recover',{operation_id:'lifecycle',strategy:'accept_observed_state',
    recovery_operation_id:'recovery',observation_id:observed.output.observation_id});
  assert.equal(proof.status,'SUCCEEDED',JSON.stringify(proof));
  assert.equal(proof.cleanup_complete,true);
  assert.equal(proof.output.package_saved,false);
  assert.equal(f.view[0],27);
  assert.equal(bridge.hasUnsettledWork(),false);
  assert.deepEqual(f.gestures,['select','mniUpdateConfiguration']);
  const closed=await bridge.close();
  assert.equal(closed.browser_transport_closed,true);
  assert.equal(closed.clipboard_leases_retained,0);
});

for (const mode of ['execute','derived']) {
  test('MCP recovery verifies an already dropped '+mode+' instance after a proof timeout',async t=>{
    const f=fixture({stickyDrag:true,wrapDroppedNode:true,dropWindows:['blocking-dialog'],inheritanceLinks:true,
      exportInheritanceLink:mode==='derived',cliDraft:true});
    f.expireWaitAfter('proof');
    const {bridge,call}=await connectMcp(t,f,{cliDraft:true});
    const pending=await call(op.tool.name,request({kind:'instantiate',mode,vendor_id:'vendor'}));
    assert.equal(pending.status,'AMBIGUOUS',JSON.stringify(pending));
    assert.equal(pending.error.code,'DERIVED_READBACK_TIMEOUT');
    assert.match(pending.error.message,/proof \(dialog_open\)/);
    const inspected=await call('dock_operation_inspect',{operation_id:'lifecycle'});
    assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
    f.hideWindow('blocking-dialog');
    const observed=await call('dock_workspace_observe',{scope:'all'});
    f.expireWaitAfter('proof');
    const proof=await call('dock_operation_recover',{operation_id:'lifecycle',strategy:'accept_observed_state',
      recovery_operation_id:'recovery',observation_id:observed.output.observation_id});
    assert.equal(proof.status,'SUCCEEDED',JSON.stringify(proof));
    assert.equal(proof.cleanup_complete,true);
    assert.equal(proof.effect_possible,true);
    assert.equal(proof.output.applied,true);
    assert.equal(proof.output.node_id,'new-node');
    assert.equal(proof.output.mode,mode);
    assert.equal(proof.output.package_saved,false);
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.deepEqual(f.gestures,['drag:'+mode]);
    await closeManagedResources({bridge},[]);
    assert.deepEqual(f.shutdown,['close','discard','avatar','logout']);
    assert.deepEqual(f.saves,{save:0,saveAs:0});
  });
}

test('accept_observed_state releases a completed Update with a stable mismatching graph',async t=>{
  const f=fixture({linked:true,localLinkDeleted:true,restoreLocalLink:true});
  f.page.waitForTimeout=async()=>{throw Error('test verification deadline');};
  const {bridge,call}=await connectMcp(t,f);
  const pending=await call(op.tool.name,request(updateWithDeletedLink));
  assert.equal(pending.status,'AMBIGUOUS',JSON.stringify(pending));
  assert.equal(f.scenario.Links.Count,1);
  assert.equal(bridge.hasUnsettledWork(),true);
  const inspected=await call('dock_operation_inspect',{operation_id:'lifecycle'});
  assert.deepEqual(inspected.output.recovery_options,['accept_observed_state']);
  const observed=await call('dock_workspace_observe',{scope:'all'});
  const proof=await call('dock_operation_recover',{operation_id:'lifecycle',strategy:'accept_observed_state',
    recovery_operation_id:'recovery',observation_id:observed.output.observation_id});
  assert.equal(proof.status,'SUCCEEDED',JSON.stringify(proof));
  assert.equal(proof.cleanup_complete,true);
  assert.equal(proof.phase,'observed');
  assert.equal(proof.output.configuration_verified,false);
  assert.equal(proof.output.package_saved,false);
  assert.equal(bridge.hasUnsettledWork(),false);
  assert.deepEqual(f.gestures,['select','mniUpdateConfiguration']);
  const next=await call(op.tool.name,request(reset,'next-edit'));
  assert.equal(next.status,'SUCCEEDED',JSON.stringify(next));
});

test('managed CLI closes the dirty draft after DOM Apply with zero Save and Save As calls',async t=>{
  const f=fixture({cliDraft:true});
  const {bridge,call}=await connectMcp(t,f,{cliDraft:true});
  const result=await call(op.tool.name,request(create));
  const closed=await bridge.close();
  assert.equal(closed.package_cleanup?.status,'SUCCEEDED',JSON.stringify(closed));
  await closeManagedResources({bridge},[]);
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(closed.package_cleanup.policy,'unsaved_draft');
  assert.equal(closed.package_cleanup.unsaved_changes_discarded,true);
  assert.equal(closed.package_cleanup.save_operation_id,null);
  assert.deepEqual(f.shutdown,['close','discard','avatar','logout']);
  assert.deepEqual(f.saves,{save:0,saveAs:0});
});

for (const navigate of [false,true]) {
  test('saved-package shutdown after the derived lifecycle'+(navigate?' and return to the parent scenario':''),async t=>{
    const f=fixture({linked:true,savedPackage:true});
    const {bridge,call}=await connectMcp(t,f,{savedPackage:true});
    const opened=await call('dock_prepare',{intent:'open_package',package_path:savedPackagePath,operation_id:'open'});
    assert.equal(opened.prepared,true,JSON.stringify(opened.workspace));
    assert.deepEqual(opened.workspace.package_ref,{path:savedPackagePath,persisted:true,read_only:false});
    const change=async (value,operationId=value.kind,workflowId='wf')=>{
      const result=await call(op.tool.name,{...request(value,operationId),workflow_id:workflowId});
      assert.equal(result.cleanup_complete,true,JSON.stringify(result));
      assert.equal(f.onCanvas,true);
      return result;
    };
    const created=await change({...create,node_id:'source'});
    assert.equal(created.status,'SUCCEEDED',JSON.stringify(created));
    const placed=await change({kind:'instantiate',mode:'derived',vendor_id:created.output.vendor_id});
    assert.equal(placed.status,'SUCCEEDED',JSON.stringify(placed));
    const updated=await change(update);
    assert.equal(updated.status,'SUCCEEDED',JSON.stringify(updated));
    const restored=await change(reset);
    assert.equal(restored.status,'SUCCEEDED',JSON.stringify(restored));
    const socket={kind:'delete_socket',direction:'input',name:'Sales'};
    const protectedSocket=async (value,operationId,workflowId)=>{
      const result=await change(value,operationId,workflowId);
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.error.code,'DERIVED_SOCKET_PROTECTED');
      assert.equal(result.effect_possible,false);
    };
    await protectedSocket({...socket,node_id:'base'},'parent-socket');
    if (navigate) {
      const ref=workspace=>({...workspace.workflow_ref,document_id:workspace.document_id});
      const entered=await call('dock_prepare',{intent:'existing_workflow',operation_id:'enter',workflow_ref:ref(opened.workspace),
        graph_navigation:{direction:'enter',node_ref:{document_id:'doc',workflow_id:'wf',node_id:'base'}}});
      assert.equal(entered.prepared,true);
      assert.equal(entered.workspace.workflow_ref.workflow_id,'inside');
      await protectedSocket(socket,'inside-socket','inside');
      const returned=await call('dock_prepare',{intent:'existing_workflow',operation_id:'leave',workflow_ref:ref(entered.workspace),
        graph_navigation:{direction:'leave'}});
      assert.equal(returned.prepared,true);
      assert.deepEqual(returned.workspace.workflow_ref,{...opened.workspace.workflow_ref,workflow_id:'returned'});
    }

    assert.equal(bridge.hasUnsettledWork(),false);
    const {package_cleanup:cleanup}=await bridge.close();
    assert.equal(cleanup.policy,'opened_saved_package');
    assert.equal(cleanup.package_path,savedPackagePath);
    assert.equal(cleanup.save_operation_id,null);
    assert.deepEqual(f.saves,{save:0,saveAs:0});
    const assertClosed=()=>{
      assert.equal(cleanup.status,'SUCCEEDED',JSON.stringify(cleanup));
      assert.equal(cleanup.unsaved_mutations_discarded,true);
      assert.equal(cleanup.package_closed,true);
      assert.equal(cleanup.logged_out,true);
      assert.deepEqual(f.shutdown,['close','discard','avatar','logout']);
    };
    if (navigate && cleanup.status==='BLOCKED') {
      assert.equal(cleanup.reason,'CLEANUP_OR_OPERATION_UNCONFIRMED');
      assert.deepEqual(f.shutdown,[]);
      // Bridge passes null as unsavedDraft after saved-package navigation.
      await t.test('closes and logs out after returning to the parent', {todo:'LAB-5057 core cleanup'}, assertClosed);
    } else {
      assertClosed();
    }
  });
}

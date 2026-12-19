import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {Server} from '@modelcontextprotocol/sdk/server/index.js';
import {CallToolRequestSchema,ListToolsRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {createArtifactStore} from '../lib/artifacts.mjs';
import {createBridge} from '../lib/bridge.mjs';
import {runInNewContext} from 'node:vm';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const origin = 'https://studio.example';
const workflowRef = {workflow_id:'workflow',prefix:'MF;TF-1',tab_tid:'tab',navigation_path:[]};
const request = {document_id:'doc',workflow_id:'workflow',node_id:'node'};
const tool = 'dock_submodel_access';
const guid = '{ABCDEF01-0000-0000-0000-000000000001}';
const nodeStatuses = {mnsActive:4,mnsVendorMalfunction:5};
const emptyTreeFilters = [
  {getProperty:()=>'text',getValue:()=>''},
  {getId:()=>'description',_value:''},
];

function fixture({kind, absent=false, afterNext, pointFault=false, deactivate=false, beforeConfirm,
  svgOverlay=false, selectionOverlay=false, overlayAction, initiallySelected=true, popupTid='frmSelectVisibilityForm',
  delayedRadio=false, radioInputOnly=false, visibilityFailure, nativeWizardTree=false, lazyBranches=false, treeFilters, searchText='', pickFailure,
  closeDelayMs=0, closeMaskMs=0, maskedWizardRoot=false, extraConfirmMask, loseFirstCloseClicks=false,
  confirmPrefix='msgbox', rejectionPrefix='msgbox', menuTid='mn',
  wizardOpenDelay=0, interruptOpening=false, targetProof, readOnly=false,
  nameError, nodeClass=Object, nodeTypes, nextRefusal, guidReadOnly=true, guidReadOnlyOnInput=false, activateOnMenu=false,
  nativeExecute, hiddenControlInput=false, variableOutput=false, duplicateNodeTid=false}={}) {
  const gestures = [];
  const clickPoints = [];
  let surface = 'graph';
  let selectedVisibility = 0;
  let pendingVisibility;
  let clock = Date.now();
  const elements = [], components = new Map();
  const add = (tid,{parent,when=()=>true,click=()=>{}}={}) => {
    const element = {id:tid,tid,parent,when,classList:{contains:cls=>cls==='x-tab-active'},
      isConnected:true, checkVisibility:when, getAttribute:()=>tid, querySelectorAll:()=>[],
      contains(e){for (;e;e=e.parent) if (e===this) return true;return false;},
      getBoundingClientRect:()=>({x:10,y:10,width:100,height:20,left:10,top:10,right:110,bottom:30}),
      matches:()=>false, closest:()=>null,
      click(){gestures.push(tid);return click();}};
    elements.push(element);
    return element;
  };
  const tab = add('tab');
  const canvas = add(workflowRef.prefix+';ModelForm;cmpDiagram');
  let left=0, failedRestore=false, restoreAttempts=0, revealNode=false;
  Object.defineProperty(canvas,'scrollLeft',{
    get:()=>left, set:value=>{
      if (pointFault==='clamped' || pointFault==='timeout') return;
      if (pointFault && value!==left) revealNode=true;
      if (value===0 && left!==0) {
        restoreAttempts++;
        if (afterNext && !failedRestore) {
          failedRestore=true;
          throw Error('Fixture lost the first viewport restore');
        }
      }
      left=value;
    },
  });
  const svg=add('graph-svg',{parent:canvas});
  const label=duplicateNodeTid?'Калькулятор':'Узел';
  const canvasNode = add(workflowRef.prefix+';Graph;'+label,{parent:svg});
  const overlay=add('node-state-icon',{parent:svg});
  canvasNode.ownerSVGElement=overlay.ownerSVGElement=svg;
  if (pointFault) {
    const left=pointFault==='timeout'?380:-200;
    const top=pointFault===true?280:620;
    canvas.getBoundingClientRect=()=>({x:0,y:0,width:800,height:600,left:0,top:0,right:800,bottom:600});
    canvasNode.getBoundingClientRect=()=>revealNode
      ? {x:380,y:280,width:40,height:40,left:380,top:280,right:420,bottom:320}
      : {left,right:left+40,width:40,top,bottom:top+40,height:40};
  }
  const node = Object.assign(new nodeClass(),{FGuid:'node',FCell:{},FLocked:false,
    data:{Visibility:0,Name:'',Guid:guid.slice(1,-1).toLowerCase(),Status:2,Locked:false},FPorts:[],FLabel:{FRawValue:label}});
  const nodes=[node];
  const cellShapes=new Map([[node.FCell,canvasNode]]);
  const iconNames=[null,'private_ex','internal','public','published'];
  const addVisibilityIcon=(owner,shape)=>{
    const icon=add(shape.tid+';NodeVisibilityIcon',{parent:svg,when:()=>owner.data.Visibility!==0});
    icon.querySelector=selector=>selector==='image'
      ? {getAttribute:()=>'/icons/visibility_'+iconNames[owner.data.Visibility]+'.svg'}:null;
    if (duplicateNodeTid) {
      const child={parent:owner.FCell};
      owner.FCell.children=[child];
      cellShapes.set(child,icon);
    }
  };
  addVisibilityIcon(node,canvasNode);
  if (duplicateNodeTid) {
    const neighborShape=add(canvasNode.tid,{parent:svg});
    const neighbor={FGuid:'neighbor',FCell:{},FLabel:{FRawValue:label},
      data:{Visibility:2,Name:'',Guid:'abcdef01-0000-0000-0000-000000000002'}};
    nodes.unshift(neighbor);
    cellShapes.set(neighbor.FCell,neighborShape);
    addVisibilityIcon(neighbor,neighborShape);
  }
  let selected=initiallySelected?node:null;
  let paintedSelection=selected;
  const controlsOwner=selectionOverlay==='foreign' ? {FCell:{}} : node;
  const controlsEl=add((controlsOwner===node?canvasNode.tid:'other-node')+';NodesControls',{parent:svg});
  controlsEl.ownerSVGElement=svg;
  const actionButton=overlayAction && add(canvasNode.tid+';'+overlayAction,{parent:controlsEl});
  const actionIcon=actionButton && add(actionButton.tid+';Icon',{parent:actionButton});
  if (actionIcon) {
    actionIcon.ownerSVGElement=svg;
    actionIcon.closest=selector=>selector.split(',').includes('[data-tid$=";'+overlayAction+'"]')?actionButton:null;
  }
  if (selectionOverlay) node.FControls={parent:controlsOwner,FCell:{parent:controlsOwner.FCell}};
  const controlsVisible=()=>selectionOverlay && (paintedSelection===node || selectionOverlay==='foreign');
  const graph = {container:canvas,view:{
    getState:cell=>({shape:{node:cell===node.FControls?.FCell?controlsEl:cellShapes.get(cell)}}),
    scale:1,translate:{x:0,y:0}},
    getCellAt:(x,y)=>{
      if (controlsVisible()) return node.FControls.FCell;
      return x===25 && y===10 && svgOverlay!=='foreign-cell'?node.FCell:null;
    },
    getSelectionCells:()=>selected?[selected.FCell]:[],
    clearSelection:()=>{selected=null;}};
  canvas.scrollLeft = 0;
  canvas.scrollTop = 0;
  class ModelForm {}
  const model = Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:nodes},FmxGraph:graph},
    GetOneSelectedNode:()=>selected});
  const pkg = {ReadOnly:readOnly}, workflow = {ParentNode:pkg};
  const card = {Controller:{Node:{data:{node:workflow}},FController:model}};
  const connection = {Connected:true,Session:{},UserName:'worker'};
  const app = {Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:{
    Items:{Workspace:{getActiveTab:()=>card}}, FMapTree:{FServerConnection:connection}}}}};
  const menu = add(menuTid,{when:()=>surface==='menu'});
  model.FNodeContextMenu = {el:{dom:menu},hide:()=>{
    gestures.push('hide context menu');
    surface='graph';
  }};
  const popup = add(popupTid,{when:()=>surface==='visibility' || surface==='name-error'});
  const visibilityController = {FNode:node.data,Items:{RadioGroup:{
    getValue:()=>delayedRadio?{memberVisibility:String(selectedVisibility)}:{Visibility:String(selectedVisibility)},
  }}};
  components.set(popup.id,{el:{dom:popup},Controller:visibilityController});
  const nameField=add(popupTid+';edtName',{parent:popup,when:popup.when});
  const nameInput={value:'',dispatchEvent(){}};
  nameField.querySelector=selector=>selector==='input'?nameInput:null;
  const nameCmp={isDisabled:()=>selectedVisibility<3,getRawValue:()=>nameInput.value,
    getValue:()=>nameInput.value,setValue:value=>{nameInput.value=value;}};
  components.set(nameField.id,nameCmp);
  const guidField=add(popupTid+';edtGUID',{parent:popup,when:popup.when});
  const guidInput={readOnly:guidReadOnly};
  guidField.querySelector=selector=>selector==='input'?guidInput:null;
  if (!guidReadOnlyOnInput) components.set(guidField.id,{readOnly:guidReadOnly});
  const selectVisibility=index=>{
    selectedVisibility=index;
    nameInput.value=index>=3?node.data.Name || (index===4?'CalcData':''):'';
  };
  add(menuTid+';mniNodeVisiblity',{parent:menu,when:menu.when,click:()=>{
    assert.equal(selected,node);
    if (visibilityFailure==='menu') throw Error('Fixture details must stay private');
    surface='visibility';
    selectVisibility(node.data.Visibility);
  }});
  for (const [index,radio] of ['rdoPrivate','rdoPrivateEx','rdoInternal','rdoPublic','rdoPublished'].entries()) {
    const click=()=>{
      if (visibilityFailure) {
        canvas.scrollLeft=50;
        canvas.scrollTop=25;
        if (visibilityFailure==='error') throw Error('Fixture details must stay private');
        return;
      }
      if (delayedRadio) pendingVisibility=index;
      else selectVisibility(index);
    };
    const tid=popupTid+(radioInputOnly?';':';RadioGroup;')+radio;
    const field=add(tid,{parent:popup,when:popup.when,click:radioInputOnly?undefined:click});
    const cmp={getRawValue:()=>selectedVisibility===index};
    if (radioInputOnly) {
      const input=add(tid+';InputEl',{parent:field,when:popup.when,click});
      cmp.inputEl={dom:input};
    }
    components.set(field.id,cmp);
    visibilityController.Items[radio]=cmp;
  }
  add(popupTid+';Toolbar;btnApply',{parent:popup,when:popup.when,click:()=>{
    assert.equal(pendingVisibility,undefined);
    if (nameError) {
      canvas.scrollLeft=50;
      canvas.scrollTop=25;
      surface='name-error';
      return;
    }
    node.data.Visibility=selectedVisibility;
    node.data.Name=nameInput.value;
    surface='graph';
  }});
  add(popupTid+';Toolbar;btnCancel',{parent:popup,when:popup.when,click:()=>{surface='graph';}});
  const targetPath = [kind==='reference'?'Родительский модуль':'Узлы в текущем модуле',nativeWizardTree?'Подмодель':'Очистка'];
  const wizardTid = workflowRef.prefix+';WizrdMCF';
  const wizardRoot = add(wizardTid,{when:()=>surface==='wizard' || surface==='done' || surface==='confirm' && (!pickFailure || closeDelayMs>0)});
  let maskUntil=0;
  const mask=add('loading-mask',{when:()=>clock<maskUntil});
  const closeClicks=[], confirmClicks=[];
  let confirmAt;
  const confirm = add('msgbox',{when:()=>surface==='confirm' && clock>=confirmAt});
  if (confirmPrefix!=='msgbox') confirm.getAttribute=()=>null;
  confirm.innerText='Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет';
  const extraMaskVisible=()=>confirm.when() && clock<confirmAt+480;
  const confirmMask=extraConfirmMask && add(extraConfirmMask,{
    parent:extraConfirmMask==='x-mask-msg'?wizardRoot:undefined,when:extraMaskVisible,
  });
  wizardRoot.matches=selector=>selector==='.bg-mask-message:not(.x-mask):not(.x-mask-msg)'
    && maskedWizardRoot && confirm.when();
  const nativeRefusal=nextRefusal==='native-forbidden';
  const refusalClicks=[];
  const validation=add('msgbox-validation',{when:()=>surface==='name-error'
    || (nativeRefusal || nextRefusal==='forbidden') && nextClicked});
  if (nativeRefusal) {
    validation.innerText='Переход запрещен\nВыполнение компонента Подмодель не разрешено\nOK';
  } else {
    const title=add(rejectionPrefix+';p.h;p.t',{parent:validation,when:validation.when});
    title.textContent='Переход запрещен';
    const message=add(rejectionPrefix+';cnt;cnt;cmp',{parent:validation,when:validation.when});
    message.textContent=nameError??'Выполнение компонента Очистка не разрешено';
  }
  const refusalOk=add(nativeRefusal?'native-error-ok':rejectionPrefix+';tlb;ok',{parent:validation,when:validation.when,click:()=>{
    refusalClicks.push(clock);
    if (nativeRefusal && refusalClicks.length===1) return;
    nextClicked=false;
    if (surface==='name-error') surface='visibility';
  }});
  const inputCount=nativeExecute?2:1;
  const outputSubtypes=variableOutput?[1,3]:nativeExecute || nativeWizardTree?[1]:[1,1];
  const outputCount=outputSubtypes.length;
  const portCount=count=>Promise.resolve({Count:Promise.resolve(count)});
  const targetComponent=targetProof==='missing'?undefined:{nativeId:1};
  const baseComponent=targetProof==='missing'?undefined:{nativeId:targetProof==='foreign'?2:1};
  let targetComparisons=0;
  const target = {Component:targetComponent,InputPorts:{Count:1},OutputPorts:{Count:outputCount}};
  if (kind==='execute') Object.assign(target,{
    Component:Promise.resolve(targetComponent),
    InputPorts:portCount(inputCount),
    OutputPorts:portCount(outputCount),
  });
  const socketDefs=names=>Promise.resolve({
    Count:Promise.resolve(names.length),
    Items:async index=>({Name:Promise.resolve(names[index])}),
  });
  const referencedVendor={
    Guid:Promise.resolve(guid.slice(1,-1).toLowerCase()),
    BaseComponent:Promise.resolve(baseComponent),
    InputSocketDefs:nativeExecute==='vendor'
      ? socketDefs(['DataSource','ControlVariables','Variables','BaseNode']) : portCount(1),
    OutputSocketDefs:nativeExecute==='vendor'?socketDefs(['DataSource']):portCount(0),
  };
  node.data.Component=kind==='reference'?{Engine:{}}:{};
  const formClass = class WizardModelComponentForm {};
  const wizardClass = kind==='execute'?class ExecNodeComponentWizard {}:class ReferenceNodeComponentWizard {};
  const wizard = Object.assign(new wizardClass(),{FTreeViewPrepared:nativeWizardTree?undefined:true, Items:{}});
  const form = Object.assign(new formClass(),{FModelNode:node.data,FView:{el:{dom:wizardRoot}},
    FWizardItems:{FItems:[{FWizard:wizard}]}});
  const pane = add(wizardTid+';'+wizardClass.name+';pnlNodesTree',{parent:wizardRoot,when:()=>surface==='wizard'});
  const searchFields=[
    Object.assign(add(wizardTid+';txtTextFilter',{parent:pane,when:pane.when}),{type:'text',value:''}),
    Object.assign(add(wizardTid+';txtDescriptionFilter',{parent:pane,when:pane.when}),{type:'search',value:searchText}),
  ];
  for (const [index,field] of searchFields.entries()) {
    components.set(field.id,{
      getValue:()=>field.value,
      setValue:value=>{
        if (closeMaskMs && field.value && !value) {
          maskUntil=clock+closeMaskMs;
          canvas.scrollLeft=40;
        }
        field.value=value;
        pendingFilter={at:clock+240,index,value};
      },
    });
  }
  wizardRoot.querySelectorAll=selector=>selector==='input'?searchFields:[];
  const treeElement=nativeWizardTree?add('tree-panel',{parent:pane,when:pane.when}):pane;
  const row = add('row',{parent:treeElement});
  const record = {data:{text:nativeWizardTree?' <span>Подмодель</span> ':targetPath[1],DisplayName:targetPath[1],
    checked:false,target,modelNode:target},childNodes:[],isLoaded:()=>true,isExpanded:()=>true};
  if (nativeExecute==='vendor') record.data.vendor=referencedVendor;
  let expanded=!nativeWizardTree, loaded=!nativeWizardTree, rowRendered=!nativeWizardTree;
  let renderRequested=false, checkRequested=false, pendingFilter;
  let branchReadyAt;
  const expansions=[];
  const branch = {data:{text:targetPath[0]},childNodes:absent||!loaded?[]:[record],
    isLoaded:()=>loaded,isExpanded:()=>expanded,isLoading:()=>!lazyBranches&&expanded&&!loaded};
  const emptyBranch={data:{text:'Пустая ветка'},childNodes:[],
    isLoaded:()=>false,isExpanded:()=>false,isLoading:()=>false};
  const packageRoot = {data:{root:true},childNodes:lazyBranches?[emptyBranch,branch]:[branch],
    isLoaded:()=>true,isExpanded:()=>true};
  const root = {childNodes:nativeWizardTree?[packageRoot]:[branch],isLoaded:()=>true,isExpanded:()=>true};
  const grid = {el:{dom:treeElement}, getStore:()=>({getRoot:()=>root,isLoading:()=>false,
    isFiltered:()=>Boolean(treeFilters?.length),getFilters:()=>({items:treeFilters})}),
    getView:()=>({
      getNode:r=>r===record&&rowRendered?row:null,
      getRecord:()=>{
        if (pickFailure==='target_disappears' && record.data.checked) branch.childNodes=[];
        return record;
      },
    }),getChecked:()=>record.data.checked?[record]:[],
    expandNode:row=>{
      if (!lazyBranches) {expanded=true; return;}
      expansions.push(row.data.text);
      if (row===branch) branchReadyAt??=clock+240;
    },
    ensureVisible:()=>{renderRequested=true;}};
  wizard.Items.pnlNodesTree=nativeWizardTree?{el:{dom:pane},query:selector=>selector==='treepanel'?[grid]:[]}:grid;
  components.set(pane.id,wizard.Items.pnlNodesTree);
  let wizardOpensAt;
  const showWizard=()=>{
    wizardOpensAt=undefined;
    surface='wizard';
    const nodeOwner={ParentNode:{FGuid:'node',FModelNode:node.data,ParentNode:workflow}};
    card.Controller={Node:{data:{node:pickFailure==='wizard_binding'?workflow:nodeOwner}},FController:form};
  };
  add(menuTid+';mniSetupNode',{parent:menu,when:menu.when,click:()=>{
    if (deactivate) {
      surface='deactivate';
      if (beforeConfirm) {
        canvas.scrollLeft=50;
        canvas.scrollTop=25;
      }
      if (beforeConfirm==='error') throw Error('Fixture interrupted the setup menu after opening the prompt');
      return;
    }
    if (node.data.Status===nodeStatuses.mnsActive) node.data.Status=2;
    if (wizardOpenDelay) {
      surface='graph';
      wizardOpensAt=clock+wizardOpenDelay;
      if (interruptOpening) throw Error('Fixture interrupted the setup click');
    } else showWizard();
  }});
  const checkbox=add('colText_Root>'+targetPath.join('>')+';TreeCheckbox',
    {parent:row,when:pane.when,click:()=>{
      if (pickFailure==='checked_not_updated') return;
      if (nativeWizardTree) checkRequested=true;
      else record.data.checked=true;
    }});
  row.querySelectorAll=selector=>selector==='[data-tid$=";TreeCheckbox"]'?[checkbox]:[];
  const close=()=>{
    confirmAt=undefined;
    node.FLocked=false;
    surface='graph';
    card.Controller={Node:{data:{node:workflow}},FController:model};
  };
  const ports=(subtypes,direction)=>subtypes.map(FSubType=>({FType:direction,FSubType}));
  let nextClicked=false;
  add(wizardTid+';btnNext',{parent:wizardRoot,when:pane.when,click:()=>{
    assert.equal(record.data.checked,true);
    if (nextRefusal) {
      nextClicked=true;
      canvas.scrollLeft=40;
      return;
    }
    if (kind==='execute') node.data.Component.ReferencedVendor=Promise.resolve(referencedVendor);
    else node.data.Component.Engine.ReferencedNode=target;
    if (nativeExecute || hiddenControlInput) {
      node.data.InputPorts=portCount(inputCount);
      node.data.OutputPorts=portCount(outputCount);
    }
    // Calculator inputs are DataSource (1), Input_ControlVar (4), Variables (3).
    const inputSubtypes=nativeExecute?[1,4,3]:kind==='reference'?[]:hiddenControlInput?[1,4]:[1];
    node.FPorts=[{FCollection:[...ports(inputSubtypes,0),...ports(outputSubtypes,1)]}];
    surface='done';
    if (afterNext) {canvas.scrollLeft=400; afterNext();}
  }});
  add(wizardTid+';btnDone',{parent:wizardRoot,when:()=>surface==='done',click:close});
  add(wizardTid+';btnClose',{parent:wizardRoot,when:wizardRoot.when,click:()=>{
    closeClicks.push({at:clock,masked:mask.when()});
    if (mask.when() || loseFirstCloseClicks && closeClicks.length===1) return;
    confirmAt??=clock+closeDelayMs;
    surface='confirm';
    if (loseFirstCloseClicks) maskUntil=clock+240;
  }});
  const yes=add(confirmPrefix+';tlb;yes',{parent:confirm,when:confirm.when,click:()=>{
    const blocked=mask.when() || Boolean(confirmMask?.when());
    confirmClicks.push({at:clock,masked:blocked});
    if (blocked || loseFirstCloseClicks && confirmClicks.length===1) return;
    close();
  }});
  yes.innerText='Да';
  let deactivateDialog=null;
  let cancelBlocked=beforeConfirm==='pending';
  if (deactivate) {
    deactivateDialog=add('msgbox-deactivate',{when:()=>surface==='deactivate'});
    deactivateDialog.innerText='Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет';
    const confirmClick=yes.click.bind(yes);
    const answerVisible=()=>surface==='confirm'||surface==='deactivate';
    yes.when=yes.checkVisibility=answerVisible;
    yes.closest=()=>surface==='deactivate' && (beforeConfirm==='timeout' || beforeConfirm==='pending')?yes:null;
    yes.click=function(){
      if (surface!=='deactivate') return confirmClick();
      gestures.push(yes.tid);
      showWizard();
    };
    Object.defineProperty(yes,'parent',{configurable:true,get:()=>surface==='deactivate'?deactivateDialog:confirm});
    const no=add(confirmPrefix+';tlb;no',{parent:deactivateDialog,when:()=>surface==='deactivate',click:()=>{
      throw Error('Clicked «Да, больше не спрашивать», which confirms deactivation and disables future warnings');
    }});
    no.innerText='Да, больше не спрашивать';
    const cancel=add(confirmPrefix+';tlb;cancel',{parent:deactivateDialog,when:()=>surface==='deactivate',click:close});
    cancel.innerText='Нет';
    cancel.closest=()=>cancelBlocked?cancel:null;
  }
  const document = {
    querySelectorAll(selector){
      const visible=elements.filter(e=>e.when());
      if (selector==='.bg-mask-message,.x-mask-msg') return [
        ...(mask.when()?[mask]:[]),
        ...(maskedWizardRoot && confirm.when()?[wizardRoot]:[]),
        ...(confirmMask?.when()?[confirmMask]:[]),
      ];
      if (selector.includes('[role="dialog"]')) return [
        ...(nativeWizardTree && wizardRoot.when()?[wizardRoot]:[]),
        ...(surface==='name-error'?[popup,validation]:surface==='visibility'?[popup]
          :surface==='confirm'?[confirm]:surface==='deactivate'&&deactivateDialog?[deactivateDialog]:[]),
        ...(surface!=='name-error' && validation.when()?[validation]:[]),
      ];
      return [...new Set(selector.split(',').flatMap(part=>{
        const match = part.match(/^\[data-tid(\^|\$)?=(.*)\]$/);
        if (!match) return [];
        const value = JSON.parse(match[2]);
        return visible.filter(e=>{
          const tid=e.getAttribute('data-tid');
          return match[1]==='^'?tid?.startsWith(value):match[1]==='$'?tid?.endsWith(value):tid===value;
        });
      }))];
    },
    elementFromPoint:(x,y)=>{
      if (pointFault && revealNode) return canvas;
      if (controlsVisible() && actionIcon && x===60 && y===20) return actionIcon;
      if (controlsVisible()) return selectionOverlay==='sibling-svg'?overlay:controlsEl;
      return svgOverlay?overlay:canvasNode;
    },
  };
  const receipt = {phase:'verified', workflowId:'workflow', tab, packageNode:pkg,
    request:JSON.stringify({session:'session'}), stepWorkflowNode:workflow,
    stepSession:{account:'worker',connection,nativeSession:connection.Session}};
  const preparation = {id:'doc',document,receipts:new Map([['prepare',receipt]])};
  const metadata={sessionId:'session',workspaceReady:true,workflowRef,client:'test',
    clientRevision:'d'.repeat(64),skillRevision:'a'.repeat(64),targetIdentity:{loginom_build:'7.4.2'},
    workspacePreparation:{operation_id:'prepare',attempted:true,identity:'{"intent":"new_draft"}',
      state:{status:'READY',document_id:'doc',workflow_ref:workflowRef,created_draft:true,
        loginom_account:'worker',package_ref:{read_only:readOnly,persisted:false,path:null},target:{loginom_build:'7.4.2'}}}};
  const browser = {document,Event:class Event {},cast:value=>value,location:{origin,pathname:'/app/'},
    mx:{node:nodeTypes},
    bg:{app,TBGModelNodeStatus:nodeStatuses,TBGMemberVisibility:{mvPrivate:0,mvProtected:1,mvInternal:2,mvPublic:3,mvPublished:4}},
    Ext:{getCmp:id=>components.get(id)},
    innerWidth:1000,innerHeight:1000,getComputedStyle:()=>({display:'block',visibility:'visible'}),
    Date:{now:()=>clock},__loginomDockPreparationV1:preparation};
  if (nativeRefusal) {
    browser.bg.ext={errormessage:{ErrorMsg:{FInstance:{FMessageBox:{
      el:{dom:validation},getButton:name=>name==='ok'?{el:{dom:refusalOk}}:undefined,
    }}}}};
  }
  if (kind==='execute') {
    const execType=Symbol('IBGExecNodeComponent'), vendorType=Symbol('IBGDerivedModelComponentVendor');
    Object.assign(browser.bg,{
      IBGExecNodeComponent:execType,
      IBGDerivedModelComponentVendor:vendorType,
      ObjectEqualsCached:()=>{throw Error('Studio cached comparison failed');},
      async ObjectEquals(base,selected) {
        targetComparisons++;
        assert.equal(base,baseComponent);
        assert.equal(selected,targetComponent);
        if (targetProof==='unproved') return 1;
        if (targetProof==='rejected' && targetComparisons===1) throw Error('Studio comparison failed');
        return base?.nativeId===selected?.nativeId;
      },
    });
    browser.cast=async (value,type)=>{
      assert.equal(type,value===node.data.Component?execType:vendorType);
      return value;
    };
  }
  let waitedMs=0;
  const page = {
    evaluate:async expression=>runInNewContext(expression,browser),
    mouse:{click:async(x,y,options)=>{
      clickPoints.push([x,y]);
      assert.equal(options?.button,'right');
      gestures.push('context menu');
      if (controlsVisible()) return;
      surface='menu';
      if (activateOnMenu) node.data.Status=nodeStatuses.mnsActive;
      if (svgOverlay) assert.deepEqual([x,y],[35,20]);
    }},
    waitForTimeout:async ms=>{
      clock+=ms;
      waitedMs+=ms;
      if (wizardOpensAt!==undefined) {
        node.FLocked=true;
        if (clock>=wizardOpensAt) showWizard();
      }
      if (surface==='menu') selected=node;
      paintedSelection=selected;
      if (lazyBranches && branchReadyAt!==undefined && clock>=branchReadyAt) {
        expanded=true;
        if (!absent) branch.childNodes.push(record);
        branchReadyAt=undefined;
      }
      if (!lazyBranches && expanded && !loaded) {
        loaded=true;
        if (!absent) branch.childNodes.push(record);
      }
      if (renderRequested) rowRendered=true;
      if (checkRequested) record.data.checked=true;
      if (pendingFilter && clock>=pendingFilter.at) {
        record.data.visible=(!searchFields[0].value || targetPath[1].includes(searchFields[0].value))
          && (!searchFields[1].value || 'эталонное описание'.includes(searchFields[1].value));
        pendingFilter=undefined;
      }
      if (pendingVisibility!==undefined) {
        selectVisibility(pendingVisibility);
        pendingVisibility=undefined;
      }
    },
  };
  const execute=async code=>{
    clock=Date.now();
    if (code.includes('function workspaceUiCapability(')) return {
      action_key:'workspace.observe',action_revision:'1',operation_id:'observed',phase:'observed',
      status:'SUCCEEDED',effect_possible:false,error:null,trace:[],
      output:{origin,loginom_build:'7.4.2',authenticated:true,workflow_ref:workflowRef,ui:{elements:[]}},
    };
    return structuredClone(await runInNewContext(code,{Date:{now:()=>clock}})(page));
  };
  const runtime = createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},
    studioWorkspace:{metadata,loginomUrl:origin+'/app/'},execute});
  return {runtime,gestures,node,targetPath,canvas,metadata,execute,clickPoints,getSurface:()=>surface,
    mouseClicks:()=>clickPoints.length,restoreAttempts:()=>restoreAttempts,waitedMs:()=>waitedMs,
    targetComparisons:()=>targetComparisons,searchFields,expansions,closeClicks,confirmClicks,refusalClicks,
    isValidationOpen:validation.when,
    enableDeactivationCancel:()=>{cancelBlocked=false;},
    run:parameters=>runtime.runStudioOp(findStudioOp(tool),
      Object.fromEntries(Object.entries({...request,...parameters}).filter(([,value])=>value!==undefined)))};
}

async function withCli(t, ui, body, {expectPending=false}={}) {
  const directory=await mkdtemp(join(tmpdir(),'studio-submodel-access-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  let packageCloseCount=0;
  browser.setRequestHandler(CallToolRequestSchema,async ({params})=>{
    const code=params.arguments.code;
    assert.doesNotMatch(code,/"action_key":"package\.save_(checkpoint|as)"/);
    let value;
    if (code.includes('function closeOwnedPackage(')) {
      assert.equal(ui.getSurface(),'graph');
      assert.equal(ui.canvas.scrollLeft,0);
      assert.equal(ui.canvas.scrollTop,0);
      assert.match(code,/"unsavedDraft":true/);
      const discard=code.match(/"cliDiscard":"(require_clean|no_mutations|unsaved_mutations)"/)?.[1];
      packageCloseCount++;
      value={version:1,session_id:'session',document_id:'doc',account:'worker',package_path:null,
        status:'SUCCEEDED',reason:null,package_closed:true,logged_out:true,packages_before:1,packages_after:0,
        unsaved_changes_discarded:discard!=='require_clean',
        unsaved_mutations_discarded:discard==='unsaved_mutations'};
    } else value=await ui.execute(code);
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  await browser.connect(serverTransport);
  const bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
    loginomUrl:origin+'/app/',stateDir:directory,closeSavedPackageOnShutdown:true,
    actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
    {directory,metadata:ui.metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},
    {browserTransport});
  t.after(()=>bridge.close());
  const client=new Client({name:'studio-agent',version:'1'});
  t.after(()=>client.close());
  const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
  const call=(name,args)=>client.callTool({name,arguments:args});
  await body({call,bridge});
  assert.equal(bridge.hasUnsettledWork(),expectPending);
  const closed=await bridge.close();
  assert.equal(closed.browser_transport_closed,true);
  if (expectPending) {
    assert.equal(closed.package_cleanup.status,'BLOCKED');
    assert.equal(closed.package_cleanup.reason,'AMBIGUOUS_OPERATION');
    assert.equal(packageCloseCount,0);
  } else {
    assert.equal(closed.package_cleanup.status,'SUCCEEDED',JSON.stringify(closed));
    assert.equal(packageCloseCount,1);
  }
}

test('SCN-40 reads a node or the whole read-only canvas without opening a dialog', async () => {
  const {gestures,run}=fixture({readOnly:true});
  const fields={node_id:'node',modifier:'private',name:'',name_editable:false,guid,visibility_icon:null,
    is_derived_instance:false,supports_visibility:true};
  const one=await run({operation_id:'read-one',kind:'read'});
  assert.equal(one.status,'SUCCEEDED');
  assert.deepEqual(one.output,{...request,...fields,kind:'read',package_saved:false});
  const all=await run({operation_id:'read-all',kind:'read',node_id:undefined});
  assert.equal(all.status,'SUCCEEDED');
  assert.deepEqual(all.output.nodes,[{...fields,label:'Узел'}]);
  const absent=await run({operation_id:'read-absent',kind:'read',node_id:'absent'});
  assert.equal(absent.status,'NOT_APPLIED');
  assert.equal(absent.error.code,'SUBMODEL_NODE_NOT_FOUND');
  assert.deepEqual(gestures,[]);
});

test('SCN-40 distinguishes derived instances from execute and loop nodes in the native hierarchy', async () => {
  class InheritedNode {}
  class GenericInheritedNode extends InheritedNode {}
  class ExecuteNode extends InheritedNode {}
  class LoopNode extends InheritedNode {}
  const nodeTypes={InheritedNode,GenericInheritedNode,ExecuteNode,LoopNode};
  for (const [nodeClass,expected] of [
    [InheritedNode,true],[GenericInheritedNode,true],[ExecuteNode,false],[LoopNode,false],
  ]) {
    const ui=fixture({nodeClass,nodeTypes});
    const result=await ui.run({operation_id:'read-native-class',kind:'read'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.is_derived_instance,expected,nodeClass.name);
  }
});

test('SCN-40 changes the native modifier through the menu under a sibling SVG overlay', async () => {
  const {gestures,node,run}=fixture({svgOverlay:true});
  for (const [modifier,native] of [['protected',1],['internal',2],['private',0]]) {
    const result=await run({operation_id:modifier,kind:'visibility',modifier});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.modifier,modifier);
    assert.equal(result.output.package_saved,false);
    assert.equal(node.data.Visibility,native);
  }
  assert.equal(gestures.filter(tid=>tid==='mn;mniNodeVisiblity').length,3);
  assert.equal(gestures.filter(tid=>/save/i.test(tid)).length,0);
  const count=gestures.length;
  for (const modifier of ['Открытый','Опубликованный'])
    await assert.rejects(run({operation_id:'out-of-scope',kind:'visibility',modifier}),/modifier/);
  assert.equal(gestures.length,count);
});

test('SCN-48 applies names and case-only renames and verifies GUID and canvas icon', async () => {
  const {gestures,run}=fixture({delayedRadio:true});
  const changes=[
    [{modifier:'published'},'CalcData','private',''],
    [{modifier:'published',name:'calcData'},'calcData','published','CalcData'],
    [{modifier:'public'},'calcData','published','calcData'],
    [{modifier:'public',name:''},'','public','calcData'],
    [{modifier:'protected'},'','public',''],
  ];
  for (const [i,[args,name,previous_modifier,previous_name]] of changes.entries()) {
    const result=await run({operation_id:'modify-'+i,kind:'visibility',...args});
    const icon=args.modifier==='protected'?'private_ex':args.modifier;
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output,{...request,kind:'visibility',modifier:args.modifier,name,guid,
      visibility_icon:'visibility_'+icon+'.svg',name_editable:args.modifier!=='protected',previous_modifier,
      previous_name,package_saved:false});
  }
  const count=gestures.length;
  const repeated=await run({operation_id:'same',kind:'visibility',modifier:'protected'});
  assert.equal(repeated.effect_possible,false);
  assert.equal(gestures.length,count);
});

test('SCN-48 verifies each visibility icon when two nodes share a canvas data-tid', async () => {
  const {run}=fixture({duplicateNodeTid:true});
  for (const [modifier,icon] of [['public','visibility_public.svg'],['private',null]]) {
    const changed=await run({operation_id:modifier,kind:'visibility',modifier});
    assert.equal(changed.status,'SUCCEEDED',JSON.stringify(changed));
    assert.equal(changed.output.visibility_icon,icon);

    const read=await run({operation_id:'read-'+modifier,kind:'read',node_id:undefined});
    assert.equal(read.status,'SUCCEEDED',JSON.stringify(read));
    assert.deepEqual(read.output.nodes.map(n=>[n.node_id,n.modifier,n.visibility_icon]),[
      ['neighbor','internal','visibility_internal.svg'],
      ['node',modifier,icon],
    ]);
  }
});

test('SCN-48 cancels an access form with an editable GUID before changing the modifier', async () => {
  const ui=fixture({guidReadOnly:false});
  const result=await ui.run({operation_id:'editable-guid',kind:'visibility',modifier:'protected'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SUBMODEL_GUID_NOT_READ_ONLY');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(ui.node.data.Visibility,0);
  assert.equal(ui.gestures.some(tid=>tid.endsWith(';btnApply')),false);
  assert.equal(ui.gestures.at(-1),'frmSelectVisibilityForm;Toolbar;btnCancel');
  assert.equal(ui.getSurface(),'graph');
});

test('SCN-48 accepts a GUID protected by the DOM input readOnly flag', async () => {
  const ui=fixture({guidReadOnlyOnInput:true});
  const result=await ui.run({operation_id:'readonly-guid',kind:'visibility',modifier:'protected'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.output.guid,guid);
});

test('SCN-48 rejects local names, empty published names and system boundary edits before clicking', async () => {
  const {run,gestures}=fixture({nodeClass:class VariablesNode {}});
  const read=await run({operation_id:'boundary-read',kind:'read'});
  assert.equal(read.output.supports_visibility,false);
  const result=await run({operation_id:'boundary',kind:'visibility',modifier:'public'});
  assert.equal(result.status,'NOT_APPLIED');
  assert.equal(result.error.code,'SUBMODEL_ACCESS_UNSUPPORTED_NODE');
  await assert.rejects(run({operation_id:'local-name',kind:'visibility',modifier:'internal',name:''}),
    /ACCESS_NAME_NOT_ALLOWED_FOR_LOCAL_MODIFIER/);
  assert.deepEqual(gestures,[]);
  const ordinary=fixture();
  const empty=await ordinary.run({operation_id:'empty-published',kind:'visibility',modifier:'published',name:''});
  assert.equal(empty.status,'NOT_APPLIED');
  assert.equal(empty.error.code,'ACCESS_PUBLISHED_NAME_REQUIRED');
  assert.equal(empty.effect_possible,false);
  assert.equal(empty.cleanup_complete,true);
  assert.deepEqual(ordinary.gestures,[]);
});

for (const [code,nameError] of [
  ['ACCESS_PUBLISHED_NAME_REQUIRED','Не задано имя опубликованного узла'],
  ['ACCESS_INVALID_IDENTIFIER','Имя «123 bad!» не является правильным идентификатором'],
  ['ACCESS_NAME_DUPLICATE_IN_SCOPE','Элемент с именем «Score» уже существует'],
  ['ACCESS_PUBLISHED_NAME_DUPLICATE','Пакет уже содержит опубликованный узел с именем «Score»'],
]) {
  test('SCN-48 cancels the form after '+code+' and keeps the original node state', async () => {
    const radioInputOnly=code==='ACCESS_INVALID_IDENTIFIER';
    const ui=fixture({nameError,radioInputOnly});
    const result=await ui.run({operation_id:'invalid',kind:'visibility',modifier:'published',
      name:radioInputOnly?'123 bad!':'x y'});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.deepEqual(result.error,{code,message:nameError});
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(ui.node.data.Visibility,0);
    assert.equal(ui.node.data.Name,'');
    assert.equal(ui.canvas.scrollLeft,0);
    assert.equal(ui.canvas.scrollTop,0);
    assert.equal(ui.getSurface(),'graph');
    assert.deepEqual(ui.gestures.slice(-3),['frmSelectVisibilityForm;Toolbar;btnApply','msgbox;tlb;ok',
      'frmSelectVisibilityForm;Toolbar;btnCancel']);
  });
}

for (const [nextRefusal,code] of [['forbidden','SUBMODEL_EXEC_FORBIDDEN'],['stalled','SUBMODEL_TARGET_UNAVAILABLE']]) {
  test('SCN-41 closes the target-selection page after '+code, async () => {
    const ui=fixture({kind:'execute',nextRefusal});
    const result=await ui.run({operation_id:'rejected-next',kind:'execute',target_path:ui.targetPath});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,code);
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(ui.gestures.filter(tid=>tid.endsWith(';btnNext')).length,1);
    assert.equal(ui.gestures.some(tid=>tid.endsWith(';btnDone')),false);
    assert.equal(ui.gestures.includes('msgbox;tlb;ok'),nextRefusal==='forbidden');
    assert.equal(ui.getSurface(),'graph');
    assert.equal(ui.canvas.scrollLeft,0);
    if (nextRefusal==='stalled') assert.ok(ui.waitedMs()>=2500 && ui.waitedMs()<4000);
  });
}

test('SCN-48 cancels the form after an indexed duplicate published name rejection', async () => {
  const nameError='Пакет уже содержит опубликованный узел с именем «Score»';
  const ui=fixture({nameError,rejectionPrefix:'msgbox-1'});
  const result=await ui.run({operation_id:'indexed-duplicate-name',kind:'visibility',modifier:'published',name:'Score'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.deepEqual(result.error,{code:'ACCESS_PUBLISHED_NAME_DUPLICATE',message:nameError});
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,false);
  assert.equal(ui.node.data.Visibility,0);
  assert.equal(ui.node.data.Name,'');
  assert.ok(ui.gestures.includes('msgbox-1;tlb;ok'));
  assert.equal(ui.getSurface(),'graph');
});

test('ACCESS-82 closes the masked wizard after an indexed execute refusal', async () => {
  const ui=fixture({kind:'execute',nativeWizardTree:true,nextRefusal:'forbidden',rejectionPrefix:'msgbox-1',maskedWizardRoot:true});
  const result=await ui.run({operation_id:'indexed-execute-refusal',kind:'execute',target_path:ui.targetPath});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.deepEqual(result.error,{code:'SUBMODEL_EXEC_FORBIDDEN',message:'Выполнение компонента Очистка не разрешено'});
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,false);
  assert.ok(ui.gestures.includes('msgbox-1;tlb;ok'));
  assert.equal(ui.isValidationOpen(),false);
  assert.equal(ui.getSurface(),'graph');
});

test('ACCESS-82 dismisses the native ErrorMsg refusal and closes the masked wizard', async () => {
  const ui=fixture({kind:'execute',nativeWizardTree:true,nextRefusal:'native-forbidden',maskedWizardRoot:true});
  const result=await ui.run({operation_id:'native-execute-refusal',kind:'execute',target_path:ui.targetPath});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.deepEqual(result.error,{code:'SUBMODEL_EXEC_FORBIDDEN',message:'Выполнение компонента Подмодель не разрешено'});
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(ui.refusalClicks.length,2);
  assert.ok(ui.refusalClicks[1]-ui.refusalClicks[0]>=1200);
  assert.equal(ui.isValidationOpen(),false);
  assert.equal(ui.getSurface(),'graph');
  assert.equal(ui.canvas.scrollLeft,0);
  assert.equal(ui.gestures.some(tid=>/btnDone|btnExecute|save/i.test(tid)),false);
});

test('SCN-41 closes the wizard if the checked target disappears before apply', async () => {
  const ui=fixture({kind:'reference',pickFailure:'target_disappears'});
  const result=await ui.run({operation_id:'target-disappears',kind:'reference',target_path:ui.targetPath});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SUBMODEL_TARGET_NOT_VISIBLE');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.ok(ui.gestures.some(tid=>tid.endsWith(';TreeCheckbox')));
  assert.ok(ui.gestures.some(tid=>tid.endsWith(';btnClose')));
  assert.equal(ui.gestures.some(tid=>tid.endsWith(';btnNext') || tid.endsWith(';btnDone')),false);
  assert.equal(ui.getSurface(),'graph');
});

test('SCN-41 lists filtered targets and closes the wizard without applying settings', async () => {
  const ui=fixture({kind:'reference',nativeWizardTree:true});
  const first=await ui.run({operation_id:'list-matching',kind:'list_targets',wizard:'reference',
    text_filter:'Подм',description_filter:'эталонное'});
  assert.equal(first.status,'SUCCEEDED',JSON.stringify(first));
  assert.deepEqual(first.output.targets,[{path:ui.targetPath,text:ui.targetPath.at(-1),selectable:true}]);
  const second=await ui.run({operation_id:'list-hidden',kind:'list_targets',wizard:'reference',description_filter:'Пропустить'});
  assert.equal(second.status,'SUCCEEDED',JSON.stringify(second));
  assert.deepEqual(second.output.targets,[]);
  assert.equal(second.effect_possible,false);
  assert.equal(second.cleanup_complete,true);
  assert.equal(ui.getSurface(),'graph');
  assert.deepEqual(ui.searchFields.map(field=>field.value),['','']);
  assert.equal(ui.gestures.some(tid=>tid.endsWith(';btnNext') || tid.endsWith(';btnDone') || tid.endsWith(';TreeCheckbox')),false);
});

test('SCN-41 lists targets from a lazy tree with an empty branch using one expansion per branch', async () => {
  const ui=fixture({kind:'reference',nativeWizardTree:true,lazyBranches:true});
  const result=await ui.run({operation_id:'list-lazy',kind:'list_targets',wizard:'reference'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.targets,[{path:ui.targetPath,text:ui.targetPath.at(-1),selectable:true}]);
  assert.deepEqual(ui.expansions,['Пустая ветка',ui.targetPath[0]]);
  assert.ok(ui.waitedMs()>=1500 && ui.waitedMs()<3000);
  assert.equal(ui.getSurface(),'graph');
});

test('SCN-41 picks the exact target in a lazy tree using one expansion', async () => {
  const ui=fixture({kind:'reference',nativeWizardTree:true,lazyBranches:true});
  const result=await ui.run({operation_id:'reference-lazy',kind:'reference',target_path:ui.targetPath});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(ui.expansions,[ui.targetPath[0]]);
  assert.equal(ui.getSurface(),'graph');
});

test('SCN-41 waits for loading masks and retries lost wizard dismissal clicks', async () => {
  const ui=fixture({kind:'reference',closeMaskMs:240,loseFirstCloseClicks:true});
  const result=await ui.run({operation_id:'list-close-retry',kind:'list_targets',wizard:'reference',text_filter:'Очистка'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  for (const clicks of [ui.closeClicks,ui.confirmClicks]) {
    assert.deepEqual(clicks.map(click=>click.masked),[false,false]);
    assert.ok(clicks[1].at-clicks[0].at>=1200);
  }
  assert.equal(ui.getSurface(),'graph');
  assert.equal(ui.canvas.scrollLeft,0);
});

for (const extraConfirmMask of [undefined,'x-mask-msg','bg-mask-message']) {
  test('SCN-41 confirms close with a masked wizard root and '+(extraConfirmMask??'no extra mask'), async () => {
    const ui=fixture({kind:'reference',nativeWizardTree:true,maskedWizardRoot:true,extraConfirmMask});
    const result=await ui.run({operation_id:'list-masked-root',kind:'list_targets',wizard:'reference'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.effect_possible,false);
    assert.deepEqual(ui.confirmClicks.map(click=>click.masked),[false]);
    assert.equal(ui.getSurface(),'graph');
  });
}

test('SCN-41 closes the masked execute wizard with an indexed confirmation', async () => {
  const ui=fixture({kind:'execute',nativeWizardTree:true,maskedWizardRoot:true,confirmPrefix:'msgbox-1'});
  const result=await ui.run({operation_id:'list-indexed-confirm',kind:'list_targets',wizard:'execute'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,false);
  assert.deepEqual(ui.confirmClicks.map(click=>click.masked),[false]);
  assert.equal(ui.getSurface(),'graph');
});

for (const confirmPrefix of ['other;msgbox','msgbox;extra']) {
  test('SCN-41 refuses a close confirmation with prefix '+confirmPrefix, async () => {
    const ui=fixture({kind:'execute',nativeWizardTree:true,maskedWizardRoot:true,confirmPrefix});
    const result=await ui.run({operation_id:'list-unrelated-confirm',kind:'list_targets',wizard:'execute'});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.error.code,'SUBMODEL_ACCESS_UNCONFIRMED');
    assert.equal(result.cleanup_complete,false);
    assert.deepEqual(ui.confirmClicks,[]);
    assert.equal(ui.getSurface(),'confirm');
  });
}

test('SCN-41 cancels an indexed deactivation prompt when listing execute targets', async () => {
  const ui=fixture({kind:'execute',deactivate:true,confirmPrefix:'msgbox-1'});
  const result=await ui.run({operation_id:'indexed-list-active',kind:'list_targets',wizard:'execute'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SUBMODEL_LIST_REQUIRES_DEACTIVATION');
  assert.equal(result.cleanup_complete,true);
  assert.deepEqual(ui.gestures,['context menu','mn;mniSetupNode','msgbox-1;tlb;cancel']);
  assert.equal(ui.getSurface(),'graph');
});

test('SCN-41 opens the execute wizard from an indexed node menu', async () => {
  const ui=fixture({kind:'execute',menuTid:'mn-1'});
  const result=await ui.run({operation_id:'list-indexed-menu',kind:'list_targets',wizard:'execute'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.ok(ui.gestures.includes('mn-1;mniSetupNode'));
  assert.equal(ui.getSurface(),'graph');
});

test('SCN-48 opens the visibility form from an indexed node menu', async () => {
  const ui=fixture({menuTid:'mn-1'});
  const result=await ui.run({operation_id:'visibility-indexed-menu',kind:'visibility',modifier:'protected'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.ok(ui.gestures.includes('mn-1;mniNodeVisiblity'));
  assert.equal(ui.node.data.Visibility,1);
  assert.equal(ui.getSurface(),'graph');
});

test('SCN-41 closes the list wizard after its normal action deadline', async () => {
  const ui=fixture({kind:'reference',closeMaskMs:30_500});
  const result=await ui.run({operation_id:'list-close-timeout',kind:'list_targets',wizard:'reference',text_filter:'Очистка'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SUBMODEL_ACCESS_PREFLIGHT');
  assert.match(result.error.message,/Step dismiss/);
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.ok(ui.waitedMs()>30_000);
  assert.equal(ui.getSurface(),'graph');
  assert.equal(ui.canvas.scrollLeft,0);
  assert.equal(ui.runtime.hasUnsettledWork(),false);
});

test('SCN-41 checks the wizard type and refuses to deactivate a node when listing targets', async () => {
  const ui=fixture({kind:'execute'});
  const listed=await ui.run({operation_id:'list-execute',kind:'list_targets',wizard:'execute'});
  assert.equal(listed.status,'SUCCEEDED',JSON.stringify(listed));
  assert.deepEqual(listed.output.targets,[{path:ui.targetPath,text:ui.targetPath.at(-1),selectable:true}]);
  const mismatch=await ui.run({operation_id:'wrong-wizard',kind:'list_targets',wizard:'reference'});
  assert.equal(mismatch.status,'NOT_APPLIED');
  assert.equal(mismatch.error.code,'SUBMODEL_WIZARD_TYPE_MISMATCH');
  assert.equal(mismatch.cleanup_complete,true);
  const active=fixture({kind:'execute',deactivate:true});
  const refused=await active.run({operation_id:'list-active',kind:'list_targets',wizard:'execute'});
  assert.equal(refused.status,'NOT_APPLIED');
  assert.equal(refused.error.code,'SUBMODEL_LIST_REQUIRES_DEACTIVATION');
  assert.equal(refused.cleanup_complete,true);
  assert.ok(active.gestures.includes('msgbox;tlb;cancel'));
  assert.equal(active.gestures.includes('msgbox;tlb;yes'),false);
});

for (const [label,status,locked] of [
  ['active without a deactivation prompt',nodeStatuses.mnsActive,false],
  ['vendor malfunction',nodeStatuses.mnsVendorMalfunction,false],
  ['locked',2,true],
  ['unreadable status',undefined,false],
]) {
  test('SCN-41 refuses to list targets before opening setup for a node with '+label, async () => {
    const ui=fixture({kind:'execute'});
    Object.assign(ui.node.data,{Status:status,Locked:locked});
    const result=await ui.run({operation_id:'list-guard',kind:'list_targets',wizard:'execute'});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'SUBMODEL_LIST_TARGETS_ACTIVE_NODE');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(ui.node.data.Status,status);
    assert.equal(ui.gestures.includes('mn;mniSetupNode'),false);
    assert.equal(ui.getSurface(),'graph');
  });
}

test('SCN-41 dismisses the menu if the node becomes active before the setup click', async () => {
  const ui=fixture({kind:'execute',activateOnMenu:true});
  const result=await ui.run({operation_id:'list-became-active',kind:'list_targets',wizard:'execute'});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.error.code,'SUBMODEL_LIST_TARGETS_ACTIVE_NODE');
  assert.equal(result.effect_possible,false);
  assert.equal(result.cleanup_complete,true);
  assert.equal(ui.node.data.Status,nodeStatuses.mnsActive);
  assert.deepEqual(ui.gestures,['context menu','hide context menu']);
  assert.equal(ui.getSurface(),'graph');
});

test('the node access tool fits its description and schema budgets', () => {
  const op=findStudioOp(tool);
  assert.ok(op.tool.description.length<=500);
  assert.ok(Buffer.byteLength(JSON.stringify(op.tool.inputSchema))<=20_000);
  assert.ok(Buffer.byteLength(JSON.stringify(op.action.output_schema))<=20_000);
});

test('SCN-40 changes the modifier again with native NodesControls covering the selected node', async () => {
  const {gestures,node,run}=fixture({selectionOverlay:true,initiallySelected:false});
  for (const [modifier,native] of [['internal',2],['private',0]]) {
    const result=await run({operation_id:modifier,kind:'visibility',modifier});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(node.data.Visibility,native);
    assert.equal(result.output.package_saved,false);
  }
  assert.equal(gestures.filter(tid=>tid==='context menu').length,2);
  assert.equal(gestures.filter(tid=>tid==='mn;mniNodeVisiblity').length,2);
  assert.equal(gestures.filter(tid=>/save/i.test(tid)).length,0);
});

for (const overlayAction of ['Launch','Setting','GenericEnterLabel']) {
  test('SCN-40 skips a click inside the '+overlayAction+' button on NodesControls', async () => {
    const {clickPoints,node,run}=fixture({selectionOverlay:true,overlayAction});
    const result=await run({operation_id:'skip-action',kind:'visibility',modifier:'protected'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(clickPoints,[[60,20]]);
    assert.equal(node.data.Visibility,1);
  });
}

test('SCN-40 clears its NodesControls cell when hit-testing a sibling SVG shape', async () => {
  const {node,run}=fixture({selectionOverlay:'sibling-svg'});
  const result=await run({operation_id:'overlay-cell',kind:'visibility',modifier:'protected'});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.equal(node.data.Visibility,1);
});

for (const [kind,inputCount] of [['execute',1],['reference',0]]) {
  test('SCN-41 opens '+kind+' under a sibling SVG overlay, closes the wizard and verifies native ports', async () => {
    const {gestures,targetPath,getSurface,run}=fixture({kind,svgOverlay:true,initiallySelected:kind==='execute'});
    const result=await run({operation_id:kind,kind,target_path:targetPath});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.ports,{inputs:inputCount,outputs:2});
    assert.equal(result.output.vendor_id,kind==='execute'?guid:undefined);
    assert.equal(getSurface(),'graph');
    assert.equal(gestures.filter(tid=>tid.endsWith(';TreeCheckbox')).length,1);
    assert.equal(gestures.filter(tid=>tid.endsWith(';btnDone')).length,1);
    assert.equal(gestures.filter(tid=>/save|btnExecute/.test(tid)).length,0);
  });

  test('SCN-41 selects and applies Подмодель in '+kind+' with empty Studio search filters and asynchronous tree loading', async () => {
    const {gestures,targetPath,getSurface,run}=fixture({kind,nativeWizardTree:true,wizardOpenDelay:160,treeFilters:emptyTreeFilters});
    const result=await run({operation_id:kind,kind,target_path:targetPath});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.output.package_saved,false);
    assert.deepEqual(result.output.ports,{inputs:inputCount,outputs:1});
    assert.equal(getSurface(),'graph');
    assert.equal(gestures.filter(tid=>tid.endsWith('>Подмодель;TreeCheckbox')).length,1);
    assert.equal(gestures.filter(tid=>/save|btnExecute/i.test(tid)).length,0);
  });
}

test('SCN-41 verifies Execute with one data input and a hidden control input', async () => {
  const ui=fixture({kind:'execute',nativeWizardTree:true,hiddenControlInput:true});
  const result=await ui.run({operation_id:'execute-control-input',kind:'execute',target_path:ui.targetPath});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.ports,{inputs:1,outputs:1});
});

test('SCN-41 verifies Reference with both data and variable outputs', async () => {
  const ui=fixture({kind:'reference',nativeWizardTree:true,variableOutput:true});
  const result=await ui.run({operation_id:'reference-variable-output',kind:'reference',target_path:ui.targetPath});
  assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
  assert.deepEqual(result.output.ports,{inputs:0,outputs:2});
});

for (const [nativeExecute,label] of [['node','a model node'],['vendor','a derived component']]) {
  test('SCN-41 verifies Execute data ports when '+label+' has system sockets', async () => {
    const ui=fixture({kind:'execute',nativeWizardTree:true,nativeExecute});
    const result=await ui.run({operation_id:'execute-'+nativeExecute,kind:'execute',target_path:ui.targetPath});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.deepEqual(result.output.ports,{inputs:2,outputs:1});
    assert.equal(result.output.vendor_id,guid);
  });
}

for (const [targetProof,label] of [
  ['missing','both native components are missing'],
  ['foreign','the native component belongs to a different node with matching port counts'],
  ['unproved','the comparison returns a truthy value other than true'],
]) {
  test('SCN-41 refuses to confirm Execute when '+label, async () => {
    const ui=fixture({kind:'execute',nativeWizardTree:true,targetProof});
    const result=await ui.run({operation_id:targetProof,kind:'execute',target_path:ui.targetPath});
    assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
    assert.equal(result.error.code,'SUBMODEL_ACCESS_UNCONFIRMED');
    assert.deepEqual(result.output,{});
    assert.equal(ui.getSurface(),'graph');
    if (targetProof==='missing') assert.equal(ui.targetComparisons(),0);
    else assert.ok(ui.targetComparisons()>0);
  });
}

test('SCN-41 recovers Execute after a rejected comparison without clicking again', async t => {
  const kind='execute', operation_id='interrupted-comparison';
  const ui=fixture({kind,nativeWizardTree:true,targetProof:'rejected'});
  const read=reply=>JSON.parse(reply.content[0].text);
  await withCli(t,ui,async ({call})=>{
    const first=(await call(tool,{...request,operation_id,kind,target_path:ui.targetPath})).structuredContent;
    assert.equal(first.status,'AMBIGUOUS',JSON.stringify(first));
    assert.equal(first.error.code,'SUBMODEL_ACCESS_UNCONFIRMED');
    assert.equal(ui.getSurface(),'graph');
    const gestures=[...ui.gestures];
    assert.equal(gestures.filter(tid=>tid.endsWith(';TreeCheckbox')).length,1);
    assert.equal(gestures.filter(tid=>tid.endsWith(';btnNext')).length,1);
    const {observation_id}=read(await call('dock_workspace_observe',{})).output;
    const recovered=read(await call('dock_operation_recover',
      {operation_id,recovery_operation_id:'recover-comparison',observation_id,strategy:'accept_observed_state'}));
    assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
    assert.deepEqual(recovered.output.ports,{inputs:1,outputs:1});
    assert.equal(ui.targetComparisons(),2);
    assert.deepEqual(ui.gestures,gestures);
  });
});

for (const [label,options] of [
  ['another native cell',{svgOverlay:'foreign-cell'}],
  ['another node\'s NodesControls',{selectionOverlay:'foreign'}],
]) {
  test('SCN-40 refuses to click '+label, async () => {
    const {gestures,node,run}=fixture(options);
    const result=await run({operation_id:'foreign-cell',kind:'visibility',modifier:'protected'});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.error.code,'SUBMODEL_ACCESS_PREFLIGHT');
    assert.equal(result.error.message,'The native node shape is obscured.');
    assert.deepEqual(gestures,[]);
    assert.equal(node.data.Visibility,0);
  });
}

for (const [modifier,native,name,radio] of [
  ['protected',1,'','rdoPrivateEx'],
  ['published',4,'CalcData','rdoPublished'],
]) {
  test('SCN-40 selects '+modifier+' through the radio input in SelectVisibilityForm', async () => {
    const popupTid='MF;SelectVisibilityForm';
    const {gestures,node,run}=fixture({popupTid,radioInputOnly:true});
    const result=await run({operation_id:modifier,kind:'visibility',modifier});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.output.modifier,modifier);
    assert.equal(result.output.name,name);
    assert.equal(node.data.Visibility,native);
    assert.deepEqual(gestures.slice(-2),[popupTid+';'+radio+';InputEl',popupTid+';Toolbar;btnApply']);
  });
}

for (const popupTid of ['frmSelectVisibilityForm','MF;SelectVisibilityForm']) {
  test('SCN-40 waits for the selected radio in '+popupTid+' before applying', async () => {
    const {gestures,node,getSurface,run}=fixture({popupTid,delayedRadio:true});
    const result=await run({operation_id:'delayed-radio',kind:'visibility',modifier:'protected'});
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(node.data.Visibility,1);
    assert.equal(getSurface(),'graph');
    assert.deepEqual(gestures,['context menu','mn;mniNodeVisiblity',
      popupTid+';RadioGroup;rdoPrivateEx',popupTid+';Toolbar;btnApply']);
  });
}

for (const visibilityFailure of ['error','timeout','menu']) {
  test('SCN-40 settles NOT_APPLIED and permits CLI close after a pre-Apply '+visibilityFailure, async t => {
    const popupTid='MF;SelectVisibilityForm';
    const ui=fixture({popupTid,delayedRadio:true,visibilityFailure});
    await withCli(t,ui,async ({call})=>{
      const result=(await call(tool,{...request,operation_id:visibilityFailure,kind:'visibility',modifier:'protected'})).structuredContent;
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.cleanup_complete,true);
      assert.equal(result.effect_possible,false);
      assert.equal(result.error.code,'SUBMODEL_ACCESS_PREFLIGHT');
      assert.match(result.error.message,visibilityFailure==='menu'?/menu/:/visibility/);
      assert.doesNotMatch(result.error.message,/Fixture details/);
      assert.equal(ui.node.data.Visibility,0);
      assert.deepEqual(ui.gestures,['context menu','mn;mniNodeVisiblity',...(visibilityFailure==='menu'
        ? ['hide context menu'] : [popupTid+';RadioGroup;rdoPrivateEx',popupTid+';Toolbar;btnCancel'])]);
    });
  });
}

test('SCN-41 closes Exec when its loaded tree with empty search filters has no target', async () => {
  const {gestures,getSurface,runtime,run,targetPath}=fixture({kind:'execute',absent:true,nativeWizardTree:true,wizardOpenDelay:160,treeFilters:emptyTreeFilters});
  const result=await run({operation_id:'absent',kind:'execute',target_path:targetPath});
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.equal(result.effect_possible,false);
  assert.equal(result.error.code,'SUBMODEL_TARGET_NOT_VISIBLE');
  assert.match(result.error.message,/pick_target_not_visible/);
  assert.equal(getSurface(),'graph');
  assert.equal(runtime.hasUnsettledWork(),false);
  assert.deepEqual(gestures.slice(-2),[workflowRef.prefix+';WizrdMCF;btnClose','msgbox;tlb;yes']);
  assert.ok(gestures.every(tid=>!/btnNext|btnDone|btnExecute|save/i.test(tid)));
});

for (const [label,options] of [
  ['a nonempty search field', {searchText:' Подмодель '}],
  ['an active text filter', {treeFilters:[{getProperty:()=>'text',getValue:()=>'Подмодель'}]}],
  ['an active description filter', {treeFilters:[{_property:'description',_value:'Подмодель'}]}],
  ['an unknown active filter', {treeFilters:[{getProperty:()=>'unexpected',getValue:()=>''}]}],
]) {
  test('SCN-41 closes the wizard without applying changes with '+label, async () => {
    const {gestures,getSurface,runtime,run,targetPath}=fixture({
      kind:'reference',nativeWizardTree:true,treeFilters:emptyTreeFilters,...options,
    });
    const result=await run({operation_id:'filtered',kind:'reference',target_path:targetPath});
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.effect_possible,false);
    assert.equal(result.error.code,'SUBMODEL_ACCESS_PREFLIGHT');
    assert.match(result.error.message,/pick_tree_filtered/);
    assert.equal(getSurface(),'graph');
    assert.equal(runtime.hasUnsettledWork(),false);
    assert.deepEqual(gestures,['context menu','mn;mniSetupNode',workflowRef.prefix+';WizrdMCF;btnClose','msgbox;tlb;yes']);
  });
}

test('SCN-41 dismisses a wizard that mounts after the setup click fails', async t => {
  const ui=fixture({kind:'reference',wizardOpenDelay:800,interruptOpening:true});
  await withCli(t,ui,async ({call})=>{
    const result=(await call(tool,{...request,operation_id:'opening',kind:'reference',target_path:ui.targetPath})).structuredContent;
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(ui.getSurface(),'graph');
    assert.deepEqual(ui.gestures,['context menu','mn;mniSetupNode',workflowRef.prefix+';WizrdMCF;btnClose','msgbox;tlb;yes']);
  });
});

for (const [pickFailure,message] of [
  ['wizard_binding',/pick_wizard_binding/],
  ['checked_not_updated',/pick_checked_not_updated/],
]) {
  test('SCN-41 dismisses its wizard and permits CLI close after '+pickFailure, async t => {
    const ui=fixture({kind:'reference',pickFailure,closeDelayMs:pickFailure==='checked_not_updated'?2500:0});
    await withCli(t,ui,async ({call})=>{
      const result=(await call(tool,{...request,operation_id:pickFailure,kind:'reference',target_path:ui.targetPath})).structuredContent;
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.cleanup_complete,true);
      assert.equal(result.effect_possible,false);
      assert.match(result.error.message,message);
      if (pickFailure==='checked_not_updated') assert.ok(ui.waitedMs()>=30_000);
      assert.deepEqual(ui.gestures.slice(-2),[workflowRef.prefix+';WizrdMCF;btnClose','msgbox;tlb;yes']);
      assert.equal(ui.gestures.filter(tid=>tid.endsWith(';TreeCheckbox')).length,pickFailure==='checked_not_updated'?1:0);
      assert.equal(ui.gestures.filter(tid=>/btnNext|btnDone|btnExecute|save/i.test(tid)).length,0);
    });
  });
}

test('SCN-41 closes the failed wizard even after confirmed deactivation', async () => {
  const ui=fixture({kind:'reference',deactivate:true,pickFailure:'checked_not_updated'});
  const result=await ui.run({operation_id:'deactivated',kind:'reference',target_path:ui.targetPath});
  assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
  assert.equal(result.cleanup_complete,true);
  assert.equal(ui.getSurface(),'graph');
  assert.equal(ui.runtime.hasUnsettledWork(),true);
  assert.equal(ui.gestures.filter(tid=>/btnNext|btnDone|btnExecute|save/i.test(tid)).length,0);
});

test('SCN-41 recovers the applied target after deactivation, then permits ordinary CLI close', async t => {
  const ui=fixture({kind:'reference',deactivate:true,afterNext:()=>{throw Error('Next reply interrupted after the native change');}});
  const directory=await mkdtemp(join(tmpdir(),'studio-submodel-access-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const release=JSON.parse(await readFile(new URL('../../../product/loginom-release.json',import.meta.url),'utf8'));
  const browser=new Server({name:'studio-fixture',version:'1'},{capabilities:{tools:{}}});
  browser.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'browser_run_code_unsafe',inputSchema:{type:'object'}}]}));
  let packageCloseCount=0;
  browser.setRequestHandler(CallToolRequestSchema,async ({params})=>{
    const code=params.arguments.code;
    assert.doesNotMatch(code,/"action_key":"package\.save_(checkpoint|as)"/);
    let value;
    if (code.includes('function closeOwnedPackage(')) {
      // The fixture owns the native cleanup reply. Exercise admission through
      // the same bridge close path the CLI invokes and check its discard mode.
      assert.equal(ui.getSurface(),'graph');
      assert.equal(ui.canvas.scrollLeft,0);
      assert.match(code,/"unsavedDraft":true/);
      assert.match(code,/"cliDiscard":"unsaved_mutations"/);
      packageCloseCount++;
      value={version:1,session_id:'session',document_id:'doc',account:'worker',package_path:null,
        status:'SUCCEEDED',reason:null,package_closed:true,logged_out:true,packages_before:1,packages_after:0,
        unsaved_changes_discarded:true,unsaved_mutations_discarded:true};
    } else value=await ui.execute(code);
    return {content:[{type:'text',text:JSON.stringify(value)}]};
  });
  const [browserTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  await browser.connect(serverTransport);
  const bridge=await createBridge({mode:'executor-replay',resultProfile:'user-v1',bundledCatalog:true,
    loginomUrl:origin+'/app/',stateDir:directory,closeSavedPackageOnShutdown:true,
    actionManifestUri:release.actionManifestUri,actionManifestSha256:release.actionManifestSha256},
    {directory,metadata:ui.metadata,artifactStore:await createArtifactStore({directory:join(directory,'input')}),save:async()=>{}},
    {browserTransport});
  t.after(()=>bridge.close());
  const client=new Client({name:'studio-agent',version:'1'});
  t.after(()=>client.close());
  const [agentTransport,bridgeTransport]=InMemoryTransport.createLinkedPair();
  await Promise.all([bridge.server.connect(bridgeTransport),client.connect(agentTransport)]);
  const call=(name,args)=>client.callTool({name,arguments:args});
  const read=reply=>JSON.parse(reply.content[0].text);
  const operation_id='interrupted';
  const first=(await call(tool,{...request,operation_id,kind:'reference',target_path:ui.targetPath})).structuredContent;
  assert.equal(first.status,'AMBIGUOUS',JSON.stringify(first));
  assert.equal(ui.getSurface(),'done');
  assert.equal(ui.gestures.filter(tid=>tid==='msgbox;tlb;yes').length,1);
  const held=read(await call('dock_operation_inspect',{operation_id}));
  assert.deepEqual(held.output.recovery_options,['accept_observed_state']);
  const observe=async()=>read(await call('dock_workspace_observe',{})).output.observation_id;
  const recover=(recovery_operation_id,observation_id)=>call('dock_operation_recover',
    {operation_id,recovery_operation_id,observation_id,strategy:'accept_observed_state'});
  assert.equal(read(await recover('first-recovery',await observe())).error.code,'REQUEST_REJECTED');
  assert.equal(ui.getSurface(),'graph');
  assert.equal(ui.canvas.scrollLeft,400);
  const recovered=read(await recover('second-recovery',await observe()));
  assert.equal(recovered.status,'SUCCEEDED',JSON.stringify(recovered));
  assert.deepEqual(recovered.output.ports,{inputs:0,outputs:2});
  assert.equal(bridge.hasUnsettledWork(),false);
  assert.equal(ui.canvas.scrollLeft,0);
  assert.equal(ui.restoreAttempts(),2);
  assert.equal(ui.gestures.filter(tid=>tid.endsWith(';TreeCheckbox')).length,1);
  assert.equal(ui.gestures.filter(tid=>tid.endsWith(';btnNext')).length,1);
  assert.equal(ui.gestures.filter(tid=>tid.endsWith(';btnClose')).length,1);
  assert.equal(ui.gestures.filter(tid=>/save|btnDone|btnExecute/i.test(tid)).length,0);
  const closed=await bridge.close();
  assert.equal(closed.package_cleanup.status,'SUCCEEDED',JSON.stringify(closed));
  assert.equal(closed.browser_transport_closed,true);
  assert.equal(packageCloseCount,1);
});

test('a point refusal before the first click restores the view and settles NOT_APPLIED', async t => {
  const ui=fixture({kind:'execute',pointFault:true});
  await withCli(t,ui,async ({call,bridge})=>{
    const result=(await call(tool,{...request,operation_id:'preflight',kind:'execute',target_path:ui.targetPath})).structuredContent;
    assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
    assert.equal(result.phase,'preconditions');
    assert.equal(result.effect_possible,false);
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.error.code,'SUBMODEL_ACCESS_PREFLIGHT');
    assert.deepEqual(result.output,{});
    assert.equal(ui.mouseClicks(),0);
    assert.equal(ui.canvas.scrollLeft,0);
    assert.equal(ui.canvas.scrollTop,0);
    assert.ok(ui.restoreAttempts()>=1);
    assert.equal(ui.getSurface(),'graph');
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.equal(ui.gestures.filter(tid=>/save|btnNext|btnDone|btnExecute/i.test(tid)).length,0);
  });
});

for (const pointFault of ['clamped','timeout']) {
  test('an offscreen point with '+pointFault+' scrolling settles and permits CLI close', async t => {
    const ui=fixture({kind:'execute',pointFault});
    await withCli(t,ui,async ({call,bridge})=>{
      const result=(await call(tool,{...request,operation_id:pointFault,kind:'execute',target_path:ui.targetPath})).structuredContent;
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.effect_possible,false);
      assert.equal(result.cleanup_complete,true);
      assert.equal(result.error.code,'SUBMODEL_ACCESS_PREFLIGHT');
      if (pointFault==='timeout') {
        assert.match(result.error.message,/in time/);
        assert.ok(ui.waitedMs()>=20_000 && ui.waitedMs()<29_000);
      } else {
        assert.ok(ui.waitedMs()<500);
      }
      assert.deepEqual(ui.gestures,[]);
      assert.equal(ui.mouseClicks(),0);
      assert.equal(bridge.hasUnsettledWork(),false);
    });
  });
}

test('SCN-41 confirms an active node deactivation and finishes without saving', async t => {
  const ui=fixture({kind:'execute',deactivate:true});
  await withCli(t,ui,async ({call,bridge})=>{
    const result=(await call(tool,{...request,operation_id:'deactivate-yes',kind:'execute',target_path:ui.targetPath})).structuredContent;
    assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
    assert.equal(result.phase,'verified');
    assert.equal(result.cleanup_complete,true);
    assert.equal(result.output.package_saved,false);
    assert.deepEqual(result.output.ports,{inputs:1,outputs:2});
    assert.equal(ui.gestures.filter(tid=>tid==='msgbox;tlb;yes').length,1);
    assert.equal(ui.gestures.filter(tid=>tid==='msgbox;tlb;no').length,0);
    assert.equal(ui.gestures.filter(tid=>tid.endsWith(';TreeCheckbox')).length,1);
    assert.equal(ui.gestures.filter(tid=>tid.endsWith(';btnDone')).length,1);
    assert.equal(ui.getSurface(),'graph');
    assert.equal(bridge.hasUnsettledWork(),false);
    assert.equal(ui.gestures.filter(tid=>/save|btnExecute/i.test(tid)).length,0);
  });
});

for (const beforeConfirm of ['error','timeout']) {
  test('SCN-41 declines deactivation and permits CLI close after a pre-confirmation '+beforeConfirm, async t => {
    const ui=fixture({kind:'execute',deactivate:true,beforeConfirm});
    await withCli(t,ui,async ({call})=>{
      const result=(await call(tool,{...request,operation_id:'deactivate-no',kind:'execute',target_path:ui.targetPath})).structuredContent;
      assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result));
      assert.equal(result.effect_possible,false);
      assert.equal(result.cleanup_complete,true);
      assert.equal(result.error.code,'SUBMODEL_ACCESS_PREFLIGHT');
      if (beforeConfirm==='timeout') assert.match(result.error.message,/in time/);
      assert.deepEqual(ui.gestures,['context menu','mn;mniSetupNode','msgbox;tlb;cancel']);
    });
  });
}

test('SCN-41 recovery dismisses a pending deactivation prompt and refuses an unproved target', async t => {
  const ui=fixture({kind:'execute',deactivate:true,beforeConfirm:'pending'});
  const operation_id='pending-deactivation';
  const read=reply=>JSON.parse(reply.content[0].text);
  await withCli(t,ui,async ({call})=>{
    const first=(await call(tool,{...request,operation_id,kind:'execute',target_path:ui.targetPath})).structuredContent;
    assert.equal(first.status,'AMBIGUOUS',JSON.stringify(first));
    assert.equal(ui.getSurface(),'deactivate');
    const held=read(await call('dock_operation_inspect',{operation_id}));
    assert.equal(held.output.state,'pending');
    assert.deepEqual(held.output.recovery_options,['accept_observed_state']);
    ui.enableDeactivationCancel();
    const {observation_id}=read(await call('dock_workspace_observe',{})).output;
    const recovered=read(await call('dock_operation_recover',
      {operation_id,recovery_operation_id:'recover-prompt',observation_id,strategy:'accept_observed_state'}));
    assert.equal(recovered.error.code,'REQUEST_REJECTED');
    assert.match(recovered.error.message,/does not prove/);
    assert.equal(ui.getSurface(),'graph');
    assert.equal(ui.canvas.scrollLeft,0);
    assert.equal(ui.canvas.scrollTop,0);
    assert.deepEqual(ui.gestures,['context menu','mn;mniSetupNode','msgbox;tlb;cancel']);
  },{expectPending:true});
});

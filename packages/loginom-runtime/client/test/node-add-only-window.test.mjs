import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {bindAddOnlyDrop, readAddOnlyDrop, settleAddOnlyDrop} from '../lib/node-add-only-window.mjs';

function fixture({window='wizard',sticky=false,modelData=true,preexistingWindow=false,wrongIcon=false,
  foreignTree=false,foreignSurface=false,anotherNode=false,swapControl=false,deadline=800,
  confirmation=false,foreignConfirmation=false,replaceConfirmation=false,staleConfirmation=false,foreignQuestion=false,disabledClose=false,links=false,asyncLink=false}={}){
  const prefix='MF;TF-1',workflow={},nodeData={},components=new Map(),elements=[];
  const app={ModelForm:class ModelForm{},ModelNodeTreeNode:class ModelNodeTreeNode{},
    WizardTreeNode:class WizardTreeNode{},Version:'7.4.2'};
  const nativeNodes=[],nativeLinks=[],model=new app.ModelForm();
  const workflowRef={workflow_id:'wf',prefix,tab_tid:'tab'};
  const node={FGuid:'new',...(modelData?{data:nodeData}:{}),FIconCls:wrongIcon?'other-icon':'icon'};
  const element=(tid,parent,role)=>{
    const e={id:tid,isConnected:true,role,children:[],classList:{contains:()=>true},
      contains(other){return this===other||this.children.includes(other);},
      getBoundingClientRect:()=>({width:10,height:10,x:0,y:0}),closest:()=>null,
      getAttribute:()=>tid,querySelectorAll:()=>e.children};
    if(parent)parent.children.push(e);
    elements.push(e);
    return e;
  };
  const canvas=element('canvas'),tab=element('tab');
  const receipt={phase:'verified',workflowId:'wf',nodeTargetWorkflowNode:workflow,tab};
  model.FDiagram={FNodes:{FCollection:nativeNodes},FLinks:{FCollection:nativeLinks},FmxGraph:{container:canvas}};
  const controller={FController:model,Node:{data:{node:workflow}}},card={Controller:controller};
  app.Application={FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}}}}};
  const wizardRoot=element(prefix+';WizrdMCF',null,'dialog');
  const close=element(prefix+';WizrdMCF;btnClose',wizardRoot);
  wizardRoot.isConnected=close.isConnected=false;
  const nodeTree=Object.assign(new app.ModelNodeTreeNode(),{FGuid:'new',FModelNode:foreignTree?{}:nodeData,ParentNode:workflow});
  const wizardTree=Object.assign(new app.WizardTreeNode(),{ParentNode:nodeTree});
  const wizard=Object.assign(new (class WizardModelComponentForm{})(),{FModelNode:foreignSurface?{}:nodeData,FView:{el:{dom:wizardRoot}}});
  const dialog=element('owned-dialog',null,'dialog'),cancel=element('owned-dialog;btnCancel',dialog);
  dialog.isConnected=cancel.isConnected=false;
  components.set(dialog.id,{el:{dom:dialog},ownerCt:window==='foreign'?{}:{FModelNode:nodeData}});
  const message=element('msgbox',null,'dialog'),yes=element('msgbox;tlb;yes',message),no=element('msgbox;tlb;no',message);
  message.innerText=foreignQuestion?'Подтвердить Закрыть другой объект? Да Нет':
    'Подтвердить Вы действительно хотите закрыть мастер настройки? Да Нет';
  yes.innerText='Да';
  no.innerText='Нет';
  message.isConnected=yes.isConnected=no.isConnected=false;
  const messageBox={el:{dom:message},$className:'Ext.window.MessageBox',cfg:{fn(){}}};
  components.set(message.id,messageBox);
  for(const button of [close,cancel,yes,no])components.set(button.id,{el:{dom:button},disabled:button===close&&disabledClose});
  const document={
    querySelectorAll(selector){
      if(selector.startsWith('[data-tid='))return elements.filter(e=>e.id===JSON.parse(selector.slice(10,-1)));
      return elements.filter(e=>e.role==='dialog');
    },
    elementFromPoint:()=>yes.isConnected?yes:cancel.isConnected?cancel:close,
  };
  const preparation={document,id:'doc',receipts:new Map([['prepare',receipt]]),
    nodeTargetDomEpochs:{objects:new WeakMap([[canvas,1]])}};
  const context=vm.createContext({__loginomDockPreparationV1:preparation,bg:{app},Ext:{Msg:foreignConfirmation?{}:messageBox,getCmp:id=>components.get(id)},document,
    location:{origin:'https://example.invalid'},getComputedStyle:()=>({visibility:'visible'})});
  const local=fn=>vm.runInContext('('+fn.toString()+')',context);
  if(preexistingWindow)dialog.isConnected=true;
  const binding=local(bindAddOnlyDrop)({
    request:{document_id:'doc',workflow_ref:workflowRef},origin:'https://example.invalid',build:'7.4.2',
    effect:{before:{dom_epoch:1,nodes:[]},parameters:{type:'node'}},types:{node:{icon_class:'icon'}},
  });
  nativeNodes.push(node);
  if(anotherNode)nativeNodes.push({...node,FGuid:'unrelated'});
  if(links)nativeLinks.push({FGuid:'during-drop',FTargetPort:{parent:node}});
  if(window==='wizard'){
    wizardRoot.isConnected=close.isConnected=true;
    controller.FController=wizard;
    controller.Node.data.node=wizardTree;
  }else if(window){
    dialog.isConnected=cancel.isConnected=true;
  }
  let time=0;
  const clicks=[],ownership=[],settledGraph={interaction_ready:true,nodes:[{ref:{node_id:'new'}}]};
  const wrap=value=>({
    getProperty:async key=>wrap(value[key]),jsonValue:async()=>value,dispose:async()=>{},
    asElement:()=>[close,cancel,yes].includes(value)?{value,click:async()=>{
      clicks.push(value.id);
      if(sticky)return;
      if(confirmation&&value===close){
        if(!staleConfirmation)messageBox.cfg={fn(){}};
        message.isConnected=yes.isConnected=no.isConnected=true;
        return;
      }
      value.isConnected=false;
      if(value===close||value===yes){
        message.isConnected=yes.isConnected=no.isConnected=false;
        wizardRoot.isConnected=close.isConnected=false;
        controller.FController=model;
        controller.Node.data.node=workflow;
      }else dialog.isConnected=false;
    }}:null,
  });
  let quietChecks=0;
  const page={
    evaluateHandle:async(fn,args)=>{
      if(replaceConfirmation&&args.claim&&args.expectedControl?.value===yes)messageBox.cfg={...messageBox.cfg};
      return wrap(local(fn)({...args,expectedControl:swapControl?{}:args.expectedControl?.value}));
    },
    waitForTimeout:async ms=>{
      time+=ms;
      if(asyncLink&&quietChecks===1&&nativeLinks.length===0)nativeLinks.push({FGuid:'async-during-drop',FTargetPort:{parent:node}});
      else if(asyncLink&&quietChecks>=2&&nativeLinks.length===1)nativeLinks.push({FGuid:'after-drop',FTargetPort:{parent:node}});
      if(links&&nativeLinks.length===1)nativeLinks.push({FGuid:'after-drop',FTargetPort:{parent:node}});
    },
  };
  const run=()=>settleAddOnlyDrop(page,binding,{readSurface:readAddOnlyDrop,
    readQuietGraph:async()=>{quietChecks++;return asyncLink&&quietChecks===1?null:settledGraph;},
    onOwnedWindow:id=>ownership.push(id),now:()=>time,remaining:()=>{
      if(time>=deadline)throw Error('Graph deadline');
      return deadline-time;
    }});
  return {run,clicks,ownership,settledGraph,time:()=>time,linkGuids:()=>binding.createdLinkGuids};
}

for(const [window,suffix] of [['wizard','btnClose'],['dialog','btnCancel'],[null,null]])test('add_only settles '+(window??'a quiet graph'),async()=>{
  const f=fixture({window});
  assert.deepEqual(await f.run(),f.settledGraph);
  assert.deepEqual(f.clicks.map(id=>id.split(';').at(-1)),suffix?[suffix]:[]);
});

test('add_only leaves a foreign window untouched',async()=>{
  const f=fixture({window:'foreign'});
  await assert.rejects(f.run(),/Graph deadline/);
  assert.deepEqual(f.clicks,[]);
});

test('add_only never repeats Close while native settlement is unconfirmed',async()=>{
  const f=fixture({sticky:true});
  await assert.rejects(f.run(),/Graph deadline/);
  assert.equal(f.clicks.length,1);
  assert.deepEqual([...new Set(f.ownership)],['new']);
});

test('add_only observes a quiet node before Loginom has loaded its settings object',async()=>{
  const f=fixture({window:null,modelData:false});
  assert.deepEqual(await f.run(),f.settledGraph);
  assert.deepEqual(f.clicks,[]);
});

test('add_only refuses to bind when a native window already exists before drop',()=>{
  assert.throws(()=>fixture({preexistingWindow:true}),/already open before/);
});

for(const [name,options,error] of [
  ['foreign icon',{wrongIcon:true},/Graph deadline/],
  ['foreign settings tree',{foreignTree:true},/Graph deadline/],
  ['foreign settings wizard',{foreignSurface:true},/Graph deadline/],
  ['second new GUID',{anotherNode:true},/node ownership changed/],
  ['substituted Close',{swapControl:true},/Close control changed/],
])test('add_only refuses '+name+' without clicking',async()=>{
  const f=fixture(options);
  await assert.rejects(f.run(),error);
  assert.deepEqual(f.clicks,[]);
  assert.deepEqual(f.ownership,options.swapControl?['new']:[]);
});

test('add_only settlement has a 15 second cap under a longer target deadline',async()=>{
  const f=fixture({window:'foreign',deadline:60000});
  await assert.rejects(f.run(),/timeout: add-only window settlement/);
  assert.equal(f.time(),15000);
  assert.deepEqual(f.ownership,[]);
});

test('add_only confirms the exact native prompt from its own Close gesture',async()=>{
  const f=fixture({confirmation:true});
  assert.deepEqual(await f.run(),f.settledGraph);
  assert.deepEqual(f.clicks,['MF;TF-1;WizrdMCF;btnClose','msgbox;tlb;yes']);
});
for(const option of ['foreignConfirmation','replaceConfirmation','staleConfirmation','foreignQuestion'])test('add_only refuses '+option+' after Close',async()=>{
  const f=fixture({confirmation:true,[option]:true});
  await assert.rejects(f.run(),option==='replaceConfirmation'?/confirmation changed/:/Graph deadline/);
  assert.deepEqual(f.clicks,['MF;TF-1;WizrdMCF;btnClose']);
});

test('add_only retains ownership of its disabled Close without clicking',async()=>{
  const f=fixture({disabledClose:true});
  await assert.rejects(f.run(),/Graph deadline/);
  assert.deepEqual(f.clicks,[]);
  assert.deepEqual([...new Set(f.ownership)],['new']);
});
test('add_only keeps link GUIDs from the first native drop observation',async()=>{
  const f=fixture({window:null,links:true});
  await f.run();
  assert.deepEqual(Array.from(f.linkGuids()),['during-drop']);
});
test('add_only captures Studio 7.5 async auto-link before first quiet graph and still excludes post-settle links',async()=>{
  const f=fixture({window:null,asyncLink:true});
  await f.run();
  assert.deepEqual(Array.from(f.linkGuids()),['async-during-drop']);
});

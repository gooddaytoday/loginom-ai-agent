import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {closeManagedJavascriptWizard,inspectManagedJavascriptClosePoint,inspectManagedJavascriptCloseDecision,
  makeJavascriptManagedClosePointCode,makeJavascriptManagedCloseDecisionCode,
  makeJavascriptManagedCloseGestureCode,makeJavascriptManagedCloseConfirmationCode,
  runManagedJavascriptCloseGesture,runManagedJavascriptCloseConfirmation} from '../lib/javascript-managed-close.mjs';

const task={operation_id:'owned-js',owner:{document_id:'doc',workflow_id:'flow',node_id:'node'},
  workflow_ref:{tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1'},
  targetOrigin:'http://logi-test-plan.bg.local',targetBuild:'7.4.2',deadline:Date.now()+10000,
  prepared:{document_id:'doc',node:{document_id:'doc',workflow_id:'flow',node_id:'node'},
    workflow_ref:{workflow_id:'flow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',
      navigation_path:[{tid:'nav',label:''}]}},allowDeactivation:true,cleanup_deadline:Date.now()+10000};
const point={x:30,y:40,tid:'MF;TF-1;WizrdMCF;btnClose',
  page_tid:'MF;TF-1;WizrdMCF;JavaScriptCodeWizard',node_id:'node'};
const confirmPoint={x:50,y:60,tid:'msgbox;tlb;yes'};

test('managed Close point requires the exact owned code page and uncovered button',()=>{
  const button={id:'close',isConnected:true,getAttribute:()=>null,closest:()=>null,
    getBoundingClientRect:()=>({x:10,y:20,width:40,height:40}),contains:()=>false};
  const root={querySelectorAll:()=>[button]},wizard={};
  const tab={Controller:{Node:{data:{node:wizard}},FController:{FView:{el:{dom:root}}}}};
  const held={binding:{tab},wizard,wizardRoot:root};
  const context={args:{held,task},read:()=>({ready:true,node_guid:'node',
    page:{tid:point.page_tid,visible_editors:1}}),
    bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>tab}}}}}}},
    Ext:{getCmp:()=>({el:{dom:button},disabled:false})},document:{elementFromPoint:()=>button},
    getComputedStyle:()=>({visibility:'visible'}),innerWidth:100,innerHeight:100};
  const inspect=()=>vm.runInNewContext('('+inspectManagedJavascriptClosePoint.toString()+')(args,read)',context);
  assert.deepEqual({...inspect()},point);
  for(const [name,index,count] of [['TuneDataSourceInputPortWizard',0,5],['JavaScriptColumnsWizard',1,5],['JavaScriptColumnsWizard',0,4]]){
    const page={tid:'MF;TF-1;WizrdMCF;'+name,index,indicator_count:count,visible_editors:0};
    context.args.task={...task,error_stage:'admission',admission_page:page,...(count===5?{inputPage:true}:{})};
    context.read=()=>({ready:true,node_guid:'node',page:{...page}});
    assert.deepEqual({...inspect()},{...point,page_tid:page.tid});
    context.read=()=>({ready:true,node_guid:'node',page:{...page,index:index+1}});
    assert.throws(inspect,/owner unavailable/);
    context.read=()=>({ready:true,node_guid:'foreign',page:{...page}});
    assert.throws(inspect,/owner unavailable/);
    assert.equal(typeof vm.runInNewContext('('+makeJavascriptManagedClosePointCode(context.args.task)+')'),'function');
  }
  context.args.task=task;
  context.read=()=>({ready:true,node_guid:'node',page:{tid:point.page_tid,visible_editors:1}});
  context.document.elementFromPoint=()=>null;
  assert.throws(inspect,/covered/);
});

test('managed Close and confirmation each dispatch at most once',async()=>{
  const lease={identity:JSON.stringify([task.owner,task.workflow_ref,task.targetOrigin,task.targetBuild,task.deadline]),
    settingAttempted:true,wizardCaptured:{},handle:{}};
  let clicks=0,current=point;
  const page={
    [Symbol.for('loginom-dock.javascript-owned-selection-v1')]:new Map([[task.operation_id,lease]]),
    evaluate:async()=>current,mouse:{click:async()=>{clicks++;}},
  };
  assert.equal(typeof vm.runInNewContext('('+makeJavascriptManagedClosePointCode(task)+')'),'function');
  assert.equal(typeof vm.runInNewContext('('+makeJavascriptManagedCloseDecisionCode(task)+')'),'function');
  const close={...task,gesture_id:'owned-js:close',point};
  assert.equal(typeof vm.runInNewContext('('+makeJavascriptManagedCloseGestureCode(close)+')'),'function');
  assert.equal((await runManagedJavascriptCloseGesture(page,close,()=>{})).status,'SUCCEEDED');
  assert.equal((await runManagedJavascriptCloseGesture(page,close,()=>{})).status,'NOT_APPLIED');
  current={state:'confirm',point:confirmPoint};
  const confirm={...task,gesture_id:'owned-js:close-confirm',point:confirmPoint};
  assert.equal(typeof vm.runInNewContext('('+makeJavascriptManagedCloseConfirmationCode(confirm)+')'),'function');
  assert.equal((await runManagedJavascriptCloseConfirmation(page,confirm,()=>{})).status,'SUCCEEDED');
  assert.equal((await runManagedJavascriptCloseConfirmation(page,confirm,()=>{})).status,'NOT_APPLIED');
  assert.equal(clicks,2);
});

test('managed Close journals before each gesture and waits for owned graph',async()=>{
  const events=[];let stage=0;
  const execute=async code=>{
    if(code.includes('readJavascriptExistingGraphType'))return {verified:true,node_id:'node',graph_tid:'MF;TF-1;Graph;node'};
    if(code.includes('runManagedJavascriptCloseGesture'))return {status:'SUCCEEDED',action_key:'javascript.wizard.close',operation_id:'owned-js:close'};
    if(code.includes('runManagedJavascriptCloseConfirmation'))return {status:'SUCCEEDED',action_key:'javascript.wizard.close.confirm',operation_id:'owned-js:close-confirm'};
    if(code.includes('inspectManagedJavascriptClosePoint'))return point;
    return stage++===0?{state:'confirm',point:confirmPoint}:{state:'closed',node_id:'node',graph_tid:'MF;TF-1;Graph;node'};
  };
  const receiptOptions=(id,key,signature)=>({receipt_namespace:'private-test',receipt_id:id,receipt_signature:signature});
  const result=await closeManagedJavascriptWizard({task,execute,record:async event=>{events.push(event);return event;},receiptOptions});
  assert.equal(result.closed,true);assert.equal(result.confirmation_required,true);
  assert.deepEqual(events.map(event=>event.phase),['javascript_managed_close_prepared',
    'javascript_managed_close_confirm_prepared','javascript_managed_close_verified']);
});

test('managed Close accepts a rebound graph only with the same workflow, node and rendered JS type',()=>{
  class ModelForm {}
  const packageNode={},workflow={},shape={isConnected:true,getAttribute:()=> 'MF;TF-1;Graph;node'};
  const graphRoot={contains:value=>value===shape},native={FGuid:'node',FIconCls:'bg-vendor-icon-javascript',FCell:{}};
  const model=new ModelForm();model.FDiagram={FNodes:{FCollection:[native]},FmxGraph:{container:graphRoot,
    view:{getState:()=>({shape:{node:shape}})}}};
  const tab={Controller:{Node:{data:{node:workflow}},FController:model}};
  const receipt={phase:'verified',workflowId:'flow',nodeTargetWorkflowNode:workflow,packageNode};
  let masks=[];
  const document={querySelectorAll:selector=>selector==='.bg-mask-message,.x-mask-msg,.x-mask'?masks:[graphRoot]};
  const preparation={document,id:'doc'};
  const held={binding:{document,tab,workflow},preparation,account:'jsteach',receipt,
    wizardRoot:{isConnected:false},node:{tid:'MF;TF-1;Graph;node'},retained:{model:{},native:{}}};
  const context={args:{held,task},document,location:{origin:task.targetOrigin},
    bg:{app:{Version:task.targetBuild,ModelForm,Application:{FInstance:{FMainForm:{FMapTree:{FServerConnection:{UserName:'jsteach'},
      PackageNodes:{Count:1,Items:()=>packageNode}},Items:{Workspace:{getActiveTab:()=>tab}}}}}}},
    __loginomDockPreparationV1:preparation,getComputedStyle:()=>({visibility:'visible'})};
  const read=()=>vm.runInNewContext('('+inspectManagedJavascriptCloseDecision.toString()+')(args)',context);
  assert.deepEqual({...read()},{state:'closed',node_id:'node',root_visible:false,dialog_count:0,
    graph_tid:'MF;TF-1;Graph;node',graph_rebound:true});
  for(const count of [20,21,200]){
    model.FDiagram.FNodes.FCollection=[native,...Array.from({length:count-1},(_,index)=>({FGuid:'other-'+index}))];
    assert.equal(read().state,'closed');
  }
  model.FDiagram.FNodes.FCollection.push({FGuid:'extra'});
  assert.throws(read,error=>{
    const observed=JSON.parse(error.message.split(': ').at(-1));
    assert.equal(observed.checks.collection_bounded,false);assert.equal(observed.node_count,201);return true;
  });
  model.FDiagram.FNodes.FCollection=[native];
  native.FLocked=true;
  assert.equal(read().state,'waiting');
  native.FLocked=false;
  assert.equal(read().state,'closed');
  const mask={isConnected:true,getBoundingClientRect:()=>({width:100,height:100}),
    getAttribute:()=>task.workflow_ref.prefix+';ModelForm',classList:{contains:c=>c==='bg-mask-message'},
    contains:e=>e===graphRoot};
  model.FView={el:{dom:mask}};masks=[mask];
  assert.equal(read().state,'waiting');assert.equal(read().loading_mask_count,1);
  model.FView.el.dom={};assert.throws(read,/foreign loading mask/);
  model.FView.el.dom=mask;mask.getAttribute=()=> 'foreign;ModelForm';
  assert.throws(read,/foreign loading mask/);
  masks=[];assert.equal(read().state,'closed');
  model.FDiagram.FNodes.FCollection=[];
  assert.equal(read().state,'waiting');
  model.FDiagram.FNodes.FCollection=[native];
  shape.isConnected=false;
  assert.equal(read().state,'waiting');
  shape.isConnected=true;
  tab.Controller.Node.data.node=null;
  assert.equal(read().state,'waiting');
  tab.Controller.Node.data.node=held.wizard={};
  assert.equal(read().state,'waiting');
  const tabRoot={...mask,id:'owned-tab',getAttribute:()=>task.workflow_ref.prefix};
  const maskSymbol=Symbol('MaskWithText'),lock={FController:tab,FElement:tabRoot,FIsActive:true,FSequence:['Загрузка']};
  held.retained.controller=tab.Controller;held.retained.tabRoot=tabRoot;
  tab.Controller.View=tab;tab.el={dom:tabRoot};tab[maskSymbol]=lock;
  context.bg.ext={AfterElementTextMaskContext:{ElementSymb:maskSymbol}};
  context.Ext={getCmp:id=>id===tabRoot.id?tab:null};masks=[tabRoot];
  assert.equal(read().state,'waiting');
  tab.Controller.Node.data.node=workflow;
  assert.equal(read().loading_mask_count,1);
  for(const [target,key,value] of [[lock,'FIsActive',false],[lock,'FController',{}],[lock,'FElement',{}],
    [lock,'FSequence',[]],[lock,'FSequence',Array(33).fill('Загрузка')],
    [held.retained,'controller',{}],[held.retained,'tabRoot',{}],[tab.Controller,'View',{}],[tab.el,'dom',{}]]){
    const old=target[key];target[key]=value;assert.throws(read,/foreign loading mask/);target[key]=old;
  }
  Object.defineProperty(tab,maskSymbol,{configurable:true,get:()=>{throw Error('mask getter must not run');}});
  assert.throws(read,/foreign loading mask/);
  Object.defineProperty(tab,maskSymbol,{configurable:true,value:lock});
  masks=[tabRoot,{...tabRoot,id:'foreign-tab'}];assert.throws(read,/foreign loading mask/);
  masks=[];
  tab.Controller.Node.data.node={};
  assert.throws(read,/foreign active owner/);
  tab.Controller.Node.data.node=workflow;
  shape.getAttribute=()=> 'MF;TF-1;Graph;foreign';
  assert.throws(read,error=>{
    const observed=JSON.parse(error.message.split(': ').at(-1));
    assert.equal(observed.checks.shape_binding,false);assert.equal(observed.shape_tid,'MF;TF-1;Graph;foreign');return true;
  });
});

test('D48b Close confirmation accepts the numbered msgbox-1 Yes point and refuses a foreign tid',()=>{
  const gesture=tid=>makeJavascriptManagedCloseConfirmationCode({...task,gesture_id:'owned-js:close-confirm',point:{...confirmPoint,tid}});
  for(const tid of ['msgbox;tlb;yes','msgbox-1;tlb;yes'])assert.equal(typeof vm.runInNewContext('('+gesture(tid)+')'),'function');
  for(const tid of ['msgbox;tlb;no','msgbox-1;tlb;no','other;tlb;yes'])assert.throws(()=>gesture(tid),/Invalid managed JavaScript Close confirmation/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {portOpeningFixture as fixture} from './support/port-opening-fixture.mjs';
import {makePreparedInputPortOpenCode,makePreparedInputPortReconcileCode,openPreparedOutputPort} from '../lib/node-port-open.mjs';
import {chromiumSandbox} from './support/chromium-fixture.mjs';

for(const direction of ['input','output'])for(const fault of ['none','mf','foreign-store','foreign-node','no-owned-node','running','duplicate','foreign-close','disabled','covered-close','foreign-window','mask','changed-port','persistent','lost-reply','deadline','changed-before-close'])test(direction+' port recovers only its native completed graph console: '+fault,async()=>{
 const f=fixture(direction);await f.page.evaluate(()=>{globalThis.innerWidth=1280;},null);
 const base=fault==='mf'?'MF;ConsoleForm':'ConsoleForm',panel=f.el(base),close=f.el(base+';btnClose');close.parent=panel;
 panel.contains=e=>{for(let n=e;n;n=n.parent)if(n===panel)return true;return false;};
 const left=f.el(base+';ProgressForm;trpProgress;treepanel;tree'),right=f.el(base+';ProgressForm;trpProgress;grd;tbl');left.parent=panel;right.parent=panel;
 const cell=f.el(base+';ProgressForm;colProc');cell.parent=right;
 const cover={parent:cell,getAttribute:name=>name==='class'?'x-grid-cell-inner ':null,closest:q=>q.includes('ConsoleForm')?panel:cell,
  getBoundingClientRect:()=>({x:1118,y:757,width:160,height:23})};
 panel.getBoundingClientRect=()=>({x:324,y:600,width:956,height:200});
 close.getBoundingClientRect=()=>({x:1259,y:605,width:20,height:20});
 f.portDom.getBoundingClientRect=()=>({x:1225,y:757,width:6,height:9});
 const root={isModel:true,internalId:'1053',data:{loaded:true},childNodes:[{isModel:true,internalId:'last',data:{Status:fault==='running'?2:3,CanCancelProcess:false,ModelNode:fault==='foreign-node'?{}:f.node.data},childNodes:[]}]};
 if(fault==='no-owned-node')delete root.childNodes[0].data.ModelNode;
 const store={$className:'Ext.data.TreeStore',isLoading:()=>false,getRoot:()=>root};
 f.nativeControls.set(left.id,{el:{dom:left},getStore:()=>store});f.nativeControls.set(right.id,{el:{dom:right},getStore:()=>fault==='foreign-store'?{}:store});
 f.nativeControls.set(close.id,{el:{dom:fault==='foreign-close'?{}:close},disabled:fault==='disabled'});
 if(fault==='duplicate')f.el(base);
 const query=f.document.querySelectorAll;f.document.querySelectorAll=q=>{
  if((fault==='foreign-window'&&q==='.x-window,.x-menu')||(fault==='mask'&&q.includes('[role="dialog"]')))return [{checkVisibility:()=>true}];
  return query(q);
 };
 let covered=true,closes=0;
 f.document.elementFromPoint=(x,y)=>y<650?(fault==='covered-close'?cover:close):(covered?cover:f.portDom);
 const click=f.page.mouse.click;f.page.mouse.click=async(x,y,options)=>{
  if(options.button==='right')return click(x,y,options);
  closes++;assert.deepEqual([x,y],[1269,615]);
  if(fault==='changed-port')f.port.data={};
  if(fault==='lost-reply')throw Error('console close reply lost');
  if(fault==='deadline')f.task.deadline=Date.now()-1;
  if(fault!=='persistent'){covered=false;panel.visible=false;}
 };
 f.page.waitForTimeout=async ms=>{await new Promise(resolve=>setTimeout(resolve,ms));};
 const evaluate=f.page.evaluate;f.page.evaluate=(fn,arg)=>{if(fault==='changed-before-close'&&arg.mode==='console_close_issued')f.port.data={};return evaluate(fn,arg);};
 const started=Date.now(),r=await f.run();
 if(['none','mf'].includes(fault)){
  assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(closes,1);assert.equal(f.gestures.length,2);
  assert.ok(r.trace.some(t=>t.event===direction+'_port_console_closed'));
 }else{
  assert.notEqual(r.status,'SUCCEEDED');assert.equal(f.gestures.length,0);
  assert.equal(closes,['changed-port','persistent','lost-reply','deadline'].includes(fault)?1:0);
  assert.ok(Date.now()-started<2000);
  if(['persistent','lost-reply'].includes(fault)){assert.equal(r.status,'AMBIGUOUS');await f.run();assert.equal(closes,1);}
 }
});

test('port opening binds menu and wizard native identities and replays without another gesture',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.port_guid,'port');
 assert.equal(f.gestures.length,2);assert.equal(r.trace.at(-1).event,'output_port_wizard_verified');
 const again=await f.run();assert.equal(again.status,'SUCCEEDED',again.error);assert.equal(again.replayed,true);assert.equal(f.gestures.length,2);
});

for(const fault of ['none','missing','reserved','menu','foreign-port','foreign-node','foreign-workflow','foreign-root','replaced-root','changed-data','dialog'])
 test('reconcile a stopped input opening without issuing any gesture: '+fault,async()=>{
  const f=fixture('input');assert.equal((await f.run()).status,'SUCCEEDED');
  const opening=f.prep.inputPortOpenReceipts.get('open');
  if(fault==='missing')f.prep.inputPortOpenReceipts.clear();
  if(fault==='reserved')opening.phase='reserved';
  if(fault==='menu')opening.phase='menu_issued';
  if(fault==='foreign-port')f.portTree.FModelNodePort={};
  if(fault==='foreign-node')f.portTree.ParentNode.ParentNode.FGuid='foreign';
  if(fault==='foreign-workflow')f.portTree.ParentNode.ParentNode.ParentNode={};
  if(fault==='foreign-root')f.wizard.FView.el.dom={};
  if(fault==='replaced-root'){
   const oldRoot=f.wizard.FView.el.dom,query=f.document.querySelectorAll;
   f.wizard.FView.el.dom=f.el(oldRoot.tid);
   f.document.querySelectorAll=selector=>query(selector).filter(element=>element!==oldRoot);
  }
  if(fault==='changed-data')f.port.data={};
  if(fault==='dialog')f.dialog.visible=true;
  if(fault==='dialog')f.task.deadline=Date.now()+100;
  const gestures=f.gestures.length;
  const result=await openPreparedOutputPort(f.page,{...f.task,reconcile_only:true},f.readNode);
  assert.equal(f.gestures.length,gestures);
  if(fault==='none'){
   assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(result.verified,true);
   assert.equal(result.opening_operation_id,'open');assert.equal(opening.phase,'verified');
  }else assert.notEqual(result.status,'SUCCEEDED',JSON.stringify(result));
  if(fault==='reserved')assert.equal(f.prep.inputPortOpenReceipts.get('open'),opening);
 });

test('a timed-out native input click without a witnessed wizard can release only on its original graph',async()=>{
 const f=fixture('input'),locator=f.page.locator,workflow=f.card.Controller.Node.data.node;
 f.page.locator=selector=>{
  const loc=locator(selector),click=loc.click;
  loc.click=async options=>{
   await click(options);
   if(selector.includes('mniConfigurePort')&&!options.trial)throw Error('Native click deadline elapsed');
  };
  return loc;
 };
 const stopped=await f.run();
 assert.equal(stopped.status,'AMBIGUOUS');
 assert.ok(stopped.trace.some(e=>e.event==='input_port_open_issued'));
 assert.ok(!stopped.trace.some(e=>e.event==='input_port_open_returned'));
 const result=await openPreparedOutputPort(f.page,{...f.task,reconcile_only:true},f.readNode);
 assert.equal(result.status,'NOT_APPLIED');
 assert.match(result.error,/wizard instance was not witnessed/);
 assert.equal(f.prep.inputPortOpenReceipts.get('open').phase,'open_issued');
 f.card.Controller.FController=f.graph;
 f.card.Controller.Node.data.node=workflow;
 f.wizard.FView.el.dom.visible=false;
 const released=await openPreparedOutputPort(f.page,{...f.task,
  release_opening:{surface:'wizard',port_guid:'port',native_index:0}},f.readNode);
 assert.equal(released.status,'SUCCEEDED',released.error);
 assert.equal(released.opening_operation_id,'open');
 assert.deepEqual(f.gestures,[f.portDom.tid,'mn;mniConfigurePort']);
});

for(const replaced of [false,true])test('release on the quiet graph checks the original input object: replaced='+replaced,async()=>{
 const f=fixture('input'),workflow=f.card.Controller.Node.data.node;
 assert.equal((await f.run()).status,'SUCCEEDED');
 f.card.Controller.FController=f.graph;
 f.card.Controller.Node.data.node=workflow;
 f.wizard.FView.el.dom.visible=false;
 if(replaced)f.node.FPorts[0].FCollection[0]={...f.port};
 const task={...f.task,release_opening:{surface:'wizard',port_guid:'port',native_index:0}};
 const result=await openPreparedOutputPort(f.page,task,f.readNode);
 if(replaced){
  assert.equal(result.status,'NOT_APPLIED');
  assert.match(result.error,/Retained port menu graph changed/);
 }else{
  assert.equal(result.status,'SUCCEEDED',result.error);
  assert.equal(result.phase,'released');
  assert.equal((await openPreparedOutputPort(f.page,task,f.readNode)).phase,'released');
 }
 assert.deepEqual(f.gestures,[f.portDom.tid,'mn;mniConfigurePort']);
});

test('serialized input reconciliation verifies the retained opening without using the opening path',async()=>{
 const f=fixture('input'),ref=f.task.binding.workflow_ref;
 ref.tab_tid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
 [...f.prep.receipts.values()][0].tab.tid=ref.tab_tid;
 ref.navigation_path=[{tid:ref.prefix+';cnrNaviMode;b.s_Workflow',label:'Workflow'}];
 assert.equal((await f.run()).status,'SUCCEEDED');
 const opening=f.prep.inputPortOpenReceipts.get('open');opening.phase='open_issued';
 const {binding,direction,...options}=f.task;
 const result=await vm.runInNewContext('('+makePreparedInputPortReconcileCode(binding,options)+')',{Date})(f.page);
 assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(opening.phase,'verified');
 assert.equal(result.opening_operation_id,'open');assert.equal(f.gestures.length,2);
});

for(const icon of [null,'bg-vendor-icon-exportnative'])test('an input opening deadline before witnessing a wizard cannot authorize wizard cleanup: '+icon,async()=>{
 const f=icon?textExportFixture(1):fixture('input'),locator=f.page.locator;
 if(icon)f.node.FIconCls=icon;
 f.page.locator=selector=>{
  const control=locator(selector),click=control.click;
  control.click=async options=>{
   await click(options);
   if(selector.includes('mniConfigurePort')&&!options?.trial)f.task.deadline=Date.now()-1;
  };
  return control;
 };
 const failed=await f.run();
 assert.equal(failed.status,'AMBIGUOUS');assert.equal(failed.cleanup_complete,false);
 assert.ok(failed.trace.some(e=>e.event==='input_port_open_returned'));
 assert.equal(f.prep.inputPortOpenReceipts.get('open').phase,'open_issued');
 const reconciled=await openPreparedOutputPort(f.page,{...f.task,deadline:Date.now()+10000,reconcile_only:true},f.readNode);
 assert.equal(reconciled.status,'NOT_APPLIED');assert.match(reconciled.error,/wizard instance was not witnessed/);
 assert.equal(f.prep.inputPortOpenReceipts.get('open').phase,'open_issued');
 assert.equal(f.gestures.length,2);
});

for(const script of ['javascript','python'])
for(const fault of ['none','nonempty','foreign-type','foreign-column'])test('empty '+script+' input admits only its disabled native delete header '+fault,async()=>{
 const f=fixture('input'),base='MF;TF;WizrdMCF;TuneDataSourceMappingWizard;';
 f.node.FIconCls='bg-vendor-icon-'+(fault==='foreign-type'?'calcdata':script);
 const root=f.wizard.FView.el.dom,column=f.el(base+'colTargetDelete');column.parent=root;
 f.nativeControls.set(column.id,{el:{dom:fault==='foreign-column'?{}:column},disabled:true});
 for(const key of ['grdSourceColumns;tbl','grdTargetColumns;tbl']){
  const el=f.el(base+key);el.parent=root;
  const items=fault==='nonempty'?[{}]:[];
  f.nativeControls.set(el.id,{el:{dom:el},getStore:()=>({$className:'Ext.data.Store',
   isLoading:()=>false,getCount:()=>items.length,getTotalCount:()=>items.length,getData:()=>({items})})});
 }
 const mask=f.el(null);mask.parentElement=column;mask.textContent='';
 mask.getAttribute=name=>name==='role'?null:null;
 mask.classList={contains:name=>name==='x-mask'};
 f.flags.finishMasks=[mask];f.task.deadline=Date.now()+150;
 const result=await f.run();assert.equal(result.status,fault==='none'?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result));
});

// A reopened package whose upstream has not run yet: Loginom shows any node an empty mapping with the same disabled header.
for(const [name,fills] of [['stays empty',false],['fills in late',true]])test('input of an ordinary node is admitted once its loaded mapping '+name,async()=>{
 const f=fixture('input'),base='MF;TF;WizrdMCF;TuneDataSourceMappingWizard;',opened=Date.now(),items=[];
 f.node.FIconCls='bg-vendor-icon-calcdata';
 const root=f.wizard.FView.el.dom,column=f.el(base+'colTargetDelete');column.parent=root;
 f.nativeControls.set(column.id,{el:{dom:column},disabled:true});
 for(const key of ['grdSourceColumns;tbl','grdTargetColumns;tbl']){
  const el=f.el(base+key);el.parent=root;
  f.nativeControls.set(el.id,{el:{dom:el},getStore:()=>({$className:'Ext.data.Store',
   isLoading:()=>false,getCount:()=>items.length,getTotalCount:()=>items.length,getData:()=>({items})})});
 }
 const mask=f.el(null);mask.parentElement=column;mask.textContent='';mask.getAttribute=()=>null;
 mask.classList={contains:name=>name==='x-mask'};
 f.flags.finishMasks=[mask];f.task.deadline=Date.now()+8000;
 f.page.waitForTimeout=ms=>new Promise(done=>setTimeout(done,ms));
 if(fills)setTimeout(()=>{items.push({});f.flags.finishMasks=[];},400);
 const result=await f.run(),spent=Date.now()-opened;
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 assert.ok(fills?spent<1500:spent>=1500&&spent<4000,String(spent));
});

function groupingBusy(f){
 const root=f.graph.FDiagram.FmxGraph.container,panel=f.el('MF;TF;ModelForm');
 panel.tagName='DIV';panel.getAttribute=key=>key==='data-tid'?panel.tid:key==='class'?'x-panel bg-mask-message':null;
 panel.classList={contains:key=>key==='bg-mask-message'};
 panel.contains=e=>e===panel||e===root||root.contains(e);
 f.graph.FView={el:{dom:panel}};f.node.FIconCls='bg-vendor-icon-groupdata';
 f.flags.graphMasks=[panel];return panel;
}

function calculatorBusy(){
 const f=fixture('input'),panel=groupingBusy(f);
 f.node.FIconCls='bg-vendor-icon-calcdata';
 const ref=f.task.binding.workflow_ref,prepared=[...f.prep.receipts.values()][0];
 ref.tab_tid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';prepared.tab.tid=ref.tab_tid;
 const crumb=f.el(ref.prefix+';cnrNaviMode;b.s_Workflow');crumb.textContent='Workflow';
 ref.navigation_path=[{tid:crumb.tid,label:crumb.textContent}];
 f.page.evaluate(()=>{
  const a=bg.app,p=[...__loginomDockPreparationV1.receipts.values()][0];
  a.WorkFlowTreeNode=class WorkFlowTreeNode{};a.PackageTreeNode=class PackageTreeNode{};
  Object.setPrototypeOf(p.nodeTargetWorkflowNode,a.WorkFlowTreeNode.prototype);
  Object.setPrototypeOf(p.packageNode,a.PackageTreeNode.prototype);
  p.nodeTargetWorkflowNode.ParentNode=p.packageNode;
  globalThis.getComputedStyle=()=>({visibility:'visible'});
 },null);
 f.run=()=>{
  const {binding,direction,...options}=f.task;
  return vm.runInNewContext('('+makePreparedInputPortOpenCode(binding,options)+')',{Date})(f.page);
 };
 return {f,panel};
}

for(const stage of ['begin','menu_issued','open_issued'])test('calculator input adapter waits read-only for ModelForm at '+stage,async()=>{
 const {f,panel}=calculatorBusy();let waits=0;
 if(stage!=='begin')f.flags.graphMasks=[];
 if(stage==='menu_issued'){
  const evaluate=f.page.evaluate;let reads=0;
  f.page.evaluate=(fn,arg)=>{const result=evaluate(fn,arg);if(!arg.mode&&arg.document_id==='doc'&&++reads===2)f.flags.graphMasks=[panel];return result;};
 }
 if(stage==='open_issued'){
  const locator=f.page.locator;f.page.locator=s=>{
   const l=locator(s),click=l.click;l.click=async o=>{await click(o);if(o?.trial)f.flags.graphMasks=[panel];};return l;
  };
 }
 f.page.waitForTimeout=async()=>{
  if(!f.flags.graphMasks.length)return;
  assert.equal(f.gestures.length,stage==='open_issued'?1:0);
  if(++waits===3)f.flags.graphMasks=[];
 };
 const result=await f.run();assert.equal(result.status,'SUCCEEDED',result.error);
 assert.equal(waits,3);assert.equal(f.gestures.length,2);
 assert.ok(result.trace.some(x=>x.event==='input_port_graph_busy'&&x.mode===stage&&x.samples===3));
});

for(const fault of ['persistent','deadline','foreign-native','foreign-workflow','foreign-node','foreign-mask','duplicate-root','dialog','changed-owner'])test('calculator input adapter refuses ModelForm '+fault,async t=>{
 if(['persistent','deadline'].includes(fault))t.mock.timers.enable({apis:['Date'],now:10000});
 const {f,panel}=calculatorBusy();
 if(fault==='foreign-native')f.graph.FView.el.dom={};
 if(fault==='foreign-workflow')f.card.Controller.Node.data.node={};
 if(fault==='foreign-node')f.node.FGuid='foreign';
 if(fault==='foreign-mask')f.flags.graphMasks.push({...panel,getAttribute:()=> 'foreign'});
 if(fault==='duplicate-root')f.el(panel.tid);
 if(fault==='dialog'){const attr=panel.getAttribute;panel.getAttribute=k=>k==='role'?'dialog':attr(k);}
 let waits=0;f.page.waitForTimeout=async()=>{
  waits++;assert.deepEqual(f.gestures,[]);
  if(fault==='persistent')t.mock.timers.tick(100);
  if(fault==='deadline')t.mock.timers.tick(20001);
  if(fault==='changed-owner')f.graph.FView.el.dom={};
 };
 const result=await f.run();assert.equal(result.status,'NOT_APPLIED',result.error);
 assert.equal(result.effect_possible,false);assert.equal(result.cleanup_complete,true);
 assert.deepEqual(f.gestures,[]);assert.equal(f.prep.inputPortOpenReceipts.size,0);
 assert.equal(waits,fault==='persistent'?200:['deadline','changed-owner'].includes(fault)?1:0);
});

function userBusy(f){
 const panel=groupingBusy(f);f.node.FIconCls='bg-vendor-icon-modelvariables';
 f.task.kind='variables';f.task.port=4;f.task.operation_id='values:readback:port';
 f.portDom.tid=f.portDom.tid.replace('Output_Data-0','Output_Var-4');
 f.portDom.getAttribute=key=>key==='data-tid'?f.portDom.tid:null;
 Object.assign(f.port,{FPortIndex:4,FType:1,FSubType:3});f.portTree.FIndex=4;
 f.wizard.FModelSocket=f.wizard.FModelEnginePort;
 const prepared=[...f.prep.receipts.values()][0];
 prepared.nodeTargetPortIdentities=new Map([[f.port,{graph:f.graph.FDiagram.FmxGraph,node:f.node,cell:f.port.FCell,guid:f.port.FGuid,data:f.port.data,tid:f.portDom.tid}]]);
 f.page.evaluate(()=>{
  const a=bg.app;a.ModelUnitItemTreeNode=class ModelUnitItemTreeNode{};a.ModelServiceNodeTreeNode=a.ModelNodeTreeNode;
  [...__loginomDockPreparationV1.receipts.values()][0].nodeTargetWorkflowNode.ParentNode=new a.ModelUnitItemTreeNode();
 },null);
 return panel;
}

test('user independent readback after Done waits for its own ModelForm mask before opening output four',async()=>{
 const f=fixture();userBusy(f);let waits=0;
 f.page.waitForTimeout=async()=>{
  if(!f.flags.graphMasks.length)return;
  waits++;assert.deepEqual(f.gestures,[]);f.flags.graphMasks=[];
 };
 const result=await f.run();assert.equal(result.status,'SUCCEEDED',result.error);
 assert.equal(waits,1);assert.equal(f.gestures.length,2);
 assert.ok(result.trace.some(x=>x.event==='output_port_graph_busy'&&x.mode==='begin'));
});

for(const fault of ['foreign-tid','foreign-native','foreign-workflow','foreign-node','foreign-mask','duplicate-root','dialog','non-root','locked','persistent','changed-owner'])test('user readback mask refuses '+fault,async()=>{
 const f=fixture(),panel=userBusy(f);
 if(fault==='foreign-tid')panel.getAttribute=()=> 'foreign';
 if(fault==='foreign-native')f.graph.FView.el.dom={};
 if(fault==='foreign-workflow')f.card.Controller.Node.data.node={};
 if(fault==='foreign-node')f.node.FGuid='foreign';
 if(fault==='foreign-mask')f.flags.graphMasks.push({...panel,getAttribute:()=> 'foreign'});
 if(fault==='duplicate-root')f.el(panel.tid);
 if(fault==='dialog'){const attr=panel.getAttribute;panel.getAttribute=k=>k==='role'?'dialog':attr(k);}
 if(fault==='non-root')[...f.prep.receipts.values()][0].nodeTargetWorkflowNode.ParentNode={};
 if(fault==='locked')f.node.FLocked=true;
 let waits=0;f.page.waitForTimeout=async()=>{
  waits++;
  if(fault==='persistent')f.task.deadline=Date.now()-1;
  if(fault==='changed-owner')f.graph.FView.el.dom={};
 };
 const result=await f.run();assert.equal(result.status,'NOT_APPLIED',result.error);
 assert.equal(result.effect_possible,false);assert.equal(result.cleanup_complete,true);assert.deepEqual(f.gestures,[]);
 assert.equal(waits,['persistent','changed-owner'].includes(fault)?1:0);
});

for(const icon of ['groupdata','quality','sorting','filterdata'])for(const stage of ['begin','menu_issued','open_issued'])test(icon+' waits for its bound graph mask at '+stage,async()=>{
 const f=fixture('input');let waits=0;
 const busy=()=>{groupingBusy(f);f.node.FIconCls='bg-vendor-icon-'+icon;};
 if(stage==='begin')busy();
 if(stage==='menu_issued'){
  const read=f.readNode;let reads=0;
  const runRead=async(...args)=>{const result=await read(...args);if(++reads===2)busy();return result;};
  f.run=()=>openPreparedOutputPort(f.page,f.task,runRead);
 }
 if(stage==='open_issued'){
  const locator=f.page.locator;f.page.locator=s=>{
   const l=locator(s),click=l.click;l.click=async o=>{await click(o);if(o?.trial)busy();};return l;
  };
 }
 f.page.waitForTimeout=async()=>{
  if(!f.flags.graphMasks?.length)return;
  waits++;assert.equal(f.gestures.length,stage==='open_issued'?1:0);
  f.flags.graphMasks=[];
 };
 const result=await f.run();assert.equal(result.status,'SUCCEEDED',result.error);
 assert.equal(waits,1);assert.equal(f.gestures.length,2);
 assert.ok(result.trace.some(x=>x.event==='input_port_graph_busy'&&x.mode===stage));
});

for(const variant of ['foreign-tid','foreign-native','foreign-workflow','foreign-node','foreign-mask','duplicate-root','dialog','persistent','changed-node'])test('Sort busy mask refuses '+variant,async()=>{
 const f=fixture('input'),panel=groupingBusy(f);
 f.node.FIconCls='bg-vendor-icon-sorting';
 if(variant==='foreign-tid')panel.getAttribute=()=> 'other';
 if(variant==='foreign-native')f.graph.FView.el.dom={};
 if(variant==='foreign-workflow')f.card.Controller.Node.data.node={};
 if(variant==='foreign-node')f.node.FGuid='other';
 if(variant==='foreign-mask')f.flags.graphMasks.push({...panel,getAttribute:()=> 'foreign'});
 if(variant==='duplicate-root')f.el(panel.tid);
 if(variant==='dialog'){const attr=panel.getAttribute;panel.getAttribute=k=>k==='role'?'dialog':attr(k);}
 let waits=0;f.page.waitForTimeout=async()=>{
  waits++;
  if(variant==='persistent')f.task.deadline=Date.now()-1;
  if(variant==='changed-node')f.node.FGuid='other';
 };
 const result=await f.run();assert.equal(result.status,'NOT_APPLIED',result.error);
 assert.equal(result.effect_possible,false);assert.equal(result.cleanup_complete,true);assert.deepEqual(f.gestures,[]);
 assert.equal(waits,['persistent','changed-node'].includes(variant)?1:0);
});

for(const [icon,stage] of [['groupdata','begin'],['sorting','open_issued'],['groupdata','finish']])
 test(icon+' keeps waiting for its own 40-second ModelForm mask at '+stage,async t=>{
  t.mock.timers.enable({apis:['Date'],now:10000});
  const f=fixture('input'),panel=groupingBusy(f);
  f.node.FIconCls='bg-vendor-icon-'+icon;
  f.task.deadline=Date.now()+60000;
  let wizardTree;
  if(stage==='finish'){
   f.flags.graphMasks=[];
   assert.equal((await f.run()).status,'SUCCEEDED');
   wizardTree=f.card.Controller.Node.data.node;
   const workflow=[...f.prep.receipts.values()][0].nodeTargetWorkflowNode;
   f.card.Controller.FController=f.graph;f.card.Controller.Node.data.node=workflow;f.wizard.FView.el.dom.visible=false;
  }
  if(stage==='open_issued'){
   f.flags.graphMasks=[];
   const locate=f.page.locator;
   f.page.locator=selector=>{
    const l=locate(selector),click=l.click;
    if(selector.includes('mniConfigurePort'))l.click=async options=>{await click(options);if(options.trial)f.flags.graphMasks=[panel];};
    return l;
   };
  }else f.flags.graphMasks=[panel];
  const waitUntil=Date.now()+40000,evalBrowser=f.page.evaluate;
  f.page.waitForTimeout=async ms=>{t.mock.timers.tick(ms);};
  f.page.evaluate=(fn,arg)=>{
   if(f.flags.graphMasks.length&&Date.now()>=waitUntil){
    f.flags.graphMasks=[];
    if(stage==='finish'){f.card.Controller.FController=f.wizard;f.card.Controller.Node.data.node=wizardTree;f.wizard.FView.el.dom.visible=true;}
   }
   return evalBrowser(fn,arg);
  };
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',result.error);
  assert.ok(result.trace.some(event=>event.event==='input_port_graph_busy'&&event.mode===stage&&event.samples===400));
  assert.equal(f.gestures.length,2);
 });

for(const fault of ['blocker','wait-timeout','trial-error','click-error','lazy-menu','foreign-port','null-owner','replacement','root','cell',
 'hide-noop','hide-error','unseen','observed-gone','mask-after-hide'])
 test('menu-only input failure closes only the confirmed native menu: '+fault,async()=>{
  const f=fixture('input'),native=f.graph.FPortContextMenu;
  f.node.FIconCls='bg-vendor-icon-sorting';
  let closes=0,replacementCloses=0;
  native.hide=()=>{
   closes++;
   if(fault==='hide-error')throw Error('Hide failed');
   if(fault!=='hide-noop'){f.menu.visible=false;f.graph.FCurrentPortMenu=null;}
   if(fault==='mask-after-hide')f.flags.graphMasks=[f.el('foreign-mask')];
  };
  if(fault==='lazy-menu')delete f.graph.FPortContextMenu;
  const click=f.page.mouse.click;
  f.page.mouse.click=async(...args)=>{
   await click(...args);
   if(fault==='blocker')f.dialog.visible=true;
   if(fault==='click-error')throw Error('Right click failed after dispatch');
   if(fault==='lazy-menu')f.graph.FPortContextMenu=native;
   if(fault==='foreign-port')f.graph.FCurrentPortMenu={};
   if(fault==='null-owner'||fault==='unseen')f.graph.FCurrentPortMenu=null;
   if(fault==='unseen')f.menu.visible=false;
   if(fault==='replacement')f.graph.FPortContextMenu={...native,hide:()=>{replacementCloses++;}};
   if(fault==='root'){
    const graph=f.graph.FDiagram.FmxGraph;
    graph.container.visible=false;graph.container.tid='detached-graph';
    graph.container=f.el('MF;TF;ModelForm;cmpDiagram');
   }
   if(fault==='cell')f.port.FCell={};
  };
  const locator=f.page.locator;
  f.page.locator=selector=>{
   const control=locator(selector);
   if(!selector.includes('mniConfigurePort'))return control;
   if(['wait-timeout','unseen','root','cell','replacement','null-owner','foreign-port','hide-noop','hide-error','mask-after-hide'].includes(fault))
    control.waitFor=async()=>{throw Error('Menu timed out');};
   if(fault!=='blocker')control.click=async options=>{
    assert.equal(options.trial,true);
    if(fault==='observed-gone'){f.menu.visible=false;f.graph.FCurrentPortMenu=null;}
    throw Error('Trial click refused');
   };
   return control;
  };
  const result=await f.run(),clean=['wait-timeout','trial-error','click-error','lazy-menu','observed-gone'].includes(fault);
  assert.equal(result.status,clean?'NOT_APPLIED':'AMBIGUOUS',result.error);
  assert.equal(result.cleanup_complete,clean);
  assert.equal(result.effect_possible,!clean);
  assert.equal(closes,['foreign-port','null-owner','replacement','root','cell','unseen','observed-gone'].includes(fault)?0:1);
  assert.equal(replacementCloses,0);
  if(fault==='blocker')assert.equal(f.dialog.visible,true);
  assert.deepEqual(f.gestures,[f.portDom.tid]);
  assert.ok(!result.trace.some(event=>event.event==='input_port_open_issued'));
  const closing=result.trace.find(event=>event.event===(clean?'input_port_menu_closed':'input_port_menu_cleanup_failed'));
  assert.ok(closing, JSON.stringify(result.trace));
  if(!clean)assert.ok(closing.reason?.length);
  assert.equal(f.prep.inputPortOpenReceipts.get('open').phase,clean?'released':'menu_issued');
 });

for(const fault of ['trial-error','blocker'])test('output menu failure retains the original ambiguous result: '+fault,async()=>{
 const f=fixture('output');
 let hides=0;f.graph.FPortContextMenu.hide=()=>{hides++;f.menu.visible=false;};
 const click=f.page.mouse.click;
 f.page.mouse.click=async(...args)=>{await click(...args);if(fault==='blocker')f.dialog.visible=true;};
 const locate=f.page.locator;
 f.page.locator=s=>{
  const l=locate(s);
  if(fault==='trial-error'&&s.includes('mniConfigurePort'))l.click=async()=>{throw Error('Trial refused');};
  return l;
 };
 const result=await f.run();
 assert.equal(result.status,'AMBIGUOUS',result.error);
 assert.equal(result.cleanup_complete,false);assert.equal(result.effect_possible,true);
 assert.equal(hides,0);assert.equal(f.menu.visible,true);
 assert.equal(f.prep.outputPortOpenReceipts.get('open').phase,'menu_issued');
});

test('input menu timeout reserves time for the exact native hide and readback',async t=>{
 t.mock.timers.enable({apis:['Date'],now:10000});
 const f=fixture('input'),locate=f.page.locator;
 f.task.deadline=Date.now()+4000;
 let timeLeft;
 f.graph.FPortContextMenu.hide=()=>{timeLeft=f.task.deadline-Date.now();f.menu.visible=false;};
 f.page.locator=s=>{
  const l=locate(s);
  if(s.includes('mniConfigurePort'))l.waitFor=async({timeout})=>{
   t.mock.timers.tick(timeout);throw Error('Menu wait expired');
  };
  return l;
 };
 const result=await f.run();
 assert.equal(timeLeft,1000);
 assert.equal(result.status,'NOT_APPLIED',result.error);
});

for(const mode of ['menu','open_issued'])test('an owned mask leaves time to hide the input menu at '+mode,async t=>{
 t.mock.timers.enable({apis:['Date'],now:10000});
 const f=fixture('input'),evaluate=f.page.evaluate;
 f.task.deadline=Date.now()+4000;
 f.page.waitForTimeout=async ms=>t.mock.timers.tick(ms);
 f.page.evaluate=(fn,arg)=>{
  if(arg.mode===mode&&!f.flags.graphMasks)groupingBusy(f);
  return evaluate(fn,arg);
 };
 let timeLeft;
 f.graph.FPortContextMenu.hide=()=>{timeLeft=f.task.deadline-Date.now();f.menu.visible=false;};
 const failed=await f.run();
 assert.equal(timeLeft,1000);
 assert.equal(failed.status,'AMBIGUOUS');
 assert.ok(failed.trace.some(e=>e.event==='input_port_graph_busy'&&e.mode===mode));
 assert.equal(failed.trace.find(e=>e.event==='input_port_menu_cleanup_failed')?.reason,'Original port opening graph is blocked');
 assert.equal(f.prep.inputPortOpenReceipts.get('open').phase,'menu_issued');
 assert.deepEqual(f.gestures,[f.portDom.tid]);
});

test('a replacement native menu cannot inherit permission to configure a port',async()=>{
 const f=fixture('input'),locate=f.page.locator;
 let hides=0;
 f.page.locator=s=>{
  const l=locate(s),click=l.click;
  if(s.includes('mniConfigurePort'))l.click=async options=>{
   await click(options);
   if(options.trial)f.graph.FPortContextMenu={...f.graph.FPortContextMenu,hide:()=>{hides++;}};
  };
  return l;
 };
 const result=await f.run();
 assert.equal(result.status,'AMBIGUOUS',result.error);
 assert.equal(hides,0);
 assert.deepEqual(f.gestures,[f.portDom.tid]);
 assert.ok(!result.trace.some(event=>event.event==='input_port_open_issued'));
});

for(const mode of ['begin','menu_issued'])test('a floating Ext menu without mn prevents a new port gesture at '+mode,async()=>{
 const f=fixture('input'),foreign=f.el('other-menu');
 foreign.visible=mode==='begin';
 const query=f.document.querySelectorAll;
 f.document.querySelectorAll=s=>s==='.x-menu'?[...query(s),foreign]:query(s);
 let reads=0;
 const r=await openPreparedOutputPort(f.page,f.task,async(...args)=>{
  if(++reads===2)foreign.visible=true;
  return f.readNode(...args);
 });
 assert.equal(r.status,'NOT_APPLIED');assert.match(r.error,/existing context menu/);
 assert.deepEqual(f.gestures,[]);
 assert.equal(r.trace.some(event=>event.event==='input_port_reserved'),mode==='menu_issued');
});

for(const fault of ['none','unseen','visible-menu','foreign-menu','foreign-port','foreign-wizard','foreign-graph','changed-port'])
 test('reconcile a menu-only opening on its original graph: '+fault,async()=>{
  const f=fixture('input');
  f.page.locator=()=>({waitFor:async()=>{throw Error('Menu wait failed');}});
  f.graph.FPortContextMenu.hide=()=>{};
  if(fault==='unseen'){
   const click=f.page.mouse.click;
   f.page.mouse.click=async(...args)=>{await click(...args);f.menu.visible=false;f.graph.FCurrentPortMenu=null;};
  }
  const failed=await f.run();
  assert.equal(failed.status,'AMBIGUOUS');
  if(fault!=='visible-menu')f.menu.visible=false;
  if(fault==='foreign-menu')f.el('mn');
  if(fault==='foreign-port')f.graph.FCurrentPortMenu={};
  if(fault==='foreign-wizard')f.el('MF;TF;WizrdMCF');
  if(fault==='foreign-graph')f.card.Controller.FController={...f.graph};
  if(fault==='changed-port')f.port.data={};
  const result=await openPreparedOutputPort(f.page,{...f.task,reconcile_only:true},f.readNode);
  const quiet=['none','unseen'].includes(fault);
  assert.equal(result.status,quiet?'SUCCEEDED':'NOT_APPLIED',result.error);
  if(quiet){
   assert.equal(result.surface,'graph');
   assert.equal(result.port_guid,'port');
  }
  assert.equal(f.prep.inputPortOpenReceipts.get('open').phase,'menu_issued');
  assert.deepEqual(f.gestures,[f.portDom.tid]);
 });

for(const fault of ['phase','GUID','native index'])test('final release refuses a stopped input opening with changed '+fault,async()=>{
 const f=fixture('input');
 f.page.locator=()=>({waitFor:async()=>{throw Error('Menu wait failed');}});
 f.graph.FPortContextMenu.hide=()=>{};
 assert.equal((await f.run()).status,'AMBIGUOUS');
 f.menu.visible=false;
 const receipt=f.prep.inputPortOpenReceipts.get('open');
 if(fault==='phase')receipt.phase='reserved';
 const expected={surface:'graph',port_guid:fault==='GUID'?'foreign':'port',native_index:fault==='native index'?1:0};
 const result=await openPreparedOutputPort(f.page,{...f.task,release_opening:expected},f.readNode);
 assert.equal(result.status,'NOT_APPLIED');
 assert.match(result.error,/Original input opening receipt changed/);
 assert.equal(receipt.phase,fault==='phase'?'reserved':'menu_issued');
 assert.deepEqual(f.gestures,[f.portDom.tid]);
});

for(const icon of ['groupdata','sorting'])test(icon+' deactivation question permits only the same bound busy graph',async()=>{
 for(const foreign of [false,true]){
  const f=fixture('input');f.flags.deactivation=true;
  const locator=f.page.locator;f.page.locator=s=>{
   const l=locator(s),click=l.click;l.click=async o=>{
    await click(o);
    if(!o?.trial&&s.includes('mniConfigurePort')){groupingBusy(f);f.node.FIconCls='bg-vendor-icon-'+icon;if(foreign)f.flags.graphMasks.push({...f.flags.graphMasks[0],getAttribute:()=> 'foreign'});}
   };return l;
  };
  const result=await f.run();assert.equal(result.status,foreign?'AMBIGUOUS':'SUCCEEDED',result.error);
  assert.equal(f.gestures.length,foreign?2:3);
 }
});
test('outline SVG clones cannot replace or duplicate a port inside the prepared graph',async()=>{
 for(const direction of ['input','output']){
  const f=fixture(direction);const clone=f.el(f.portDom.tid);clone.getBoundingClientRect=()=>({x:0,y:0,width:0,height:0});
  assert.equal((await f.run()).status,'SUCCEEDED');assert.equal(f.gestures.length,2);
  const duplicate=fixture(direction);duplicate.el(duplicate.portDom.tid).parent=duplicate.portDom.parent;
  assert.equal((await duplicate.run()).status,'NOT_APPLIED');assert.equal(duplicate.gestures.length,0);
  const missing=fixture(direction);missing.portDom.parent=null;
  assert.equal((await missing.run()).status,'NOT_APPLIED');assert.equal(missing.gestures.length,0);
 }
});
test('foreign menu stops before Configure and unresolved opening never repeats right click',async()=>{
 const f=fixture();f.flags.foreignMenu=true;const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.equal(f.gestures.length,1);
 f.flags.foreignMenu=false;await f.run();assert.equal(f.gestures.length,1);
});
test('foreign port tree cannot become a successful opening receipt',async()=>{
 const f=fixture();f.flags.foreignWizard=true;const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.equal(f.gestures.length,2);
 assert.equal(f.prep.outputPortOpenReceipts.get('open').phase,'open_issued');
});
// Live r03 (7.4.2): after the canvas was scrolled, a node sat at its left edge and its input port lay under
// Loginom's main toolbar, so the port had no free point and the opening stopped.
for(const direction of ['input','output'])for(const fault of ['none','no-room','foreign-cover'])test('a port under the main toolbar scrolls only its own canvas once: '+direction+' '+fault,async()=>{
 const f=fixture(direction),root=f.graph.FDiagram.FmxGraph.container;
 const bar=f.el('MF;cntMain;tlbMainToolbar');bar.getBoundingClientRect=()=>({x:0,y:0,width:48,height:800});
 const icon={tagName:'SPAN',parent:bar,getAttribute:key=>key==='role'?'presentation':null,getBoundingClientRect:()=>({x:0,y:192,width:48,height:48}),
  closest:q=>fault!=='foreign-cover'&&q.includes('tlbMainToolbar')?bar:null};
 root.scrollLeft=fault==='no-room'?0:300;root.getBoundingClientRect=()=>({x:48,y:0,width:952,height:800});
 const initial=root.scrollLeft,at=()=>23+(initial-root.scrollLeft);
 f.portDom.getBoundingClientRect=()=>({x:at(),y:222,width:6,height:9});
 f.document.elementFromPoint=(x,y)=>x<48?icon:f.portDom;
 const r=await f.run();
 if(fault==='none'){
  assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(f.gestures.length,2);
  assert.ok(at()>=64,String(at()));assert.equal(root.scrollLeft,300-Math.ceil(48+16-23));
  assert.ok(r.trace.some(t=>t.event===direction+'_port_toolbar_scrolled'));
 }else{
  assert.notEqual(r.status,'SUCCEEDED');assert.equal(f.gestures.length,0);
  assert.equal(root.scrollLeft,fault==='no-room'?0:300);assert.match(r.error,/Port has no observed interaction point/);
 }
});
// Live r03 again: after clearing the toolbar the port lay under the workflow tree panel beside the canvas.
for(const direction of ['input','output'])test('a port under docked panels scrolls its own canvas past each of them: '+direction,async()=>{
 const f=fixture(direction),root=f.graph.FDiagram.FmxGraph.container;
 const bar=f.el('MF;cntMain;tlbMainToolbar');bar.getBoundingClientRect=()=>({x:0,y:0,width:48,height:800});
 const tree={tagName:'DIV',getAttribute:key=>key==='class'?'x-panel x-tree-panel':null,getBoundingClientRect:()=>({x:48,y:0,width:275,height:800}),contains:()=>false};
 const cover=(panel,box)=>({tagName:'IMG',getAttribute:key=>key==='role'?'presentation':null,getBoundingClientRect:()=>box,
  closest:q=>q.includes('tlbMainToolbar')?(panel===bar?bar:null):q.includes('.x-panel')?(panel===tree?tree:null):null});
 const icon=cover(bar,{x:0,y:192,width:48,height:48}),elbow=cover(tree,{x:54,y:209,width:16,height:23});
 root.scrollLeft=400;root.getBoundingClientRect=()=>({x:323,y:0,width:677,height:800});
 const initial=root.scrollLeft,at=()=>23+(initial-root.scrollLeft);
 f.portDom.getBoundingClientRect=()=>({x:at(),y:222,width:6,height:9});
 f.document.elementFromPoint=(x,y)=>x<48?icon:x<323?elbow:f.portDom;
 const r=await f.run();
 assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(f.gestures.length,2);
 assert.ok(at()>=339,String(at()));
 assert.equal(r.trace.filter(t=>t.event===direction+'_port_toolbar_scrolled').length,2);
});
test('unknown target and blocked graph cause no gesture',async()=>{
 for(const change of [f=>{f.task.port=1;},f=>{f.node.FLocked=true;},f=>{f.flags.loading=1;},f=>{f.menu.visible=true;}]){
  const f=fixture();change(f);const r=await f.run();assert.equal(r.status,'NOT_APPLIED',r.error);assert.equal(f.gestures.length,0);
 }
});
test('blocked opening reports only bounded layer and parent identity',async()=>{
 for(const long of [false,true]){
  const f=fixture('input');
  const parent={tagName:'DIV',getAttribute:key=>key==='data-tid'?'MF;TF;WizrdMCF':key==='class'?'x-panel':null};
  const mask={tagName:'DIV',parentElement:parent,textContent:'PRIVATE_TEXT',value:'PRIVATE_VALUE',
   getAttribute:key=>key==='class'?(long?'"\n\\'.repeat(1000):'x-mask'):key==='role'?'presentation':null,
   classList:{contains:()=>false},checkVisibility:()=>true};
  const query=f.document.querySelectorAll;
  f.document.querySelectorAll=q=>q==='[role="dialog"],.x-mask,.x-mask-msg,.bg-mask-message'?[mask]:query(q);
  const result=await f.run();
  assert.equal(result.status,'NOT_APPLIED');assert.deepEqual(f.gestures,[]);
  assert.match(result.error,/Port opening blocked: /);assert.ok(result.error.length<=500);
  assert.ok(!result.error.includes('PRIVATE_TEXT'));assert.ok(!result.error.includes('PRIVATE_VALUE'));
  const d=JSON.parse(result.error.slice(result.error.indexOf(': ')+2));
  assert.equal(d.mode,'begin');assert.equal(d.layer.tag,'div');
  if(!long){assert.equal(d.layer.class,'x-mask');assert.equal(d.parent.tid,'MF;TF;WizrdMCF');}
 }
});
test('verified opening refuses a different wizard or a reused operation target',async()=>{
 const f=fixture();assert.equal((await f.run()).status,'SUCCEEDED');f.wizard.FModelEnginePort={};assert.equal((await f.run()).verified,false);assert.equal(f.gestures.length,2);
 f.task.port=1;assert.equal((await f.run()).verified,false);assert.equal(f.gestures.length,2);
});
test('pre-gesture reservation can be released after a no-effect refusal',async()=>{
 const f=fixture();f.flags.foreignHit=true;
 assert.equal((await f.run()).status,'NOT_APPLIED');assert.equal(f.prep.outputPortOpenReceipts.size,0);assert.equal(f.gestures.length,0);
 f.flags.foreignHit=false;assert.equal((await f.run()).status,'SUCCEEDED');assert.equal(f.gestures.length,2);
});

test('reopened ports may omit the lazy FPortIndex but must retain their native cell and tree index',async()=>{
 const f=fixture();delete f.port.FPortIndex;assert.equal((await f.run()).status,'SUCCEEDED');
 const wrong=fixture();wrong.port.FPortIndex=1;assert.equal((await wrong.run()).status,'NOT_APPLIED');assert.equal(wrong.gestures.length,0);
});

test('active port opening confirms its bound question once and replay performs no gestures',async()=>{
 const f=fixture();f.flags.deactivation=true;
 const result=await f.run();assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.gestures.slice(-1),['msgbox;tlb;yes']);assert.equal(f.gestures.length,3);
 assert.deepEqual(result.trace.map(t=>t.event),['output_port_reserved','output_port_menu_issued','output_port_menu_verified','output_port_open_issued','output_port_open_returned','output_port_deactivation_question_verified','output_port_deactivation_issued','output_port_wizard_verified']);
 assert.equal((await f.run()).status,'SUCCEEDED');assert.equal(f.gestures.length,3);
});

for(const direction of ['input','output'])for(const [condition,change] of Object.entries({
 one_dialog:f=>{const query=f.document.querySelectorAll,extra=f.el('foreign-dialog');f.document.querySelectorAll=q=>q==='[role="dialog"],.x-message-box'?[f.dialog,extra]:query(q);},
 native_dialog:f=>{f.nativeControls.get(f.dialog.id).el.dom={};},
 question:f=>{f.dialog.innerText='PRIVATE_UI_TEXT_SECRET'.repeat(1000);},
 graph:f=>{f.card.Controller.FController={constructor:{name:'OtherController'}};},
 port:f=>{f.graph.FCurrentPortMenu={};},
 unlocked:f=>{f.node.FLocked=true;},
 workflow:f=>{f.card.Controller.Node.data.node={};},
}))test(direction+' port refusal diagnoses '+condition+' without confirming the dialog',async()=>{
 const f=fixture(direction);f.flags.deactivation=true;f.flags.beforeConfirm=()=>change(f);
 const result=await f.run(),prefix='Port deactivation question owner changed: ';
 assert.equal(result.status,'AMBIGUOUS');assert.equal(result.effect_possible,true);assert.equal(result.cleanup_complete,false);
 assert.equal(f.gestures.length,2);assert.equal(f.prep[direction+'PortOpenReceipts'].get('open').phase,'open_issued');
 assert.ok(result.error.startsWith(prefix),result.error);
 const diagnostic=JSON.parse(result.error.slice(prefix.length));
 assert.deepEqual(diagnostic.checks,{one_dialog:condition!=='one_dialog',native_dialog:condition!=='native_dialog',question:condition!=='question',
  graph:condition!=='graph',port:condition!=='port',unlocked:condition!=='unlocked',workflow:condition!=='workflow'});
 assert.equal(diagnostic.controller,condition==='graph'?'OtherController':'ModelForm');
 assert.equal(diagnostic.wizard_visible,false);
 assert.ok(Buffer.byteLength(result.error)<=500);assert.ok(!result.error.includes('PRIVATE_UI_TEXT_SECRET'));
});

test('port refusal bounds the controller class and never includes the rejected UI text',async()=>{
 const f=fixture('input');f.flags.deactivation=true;f.flags.beforeConfirm=()=>{
  f.graph.constructor={name:'C'.repeat(1000)};f.dialog.innerText='PRIVATE_UI_TEXT_SECRET'.repeat(1000);f.wizard.FView.el.dom.visible=true;
 };
 const result=await f.run(),prefix='Port deactivation question owner changed: ';
 assert.ok(result.error.startsWith(prefix),result.error);
 const diagnostic=JSON.parse(result.error.slice(prefix.length));
 assert.equal(diagnostic.controller,'C'.repeat(64));assert.equal(diagnostic.checks.question,false);assert.equal(diagnostic.wizard_visible,true);
 assert.ok(Buffer.byteLength(result.error)<=500);assert.ok(!result.error.includes('PRIVATE_UI_TEXT_SECRET'));
 assert.equal(f.gestures.length,2);
});

for(const direction of ['input','output'])test(direction+' successful port opening does not emit refusal diagnostics',async()=>{
 const f=fixture(direction);f.flags.deactivation=true;const result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(f.gestures.length,3);
 for(const key of ['checks','controller','wizard_visible'])assert.ok(!JSON.stringify(result).includes('"'+key+'"'));
 assert.equal(result.error,undefined);
});

test('deactivation ignores hidden controls retained by an earlier dialog',async()=>{
 for(const direction of ['input','output'])for(const name of ['yes','no','cancel']){
  const f=fixture(direction);f.flags.deactivation=true;
  const stale=f.el('msgbox;tlb;'+name);stale.visible=false;
  stale.textContent='Предыдущий диалог';f.nativeControls.set(stale.id,{el:{dom:stale}});
  const result=await f.run();assert.equal(result.status,'SUCCEEDED',direction+':'+name+':'+result.error);
  assert.equal(f.gestures.length,3);assert.equal(f.gestures.at(-1),'msgbox;tlb;yes');
  const observed=result.trace.find(t=>t.event===direction+'_port_deactivation_issued').confirmation_controls;
  assert.equal(observed.find(c=>c.tid==='msgbox;tlb;'+name).matches,2);
  assert.ok(observed.every(c=>c.visible_matches===1));
 }
});

// D33 live B15 №2 (Beta 1, ses_d83e69b77ffeTQ0cRM8WvpvJ4d, switch-x): after a native error box Ext numbered the port
// question «msgbox-1»; its buttons were looked up only as msgbox;tlb;* («Port confirmation control changed: yes
// {"matches":1,"visible_matches":0…}») and the opening stayed AMBIGUOUS with the question still open.
test('D33 deactivation confirms a numbered message box next to retained hidden msgbox buttons',async()=>{
 for(const direction of ['input','output']){
  const f=fixture(direction);f.flags.deactivation=true;
  for(const c of Object.values(f.confirmation)){const tid=c.tid.replace(/^msgbox;/,'msgbox-1;');c.tid=tid;c.getAttribute=()=>tid;}
  for(const name of ['yes','no','cancel']){const stale=f.el('msgbox;tlb;'+name);stale.visible=false;f.nativeControls.set(stale.id,{el:{dom:stale}});}
  const result=await f.run();
  assert.equal(result.status,'SUCCEEDED',direction+': '+result.error);
  assert.equal(f.gestures.length,3);assert.equal(f.gestures.at(-1),'msgbox-1;tlb;yes');
  const observed=result.trace.find(t=>t.event===direction+'_port_deactivation_issued').confirmation_controls;
  assert.equal(JSON.stringify(observed.map(c=>[c.tid,c.matches,c.visible_matches])),JSON.stringify([['msgbox-1;tlb;yes',2,1],['msgbox-1;tlb;no',2,1],['msgbox-1;tlb;cancel',2,1]]));
 }
});

test('deactivation refuses visible duplicate or foreign confirmation controls',async()=>{
 for(const name of ['yes','no','cancel'])for(const variant of ['duplicate','foreign']){
  const f=fixture('input');f.flags.deactivation=true;
  if(variant==='duplicate'){
   const duplicate=f.el('msgbox;tlb;'+name);duplicate.parent=f.dialog;
   duplicate.textContent=f.confirmation[name].textContent;f.nativeControls.set(duplicate.id,{el:{dom:duplicate}});
  }else f.confirmation[name].parent={};
  assert.equal((await f.run()).status,'AMBIGUOUS',name+':'+variant);
  assert.equal(f.gestures.length,2);
 }
});

test('deactivation rechecks question, node, port, dialog and control before Yes',async()=>{
 const changes=[
  f=>{f.dialog.innerText=f.dialog.innerText.replace('порта','узла');},
  f=>{f.graph.FCurrentPortMenu={};},f=>{f.node.data={};},f=>{f.port.data={};},
  f=>{f.node.FLocked=true;},f=>{f.card.Controller.Node.data.node={};},
  f=>{f.confirmation.yes.textContent='Другой ответ';},
  f=>{f.nativeControls.get(f.confirmation.yes.id).disabled=true;},
  f=>{f.nativeControls.set(f.dialog.id,{el:{dom:f.dialog}});},
  f=>{f.dialog.visible=false;},
 ];
 for(const [i,change] of changes.entries()) {
  const f=fixture();f.flags.deactivation=true;f.flags.beforeConfirm=()=>change(f);
  const result=await f.run();assert.equal(result.status,'AMBIGUOUS',String(i));
  assert.equal(f.gestures.length,2,String(i));assert.equal(f.prep.outputPortOpenReceipts.get('open').phase,'open_issued');
 }
});

test('lost Yes response retains issued receipt and reconciles without another confirmation',async()=>{
 const f=fixture();f.flags.deactivation=true;f.flags.lostConfirmation=true;
 const first=await f.run();assert.equal(first.status,'AMBIGUOUS');assert.equal(f.gestures.length,3);
 assert.equal(f.prep.outputPortOpenReceipts.get('open').phase,'deactivation_issued');
 const second=await f.run();assert.equal(second.status,'SUCCEEDED',second.error);assert.equal(f.gestures.length,3);
});

test('input port binds its own group and socket without accepting the output engine port',async()=>{
 const f=fixture('input'),r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.direction,'input');
 assert.equal(f.prep.inputPortOpenReceipts.get('open').enginePort,f.wizard.FModelSocket);
 const again=await f.run();assert.equal(again.replayed,true);assert.equal(f.gestures.length,2);
 f.wizard.FModelEnginePort=f.wizard.FModelSocket;f.wizard.FModelSocket={};
 assert.equal((await f.run()).verified,false);assert.equal(f.gestures.length,2);
});

function textExportFixture(wizardIndex=0) {
 const f=fixture('input');
 f.node.FIconCls='bg-vendor-icon-exporttextfile';
 f.portTree.FIndex=wizardIndex;
 const group=f.portTree.ParentNode,nodeTree=group.ParentNode;
 group.FSubNodes={FParentNode:group,FItems:Array.from({length:wizardIndex+1},(_,i)=>i===wizardIndex?f.portTree:{FIndex:i,FModelNodePort:{}})};
 f.portTree.FCollection=group.FSubNodes;
 nodeTree.FInputPortsRootNode=group;
 return f;
}

for(const [name,icon] of [['Excel','bg-vendor-icon-exportexcelfile'],['LGD','bg-vendor-icon-exportnative']])
 for(const fault of ['none','foreign-root','foreign-collection','foreign-parent','missing-tree','duplicate-port','duplicate-tree','unbounded','non-array'])
 test(name+' export binds its distinct owned input tree slot: '+fault,async()=>{
  const f=textExportFixture(1),group=f.portTree.ParentNode;
  f.node.FIconCls=icon;
  if(fault==='foreign-root')group.ParentNode.FInputPortsRootNode={};
  if(fault==='foreign-collection')f.portTree.FCollection={};
  if(fault==='foreign-parent')group.FSubNodes.FParentNode={};
  if(fault==='missing-tree')group.FSubNodes.FItems[1]={FModelNodePort:{}};
  if(fault==='duplicate-port')group.FSubNodes.FItems[0].FModelNodePort=f.port.data;
  if(fault==='duplicate-tree')group.FSubNodes.FItems[0]=f.portTree;
  if(fault==='unbounded')group.FSubNodes.FItems.length=101;
  if(fault==='non-array')group.FSubNodes.FItems={0:f.portTree,length:1};
  const result=await f.run();
  if(fault==='none'){
   assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(result.native_index,0);assert.equal(result.wizard_index,1);
   assert.equal((await f.run()).status,'SUCCEEDED');assert.equal(f.gestures.length,2);
  }else assert.equal(result.status,'AMBIGUOUS');
 });

for(const [name,icon] of [['Excel','exportexcelfile'],['Text','exporttextfile'],['LGD','exportnative'],['REST','restclient']])
 for(const fault of ['none','foreign-root','foreign-collection','foreign-parent','missing-tree','duplicate-port','duplicate-tree'])
 test(name+' variable input requires its own collection slot: '+fault,async()=>{
  const f=textExportFixture(),group=f.portTree.ParentNode,items=group.FSubNodes.FItems;
  f.node.FIconCls='bg-vendor-icon-'+icon;
  f.task.kind='variables';
  f.portDom.tid=f.portDom.tid.replace('Input_Data-0','Input_Var-1');
  f.portDom.getAttribute=()=>f.portDom.tid;
  Object.assign(f.port,{FType:0,FSubType:3,FPortIndex:1});
  f.portTree.FIndex=fault==='none'?null:1;
  items.push({FModelNodePort:{}});
  if(fault==='foreign-root')group.ParentNode.FInputPortsRootNode={};
  if(fault==='foreign-collection')f.portTree.FCollection={};
  if(fault==='foreign-parent')group.FSubNodes.FParentNode={};
  if(fault==='missing-tree')items[0]={FModelNodePort:f.port.data};
  if(fault==='duplicate-port')items[1].FModelNodePort=f.port.data;
  if(fault==='duplicate-tree')items[1]=f.portTree;
  const result=await f.run();
  if(fault==='none'){
   assert.equal(result.status,'SUCCEEDED',result.error);
   assert.equal(result.port,0);assert.equal(result.native_index,1);assert.equal(result.wizard_index,0);
   assert.equal(f.portTree.FIndex,null);
   assert.equal((await f.run()).replayed,true);
   f.port.FSubType=4;
   f.portTree.FIndex=1;
   assert.equal((await f.run()).status,'AMBIGUOUS');
   f.port.FSubType=3;
   f.portTree.FIndex=null;
   items.reverse();
   assert.equal((await f.run()).status,'AMBIGUOUS');
  }else assert.equal(result.status,'AMBIGUOUS');
  assert.equal(f.gestures.length,2);
 });

for(const index of [0,1])test('text export confirms its owned slot without materializing lazy FIndex '+index,async()=>{
 const f=textExportFixture(index);f.portTree.FIndex=null;
 const r=await f.run();
 assert.equal(r.status,'SUCCEEDED',r.error);
 assert.equal(r.native_index,0);assert.equal(r.wizard_index,index);
 assert.equal(f.portTree.FIndex,null);assert.equal(f.gestures.length,2);
 f.portTree.FIndex=1-index;
 const replay=await f.run();assert.equal(replay.status,'SUCCEEDED',replay.error);
 assert.equal(replay.wizard_index,index);assert.equal(f.gestures.length,2);
});

for(const fault of ['port','wizard','collection','slot'])test('text export retains its verified slot and owner: '+fault,async()=>{
 const f=textExportFixture();
 assert.equal((await f.run()).status,'SUCCEEDED');
 if(fault==='port')f.port.data={};
 if(fault==='wizard')f.card.Controller.FController=Object.assign(Object.create(Object.getPrototypeOf(f.wizard)),f.wizard);
 if(fault==='collection'){
  const group=f.portTree.ParentNode;group.FSubNodes={...group.FSubNodes};f.portTree.FCollection=group.FSubNodes;
 }
 if(fault==='slot')f.portTree.FCollection.FItems.unshift({FModelNodePort:{}});
 const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.equal(r.verified,false);assert.equal(f.gestures.length,2);
});

for(const hidden of [true,false])for(const wizardIndex of [0,1])test(`text export binds its cached input tree at index ${wizardIndex}, hidden=${hidden}`,async()=>{
 const f=textExportFixture(wizardIndex);
 await f.page.evaluate(hidden=>{globalThis.bg.app.IsFileConnectionHidden=hidden;},hidden);

 const r=await f.run();
 assert.equal(r.status,'SUCCEEDED',r.error);
 assert.equal(r.port,0);
 assert.equal(r.native_index,0);
 assert.equal(r.wizard_index,wizardIndex);
 assert.equal(f.port.FPortIndex,0);
 assert.equal((await f.run()).replayed,true);
 assert.equal(f.gestures.length,2);

 const collection=f.portTree.FCollection;
 f.portTree.ParentNode.FSubNodes={...collection};
 assert.equal((await f.run()).verified,false);
 f.portTree.ParentNode.FSubNodes=collection;
 f.portTree.FModelNodePort={};
 assert.equal((await f.run()).verified,false);
 assert.equal(f.gestures.length,2);
});

test('text export uses the owned collection slot even when the numeric index cache is stale',async()=>{
 const f=textExportFixture();
 await f.page.evaluate(()=>{globalThis.bg.app.IsFileConnectionHidden=true;},null);
 f.portTree.FIndex=2;
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.wizard_index,0);
});

for(const fault of ['missing','foreign-root','foreign-collection','foreign-parent','missing-tree','duplicate-port','duplicate-tree','unbounded','non-array'])test('text export rejects unproven cached tree ownership: '+fault,async()=>{
 const f=textExportFixture(1),group=f.portTree.ParentNode;
 if(fault==='missing')delete group.FSubNodes;
 if(fault==='foreign-root')group.ParentNode.FInputPortsRootNode={};
 if(fault==='foreign-collection')f.portTree.FCollection={};
 if(fault==='foreign-parent')group.FSubNodes.FParentNode={};
 if(fault==='missing-tree')group.FSubNodes.FItems[1]={FModelNodePort:{}};
 if(fault==='duplicate-port')group.FSubNodes.FItems[0].FModelNodePort=f.port.data;
 if(fault==='duplicate-tree')group.FSubNodes.FItems[0]=f.portTree;
 if(fault==='unbounded')group.FSubNodes.FItems.length=101;
 if(fault==='non-array')group.FSubNodes.FItems={0:f.portTree,length:1};
 assert.match((await f.run()).error,/Opened port wizard owner differs/);
});
test('unresolved opposite-direction port opening prevents a new gesture',async()=>{
 const f=fixture('input');f.flags.foreignMenu=true;await f.run();
 f.task.direction='output';f.task.operation_id='another';f.flags.foreignMenu=false;
 const r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.equal(f.gestures.length,1);
});

for (const direction of ['input', 'output']) test(`${direction} port ignores hidden stale menus but rejects two visible menus`, async()=>{
 const f=fixture(direction),old=f.el('mn'),button=f.el('mn;mniConfigurePort');button.parent=old;old.visible=false;button.visible=false;
 assert.equal((await f.run()).status,'SUCCEEDED');assert.equal(f.gestures.length,2);
 const g=fixture(direction),duplicate=g.el('mn');duplicate.visible=false;
 const click=g.page.mouse.click;g.page.mouse.click=async(...args)=>{await click(...args);duplicate.visible=true;};
 assert.equal((await g.run()).status,'AMBIGUOUS');assert.equal(g.gestures.length,1);
});

for(const icon of ['bg-vendor-icon-uniondata','bg-vendor-icon-coluniondata'])test(icon+' dynamic SVG creation index is rebound to the native tabular ordinal',async()=>{
 const f=fixture('input');f.node.FIconCls=icon;f.portDom.tid='MF;TF;Graph;Node;Input_Data-3';f.portDom.getAttribute=()=>f.portDom.tid;
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.native_index,0);assert.equal(r.port,0);assert.equal(r.port_guid,'port');
 const bad=fixture('input');bad.node.FIconCls=icon;bad.port.FPortIndex=1;assert.equal((await bad.run()).status,'NOT_APPLIED');assert.equal(bad.gestures.length,0);
});

test('Union third port keeps logical 2, SVG 3 and native tree 2 distinct',async()=>{
 const f=fixture('input');f.node.FIconCls='bg-vendor-icon-uniondata';f.task.port=2;f.port.FPortIndex=2;f.portTree.FIndex=2;
 f.portDom.tid='MF;TF;Graph;Node;Input_Data-3';f.portDom.getAttribute=()=>f.portDom.tid;
 const ports=[0,1].map(i=>{const p={FGuid:'prior-'+i,FCell:{},FPortIndex:i,data:{},parent:f.node};const dom=f.el('MF;TF;Graph;Node;Input_Data-'+i);dom.parent=f.portDom.parent;dom.getBoundingClientRect=()=>({x:i*30,y:0,width:20,height:20});return {p,dom};});
 f.portDom.getBoundingClientRect=()=>({x:60,y:0,width:20,height:20});f.node.FPorts[0].FCollection.unshift(...ports.map(x=>x.p));
 f.graph.FDiagram.FmxGraph.getCellAt=x=>x<30?ports[0].p.FCell:x<60?ports[1].p.FCell:f.port.FCell;
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.port,2);assert.equal(r.native_index,2);assert.equal(r.trace[0].port_tid,'MF;TF;Graph;Node;Input_Data-3');
});

test('Enrich dynamic SVG creation index is rebound to the native tabular ordinal',async()=>{
 const f=fixture('input');f.node.FIconCls='bg-vendor-icon-enrichdata';f.portDom.tid='MF;TF;Graph;Node;Input_Data-3';f.portDom.getAttribute=()=>f.portDom.tid;
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.native_index,0);assert.equal(r.port,0);assert.equal(r.port_guid,'port');
 const bad=fixture('input');bad.node.FIconCls='bg-vendor-icon-enrichdata';bad.port.FPortIndex=1;assert.equal((await bad.run()).status,'NOT_APPLIED');assert.equal(bad.gestures.length,0);
});

test('Enrich third port keeps logical 2, SVG 3 and native tree 2 distinct',async()=>{
 const f=fixture('input');f.node.FIconCls='bg-vendor-icon-enrichdata';f.task.port=2;f.port.FPortIndex=2;f.portTree.FIndex=2;
 f.portDom.tid='MF;TF;Graph;Node;Input_Data-3';f.portDom.getAttribute=()=>f.portDom.tid;
 const ports=[0,1].map(i=>{const p={FGuid:'prior-'+i,FCell:{},FPortIndex:i,data:{},parent:f.node};const dom=f.el('MF;TF;Graph;Node;Input_Data-'+i);dom.parent=f.portDom.parent;dom.getBoundingClientRect=()=>({x:i*30,y:0,width:20,height:20});return {p,dom};});
 f.portDom.getBoundingClientRect=()=>({x:60,y:0,width:20,height:20});f.node.FPorts[0].FCollection.unshift(...ports.map(x=>x.p));
 f.graph.FDiagram.FmxGraph.getCellAt=x=>x<30?ports[0].p.FCell:x<60?ports[1].p.FCell:f.port.FCell;
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.port,2);assert.equal(r.native_index,2);assert.equal(r.trace[0].port_tid,'MF;TF;Graph;Node;Input_Data-3');
});

for(const icon of ['bg-vendor-icon-coluniondata','bg-vendor-icon-replacecolumns'])test(icon+' attached input keeps logical/native 1 while its SVG index is 2',async()=>{
 const f=fixture('input');f.node.FIconCls=icon;f.task.port=1;f.port.FPortIndex=1;f.portTree.FIndex=1;
 f.portDom.tid='MF;TF;Graph;Node;Input_Data-2';f.portDom.getAttribute=()=>f.portDom.tid;
 const prior={FGuid:'main',FCell:{},FPortIndex:0,data:{},parent:f.node};
 const dom=f.el('MF;TF;Graph;Node;Input_Data-0');dom.parent=f.portDom.parent;dom.getBoundingClientRect=()=>({x:0,y:0,width:20,height:20});
 f.portDom.getBoundingClientRect=()=>({x:30,y:0,width:20,height:20});f.node.FPorts[0].FCollection.unshift(prior);
 f.graph.FDiagram.FmxGraph.getCellAt=x=>x<30?prior.FCell:f.port.FCell;
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.port,1);assert.equal(r.native_index,1);assert.equal(r.trace[0].port_tid,'MF;TF;Graph;Node;Input_Data-2');
});

test('covered port refuses opening before any mouse gesture',async()=>{const f=fixture();f.flags.foreignHit=true;const r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.equal(r.effect_possible,false);assert.deepEqual(f.gestures,[]);});

for(const direction of ['input','output'])for(const tid of ['ttip','ttip-1','ttip-12','ttip-other','ttip-1-menu'])for(const variant of ['hidden','delayed','persistent','foreign','changed-port','no-neutral-point','duplicate'])test(direction+' port tooltip recovery: '+tid+' '+variant,async()=>{
 const f=fixture(direction),moves=[],waits=[];
 await f.page.evaluate(()=>{globalThis.innerWidth=1280;},null);
 f.portDom.getBoundingClientRect=()=>({x:1225,y:757,width:6,height:9});
 const root=f.graph.FDiagram.FmxGraph.container;
 root.getBoundingClientRect=()=>({x:324,y:100,width:950,height:694});
 const tooltip=f.el(variant==='foreign'?'foreign-tooltip':tid);
 tooltip.getAttribute=name=>name==='data-tid'?tooltip.tid:name==='class'?'x-tip x-layer x-tip-default x-border-box':null;
 if(variant==='duplicate')f.el(tid);
 const cover={tagName:'DIV',getAttribute:name=>name==='class'?'x-autocontainer-innerCt':name==='role'?'presentation':null,closest:()=>tooltip,getBoundingClientRect:()=>({x:1168,y:692,width:106,height:102})};
 let covered=true;
 f.document.elementFromPoint=(x,y)=>x>1200&&y>750?(covered?cover:f.portDom):root;
 f.graph.FDiagram.FmxGraph.getCellAt=(x,y)=>x>900&&y>650||variant==='no-neutral-point'?f.port.FCell:null;
 f.page.mouse.move=async(x,y)=>{
  moves.push([x,y]);
  assert.ok(x>=324&&x<1274&&y>=100&&y<794);
  if(variant==='hidden')covered=false;
  if(variant==='changed-port')f.port.data={};
 };
 f.page.waitForTimeout=async ms=>{
  if(!covered)return;
  waits.push(ms);
  if(variant==='delayed')covered=false;
  else await new Promise(resolve=>setTimeout(resolve,ms));
 };
 const started=Date.now();
 const r=await f.run();
 const recognized=/^ttip(?:-\d+)?$/.test(tid)&&!['foreign','duplicate'].includes(variant);
 if(recognized&&['hidden','delayed'].includes(variant)){
  assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(moves.length,1);assert.equal(f.gestures.length,2);
  assert.ok(r.trace.some(t=>t.event===direction+'_port_tooltip_cleared'));
  assert.equal(waits.length,variant==='delayed'?1:0);
 }else{
  assert.equal(r.status,'NOT_APPLIED',r.error);assert.equal(r.effect_possible,false);assert.equal(r.cleanup_complete,true);
  assert.equal(f.gestures.length,0);assert.equal((direction==='input'?f.prep.inputPortOpenReceipts:f.prep.outputPortOpenReceipts).size,0);
  assert.equal(moves.length,!recognized||variant==='no-neutral-point'?0:1);
  assert.ok(waits.length<=11);assert.ok(Date.now()-started<2000);
  if(recognized&&variant==='persistent')assert.match(r.error,/ttip still covers port/);
 }
});

for(const direction of ['input','output'])for(const long of [false,true])test('covered '+direction+' port retains bounded DOM identity without text; long='+long,async()=>{
 const f=fixture(direction);
 await f.page.evaluate(()=>{globalThis.innerWidth=1280;},null);
 f.portDom.getBoundingClientRect=()=>({x:1225,y:757,width:6,height:9});
 const anchor={tagName:'DIV',getAttribute:name=>name==='class'?'x-panel':name==='data-tid'?'owned-panel':null};
 const cover={tagName:'DIV',textContent:'PRIVATE_TEXT',value:'PRIVATE_VALUE',
  getAttribute:name=>name==='class'?(long?'"\n\\'.repeat(1000):'unknown-layer'):name==='role'?'presentation':null,
  getBoundingClientRect:()=>({x:1200,y:730,width:80,height:64}),closest:()=>anchor};
 f.document.elementFromPoint=()=>cover;
 const r=await f.run();
 assert.equal(r.status,'NOT_APPLIED');assert.equal(r.effect_possible,false);assert.equal(r.cleanup_complete,true);
 assert.equal(f.gestures.length,0);assert.equal((direction==='input'?f.prep.inputPortOpenReceipts:f.prep.outputPortOpenReceipts).size,0);
 assert.ok(r.error.startsWith('Port has no observed interaction point: '));
 assert.ok(r.error.length<=500);assert.ok(!r.error.includes('PRIVATE_TEXT'));assert.ok(!r.error.includes('PRIVATE_VALUE'));
 const d=JSON.parse(r.error.slice(r.error.indexOf(': ')+2));
 assert.deepEqual(d.port_box,[1225,757,6,9]);assert.deepEqual(d.point,[1228,761.5]);
 assert.equal(d.covering.tag,'div');assert.equal(d.covering.role,'presentation');
 if(!long){assert.equal(d.covering.class,'unknown-layer');assert.equal(d.anchor.tid,'owned-panel');}
});

test('control input identity comes from the exact cached cell ordinal, never a SVG number',async()=>{
 const f=fixture('input');f.task.kind='control';
 f.portDom.tid='MF;TF;Graph;Node;Input_ControlVar';f.portDom.getAttribute=()=>f.portDom.tid;
 const dataPort={FGuid:'data',FCell:{},FPortIndex:0,data:{},parent:f.node};
 f.node.FPorts[0].FCollection.unshift(dataPort);const prior=f.graph.FDiagram.FmxGraph.view.getState;f.graph.FDiagram.FmxGraph.view.getState=c=>c===dataPort.FCell?{cell:c,shape:{node:{}}}:prior(c);f.port.FPortIndex=1;f.portTree.FIndex=1;
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.native_index,1);assert.equal(r.port,0);
 assert.equal(f.prep.inputPortOpenReceipts.get('open').port,f.port);
});
test('control input opening refuses a misleading native ordinal without a gesture',async()=>{
 const f=fixture('input');f.task.kind='control';f.portDom.tid='MF;TF;Graph;Node;Input_ControlVar';f.portDom.getAttribute=()=>f.portDom.tid;
 f.port.FPortIndex=7;const r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.equal(f.gestures.length,0);
});

test('pending port opening reports bounded observed state without another gesture',async()=>{
 const f=fixture();f.flags.holdOpen=true;f.page.waitForTimeout=async()=>{f.task.deadline=Date.now()-1;};
 const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.equal(f.gestures.length,2);
 assert.deepEqual(r.trace.map(x=>x.event),['output_port_reserved','output_port_menu_issued','output_port_menu_verified','output_port_open_issued','output_port_open_returned','output_port_open_pending']);
 const pending=r.trace.at(-1);assert.equal(pending.samples,1);assert.equal(pending.last.wizard_count,1);
 assert.deepEqual(Array.from(pending.last.wizard_visible),[false]);assert.equal(pending.last.controller_type,'ModelForm');
 assert.equal(pending.last.port_menu_same,true);assert.equal(pending.last.node_locked,false);
});

test('an issued input Configure without its wizard still blocks a second opening',async()=>{
 const f=fixture('input');
 f.flags.holdOpen=true;
 f.page.waitForTimeout=async()=>{f.task.deadline=Date.now()-1;};
 assert.equal((await f.run()).status,'AMBIGUOUS');
 f.task.deadline=Date.now()+10000;
 assert.equal((await openPreparedOutputPort(f.page,{...f.task,reconcile_only:true},f.readNode)).status,'NOT_APPLIED');
 assert.equal(f.prep.inputPortOpenReceipts.get('open').phase,'open_issued');
 f.task.operation_id='another';
 const next=await f.run();
 assert.equal(next.status,'NOT_APPLIED');
 assert.match(next.error,/opening is unresolved/);
 assert.equal(f.gestures.length,2);
});


// D50 live A10 №5: Variables to Table opened an empty derived output. Its mapping wizard masked the same disabled
// delete-all header, and the opening waited for it as for loading until its deadline.
for(const wizard of ['DataSetOutputSocketWizard','DerivedDataSourceOutputSocketWizard'])
test('output wizard permits only its native disabled delete-column mask: '+wizard,async()=>{
 const variants=['valid','enabled','foreign-native','foreign-root','foreign-tid','duplicate-column','duplicate-mask','loading','message','dialog','text','input','foreign-port'];
 for(const variant of variants){
  const f=fixture(variant==='input'?'input':'output');
  const column=f.el('MF;TF;WizrdMCF;'+wizard+';colTargetDelete');column.parent=f.wizard.FView.el.dom;
  f.nativeControls.set(column.id,{el:{dom:column},disabled:true});
  const classes=new Set(['x-mask','x-border-box']);
  const mask={parentElement:column,textContent:'',checkVisibility:()=>true,classList:{contains:name=>classes.has(name)},getAttribute:()=>null};
  f.flags.finishMasks=[mask];
  if(variant==='enabled')f.nativeControls.get(column.id).disabled=false;
  if(variant==='foreign-native')f.nativeControls.get(column.id).el.dom={};
  if(variant==='foreign-root')column.parent={};
  if(variant==='foreign-tid')column.getAttribute=()=> 'other-column';
  if(variant==='duplicate-column')f.el(column.tid);
  if(variant==='duplicate-mask')f.flags.finishMasks.push({...mask});
  if(variant==='loading')classes.add('x-mask-msg');
  if(variant==='message')classes.add('bg-mask-message');
  if(variant==='dialog')mask.getAttribute=()=> 'dialog';
  if(variant==='text')mask.textContent='Loading';
  if(variant==='foreign-port')f.flags.foreignWizard=true;
  // A blocked settlement terminates deterministically without waiting in the test.
  f.page.waitForTimeout=async()=>{throw Error('settlement still blocked');};
  const result=await f.run();
  assert.equal(result.status,variant==='valid'?'SUCCEEDED':'AMBIGUOUS',variant+': '+result.error);
  assert.equal(f.gestures.length,2,variant);
 }
});


for(const direction of ['input','output'])for(const fault of ['own','foreign','window'])test('real DOM console overlay before '+direction+' port: '+fault,{
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER,timeout:30000,
},async()=>{
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  await page.setContent(`<style>body{margin:0}#graph{position:absolute;inset:0}#port{position:absolute;left:1225px;top:757px;width:6px;height:9px}
   #console{position:absolute;left:324px;top:600px;width:956px;height:200px;z-index:10}#close{position:absolute;left:935px;top:5px;width:20px;height:20px;padding:0;border:0}
   table{position:absolute;left:794px;top:157px;border-collapse:collapse}td{padding:0;width:160px;height:23px}.x-grid-cell-inner{width:160px;height:23px}</style>
   <div data-tid="tab" class="x-tab-active"></div><div id="graph" data-tid="MF;TF;ModelForm;cmpDiagram"><div id="node" data-tid="MF;TF;Graph;Node"><div id="port" data-tid="MF;TF;Graph;Node;${direction==='input'?'Input':'Output'}_Data-0"></div></div></div>
   <div id="console" data-tid="ConsoleForm"><button id="close" data-tid="ConsoleForm;btnClose">x</button>
   <div id="left" data-tid="ConsoleForm;ProgressForm;trpProgress;treepanel;tree"></div><div id="right" data-tid="ConsoleForm;ProgressForm;trpProgress;grd;tbl">
   <table><tr><td data-tid="ConsoleForm;ProgressForm;colProc"><div class="x-grid-cell-inner"></div></td></tr></table></div></div>`);
  await page.evaluate(fault=>{
   class ModelForm{};const el=id=>document.getElementById(id),data={},node={FGuid:'node',data,FLocked:false,FCell:{}},port={FGuid:'port',data:{},parent:node,FCell:{},FPortIndex:0};
   node.FPorts=[{FCollection:[port]}];const model=Object.assign(new ModelForm(),{
    FDiagram:{FNodes:{FCollection:[node]},FmxGraph:{container:el('graph'),getCellAt:()=>port.FCell,
     view:{getState:c=>({cell:c,shape:{node:c===node.FCell?el('node'):el('port')}})}}}
   });
   const workflow={},packageNode={},card={Controller:{FController:model}};
   globalThis.bg={app:{Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}}}}}}};
   globalThis.__loginomDockPreparationV1={document,id:'doc',receipts:new Map([['prep',{phase:'verified',workflowId:'flow',tab:document.querySelector('[data-tid="tab"]'),nodeTargetWorkflowNode:workflow,packageNode}]])};
   const root={isModel:true,internalId:'1053',data:{loaded:true},childNodes:[{isModel:true,data:{Status:3,CanCancelProcess:false,ModelNode:fault==='foreign'?{}:data},childNodes:[]}]};
   const store={$className:'Ext.data.TreeStore',isLoading:()=>false,getRoot:()=>root};
   const components=new Map(['left','right','close'].map(id=>[id,{el:{dom:el(id)},getStore:()=>store}]));
   globalThis.Ext={getCmp:id=>components.get(id)};
   el('close').onclick=()=>{el('console').style.display='none';};
   if(fault==='window'){const d=document.createElement('div');d.className='x-window';d.style='position:absolute;width:50px;height:50px';document.body.append(d);}
  },fault);
  const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF',tab_tid:'tab'},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
  const clicks=[],click=page.mouse.click.bind(page.mouse);page.mouse.click=async(x,y,options)=>{clicks.push([x,y,options.button]);await click(x,y,options);if(options.button==='right')throw Error('fixture ends after native port gesture');};
  const r=await openPreparedOutputPort(page,{binding,direction,port:0,operation_id:'open',origin:'null',build:'7.4.2',deadline:Date.now()+5000},async()=>({verified:true,surface:'graph',locked:false,node_id:'node'}));
  if(fault==='own'){
   assert.deepEqual(clicks,[[1269,615,'left'],[1228,761.5,'right']]);
   assert.ok(r.trace.some(t=>t.event===direction+'_port_console_closed'));assert.match(r.error,/fixture ends/);
  }else{assert.equal(r.status,'NOT_APPLIED',r.error);assert.deepEqual(clicks,[]);}
 }finally{await browser.close();}
});

function importVariablesBusy(){
 const f=fixture('input'),panel=groupingBusy(f);f.node.FIconCls='bg-vendor-icon-importtextfile';
 f.task.kind='variables';f.port.FType=0;f.port.FSubType=3;
 f.portDom.tid='MF;TF;Graph;Node;Input_Var-0';f.portDom.getAttribute=()=>f.portDom.tid;
 const group=f.portTree.ParentNode;
 const collection={FParentNode:group,FItems:[f.portTree]};
 group.FSubNodes=collection;group.ParentNode.FInputPortsRootNode=group;f.portTree.FCollection=collection;
 return {f,panel,collection};
}

for(const fault of ['none','wrong-group','wrong-collection','duplicate-port'])test('Import variable input proves its native slot with an unmaterialized index: '+fault,async()=>{
 const {f,collection}=importVariablesBusy();
 f.flags.graphMasks=[];f.portTree.FIndex=null;
 if(fault==='wrong-group')f.portTree.ParentNode.ParentNode.FInputPortsRootNode={};
 if(fault==='wrong-collection')f.portTree.FCollection={};
 if(fault==='duplicate-port')collection.FItems.push({FModelNodePort:f.port.data});
 const r=await f.run();
 if(fault==='none'){
  assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.native_index,0);assert.equal(r.wizard_index,0);
  assert.equal(f.portTree.FIndex,null);
  assert.equal((await f.run()).status,'SUCCEEDED');
 }else assert.equal(r.status,'AMBIGUOUS');
 assert.equal(f.gestures.length,2);
});

for(const fault of ['none','open-wizard','foreign-graph','changed-port','write-opening','menu','missing'])test('release an Import variable mapping read on its original quiet graph: '+fault,async()=>{
 const {f}=importVariablesBusy(),workflow=f.card.Controller.Node.data.node;
 f.flags.graphMasks=[];f.flags.foreignWizard=true;f.task.read_only=fault!=='write-opening';
 assert.equal((await f.run()).status,'AMBIGUOUS');
 const opening=f.prep.inputPortOpenReceipts.get('open');
 if(fault!=='open-wizard'){
  f.wizard.FView.el.dom.visible=false;
  f.card.Controller.FController=fault==='foreign-graph'?{...f.graph}:f.graph;
  f.card.Controller.Node.data.node=workflow;
  f.flags.loading=0;f.menu.visible=fault==='menu';
 }
 if(fault==='changed-port')f.port.data={};
 if(fault==='missing')f.prep.inputPortOpenReceipts.clear();
 const result=await openPreparedOutputPort(f.page,{...f.task,release_read:true,port_guid:'port'},f.readNode);
 assert.equal(result.status,fault==='none'?'SUCCEEDED':'NOT_APPLIED',result.error);
 assert.equal(opening.phase,fault==='none'?'released':'open_issued');
 assert.equal(f.gestures.length,2);
 if(fault==='none'){
  const repeated=await openPreparedOutputPort(f.page,{...f.task,release_read:true,port_guid:'port'},f.readNode);
  assert.equal(repeated.status,'SUCCEEDED');
  f.flags.foreignWizard=false;f.portTree.FModelNodePort=f.port.data;f.task.operation_id='next';
  assert.equal((await f.run()).status,'SUCCEEDED');
 }
});

for(const stage of ['begin','menu_issued','open_issued'])test('Import variables input waits for its exact native graph mask at '+stage,async()=>{
 const {f,panel}=importVariablesBusy();let waits=0;
 if(stage!=='begin')f.flags.graphMasks=[];
 if(stage==='menu_issued'){
  let reads=0;const read=f.readNode;
  f.run=()=>openPreparedOutputPort(f.page,f.task,async(...args)=>{const s=await read(...args);if(++reads===2)f.flags.graphMasks=[panel];return s;});
 }
 if(stage==='open_issued'){
  const locator=f.page.locator;f.page.locator=s=>{const l=locator(s),click=l.click;l.click=async o=>{await click(o);if(o?.trial)f.flags.graphMasks=[panel];};return l;};
 }
 f.page.waitForTimeout=async()=>{if(!f.flags.graphMasks.length)return;assert.equal(f.gestures.length,stage==='open_issued'?1:0);if(++waits===3)f.flags.graphMasks=[];};
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(waits,3);assert.equal(f.gestures.length,2);
 assert.ok(r.trace.some(t=>t.event==='input_port_graph_busy'&&t.mode===stage&&t.samples===3));
});
for(const fault of ['foreign-tid','foreign-native','foreign-workflow','foreign-node','foreign-mask','duplicate-root','dialog','persistent','changed-owner'])test('Import variable graph wait refuses '+fault,async()=>{
 const {f,panel}=importVariablesBusy();
 if(fault==='foreign-tid')panel.getAttribute=()=> 'foreign';
 if(fault==='foreign-native')f.graph.FView.el.dom={};
 if(fault==='foreign-workflow')f.card.Controller.Node.data.node={};
 if(fault==='foreign-node')f.node.FGuid='foreign';
 if(fault==='foreign-mask')f.flags.graphMasks.push({...panel,getAttribute:()=> 'foreign'});
 if(fault==='duplicate-root')f.el(panel.tid);
 if(fault==='dialog'){const get=panel.getAttribute;panel.getAttribute=k=>k==='role'?'dialog':get(k);}
 let waits=0;f.page.waitForTimeout=async()=>{waits++;if(fault==='persistent')f.task.deadline=Date.now()-1;if(fault==='changed-owner')f.graph.FView.el.dom={};};
 const r=await f.run();assert.equal(r.status,'NOT_APPLIED',r.error);assert.equal(r.effect_possible,false);assert.equal(r.cleanup_complete,true);assert.equal(f.gestures.length,0);
 assert.equal(waits,['persistent','changed-owner'].includes(fault)?1:0);
});

// LAB-1963: REST variables input after its data input mapping Done saw the
// workflow's own ModelForm bg-mask-message and refused at begin.
function restVariablesBusy(){
 const {f,panel}=importVariablesBusy();f.node.FIconCls='bg-vendor-icon-restclient';
 return {f,panel};
}
for(const stage of ['begin','menu_issued','open_issued'])test('REST variables input waits for its exact native graph mask at '+stage,async()=>{
 const {f,panel}=restVariablesBusy();let waits=0;
 if(stage!=='begin')f.flags.graphMasks=[];
 if(stage==='menu_issued'){
  let reads=0;const read=f.readNode;
  f.run=()=>openPreparedOutputPort(f.page,f.task,async(...args)=>{const s=await read(...args);if(++reads===2)f.flags.graphMasks=[panel];return s;});
 }
 if(stage==='open_issued'){
  const locator=f.page.locator;f.page.locator=s=>{const l=locator(s),click=l.click;l.click=async o=>{await click(o);if(o?.trial)f.flags.graphMasks=[panel];};return l;};
 }
 f.page.waitForTimeout=async()=>{if(!f.flags.graphMasks.length)return;assert.equal(f.gestures.length,stage==='open_issued'?1:0);if(++waits===3)f.flags.graphMasks=[];};
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(waits,3);assert.equal(f.gestures.length,2);
 assert.ok(r.trace.some(t=>t.event==='input_port_graph_busy'&&t.mode===stage&&t.samples===3));
});
for(const fault of ['foreign-tid','foreign-native','foreign-workflow','foreign-node','foreign-mask','duplicate-root','dialog','persistent','changed-owner','locked-node'])test('REST variable graph wait refuses '+fault,async()=>{
 const {f,panel}=restVariablesBusy();
 if(fault==='foreign-tid')panel.getAttribute=()=> 'foreign';
 if(fault==='foreign-native')f.graph.FView.el.dom={};
 if(fault==='foreign-workflow')f.card.Controller.Node.data.node={};
 if(fault==='foreign-node')f.node.FGuid='foreign';
 if(fault==='foreign-mask')f.flags.graphMasks.push({...panel,getAttribute:()=> 'foreign'});
 if(fault==='duplicate-root')f.el(panel.tid);
 if(fault==='dialog'){const get=panel.getAttribute;panel.getAttribute=k=>k==='role'?'dialog':get(k);}
 if(fault==='locked-node')f.node.FLocked=true;
 let waits=0;f.page.waitForTimeout=async()=>{waits++;if(fault==='persistent')f.task.deadline=Date.now()-1;if(fault==='changed-owner')f.graph.FView.el.dom={};};
 const r=await f.run();assert.equal(r.status,'NOT_APPLIED',r.error);assert.equal(r.effect_possible,false);assert.equal(r.cleanup_complete,true);assert.equal(f.gestures.length,0);
 assert.equal(waits,['persistent','changed-owner'].includes(fault)?1:0);
});
test('REST variables input graph wait reaches the original deadline before any gesture',async t=>{
 t.mock.timers.enable({apis:['Date'],now:10000});
 const {f}=restVariablesBusy();let waits=0;
 f.task.deadline=Date.now()+20001;f.page.waitForTimeout=async ms=>{waits++;t.mock.timers.tick(ms);};
 const r=await f.run();assert.equal(r.status,'NOT_APPLIED',r.error);assert.match(r.error,/opening deadline/);
 assert.equal(r.effect_possible,false);assert.equal(r.cleanup_complete,true);assert.equal(f.gestures.length,0);assert.equal(waits,201);
});

test('the refusal of a port keeps its reason without the stack of the page',async()=>{
 const f=fixture('input'),evaluate=f.page.evaluate;
 f.page.evaluate=(fn,arg)=>{if(arg.mode==='begin')throw Error('page.evaluate: Error: Port opening graph binding\n    at fail (eval at evaluate (:367:30), <anonymous>:7:24)\n    at UtilityScript.evaluate (<anonymous>:369:16)');return evaluate(fn,arg);};
 const r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.equal(r.error,'page.evaluate: Error: Port opening graph binding');
});

// Run 12d, body 24 and 22 px wide: inside a submodel Loginom draws the graph 3 px away from its own coordinates, so at the centre of a port
// 6 px wide the diagram named the port's own link or nothing, and the opening was refused before any gesture.
for(const direction of ['input','output'])for(const hit of ['link','nothing'])test('a small port is known by its drawing when the diagram finds '+hit+' at its centre: '+direction,async()=>{
 const f=fixture(direction);f.graph.FDiagram.FmxGraph.getCellAt=()=>hit==='link'?{edge:true}:null;
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.port_guid,'port');assert.equal(f.gestures.length,2);
});
for(const hit of ['link','nothing'])test('a drawing of no port is refused when the diagram finds '+hit,async()=>{
 const f=fixture('input'),g=f.graph.FDiagram.FmxGraph,state=g.view.getState;g.getCellAt=()=>hit==='link'?{edge:true}:null;
 g.view.getState=c=>c===f.port.FCell?{cell:c,shape:{node:{}}}:state(c);
 const r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.match(r.error,/Port native hit identity unavailable/);assert.equal(f.gestures.length,0);
});

// The live filter A inside a submodel at the scale 0.386: Loginom has redrawn its output, the labelled drawing is no longer that
// of the native cell, and the diagram finds nothing at its centre. Its place beside the body of the node still tells the port.
for(const [name,away] of [['its own place',0],['the place of the next port',10.8]])test('a redrawn small port at '+name+' is '+(away?'refused':'opened'),async()=>{
 const f=fixture('output'),g=f.graph.FDiagram.FmxGraph,box=(e,x,y,width,height)=>{e.getBoundingClientRect=()=>({x,y,width,height});};
 const body=g.view.getState(f.node.FCell).shape.node;box(body,374,218,22,29);box(f.portDom,395,222+away,6,9);
 g.getCellAt=()=>null;
 g.view.getState=c=>c===f.node.FCell?{cell:c,shape:{node:body},x:371,y:215,width:21.6,height:29.3}:{cell:c,shape:{node:{}},x:392.2,y:218.6,width:5.8,height:9.3};
 const r=await f.run();
 assert.equal(r.status,away?'NOT_APPLIED':'SUCCEEDED',r.error);assert.equal(f.gestures.length,away?0:2);
 if(away)assert.match(r.error,/Port native hit identity unavailable/);
});

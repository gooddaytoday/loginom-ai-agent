import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {configureLocalVariables} from '../lib/crosstable-variables.mjs';

function fixture({requested=[],drift=false}={}){
 const values=[{id:0,name:'Limit',label:'Limit',type:4,value:0,is_null:false},
  {id:1,name:'Other',label:'Other',type:5,value:'keep',is_null:false}];
 const calls=[];
 const locator=selector=>({locator:s=>locator(selector+' '+s),count:async()=>1,waitFor:async()=>{},
  fill:async()=>{},press:async()=>{},click:async()=>{
   calls.push(selector);
   if(selector.includes('btnApply')){values[0].value=1;if(drift)values[1].value='changed';}
  }});
 const page={locator,mouse:{click:async()=>{}},waitForFunction:async()=>{},waitForTimeout:async()=>{},
  evaluate:async(_fn,{mode})=>{
   if(['inventory','retain'].includes(mode))return values;
   if(mode==='graph')return {visible:true};
   return {x:1,y:1};
  }};
 const binding={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF'},node:{node_id:'pivot'}};
 const task={binding,operation_id:'vars',deadline:Date.now()+10000,variables:requested};
 const readNode=async()=>({verified:true,surface:'graph',node_id:'pivot',locked:false});
 const openPort=async(_page,options)=>{assert.equal(options.operation_id,'vars:port');assert.equal(options.kind,'control');return {status:'SUCCEEDED',effect_possible:true};};
 const context=vm.createContext({page,task,readNode,openPort});
 assert.equal(vm.runInContext('typeof structuredClone',context),'undefined');
 return {calls,run:()=>vm.runInContext('('+configureLocalVariables.toString()+')(page,task,readNode,openPort)',context)};
}
test('serialized local variable helper reads and discards unchanged inventory without Node globals',async()=>{
 const result=await fixture().run();assert.equal(result.status,'SUCCEEDED');
 assert.equal(result.draft_discarded,true);assert.equal(result.settings_applied,false);assert.equal(result.settings_changed,false);
 assert.deepEqual(Array.from(result.variables,v=>[v.name,v.value]),[['Limit',0],['Other','keep']]);
});
test('serialized local variable helper preserves unrelated values while editing a requested default',async()=>{
 const f=fixture({requested:[{name:'Limit',type:'integer',value:1}]}),result=await f.run();
 assert.equal(result.status,'SUCCEEDED');assert.equal(result.settings_changed,true);
 assert.deepEqual(Array.from(result.changed),['Limit']);assert.equal(result.variables[1].value,'keep');
 assert.equal(f.calls.filter(s=>s.includes('btnApply')).length,1);
});
test('serialized local variable helper retains its original snapshot and refuses collateral drift',async()=>{
 const result=await fixture({requested:[{name:'Limit',type:'integer',value:1}],drift:true}).run();
 assert.equal(result.status,'AMBIGUOUS');assert.equal(result.cleanup_complete,false);
 assert.match(result.error,/Unrequested variable changed/);
});

// Live 2026-12-29, Loginom 7.4.2: the scheme was scrolled to a node on its right, and a ready cross table in full view was taken for
// covered: getCellAt counts from the start of the scheme, not of its visible part. The step waited in silence for its whole deadline.
// This page runs the real check of the native body; it ends at the right click that opens the menu of the node.
function scheme({scroll={left:0,top:0},covered=false,at={x:923,y:404}}={}){
 const box=(x,y,width,height)=>({x,y,width,height}),canvas=box(324,100,950,694),prefix='MF;TF-1',tid=prefix+';Graph;Cross';
 const within=(b,x,y)=>x>=b.x&&x<b.x+b.width&&y>=b.y&&y<b.y+b.height;
 const element=(tag,b,parent=null)=>({b,getAttribute:n=>n==='data-tid'?tag:null,getBoundingClientRect:()=>b,checkVisibility:()=>true,parent,
  contains(e){for(;e;e=e.parent)if(e===this)return true;return false;},closest(){return this;},querySelectorAll:()=>[]});
 const container=Object.assign(element(prefix+';ModelForm;cmpDiagram',canvas),{scrollLeft:scroll.left,scrollTop:scroll.top});
 const body=element(tid,box(at.x,at.y,56,60),container),label=element(tid+';Label;Label',box(at.x+10,at.y-22,36,16),container),mask=element('mask',body.b);
 const all=[container,body,label];
 const cell={},node={FGuid:'pivot',FLocked:false,FIconCls:'bg-vendor-icon-crosstab',FCell:cell};node.FLabel={parent:node,FCell:{parent:cell}};
 const FmxGraph={container,getSelectionCells:()=>[],view:{getState:c=>c===cell?{shape:{node:body}}:{text:{node:label}}},
  getCellAt:(x,y)=>within(box(body.b.x-canvas.x+scroll.left,body.b.y-canvas.y+scroll.top,56,60),x,y)?cell:null};
 class ModelForm{}const workflow={},form=Object.assign(new ModelForm(),{FDiagram:{FmxGraph,FNodes:{FCollection:[node]}}});
 const card={Controller:{FController:form,Node:{data:{node:workflow}}}},document={querySelectorAll:q=>all.filter(e=>'[data-tid='+JSON.stringify(e.getAttribute('data-tid'))+']'===q),
  elementFromPoint:(x,y)=>covered&&within(body.b,x,y)?mask:[label,body,container].find(e=>within(e.b,x,y))??null};
 let skew=0;const clicks=[],now=Date.now();
 class Clock extends Date{static now(){return now+skew;}}
 const browser=vm.createContext({document,location:{origin:'o'},innerWidth:1280,innerHeight:800,Date:Clock,Ext:{getCmp:()=>null},
  bg:{app:{Version:'7.4.2',ModelForm,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>card}}}}}}},
  __loginomDockPreparationV1:{document,id:'doc',receipts:new Map([['r',{phase:'verified',workflowId:'wf',nodeTargetWorkflowNode:workflow}]])}});
 const page={evaluate:async(fn,arg)=>{browser.arg=arg;return vm.runInContext('('+fn+')(arg)',browser);},waitForTimeout:async ms=>{skew+=ms;},
  locator:()=>({waitFor:async()=>{throw Error('the menu is asked for');}}),mouse:{click:async(x,y,o)=>{clicks.push([x,y,o?.button??'left']);}}};
 const task={binding:{document_id:'doc',workflow_ref:{workflow_id:'wf',prefix},node:{node_id:'pivot'}},origin:'o',build:'7.4.2',operation_id:'vars',deadline:now+600000,variables:[]};
 const readNode=async()=>({verified:true,surface:'graph',node_id:'pivot',locked:false});
 const context=vm.createContext({page,task,readNode,openPort:async()=>assert.fail('no port'),Date:Clock});
 return {clicks,waited:()=>skew,run:()=>vm.runInContext('('+configureLocalVariables.toString()+')(page,task,readNode,openPort)',context)};
}
for(const [name,scroll] of [['at its start',{left:0,top:0}],['to the right',{left:140,top:0}],['to the right and down',{left:640,top:260}]])
 test('a cross table in view is found on a scheme scrolled '+name,async()=>{
  const f=scheme({scroll}),result=await f.run();
  assert.match(result.error,/the menu is asked for/);assert.deepEqual(f.clicks.at(-1),[951,434,'right']);assert.equal(f.waited(),0);
 });
test('a cross table that stays covered is refused in seconds, with nothing done but its selection',async()=>{
 const f=scheme({covered:true}),result=await f.run();
 assert.deepEqual([result.status,result.effect_possible,result.cleanup_complete],['NOT_APPLIED',false,true]);
 assert.match(result.error,/covered/);assert.ok(f.waited()>=5000&&f.waited()<=15000,'waited '+f.waited());
 assert.deepEqual(f.clicks.map(c=>c[2]),['left']);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {createActionRuntime} from '../lib/executor.mjs';
import {findStudioOp} from '../lib/studio-ops/registry.mjs';

const browserPath=process.env.LOGINOM_DOCK_TEST_BROWSER;
const origin='http://scenario-variables.test';
const prefix='MF;TF';
const ref={workflow_id:'wf',tab_tid:'scenario',prefix,navigation_path:[{tid:prefix+';cnrNaviMode;b.s_scenario',label:'Сценарий'}]};

test('addressed scenario reads preserve scope and exclude sensitive values from browser replies and journals',
 {skip:!browserPath&&'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium',timeout:30000},async t=>{
 const op=findStudioOp('dock_scenario_variable_read');
 assert.ok(op,'addressed read must be registered through actionRuntime');
 const browser=await chromium.launch({executablePath:browserPath,headless:true,chromiumSandbox:true,args:['--no-proxy-server']});
 t.after(()=>browser.close());
 const page=await browser.newPage();
 await page.route(origin+'/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><body></body>'}));
 await page.goto(origin);
 const journal=[],receipts=[];
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map()},studioWorkspace:{
  loginomUrl:origin+'/',metadata:{workspaceReady:true,sessionId:'session',workflowRef:ref,workspacePreparation:{
   operation_id:'prepare',state:{status:'READY',document_id:'doc',workflow_ref:ref,loginom_account:'test-user',
    target:{loginom_build:'7.4.2'},package_ref:{read_only:true}},
  }},
 },execute:async code=>{
  const result=await Function('return ('+code+')')()(page);
  receipts.push(result);
  return result;
 },onRecord:async event=>journal.push(event)});
 let sequence=0;
 const run=(port,names)=>runtime.runStudioOp(op,{operation_id:'read-'+(++sequence),document_id:'doc',workflow_id:'wf',port,...(names?{names}:{})});
 const read=async(port,names)=>{const result=await run(port,names);assert.equal(result.status,'SUCCEEDED',JSON.stringify({result,raw:receipts.at(-1)}));return result.output.variables;};

 await page.evaluate(fixture,{ref});
 assert.deepEqual((await read(0,['areatag','PackageName'])).map(v=>[v.name,v.source_port,v.cell.value]),
  [['AreaTag',4,'local'],['PackageName',3,'Example']]);
 assert.equal((await read(3,['AreaTag']))[0].cell.value,'pkg');
 assert.equal((await read(4,['AreaTag']))[0].cell.value,'local');
 assert.equal((await read(0,['Nullable']))[0].cell.value,null);
 const first=await page.evaluate(()=>globalThis.audit);
 assert.deepEqual(first.previews,[4,3,3,4,4]);
 assert.equal(first.saves,0);
 assert.equal(first.openPreviews,0);
 assert.equal(first.valueReads.includes('Unrequested'),false);
 await page.evaluate(fixture,{ref,second:true});
 assert.equal((await read(0,['AreaTag']))[0].cell.value,'pkg');
 assert.equal((await run(4,['AreaTag'])).status,'NOT_APPLIED');
 const readAudit=()=>page.evaluate(()=>globalThis.audit);
 const beforeRefusals=await readAudit();
 for(const [port,names] of [[0,undefined],[1,undefined],[2,undefined],[1,['USERNAME']],[2,['SessionGuid']]]){
  const outcome=await run(port,names);
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.equal(outcome.error.code,'SCENARIO_VARIABLE_SCOPE_REFUSED');
  assert.deepEqual(outcome.output,{});
 }
 assert.deepEqual(await readAudit(),beforeRefusals);
 for(const [port,previews] of [[0,[4,3]],[3,[3]],[4,[4]]]){
  for(const name of ['USERNAME','SessionGuid','PATH']){
   const before=await readAudit();
   const outcome=await run(port,[name]);
   assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
   assert.equal(outcome.error.code,'SCENARIO_VARIABLE_UNAVAILABLE');
   assert.deepEqual(outcome.output,{});
   const after=await readAudit();
   assert.deepEqual(after.previews.slice(before.previews.length),previews);
   assert.deepEqual(after.valueReads,before.valueReads);
  }
 }
 for(const names of [['AreaTag','FixtureEnv'],['FixtureEnv']]){
  const outcome=await run(0,names);
  assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));
  assert.deepEqual(outcome.output,{});
 }
 const state=await readAudit();
 assert.ok(state.previews.every(port=>port===3||port===4));
 assert.equal(state.valueReads.includes('Unrequested'),false);
 assert.equal(state.activations,1);
 assert.equal(state.saves,0);
 assert.equal(state.readOnly,true);
 assert.equal(state.dirty,true);
 assert.equal(state.openPreviews,0);
 assert.doesNotMatch(JSON.stringify({journal,receipts,first,state}),/FIXTURE_ENV_VALUE|FIXTURE_SESSION_VALUE|UNREQUESTED_VALUE/);
 await page.evaluate(fixture,{ref,oversized:true});
 const oversized=await run(3,['AreaTag']);
 assert.equal(oversized.status,'NOT_APPLIED');
 assert.equal(oversized.error.code,'SCENARIO_VARIABLE_BYTE_LIMIT');
 assert.deepEqual(oversized.output,{});
 await page.evaluate(fixture,{ref,stalePreview:true});
 const stale=await run(3,['USERNAME']);
 assert.equal(stale.status,'NOT_APPLIED');
 assert.deepEqual(stale.output,{});
 assert.doesNotMatch(JSON.stringify({journal,receipts}),/FIXTURE_ENV_VALUE|FIXTURE_SESSION_VALUE/);

 for(const [port,source,value,previews] of [
  [4,4,'local-user',[4]], [3,3,'package-user',[3]],
  [0,4,'local-user',[4]], [0,3,'package-user',[4,3]],
 ])await t.test(`port ${port} reads user-defined USERNAME from port ${source}`,async()=>{
  await page.evaluate(fixture,{ref,second:port===0&&source===3,shadowed:true});
  const [variable]=await read(port,['USERNAME']);
  assert.equal(variable.name,'USERNAME');
  assert.equal(variable.source_port,source);
  assert.equal(variable.cell.value,value);
  const audit=await readAudit();
  assert.deepEqual(audit.previews,previews);
  assert.equal(audit.openPreviews,0);
 });
});

function fixture({ref,second=false,oversized=false,stalePreview=false,shadowed=false}){
 document.body.replaceChildren();
 const make=(tid,parent=document.body,tag='div')=>{
  const el=document.createElement(tag);el.dataset.tid=tid;el.id=tid;parent.append(el);return el;
 };
 const tab=make(ref.tab_tid);tab.className='x-tab-active';
 const crumb=make(ref.navigation_path[0].tid);crumb.textContent='Сценарий';
 const graph=make(ref.prefix+';ModelForm;cmpDiagram');graph.style='position:relative;width:600px;height:300px';
 const nodeTid=ref.prefix+';Graph;Variables',body=make(nodeTid,graph);
 body.style='position:absolute;left:100px;top:80px;width:180px;height:40px';
 const node={FGuid:'variables',FIconCls:'bg-vendor-icon-modelvariables',FRunning:false,FCell:{},data:{}};
 const audit=globalThis.audit={activations:0,saves:0,previews:[],openPreviews:0,valueReads:[],readOnly:true,dirty:true};
 for(const key of ['btnSave','btnSaveAs'])make(key,document.body,'button').onclick=()=>audit.saves++;
 const records=[
  [['FixtureEnv','FIXTURE_ENV_VALUE'],['SessionGuid','FIXTURE_SESSION_VALUE']],
  [['FixtureEnv','FIXTURE_ENV_VALUE'],['USERNAME','FIXTURE_ENV_VALUE'],['PATH','FIXTURE_ENV_VALUE']],
  [['SessionGuid','FIXTURE_SESSION_VALUE']],
  [['PackageName','Example'],['AreaTag',oversized?String.fromCharCode(92).repeat(7650):'pkg'],['Unrequested','UNREQUESTED_VALUE'],['Nullable','fallback']],
  second?[]:[['AreaTag','local'],['Nullable',null]],
 ];
 if(shadowed){
  records[3].push(['USERNAME','package-user']);
  if(!second)records[4].push(['USERNAME','local-user']);
 }
 const cells=new Map([[node.FCell,body]]),ports=records.map((_,i)=>{
  const el=make(nodeTid+';Output_Var-'+i,graph);
  el.style='position:absolute;left:'+(100+36*i)+'px;top:150px;width:24px;height:20px';
  const p={FGuid:'port'+i,FType:1,FSubType:3,FPortIndex:i,FStatus:second?0:1,FCell:{parent:node.FCell},parent:node,data:{}};
  cells.set(p.FCell,el);return p;
 });
 node.FPorts=[{FCollection:[]},{FCollection:ports}];
 let selection=[],menu,preview;
 const cmps=new Map();
 globalThis.Ext={getCmp:id=>cmps.get(id)};
 class VariablesForm{}
 class ModelForm{}
 class WorkFlowTreeNode{}
 class ModelUnitItemTreeNode{}
 const pack={Package:{},get ReadOnly(){return audit.readOnly;},HasRunningNodes:()=>false};
 const workflow=new WorkFlowTreeNode();workflow.ParentNode=new ModelUnitItemTreeNode();
 const session={IsPackageModified:async()=>audit.dirty},conn={Connected:true,Session:session,UserName:'test-user'};
 const model=Object.assign(new ModelForm(),{FDiagram:{FNodes:{FCollection:[node]},FmxGraph:{
  container:graph,getSelectionCells:()=>selection,view:{getState:cell=>({shape:{node:cells.get(cell)}})},
  getCellAt:(x,y)=>[...cells].find(([,el])=>{const r=el.getBoundingClientRect(),g=graph.getBoundingClientRect();return x>=r.left-g.left&&x<r.right-g.left&&y>=r.top-g.top&&y<r.bottom-g.top;})?.[0],
 }},FPreviewManager:{}});
 const card={Controller:{FController:model,Node:{data:{node:workflow}}}};
 globalThis.bg={app:{Version:'7.4.2',ModelForm,WorkFlowTreeNode,ModelUnitItemTreeNode,Application:{FInstance:{FMainForm:{
  Items:{Workspace:{getActiveTab:()=>card}},FMapTree:{FServerConnection:conn},
 }}}}};
 const receipt={phase:'verified',workflowId:ref.workflow_id,tab,packageNode:pack,stepWorkflowNode:workflow,request:JSON.stringify({session:'session'}),
  stepSession:{connection:conn,nativeSession:session,account:conn.UserName}};
 globalThis.__loginomDockPreparationV1={id:'doc',document,receipts:new Map([['prepare',receipt]])};
 const rows=index=>records[index].map(([name,value],i)=>({isModel:true,data:{ID:i,Index:i,Name:name,DisplayName:name,DataType:5,
  get ValueVariant(){audit.valueReads.push(name);return value;},
 }}));
 const makeStore=items=>({items,complete:true,loadCount:1,getData(){return {items:this.items};},
  getCount(){return this.items.length;},getTotalCount(){return this.items.length;},isLoading:()=>false});
 const staleStore=stalePreview?makeStore(rows(1)):null;
 if(staleStore)model.FPreviewManager.FPreviewForm={FFormCache:{variables:Object.assign(new VariablesForm(),{FVariablesStore:staleStore})}};
 const setMenu=(key,action,owner)=>{
  menu=make('mn');menu.style='position:absolute;left:340px;top:80px';
  cmps.set(menu.id,owner);owner.el={dom:menu};
  const cmd=make('mn;'+key,menu,'button');cmd.textContent=key;
  cmd.onclick=()=>{menu.remove();action();};
 };
 body.oncontextmenu=e=>{
  e.preventDefault();selection=[node.FCell];model.FNodeContextMenu={};
  setMenu('mniActivateNode',()=>{audit.activations++;for(const port of ports)port.FStatus=1;},model.FNodeContextMenu);
 };
 for(const [index,port] of ports.entries())cells.get(port.FCell).oncontextmenu=e=>{
  e.preventDefault();model.FCurrentPortMenu=port;model.FPortContextMenu={};
  setMenu('mniShowDataPreview',()=>{
   audit.previews.push(index);audit.openPreviews++;
   const root=ref.prefix+';ModelForm;PreviewWindow';preview=make(root);
   preview.setAttribute('role','dialog');
   preview.style='position:absolute;left:340px;top:80px;width:150px;height:100px';
   const close=make(root+';p.h;close',preview,'button');close.textContent='Close';
   close.onclick=()=>{audit.openPreviews--;preview.remove();};
   const formEl=make(root+';PreviewForm;VariablesForm',preview),grid=make(formEl.dataset.tid+';grdValuePreview',formEl);
   const store=staleStore??makeStore(rows(index));
   if(staleStore)setTimeout(()=>{store.items=rows(index);store.loadCount++;},600);
   const form=Object.assign(new VariablesForm(),{FView:{el:{dom:formEl}},FModelNode:node.data,FVariablesStore:store});
   cmps.set(formEl.id,{Controller:form});cmps.set(grid.id,{el:{dom:grid},getStore:()=>store});
   model.FPreviewManager={FPreviewWindow:{FView:{el:{dom:preview}},},
    FPreviewForm:{FCurrentPreviewNode:node,FCurrentPreviewPort:port,FFormCache:{variables:form}}};
  },model.FPortContextMenu);
 };
}

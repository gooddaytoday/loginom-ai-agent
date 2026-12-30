import test from 'node:test';
import assert from 'node:assert/strict';
import {databaseConnectionCapability,databaseConnectionView,makeDatabaseConnectionViewCode} from '../lib/imports-database-connection.mjs';
import {observeLinkGraph} from '../lib/node-target-browser.mjs';
import {samePlacementGraph} from '../lib/node-placement.mjs';
import {createDatabaseImportNodeSupport} from '../lib/imports-database-node.mjs';
import {releaseNodeTarget} from '../lib/node-target.mjs';
import {fixture as runtimeFixture,request as runtimeRequest} from './support/node-pending-release-fixture.mjs';

const origin='https://app.loginom.ai',build='7.4.2',prefix='MF;TF-1';
const moduleLabel='Модуль1',workflowLabel='Сценарий',errorText='При переходе на "Модуль1.Подключения" возникла ошибка.';
const moduleTid='module',connectionsTid=prefix+';ListViewForm;cntTile;ListView;headercontainer;title_1';
const workflowTid=prefix+';ListViewForm;cntTile;ListView;headercontainer;title_2';
const flow={workflow_id:'flow',tab_tid:'tab',prefix,navigation_path:[{tid:moduleTid,label:moduleLabel},{tid:'flow',label:workflowLabel}]};
const document_id='doc',connection={name:'/own/probe.db',database_path:'/own/probe.db'};
const graph={complete:true,interaction_ready:true,document_id,workflow_ref:flow,dom_epoch:1,nodes:[],links:[],foreign_links:[]};
const selector=tid=>'[data-tid='+JSON.stringify(tid)+']';

async function failedNavigation(t,fault){
 const calls=[];
 let surface='graph',dialogOpen=false,moduleController;
 const doc={documentElement:{}};
 const packageNode={},module={ParentNode:packageNode},workflow={ParentNode:module};
 const tab={classList:{contains:s=>s==='x-tab-active'}},active={Controller:{Node:{data:{node:workflow}},FController:{}}};
 const preparation={document:doc,id:document_id,receipts:new Map([['prepare',{phase:'verified',workflowId:'flow',nodeTargetWorkflowNode:workflow,packageNode,tab}]])};
 const element=(id,text='',x=25)=>({
  id,textContent:text,innerText:text,isConnected:true,checkVisibility:()=>true,
  getBoundingClientRect:()=>({left:x-5,right:x+5,top:15,bottom:25,width:10,height:10}),closest:()=>null,contains:()=>false,
 });
 const moduleTile=element('module'),connections=element('connections','Подключения',45),workflowTile=element('workflow',workflowLabel,65);
 const root=element('module-view');
 root.contains=e=>[connections,workflowTile].includes(e);
 class ListViewForm { FView={el:{dom:root}}; }
 moduleController=new ListViewForm();
 const modal=element('msgbox'),title=element('msg-title','Loginom '+build);
 const rootTid=fault==='suffixed'?'msgbox-1':'msgbox';
 const message=element('msg-text',fault==='foreign window'?'Other operation failed.':errorText);
 const ok=element('msg-ok','OK',85);
 modal.contains=e=>[title,message,ok].includes(e);
 const windows=[modal,...(fault==='extra window'?[element('other-window')]:[])];
 const button={el:{dom:ok},disabled:false};
 const native={el:{dom:modal},cfg:{},msg:{el:{dom:message}},msgButtons:{ok:button}};
 const components=new Map([[modal.id,native],[ok.id,button]]);
 const byTid=new Map([[moduleTid,moduleTile],[connectionsTid,connections],[workflowTid,workflowTile],[flow.tab_tid,tab]]);
 const dialogElements=new Map([[rootTid+';p.h;p.t',title],[rootTid+';cnt',message],[rootTid+';tlb;ok',ok]]);
 const all=sel=>{
  if(sel==='.x-window')return dialogOpen?windows:[];
  if(sel.includes('x-mask:visible'))return dialogOpen?windows:[];
  if(sel.startsWith('[data-tid^='))return surface==='module'?[connections,workflowTile]:[];
  for(const [tid,e] of byTid)if(sel===selector(tid))return [e];
  if(dialogOpen)for(const [tid,e] of dialogElements)if(sel===selector(tid))return [e];
  return [];
 };
 for(const [tid,e] of [...byTid,...dialogElements])e.getAttribute=()=>tid;
 Object.assign(doc,{querySelectorAll:all,elementFromPoint:x=>[moduleTile,connections,workflowTile,ok].find(e=>e.getBoundingClientRect().left<x&&e.getBoundingClientRect().right>x)});
 modal.querySelectorAll=sel=>all(sel).filter(e=>modal.contains(e));
 const globals={document:doc,location:{origin},innerWidth:200,innerHeight:200,__loginomDockPreparationV1:preparation,
  bg:{ext:{errormessage:{ErrorMsg:{FInstance:{FMessageBox:fault==='foreign native window'?null:native}}}},
   app:{Version:build,Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>active}}}}}}},
  Ext:{getCmp:id=>components.get(id)}};
 const previous=Object.fromEntries(Object.keys(globals).map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
 for(const [k,v] of Object.entries(globals))Object.defineProperty(globalThis,k,{configurable:true,value:v});
 t.after(()=>{for(const [k,d] of Object.entries(previous)){if(d)Object.defineProperty(globalThis,k,d);else delete globalThis[k];}});
 const locator=sel=>({count:async()=>all(sel).length,evaluate:async(fn,arg)=>fn(all(sel)[0],arg),
  evaluateAll:async(fn,arg)=>fn(all(sel),arg),isVisible:async()=>sel===selector(prefix+';ModelForm;cmpDiagram')&&surface==='graph'});
 const click=async(x)=>{
  if(x===25){calls.push('module');surface='module';active.Controller.Node.data.node=module;active.Controller.FController=moduleController;}
  if(x===45){calls.push('open connections');dialogOpen=true;
   if(fault!=='stale dialog')native.cfg={};
   if(fault==='wrong view owner')active.Controller.FController=new ListViewForm();}
  if(x===85){calls.push('dismiss');if(fault==='lost click')throw Error('Click reply lost');dialogOpen=false;
   if(fault==='owner changed after dismissal')active.Controller.FController=new ListViewForm();}
  if(x===65){calls.push('return to workflow');surface='graph';active.Controller.Node.data.node=workflow;active.Controller.FController={};}
 };
 const dispose=async()=>{};
 const page={locator,evaluate:async(fn,arg)=>fn(arg),evaluateHandle:async(fn,arg)=>{
  const value=fn(arg);
  if(value===ok)return {asElement:()=>({click:()=>click(85),dispose}),dispose};
  if(!value)return {asElement:()=>null,dispose};
  return {...value,dispose};
 },
  waitForTimeout:ms=>new Promise(resolve=>setTimeout(resolve,Math.min(5,ms))),mouse:{click,dblclick:click}};
 const readGraph=async()=>{
  assert.equal(surface,'graph');assert.equal(dialogOpen,false);
  return {...graph,...(calls.includes('return to workflow')?{dom_epoch:2,
   ...(fault==='busy graph'?{interaction_ready:false}:{}),
   ...(fault==='changed graph'?{nodes:[{ref:{document_id,workflow_id:'flow',node_id:'added'},locked:false}]}:{})}:{})};
 };
 const deadline=Date.now()+300;
 return {calls,result:await databaseConnectionCapability(page,{deadline,document_id,workflow_ref:flow,origin,build,connection},readGraph)};
}

for(const fault of [undefined,'suffixed'])test('a connections navigation refusal restores the quiet graph'+(fault?' with a suffixed native dialog ID':''),async t=>{
 const {calls,result}=await failedNavigation(t,fault);
 assert.deepEqual(calls,['module','open connections','dismiss','return to workflow'],JSON.stringify(result));
 assert.equal(result.verified,false);
 assert.equal(result.cleanup_complete,true);
 assert.match(result.error,/При переходе на "Модуль1.Подключения" возникла ошибка/);
 assert.deepEqual(result.pre_target_checkpoint,{graph:{...graph,dom_epoch:2},navigation_refused:true});
});

for(const fault of ['foreign window','foreign native window','extra window','stale dialog','wrong view owner','lost click','owner changed after dismissal','busy graph','changed graph']){
 test('connections navigation retains pending cleanup for '+fault,async t=>{
  const {calls,result}=await failedNavigation(t,fault);
  assert.equal(result.cleanup_complete,false);
  assert.equal(result.pre_target_checkpoint,undefined);
  assert.equal(calls.includes('dismiss'),['lost click','owner changed after dismissal','busy graph','changed graph'].includes(fault));
  assert.equal(calls.includes('return to workflow'),['busy graph','changed graph'].includes(fault));
 });
}

for(const kind of ['navigation','file test','file test with removed tile','file test with existing tile'])test('pre-target release admits the completed SQLite '+kind+' refusal receipt with a verified graph',async()=>{
 const request={document_id,workflow_ref:flow,target:{kind:'new',type:'imports.database'},parameters:{database:{database_path:connection.database_path}}};
 const operation={id:'apply',parameters:request,nodeApply:{request,pending:{phase:'target'}}};
 const checkpoint=kind==='navigation'?{navigation_refused:true}:
  {connection_test_refused:{database_path:connection.database_path,tile_label:'SQLite',tile_created:kind!=='file test with existing tile',tile_removed:kind==='file test with removed tile'}};
 const receipt={operation_id:'apply:n1',action_key:'node.database.connection.internal',status:'AMBIGUOUS',cleanup_complete:true,effect_possible:true,
  output:{verified:false,pre_target_checkpoint:{graph,...checkpoint}},error:{message:errorText}};
 const support=createDatabaseImportNodeSupport({targetOrigin:origin,targetBuild:build});
 const drivers=support.nodeApplyDriverFactory({operation,execute:async()=>receipt,onRecord:async record=>record,
  receiptOptions:(id,key)=>{operation.lastReceipt={id,action_key:key};return {};}});
 const deadline=Date.now()+5000;
 await assert.rejects(drivers.beforeTarget({deadline}),/возникла ошибка/);
 assert.deepEqual(operation.preTargetGraph,graph);
 const adapter={verifyWorkflow:async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id,workflow_ref:flow}),
  observe:async()=>graph};
 const release=()=>releaseNodeTarget({operation,deadline,adapter,readReceipt:async()=>({state:'completed',receipt})});
 const proof=await release();
 assert.equal(proof.target_state,'not_created');
 assert.equal(proof.warnings.some(w=>w.includes('"SQLite" remains in the module')),kind==='file test'||kind==='file test with existing tile');
 operation.transportUncertain=true;
 await assert.rejects(release,/release boundary is unavailable/);
});

// The refusal itself is known, so the step ends with it: nothing waits for a release and the next step is accepted.
async function refusedConnection(outcome,{transport,...output}={}){
 const r=runtimeFixture({type:'imports.database'}),support=createDatabaseImportNodeSupport({targetOrigin:origin,targetBuild:build});
 Object.assign(r.adapter,{verifyWorkflow:async()=>({status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false,document_id,workflow_ref:runtimeRequest().workflow_ref})});
 const request=runtimeRequest(),checked={...graph,workflow_ref:request.workflow_ref};
 r.drivers.beforeTarget=ctx=>{
  const {operation}=r.context();operation.parameters.parameters={database:{database_path:connection.database_path,table:'sales'}};
  return support.nodeApplyDriverFactory({operation,onRecord:async e=>e,receiptOptions:(id,key)=>{operation.lastReceipt={id,action_key:key};return {};},execute:async()=>{
   if(transport)throw Error('lost');
   return {operation_id:'apply:n1',action_key:'node.database.connection.internal',action_revision:'1',phase:'connection',trace:[],error:{code:'DATABASE_STEP_UNCONFIRMED',message:'Database connection: the reason'},
    ...outcome,output:{verified:false,...(output.checkpoint?{pre_target_checkpoint:{graph:checked,...output.checkpoint}}:{})}};
  }}).beforeTarget(ctx);
 };
 const run=async operation_id=>{r.runtime.startNodeApply({...runtimeRequest(),operation_id,target:{kind:'new',type:'imports.database',label:'Source',position:{x:320,y:280}}});return (await r.runtime.waitNodeApply(operation_id,{timeoutMs:1000})).outcome;};
 return {...r,run,outcome:await run('apply')};
}
const closed={status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true};
const tile={database_path:connection.database_path,tile_label:'SQLite',tile_created:true,tile_removed:false};
for(const [name,checkpoint,text] of [
 ['a file it is not linked to',{unchanged:true},/the reason$/],['a missing file',{connection_test_refused:tile},/the reason.*"SQLite" remains in the module/],
 ['a refused navigation',{navigation_refused:true},/the reason/],['no room for the reference',{connection:{name:connection.name}},/the reason.*remains in the module/],
])test('a known refusal of the database connection ends the step: '+name,async()=>{
 const {outcome,runtime,drivers,run}=await refusedConnection(closed,{checkpoint});
 assert.equal(outcome.status,'FAILED',JSON.stringify(outcome.error));
 assert.deepEqual([outcome.cleanup_complete,outcome.output.pending_phase,outcome.output.node],[true,null,null]);
 assert.match(outcome.error.message,text);
 assert.match(outcome.output.next_step.instruction,/no inspection or release is needed.*what the error names.*NEW operation_id/);
 assert.doesNotMatch(outcome.output.next_step.instruction,/target:/);
 assert.equal(runtime.hasUnsettledWork(),false);
 drivers.beforeTarget=undefined;
 const next=await run('apply-next');assert.equal(next.status,'SUCCEEDED',JSON.stringify(next.error));
});
test('a database connection refused before the first click changed nothing',async()=>{
 const {outcome,runtime}=await refusedConnection({status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
 assert.deepEqual([outcome.status,outcome.effect_possible,outcome.error.message],['NOT_APPLIED',false,'Database connection: the reason']);
 assert.equal(runtime.hasUnsettledWork(),false);
});
for(const [name,outcome,output] of [
 ['a window that may still be open',{...closed,cleanup_complete:false}],['no checked scenario',closed],['a lost reply',closed,{transport:true}],
])test('the database connection stays unknown after '+name,async()=>{
 const f=await refusedConnection(outcome,output);
 assert.deepEqual([f.outcome.status,f.outcome.output.pending_phase],['AMBIGUOUS','target']);assert.equal(f.runtime.hasUnsettledWork(),true);
});

// Hunt 04c, 27.12.2026: the import was created, named and linked, and 14 ms later the view step read the scheme once, under the
// loading mask of the redraw. «Graph is blocked» stopped the whole node, though the mask went away in a third of a second.
async function viewed(shown){
 const node=id=>({ref:{document_id,workflow_id:'flow',node_id:id},position:{x:64,y:64},locked:false});
 const scheme={...graph,nodes:[node('reference'),node('import')]};
 const seen={reads:0,waits:[],reveals:0};
 const visible={getBoundingClientRect:()=>({width:10,height:10})},view={document:{querySelectorAll:selector=>selector.split(',').some(s=>shown[seen.reads-1]===s)?[visible]:[]},getComputedStyle:()=>({visibility:'visible'})};
 const run=(fn,arg)=>Function(...Object.keys(view),'return ('+fn+')')(...Object.values(view))(arg);
 const page={locator:()=>({}),evaluate:async(fn,arg)=>run(fn,arg),waitForFunction:async(fn,arg,{timeout})=>{
  seen.waits.push(timeout);assert.equal(run(fn,arg),false);if(shown[seen.reads]===shown[seen.reads-1])throw Error('page.waitForFunction: Timeout exceeded');}};
 const read=async()=>{seen.reads++;if(shown[seen.reads-1])throw Error('page.evaluate: Error: Graph is blocked');return structuredClone(scheme);};
 const reveal=async options=>{seen.reveals++;await options.guard();return {fully_visible:true,zoom_steps:0};};
 const task={document_id,workflow_ref:flow,node:{node_id:'import'},origin,build,types:{},deadline:Date.now()+60000,connection:{...connection,reference_node_id:'reference',linked:false}};
 return {...seen,result:await databaseConnectionView(page,task,read,reveal,()=>{},()=>{},samePlacementGraph,observeLinkGraph),after:seen};
}
for(const mask of ['.bg-mask-message','.x-mask-msg'])test('the view before the connection link waits for the loading mask of the new node: '+mask,async()=>{
 const {result,after}=await viewed([mask]);
 assert.deepEqual(result,{verified:true,cleanup_complete:true,effect_possible:false,zoom_steps:0});
 assert.equal(after.reads,3);assert.equal(after.reveals,1);assert.equal(after.waits.length,1);assert.ok(after.waits[0]>0&&after.waits[0]<=15000);
});
test('a dialog stops the view before the connection link at once, also one that the mask was hiding',async()=>{
 for(const [shown,waits] of [[['[role="dialog"]'],0],[['.x-mask-msg','[role="dialog"]'],1]]){
  const {result,after}=await viewed(shown);
  assert.equal(result.verified,false);assert.equal(result.effect_possible,false);assert.equal(result.cleanup_complete,true);
  assert.match(result.error,/Graph is blocked/);assert.equal(after.waits.length,waits);assert.equal(after.reveals,0);
 }
});
test('a mask that stays, and one that comes while the view moves, still stop the view',async()=>{
 const stays=await viewed(['.x-mask-msg','.x-mask-msg']);
 assert.match(stays.result.error,/Graph is blocked/);assert.equal(stays.after.waits.length,1);assert.equal(stays.after.reveals,0);
 const later=await viewed([null,'.x-mask-msg']);
 assert.match(later.result.error,/Graph is blocked/);assert.equal(later.after.waits.length,0);assert.equal(later.after.reveals,1);
});
test('the view code that goes to the browser carries the wait',async()=>{
 const steps=['read','dialog','read'];let waits=0;
 const page={evaluate:async()=>{const step=steps.shift();if(step==='dialog')return false;throw Error(waits?'Prepared graph document changed':'page.evaluate: Error: Graph is blocked');},waitForFunction:async()=>{waits++;}};
 const code=makeDatabaseConnectionViewCode({document_id,workflow_ref:flow,node:{node_id:'import'},origin,build,deadline:Date.now()+60000,connection:{...connection,reference_node_id:'reference',linked:false}});
 const result=await (0,eval)('('+code+')')(page);
 assert.deepEqual([waits,steps.length,result.error],[1,0,'Prepared graph document changed']);
});

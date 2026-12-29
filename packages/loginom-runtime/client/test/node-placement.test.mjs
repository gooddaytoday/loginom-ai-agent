import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {readFile} from 'node:fs/promises';
import {createNodeTargetBrowserAdapter,mutateGraph} from '../lib/node-target-browser.mjs';
import {validateNodeTargetRequest} from '../lib/node-contracts.mjs';
import {nodePlacementViewport,nodePlacementPoint,nodePlacementPosition,nodePlacementGap,nodePlacementOverflow,revealNodePlacement,revealPreparedGraphNode,samePlacementGraph} from '../lib/node-placement.mjs';
import {chromiumSandbox} from './support/chromium-fixture.mjs';

// LAB-636 :2567 / LAB-656 DOM: the collapsed workarea splitter starts at
// y=794, while the requested grid origin projects to y=793.9779209731565.
for(const cover of ['owned_splitter','splitter_child','foreign_splitter','dialog','beyond_canvas'])test('minimum-scale placement under '+cover,{
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER&&'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium',timeout:20000,
},async()=>{
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  await page.setContent(`<style>html,body{margin:0;overflow:hidden;user-select:none}#graph{position:absolute;left:324px;top:100px;width:950px;height:694px;overflow:auto}
   #cover{position:absolute;left:324px;top:794px;width:955px;height:5px;z-index:2}#cover div{width:100%;height:100%}
   #outline{position:absolute;left:350px;top:150px}#palette{position:absolute;left:20px;top:300px;width:100px;height:20px}</style>
   <button data-tid="MF;TF-1;ModelForm;btnShowOutline" onclick="document.querySelector('#outline').hidden=!document.querySelector('#outline').hidden">outline</button>
   <div id="tab" class="x-tab-active" data-tid="tab">workflow</div>
   <div id="palette" data-tid="MF;TF-1;ModelForm;colVendors_Компоненты>Data>Calculator;TreeText">Calculator</div>
   <div style="width:1280px;height:800px" data-tid="MF;TF-1;ModelForm;cntDiagram"><div id="graph" data-tid="MF;TF-1;ModelForm;cmpDiagram"><svg style="width:100%;height:100%;display:block"></svg></div>
   <div id="outline" hidden class="bg-workflow-outline-toolbar"><button data-tid="outline;tlb;b" data-qtip="Уменьшить масштаб">zoom out</button></div></div>
   <div id="cover" data-tid="${cover==='foreign_splitter'?'MF;TF-2':'MF;TF-1'};ModelForm;pnlWorkarea;bordersplitter-1">${cover==='splitter_child'?'<div></div>':''}</div>`);
  const workflow_ref={prefix:'MF;TF-1',tab_tid:'tab',workflow_id:'flow'};
  const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref,dom_epoch:1,nodes:[],links:[],foreign_links:[]};
  await page.evaluate(({cover,graph})=>{
   const canvas=document.querySelector('#graph'),nodes=[];
   const view={scale:.3855432894295314,translate:{x:0,y:0},getState:()=>({shape:{node:document.querySelector('#created')}})};
   globalThis.bg={app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:{FNodes:{FCollection:nodes},FmxGraph:{container:canvas,view}}}}})}}}}}}};
   globalThis.__loginomDockPreparationV1={document,id:'doc',receipts:new Map([['prepare',{phase:'verified',workflowId:'flow',tab:document.querySelector('#tab')}]]),nodeTargetDomEpochs:{objects:new Map([[canvas,1]])}};
   globalThis.testGraph=graph;globalThis.drops=[];
   if(cover==='dialog'){const e=document.querySelector('#cover');e.setAttribute('role','dialog');e.style.top='700px';e.style.height='100px';}
   let dragging=false;
   document.querySelector('#palette').addEventListener('mousedown',()=>{dragging=true;});
   document.addEventListener('mouseup',e=>{
    if(!dragging)return;dragging=false;
    const inside=canvas.contains(document.elementFromPoint(e.x,e.y));
    globalThis.drops.push({x:e.x,y:e.y,inside});
    if(!inside)return;
    const b=canvas.getBoundingClientRect(),x=Math.round((e.x-b.x)/view.scale/8)*8,y=Math.round((e.y-b.y)/view.scale/8)*8;
    const body=document.createElement('div');body.id='created';body.setAttribute('data-tid','MF;TF-1;Graph;Calculator');
    body.style=`position:absolute;left:${x*view.scale}px;top:${y*view.scale}px;width:24px;height:24px`;
    canvas.append(body);canvas.querySelector('svg').style.minWidth=x*view.scale+100+'px';canvas.querySelector('svg').style.minHeight=y*view.scale+100+'px';
    nodes.push({FGuid:'created',FCell:{}});
    globalThis.testGraph.nodes.push({ref:{document_id:'doc',workflow_id:'flow',node_id:'created'},type:'transform.calculator',label:'Calculator',dom_epoch:2,position:{x,y},locked:false,inputs:[0],outputs:[0]});
   });
  },{cover,graph});
  const root=page.locator('#graph'),position=cover==='beyond_canvas'?{x:2560,y:400}:{x:2400,y:1800};
  const initial=nodePlacementPoint(await root.evaluate(nodePlacementViewport),position);
  assert.equal(await root.evaluate((e,p)=>e.contains(document.elementFromPoint(p.x,p.y)),initial),false);
  const read=()=>page.evaluate(()=>globalThis.testGraph);
  const result=await mutateGraph(page,{deadline:Date.now()+15000,request:{document_id:'doc',workflow_ref},
   types:{'transform.calculator':{title:'Calculator',palette_group:'Data'}},effect:{id:'create',kind:'create',parameters:{type:'transform.calculator',position},before:graph}},
   read,null,nodePlacementViewport,nodePlacementPoint,revealNodePlacement,samePlacementGraph,nodePlacementOverflow,nodePlacementGap);
  const owned=cover==='owned_splitter'||cover==='splitter_child';
  assert.equal(result.status,owned?'SUCCEEDED':'NOT_APPLIED',result.error);
  assert.equal(result.cleanup_complete,true);
  const drops=await page.evaluate(()=>globalThis.drops);
  assert.equal(drops.length,owned?1:0);
  assert.equal(await page.locator('#outline').isVisible(),false);
  if(cover==='beyond_canvas'){
   assert.match(result.error,/position \(2560,400\).*outside.*canvas.*zoom.*scroll/i);
   assert.match(result.error,/38\.55%/);
   assert.equal(result.effect_possible,false);
   assert.deepEqual(await read(),graph);
   assert.deepEqual(result.placement_refusal.requested_position,position);
   const suggested=result.placement_refusal.suggested_position;
   assert.ok(suggested,'a reachable model position is supplied before any drag');
   assert.match(result.error,/repeat.*position.*operation/i);
   assert.ok(suggested.x<position.x);
   const retry=await mutateGraph(page,{deadline:Date.now()+15000,request:{document_id:'doc',workflow_ref},
    types:{'transform.calculator':{title:'Calculator',palette_group:'Data'}},effect:{id:'create-retry',kind:'create',parameters:{type:'transform.calculator',position:suggested},before:await read()}},
    read,null,nodePlacementViewport,nodePlacementPoint,revealNodePlacement,samePlacementGraph,nodePlacementOverflow,nodePlacementGap);
   assert.equal(retry.status,'SUCCEEDED',retry.error);
   assert.deepEqual(retry.after.nodes[0].position,suggested);
   assert.equal((await page.evaluate(()=>globalThis.drops)).length,1);
  }
  if(owned){
   assert.equal(drops[0].inside,true);
   assert.deepEqual(result.after.nodes[0].position,position);
   assert.deepEqual(nodePlacementPosition(result.placement_navigation.view,result.placement_navigation.point),position);
   assert.equal(result.placement_navigation.node_visibility.fully_visible,true);
   assert.ok(result.placement_navigation.node_visibility.navigation_steps.some(s=>s.action==='scroll'));
  }
 }finally{await browser.close();}
});

function gapFixture(occupied=[]){
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF'},target:{kind:'new',type:'integration.rest_request'},inputs:[]};
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:request.workflow_ref,nodes:[],links:[]};
 const box={x:0,y:0,left:0,right:800,top:0,bottom:600,width:800,height:600};
 const canvas={getBoundingClientRect:()=>box,querySelectorAll:()=>occupied.map(r=>({getBoundingClientRect:()=>({...r,width:r.right-r.left,height:r.bottom-r.top})})),scrollLeft:0,scrollTop:0};
 const controller={FController:{FDiagram:{FmxGraph:{container:canvas,view:{scale:1,translate:{x:0,y:0}}}}}};
 const context={innerWidth:800,innerHeight:600,document:{elementFromPoint:()=>canvas},bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}}}};
 const adapter=createNodeTargetBrowserAdapter({build:'7.4.2',execute:async code=>{
  if(code.includes('async function readGraph'))return graph;
  if(code.includes('evaluateAll')||code.includes('const row=page.locator'))return true;
  return runInNewContext('('+code+')',context)({locator:()=>({evaluate:async(fn,arg)=>fn(canvas,arg)})});
 }});
 return {adapter,request,graph};
}
// D74: a canvas as Loginom draws it: the body, its ports at both sides and the caption above. Zoomed and scrolled.
function drawnFixture({scale=1,scroll={x:0,y:0}}={}){
 const view={scale,translate:{x:0,y:0}},prefix='MF;TF-1',workflow_ref={workflow_id:'wf',prefix};
 const nodes=[['source','imports.excel','Sales',128,120,[],[0]],['next','transform.group_data','Fact by day',304,120,[0],[0]]]
  .map(([id,type,label,x,y,inputs,outputs])=>({ref:{document_id:'doc',workflow_id:'wf',node_id:id},type,label,position:{x,y},inputs,outputs,locked:false}));
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref,nodes,links:[{source:'source',output:0,target:'next',input:0}]};
 const drawing=(tid,x,y,width,height)=>{const left=x*scale-scroll.x,top=y*scale-scroll.y;
  return {getAttribute:()=>tid,getBoundingClientRect:()=>({x:left,y:top,left,top,width:width*scale,height:height*scale,right:left+width*scale,bottom:top+height*scale})};};
 const drawings=nodes.flatMap(({label,position:{x,y}})=>{const tid=prefix+';Graph;'+label.replaceAll(' ','_');
  return [drawing(tid,x,y,56,76),drawing(tid+';Label',x-20,y-37,96,32),drawing(tid+';Input_Data-0',x-16,y+12,15,24),drawing(tid+';Output_Data-0',x+57,y+26,15,24)];});
 // The link itself crosses the canvas; it is not an obstacle.
 drawings.push(drawing(prefix+';Graph;Sales|Output_Data-0|Fact_by_day|Input_Data-0',200,0,2000,2000));
 const box={x:0,y:0,left:0,right:800,top:0,bottom:600,width:800,height:600};
 const canvas={getBoundingClientRect:()=>box,querySelectorAll:()=>drawings,scrollLeft:scroll.x,scrollTop:scroll.y};
 const cells=new Map(nodes.map(node=>[node.ref.node_id,{FGuid:node.ref.node_id,FCell:{tid:prefix+';Graph;'+node.label.replaceAll(' ','_')}}]));
 const FDiagram={FNodes:{FCollection:[...cells.values()]},FmxGraph:{container:canvas,view:{...view,getState:cell=>({shape:{node:{getAttribute:()=>cell.tid}}})}}};
 const context={innerWidth:800,innerHeight:600,document:{elementFromPoint:()=>canvas},
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram}}})}}}}}}}};
 const adapter=createNodeTargetBrowserAdapter({build:'7.4.2',execute:async code=>code.includes('async function readGraph')?graph
  :runInNewContext('('+code+')',context)({locator:()=>({evaluate:async(fn,arg)=>fn(canvas,arg)})})});
 const place=async(target,sources)=>structuredClone(await adapter.choosePosition({document_id:'doc',workflow_ref,target,
  inputs:sources.map((node_id,input)=>({source:{document_id:'doc',workflow_id:'wf',node_id},output:0,input}))},graph,Date.now()+10000));
 return {place,nodes};
}
for(const view of [{},{scale:.5,scroll:{x:40,y:24}}])test('D74 new nodes follow their links on the drawn canvas: '+JSON.stringify(view),async()=>{
 const {place}=drawnFixture(view),type='transform.calculator';
 assert.deepEqual(await place({kind:'new',type,label:'Forecast'},['next']),{x:480,y:120},'a chain continues on its row');
 assert.deepEqual(await place({kind:'new',type,label:'Branch'},['source']),{x:304,y:248},'a second branch takes the next row');
 assert.deepEqual(await place({kind:'new',type,label:'Day',position:{x:248,y:112}},['source']),{x:304,y:248},'a covered place is not used');
 assert.deepEqual(await place({kind:'new',type,label:'Day',position:{x:600,y:400}},['source']),{x:600,y:400},'a free place the user named is kept');
 assert.deepEqual(await place({kind:'new',type:'imports.excel',label:'Clients'},[]),{x:128,y:248},'tables without inputs form the first column');
});
test('D74 a named place stays as named on an empty canvas',async()=>{
 const f=gapFixture();f.request.target={kind:'new',type:'imports.text',position:{x:320,y:280}};
 assert.deepEqual(structuredClone(await f.adapter.choosePosition(f.request,f.graph,Date.now()+10000)),{x:320,y:280});
});
test('D74 an existing node is not an obstacle to its own move',async()=>{
 const {place,nodes}=drawnFixture();
 assert.deepEqual(await place({kind:'existing',type:'transform.group_data',ref:nodes[1].ref},['source']),{x:304,y:120});
});

test('D32 automatic placement reserves the whole REST footprint above an observed encoder port',async()=>{
 const f=gapFixture([{left:80,right:136,top:160,bottom:244},{left:140,right:149,top:192,bottom:204}]);
 const p=await f.adapter.choosePosition(f.request,f.graph,Date.now()+10000);
 // Observed native REST body is 56x104; the old point-only choice (80,80)
 // intersected the encoder body below it even though the drop point was free.
 assert.equal(p.x<149&&p.x+72>80&&p.y<244&&p.y+104>160,false);
});
test('D32 an implicit encoder reserves its parent REST requested location without changing it',async()=>{
 const f=gapFixture(),reserved={x:80,y:80};
 const p=await f.adapter.choosePosition(f.request,f.graph,Date.now()+10000,undefined,[reserved]);
 assert.ok(Math.abs(p.x-reserved.x)>=128||Math.abs(p.y-reserved.y)>=160);
 assert.deepEqual(reserved,{x:80,y:80});
});
test('D32 explicit REST coordinates retain their prior preflight without a new clearance refusal',async()=>{
 const f=gapFixture([{left:400,right:456,top:336,bottom:420},{left:460,right:469,top:368,bottom:380}]);
 f.request.target.position={x:400,y:300};
 await f.adapter.preflight(f.request,f.graph,Date.now()+10000);
 assert.deepEqual(f.request.target.position,{x:400,y:300});
});
test('D32 explicit Import beside the observed scenario variables retains its prior preflight',async()=>{
 const occupied=[{left:17,right:73,top:193,bottom:249},...Array.from({length:5},(_,i)=>({left:17,right:32,top:53+i*28,bottom:77+i*28}))];
 for(const position of [{x:100,y:300},{x:80,y:280},{x:80,y:320}]){
  const f=gapFixture(occupied);f.request.target={kind:'new',type:'imports.text',position};
  await f.adapter.preflight(f.request,f.graph,Date.now()+10000);
  assert.deepEqual(f.request.target.position,position);
 }
});
test('D32 automatic placement of unrelated node types keeps the old point clearance',async()=>{
 const f=gapFixture([{left:80,right:136,top:160,bottom:244}]);
 f.request.target.type='imports.text';
 assert.deepEqual(structuredClone(await f.adapter.choosePosition(f.request,f.graph,Date.now()+10000)),{x:80,y:80});
 f.request.target.type='programming.javascript';
 assert.deepEqual(structuredClone(await f.adapter.choosePosition(f.request,f.graph,Date.now()+10000)),{x:80,y:80});
});
test('D32 implicit encoder alone opts into REST clearance even without a reserved explicit REST',async()=>{
 const f=gapFixture([{left:80,right:136,top:160,bottom:244}]);f.request.target.type='programming.javascript';
 const p=await f.adapter.choosePosition(f.request,f.graph,Date.now()+10000,undefined,[]);
 assert.notDeepEqual(structuredClone(p),{x:80,y:80});
});
test('D28/D32 search the visible gap missed by the coarse grid before choosing unreachable overflow',async()=>{
 for(const implicit of [false,true]){
  const occupied=[{left:0,right:180,top:0,bottom:600},{left:500,right:800,top:0,bottom:600}],f=gapFixture(occupied);
  if(implicit)f.request.target.type='programming.javascript';
  const p=await f.adapter.choosePosition(f.request,f.graph,Date.now()+10000,undefined,implicit?[]:undefined);
  assert.ok(p.x>=276&&p.x<=340&&p.y>=64&&p.y<520,JSON.stringify(p));
  assert.equal(nodePlacementGap({scale:1},p,occupied),true);
 }
});
test('D32 clearance keeps the observed 120-unit native auto-link case apart at every scale',()=>{
 for(const scale of [.5,1,2]){
  const v={x:324,y:100,scale,translate:{x:32,y:-16},scroll:{x:40,y:24}};
  const source=nodePlacementPoint(v,{x:184,y:144});
  const occupied=[{left:source.x,right:source.x+72*scale,top:source.y,bottom:source.y+80*scale}];
  assert.equal(nodePlacementGap(v,nodePlacementPoint(v,{x:304,y:144}),occupied),false);
  assert.equal(nodePlacementGap(v,nodePlacementPoint(v,{x:600,y:144}),occupied),true);
 }
 assert.throws(()=>nodePlacementGap({scale:1},{x:0,y:0},[{left:0,right:1,top:NaN,bottom:2}]),/clearance bounds/);
});

test('D28 late automatic JS uses a visible gap missed by the coarse grid, retaining the same clearance',async()=>{
 const recorded=JSON.parse(await readFile(new URL('./fixtures/d28-js-placement.json',import.meta.url),'utf8'));
 const v=recorded.view,box={...v,right:v.x+v.width,bottom:v.y+v.height};
 const occupied=recorded.rects.map(([x,y,width,height])=>({x,y,width,height,left:x,top:y,right:x+width,bottom:y+height}));
 const canvas={getBoundingClientRect:()=>box,querySelectorAll:()=>occupied.map(b=>({getBoundingClientRect:()=>b})),scrollLeft:0,scrollTop:0,contains:()=>false};
 const controller={FController:{FDiagram:{FmxGraph:{container:canvas,view:{scale:v.scale,translate:v.translate}}}}};
 const context={innerWidth:1280,innerHeight:800,document:{elementFromPoint:()=>canvas},bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}}}};
 for(const type of ['programming.javascript','imports.text']){
  const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF'},target:{kind:'new',type},inputs:[]};
  const graph={complete:true,document_id:'doc',workflow_ref:request.workflow_ref,nodes:[],links:[]};
  let calls=0;const adapter=createNodeTargetBrowserAdapter({build:'7.4.2',execute:async code=>++calls===1?graph:runInNewContext('('+code+')',context)({locator:()=>({evaluate:async fn=>fn(canvas)})})});
  const position=structuredClone(await adapter.choosePosition(request,graph,Date.now()+10000));
  // JS retains its earlier 40px result; other types now exhaust the added
  // 32px pass before overflow, with the same point clearance in both cases.
  assert.deepEqual(position,type==='imports.text'?{x:2200,y:208}:{x:2176,y:520});
  const point=nodePlacementPoint(v,position);assert.ok(point.y<=v.y+v.height-8&&point.x<=v.x+v.width-8);
  assert.equal(occupied.some(r=>point.x>r.left-72&&point.x<r.right+96&&point.y>r.top-56&&point.y<r.bottom+72),false);
 }
});

for(const {scale,translate,expected} of [
 {scale:1.5,translate:{x:0,y:0},expected:{x:160,y:136}},
 {scale:2,translate:{x:0,y:0},expected:{x:120,y:104}},
 {scale:1,translate:{x:32,y:32},expected:{x:208,y:176}},
 {scale:1,translate:{x:16,y:16},expected:{x:64,y:64}},
 {scale:1,translate:{x:-9920,y:-9920},expected:{x:10000,y:10000}},
 {scale:1,translate:{x:-10000,y:0},expected:null},
 {scale:1,translate:{x:0,y:-10000},expected:null},
])test('automatic placement respects model bounds: '+JSON.stringify({scale,translate}),async()=>{
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},target:{kind:'new',type:'imports.text'},inputs:[]};
 const graph={complete:true,document_id:'doc',workflow_ref:request.workflow_ref,nodes:[],links:[]};
 const canvas={getBoundingClientRect:()=>({x:0,y:0,width:800,height:600,right:800,bottom:600}),querySelectorAll:()=>[],scrollLeft:0,scrollTop:0};
 const controller={FController:{FDiagram:{FmxGraph:{container:canvas,view:{scale,translate}}}}};
 const context={innerWidth:800,innerHeight:600,document:{elementFromPoint:()=>canvas},
  bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}}}};
 let calls=0;
 const adapter=createNodeTargetBrowserAdapter({build:'7.4.2',execute:async code=>{
  if(++calls===1)return graph;
  return runInNewContext('('+code+')',context)({locator:()=>({evaluate:async fn=>fn(canvas)})});
 }});
 const result=adapter.choosePosition(request,graph,Date.now()+10000);
 if(!expected){await assert.rejects(result,/no free visible canvas position/);return;}
 const position=structuredClone(await result);
 assert.deepEqual(position,expected);
 assert.doesNotThrow(()=>validateNodeTargetRequest({...request,target:{...request.target,position}}));
});
test('viewport rebinding ignores only node DOM epochs and preserves graph root and domain identities',()=>{
 const before={dom_epoch:1,document_id:'d',nodes:[{dom_epoch:2,ref:{node_id:'n'},position:{x:1,y:2},outputs:[0]}],links:[]};
 const after=structuredClone(before);after.nodes[0].dom_epoch=3;assert.equal(samePlacementGraph(before,after),true);
 for(const change of [g=>g.dom_epoch++,g=>g.document_id='other',g=>g.nodes[0].ref.node_id='other',g=>g.nodes[0].position.x++,g=>g.nodes[0].outputs=[],g=>g.links.push({source:'other'})]){
  const bad=structuredClone(after);change(bad);assert.equal(samePlacementGraph(before,bad),false);
 }
});
const view=()=>({x:324,y:100,width:1178,height:756,viewportWidth:1508,viewportHeight:862,scale:1,translate:{x:0,y:0},scroll:{x:0,y:0}});
test('crowded automatic placement chooses a bounded row beyond all observed drawings',async()=>{
 const v=view(),occupied=[{left:324,right:1502,top:100,bottom:856},{left:400,right:700,top:950,bottom:1200}];
 const run=runInNewContext('('+nodePlacementOverflow.toString()+')');
 const position=structuredClone(run(v,occupied,64,10000));
 assert.deepEqual(position,{x:80,y:1232});
 const f=fixture();f.args.position=position;
 assert.equal((await revealNodePlacement(f.args)).fully_visible,true);
 assert.ok(f.state().clicks>0);assert.equal(f.state().open,false);
});
test('browser automatic placement offers a collision-checked overflow row beyond the occupied viewport',async()=>{
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF'},target:{kind:'new',type:'imports.text'},inputs:[]};
 const graph={complete:true,document_id:'doc',workflow_ref:request.workflow_ref,nodes:[],links:[]};
 const box={x:0,y:0,left:0,right:800,top:0,bottom:600,width:800,height:600};
 const canvas={getBoundingClientRect:()=>box,querySelectorAll:()=>[{getBoundingClientRect:()=>box}],scrollLeft:0,scrollTop:0};
 const controller={FController:{FDiagram:{FmxGraph:{container:canvas,view:{scale:1,translate:{x:0,y:0}}}}}};
 const context={innerWidth:800,innerHeight:600,document:{elementFromPoint:()=>canvas},bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}}}};
 let calls=0;const adapter=createNodeTargetBrowserAdapter({build:'7.4.2',execute:async code=>++calls===1?graph:runInNewContext('('+code+')',context)({locator:()=>({evaluate:async fn=>fn(canvas)})})});
 const position=await adapter.choosePosition(request,graph,Date.now()+10000);
 assert.ok(position.y>box.bottom);
 assert.equal(nodePlacementGap({scale:1},position,[box]),true);
});
test('automatic placement reveals free native canvas below the crowded viewport before zooming',{
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER&&'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium',timeout:20000,
},async()=>{
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:800}});
  await page.setContent(`<style>body{margin:0}#canvas{position:absolute;left:324px;top:100px;width:800px;height:600px;overflow:auto}
   #occupied{position:absolute;left:0;top:0;width:780px;height:600px}</style>
   <div id="canvas" data-tid="MF;TF;ModelForm;cmpDiagram"><div style="width:780px;height:1600px"></div>
   <div id="occupied" data-tid="MF;TF;Graph;existing"></div></div>`);
  await page.evaluate(()=>{
   const canvas=document.querySelector('#canvas');
   globalThis.bg={app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:{FmxGraph:{container:canvas,view:{scale:1,translate:{x:0,y:0}}}}}}})}}}}}}};
  });
  const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF'},target:{kind:'new',type:'exports.text'},inputs:[]};
  const graph={complete:true,document_id:'doc',workflow_ref:request.workflow_ref,nodes:[],links:[]};
  const adapter=createNodeTargetBrowserAdapter({build:'7.4.2',execute:async code=>code.includes('async function readGraph')?graph:Function('return ('+code+')')()(page)});
  const position=await adapter.choosePosition(request,graph,Date.now()+15000);
  assert.ok(position.y>600,'the new row must be outside the initially occupied viewport');
  const root=page.locator('#canvas');
  const navigation=await revealNodePlacement({page,root,position,prefix:'MF;TF',remaining:()=>10000,scrollNode:true,
   readViewport:nodePlacementViewport,project:nodePlacementPoint,guard:async()=>{
    assert.equal(await page.locator('[data-tid*=";Graph;"]').count(),1);
   }});
  assert.equal(navigation.fully_visible,true);
  assert.equal(navigation.zoom_steps,0);
  assert.ok(navigation.navigation_steps.some(s=>s.action==='scroll'));
  const occupied=await page.locator('#occupied').evaluate(e=>{const r=e.getBoundingClientRect();return {left:r.left,right:r.right,top:r.top,bottom:r.bottom};});
  assert.equal(nodePlacementGap(navigation.view,navigation.point,[occupied]),true);
  assert.deepEqual(request.target,{kind:'new',type:'exports.text'});
 }finally{await browser.close();}
});
for(const cover of ['canvas','foreign','dialog'])test('LAB-1693 final4 automatic fallback stays reachable under '+cover,async()=>{
 const recorded=JSON.parse(await readFile(new URL('./fixtures/auto-place-final4.json',import.meta.url),'utf8'));
 const v=recorded.view,box={...v,right:v.x+v.width,bottom:v.y+v.height};
 const occupied=recorded.rects.map(([x,y,width,height])=>({x,y,width,height,left:x,top:y,right:x+width,bottom:y+height}));
 const canvas={getBoundingClientRect:()=>box,querySelectorAll:()=>occupied.map(b=>({getBoundingClientRect:()=>b})),scrollLeft:v.scroll.x,scrollTop:v.scroll.y,contains:element=>cover==='dialog'&&element===hit,closest:()=>null};
 const controller={FController:{FDiagram:{FmxGraph:{container:canvas,view:{scale:v.scale,translate:v.translate}}}}};
 const hit=cover==='canvas'?canvas:{closest:()=>cover==='dialog'?{}:null};
 const context={innerWidth:v.viewportWidth,innerHeight:v.viewportHeight,document:{elementFromPoint:(x,y)=>x>=v.x&&x<box.right&&y>=v.y&&y<box.bottom?hit:null},bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:controller})}}}}}}}};
 assert.deepEqual(nodePlacementPoint(v,recorded.refused),recorded.screen_point);
 assert.deepEqual(nodePlacementOverflow(v,occupied,64,10000),recorded.refused);
 for(const type of ['transform.union_data','exports.text']){
  const request={document_id:'doc',workflow_ref:{workflow_id:'wf',prefix:'MF;TF'},target:{kind:'new',type},inputs:[]};
  const graph={complete:true,document_id:'doc',workflow_ref:request.workflow_ref,nodes:[],links:[]};
  const adapter=createNodeTargetBrowserAdapter({build:'7.4.2',execute:async code=>code.includes('async function readGraph')?graph:runInNewContext('('+code+')',context)({locator:()=>({evaluate:async fn=>fn(canvas)})})});
  const result=adapter.choosePosition(request,graph,Date.now()+10000);
  if(cover!=='canvas'){await assert.rejects(result,/no free visible canvas position/);continue;}
  const position=structuredClone(await result),point=nodePlacementPoint(v,position);
  assert.deepEqual(position,recorded.suggested);
  assert.ok(point.x>=v.x+8&&point.x<=box.right-8&&point.y>=v.y+8&&point.y<=box.bottom-8);
  assert.equal(nodePlacementGap(v,point,occupied),true);
  assert.equal(request.target.position,undefined);
 }
});
test('overflow remains beyond occupied drawings under zoom, translation and scroll',()=>{
 for(const scale of [.5,1,2]){
  const v={...view(),scale,translate:{x:32,y:-16},scroll:{x:24,y:40}};
  const occupied=[{left:350,right:800,top:200,bottom:950}];
  const p=nodePlacementOverflow(v,occupied,64,10000),screen=nodePlacementPoint(v,p);
  assert.ok(screen.y>=950+128);assert.ok(p.x>=64&&p.y>=64);
 }
});
test('overflow refuses absent, malformed and out-of-contract space',()=>{
 assert.equal(nodePlacementOverflow(view(),[],64,10000),null);
 assert.equal(nodePlacementOverflow(view(),[{left:324,right:1500,top:100,bottom:10100}],64,10000),null);
 for(const r of [{left:1,right:0,top:1,bottom:2},{left:1,right:2,top:NaN,bottom:2}])assert.throws(()=>nodePlacementOverflow(view(),[r],64,10000),/bounds/);
});
test('model coordinates account for zoom, translation, scroll and grid before screen rounding',()=>{
 for(const scale of [.5,1,.8264462809917354,1.5,2]){
  const v={...view(),x:324.125,y:100.375,scale,translate:{x:32.25,y:-16.125},scroll:{x:40.375,y:24.125}};
  const point=nodePlacementPoint(v,{x:1300,y:100});
  assert.deepEqual(nodePlacementPosition(v,point),{x:1304,y:104});
  assert.deepEqual(nodePlacementPosition(v,{x:Math.round(point.x),y:Math.round(point.y)}),{x:1304,y:104});
 }
 assert.throws(()=>nodePlacementPoint({...view(),scale:0},{x:1,y:2}),/transform/);
});
function fixture({visible=false,stuck=false,changed=false,ambiguous=false,wrongTip=false,delayed=false}={}){
 let v=view(),open=visible,clicks=0,guards=0;
 const toggle={count:async()=>1,isVisible:async()=>true,click:async()=>{open=!open;}};
 let ready=!delayed;
 const zoom={count:async()=>ambiguous?2:1,isVisible:async()=>open&&ready,getAttribute:async()=>wrongTip?'Увеличить масштаб':'Уменьшить масштаб',click:async()=>{assert.ok(ready);clicks++;if(!stuck)v.scale/=1.1;},waitFor:async({state})=>{ready=true;assert.equal(open,state==='visible');}};
 const owner={count:async()=>1,isVisible:async()=>true,locator:s=>{assert.equal(s,'.bg-workflow-outline-toolbar [data-tid$=";tlb;b"]');return zoom;}};
 return {args:{page:{locator:s=>{if(s.includes('btnShowOutline'))return toggle;assert.equal(s,'[data-tid="MF;TF;ModelForm;cntDiagram"]');return owner;},waitForTimeout:async()=>{}},root:{evaluate:async()=>structuredClone(v)},position:{x:1300,y:100},prefix:'MF;TF',guard:async()=>{guards++;if(changed&&clicks)throw Error('Graph changed');},remaining:()=>10000,readViewport:()=>{},project:nodePlacementPoint},state:()=>({v,open,clicks,guards})};
}
test('outline is awaited after opening; another workflow cannot provide the control',async()=>{
 const f=fixture({delayed:true});assert.equal((await revealNodePlacement(f.args)).fully_visible,true);assert.equal(f.state().open,false);
});
// Runs 08b and 08c: a node was selected, so Loginom changed the scale and left the canvas at the size of the previous one.
// The canvas shrank during the drag and took the scheme along with the pointer: the node came back to its own place.
test('after a zoom with a selected node the canvas has the size of the new scale before any gesture is planned',{
 skip:!process.env.LOGINOM_DOCK_TEST_BROWSER&&'Set LOGINOM_DOCK_TEST_BROWSER to pinned Chromium',timeout:20000,
},async()=>{
 const {chromium}=await import('playwright-core');
 const browser=await chromium.launch({executablePath:process.env.LOGINOM_DOCK_TEST_BROWSER,headless:true,chromiumSandbox});
 try{
  const page=await browser.newPage({viewport:{width:1512,height:862}});
  await page.setContent(`<style>html,body{margin:0;overflow:hidden}#graph{position:absolute;left:324px;top:100px;width:1182px;height:756px;overflow:auto;scrollbar-width:none}
    svg{display:block;width:100%;height:100%}#node{position:absolute}#outline{position:absolute;left:1200px;top:150px}</style>
   <button data-tid="MF;TF;ModelForm;btnShowOutline" onclick="outline.hidden=!outline.hidden">map</button>
   <div style="width:1512px;height:862px" data-tid="MF;TF;ModelForm;cntDiagram"><div id="graph" data-tid="MF;TF;ModelForm;cmpDiagram"><svg></svg><div id="node" data-tid="MF;TF;Graph;New"></div></div>
   <div id="outline" hidden class="bg-workflow-outline-toolbar"><button data-tid="cnt;tlb;b" data-qtip="Уменьшить масштаб">-</button></div></div>`);
  await page.evaluate(()=>{
   const canvas=document.querySelector('#graph'),svg=canvas.querySelector('svg'),body=document.querySelector('#node'),view={scale:1/1.1/1.1,translate:{x:0,y:0},getState:()=>({shape:{node:body}})};
   const draw=()=>{body.style.left=2664*view.scale+'px';body.style.top=1119*view.scale+'px';body.style.width=87*view.scale+'px';body.style.height=131*view.scale+'px';};
   const g=globalThis.testGraph={container:canvas,view,sizeDidChange(){svg.style.minWidth=Math.ceil(2903*view.scale)+'px';svg.style.minHeight=Math.ceil(1395*view.scale)+'px';}};
   document.querySelector('[data-qtip]').addEventListener('click',()=>{view.scale/=1.1;draw();});
   draw();g.sizeDidChange();canvas.scrollLeft=canvas.scrollTop=10000;
   globalThis.bg={app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:{FNodes:{FCollection:[{FGuid:'new',FCell:{}}]},FmxGraph:g}}}})}}}}}}};
  });
  const root=page.locator('#graph'),scroll=()=>root.evaluate(e=>({x:e.scrollLeft,y:e.scrollTop,width:e.scrollWidth,height:e.scrollHeight}));
  assert.deepEqual(await scroll(),{x:1218,y:397,width:2400,height:1153});
  const r=await revealNodePlacement({page,root,position:{x:2680,y:1144},destination:{x:2968,y:1288},nodeId:'new',scrollNode:true,prefix:'MF;TF',guard:async()=>{},remaining:()=>10000,
   readViewport:nodePlacementViewport,project:nodePlacementPoint});
  assert.ok(r.zoom_steps>=1);
  // The next change of the model gives the canvas its size: nothing may move under a planned drag then.
  const planned=await scroll();await page.evaluate(()=>globalThis.testGraph.sizeDidChange());
  assert.deepEqual(await scroll(),planned);assert.deepEqual(r.view.scroll,{x:planned.x,y:planned.y});
 }finally{await browser.close();}
});
test('ambiguous controls and wrong zoom direction never receive a zoom gesture',async()=>{
 for(const options of [{ambiguous:true},{wrongTip:true}]){
  const f=fixture(options);await assert.rejects(revealNodePlacement(f.args),/zoom-out control/);assert.equal(f.state().clicks,0);assert.equal(f.state().open,false);
 }
});
test('offscreen position is revealed by bounded UI zoom without changing requested coordinates',async()=>{
 const f=fixture(),original=structuredClone(f.args.position),r=await revealNodePlacement(f.args);
 assert.equal(r.zoom_steps,2);assert.equal(f.state().open,false);assert.deepEqual(f.args.position,original);
 assert.ok(r.point.x<1500);assert.deepEqual(nodePlacementPosition(r.view,r.point),{x:1304,y:104});
});
test('visible positions do not touch outline and existing outline is preserved',async()=>{
 const f=fixture();f.args.position={x:104,y:200};await revealNodePlacement(f.args);assert.equal(f.state().clicks,0);
 const opened=fixture({visible:true});await revealNodePlacement(opened.args);assert.equal(opened.state().open,true);
});
test('graph changes during navigation never permit a drop or claim verified cleanup',async()=>{
 const f=fixture({changed:true});await assert.rejects(revealNodePlacement(f.args),e=>e.placement_navigation_unverified===true);assert.equal(f.state().clicks,1);
});
test('distant positions stop after the bounded number of zoom steps',async()=>{
 const f=fixture();f.args.position={x:1000000,y:100};const r=await revealNodePlacement(f.args);
 assert.equal(r.zoom_steps,12);assert.equal(f.state().open,false);assert.ok(r.point.x>r.view.viewportWidth);
});

// A valid drop point does not guarantee that the node's lower data port fits.
test('created node zoom uses its full rendered footprint, not only the drop point',async()=>{
 const f=fixture();f.args.position={x:400,y:900};f.args.nodeId='created';
 f.args.root.evaluate=async(fn,id)=>{
  if(fn!==f.args.readViewport)return;
  assert.equal(id,'created');const v=f.state().v;
  return {...structuredClone(v),node_bounds:{x:v.x+386*v.scale,y:v.y+870*v.scale,width:88*v.scale,height:142*v.scale}};
 };
 const r=await revealNodePlacement(f.args);
 assert.equal(r.fully_visible,true);assert.equal(r.zoom_steps,4);assert.equal(f.state().open,false);
 assert.ok(r.view.node_bounds.y+r.view.node_bounds.height<r.view.y+r.view.height-8);
});
test('created node without verified rendered bounds cannot silently use a point',async()=>{
 const f=fixture();f.args.nodeId='missing';
 await assert.rejects(revealNodePlacement(f.args),/footprint unavailable/);assert.equal(f.state().clicks,0);
});

for(const edge of ['canvas','browser'])for(const axis of ['right','bottom'])test('rendered node exactly eight pixels inside '+edge+' '+axis+' boundary needs no navigation',async()=>{
 const f=fixture();f.args.nodeId='edge';
 const v={...structuredClone(f.state().v),y:80,...(edge==='browser'?{viewportWidth:1280,viewportHeight:800}:{})};
 f.args.root.evaluate=async()=>({...v,node_bounds:{
  x:axis==='right'?Math.min(v.x+v.width,v.viewportWidth)-8-111:500,
  y:axis==='bottom'?Math.min(v.y+v.height,v.viewportHeight)-8-154:106,width:111,height:154}});
 const r=await revealNodePlacement(f.args);
 assert.equal(r.fully_visible,true);assert.equal(r.zoom_steps,0);
 assert.equal(f.state().clicks,0);assert.equal(f.state().open,false);
});
test('navigation accepts an eight pixel inset after zoom and outline cleanup, but never a smaller inset',async()=>{
 const f=fixture();f.args.nodeId='edge';
 f.args.root.evaluate=async()=>({...structuredClone(f.state().v),y:80,viewportWidth:1280,viewportHeight:800,node_bounds:{
  x:f.state().clicks?1161:1161.01,y:106,width:111,height:154}});
 const r=await revealNodePlacement(f.args);
 assert.equal(r.fully_visible,true);assert.equal(r.zoom_steps,1);
 assert.equal(f.state().clicks,1);assert.equal(f.state().open,false);
 assert.equal(r.view.node_bounds.x+r.view.node_bounds.width,1272);
});

for(const fault of [null,'foreign','lost'])test('existing target scroll preserves native scale and refuses '+(fault??'no owner change'),async()=>{
 const f=fixture();f.args.nodeId='existing';f.args.scrollNode=true;let scrolled=false;
 const canvas={scrollLeft:0,scrollTop:0};
 f.args.root.evaluate=async(fn,arg)=>{
  if(typeof arg==='object'){
   scrolled=true;fn(canvas,arg);
   if(fault==='lost')throw Error('Lost native scroll reply');
   return;
  }
  const v=structuredClone(f.state().v);
  return {...v,scroll:{x:canvas.scrollLeft,y:canvas.scrollTop},node_bounds:{x:1600-canvas.scrollLeft,y:228-canvas.scrollTop,width:100,height:120}};
 };
 f.args.guard=async()=>{if(scrolled&&fault==='foreign')throw Error('Graph changed');};
 if(fault){await assert.rejects(revealNodePlacement(f.args),e=>fault==='lost'?e.placement_navigation_unverified===true:e.message==='Graph changed');}
 else {const r=await revealNodePlacement(f.args);assert.equal(r.fully_visible,true);assert.equal(r.view.scale,1);assert.equal(r.zoom_steps,0);}
 assert.equal(f.state().clicks,0);assert.ok(canvas.scrollLeft>0);
});

function insetFixture({lost=false}={}){
 const f=fixture();Object.assign(f.state().v,{width:950,height:694,viewportWidth:1280,viewportHeight:800});
 f.args.nodeId='long-label';f.args.position={x:864,y:56};let left=0,increases=0;
 const canvas={get scrollLeft(){return left;},set scrollLeft(x){left=Math.max(0,Math.min(x,975*f.state().v.scale-950));},scrollTop:0};
 f.args.root.evaluate=async(fn,arg)=>{
  if(typeof arg==='object'){fn(canvas,arg);canvas.scrollTop=0;if(lost)throw Error('Lost scroll reply');return;}
  const v=structuredClone(f.state().v),s=v.scale;
  return {...v,scroll:{x:left,y:0},node_bounds:{x:v.x+836*s-left,y:v.y+Math.round(6*s),width:112*s,height:158*s}};
 };
 const locate=f.args.page.locator;
 f.args.page.locator=s=>{
  const owner=locate(s);if(!s.endsWith(';cntDiagram"]'))return owner;
  return {...owner,locator:s=>s.endsWith(';tlb;b-1"]')?{count:async()=>1,isVisible:async()=>f.state().open,
   getAttribute:async()=> 'Увеличить масштаб',click:async()=>{increases++;f.state().v.scale*=1.1;},
   waitFor:async({state})=>assert.equal(f.state().open,state==='visible')}:owner.locator(s)};
 };
 return {...f,increases:()=>increases};
}
test('D15 top inset grows through native zoom-in and scroll without moving the model node',async()=>{
 const f=insetFixture(),position=structuredClone(f.args.position),r=await revealNodePlacement(f.args);
 assert.equal(r.fully_visible,true);assert.equal(f.increases(),3);assert.equal(f.state().clicks,0);
 assert.ok(r.view.node_bounds.y>=108);assert.ok(r.view.scroll.x>0);assert.equal(f.state().open,false);
 assert.deepEqual(f.args.position,position);
 assert.ok(r.navigation_steps.some(s=>s.action==='zoom_in'&&s.before.scale<s.after.scale));
 assert.ok(r.navigation_steps.some(s=>s.action==='scroll'&&s.after.scroll.x>s.before.scroll.x));
});
// Hunt run 05a: the view had been scrolled 409 px right to a new node at the smallest scale. The scenario variables stay at
// x 16: scrolling back shows them 6 px from the left edge, and only a larger scale makes that inset 8 px.
test('a prepared node left of a scrolled view is scrolled back to and its small inset grows',async()=>{
 const f=insetFixture(),v=f.state().v,smallest=0.3855432894295314;Object.assign(v,{width:1182,height:756,viewportWidth:1512,viewportHeight:862,scale:smallest});
 let left=409;const canvas={get scrollLeft(){return left;},set scrollLeft(x){left=Math.max(0,Math.min(x,409));},scrollTop:0};
 const root={count:async()=>1,isVisible:async()=>true,evaluate:async(fn,arg)=>{
  if(typeof arg==='object'){fn(canvas,arg);canvas.scrollTop=0;return;}
  return {...structuredClone(v),scroll:{x:left,y:0},node_bounds:{x:324+16*v.scale-left,y:100+24*v.scale,width:57*v.scale,height:200*v.scale}};}};
 const locate=f.args.page.locator;f.args.page.locator=s=>{
  if(s.endsWith(';cmpDiagram"]'))return root;
  const owner=locate(s);if(!s.endsWith(';cntDiagram"]'))return owner;
  // Loginom does not zoom out below its smallest scale.
  return {...owner,locator:child=>{const zoom=owner.locator(child);return child.endsWith(';tlb;b"]')?{...zoom,click:async()=>{}}:zoom;}};
 };
 const ref={document_id:'doc',workflow_id:'flow',node_id:'variables'},graph={complete:true,interaction_ready:true,nodes:[{ref,locked:false,position:{x:16,y:164}}],links:[]};
 const args={scroll:true,binding:{document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF'},node:ref},deadline:Date.now()+10000};
 const r=await revealPreparedGraphNode(f.args.page,args,async()=>structuredClone(graph),revealNodePlacement,()=>{},nodePlacementPoint,samePlacementGraph);
 assert.equal(r.status,'SUCCEEDED');assert.equal(r.navigation_steps[0].action,'scroll');assert.equal(r.viewport.scroll.x,0);
 assert.ok(r.viewport.node_bounds.x>=332);assert.equal(f.state().open,false);
});
test('D15 lost native scroll reply stops navigation and retains uncertainty',async()=>{
 const f=insetFixture({lost:true});
 await assert.rejects(revealNodePlacement(f.args),e=>e.placement_navigation_unverified===true&&/Lost scroll reply/.test(e.message));
 assert.equal(f.increases(),1);assert.equal(f.state().clicks,0);assert.equal(f.state().open,false);
});

function overflowFixture({foreign=false,missing=false,wrongIcon=false,ambiguous=false,changed=false,buffered=false}={}){
 const f=fixture();let menuOpen=false,triggers=0,items=0,clock=1000,lastHide=-Infinity,suppressed=0;
 const old=f.args.page.locator;
 const toggle=old('[data-tid="MF;TF;ModelForm;btnShowOutline"]');
 const item={count:async()=>foreign||missing?0:ambiguous?2:1,isVisible:async()=>menuOpen,
  locator:s=>{assert.equal(s,'.bg-icon-preview');return {count:async()=>wrongIcon?0:1};},
  click:async()=>{assert.ok(menuOpen);items++;await toggle.click();}};
 const menu={count:async()=>menuOpen?1:0,isVisible:async()=>menuOpen,
  waitFor:async({state})=>assert.equal(menuOpen,state==='visible'),
  locator:s=>{assert.equal(s,'[role="menuitem"][data-qtip="Показать карту сценария"]');return item;}};
 f.args.prefix='MF;TF-7';
 f.args.page.locator=s=>{
  if(s==='[data-tid="MF;TF-7;ModelForm;btnShowOutline"]')return {...toggle,isVisible:async()=>false,getAttribute:async()=> 'Показать карту сценария'};
  if(s==='[data-tid="MF;TF-7;ModelForm;tlbModel;b"]')return {count:async()=>1,isVisible:async()=>true,click:async()=>{triggers++;if(buffered&&!menuOpen&&clock-lastHide<250){suppressed++;return;}menuOpen=!menuOpen;if(!menuOpen)lastHide=clock;}};
  if(s==='[data-tid="MF;TF-7;ModelForm;tlbModel;b;mn"]')return menu;
  assert.equal(s,'[data-tid="MF;TF-7;ModelForm;cntDiagram"]');return old('[data-tid="MF;TF;ModelForm;cntDiagram"]');
 };
 f.args.page.waitForTimeout=async ms=>{clock+=ms;};
 const guard=f.args.guard;f.args.guard=async()=>{await guard();if(changed&&triggers)throw Error('Graph changed');};
 return {...f,overflow:()=>({menuOpen,triggers,items}),timing:()=>({clock,lastHide,suppressed})};
}
test('hidden native outline button opens its exact form overflow, reveals target and restores both menus',async()=>{
 const f=overflowFixture();const run=runInNewContext('('+revealNodePlacement.toString()+')');
 const r=await run(f.args);
 assert.equal(r.fully_visible,true);assert.equal(r.zoom_steps,2);assert.equal(r.outline_closed,true);
 assert.deepEqual(f.overflow(),{menuOpen:false,triggers:4,items:2});assert.equal(f.state().open,false);
});
test('foreign or missing outline items, wrong icons and ambiguous items never toggle or zoom',async()=>{
 for(const options of [{foreign:true},{missing:true},{wrongIcon:true},{ambiguous:true}]){
  const f=overflowFixture(options);await assert.rejects(revealNodePlacement(f.args),/outline menu item unavailable/);
  assert.equal(f.overflow().items,0);assert.equal(f.overflow().menuOpen,false);assert.equal(f.state().clicks,0);
 }
});
test('graph change after opening overflow refuses the outline gesture',async()=>{
 const f=overflowFixture({changed:true});
 await assert.rejects(revealNodePlacement(f.args),e=>e.message==='Graph changed'&&e.placement_navigation_unverified===true);
 assert.equal(f.overflow().items,0);assert.equal(f.state().clicks,0);
});

test('consecutive reveals respect native menu reopen suppression without repeating any opening click',async()=>{
 const f=overflowFixture({buffered:true});
 assert.equal((await revealNodePlacement(f.args)).fully_visible,true);
 f.args.position={x:2000,y:100};
 assert.equal((await revealNodePlacement(f.args)).fully_visible,true);
 assert.deepEqual(f.overflow(),{menuOpen:false,triggers:8,items:4});
 assert.equal(f.timing().suppressed,0);assert.equal(f.state().open,false);
});
test('menu settling consumes the original deadline and cannot dispatch after it expires',async()=>{
 const f=overflowFixture({buffered:true});let available=100;
 f.args.remaining=()=>{if(available<=0)throw Error('Original deadline');return available;};
 f.args.page.waitForTimeout=async ms=>{available-=ms;};
 await assert.rejects(revealNodePlacement(f.args),/Original deadline/);
 assert.deepEqual(f.overflow(),{menuOpen:false,triggers:0,items:0});assert.equal(f.state().clicks,0);
});

// Inject failure after the native fixture gesture, then classify it through
// the real graph mutation wrapper. A lost reply must never permit creation.
for(const fault of ['visible-toggle','overflow-open','overflow-toggle','zoom','overflow-close','menu-cleanup'])test('lost outline gesture reply retains mutation uncertainty: '+fault,async()=>{
 const f=fault==='visible-toggle'?fixture():overflowFixture();
 const base=f.args.page.locator;let creates=0,triggers=0,items=0,toggles=0;
 const lost=async(dispatch)=>{await dispatch();throw Error('Lost reply after '+fault);};
 f.args.page.locator=selector=>{
  if(selector==='[data-tid='+JSON.stringify(f.args.prefix+';ModelForm;cmpDiagram')+']')return f.args.root;
  if(!selector.includes('ModelForm')){creates++;throw Error('Unexpected creation gesture');}
  const original=base(selector);
  if(selector.endsWith(';btnShowOutline"]')&&fault==='visible-toggle')return {...original,click:async(...args)=>{toggles++;await lost(()=>original.click(...args));}};
  if(selector.endsWith(';tlbModel;b"]'))return {...original,click:async(...args)=>{
   triggers++;if(fault==='overflow-open'&&triggers===1||fault==='menu-cleanup'&&triggers===2)await lost(()=>original.click(...args));
   else await original.click(...args);
  }};
  if(selector.endsWith(';tlbModel;b;mn"]'))return {...original,locator:child=>{
   const item=original.locator(child);return {...item,click:async(...args)=>{
    items++;if(fault==='overflow-toggle'&&items===1||fault==='overflow-close'&&items===2)await lost(()=>item.click(...args));
    else await item.click(...args);
   }};
  }};
  if(selector.endsWith(';cntDiagram"]')&&fault==='zoom')return {...original,locator:child=>{
   const zoom=original.locator(child);return {...zoom,click:async(...args)=>lost(()=>zoom.click(...args))};
  }};
  return original;
 };
 f.args.page.evaluate=async()=>true;
 const graph={interaction_ready:true,dom_epoch:1,document_id:'doc',nodes:[],links:[]};
 const task={deadline:Date.now()+10000,request:{document_id:'doc',workflow_ref:{prefix:f.args.prefix,workflow_id:'wf'}},
  effect:{id:'lost-outline',kind:'create',parameters:{type:'transform.join_data',position:f.args.position},before:graph},
  types:{'transform.join_data':{title:'Join',palette_group:'Transforms'}}};
 const r=await mutateGraph(f.args.page,task,async()=>graph,()=>{},f.args.readViewport,nodePlacementPoint,revealNodePlacement,samePlacementGraph);
 assert.equal(r.status,'AMBIGUOUS');assert.equal(r.effect_possible,true);assert.equal(r.cleanup_complete,false);
 assert.match(r.error,/Lost reply after/);assert.equal(creates,0);assert.deepEqual(graph.nodes,[]);
 if(fault==='visible-toggle')assert.equal(toggles,1);
 if(fault==='overflow-open'){assert.equal(triggers,1);assert.equal(items,0);}
 if(fault==='overflow-toggle')assert.equal(items,1);
 if(fault==='overflow-close')assert.equal(items,2);
 // After the menu-close reply is lost, a fresh owned-menu opening may restore
 // the known-open outline. That cleanup must not erase the original fault.
 if(fault==='menu-cleanup'){assert.equal(triggers,4);assert.equal(items,2);assert.equal(f.state().open,false);}
 assert.equal(f.state().clicks,fault==='zoom'?1:fault==='overflow-close'?2:0);
});

// LAB-151 line 3905: pinning the process console clips a minimum-scale node.
// Range 148 is the live canvas of a submodel: it ends 7.5 px past the last node, whose drawing is still whole. 140 cuts it.
for(const maxScroll of [151,148,140])test('D28 minimum zoom scroll range '+maxScroll+' shows the whole drawing or refuses',async()=>{
 const f=fixture({stuck:true});Object.assign(f.state().v,{x:324,y:100,width:950,height:494,viewportWidth:1280,viewportHeight:800,scale:0.3855432894295314});
 f.args.nodeId='rest-country-de';f.args.position={x:208,y:1536};let top=0;
 const canvas={scrollLeft:0,get scrollTop(){return top;},set scrollTop(value){top=Math.max(0,Math.min(maxScroll,value));}};
 f.args.root.evaluate=async(fn,arg)=>{
  if(typeof arg==='object'){fn(canvas,arg);canvas.scrollLeft=0;return;}
  return {...structuredClone(f.state().v),scroll:{x:0,y:top},scroll_end:{x:true,y:top===maxScroll},node_bounds:{x:398,y:673-top,width:34.5,height:61.5}};
 };
 const run=runInNewContext('('+revealNodePlacement.toString()+')');
 const r=await run(f.args);
 assert.equal(r.fully_visible,maxScroll!==140);assert.equal(top,maxScroll);
 assert.equal(r.view.scale,0.3855432894295314);assert.equal(r.zoom_steps,1);assert.equal(f.state().open,false);
 assert.equal(r.navigation_steps.filter(s=>s.action==='scroll').length,1);
 assert.equal(r.view.node_bounds.y+r.view.node_bounds.height<=594,maxScroll!==140);
});

// Connection placement has no nodeId: its projected point still needs the inset.
for(const maxScroll of [8,7])test('D28 connection point 398.024/793.978 native scroll range '+maxScroll,async()=>{
 const f=fixture({stuck:true});Object.assign(f.state().v,{x:324,y:100,width:950,height:694,viewportWidth:1280,viewportHeight:800,scale:0.3855432894295314});
 f.args.position={x:192,y:1800};let top=0;
 const canvas={scrollLeft:0,get scrollTop(){return top;},set scrollTop(value){top=Math.max(0,Math.min(maxScroll,value));}};
 f.args.root.evaluate=async(fn,arg)=>{
  if(typeof arg==='object'){fn(canvas,arg);canvas.scrollLeft=0;return;}
  return {...structuredClone(f.state().v),scroll:{x:0,y:top}};
 };
 const before=nodePlacementPoint(f.state().v,f.args.position);
 assert.ok(Math.abs(before.x-398.024)<.001);assert.ok(Math.abs(before.y-793.978)<.001);
 const run=runInNewContext('('+revealNodePlacement.toString()+')'),r=await run(f.args);
 assert.equal(r.fully_visible,maxScroll===8);assert.equal(top,maxScroll);assert.equal(r.zoom_steps,1);
 assert.equal(r.point.y<=786,maxScroll===8);assert.equal(f.state().open,false);
 assert.equal(r.navigation_steps.filter(s=>s.action==='scroll').length,1);
});

// The cold prepared-node path serializes these same viewport helpers.
for(const available of [12,11,0])test('D28 prepared cold top96 requires12px upward scroll; available '+available,async()=>{
 const f=fixture({stuck:true});Object.assign(f.state().v,{x:324,y:100,width:950,height:694,viewportWidth:1280,viewportHeight:800});
 f.args.nodeId='cold-node';f.args.position={x:192,y:80};let top=available;
 const canvas={scrollLeft:0,get scrollTop(){return top;},set scrollTop(value){top=Math.max(0,Math.min(available,value));}};
 f.args.root.evaluate=async(fn,arg)=>{
  if(typeof arg==='object'){fn(canvas,arg);canvas.scrollLeft=0;return;}
  return {...structuredClone(f.state().v),scroll:{x:0,y:top},node_bounds:{x:646.5,y:96+available-top,width:43.2952880859375,height:61.5}};
 };
 const locate=f.args.page.locator;
 f.args.page.locator=selector=>{
  if(selector.endsWith(';cmpDiagram"]'))return {...f.args.root,count:async()=>1,isVisible:async()=>true};
  const owner=locate(selector);if(!selector.endsWith(';cntDiagram"]'))return owner;
  return {...owner,locator:child=>{const zoom=owner.locator(child);return {...zoom,click:async()=>{await zoom.click();if(f.state().clicks<=10)f.state().v.scale/=1.1;}};}};
 };
 const ref={document_id:'doc',workflow_id:'flow',node_id:'cold-node'};
 const graph={complete:true,interaction_ready:true,nodes:[{ref,locked:false,position:f.args.position}],links:[]};
 const args={binding:{document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF'},node:ref},deadline:Date.now()+10000};
 const r=await revealPreparedGraphNode(f.args.page,args,async()=>structuredClone(graph),revealNodePlacement,f.args.readViewport,nodePlacementPoint,samePlacementGraph);
 assert.equal(r.fully_visible,available===12);assert.equal(r.status,available===12?'SUCCEEDED':'FAILED');
 assert.equal(r.zoom_steps,11);assert.equal(top,0);assert.equal(r.graph_unchanged,true);assert.equal(r.settings_applied,false);
 const scroll=r.navigation_steps.find(s=>s.action==='scroll');assert.ok(scroll);assert.equal(scroll.before.node_bounds.y,96);
 assert.equal(scroll.after.node_bounds.y,96+available);assert.equal(scroll.after.scroll.y,0);assert.equal(f.state().open,false);
});

test('LAB-4327 reveals the node without counting its open comment tooltip',async()=>{
 const drawing=(suffix,box)=>({getAttribute:()=> 'owned'+suffix,getBoundingClientRect:()=>box});
 const body=drawing('',{x:884,y:180,width:56,height:104});
 const drawings=[body,drawing(';Label;Label',{x:879,y:145,width:66,height:32}),
  drawing(';Input_Connection-0',{x:868,y:192,width:15,height:24})];
 const canvas={getBoundingClientRect:()=>({x:324,y:100,width:950,height:494}),contains:e=>e===body,
  querySelectorAll:()=>drawings,scrollLeft:0,scrollTop:0};
 const diagram={FNodes:{FCollection:[{FGuid:'soap',FCell:{}}]},FmxGraph:{container:canvas,
  view:{scale:1,translate:{x:0,y:0},getState:()=>({shape:{node:body}})}}};
 const read=runInNewContext('('+nodePlacementViewport.toString()+')',{
  innerWidth:1280,innerHeight:800,bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{
   getActiveTab:()=>({Controller:{FController:{FDiagram:diagram}}})
  }}}}}}}});
 const expected={x:868,y:145,width:77,height:139};
 assert.deepEqual(structuredClone(read(canvas,'soap').node_bounds),expected);
 // The visible comment panel and its SVG text both reach above the inset.
 drawings.push(drawing(';Note',{x:964.5,y:100.5,width:102,height:60}),
  drawing(';Note;Label',{x:973,y:102,width:90,height:44}));
 assert.deepEqual(structuredClone(read(canvas,'soap').node_bounds),expected);
 const f=fixture();f.args.nodeId='soap';f.args.root.evaluate=async()=>structuredClone(read(canvas,'soap'));
 const result=await revealNodePlacement(f.args);
 assert.equal(result.fully_visible,true);
 assert.equal(result.zoom_steps,0);
});

// LAB-82 main-0-execution-events.jsonl:443: full body (1163,140,56,104),
// label (1136,90,111,48). The body is inside the eight-pixel canvas inset.
for(const target of ['body','drawing'])test('D28 Export open uses the full selected footprint: '+target,async()=>{
 const bodyBox={x:1163,y:140,width:56,height:104},labelBox={x:1136,y:90,width:111,height:48};
 const body={getAttribute:()=> 'owned',getBoundingClientRect:()=>bodyBox};
 const label={getAttribute:()=> 'owned;Label;Label',getBoundingClientRect:()=>labelBox};
 const canvas={getBoundingClientRect:()=>({x:324,y:100,width:950,height:694}),contains:e=>e===body,
  querySelectorAll:()=>[body,label],scrollLeft:0,scrollTop:0};
 const diagram={FNodes:{FCollection:[{FGuid:'export',FCell:{}}]},FmxGraph:{container:canvas,
  view:{scale:1,translate:{x:0,y:0},getState:()=>({shape:{node:body}})}}};
 const context={innerWidth:1280,innerHeight:800,bg:{app:{Application:{FInstance:{FMainForm:{Items:{Workspace:{
  getActiveTab:()=>({Controller:{FController:{FDiagram:diagram}}})
 }}}}}}}};
 const read=runInNewContext('('+nodePlacementViewport.toString()+')',context);
 const id=target==='body'?{node_id:'export',body_only:true}:'export';
 const v=structuredClone(read(canvas,id));
 assert.deepEqual(v.node_bounds,target==='body'?bodyBox:{x:1136,y:90,width:111,height:154});
 if(target==='drawing')return;
 const f=fixture();f.args.nodeId=id;f.args.root.evaluate=async()=>structuredClone(read(canvas,id));
 assert.equal((await revealNodePlacement(f.args)).fully_visible,true);assert.equal(f.state().clicks,0);
 const ref={document_id:'doc',workflow_id:'flow',node_id:'export'};
 const graph={complete:true,interaction_ready:true,nodes:[{ref,locked:false,position:{x:864,y:40}}],links:[]};
 const args={target:'body',binding:{document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF'},node:ref},deadline:Date.now()+10000};
 const root={count:async()=>1,isVisible:async()=>true,evaluate:async(fn,arg)=>fn(canvas,arg)};
 const page={locator:()=>root};
 const result=await revealPreparedGraphNode(page,args,async()=>structuredClone(graph),revealNodePlacement,read,nodePlacementPoint,samePlacementGraph);
 assert.equal(result.status,'SUCCEEDED');assert.equal(result.zoom_steps,0);assert.equal(result.graph_unchanged,true);
 assert.deepEqual(structuredClone(result.viewport.node_bounds),bodyBox);
 await assert.rejects(revealPreparedGraphNode(page,{...args,deadline:0},async()=>graph,revealNodePlacement,read,nodePlacementPoint,samePlacementGraph),/deadline/);
 let calls=0;
 await assert.rejects(revealPreparedGraphNode(page,args,async()=>{const g=structuredClone(graph);if(++calls>1)g.nodes[0].position.x++;return g;},
  revealNodePlacement,read,nodePlacementPoint,samePlacementGraph),/graph changed/);
 // A visible centre still cannot authorize a clipped body, on any edge.
 for(const box of [{x:331,y:140},{x:1211,y:140},{x:1163,y:107},{x:1163,y:683}]){
  Object.assign(bodyBox,box);const clipped=fixture({stuck:true});clipped.args.nodeId=id;
  clipped.args.root.evaluate=async(fn,arg)=>typeof arg==='object'&&arg.node_id===undefined?undefined:structuredClone(read(canvas,id));
  const locate=clipped.args.page.locator;clipped.args.page.locator=selector=>{
   const owner=locate(selector);if(!selector.endsWith(';cntDiagram\"]'))return owner;
   return {...owner,locator:child=>{const z=owner.locator(child.replace(';tlb;b-1',';tlb;b'));
    return {...z,getAttribute:async()=>child.includes(';tlb;b-1')?'Увеличить масштаб':'Уменьшить масштаб'};}};
  };
  const r=await revealNodePlacement(clipped.args);
  assert.equal(r.fully_visible,false);assert.ok(clipped.state().clicks>0);
 }
 // The native node GUID and canvas body membership remain authoritative.
 assert.throws(()=>read(canvas,{node_id:'foreign',body_only:true}),/identity unavailable/);
 canvas.contains=()=>false;assert.throws(()=>read(canvas,id),/drawing unavailable/);
});

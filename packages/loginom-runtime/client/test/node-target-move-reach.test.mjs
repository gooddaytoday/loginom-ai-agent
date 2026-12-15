import test from 'node:test';
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {createNodeTargetBrowserAdapter,mutateGraph} from '../lib/node-target-browser.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {nodePlacementViewport,nodePlacementPoint,revealNodePlacement,samePlacementGraph} from '../lib/node-placement.mjs';
import {verifyNodeTargetEffect} from '../lib/node-target.mjs';

// D1 (A19, 7a5c5ede09, Desktop 2048x1035): the existing «Отчёт» at (1056,48) moved to (2400,1700) at scale 1.
// The drag target lay outside the visible canvas, native autoscroll moved the view during the drag (scroll 0,0 ->
// 5764,5942) and the node landed at (7392,6776); lab-3 1280x800 repeated it from (744,88). The lab-3 drag trace: no
// scroll while only the pointer was outside; once the dragged body crossed the client edge Loginom extended and
// scrolled the canvas on every step (0 -> 421 -> 909 ... -> 16549 px). The fake keeps that behaviour and the outline
// zoom-out control: one step divides the scale by 1.1 (observed) down to the minimum 0.3855 (1.1^-10).
function world({width=1280,height=800,origin={x:744,y:88}}={}){
 const prefix='MF;TF',tid=prefix+';Graph;Отчёт',ref={document_id:'doc',workflow_id:'flow',node_id:'node'};
 const tabTid='MF;cntMain;cntWorkspace;Workspace;t.br;tb-1';
 const workflow_ref={workflow_id:'flow',prefix,tab_tid:tabTid,navigation_path:[{tid:'path',label:'Сценарий'}]};
 const graph={complete:true,interaction_ready:true,document_id:'doc',workflow_ref,dom_epoch:1,
  nodes:[{ref,type:'exports.excel',label:'Отчёт',dom_epoch:2,position:{...origin},locked:false,inputs:[0],outputs:[]}],links:[],foreign_links:[]};
 const rect={x:324,y:100,width:width-330,height:height-106};
 const view={scale:1,translate:{x:0,y:0},getState:()=>({shape:{node:body}})};
 let scrollLeft=0,scrollTop=0,held=false,pointer={x:0,y:0},start,open=false;
 const extent=()=>({x:Math.max(...graph.nodes.map(n=>n.position.x+64))*view.scale,y:Math.max(...graph.nodes.map(n=>n.position.y+101))*view.scale});
 const clamp=()=>{scrollLeft=Math.max(0,Math.min(scrollLeft,extent().x-rect.width));scrollTop=Math.max(0,Math.min(scrollTop,extent().y-rect.height));};
 const screen=(x,y,w,h)=>({x:rect.x+(x+view.translate.x)*view.scale-scrollLeft,y:rect.y+(y+view.translate.y)*view.scale-scrollTop,width:w*view.scale,height:h*view.scale});
 const box=r=>({...r,left:r.x,top:r.y,right:r.x+r.width,bottom:r.y+r.height});
 const canvas={get scrollLeft(){return scrollLeft;},set scrollLeft(v){scrollLeft=v;clamp();},get scrollTop(){return scrollTop;},set scrollTop(v){scrollTop=v;clamp();},
  getBoundingClientRect:()=>box(rect),contains:e=>e===canvas||e===body||e===label,closest:()=>null,querySelectorAll:()=>[body,label]};
 const body={getAttribute:()=>tid,closest:()=>body,contains:e=>e===body,
  getBoundingClientRect:()=>{const p=graph.nodes[0].position;return box(screen(p.x,p.y,56,60));}};
 const label={getAttribute:()=>tid+';Label;Label',closest:()=>body,contains:e=>e===label,
  getBoundingClientRect:()=>{const p=graph.nodes[0].position;return box(screen(p.x-8,p.y+62,72,39));}};
 const inside=(r,x,y)=>x>=r.x&&x<r.x+r.width&&y>=r.y&&y<r.y+r.height;
 const tab={classList:{contains:()=>true}};
 const document={querySelectorAll:q=>q==='[data-tid='+JSON.stringify(tabTid)+']'?[tab]:q==='[data-tid="'+prefix+';ModelForm;cmpDiagram"]'?[canvas]:[],
  elementFromPoint:(x,y)=>{
   if(x<0||y<0||x>=width||y>=height||!inside(rect,x,y))return null;
   for(const e of [label,body])if(inside(e.getBoundingClientRect(),x,y))return e;
   return canvas;
  }};
 const nativeNode={FGuid:'node',FCell:{}};
 const mx={view,container:canvas,gridSize:8,gridEnabled:true,graphHandler:{scaleGrid:false},getSelectionCells:()=>[]};
 const app={Application:{FInstance:{FMainForm:{Items:{Workspace:{getActiveTab:()=>({Controller:{FController:{FDiagram:{FNodes:{FCollection:[nativeNode]},FmxGraph:mx}}}})}}}}}};
 const context={innerWidth:width,innerHeight:height,document,bg:{app},
  __loginomDockPreparationV1:{document,id:'doc',receipts:new Map([['prepare',{phase:'verified',workflowId:'flow',tab}]]),nodeTargetDomEpochs:{objects:new Map([[canvas,1]])}}};
 const evaluate=(fn,...args)=>runInNewContext('('+fn.toString()+')',context)(...args);
 const element=(e,extra={})=>({count:async()=>1,isVisible:async()=>true,isEnabled:async()=>true,evaluate:async(fn,arg)=>evaluate(fn,e,arg),
  boundingBox:async()=>e.getBoundingClientRect(),locator:s=>s.includes(';Label;Label')?element(label):element(body),...extra});
 const zoomOut={count:async()=>1,isVisible:async()=>open,getAttribute:async()=>'Уменьшить масштаб',waitFor:async()=>{},
  click:async()=>{view.scale=Math.max(view.scale/1.1,1.1**-10);clamp();}};
 const drags=[];
 const page={
  locator:s=>s.includes(';btnShowOutline')?{count:async()=>1,isVisible:async()=>true,click:async()=>{open=!open;}}
   :s.includes(';cntDiagram')?{count:async()=>1,isVisible:async()=>true,locator:q=>{assert.match(q,/;tlb;b"\]$/);return zoomOut;}}
   :s.includes(';cmpDiagram')?element(canvas):s.includes(';Label;Label')?element(label):element(body),
  evaluate:async(fn,arg)=>evaluate(fn,arg),waitForTimeout:async()=>{},keyboard:{press:async()=>{}},
  mouse:{click:async()=>{},down:async()=>{held=true;start={pointer:{...pointer},scroll:{x:scrollLeft,y:scrollTop},body:body.getBoundingClientRect()};drags.push([]);},
   move:async(x,y)=>{
    pointer={x,y};if(!held)return;drags.at(-1).push({x,y});
    // The dragged body preview leaving the client area extends and scrolls the canvas.
    const b=start.body,left=b.x+x-start.pointer.x,top=b.y+y-start.pointer.y;
    if(left+b.width>rect.x+rect.width)scrollLeft+=left+b.width-(rect.x+rect.width);
    if(top+b.height>rect.y+rect.height)scrollTop+=top+b.height-(rect.y+rect.height);
    if(left<rect.x)scrollLeft=Math.max(0,scrollLeft-(rect.x-left));
    if(top<rect.y)scrollTop=Math.max(0,scrollTop-(rect.y-top));
   },
   up:async()=>{
    if(!held)return;held=false;
    const p=graph.nodes[0].position;
    // scaleGrid=false: the native handler snaps the screen delta to the 8 px grid.
    p.x+=Math.round((pointer.x-start.pointer.x+scrollLeft-start.scroll.x)/8)*8/view.scale;
    p.y+=Math.round((pointer.y-start.pointer.y+scrollTop-start.scroll.y)/8)*8/view.scale;
    graph.nodes[0].dom_epoch++;
   }}};
 const move=position=>{
  const effect={id:'move',kind:'move',before:structuredClone(graph),parameters:{ref,position}};
  // Production serializes the placement helpers into the page; run them without module scope.
  const serial=fn=>runInNewContext('('+fn.toString()+')');
  return {effect,result:mutateGraph(page,{effect,request:{document_id:'doc',workflow_ref},types:NODE_TYPES,deadline:Date.now()+15000},
   async()=>structuredClone(graph),null,nodePlacementViewport,serial(nodePlacementPoint),serial(revealNodePlacement),serial(samePlacementGraph))};
 };
 return {rect,drags,graph,move};
}

const adapter=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',execute:()=>{throw Error('Unexpected transport');}});
function assertInsideMove(f,{effect},r,requested){
 assert.equal(r.status,'SUCCEEDED',r.error);
 for(const p of f.drags.at(-1))assert.ok(p.x>=f.rect.x&&p.x<=f.rect.x+f.rect.width&&p.y>=f.rect.y&&p.y<=f.rect.y+f.rect.height,
  'drag pointer left the visible canvas: '+JSON.stringify(p));
 assert.deepEqual(r.move_geometry.after,r.move_geometry.before);
 assert.ok(verifyNodeTargetEffect({...effect,receipt:r},r.after,adapter.positionMatches),'landing '+JSON.stringify(r.after.nodes[0].position));
 // The native handler snaps the screen delta to the grid: one step is 8 px divided by the scale.
 const landed=r.after.nodes[0].position,step=8/r.move_geometry.before.scale,grid=v=>Math.round(v/8)*8;
 assert.ok(Math.abs(landed.x-grid(requested.x))<=step/2+0.1&&Math.abs(landed.y-grid(requested.y))<=step/2+0.1,JSON.stringify(landed));
}
test('D1 A19 Desktop geometry: a distant existing-node move reveals its destination and drags inside the canvas',async()=>{
 const f=world({width:2048,height:1035,origin:{x:1056,y:48}}),requested={x:2400,y:1700},move=f.move(requested),r=await move.result;
 assertInsideMove(f,move,r,requested);
 assert.equal(f.drags.length,1);assert.ok(r.placement_navigation.zoom_steps>0);
});
for(const [width,height] of [[1280,800],[1024,633]])test(`D1 a destination beyond the ${width}x${height} canvas at minimum zoom is refused before any drag with a reachable position`,async()=>{
 const f=world({width,height}),requested={x:2400,y:1700},r=await f.move(requested).result;
 assert.equal(r.status,'NOT_APPLIED',r.error);
 assert.equal(r.effect_possible,false);assert.equal(r.cleanup_complete,true);
 assert.equal(f.drags.length,0);assert.deepEqual(f.graph.nodes[0].position,{x:744,y:88});
 assert.match(r.error,/position \(2400,1700\).*reachable canvas.*target\.position=.*not moved/i);
 const suggested=r.placement_refusal.suggested_position;
 assert.deepEqual(r.placement_refusal.requested_position,requested);
 assert.ok(suggested.x<=requested.x&&suggested.y<=requested.y&&suggested.x>=744&&suggested.y>=88,JSON.stringify(suggested));
 const retry=f.move(suggested);
 assertInsideMove(f,retry,await retry.result,suggested);
 assert.equal(f.drags.length,1);
});
test('D1 a move far beyond the reachable canvas is refused before any drag',async()=>{
 const f=world(),r=await f.move({x:10000,y:10000}).result;
 assert.equal(r.status,'NOT_APPLIED',r.error);
 assert.equal(r.effect_possible,false);assert.equal(r.cleanup_complete,true);
 assert.equal(f.drags.length,0);
 assert.deepEqual(f.graph.nodes[0].position,{x:744,y:88});
 assert.match(r.error,/position \(10000,10000\).*reachable canvas.*not moved/i);
});

// Where a new node goes on the canvas: right of its sources, on the row of the longest chain, clear of every
// drawing, with its lines clear of other nodes. Model coordinates; runs outside the page.
// Loginom 7.4.2 draws a 56 px wide body, a port column on both sides and the caption ABOVE the body, wrapped at about
// 100 px. The body grows with its ports: 60 (one port), 76 (two), 104 (three).
import {NODE_TYPES} from './node-contracts.mjs';
import {isStandardCaption} from './node-captions.mjs';

export const LAYOUT_STEP={x:176,y:128};
const GRID=8,WIDTH=56,PORT=16,GAP=12,ROW=32;
const snap=value=>Math.round(value/GRID)*GRID;
const captionLines=label=>Math.min(4,Math.max(1,Math.ceil(String(label??'').length/14)));

export function nodeFootprint({type,label,inputs=0,outputs=0}={}){
 const known=NODE_TYPES[type],ports=Math.max(inputs,outputs,known?(known.tabular_inputs??0)+(known.tree_inputs??0)+1:1,known?.tabular_outputs??1);
 return {height:Math.max(60,20+28*ports),caption:8+16*captionLines(label??known?.title)};
}
const boxOf=(position,{height,caption})=>({left:position.x-PORT-6,right:position.x+WIDTH+PORT+6,top:position.y-caption,bottom:position.y+height});
const apart=(a,b)=>a.right+GAP<=b.left||b.right+GAP<=a.left||a.bottom+GAP<=b.top||b.bottom+GAP<=a.top;
const output=node=>({x:node.x+WIDTH+PORT,y:node.y+node.height/2}),input=node=>({x:node.x-PORT,y:node.y+24});
// The straight line between two ports against a node body (Liang-Barsky clipping).
const crossesBody=(from,to,node)=>{
 const dx=to.x-from.x,dy=to.y-from.y;let enter=0,leave=1;
 for(const [d,q] of [[-dx,from.x-node.x+4],[dx,node.x+WIDTH+4-from.x],[-dy,from.y-node.y+4],[dy,node.y+node.height+4-from.y]]){
  if(d===0){if(q<0)return false;continue;}
  const t=q/d;
  if(d<0){if(t>leave)return false;enter=Math.max(enter,t);}else{if(t<enter)return false;leave=Math.min(leave,t);}
 }
 return true;
};
const side=(a,b,c)=>Math.sign((b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x));
const linesCross=(a,b,c,d)=>side(a,b,c)*side(a,b,d)<0&&side(c,d,a)*side(c,d,b)<0;

// A target whose input port lies right of the output port of its source.
const forward=(source,target)=>target.x>=source.x+WIDTH+2*PORT+GAP;
export function runsBackward(graph,edge){
 const at=id=>graph.nodes.find(node=>node.ref.node_id===id)?.position,source=at(edge.source),target=at(edge.target);
 return !!source&&!!target&&!forward(source,target);
}

// nodes: [{id,x,y,height,scenario?}], links: [[source id,target id]], sources: ids in input order, footprint of the
// new node, obstacles: drawn boxes {left,right,top,bottom}. `requested` is kept when it is free and right of every source.
export function layoutPosition({nodes,links,sources=[],footprint,obstacles=[],requested,min,max=10000}){
 const at=new Map(nodes.map(node=>[node.id,node])),from=[...new Set(sources)].map(id=>at.get(id)).filter(node=>node&&!node.scenario);
 const free=position=>obstacles.every(box=>apart(boxOf(position,footprint),box));
 if(requested&&free(requested)&&from.every(node=>forward(node,requested)))return {...requested};
 const placed=nodes.filter(node=>!node.scenario),fed=new Set(links.map(([,target])=>target));
 const drawn=links.map(([source,target])=>[at.get(source),at.get(target)]).filter(([source,target])=>source&&target);
 let start;
 if(from.length){
  // The longest chain keeps its row; a side table joins it from its own row.
  const last=from.reduce((a,b)=>b.x>a.x?b:a);
  start={x:last.x+LAYOUT_STEP.x,y:last.y};
 }else{
  // Tables without inputs form the first column, top to bottom.
  const first=placed.filter(node=>!fed.has(node.id)),x=first.length?Math.min(...first.map(node=>node.x)):128;
  const column=first.filter(node=>node.x<x+LAYOUT_STEP.x/2);
  start={x,y:column.length?Math.max(...column.map(node=>node.y))+LAYOUT_STEP.y:120};
 }
 const depth=Math.max(start.y,...nodes.map(node=>node.y))-Math.min(start.y,...nodes.map(node=>node.y));
 const offsets=[0];
 for(let step=LAYOUT_STEP.y;step<=depth+3*LAYOUT_STEP.y;step+=ROW)offsets.push(step,...(from.length?[-step]:[]));
 let best=null;
 for(let column=0;column<4;column++)for(const offset of offsets){
  const position={x:snap(start.x+column*LAYOUT_STEP.x),y:snap(start.y+offset)};
  if(position.x<min||position.y<min||position.x>max||position.y>max||!free(position))continue;
  const node={...position,...footprint},lines=from.map(source=>[source,output(source),input(node)]);
  let cost=Math.abs(offset)/LAYOUT_STEP.y+(offset<0?.25:0)+1.5*column;
  for(const [source,a,b] of lines){
   cost+=5*placed.filter(other=>other!==source&&crossesBody(a,b,other)).length;
   cost+=2*drawn.filter(([s,t])=>s!==source&&linesCross(a,b,output(s),input(t))).length;
  }
  cost+=2*drawn.filter(([s,t])=>crossesBody(output(s),input(t),node)).length;
  if(!best||cost<best.cost-1e-9)best={cost,position};
 }
 return best?.position??null;
}

/** How tidy a scheme is, in numbers for the journal. nodes: [{id,label,x?,y?}], links: [[source id,target id]]. */
export function schemeFacts({nodes,links}){
 const placed=nodes.filter(n=>Number.isFinite(n.x)&&Number.isFinite(n.y)).map(n=>({...n,...nodeFootprint({label:n.label})}));
 const at=new Map(placed.map(n=>[n.id,n])),lines=[...new Set(links.map(link=>link.join('|')))].map(key=>key.split('|').map(id=>at.get(id))).filter(([a,b])=>a&&b);
 const boxes=placed.map(n=>boxOf(n,n)),pairs=(list,meet)=>list.reduce((sum,a,i)=>sum+list.slice(i+1).filter(b=>meet(a,b)).length,0);
 return {nodes:nodes.length,standard_captions:nodes.filter(n=>isStandardCaption(n.label)).length,
  backward_links:lines.filter(([a,b])=>!forward(a,b)).length,
  overlaps:pairs(boxes,(a,b)=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom),
  crossings:pairs(lines,([a,b],[c,d])=>linesCross(output(a),input(b),output(c),input(d)))};
}

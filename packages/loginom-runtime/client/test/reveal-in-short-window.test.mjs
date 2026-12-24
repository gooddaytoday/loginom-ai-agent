import test from 'node:test';
import assert from 'node:assert/strict';
import {withinVisibleRows} from '../lib/node-procedure.mjs';

// Live 2026-12-23, a 1280x800 window: 11 fields of 24 pixels in a grid 114 pixels high. The step of 400 pixels went from the
// first rows to the last ones and back, and the sixth field was never shown.
const height=114,row=24,count=11,max=count*row-height;
const state=top=>({ui:{elements:Array.from({length:count},(_,i)=>({ref:'row-'+i,scroll:{ref:'grid',top,max_top:max},bounding_box:{x:0,y:100+i*row-top,width:80,height:23},
 interaction:{state:i*row>=top&&i*row+row<=top+height?'point_observed':'point_not_observed'}}))}});
const visible=s=>s.ui.elements.map((e,i)=>e.interaction.state==='point_observed'?i:-1).filter(i=>i>=0);
function search(target,limit){
 let top=0,steps=0;
 for(let s=state(top);!visible(s).includes(target);s=state(top)){
  const rows=visible(s),action={verb:'scroll',ref:'row-'+rows[Math.floor(rows.length/2)],delta_y:(target<rows[0]?-1:1)*400};
  if(++steps>20)return null;
  top=Math.max(0,Math.min(max,top+limit(s,action).delta_y));
 }
 return steps;
}
test('every field of a short grid is reached; the fixed step alone missed the middle ones',()=>{
 for(let target=0;target<count;target++)assert.notEqual(search(target,withinVisibleRows),null,'field '+target);
 assert.equal(search(5,(_,action)=>action),null);
});
test('a tall grid, another gesture and a computed step are left alone',()=>{
 const tall={ui:{elements:[0,1].map(i=>({ref:'row-'+i,scroll:{ref:'grid'},bounding_box:{y:i*600},interaction:{state:'point_observed'}}))}};
 for(const [s,action] of [[tall,{verb:'scroll',ref:'row-0',delta_y:400}],[state(0),{verb:'click',ref:'row-0'}],[state(0),{verb:'scroll',ref:'row-0',delta_y:1000}],[state(0),{verb:'scroll',ref:'foreign',delta_y:400}]])
  assert.equal(withinVisibleRows(s,action),action);
});

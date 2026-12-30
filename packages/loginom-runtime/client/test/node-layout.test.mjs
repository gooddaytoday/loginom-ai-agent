import test from 'node:test';
import assert from 'node:assert/strict';
import {LAYOUT_STEP,layoutPosition,nodeFootprint,schemeFacts} from '../lib/node-layout.mjs';

const calculator={type:'transform.calculator'};
// A canvas that places nodes exactly as the runtime does: every drawn node becomes an obstacle.
function canvas(){
 const nodes=[],links=[],obstacles=[{left:16,right:76,top:24,bottom:240}];
 const add=(id,sources=[],{type=calculator.type,label=id,requested}={})=>{
  const footprint=nodeFootprint({type,label});
  const position=layoutPosition({nodes,links,sources,footprint,obstacles,requested,min:64});
  nodes.push({id,...position,height:footprint.height});links.push(...sources.map(source=>[source,id]));
  obstacles.push({left:position.x-16,right:position.x+72,top:position.y-footprint.caption,bottom:position.y+footprint.height});
  return position;
 };
 return {nodes,links,obstacles,add};
}

test('D74 a chain runs left to right on one row',()=>{
 const c=canvas();c.add('sales',[],{type:'imports.excel'});c.add('dates',['sales']);c.add('days',['dates']);c.add('forecast',['days']);
 assert.deepEqual(c.nodes.map(n=>n.y),[120,120,120,120]);
 assert.deepEqual(c.nodes.map(n=>n.x),[128,304,480,656]);
});
test('D74 tables without inputs form one column',()=>{
 const c=canvas();for(const id of ['sales','clients','goods'])c.add(id,[],{type:'imports.excel'});
 assert.deepEqual(c.nodes.map(n=>[n.x,n.y]),[[128,120],[128,248],[128,376]]);
});
test('D74 a second branch takes its own row and a join continues the longest chain',()=>{
 const c=canvas();c.add('sales',[],{type:'imports.excel'});c.add('clients',[],{type:'imports.excel'});c.add('dates',['sales']);
 c.add('days',['dates']);const branch=c.add('byClient',['dates']);
 assert.equal(branch.x,480);assert.ok(branch.y>120);
 const join=c.add('join',['clients','byClient'],{type:'transform.join_data'});
 assert.equal(join.x,branch.x+LAYOUT_STEP.x,'right of the later source');
 assert.ok(join.y>=branch.y);
});
test('D74 every link of a branched scenario runs forward and no node covers another',()=>{
 const c=canvas();
 for(const id of ['sales','clients','goods'])c.add(id,[],{type:'imports.excel'});
 for(const [id,sources,type] of [['dates',['sales']],['days',['dates'],'transform.group_data'],['weekday',['days']],['forecast',['weekday']],
  ['byClient',['dates'],'transform.group_data'],['join',['clients','byClient'],'transform.join_data'],['rfm',['join']],['rank',['rfm'],'transform.sorting'],
  ['segments',['rank']],['abc',['segments'],'transform.group_data'],['rfmTotal',['segments'],'transform.group_data']])c.add(id,sources,{type,label:'Длинная подпись узла '+id});
 const at=Object.fromEntries(c.nodes.map(n=>[n.id,n]));
 for(const [source,target] of c.links)assert.ok(at[target].x>=at[source].x+LAYOUT_STEP.x,source+' -> '+target);
 const boxes=c.obstacles.slice(1);
 for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
  const a=boxes[i],b=boxes[j];
  assert.ok(a.right<=b.left||b.right<=a.left||a.bottom<=b.top||b.bottom<=a.top,c.nodes[i].id+' covers '+c.nodes[j].id);
 }
});
test('D74 a requested place is kept only when it is free and right of its sources',()=>{
 const c=canvas();c.add('sales',[],{type:'imports.excel'});c.add('days',['sales']);
 // The owner's scenario: 56 px left of the next node, the new body covered its input port.
 assert.notDeepEqual(c.add('covering',['sales'],{requested:{x:248,y:112}}),{x:248,y:112});
 assert.notDeepEqual(c.add('backwards',['days'],{requested:{x:128,y:600}}),{x:128,y:600});
 assert.deepEqual(c.add('named',['days'],{requested:{x:900,y:400}}),{x:900,y:400});
});
test('D74 taller nodes and longer captions keep more room',()=>{
 assert.equal(nodeFootprint({type:'imports.excel',label:'Продажи'}).height,60);
 assert.equal(nodeFootprint(calculator).height,76);
 assert.equal(nodeFootprint({type:'transform.join_data'}).height,104);
 assert.ok(nodeFootprint({...calculator,label:'Прогноз декабря и первого квартала'}).caption>nodeFootprint({...calculator,label:'План'}).caption);
});
test('D74 a canvas without room inside the model bounds yields no place',()=>{
 assert.equal(layoutPosition({nodes:[],links:[],footprint:nodeFootprint(calculator),obstacles:[{left:-1e5,right:1e5,top:-1e5,bottom:1e5}],min:64}),null);
});
test('the order of a saved scheme is told in numbers, without a caption',()=>{
 const nodes=[['a',128,120,'Фильтр 1'],['b',128,400,'Продажи за март'],['c',480,120,'Слияние'],['d',480,400,'Выручка по филиалам'],
  ['over c',488,130,'Калькулятор'],['f',1200,1000,'Итог'],['g',900,1000,'Запас']].map(([id,x,y,label])=>({id,x,y,label}));
 // a -> d and b -> c cross; f -> g runs right to left; the same two nodes linked by two ports are one line.
 const links=[['a','d'],['a','d'],['b','c'],['f','g']];
 const facts=schemeFacts({nodes,links});
 assert.deepEqual(facts,{nodes:7,standard_captions:3,backward_links:1,overlaps:1,crossings:1});
 // A node whose place is unknown is counted, and its lines are not judged.
 assert.deepEqual(schemeFacts({nodes:[nodes[0],{id:'new',label:'План'}],links:[['a','new']]}),
  {nodes:2,standard_captions:1,backward_links:0,overlaps:0,crossings:0});
});

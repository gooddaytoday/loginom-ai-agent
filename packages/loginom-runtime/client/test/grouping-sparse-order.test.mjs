import test from 'node:test';
import assert from 'node:assert/strict';
import {configureGrouping} from '../lib/grouping-procedure.mjs';

// The list of Loginom 7.4.2 (ColumnsDisposition): it takes the number of a field for its place. Over numbers with a gap
// «Вверх» stands still or gives one number twice, and a new field gets a number that is in use.
function native(fields){
 const records=fields.map(([name,disposition,order])=>({name,disposition,order,functions:disposition===7?1:0}));let selected=null;const gestures=[];
 const role=d=>records.filter(r=>r.disposition===d).sort((a,b)=>a.order-b.order);
 const press={
  Delete:r=>{const d=r.disposition,from=r.order;r.disposition=0;r.order=-1;const rest=role(d);for(let i=from;i<rest.length;i++)rest[i].order=i;},
  btnMove0:r=>{r.order=role(6).length;r.disposition=6;r.functions=0;},
  btnMove1:r=>{r.order=role(7).length;r.disposition=7;r.functions||=1;},
  btnUp:r=>{const list=role(r.disposition),n=r.order,o=n-1;if(o<0||o>=list.length)return;list[o].order=n;r.order=o;},
 };
 const concat={separator:',',wrapper:'',unique:true,sort:false,direction:0};
 const read=()=>{const sparse_roles=[],place=new Map();
  for(const d of [6,7]){const list=role(d);if(list.some((r,i)=>r.order!==i))sparse_roles.push(d);list.forEach((r,i)=>place.set(r,i));}
  const input_fields=records.map(r=>({record_id:'r-'+r.name,name:r.name,label:r.name,type:r.name.startsWith('K')?'string':'integer',disposition:r.disposition,order:place.get(r)??-1,functions:r.functions,concat}));
  const of=d=>input_fields.filter(f=>f.disposition===d).sort((a,b)=>a.order-b.order);
  return {verified:true,input_fields,keys:of(6),measures:of(7),...(sparse_roles.length?{sparse_roles}:{}),selected_records:selected?['r-'+selected.name]:[],
   options:{pedDimCache:{value:true,switch_pressed:false},pedSortResult:{value:false,switch_pressed:false}}};};
 const state=()=>({wizard:{stage:'grouping',root_tid:'W'},node_grouping:read(),ui:{elements:[
  ...records.map(r=>({ref:r.name,grouping_field:{field_key:r.name,role:{0:'available',6:'group',7:'measure'}[r.disposition]},allowed_actions:['click','press']})),
  ...['frmMoveButtons;btnMove0','frmMoveButtons;btnMove1','btnUp'].map(t=>({tid:'W;GroupDataWizard;'+t,ref:t.split(';').at(-1),allowed_actions:['click']}))]}});
 const channel={async observe(o){const s=state();if(!o.ready(s))throw Error('not ready: '+o.condition);return s;},async perform(o){
  const a=o.resolve(state());gestures.push(a.key??a.ref);if(press[a.key??a.ref])press[a.key??a.ref](selected);else selected=records.find(r=>r.name===a.ref);}};
 return {channel,gestures,read,numbers:d=>role(d).map(r=>[r.name,r.order])};
}
const input=name=>({kind:'input_field',name}),wanted=(keys,measures)=>({group_by:keys.map(input),measures:measures.map(m=>({field:input(m),function:'sum',name:'S'+m,label:'S'+m}))});

for(const [title,fields] of Object.entries({
 'the first number is gone':[['K1',6,0],['A',7,1],['B',7,2],['C',7,3],['D',0,-1]],
 'the numbers start far':[['K1',6,0],['A',7,4],['B',7,6],['C',7,9],['D',0,-1]],
 'a gap in the middle':[['K1',6,0],['A',7,0],['B',7,2],['C',7,3],['D',0,-1]],
 'numbers given twice':[['K1',6,0],['A',7,0],['B',7,0],['C',7,2],['D',0,-1]],
 'the key does not start at zero':[['K1',6,2],['A',7,0],['B',7,1],['C',7,2],['D',0,-1]],
}))for(const [keys,measures] of [[['K1'],['A','B','C']],[['K1'],['C','A']],[['K1'],['B','D','A','C']]])
 test(`grouping over numbers that are not places is set up as asked: ${title}, ${measures}`,async()=>{
  const f=native(fields),r=await configureGrouping(f.channel,wanted(keys,measures));
  assert.deepEqual(f.numbers(6),keys.map((k,i)=>[k,i]));assert.deepEqual(f.numbers(7),measures.map((m,i)=>[m,i]));
  assert.deepEqual(r.configuration.measures.map(m=>m.name),measures);assert.equal(r.configuration.sparse_roles,undefined);
 });
test('numbers without a gap are not rebuilt, and kept settings are not touched at all',async()=>{
 const dense=native([['K1',6,0],['A',7,0],['B',7,1]]);await configureGrouping(dense.channel,wanted(['K1'],['A','B']));
 assert.ok(!dense.gestures.includes('Delete')&&!dense.gestures.some(g=>g.startsWith('btn')),dense.gestures.join());
 for(const fields of [[['K1',6,2],['A',7,0],['B',7,4]],[['K1',6,0],['A',7,0],['B',7,0],['C',7,2],['D',7,3],['E',7,3]]]){
  const sparse=native(fields);assert.equal((await configureGrouping(sparse.channel,{})).preservation.unchanged,true);assert.deepEqual(sparse.gestures,[]);
 }
});

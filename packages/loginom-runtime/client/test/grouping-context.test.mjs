import test from 'node:test';import assert from 'node:assert/strict';import vm from 'node:vm';
import {readGroupingBrowser,readGroupingContext} from '../lib/grouping-context.mjs';
function fixture(){
 const all=[],components={},base='MF;TF;WizrdMCF;GroupDataWizard;';
 const element=(tid,parent=null)=>{const e={id:'e'+all.length,tid,parent,checkVisibility:()=>true,contains(x){return x===this||!!x.parent&&this.contains(x.parent)}};all.push(e);return e;};
 const root=element(base.slice(0,-1)),available=element(base+'grdDataFields',root),used=element(base+'grdUsedFields',root);
 const records=['Key','Amount','Other'].map((Name,i)=>({isModel:true,internalId:'r'+i,data:{Name,DisplayName:'Same',DataType:i?3:5,Disposition:i===0?6:i===1?7:0,Order:0,GroupFunctions:i===1?18:0,Separator:',',Wrapper:'',UniqueOnly:true,Sort:false,SortDirection:0}}));
 const store={$className:'Ext.data.Store',getData:()=>({items:records}),getCount:()=>records.length,isLoading:()=>false};
 const chains=[0,1].map(i=>({$className:'Ext.data.ChainedStore',getSource:()=>store,getData:()=>({items:records.filter(r=>i?r.data.Disposition!==0:r.data.Disposition===0)})})),selected=[];
 for(const [i,e] of [available,used].entries())components[e.id]={el:{dom:e},getStore:()=>chains[i],getSelectionModel:()=>({getSelection:()=>selected})};
 for(const k of ['pedDimCache','pedSortResult'])for(const part of ['ValueControl','SwitchButton']){const e=element(base+k+';'+part,root);components[e.id]={el:{dom:e},getValue:()=>true,pressed:false};}
 const context={Ext:{getCmp:id=>components[id]},document:{querySelectorAll:q=>q.startsWith('[data-tid=')?all.filter(e=>e.tid===JSON.parse(q.slice(10,-1))):[]}};
 return {root,records,store,chains,components,selected,element,base,read:()=>vm.runInNewContext('('+readGroupingBrowser.toString()+')("MF;TF")',context)};
}
test('grouping reads complete source identities even when labels coincide',()=>{const r=fixture().read();assert.equal(r.verified,true);assert.equal(r.keys[0].name,'Key');assert.equal(r.measures[0].name,'Amount');assert.equal(r.measures[0].functions,18);assert.equal(r.settings_applied,false);});
test('grouping accepts observed removal sentinel and only exact empty-section placeholder',()=>{const f=fixture();f.records[0].data.Disposition=0;f.records[0].data.Order=-1;const empty={isModel:true,internalId:'placeholder',data:{DataType:0,DisplayName:'',Disposition:6,Order:0,Index:0,GroupFunctions:0,Separator:'',Wrapper:'',UniqueOnly:false,Sort:false,SortDirection:0}};f.records.push(empty);f.selected.push(empty);assert.equal(f.read().verified,true);assert.equal(f.read().input_fields.length,3);f.records[0].data.Disposition=6;f.records[0].data.Order=0;assert.equal(f.read().verified,false);});
const role=(f,...fields)=>{f.records.length=0;for(const [Name,Disposition,Order] of fields)f.records.push({isModel:true,internalId:'r-'+Name,data:{Name,DisplayName:Name,DataType:3,Disposition,Order,GroupFunctions:Disposition===7?1:0,Separator:',',Wrapper:'',UniqueOnly:true,Sort:false,SortDirection:0}});
 f.chains[1].getData=()=>({items:f.records.filter(r=>r.data.Disposition!==0).sort((a,b)=>a.data.Disposition-b.data.Disposition||a.data.Order-b.data.Order)});};
test('a role keeps the order Loginom shows when its numbers start later or have a gap',()=>{
 for(const [numbers,sparse] of [[[0,1,2],undefined],[[1,2,3],[7]],[[0,2,3],[7]],[[0,1,5],[7]],[[4,6,9],[7]]]){
  const f=fixture();role(f,['Key',6,0],['C',7,numbers[2]],['A',7,numbers[0]],['B',7,numbers[1]],['Free',0,-1]);
  const r=JSON.parse(JSON.stringify(f.read()));assert.equal(r.verified,true,String(numbers));
  assert.deepEqual(r.measures.map(m=>[m.name,m.order]),[['A',0],['B',1],['C',2]]);
  assert.deepEqual(r.input_fields.map(m=>m.order),[0,2,0,1,-1],'every list carries the same places');
  assert.deepEqual(r.sparse_roles,sparse);
 }
 const keys=fixture();role(keys,['K1',6,1],['K2',6,3],['A',7,0]);const read=JSON.parse(JSON.stringify(keys.read()));
 assert.deepEqual(read.keys.map(k=>[k.name,k.order]),[['K1',0],['K2',1]]);assert.deepEqual(read.sparse_roles,[6]);
});
// Run 10a, 2026-12-27: after the input went to another node, Loginom held the measures 0,0,2,3,3 and showed them in one plain order.
test('a role keeps the order on the screen when Loginom gave one number twice',()=>{
 const f=fixture();role(f,['Key',6,0],['E',7,3],['B',7,0],['C',7,2],['A',7,0],['D',7,3]);const [key,...m]=f.chains[1].getData().items,by=n=>m.find(r=>r.data.Name===n);
 f.chains[1].getData=()=>({items:[key,...['A','B','C','D','E'].map(by)]});
 const r=JSON.parse(JSON.stringify(f.read()));assert.equal(r.verified,true,r.reason);assert.deepEqual(r.sparse_roles,[7]);
 assert.deepEqual(r.measures.map(x=>[x.name,x.order]),[['A',0],['B',1],['C',2],['D',3],['E',4]]);
 assert.deepEqual(r.input_fields.map(x=>[x.name,x.order]),[['Key',0],['E',4],['B',1],['C',2],['A',0],['D',3]]);
});
test('rows on the screen that run against the numbers, or are not all there, stay a refusal',()=>{
 for(const numbers of [[0,1],[1,3]]){
  const shown=fixture();role(shown,['Key',6,0],['A',7,numbers[0]],['B',7,numbers[1]]);const items=shown.chains[1].getData().items;
  shown.chains[1].getData=()=>({items:[items[0],items[2],items[1]]});assert.equal(shown.read().reason,'grouping_order: keys 0; measures '+numbers.toReversed());
 }
 const hidden=fixture();role(hidden,['Key',6,0],['A',7,0],['B',7,1]);const items=hidden.chains[1].getData().items;
 hidden.chains[1].getData=()=>({items:items.slice(0,2)});assert.equal(hidden.read().reason,'grouping_order: keys 0; measures 0,1');
});
test('grouping refuses filtered inventories, identity drift and malformed records',()=>{
 const mutations=[f=>f.store.getCount=()=>100,f=>f.chains[1].getSource=()=>({...f.store}),f=>f.store.isLoading=()=>true,
 f=>f.store.getData=()=>({items:f.records,getSource:()=>({items:[f.records[0]]})}),f=>f.records[1].data.Name='key',f=>f.records[1].internalId='r0',
 f=>f.records[0].data.Order=-1,f=>f.records[1].data.GroupFunctions=16384,f=>f.records[1].data.DataType=0,f=>f.selected.push({}),f=>f.root.checkVisibility=()=>false];
 for(const change of mutations){const f=fixture();change(f);assert.equal(f.read().verified,false);}
});
test('grouping guards node ownership and refuses a port wizard',async()=>{let i=0;assert.equal((await readGroupingContext({evaluate:async()=>({verified:true})},{workflow_ref:{prefix:'MF;TF'}},async()=>({verified:true,surface:'wizard',node_id:++i}))).verified,false);assert.equal((await readGroupingContext({}, {},async()=>({verified:true,surface:'wizard',input_port:{}}))).reason,'grouping_node_surface');});

test('grouping reads concat options only from its owned checked factor dialog and cached stores',()=>{
 const f=fixture(),base='MF;TF;WizrdMCF;FactorEditDialog';
 const dialog=f.element(base),check=f.element(base+';grpFactors;chb-13',dialog);
 check.classList={contains:()=>true};
 const choices=[{data:{value:',',label:'Запятая (,)'}},{data:{value:'|',label:'Вертикальная черта (|)'}}];
 for(const suffix of ['cbxConcatSeparator','cbxConcatWrapper','fc;cbxConcatSort']){
  const e=f.element(base+';cntCheckboxes;fs;'+suffix,dialog);
  f.components[e.id]={el:{dom:e},valueField:'value',displayField:'label',editable:true,getValue:()=>',',
   getStore:()=>({getData:()=>({items:choices}),getCount:()=>choices.length,isLoading:()=>false})};
 }
 assert.equal(f.read().verified,true);
 assert.deepEqual(JSON.parse(JSON.stringify(f.read().factor_concat.separator.choices)),[{value:',',label:'Запятая (,)'},{value:'|',label:'Вертикальная черта (|)'}]);
 choices.push(choices[0]);assert.equal(f.read().reason,'grouping_concat_choices');
 check.classList.contains=()=>false;assert.equal(f.read().verified,true);assert.equal(f.read().factor_concat,undefined);
});

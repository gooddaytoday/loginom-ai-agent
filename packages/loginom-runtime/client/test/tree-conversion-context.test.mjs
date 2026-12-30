import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readTreeConversionBrowser} from '../lib/tree-conversion-context.mjs';

test('conversion mapping reads the owned live LinkedRecord, not stale SourceName/SourceIndex',()=>{
 const prefix='MF;TF-1',base=prefix+';WizrdMCF;DataToTreeWizard;';
 const field={data:{Name:'OrderID',Value:1,DataType:4}};
 const node=(name,container,array=false)=>({isModel:true,data:{Name:name,DisplayName:name,DataType:4,IsContainer:container,IsArray:array,Node:{},SourceName:'',SourceIndex:-1,LinkedRecord:null},childNodes:[]});
 const root=node('Root',true),items=node('items',true,true),leaf=node('RowID',false);
 root.childNodes=[items];items.parentNode=root;items.childNodes=[leaf];leaf.parentNode=items;leaf.data.LinkedRecord=field;
 const el=id=>({id,checkVisibility:()=>true,contains:()=>true,querySelectorAll:()=>[]});
 const wizard=el('wizard'),tree=el('tree'),fields=el('fields');
 const elements=new Map([[base.slice(0,-1),wizard],[base+'trpDataTree',tree],[base+'grdFields',fields]]);
 const components={tree:{el:{dom:tree},getStore:()=>({isLoading:()=>false,getRoot:()=>({childNodes:[root]})}),getSelection:()=>[]},
  fields:{el:{dom:fields},getStore:()=>({isLoading:()=>false,getRange:()=>[field]})}};
 const read=vm.runInNewContext('('+readTreeConversionBrowser.toString()+')',{
  document:{querySelectorAll:selector=>{if(selector.startsWith('[data-tid^='))return [];const tid=JSON.parse(selector.slice('[data-tid='.length,-1));return elements.has(tid)?[elements.get(tid)]:[];}},Ext:{getCmp:id=>components[id]},
 });
 const mapped=read(prefix);assert.equal(mapped.verified,true);assert.equal(mapped.nodes[2].source_field,'OrderID');
 leaf.data.LinkedRecord={data:{...field.data}};
 assert.equal(read(prefix).verified,false,'a foreign record with identical text is not a binding');
 leaf.data.LinkedRecord=null;
 assert.equal(read(prefix).nodes[2].source_field,'');
 leaf.data.LinkedRecord=field;field.data.DataType=5;
 assert.equal(read(prefix).verified,false,'linked source type must agree with the leaf');
});

// D48b: the delete question belongs to the shared MessageBox, so it is msgbox-1 after Loginom's native error box took the plain tid.
for(const [box,hidden,fault] of [['msgbox',null,null],['msgbox-1',null,null],['msgbox-1','msgbox',null],['msgbox-1',null,'text'],['msgbox-1',null,'two-visible'],['msgbox-1',null,'yes-in-other-box']])
test('D48b table-to-tree delete confirmation is bound to its own visible '+box+' box'+(hidden?' beside a hidden '+hidden:'')+(fault?': '+fault:''),()=>{
 const prefix='MF;TF-1',base=prefix+';WizrdMCF;DataToTreeWizard;';
 const record=(id,name)=>({isModel:true,internalId:id,data:{Name:name,DisplayName:name,DataType:4,IsContainer:true,IsArray:false,Node:{},SourceName:'',SourceIndex:-1,LinkedRecord:null},childNodes:[]});
 const root=record(1,'Root'),items=record(2,'items');root.childNodes=[items];items.parentNode=root;
 const el=(id,tid,text='',visible=true)=>({id,checkVisibility:()=>visible,contains:()=>true,querySelectorAll:()=>[],textContent:text,getAttribute:k=>k==='data-tid'?tid:null});
 const text='Вы действительно хотите удалить узел "items" вместе с дочерними узлами?';
 const wizard=el('wizard',base.slice(0,-1)),tree=el('tree',base+'trpDataTree'),fields=el('fields',base+'grdFields');
 const all=[wizard,tree,fields,
  el('m',box+';cnt;cnt;cmp',fault==='text'?'Удалить пакет?':text),el('y',box+';tlb;yes','Да'),
  ...(hidden?[el('hm',hidden+';cnt;cnt;cmp',text,false),el('hy',hidden+';tlb;yes','Да',false)]:[]),
  ...(fault==='two-visible'?[el('m2','msgbox;cnt;cnt;cmp',text),el('y2','msgbox;tlb;yes','Да')]:[]),
  ...(fault==='yes-in-other-box'?[]:[])];
 if(fault==='yes-in-other-box')all.splice(all.findIndex(e=>e.id==='y'),1,el('y','msgbox;tlb;yes','Да'));
 const components={tree:{el:{dom:tree},getStore:()=>({isLoading:()=>false,getRoot:()=>({childNodes:[root]})}),getSelection:()=>[items]},
  fields:{el:{dom:fields},getStore:()=>({isLoading:()=>false,getRange:()=>[]})}};
 const matches=(e,selector)=>{const m=/^\[data-tid(\^?)=("(?:[^"\\]|\\.)*")\]$/.exec(selector);if(!m)return false;const key=JSON.parse(m[2]),t=e.getAttribute('data-tid');return m[1]?t.startsWith(key):t===key;};
 const read=vm.runInNewContext('('+readTreeConversionBrowser.toString()+')',{
  document:{querySelectorAll:selector=>all.filter(e=>matches(e,selector))},Ext:{getCmp:id=>components[id]},
 });
 const result=read(prefix);assert.equal(result.verified,true,JSON.stringify(result));
 if(fault){assert.equal(result.delete_confirmation,null);return;}
 assert.equal(result.delete_confirmation.root_tid,box);assert.equal(result.delete_confirmation.yes_tid,box+';tlb;yes');
});

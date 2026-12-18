import test from 'node:test';import assert from 'node:assert/strict';
import {configureMissingValues} from '../lib/missing-values-procedure.mjs';
function fixture(){
 const fields=[{index:0,record_id:'a',name:'Amount',label:'Same',type:'real',data_kind:'Непрерывный'},{index:1,record_id:'b',name:'Note',label:'Same',type:'string',data_kind:'Дискретный'}];
 const c={verified:true,inventory_complete:true,input_fields:fields,fields:fields.map((f,i)=>({...f,used:true,method:i?'constant':'mean',method_code:i?6:3,value:'old'})),ordered:false,max_nulls_percent:50,editor:null,
  options:{pedOrderedSample:{value:false,switch_pressed:false},pedMaxNullsPercent:{value:50,switch_pressed:false},pedUseQuality:{value:false,switch_pressed:false},'RandSeedEdit;edtRandSeed':{value:'1',switch_pressed:false}}};
 const actions=[],flags={},snapshot=()=>({wizard:{stage:'missing_values',root_tid:'root'},node_missing_values:structuredClone(c),ui:{dialogs:[],elements:c.fields.flatMap(f=>['usage','method'].map(part=>({ref:f.name+':'+part,missing_values_field:{field_key:f.name,part,record_id:f.record_id},allowed_actions:['click','press']})))}});
 const channel={observe:async()=>snapshot(),perform:async spec=>{if(flags.ownerChanged)throw Error('owner changed');const action=spec.resolve(snapshot());actions.push(action);if(!flags.dropGesture&&action.ref.endsWith(':usage')){const f=c.fields.find(f=>action.ref===f.name+':usage');f.used=!f.used;}if(flags.sideEffect)c.input_fields[0].type='integer';}};
 return {c,flags,actions,run:p=>configureMissingValues(channel,p)};
}
test('preserve saved supported methods without rewriting or computing means',async()=>{const f=fixture(),r=await f.run({});assert.deepEqual(f.actions,[]);assert.equal(r.configuration.max_nulls_percent,50);assert.equal(r.configuration.fields[0].method,'mean');});
test('full requested processing set explicitly disables omitted fields',async()=>{const f=fixture(),r=await f.run({ordered:false,max_nulls_percent:50,fields:[{field:{kind:'input_field',name:'Amount'},method:'mean'}]});assert.equal(r.configuration.fields[1].used,false);assert.deepEqual(f.actions,[{verb:'click',ref:'Note:usage'}]);});
test('unsupported saved methods, variables and incompatible types are rejected before gestures',async()=>{
 for(const mutate of [f=>f.c.fields[0].method='cubic',f=>f.c.options.pedMaxNullsPercent.switch_pressed=true,f=>f.c.options.pedUseQuality.value=true,f=>f.c.ordered=true,f=>f.c.input_fields[0].data_kind='Дискретный']){const f=fixture();mutate(f);await assert.rejects(f.run({}));assert.deepEqual(f.actions,[]);}
});
test('dropped membership edits and unrelated schema mutations cannot produce verified configuration',async()=>{
 for(const flag of ['dropGesture','sideEffect','ownerChanged']){const f=fixture();f.flags[flag]=true;await assert.rejects(f.run({ordered:false,max_nulls_percent:50,fields:[{field:{kind:'input_field',name:'Amount'},method:'mean'}]}));}
});
for(const box of ['msgbox','msgbox-1'])
test('constant dialog uses retained field context after cell editing ends and rejects owner changes'+(box==='msgbox'?'':' [numbered '+box+', D48b]'),async()=>{
 for(const foreign of [false,true]){
  const f=fixture(),base='root;DataRecoveryWizard;',editorBase=base+'grdColumnsSettings;tbl;celleditor;cbx';let dialog=false;
  const owner={field_name:'Note',record_id:'b',property:'method'},actions=[];
  const snapshot=()=>({wizard:{stage:'missing_values',root_tid:'root'},node_missing_values:structuredClone(f.c),ui:{dialogs:dialog?[{ref:'dialog',title:'Редактирование значения замены для пропусков'}]:[],elements:[
   ...f.c.fields.flatMap(field=>['usage','method','constant'].map(part=>({ref:field.name+':'+part,missing_values_field:{field_key:field.name,part},allowed_actions:['click','press']}))),
   {tid:editorBase+';boundlist;Заменять_заданным_значением',ref:'option',allowed_actions:['click']},
   {ref:'input',signature:{dialog_ref:'dialog'},identity:{anchor_tid:box+';cnt;cnt;txt'},allowed_actions:['fill']},
   {tid:box+';tlb;ok',ref:'okay',allowed_actions:['click']} ]}});
  const channel={observe:async()=>snapshot(),perform:async spec=>{
   const a=spec.resolve(snapshot());actions.push(a);
   if(a.ref==='Note:method'){f.c.editor=owner;f.c.method_context=owner;}
   if(a.ref==='Note:constant'){dialog=true;f.c.editor=null;if(foreign)f.c.method_context={...owner,record_id:'foreign'};}
   if(a.ref==='input')f.c.fields[1].value=a.text;
   if(a.ref==='okay')dialog=false;
  }};
  const request={ordered:false,max_nulls_percent:50,fields:[{field:{kind:'input_field',name:'Amount'},method:'mean'},{field:{kind:'input_field',name:'Note'},method:'constant',value:''}]};
  if(foreign){await assert.rejects(configureMissingValues(channel,request),/owner differs/);assert.ok(!actions.some(a=>a.verb==='fill'));}
  else {const result=await configureMissingValues(channel,request);assert.equal(result.configuration.fields[1].value,'');assert.ok(!actions.some(a=>a.verb==='press'));}
 }
});

test('new mean selection is committed before trusting the cached record',async()=>{
 const f=fixture(),base='root;DataRecoveryWizard;grdColumnsSettings;tbl;celleditor;cbx';
 f.c.fields[0].method=null;f.c.fields[0].method_code=4;let selected=false,committed=false,actions=[];
 const snapshot=()=>({wizard:{stage:'missing_values',root_tid:'root'},node_missing_values:structuredClone(f.c),ui:{dialogs:[],elements:[
  ...f.c.fields.flatMap(field=>['usage','method'].map(part=>({ref:field.name+':'+part,missing_values_field:{field_key:field.name,part},allowed_actions:['click']}))),
  {ref:'mean',tid:base+';boundlist;Заменять_средним',allowed_actions:['click']},
  {ref:'editor',identity:{anchor_tid:base},allowed_actions:['press']}
 ]}});
 const channel={observe:async spec=>{if(committed){f.c.fields[0].method='mean';f.c.fields[0].method_code=3;f.c.editor=null;}const s=snapshot();assert.equal(spec.ready(s),true);return s;},perform:async spec=>{
  const a=spec.resolve(snapshot());actions.push(a);
  if(a.ref==='Amount:method')f.c.editor={field_name:'Amount',record_id:'a',property:'method'};
  if(a.ref==='mean')selected=true; // Loginom keeps the old record until blur.
  if(a.ref==='editor'){assert.equal(selected,true);assert.equal(a.key,'Enter');committed=true;}
  if(a.ref==='Note:usage')f.c.fields[1].used=false;
 }};
 const result=await configureMissingValues(channel,{ordered:false,max_nulls_percent:50,fields:[{field:{kind:'input_field',name:'Amount'},method:'mean'}]});
 assert.equal(result.configuration.fields[0].method,'mean');assert.equal(committed,true);assert.equal(actions.filter(a=>a.verb==='press').length,1);
});

test('zero uses the native method option and commits before trusting the record',async()=>{
 const f=fixture(),base='root;DataRecoveryWizard;grdColumnsSettings;tbl;celleditor;cbx';
 let selected=false,committed=false;const actions=[];
 const snapshot=()=>({wizard:{stage:'missing_values',root_tid:'root'},node_missing_values:structuredClone(f.c),ui:{dialogs:[],elements:[
  ...f.c.fields.flatMap(field=>['usage','method'].map(part=>({ref:field.name+':'+part,missing_values_field:{field_key:field.name,part},allowed_actions:['click']}))),
  {ref:'zero',tid:base+';boundlist;Заменять_на_0',allowed_actions:['click']},
  {ref:'editor',identity:{anchor_tid:base},allowed_actions:['press']}
 ]}});
 const channel={observe:async spec=>{if(committed){f.c.fields[0].method='zero';f.c.editor=null;}const s=snapshot();assert.equal(spec.ready(s),true);return s;},perform:async spec=>{
  const a=spec.resolve(snapshot());actions.push(a);
  if(a.ref==='Amount:method')f.c.editor={field_name:'Amount',record_id:'a',property:'method'};
  if(a.ref==='zero')selected=true;
  if(a.ref==='editor'){assert.equal(selected,true);assert.equal(a.key,'Enter');committed=true;}
  if(a.ref==='Note:usage')f.c.fields[1].used=false;
 }};
 const result=await configureMissingValues(channel,{ordered:false,max_nulls_percent:50,fields:[{field:{kind:'input_field',name:'Amount'},method:'zero'}]});
 assert.equal(result.configuration.fields[0].method,'zero');assert.equal(committed,true);
 assert.deepEqual(actions.filter(a=>a.ref==='zero'),[{verb:'click',ref:'zero'}]);
 assert.equal(actions.some(a=>a.verb==='fill'),false);
});

test('v0.4.0 methods use their native options; ordering is set first in both directions',async()=>{
 const cases=[['median','Заменять_медианой',4,false,'Amount'],['most_probable','Заменять_наиболее_вероятным',5,false,'Note'],['delete','Удалять_записи',2,false,'Amount'],['previous','Заменять_предыдущим_значением',12,true,'Amount'],['random','Заменять_случайными_значениями',7,false,'Amount'],['linear','Линейная_интерполяция',8,true,'Amount']];
 for(const [method,label,code,ordered,name] of cases){
  const f=fixture(),base='root;DataRecoveryWizard;grdColumnsSettings;tbl;celleditor;cbx',actions=[];let selected=false,committed=false;
  // The saved node starts in the opposite ordering; Loginom flips it before the methods are touched.
  f.c.ordered=!ordered;f.c.options.pedOrderedSample.value=!ordered;
  const field=f.c.fields.find(x=>x.name===name),other=f.c.fields.find(x=>x.name!==name);
  const snapshot=()=>({wizard:{stage:'missing_values',root_tid:'root'},node_missing_values:structuredClone(f.c),ui:{dialogs:[],elements:[
   ...f.c.fields.flatMap(x=>['usage','method'].map(part=>({ref:x.name+':'+part,missing_values_field:{field_key:x.name,part,record_id:x.record_id},allowed_actions:['click']}))),
   {ref:'ordered',tid:'root;DataRecoveryWizard;pedOrderedSample;ValueControl;DisplayEl',allowed_actions:['set_checked']},
   {ref:'option',tid:base+';boundlist;'+label,allowed_actions:['click']},
   {ref:'editor',identity:{anchor_tid:base},allowed_actions:['press']}]}});
  const channel={observe:async spec=>{if(committed){field.method=method;field.method_code=code;f.c.editor=null;}const s=snapshot();assert.equal(spec.ready(s),true);return s;},perform:async spec=>{
   const a=spec.resolve(snapshot());actions.push(a);
   if(a.ref==='ordered'){assert.equal(actions.length,1);assert.equal(a.checked,ordered);f.c.ordered=ordered;f.c.options.pedOrderedSample.value=ordered;}
   if(a.ref===name+':method')f.c.editor={field_name:name,record_id:field.record_id,property:'method'};
   if(a.ref==='option')selected=true;
   if(a.ref==='editor'){assert.equal(selected,true);assert.equal(a.key,'Enter');committed=true;}
   if(a.ref===other.name+':usage')other.used=false;
  }};
  Object.assign(field,{method:'zero',method_code:11});
  if(['median','delete','previous','random','linear'].includes(method))Object.assign(field,{type:'real',data_kind:'Непрерывный'});
  const input=f.c.input_fields.find(x=>x.name===name);Object.assign(input,{type:field.type,data_kind:field.data_kind});
  if(method==='most_probable'){field.value='';}
  const result=await configureMissingValues(channel,{ordered,max_nulls_percent:50,fields:[{field:{kind:'input_field',name},method}]});
  assert.equal(result.configuration.ordered,ordered);assert.equal(result.configuration.fields.find(x=>x.name===name).method,method);
  assert.equal(actions[0].ref,'ordered');assert.equal(actions.filter(a=>a.ref==='option').length,1);assert.equal(actions.some(a=>a.verb==='fill'),false);
 }
});

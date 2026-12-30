import test from 'node:test';
import assert from 'node:assert/strict';
import {configureJoinOutput} from '../lib/join-mappings.mjs';
import {configureUnionOutput} from '../lib/union-mappings.mjs';
import {configureColUnionOutput} from '../lib/col-union-mappings.mjs';

const field=(name,type='string')=>({name,label:name,type});
const nodes={
 join:{configure:configureJoinOutput,outputs:['Id','Amount','Region'],
  configuration:{input_fields:[[field('Id'),field('Amount')],[field('Code'),field('Region')]],keys:[{left:'Id',right:'Code'}],mode:'inner',include_joined_keys:false}},
 union:{configure:configureUnionOutput,outputs:['Id','Amount','Region'],
  configuration:{input_fields:[[field('Id'),field('Amount')],[field('Region')]],mappings:[{port:1,pairs:[],unmatched:['Region']}],prefixes:{enabled:false}}},
 col_union:{configure:configureColUnionOutput,outputs:['Id','Amount','Region'],
  configuration:{input_fields:[[field('Id'),field('Amount')],[field('Region')]]}},
};

// The native output mapping page: field editor, autosync toggle and complete definitions.
function outputChannel(names){
 const source_fields=names.map((name,index)=>({...field(name),record_id:'s'+index,field_id:String(index),index,required:false}));
 const native={verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'DerivedDataSourceOutputSocketWizard',autosync:true,
  node_context:{node_id:'node'},source_fields,target_fields:source_fields.map((source,index)=>({...source,record_id:'t'+index,group_index:index,source,exclusion_source:null,excluded:false,inherited:false,data_kind:'Дискретный'}))};
 const actions=[];let selected=null,editor=null,draft=null;
 const state=()=>({node_mapping:structuredClone(native),wizard:{status:'observed',stage:'output_mapping',root_ref:'root',root_tid:'W',
  column_parameters:editor?{status:'observed',root_ref:'editor',selected_column:editor,fields:Object.fromEntries(['name','label'].map(k=>[k,{value:draft[k],input_ref:k}]))}:undefined,
  output_columns:{auto_sync:{status:'observed',value:native.autosync,ref:'auto'},
   page:{status:'complete_definition_page',schema_id:'schema-'+native.autosync,offset:0,limit:8,total_columns:names.length,returned:names.length,next_offset:null},
   fields:native.target_fields.map(f=>({...f,status:'observed',name_ref:f.record_id,selected:selected===f.record_id}))}},
  ui:{elements:[...native.target_fields.map(f=>({ref:f.record_id,allowed_actions:['click','double_click']})),
   ...['name','label'].map(k=>({ref:k,wizard_field:{scope:'output_column',name:k},allowed_actions:['set_wizard_field']})),
   {ref:'apply',column_close:{scope:'output'},allowed_actions:['apply_output_column']},
   {ref:'auto',tid:'W;DerivedDataSourceOutputSocketWizard;btnAutoSyncThroughColumns',allowed_actions:['click']}]}});
 const channel={async observe(o){channel.beforeObserve?.(o,native);const s=state();assert.ok(o.ready(s),o.condition);return s;},async perform(o){
  const s=state();assert.ok(o.ready(s),o.condition);const a=o.resolve(s);actions.push(a);
  if(a.ref==='auto')native.autosync=!native.autosync;
  else if(a.verb==='double_click'){editor=structuredClone(native.target_fields.find(f=>f.record_id===a.ref));draft={name:editor.name,label:editor.label};}
  else if(a.verb==='set_wizard_fields')a.fields.forEach(f=>{draft[f.ref]=f.text;});
  else if(a.verb==='set_wizard_field')draft[a.ref]=a.text;
  else if(a.ref==='apply'){Object.assign(native.target_fields.find(f=>f.record_id===editor.record_id),draft);editor=null;}
  else selected=a.ref;
 }};
 return {channel,native,actions};
}
const changes=[{source:{kind:'configured_field',name:'Amount'},name:'Total',label:'Итог'}];

for(const [type,{configure,outputs,configuration}] of Object.entries(nodes)){
 test(type+' output applies a rename requested as changes and keeps the other fields',async()=>{
  const f=outputChannel(outputs);
  const result=await configure(f.channel,configuration,{},{direction:'output',port:0,changes});
  assert.equal(result.verified,true);assert.equal(result.effect_possible,true);
  assert.deepEqual(f.native.target_fields.map(t=>[t.name,t.label]),[['Id','Id'],['Total','Итог'],['Region','Region']]);
 });
 test(type+' output refuses success when the requested name is not on the node at the end',async()=>{
  const f=outputChannel(outputs);
  f.channel.beforeObserve=(o,native)=>{if(o.condition.endsWith('mapping readback'))Object.assign(native.target_fields[1],{name:'Amount',label:'Amount'});};
  await assert.rejects(configure(f.channel,configuration,{},{direction:'output',port:0,changes}),/Requested output field was not applied: Amount/);
 });
}

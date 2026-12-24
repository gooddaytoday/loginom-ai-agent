import test from 'node:test';
import assert from 'node:assert/strict';
import {validateDateTimeParameters,resolveDateTimeParameters,validateDateTimeInputParameters,DATE_TIME_OPERATIONS} from '../lib/date-time-parameters.mjs';
import {resolveDateTimeOutput} from '../lib/date-time-output.mjs';
const request={target:{kind:'new'},mappings:[]};
const parameters={fields:[{field:{kind:'input_field',name:'A'},transformations:[{operation:'month_start',name:'Month',label:'Месяц'}]}]};
test('calendar contract rejects wrong type, missing exact field and output collisions before target',()=>{
 validateDateTimeParameters(parameters,'calendar',request);
 for(const inputs of [[{name:'A',type:'string'}],[{name:'B',type:'datetime'}],[{name:'A',type:'datetime'},{name:'Month',type:'integer'}]])assert.throws(()=>resolveDateTimeParameters(parameters,inputs));
 assert.equal(resolveDateTimeParameters(parameters,[{name:'A',label:'Дата',type:'datetime'}])[0].input.name,'A');
});
test('existing empty parameters preserve; explicit empty field list clears only that field',()=>{
 validateDateTimeParameters({},'calendar',{...request,target:{kind:'existing'}});
 assert.throws(()=>validateDateTimeParameters({},'calendar',request));
 validateDateTimeParameters({fields:[{field:{kind:'input_field',name:'A'},transformations:[]}]},'calendar',{...request,target:{kind:'existing'}});
 assert.throws(()=>validateDateTimeParameters({fields:[{field:{kind:'input_field',name:'A'},transformations:[]}]},'calendar',request));
 assert.throws(()=>validateDateTimeParameters({},'calendar',{target:{kind:'existing'},mappings:[{direction:'input',fields:[{source:{kind:'configured_field',name:'A'},excluded:true}]}]}));
});
test('minute and second validate through the production contract and resolve by input origin',()=>{
 const p={fields:['A','B'].map(name=>({field:{kind:'input_field',name},transformations:['minute','second'].map(operation=>({operation,name:name+'_'+operation,label:operation}))}))};
 validateDateTimeParameters(p,'calendar',request);
 const sources=['B','A'].flatMap((name,i)=>[
  field(name+'-s',name+'_SEC_'+(i+3),'Дата (Секунды)','integer',true),
  field(name+'-m',name+'_MIN_'+(i+7),'Дата (Минуты)','integer',true)]);
 const native={verified:true,inventory_complete:true,source_identity_verified:true,source_fields:sources,target_fields:sources.map(source=>({source,name:source.name,label:source.label,excluded:false}))};
 const result=resolveDateTimeOutput({input_fields:['A','B'].map(name=>({name,label:'Дата',type:'datetime'}))},p,native);
 assert.deepEqual(result.map(r=>r.name),['B_second','B_minute','A_second','A_minute']);
});
test('explicit autosync remains valid with a requested date output layout',()=>{
 const mappings=[{direction:'output',port:0,autosync:true,fields:[{source:{kind:'configured_field',name:'A'}}]}];
 validateDateTimeParameters({},'calendar',{target:{kind:'existing'},mappings});
 mappings[0].autosync=false;validateDateTimeParameters({},'calendar',{target:{kind:'existing'},mappings});
 delete mappings[0].autosync;validateDateTimeParameters({},'calendar',{target:{kind:'existing'},mappings});
});
test('effective input mapping is validated before its Done, preserving retained field names',()=>{
 const native={target_fields:[{name:'A',type:'datetime'}]};
 validateDateTimeInputParameters(parameters,{fields:null},native);
 assert.throws(()=>validateDateTimeInputParameters(parameters,{fields:[{name:'A',type:'string'}]},native));
 assert.throws(()=>validateDateTimeInputParameters(parameters,{fields:[{name:'Renamed',type:'datetime'}]},native));
});
test('unsupported ISO end/string operations and repeated assignments are refused',()=>{
 for(const operation of ['iso_week_end','custom','to_string','string_week'])assert.throws(()=>validateDateTimeParameters({fields:[{...parameters.fields[0],transformations:[{operation,name:'Out',label:'Out'}]}]},'calendar',request));
 const p=structuredClone(parameters);p.fields[0].transformations.push({...p.fields[0].transformations[0],name:'Other'});assert.throws(()=>validateDateTimeParameters(p,'calendar',request));
 assert.equal(Object.keys(DATE_TIME_OPERATIONS).length,25);
});
test('ordinary week, day of year and milliseconds resolve native integer sources beside ISO week',()=>{
 const operations=[['week','WY','Неделя'],['day_of_year','DY','День года'],['millisecond','MSEC','Миллисекунды'],['iso_week','WY','Неделя, ISO8601']];
 const p={fields:[{field:{kind:'input_field',name:'A'},transformations:operations.map(([operation])=>({operation,name:operation,label:operation}))}]};
 validateDateTimeParameters(p,'calendar',request);
 const sources=operations.map(([,suffix,label],i)=>field(String(i),'A_'+suffix+'_'+(i+1),'Дата ('+label+')','integer',true)).reverse();
 const native={verified:true,inventory_complete:true,source_identity_verified:true,source_fields:sources,target_fields:sources.map(source=>({source,name:source.name,label:source.label,excluded:false}))};
 assert.deepEqual(resolveDateTimeOutput({input_fields:[{name:'A',label:'Дата',type:'datetime'}]},p,native).map(r=>r.name),operations.map(([operation])=>operation).reverse());
 const wrong=structuredClone(native);wrong.source_fields.find(s=>s.name==='A_MSEC_3').type='real';
 assert.throws(()=>resolveDateTimeOutput({input_fields:[{name:'A',label:'Дата',type:'datetime'}]},p,wrong),/ambiguous generated source/);
});
test('four ISO-week operations validate and resolve distinct generated sources beside calendar year',()=>{
 const operations=[['year','A_Y_1','Дата (Год)','integer'],['iso_year','A_Y_2','Дата (Год, ISO8601)','integer'],['iso_week','A_WY_7','Дата (Неделя, ISO8601)','integer'],['iso_week_start','A_YW_3','Дата (Год + Неделя, Первый день, ISO8601)','datetime'],['day_of_week','A_DW_1','Дата (День недели)','integer']];
 const p={fields:[{field:{kind:'input_field',name:'A'},transformations:operations.map(([operation])=>({operation,name:operation,label:operation}))}]};
 validateDateTimeParameters(p,'calendar',request);
 const sources=operations.map(([,name,label,type],i)=>field(String(i),name,label,type,true)).reverse();
 const native={verified:true,inventory_complete:true,source_identity_verified:true,source_fields:sources,target_fields:sources.map(source=>({source,name:source.name,label:source.label,excluded:false}))};
 const result=resolveDateTimeOutput({input_fields:[{name:'A',label:'Дата',type:'datetime'}]},p,native);
 assert.deepEqual(result.map(r=>r.name),operations.map(([operation])=>operation).reverse());
});
const field=(record_id,name,label,type,required)=>({record_id,name,label,type,required});
test('output origin uses exact input prefix/type/boundary with equal labels, never output order',()=>{
 const sources=[field('1','B_YM_1','Дата (Год + Месяц, Первый день)','datetime',true),field('2','A_YM_8','Дата (Год + Месяц, Первый день)','datetime',true)];
 const native={verified:true,inventory_complete:true,source_identity_verified:true,source_fields:sources,target_fields:sources.map(source=>({source,name:source.name,label:source.label,excluded:false}))};
 const result=resolveDateTimeOutput({input_fields:[{name:'A',label:'Дата',type:'datetime'},{name:'B',label:'Дата',type:'datetime'}]},parameters,native);
 assert.deepEqual(result.map(r=>r.name),['B_YM_1','Month']);
 const ambiguous=structuredClone(native);ambiguous.source_fields[0].name='A_YM_9';ambiguous.target_fields[0].source=ambiguous.source_fields[0];
 assert.throws(()=>resolveDateTimeOutput({input_fields:[{name:'A',label:'Дата'}]},parameters,ambiguous));
});

test('output mapping preserves exact origin while reordering and excluding only passthrough fields',()=>{
 const sources=[field('1','A_YM_1','Дата (Год + Месяц, Первый день)','datetime',true),field('2','A','Дата','datetime',false)];
 const native={verified:true,inventory_complete:true,source_identity_verified:true,source_fields:sources,target_fields:sources.map(source=>({source,name:source.name,label:source.label,excluded:false}))};
 const configuration={input_fields:[{name:'A',label:'Дата',type:'datetime'}]};
 const mapping={fields:[{source:{kind:'configured_field',name:'A'},excluded:true},{source:{kind:'configured_field',name:'Month'},name:'Start',label:'Начало'}]};
 const result=resolveDateTimeOutput(configuration,parameters,native,mapping);
 assert.deepEqual(result.map(r=>[r.name,r.source.name,r.excluded]),[['A','A',true],['Start','A_YM_1',false]]);
 for(const override of [{name:'Other'},{label:'Other'}])assert.throws(()=>resolveDateTimeOutput(configuration,parameters,native,{fields:[{...mapping.fields[0],...override},mapping.fields[1]]}),/excluded source cannot be renamed/);
 const invalid=structuredClone(mapping);invalid.fields[1].excluded=true;
 assert.throws(()=>resolveDateTimeOutput(configuration,parameters,native,invalid));
 assert.throws(()=>resolveDateTimeOutput(configuration,parameters,native,{fields:mapping.fields.slice(1)}));
 invalid.fields[1].excluded=false;invalid.fields[1].name='a';
 assert.throws(()=>resolveDateTimeOutput(configuration,parameters,native,invalid));
});

// Loginom shows an excluded record with the source name as both name and label, whatever the source caption is.
const excludedNative=form=>{
 const sources=[['0','Keep','Оставить','integer'],['1','Amount','Сумма','real']].map(([id,name,label,type])=>({record_id:'s'+id,field_id:id,name,label,type,required:false}));
 const target=(source,index,excluded)=>({record_id:'t'+index,field_id:'f'+index,index,group_index:0,name:source.name,label:excluded?source.name:source.label,
  type:source.type,data_kind:excluded?'Неопределенное':'Непрерывный',required:false,excluded,inherited:false,source:excluded?null:source,exclusion_source:excluded?source:null});
 return {verified:true,inventory_complete:true,source_identity_verified:true,autosync:false,mapping_wizard:form,
  source_fields:sources,target_fields:[target(sources[0],0,false),target(sources[1],1,true)]};
};
for(const form of ['DerivedDataSourceOutputSocketWizard','DerivedDataSourceMappingEngineOutputPortWizard'])
test('an existing date node with an excluded column accepts a patch: '+form,async()=>{
 const {configureDateTimeOutput}=await import('../lib/date-time-output.mjs');
 const state={wizard:{status:'observed',stage:'output_mapping',root_tid:'w',root_ref:'root'},node_mapping:excludedNative(form),ui:{elements:[]}};
 const channel={observe:async({ready})=>{assert.ok(ready(state));return structuredClone(state);},perform:async()=>assert.fail('Nothing changes, no gesture expected')};
 const result=await configureDateTimeOutput(channel,{input_fields:[]},{fields:[{field:{kind:'input_field',name:'Keep'},transformations:[]}]});
 assert.equal(result.verified,true);assert.deepEqual(result.native_mapping.target_fields,excludedNative(form).target_fields);
});
test('an excluded column is addressed by its source name, the caption Loginom shows for it',()=>{
 const native=excludedNative('DerivedDataSourceOutputSocketWizard'),source={kind:'configured_field',name:'Amount'};
 for(const change of [{source,excluded:true},{source,excluded:true,name:'Amount',label:'Amount'}]){
  const amount=resolveDateTimeOutput({input_fields:[]},{},native,{direction:'output',port:0,changes:[change]})[1];
  assert.deepEqual([amount.name,amount.label,amount.excluded],['Amount','Amount',true]);
 }
 assert.throws(()=>resolveDateTimeOutput({input_fields:[]},{},native,{direction:'output',port:0,changes:[{source,excluded:true,label:'Сумма'}]}),/excluded source cannot be renamed/);
 const renamed=excludedNative('DerivedDataSourceOutputSocketWizard');Object.assign(renamed.target_fields[1],{excluded:false,source:renamed.source_fields[1],exclusion_source:null,name:'Total',label:'Итого'});
 const dropped=resolveDateTimeOutput({input_fields:[]},{},renamed,{direction:'output',port:0,changes:[{source:{kind:'configured_field',name:'Total'},excluded:true}]})[1];
 assert.deepEqual([dropped.name,dropped.label,dropped.excluded],['Amount','Amount',true]);
});

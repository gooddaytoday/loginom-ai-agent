import {validateBooleanBinding} from './variable-binding-parameters.mjs';
const requireValue=(ok,message)=>{if(!ok)throw Error(message);};
export const GROUPING_FUNCTIONS=Object.freeze({sum:{bit:1,suffix:'Sum',label:'Сумма'},count:{bit:2,suffix:'Count',label:'Количество'},min:{bit:4,suffix:'Min',label:'Минимум'},max:{bit:8,suffix:'Max',label:'Максимум'},avg:{bit:16,suffix:'Avg',label:'Среднее'},median:{bit:32,suffix:'Median',label:'Медиана'},mode:{bit:64,suffix:'Mode',label:'Мода'},stddev:{bit:128,suffix:'Std',label:'Стандартное откл.'},unique_count:{bit:256,suffix:'Uniq',label:'Кол-во уникальных'},null_count:{bit:512,suffix:'Null',label:'Кол-во пропусков'},first:{bit:1024,suffix:'First',label:'Первый'},last:{bit:2048,suffix:'Last',label:'Последний'},only:{bit:4096,suffix:'Only',label:'Единственный'},concat:{bit:8192,suffix:'Concat',label:'Список'}});
const supportedMask=Object.values(GROUPING_FUNCTIONS).reduce((mask,f)=>mask|f.bit,0);
// Input types observed for the functions that are not available on every field.
const inputTypes={sum:['integer','real'],avg:['integer','real'],unique_count:['integer','string','real','boolean','datetime','variant'],median:['integer','real'],mode:['integer','string','real','boolean','datetime','variant'],stddev:['integer','real'],null_count:['integer','string','real','boolean','datetime','variant'],first:['integer','string','real','boolean','datetime','variant'],last:['integer','string','real','boolean','datetime','variant'],only:['integer','string','real','boolean','datetime','variant'],concat:['integer','string']};
const typeFits=(fn,type)=>!inputTypes[fn]||inputTypes[fn].includes(type);
export const supportedGroupingMeasure=f=>Number.isSafeInteger(f.functions)&&f.functions>0&&f.functions<=supportedMask&&(f.functions&~supportedMask)===0
 &&Object.keys(inputTypes).every(fn=>!(f.functions&GROUPING_FUNCTIONS[fn].bit)||typeFits(fn,f.type));
const name=v=>typeof v==='string'&&/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(v);
const field=v=>v&&Object.keys(v).sort().join(',')==='kind,name'&&v.kind==='input_field'&&name(v.name);
export function validateGroupingParameters(p,mode,r) {
 requireValue(mode==='aggregate','Grouping supports aggregate mode');
 validateBooleanBinding(p,r);
 requireValue(p&&Object.keys(p).every(k=>['group_by','measures','cache_groups','sort_result'].includes(k)),'Invalid grouping parameters');
 for(const k of ['cache_groups','sort_result'])requireValue(p[k]===undefined||typeof p[k]==='boolean','Grouping '+k+' requires a literal boolean');
 const preserved=p.group_by===undefined&&p.measures===undefined;
 requireValue(!preserved||r.target.kind==='existing','New grouping requires complete keys and measures');
 if(!preserved){
  requireValue(Array.isArray(p.group_by)&&p.group_by.length>0&&p.group_by.length<=128&&p.group_by.every(field),'Ordered nonempty grouping keys required');
  requireValue(new Set(p.group_by.map(f=>f.name.toLowerCase())).size===p.group_by.length,'Duplicate grouping key');
  requireValue(Array.isArray(p.measures)&&p.measures.length<=256,'Grouping measures array required; use [] for unique key combinations');
  const pairs=new Set(),names=new Set(p.group_by.map(f=>f.name.toLowerCase()));
  for(const m of p.measures){
   requireValue(m&&Object.keys(m).sort().join(',')===(m.function==='concat'?'concat,field,function,label,name':'field,function,label,name')&&field(m.field)&&Object.hasOwn(GROUPING_FUNCTIONS,m.function),'Invalid grouping measure');
   if(m.function==='concat'){
    const c=m.concat;
    requireValue(c&&Object.keys(c).sort().join(',')==='order,separator,unique,wrapper'
     &&typeof c.separator==='string'&&c.separator.length>=1&&c.separator.length<=16&&!/[\x00-\x1f]/.test(c.separator)
     &&['', '"', "'"].includes(c.wrapper)&&typeof c.unique==='boolean'&&['none','ASC','DESC'].includes(c.order),'Complete concat separator/wrapper/unique/order required');
   }
   requireValue(name(m.name)&&!names.has(m.name.toLowerCase()),'Invalid or duplicate grouping output name');names.add(m.name.toLowerCase());
   requireValue(typeof m.label==='string'&&m.label.length>0&&m.label.length<=120&&!/[\x00-\x1f]/.test(m.label),'Invalid grouping output label');
   const key=m.field.name.toLowerCase()+':'+m.function;requireValue(!pairs.has(key),'Duplicate field/function pair');pairs.add(key);
   requireValue(!p.group_by.some(g=>g.name.toLowerCase()===m.field.name.toLowerCase()),'A field cannot be both a key and a measure. For a count of all rows, use count on another non-key field: native Loginom Count includes NULL values. If the same source field is required, first add a copy in transform.calculator (new field name, formula containing only the original field name, same type), keep the original as the key, and aggregate the copy. If one execution is requested, configure with finish:"done" and execute only the final chain; do not execute the import separately.');
  }
 }
 requireValue(preserved||r.inputs.length===1,'Complete grouping configuration requires one explicit input');
 requireValue(r.inputs.length<=1&&r.inputs.every(i=>i.input===0),'Grouping accepts one input');
 requireValue(r.read.ports.every(i=>i===0),'Grouping has one output');
 const tableMappings=r.mappings.filter(m=>m.kind===undefined);
 requireValue(tableMappings.length<=2&&tableMappings.every(m=>m.port===0),'Grouping has one input/output mapping');
 for(const mapping of tableMappings){
  if(mapping.fields||mapping.changes){
   const sourceNames=new Set(),outputNames=new Set();
   for(const item of mapping.fields??mapping.changes){
    requireValue(item.source?.kind==='configured_field'&&name(item.source.name)&&!sourceNames.has(item.source.name.toLowerCase()),'Unique configured mapping fields required');sourceNames.add(item.source.name.toLowerCase());
    const output=item.name??item.source.name;requireValue(name(output)&&!outputNames.has(output.toLowerCase()),'Duplicate mapping output name');outputNames.add(output.toLowerCase());
    requireValue(item.excluded!==true||mapping.direction==='output'&&(preserved||p.group_by.some(f=>f.name===item.source.name)),'Only grouping output keys can be excluded');
   }
   if(mapping.direction==='output'&&!preserved&&mapping.fields){
    const outputs=[...p.group_by.map(f=>f.name),...p.measures.map(m=>m.name)];
    requireValue(mapping.fields.length===outputs.length&&mapping.fields.every(f=>outputs.includes(f.source.name)),'Grouping output mapping must cover the exact requested fields');
   }
  }
 }
 requireValue(r.finish!=='close'||r.mappings.every(m=>m.direction!=='input'),'Close cannot commit separate input mappings');
 return p;
}
const fieldList=fields=>fields.slice(0,60).map(f=>f.name).join(', ')+(fields.length>60?' and '+(fields.length-60)+' more':'');
// Fields that the saved settings use are gone from the input. New settings do without them; kept ones cannot run.
export function groupingLostInput(request,gone,fields){
 return request.parameters.group_by!==undefined?null:'The settings of this Grouping were not changed: its input no longer has '+gone.map(name=>'«'+name+'»').join(', ')+', which they use, so they were not run. '
  +'Send the full parameters.group_by and parameters.measures over the present fields, with the same inputs and a NEW operation_id. Fields of the input now: '+fieldList(fields);
}
export function resolveGroupingParameters(p,fields) {
 requireValue(Array.isArray(fields)&&fields.length<=1000&&new Set(fields.map(f=>f.name)).size===fields.length,'Complete unique input schema required');
 const missing=[...new Set([...p.group_by,...p.measures.map(m=>m.field)].map(f=>f.name).filter(name=>!fields.some(f=>f.name===name)))];
 requireValue(!missing.length,'Grouping input field is missing: '+missing.join(', ')+'. Send group_by and measures over the present fields. Fields of the input now: '+fieldList(fields));
 const get=f=>fields.find(x=>x.name===f.name);
 const keys=p.group_by.map(get),measures=p.measures.map(m=>{
  const input=get(m.field);
  requireValue(typeFits(m.function,input.type),'Grouping function is incompatible with input type: '+m.field.name+'/'+m.function);
  return {...m,input};
 });
 const fieldOrder=[...new Set(measures.map(m=>m.input.name))];
 return {keys,measures,field_order:fieldOrder,functions:fieldOrder.map(n=>({name:n,mask:measures.filter(m=>m.input.name===n).reduce((mask,m)=>mask|GROUPING_FUNCTIONS[m.function].bit,0)}))};
}

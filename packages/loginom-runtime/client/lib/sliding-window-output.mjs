import {configureSortingOutput} from './sorting-output.mjs';
import {openDerivedOutput} from './derived-output-page.mjs';
const need=(v,m)=>{if(!v)throw Error('Sliding window output: '+m);};
export function slidingWindowOutputOrigins(configuration,sources){
 const fields=configuration.fields;
 need(sources.length===fields.reduce((n,f)=>n+1+f.history+f.horizon,0),'complete output source count required');
 const names=new Set();
 return sources.map(source=>{
  need(!names.has(source.name),'duplicate output source');names.add(source.name);
  const matches=fields.flatMap(f=>{
   if(source.name===f.name)return [{field:f,offset:0}];
   return [['H',f.history,-1],['F',f.horizon,1]].flatMap(([suffix,count,sign])=>{
    const prefix=f.name+'_'+suffix+'_',tail=source.name.slice(prefix.length),n=Number(tail);
    return source.name.startsWith(prefix)&&/^[1-9][0-9]*$/.test(tail)&&n<=count?[{field:f,offset:sign*n}]:[];
   });
  });
  need(matches.length===1&&source.type===matches[0].field.type,'exact typed source origin required: '+source.name);
  return {...source,source_field:matches[0].field.name,offset:matches[0].offset};
 });
}
export async function configureSlidingWindowOutput(channel,c,p,mapping={},request){
 const {state:s,changes}=await openDerivedOutput(channel,'sliding window output inventory',m=>m.source_fields.length===c.fields.reduce((n,f)=>n+1+f.history+f.horizon,0));
 need(s.node_mapping.source_identity_verified===true,'verified native source identity required');
 const origins=slidingWindowOutputOrigins(c,s.node_mapping.source_fields);
 // The native output inventory owns column order, including existing nodes.
 return configureSortingOutput(channel,{input_fields:origins},p,mapping,request,changes);
}
// The conditional output page of an edited window: outputs whose lag is gone are removed, new lags get their output.
export function slidingWindowInlineSources(configuration,native){
 need(native?.verified===true&&native.inventory_complete===true&&native.source_identity_verified===true,'owned conditional output required');
 slidingWindowOutputOrigins(configuration,native.source_fields);
 need(native.target_fields.every(f=>!f.inherited&&f.required===false),'unsupported retained output');
 return native.target_fields.filter(f=>!f.excluded&&f.source===null);
}

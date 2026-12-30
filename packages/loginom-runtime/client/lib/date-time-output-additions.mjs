import {createColumns,sourcesWithoutOutput} from './output-column-add.mjs';
const need=(v,m)=>{if(!v)throw Error('Date/time output addition: '+m);};
// A generated field gets its column here; any other new field only when the mapping names it.
export function planDateTimeOutputAdditions(native,c,p,resolve,named=[]){
 const requested=[];
 for(const field of p.fields??[])for(const t of field.transformations)requested.push(resolve(c,field,t,native.source_fields));
 const requestedIds=new Set(requested.map(s=>s.record_id));
 const missing=sourcesWithoutOutput(native);
 need(missing.every(s=>!s.required||requestedIds.has(s.record_id)),'unrequested generated source is absent from manual output');
 return missing.filter(s=>requestedIds.has(s.record_id)||named.includes(s.name));
}
export const ensureDateTimeRequestedOutputs=(channel,initial,c,p,resolve,named)=>createColumns(channel,initial,planDateTimeOutputAdditions(initial.node_mapping,c,p,resolve,named));

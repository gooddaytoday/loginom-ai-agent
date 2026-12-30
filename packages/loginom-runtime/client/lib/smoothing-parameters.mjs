import {continuousFieldHint} from './continuous-field.mjs';
const need=(v,m)=>{if(!v)throw Error('Smoothing: '+m);};
export function validateSmoothingParameters(p,mode,request){
 need(['hodrick_prescott','wavelet'].includes(mode),'use mode hodrick_prescott or wavelet');
 need(p&&typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).every(k=>k==='smoothing'),'only smoothing rules supported; no variable bindings');
 need(request.target.kind!=='new'||Array.isArray(p.smoothing),'new node requires smoothing');
 need(request.mappings.every(m=>(m.fields??m.changes??[]).every(f=>f.source?.kind==='configured_field'&&(m.direction==='output'||f.excluded!==true))),'mappings require configured fields; input exclusions unsupported');
 need(request.finish!=='close'||request.mappings.every(m=>m.direction!=='input'),'Close cannot commit input mappings');
 if(p.smoothing===undefined)return;
 need(Array.isArray(p.smoothing)&&p.smoothing.length<=128,'smoothing must contain at most 128 rules');
 const names=new Set();
 for(const rule of p.smoothing){
  need(rule&&typeof rule==='object'&&!Array.isArray(rule)&&Object.keys(rule).every(k=>(mode==='wavelet'?['field','family','order','depth','boundary']:['field','lambda','period']).includes(k))&&typeof rule.field==='string'&&rule.field.length>0&&rule.field.length<=128&&!names.has(rule.field),'unique exact field names required');names.add(rule.field);
  if(mode==='wavelet'){need((rule.family==='daubechies'&&[1,2].includes(rule.order)||rule.family==='coiflet'&&rule.order===1||rule.family==='cdf_9_7'&&!Object.hasOwn(rule,'order'))&&[1,2].includes(rule.depth)&&['symmetric','zero','reflect'].includes(rule.boundary),'wavelet requires daubechies order 1/2, coiflet order 1 or cdf_9_7 without order; depth 1/2; boundary symmetric/zero/reflect');continue;}
  need(Object.hasOwn(rule,'lambda')!==Object.hasOwn(rule,'period'),'each rule requires lambda OR period');
  const key=Object.hasOwn(rule,'lambda')?'lambda':'period',value=rule[key];
  need(Number.isFinite(value)&&value>=(key==='lambda'?0.0625:2)&&value<=(key==='lambda'?102659800000000:20000),'invalid '+key+' range');
 }
}
// Preview omits DataKind; the owned input mapping validates it before Done.
export function validateSmoothingPreview(p,inputs){
 need(Array.isArray(inputs)&&new Set(inputs.map(f=>f.name)).size===inputs.length,'unique input schema required');
 for(const rule of p.smoothing??[]){
  const field=inputs.find(f=>f.name===rule.field);need(field,'unknown field '+rule.field);
  need(['integer','real'].includes(field.type),'continuous integer/real field required: '+rule.field);
  need(!inputs.some(f=>f.name.toLowerCase()===(rule.field+'_S').toLowerCase()),'generated output collision: '+rule.field+'_S');
 }
}
export function resolveSmoothingParameters(p,inputs){
 validateSmoothingPreview(p,inputs);
 for(const rule of p.smoothing??[])need(inputs.find(f=>f.name===rule.field).data_kind==='Непрерывный','continuous integer/real field required: '+rule.field+continuousFieldHint([rule.field],inputs));
 return inputs.map(f=>{
  if(p.smoothing===undefined)return {...f};
  const rule=p.smoothing.find(r=>r.field===f.name);
  return {...f,used:!!rule,...(rule?{...(rule.family?{family:rule.family,order:rule.order,depth:rule.depth,boundary:rule.boundary}:{strength:rule.lambda===undefined?'period':'lambda',requested:rule.lambda??rule.period})}: {})};
 });
}
export function validateSmoothingInputParameters(p,resolved,native){resolveSmoothingParameters(p,resolved.fields??native.target_fields);}

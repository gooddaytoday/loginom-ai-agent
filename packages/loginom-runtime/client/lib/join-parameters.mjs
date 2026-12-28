const need=(v,m)=>{if(!v)throw Error(m);};
const name=v=>typeof v==='string'&&v.length>0&&v.length<=200&&!/[\x00-\x1f]/.test(v);
export function validateJoinParameters(p,mode,r){
 need(['inner','left','right','full','difference'].includes(mode),'Join supports inner, left, right, full and difference modes');
 need(p&&typeof p==='object'&&!Array.isArray(p),'Join parameters required');
 // An existing join keeps what the request leaves out: the driver reads it from the node before anything changes.
 const known=['keys','case_sensitive','include_joined_keys'],given=Object.keys(p),missing=known.filter(k=>!given.includes(k));
 need(given.every(k=>known.includes(k)),'Unknown join parameters: '+given.filter(k=>!known.includes(k)).join(', '));
 need(!missing.length||r.target.kind==='existing','A new join requires parameters.'+missing.join(', parameters.')+': keys:[{left,right}] with field names of input 0 and input 1, case_sensitive and include_joined_keys as true or false');
 need(['case_sensitive','include_joined_keys'].every(k=>p[k]===undefined||typeof p[k]==='boolean'),'Explicit join booleans required');
 if(p.keys!==undefined){
  need(Array.isArray(p.keys)&&(p.keys.length>0||mode==='full')&&p.keys.length<=1000,'Bounded join keys required; empty keys only for full Cartesian product');
  const left=new Set(),right=new Set();
  for(const k of p.keys){
   need(k&&Object.keys(k).sort().join(',')==='left,right'&&name(k.left)&&name(k.right),'Join key pair requires left and right field names');
   need(!left.has(k.left.toLowerCase())&&!right.has(k.right.toLowerCase()),'Join key fields must be unique on each side');
   left.add(k.left.toLowerCase());right.add(k.right.toLowerCase());
  }
 }
 need(r.inputs.length<=2&&r.inputs.every(i=>i.input===0||i.input===1),'Join has two inputs');
 need(r.target.kind==='existing'||r.inputs.length===2,'New join requires both input sources');
 need(r.read.ports.every(p=>p===0),'Join has one output');
 need(r.finish!=='execute'||r.read.ports.length===1,'Join execution must read its output');
 need(r.mappings.every(m=>(m.direction==='input'?[0,1].includes(m.port):m.port===0)),'Join mappings are for input 0, input 1 and output 0');
 need(r.mappings.every(m=>(m.fields??m.changes??[]).every(f=>f.source?.kind==='configured_field')),'Join mapping fields require source:{kind:"configured_field",name}');
 for(const m of r.mappings.filter(m=>m.direction==='input')){
  const dropped=(m.fields??[]).filter(f=>f.excluded===true).map(f=>f.source.name);
  need(!dropped.length,'An input of a join cannot exclude fields (input '+m.port+': '+dropped.slice(0,20).join(', ')+'). List them there without excluded and leave them out on the output: '
   +'mappings {"direction":"output","port":0,"changes":[{"source":{"kind":"configured_field","name":'+JSON.stringify(dropped[0])+'},"excluded":true}, ...]}');
 }
 need(r.finish!=='close'||r.mappings.every(m=>m.direction!=='input'),'Close cannot commit join input mappings');
 for(const m of r.mappings){if(!m.fields&&!m.changes)continue;
  const sources=new Set(),outputs=new Set();
  for(const f of m.fields??m.changes){const source=f.source.name.toLowerCase(),target=(f.name??f.source.name).toLowerCase();
   need(!sources.has(source)&&!outputs.has(target),'Join mapping name conflict');sources.add(source);outputs.add(target);
  }
 }
}
export function resolveJoinKeys(parameters,schemas){
 need(Array.isArray(schemas)&&schemas.length===2,'Both effective join schemas required');
 return parameters.keys.map(k=>{
  const pair=[schemas[0].filter(f=>f.name===k.left),schemas[1].filter(f=>f.name===k.right)];
  need(pair.every(a=>a.length===1),'Join key is absent or ambiguous');
  need(pair[0][0].type===pair[1][0].type,'Join key types differ');
  return {...k,type:pair[0][0].type};
 });
}
export function joinOutputFields(configuration,outputMapping){
 const rightKeys=new Set(configuration.keys.map(k=>k.right));
 const fields=[...configuration.input_fields[0],...(configuration.mode==='difference'?[]:configuration.input_fields[1].filter(f=>configuration.include_joined_keys||!rightKeys.has(f.name)))].map(f=>({name:f.name,label:f.label,type:f.type,used:true}));
 need((outputMapping?.changes??[]).every(f=>fields.some(s=>s.name===f.source.name)),'Join output changes reference an unknown source');
 return fields;
}
// The two preflights compare a full output layout with the columns that the join will have.
export function requireJoinOutputLayout(output,fields){
 if(!output?.fields)return;
 const names=output.fields.map(f=>f.source.name),missing=fields.filter(f=>!names.includes(f.name)).map(f=>f.name),unknown=names.filter((n,i)=>names.indexOf(n)!==i||!fields.some(f=>f.name===n));
 need(!missing.length&&!unknown.length,'Join output mapping is incomplete'+(missing.length?', these are missing: '+missing.slice(0,20).join(', '):'')+(unknown.length?', these are unknown or repeated: '+unknown.slice(0,20).join(', '):'')
  +'. To change only some columns, send changes in place of fields');
}

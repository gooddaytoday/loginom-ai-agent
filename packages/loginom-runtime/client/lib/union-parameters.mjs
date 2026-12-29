const need=(v,m)=>{if(!v)throw Error(m);};
const name=v=>typeof v==='string'&&v.length>0&&v.length<=128&&!/[\x00-\x1f]/.test(v);
export function validateUnionParameters(p,mode,r){
 need(mode==='append_all','Union supports append_all');
 // parameters:{} keeps the saved tables/prefixes: only an existing Union executed
 // unchanged (same gate as Join and ColUnion), never a new or edited one.
 if(p&&typeof p==='object'&&!Array.isArray(p)&&Object.keys(p).length===0){
  need(r.target.kind==='existing'&&r.finish==='execute'&&r.inputs.length===0&&r.mappings.length===0&&!r.variable_inputs?.length&&!r.bindings?.length,
   'Explicit union tables and prefixes required; parameters:{} only executes an existing Union unchanged (finish:"execute", inputs:[], mappings:[])');
  need(r.read.ports.length===1&&r.read.ports[0]===0,'Union execution requires output0');
  return;
 }
 need(p&&Object.keys(p).filter(k=>k!=='auto_match').sort().join(',')==='prefixes,tables','Explicit union tables and prefixes required');
 need(p.auto_match===undefined||['name_type','label_type','name_then_label_type'].includes(p.auto_match),'Union auto_match must be name_type, label_type or name_then_label_type');
 need(p.prefixes&&Object.keys(p.prefixes).sort().join(',')==='enabled,label,name'&&typeof p.prefixes.enabled==='boolean'
  &&typeof p.prefixes.label==='string'&&p.prefixes.label.length<=128&&typeof p.prefixes.name==='string'&&p.prefixes.name.length<=128,'Explicit union prefix settings required');
 need(!p.prefixes.enabled||/^[A-Za-z_][A-Za-z0-9_]*$/.test(p.prefixes.name),'Union prefix must be an identifier');
 need(Array.isArray(p.tables)&&p.tables.length>=1&&p.tables.length<=14,'Union requires two to fifteen tables');
 for(const [i,t] of p.tables.entries()){
  need(t&&Object.keys(t).sort().join(',')==='fields,port'&&t.port===i+1,'Union tables must be ordered and contiguous');
  need(Array.isArray(t.fields)&&t.fields.length<=1000,'Bounded union field mappings required; use fields:[] with auto_match');
  const sources=new Set(),targets=new Set();
  for(const f of t.fields){need(f&&Object.keys(f).sort().join(',')==='main,source'&&name(f.source)&&(f.main===null||name(f.main)),'Union field requires source and explicit main name or null');
   need(!sources.has(f.source.toLowerCase())&&(f.main===null||!targets.has(f.main.toLowerCase())),'Union field destinations must be unique within each input');
   sources.add(f.source.toLowerCase());if(f.main!==null)targets.add(f.main.toLowerCase());}
 }
 const count=p.tables.length+1;
 need(r.inputs.every(i=>i.input<count),'Union input is outside declared tables');
 need(r.target.kind==='existing'||r.inputs.length===count&&Array.from({length:count},(_,i)=>i).every(i=>r.inputs.some(p=>p.input===i)),'New union requires every input source');
 need(r.read.ports.every(p=>p===0)&& (r.finish!=='execute'||r.read.ports.length===1),'Union execution requires output0');
 need(r.mappings.every(m=>(m.direction==='input'?m.port<count:m.port===0)
  &&(m.fields??m.changes??[]).every(f=>f.source?.kind==='configured_field'&&(m.direction==='output'||f.excluded!==true))),'Invalid union port mapping');
 need(r.finish!=='close'||r.mappings.every(m=>m.direction!=='input'),'Close cannot commit input mappings');
 for(const m of r.mappings){if(!m.fields&&!m.changes)continue;const sources=new Set(),targets=new Set();
  for(const f of m.fields??m.changes){const source=f.source.name.toLowerCase(),target=(f.name??f.source.name).toLowerCase();
   need(!sources.has(source)&&!targets.has(target),'Union mapping name conflict');sources.add(source);targets.add(target);
  }
 }
}
export function resolveUnionTables(p,schemas){
 need(Array.isArray(schemas)&&schemas.length===p.tables.length+1,'Every union input schema required');
 const main=schemas[0],result=[];
 for(const t of p.tables){const input=schemas[t.port];
  need((p.auto_match!==undefined||t.fields.length===input.length)&&t.fields.every(f=>input.filter(s=>s.name===f.source).length===1),'Union mapping must account for every input field');
  // Reserve explicit destinations first, including explicit null sources.
  // Native FindBestLink compares uppercase names/labels and exact types.
  const declared=new Map(t.fields.map(f=>[f.source,f.main])),reserved=new Set(t.fields.map(f=>f.main).filter(n=>n!==null));
  const keys=p.auto_match==='name_then_label_type'?['name','label']:[p.auto_match==='label_type'?'label':'name'],automatic=new Map(),claimed=new Set();
  if(p.auto_match)for(const key of keys){
   // Reserve the whole name pass before considering any label, independent
   // of source order. Competing matches within one pass remain ambiguous.
   const prior=new Set(claimed);
   for(const source of input.filter(f=>!declared.has(f.name)&&!automatic.has(f.name))){
   const matches=main.filter(f=>!reserved.has(f.name)&&!prior.has(f.name)&&f.type===source.type&&typeof f[key]==='string'&&typeof source[key]==='string'&&f[key].toUpperCase()===source[key].toUpperCase());
   if(matches.length>1||matches.length===1&&claimed.has(matches[0].name)){
    const error=Error('UNION_AUTO_MATCH_AMBIGUOUS: '+p.auto_match+' has competing fields on input '+t.port+'; provide explicit tables[].fields');
    error.code='UNION_AUTO_MATCH_AMBIGUOUS';throw error;
   }
   if(matches.length){automatic.set(source.name,matches[0].name);claimed.add(matches[0].name);}
   }
  }
  const pairs=[],unmatched=[];
  const fields=p.auto_match?input.map(f=>({source:f.name,main:declared.has(f.name)?declared.get(f.name):automatic.get(f.name)??null})):t.fields;
  for(const f of fields){const source=input.find(s=>s.name===f.source);
   if(f.main===null){unmatched.push(source.name);continue;}
   const targets=main.filter(s=>s.name===f.main);need(targets.length===1,'Union main field is missing or ambiguous');
   need(source.type===targets[0].type,'Union field types differ; convert upstream explicitly');
   pairs.push({main:f.main,source:f.source});
  }result.push({port:t.port,pairs,unmatched});
 }
 return result;
}
export function unionOutputFields(c){
 const fields=c.input_fields[0].map(f=>({name:f.name,label:f.label,type:f.type,used:true}));
 for(const m of c.mappings)for(const name of m.unmatched){const f=c.input_fields[m.port].find(f=>f.name===name);need(f,'Unmatched union source disappeared');
  fields.push({name:(c.prefixes.enabled?c.prefixes.name:'')+f.name,label:(c.prefixes.enabled?c.prefixes.label:'')+f.label,type:f.type,used:true});}
 need(new Set(fields.map(f=>f.name.toLowerCase())).size===fields.length,'Union output names conflict; rename an input explicitly');
 return fields;
}
export function validateUnionSchemas(request,schemas){
 const mappings=resolveUnionTables(request.parameters,schemas),fields=unionOutputFields({input_fields:schemas,mappings,prefixes:request.parameters.prefixes});
 const output=request.mappings.find(m=>m.direction==='output');
 const joined=new Set(mappings.flatMap(m=>m.pairs.map(f=>f.main))),fixed=(output?.fields??output?.changes??[]).filter(f=>f.excluded===true&&joined.has(f.source.name)).map(f=>f.source.name);
 need(!fixed.length,'Loginom keeps a field of the main table (input 0) in the output of a Union while a field of another table is joined to it, so '+fixed.join(', ')+' cannot be excluded here. Nothing was changed. Leave it out below the Union, with a transform.reform_columns node, or before it');
 // Explicit null destinations remain visible unless explicitly excluded in a
 // complete output mapping. No automatic data-loss policy is invented here.
 if(output?.fields)need(output.fields.length===fields.length&&new Set(output.fields.map(f=>f.source.name)).size===fields.length&&output.fields.every(f=>fields.some(s=>s.name===f.source.name)),'Union output mapping is incomplete');
 return {mappings,fields};
}

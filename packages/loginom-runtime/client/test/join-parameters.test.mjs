import test from 'node:test';import assert from 'node:assert/strict';
import {validateJoinParameters,resolveJoinKeys,joinOutputFields,requireJoinOutputLayout} from '../lib/join-parameters.mjs';
const request={target:{kind:'new'},inputs:[{input:0},{input:1}],read:{ports:[0]},finish:'execute',mappings:[]};
const valid=()=>({keys:[{left:'Key',right:'Id'},{left:'Part',right:'Section'}],case_sensitive:true,include_joined_keys:false});
const fields=[['Key','Part','LValue'],['Id','Section','RValue']].map(names=>names.map((name,i)=>({name,label:name,type:i===1?'integer':'string'})));
test('full without keys accepts Cartesian inputs and retains all fields for either key flag',()=>{
 for(const include_joined_keys of [false,true]){
  const p={keys:[],case_sensitive:true,include_joined_keys};
  assert.doesNotThrow(()=>validateJoinParameters(p,'full',request));
  assert.deepEqual(resolveJoinKeys(p,fields),[]);
  assert.deepEqual(joinOutputFields({...p,mode:'full',input_fields:fields}).map(f=>f.name),fields.flat().map(f=>f.name));
  for(const mode of ['inner','left','right','difference'])assert.throws(()=>validateJoinParameters(p,mode,request));
 }
});
test('join supports five keyed modes and ordered composite keys with equal types',()=>{for(const mode of ['inner','left','right','full','difference'])validateJoinParameters(valid(),mode,request);assert.deepEqual(resolveJoinKeys(valid(),fields).map(k=>k.type),['string','integer']);});
test('join rejects invalid settings before effects',()=>{for(const change of [p=>p.keys=[],p=>p.keys.push(p.keys[0]),p=>p.keys[1].left='KEY',p=>p.keys[0].left='',p=>delete p.case_sensitive,p=>p.include_joined_keys='false',p=>p.extra=1,p=>p.keys[0].extra=1]){const p=valid();change(p);assert.throws(()=>validateJoinParameters(p,'inner',request));}assert.throws(()=>validateJoinParameters(valid(),'cross',request));});
test('join refuses incompatible types or missing keys',()=>{const f=structuredClone(fields);f[1][0].type='integer';assert.throws(()=>resolveJoinKeys(valid(),f),/types differ/);f[1][0].name='Other';assert.throws(()=>resolveJoinKeys(valid(),f),/absent/);});
test('join existing preserve, configure-only and Close retain explicit semantics',()=>{assert.throws(()=>validateJoinParameters({},'inner',request));assert.doesNotThrow(()=>validateJoinParameters({},'inner',{...request,target:{kind:'existing'},inputs:[]}));assert.throws(()=>validateJoinParameters(valid(),'inner',{...request,inputs:[{input:0}]}));assert.throws(()=>validateJoinParameters(valid(),'inner',{...request,finish:'close',mappings:[{direction:'input',port:1}]}));assert.throws(()=>validateJoinParameters(valid(),'inner',{...request,read:{ports:[]}}));});
test('join output keeps multiplicity semantics and excludes only right keys',()=>{const c={...valid(),input_fields:fields};assert.deepEqual(joinOutputFields(c).map(f=>f.name),['Key','Part','LValue','RValue']);c.include_joined_keys=true;assert.equal(joinOutputFields(c).length,6);});
test('join preflight rejects changes to omitted right keys before target mutation',()=>{
 const c={...valid(),input_fields:fields},changes=name=>({changes:[{source:{kind:'configured_field',name},excluded:true}]});
 for(const name of ['Id','Section','unknown'])assert.throws(()=>joinOutputFields(c,changes(name)),/unknown source/);
 assert.equal(joinOutputFields(c,changes('RValue')).length,4);
 c.include_joined_keys=true;
 assert.equal(joinOutputFields(c,changes('Id')).length,6);
});
test('join rejects duplicate aliases in a complete mapping',()=>assert.throws(()=>validateJoinParameters(valid(),'inner',{...request,mappings:[{direction:'input',port:1,fields:[{source:{kind:'configured_field',name:'Id'},name:'Alias'},{source:{kind:'configured_field',name:'Section'},name:'ALIAS'}]}]}),/conflict/));
for(const mode of ['inner','left','right','full','difference'])test('join '+mode+' preserves existing settings and derives its output for both key flags',()=>{
 assert.doesNotThrow(()=>validateJoinParameters({},mode,{...request,target:{kind:'existing'},inputs:[]}));
 for(const case_sensitive of [true,false])for(const include_joined_keys of [true,false]){
  const c={...valid(),mode,case_sensitive,include_joined_keys,input_fields:fields};
  assert.deepEqual(joinOutputFields(c).map(f=>f.name),mode==='difference'?['Key','Part','LValue']
   :include_joined_keys?['Key','Part','LValue','Id','Section','RValue']:['Key','Part','LValue','RValue']);
  if(mode==='difference')assert.throws(()=>joinOutputFields(c,{changes:[{source:{kind:'configured_field',name:'RValue'},excluded:true}]}),/unknown source/);
 }
});
// Run 12f: a column was led through an existing join, and three requests were refused before one named what was missing.
const existing={...request,target:{kind:'existing'},inputs:[]},column=name=>({kind:'configured_field',name});
test('an existing join takes only what changes',()=>{
 const mapping={direction:'input',port:1,fields:[{source:column('Id')},{source:column('New')}]};
 for(const p of [{},{case_sensitive:false},{keys:valid().keys}])for(const change of [{mappings:[mapping]},{inputs:[{input:1}]}])assert.doesNotThrow(()=>validateJoinParameters(p,'left',{...existing,...change}));
 assert.throws(()=>validateJoinParameters({keys:valid().keys},'left',request),/new join requires parameters\.case_sensitive, parameters\.include_joined_keys: keys:/);
 assert.throws(()=>validateJoinParameters({...valid(),on:1},'left',existing),/Unknown join parameters: on/);
});
test('a join mapping refusal names the fields and the way',()=>{
 const mappings=[{direction:'input',port:1,fields:[{source:column('Id')},{source:column('Debt'),excluded:true},{source:column('Age30'),excluded:true}]}];
 assert.throws(()=>validateJoinParameters(valid(),'left',{...request,mappings}),/input 1: Debt, Age30.*"direction":"output","port":0,"changes":\[\{"source":\{"kind":"configured_field","name":"Debt"\},"excluded":true\}/);
 assert.throws(()=>validateJoinParameters(valid(),'left',{...request,mappings:[{direction:'output',port:1}]}),/input 0, input 1 and output 0/);
});
test('a full output layout of a join is refused with the names that differ',()=>{
 const columns=['Id','Sum','New'].map(name=>({name})),layout=(...names)=>({fields:names.map(n=>({source:column(n)}))});
 assert.doesNotThrow(()=>requireJoinOutputLayout(layout('New','Id','Sum'),columns));assert.doesNotThrow(()=>requireJoinOutputLayout({changes:[]},columns));
 assert.throws(()=>requireJoinOutputLayout(layout('Id','Sum'),columns),/incomplete, these are missing: New\. .* changes/);
 assert.throws(()=>requireJoinOutputLayout(layout('Id','Id','Other'),columns),/missing: Sum, New, these are unknown or repeated: Id, Other/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {validateEnrichParameters,resolveEnrichTables,enrichOutputFields,validateEnrichSchemas} from '../lib/enrich-parameters.mjs';

const field=(name,type='string')=>({name,label:name,type});
const schemas=[
 [field('RowID','integer'),field('Key','integer'),field('Amount','real'),field('Note')],
 [field('Key','integer'),field('Name'),field('Rate','real')],
 [field('Key','integer'),field('Name')],
];
const request={target:{kind:'new'},inputs:[{input:0},{input:1},{input:2}],read:{ports:[0]},finish:'execute',mappings:[]};
const valid=()=>({enrichment:{prefixes:{enabled:true,name:'Ref',label:'Lookup'},tables:[
 {port:1,keys:[{main:'Key',lookup:'Key'}]},
 {port:2,keys:[{main:'Key',lookup:'Key'}]},
]}});

test('enrich resolves independent lookups against main, excludes keys and retains exact scalar types',()=>{
 const p=valid();
 validateEnrichParameters(p,'left',request);
 const result=validateEnrichSchemas({...request,parameters:p},schemas);
 assert.deepEqual(result.mappings,[
  {port:1,pairs:[{main:'Key',source:'Key'}],unmatched:['Name','Rate']},
  {port:2,pairs:[{main:'Key',source:'Key'}],unmatched:['Name']},
 ]);
 assert.deepEqual(result.fields.map(({name,label,type})=>({name,label,type})),[
  ...schemas[0],field('RefName'),field('RefRate','real'),field('RefName_1'),
 ].map((f,i)=>({...f,label:i===4||i===6?'LookupName':i===5?'LookupRate':f.label})));
});

test('enrich supports one lookup with composite keys and different technical names',()=>{
 const p={enrichment:{prefixes:{enabled:false,name:'Ref',label:'Lookup'},tables:[{port:1,keys:[
  {main:'Code',lookup:'LookupCode'},{main:'Zone',lookup:'Area'},
 ]}]}};
 const input_fields=[[field('RowID','integer'),field('Code','integer'),field('Zone')],
  [field('LookupCode','integer'),field('Area'),field('Name')]];
 validateEnrichParameters(p,'left',{...request,inputs:request.inputs.slice(0,2)});
 const mappings=resolveEnrichTables(p,input_fields);
 assert.deepEqual(enrichOutputFields({input_fields,mappings,prefixes:p.enrichment.prefixes}).map(f=>f.name),['RowID','Code','Zone','Name']);
 assert.equal(mappings[0].pairs.length,2);
});

test('enrich continues the native numeric suffix across duplicate lookup fields',()=>{
 const main=[field('Key','integer'),field('metric_1','real')];
 const shared=[field('metric_1','real'),field('metric_2','real'),field('metric_3','real'),field('flag','integer')];
 const lookups=[[main[0],...shared],[main[0],...shared]];
 const parameters=valid();
 parameters.enrichment.prefixes={enabled:true,name:'F_',label:'F_'};
 const result=validateEnrichSchemas({...request,parameters},[main,...lookups]);
 assert.deepEqual(result.fields.slice(main.length).map(({name,label,type})=>({name,label,type})),[
  ...shared.map(f=>({name:'F_'+f.name,label:'F_'+f.label,type:f.type})),
  ...['metric_4','metric_5','metric_6','flag_1'].map((name,i)=>({name:'F_'+name,label:'F_'+shared[i].label,type:shared[i].type})),
 ]);
});

test('enrich rejects unsupported modes, missing keys, non-contiguous lookups and ambiguous declarations before effects',()=>{
 for(const edit of [
  p=>delete p.enrichment,p=>p.extra=true,p=>p.enrichment.extra=true,
  p=>p.enrichment.tables=[],p=>p.enrichment.tables[0].keys=[],
  p=>p.enrichment.tables[0].keys.push({main:'Key',lookup:'Name'}),
  p=>p.enrichment.tables[0].keys.push({main:'RowID',lookup:'Key'}),
  p=>p.enrichment.tables[0].port=2,
  p=>delete p.enrichment.prefixes.enabled,p=>p.enrichment.prefixes.name='9bad',
  p=>p.enrichment.tables[0].keys[0].lookup='',
  p=>p.enrichment.tables[0].keys[0].expression='Key',
 ]){const p=valid();edit(p);assert.throws(()=>validateEnrichParameters(p,'left',request));}
 assert.throws(()=>validateEnrichParameters(valid(),'inner',request));
 assert.throws(()=>validateEnrichParameters(valid(),'left',{...request,inputs:[{input:0},{input:1}]}));
 assert.throws(()=>validateEnrichParameters(valid(),'left',{...request,read:{ports:[1]}}));
 assert.throws(()=>validateEnrichParameters(valid(),'left',{...request,mappings:[{direction:'output',port:0,changes:[]}]}));
});

test('enrich accepts fourteen lookups and rejects a fifteenth before effects',()=>{
 const lookups=n=>({enrichment:{prefixes:{enabled:false,name:'',label:''},tables:Array.from({length:n},(_,i)=>({port:i+1,keys:[{main:'Key',lookup:'Key'}]}))}});
 const inputs=n=>({...request,inputs:Array.from({length:n+1},(_,input)=>({input}))});
 assert.doesNotThrow(()=>validateEnrichParameters(lookups(14),'left',inputs(14)));
 assert.throws(()=>validateEnrichParameters(lookups(15),'left',inputs(15)),/one to 14 lookups/);
});

test('enrich requires exact names and matching key types, never implicit conversion',()=>{
 for(const edit of [
  p=>p.enrichment.tables[0].keys[0].main='key',
  p=>p.enrichment.tables[0].keys[0].lookup='Missing',
  p=>p.enrichment.tables[0].keys[0].lookup='Name',
 ]){const p=valid();edit(p);assert.throws(()=>resolveEnrichTables(p,schemas));}
 assert.throws(()=>resolveEnrichTables(valid(),schemas.slice(0,2)));
});

test('enrich preserves omitted settings only on an existing unchanged source declaration',()=>{
 const existing={...request,target:{kind:'existing'},inputs:[]};
 assert.doesNotThrow(()=>validateEnrichParameters({},'left',existing));
 assert.throws(()=>validateEnrichParameters({},'left',request));
 assert.throws(()=>validateEnrichParameters({},'left',{...existing,inputs:[{input:1}]}));
});

test('enrich output mapping must cover every generated field and preserve unique names',()=>{
 const p=valid();
 const mapping={direction:'output',port:0,autosync:false,fields:validateEnrichSchemas({...request,parameters:p},schemas).fields.map(f=>({source:{kind:'configured_field',name:f.name}}))};
 assert.doesNotThrow(()=>validateEnrichSchemas({...request,parameters:p,mappings:[mapping]},schemas));
 assert.throws(()=>validateEnrichSchemas({...request,parameters:p,mappings:[{...mapping,fields:mapping.fields.slice(1)}]},schemas));
 assert.throws(()=>validateEnrichParameters(p,'left',{...request,mappings:[{direction:'output',port:0,fields:[
  {source:{kind:'configured_field',name:'Key'},name:'Alias'},
  {source:{kind:'configured_field',name:'Amount'},name:'ALIAS'},
 ]}]}));
});

test('enrich accepts three to fourteen lookups, keeps source order and rejects a fifteenth',()=>{
 const tables=n=>Array.from({length:n},(_,i)=>({port:i+1,keys:[{main:'Key',lookup:'Key'}]}));
 const inputs=n=>Array.from({length:n+1},(_,i)=>({input:i}));
 const prefixes={enabled:false,name:'',label:''};
 for(const n of [3,4,14])assert.doesNotThrow(()=>validateEnrichParameters({enrichment:{prefixes,tables:tables(n)}},'left',{...request,inputs:inputs(n)}));
 assert.throws(()=>validateEnrichParameters({enrichment:{prefixes,tables:tables(15)}},'left',{...request,inputs:inputs(15)}));
 assert.throws(()=>validateEnrichParameters({enrichment:{prefixes,tables:tables(3)}},'left',{...request,inputs:inputs(2)}));
 const names=['A','B','C','D'],input_fields=[[field('RowID','integer'),field('Key','integer'),field('Note')],...names.map(n=>[field('Key','integer'),field(n)])];
 const p={enrichment:{prefixes,tables:tables(4)}},mappings=resolveEnrichTables(p,input_fields);
 assert.deepEqual(mappings.map(m=>[m.port,m.unmatched]),[[1,['A']],[2,['B']],[3,['C']],[4,['D']]]);
 assert.deepEqual(enrichOutputFields({input_fields,mappings,prefixes}).map(f=>f.name),['RowID','Key','Note','A','B','C','D']);
});

// Live 28.12: the link alone was sent first, and the refusal named no way to go on.
test('a new source without its keys is refused with the request that replaces both',()=>{
 const relink={...request,target:{kind:'existing'},inputs:[{input:2,replace_existing:true}],finish:'done'};
 assert.throws(()=>validateEnrichParameters({},'left',relink),/declared input changes: .*one request.*same inputs again with the complete parameters\.enrichment.*checked against that source/);
 validateEnrichParameters(valid(),'left',relink);
 assert.throws(()=>validateEnrichParameters({},'left',request),/for a new node: parameters\.enrichment/);
});

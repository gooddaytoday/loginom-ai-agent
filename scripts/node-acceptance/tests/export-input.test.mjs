import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {parseExpectedOutputs,resolveExportInput,matchExpectedOutputs,parseExportCsvHeader,selectColdOutputReads} from '../expected-outputs.mjs';
import {coldProcessObservation} from '../cold-reader-policy.mjs';

const output={output_node_type:'export_input',columns:[{name:'Code',type:'string'}],rows:[{Code:'A'}],ordered:true};
const node=(id,type,outputs=[0])=>({ref:{node_id:id},type,label:id,outputs});
const graph=()=>({complete:true,nodes:[node('filter','transform.filter_data'),node('rename','transform.reform_columns',[0,1]),node('export','exports.text',[])],
 links:[{source:'filter',output:0,target:'rename',input:0},{source:'rename',output:1,target:'export',input:0}]});
const actual=(id,port,name='Code')=>({node:{node_id:id},type:id==='filter'?'transform.filter_data':'transform.reform_columns',output_port:port,
 data:{schema:[{name,label:name,type:'string'}],row_count:1,sample_complete:true,precision:{numbers_verified:true},sample:[[{type:'string',is_null:false,value:'A'}]]}});

test('cold inspects saved export mapping after execution restores the complete dynamic schema',async()=>{
 const source=await readFile(new URL('../cold-check.mjs',import.meta.url),'utf8');
 // Run the actual orchestration with a REST-dependent source whose schema is
 // incomplete until cold execution. The mapping observer itself is tested below.
 const body=source.slice(source.indexOf('  const types=new Set'),source.indexOf('  const matched=correspondence.map'));
 const run=new (Object.getPrototypeOf(async function(){}).constructor)('f',
  `const {${['expectedOutputs','expected','graph','load','channelFor','execute','record','saved','prepared','origin','multiple',
   'createNodeProcedure','withBrowserReceipt','session','createNodeExecutionProcedure','performColdNodeAction',
   'runColdExecution','coldProcessObservation','staticSources','openNewOutputTable','configureTablePrecision','prepareTableRead',
   'readTableOutputPages','decodeTableOutput','returnFromOutputTable','writeFile','join','args','config',
   'loginPassword','matchExpectedOutputs','resolveExportInput','selectColdOutputReads','observeExportDestinations','openColdOutputViews','openColdTableFilter','exportCsv','state','sampling'].join(',')}}=f;\n${body}\nreturn correspondence;`);
 const fields=[{name:'Code',source_name:'Code',type:'string'},{name:'Status',source_name:'Status',type:'integer'}];
 const data=actual('rename',1).data;
 data.schema.push({name:'Status',label:'Status',type:'integer'});
 data.sample[0].push({type:'integer',is_null:false,value:'200'});
 const want={...output,column_order:'exact',export_source_path:['transform.filter_data'],
  columns:fields.map(({name,type})=>({name,type})),rows:[{Code:'A',Status:200}]};
 for(const header of [true,false])for(const completeAfterExecution of [true,false])for(const csvProvided of [true,false]){
  let restored=false;const calls=[];
  const result=run({expectedOutputs:[{...want,header}],expected:{nodes:[]},graph:graph(),load:async()=>({}),
   channelFor:()=>({}),execute:async()=>({}),record:async()=>{},saved:{path:'/own/export.lgp'},
   prepared:{document_id:'doc',workflow_ref:{}},origin:'https://app.loginom.ai',multiple:false,createNodeProcedure:()=>({}),withBrowserReceipt:()=>'',session:'cold',
   createNodeExecutionProcedure:()=>({}),performColdNodeAction:async()=>{},staticSources:undefined,
   runColdExecution:async()=>{calls.push('execute');restored=completeAfterExecution;return {status:'completed',verified:true,owner_verified:true};},
   openNewOutputTable:async()=>({table:{}}),configureTablePrecision:async()=>({fields:data.schema.map(f=>({...f,key:f.name}))}),
   prepareTableRead:async()=>({}),readTableOutputPages:async()=>structuredClone(data),decodeTableOutput:raw=>raw,
   returnFromOutputTable:async()=>{},writeFile:async()=>{},join:()=>'',args:{output:''},config:{},loginPassword:'',
   matchExpectedOutputs,resolveExportInput,selectColdOutputReads,coldProcessObservation,openColdOutputViews:async()=>{},openColdTableFilter:async()=>{},
   exportCsv:header&&csvProvided?{columns:['Code','Status'],header:'names'}:undefined,state:{},
   observeExportDestinations:async()=>{calls.push('mapping');return [{node_id:'export',input_fields:restored?fields:fields.slice(1)}];}});
  if(header&&!csvProvided)await assert.rejects(result,/COLD_EXPORT_CSV_REQUIRED/);
  else if(completeAfterExecution){
   const [proof]=await result;
   assert.deepEqual(proof.export_source_path.links,graph().links);
  }
  else await assert.rejects(result,/COLD_OUTPUT_NOT_UNIQUELY_MATCHED/);
  assert.deepEqual(calls,['execute','mapping']);
 }
});

test('recorded s5/q7 cold permutations use downloaded CSV order while retaining all data checks',()=>{
 const allColumns=[['Region','string'],['Office','real'],['Warehouse','real'],['Tech','real'],['Total','real']];
 const rows=[['Север',5257.5,1976,44970,52203.5],['Центр',7530,1365,77490,86385],['Юг',4334,2505,35420,42259]];
 for(const order of [[1,2,3,0],[4,1,2,3,0],[1,2,3,4,0]]){
  const columns=allColumns.slice(0,order.length).map(([name,type])=>({name,label:name,type}));
  const a={node:{node_id:'report'},type:'transform.reform_columns',output_port:0,data:{
   schema:order.map(i=>columns[i]),row_count:3,sample_complete:true,precision:{numbers_verified:true},
   sample:rows.map(row=>order.map(i=>({type:columns[i].type,is_null:false,value:row[i]})))}};
  const want={output_node_type:'export_input',column_order:'exact',columns,
   rows:rows.map(row=>Object.fromEntries(columns.map((c,i)=>[c.name,row[i]])))};
  const exportInput={node:{ref:a.node},output_port:0,input_fields:a.data.schema.map(c=>({name:c.name,source_name:c.name,type:c.type}))};
  const csv=columns.map(c=>c.name).join(',')+'\r\n'+rows.map(r=>r.slice(0,columns.length).join(',')).join('\r\n');
  const exportCsv={columns:parseExportCsvHeader(csv),header:'names'};
  const options={exportInput,exportCsv};
  assert.throws(()=>matchExpectedOutputs([a],[want],{exportInput}),/COLD_OUTPUT_NOT_UNIQUELY_MATCHED/);
  assert.equal(matchExpectedOutputs([a],[want],options).length,1);
  for(const csvColumns of [exportCsv.columns.toReversed(),exportCsv.columns.slice(1),[...exportCsv.columns,'Extra']])
   assert.throws(()=>matchExpectedOutputs([a],[want],{...options,exportCsv:{...exportCsv,columns:csvColumns}}));
  const aligned=structuredClone(a);aligned.data.schema=columns;
  aligned.data.sample=rows.map(row=>columns.map((c,i)=>({type:c.type,is_null:false,value:row[i]})));
  assert.throws(()=>matchExpectedOutputs([aligned],[want],{exportInput:{...exportInput,input_fields:columns.map(c=>({name:c.name,source_name:c.name,type:c.type}))},
   exportCsv:{columns:exportCsv.columns.toReversed(),header:'names'}}));
  for(const change of [d=>d.schema.pop(),d=>d.schema.push({name:'Extra',label:'Extra',type:'real'}),
   d=>d.schema[0]={...d.schema[1]},d=>d.schema[0]={...d.schema[0],type:'integer'},
   d=>d.sample[0][0].value+=1,d=>d.sample_complete=false,d=>d.precision.numbers_verified=false]){
   const bad=structuredClone(a);change(bad.data);
   assert.throws(()=>matchExpectedOutputs([bad],[want],options));
  }
  if(columns.length===5){
   const bad=structuredClone(a),index=bad.data.schema.findIndex(c=>c.name==='Total');
   for(const row of bad.data.sample)row[index].value+=1;
   assert.throws(()=>matchExpectedOutputs([bad],[want],options));
  }
  // A CSV never relaxes a table without Export, or an invalid native mapping.
  assert.throws(()=>matchExpectedOutputs([a],[{...want,output_node_type:a.type}],options));
  assert.throws(()=>matchExpectedOutputs([a],[want],{...options,exportInput:{...exportInput,input_fields:exportInput.input_fields.slice(1)}}));
 }
});

test('CSV header reader respects BOM, quoting, escaped quotes, separators and embedded newlines',()=>{
 assert.deepEqual(parseExportCsvHeader('\uFEFF"Region","A, B","say ""yes""","line\nbreak"\r\nignored'),['Region','A, B','say "yes"','line\nbreak']);
 assert.deepEqual(parseExportCsvHeader('Region;Total\r\nNorth;1',';'),['Region','Total']);
 assert.deepEqual(parseExportCsvHeader('Region\tTotal','\t'),['Region','Total']);
 for(const text of ['', '"unterminated', '"closed"extra,Total', 'bad"quote,Total'])
  assert.throws(()=>parseExportCsvHeader(text),/COLD_EXPORT_CSV_INVALID/);
 assert.throws(()=>parseExportCsvHeader('a'.repeat(65537)),/COLD_EXPORT_CSV_HEADER_BOUND/);
 assert.throws(()=>parseExportCsvHeader('a|b','|'),/COLD_EXPORT_CSV_INVALID/);
});

test('cold CSV header decodes only the explicitly selected encoding, defaulting to UTF-8',async()=>{
 const source=await readFile(new URL('../cold-check.mjs',import.meta.url),'utf8');
 const declaration=source.slice(source.indexOf('const exportCsv='),source.indexOf('\n\nconst saved ='));
 const decode=new (Object.getPrototypeOf(async function(){}).constructor)('args','readFile','resolve','parseExportCsvHeader','expectedOutputs=[]',
  declaration+';return exportCsv;');
 const cp=Buffer.from([0xca,0xee,0xe4,0x3b,0xd2,0xe5,0xea,0xf1,0xf2,0x0d,0x0a]);
 const args={csv:'download.csv','csv-delimiter':';','csv-header':'labels','csv-encoding':'Windows-1251'};
 const read=async(_path,encoding)=>encoding?cp.toString(encoding):cp;
 assert.deepEqual((await decode(args,read,x=>x,parseExportCsvHeader)).columns,['Код','Текст']);
 const utf=Buffer.from('\uFEFFКод;Текст\r\n');
 const utfRead=async(_path,encoding)=>encoding?utf.toString(encoding):utf;
 delete args['csv-encoding'];
 assert.deepEqual((await decode(args,utfRead,x=>x,parseExportCsvHeader)).columns,['Код','Текст']);
 args['csv-encoding']='unsupported-encoding';
 await assert.rejects(decode(args,read,x=>x,parseExportCsvHeader));
 // Headerless CSV positions were checked by the file oracle. Its first JSON
 // cell must never be interpreted as a schema name during cold readback.
 assert.equal(await decode(args,async()=>{throw Error('header read');},x=>x,parseExportCsvHeader,[{...output,header:false}]),undefined);
});

test('headerless expected outputs preserve cold native values and mapped column positions',()=>{
 const want={...output,header:false,column_order:'exact'};
 for(const multiple of [true,false]){
  const expected={package_path:'/test/headerless.lgp',nodes:[],...(multiple?{outputs:[want]}:want)};
  assert.equal(parseExpectedOutputs(expected).outputs[0].header,false);
 }
 for(const header of ['false',0,null])
  assert.throws(()=>parseExpectedOutputs({package_path:'/test/x.lgp',nodes:[],outputs:[{...want,header}]}),/EXPECTED_SHAPE_INVALID/);
 const a=actual('rename',1),exportInput=resolveExportInput(graph());
 exportInput.input_fields=[{name:'Code',source_name:'Code',type:'string'}];
 assert.equal(matchExpectedOutputs([a],[want],{exportInput}).length,1);
 a.data.sample[0][0].value='wrong';
 assert.throws(()=>matchExpectedOutputs([a],[want],{exportInput}),/COLD_OUTPUT_NOT_UNIQUELY_MATCHED/);
});

test('label headers require an explicit mode and unambiguous observed labels',()=>{
 const a=actual('rename',1);a.data.schema[0].label='Код';
 const want={...output,column_order:'exact',columns:[{name:'Code',label:'Код',type:'string'}]};
 const exportInput=resolveExportInput(graph());
 assert.equal(matchExpectedOutputs([a],[want],{exportInput,exportCsv:{columns:['Код'],header:'labels'}}).length,1);
 for(const header of ['names','none',undefined])assert.throws(()=>matchExpectedOutputs([a],[want],{exportInput,exportCsv:{columns:['Код'],header}}));
});

test('export_input parses in both forms and forbids explicit output ports or labels',()=>{
 const base={package_path:'/own/export.lgp',nodes:[]};
 for(const multiple of [false,true]){
  const wrap=o=>({...base,...(multiple?{outputs:[o]}:o)});
  assert.equal(parseExpectedOutputs(wrap(output)).outputs[0].output_node_type,'export_input');
  for(const options of [{output_port:0},{output_port:1},{output_node_label:'rename'},{output_port:undefined},{output_node_label:undefined}])
   assert.throws(()=>parseExpectedOutputs(wrap({...output,...options})));
 }
});

test('export input follows the immediate renamed table and connected port after a filter',()=>{
 const binding=resolveExportInput(graph());
 assert.equal(binding.node.ref.node_id,'rename');assert.equal(binding.output_port,1);
 assert.equal(matchExpectedOutputs([actual('rename',1)],[output],{exportInput:binding}).length,1);
 for(const a of [actual('filter',0),actual('rename',0),actual('other-rename',1),actual('rename',1,'OriginalCode')])
  assert.throws(()=>matchExpectedOutputs([a],[output],{exportInput:binding}));
 assert.throws(()=>matchExpectedOutputs([actual('rename',1)],[output]));
});

for (const [fixture, stages, required] of [
 ['s1-revenue', ['transform.calculator','transform.group_data','transform.sorting'], [0,1,2]],
 ['s3-reconcile', ['transform.join_data','transform.calculator','transform.filter_data'], [0,2]],
 ['s5-pivot', ['transform.cross_table','transform.reform_columns','transform.sorting'], [0]],
]) test(fixture+' binds correct CSV data and column order to one saved calculation path',async()=>{
 const file=new URL('../../../docs/testing/loginom-ai-agent/demo-2026-10-22/'+fixture+'/expected-demo.json',import.meta.url);
 const expected=JSON.parse(await readFile(file,'utf8'));
 const {outputs}=parseExpectedOutputs({...expected,package_path:'/own/p2.lgp'});
 const destination='/own/result.csv';
 const names=outputs[0].columns.map(c=>c.name);
 const data={
  schema:outputs[0].columns.map(c=>({name:c.name,label:c.label??c.name,type:c.type})),
  row_count:outputs[0].rows.length,sample_complete:true,precision:{numbers_verified:true},
  sample:outputs[0].rows.map(row=>outputs[0].columns.map(c=>({type:c.type,is_null:false,value:row[c.name]}))),
 };
 const stagesAndExport=[...stages.map((type,i)=>node('stage-'+i,type)),node('export','exports.text',[])];
 const links=stagesAndExport.slice(1).map((target,i)=>({
  source:stagesAndExport[i].ref.node_id,output:0,target:target.ref.node_id,input:0,
 }));
 const saved={complete:true,nodes:stagesAndExport,links};
 const check=(savedGraph,columns=names,want=outputs)=>{
  const destinations=savedGraph.nodes.filter(n=>n.type==='exports.text').map(n=>({
   node_id:n.ref.node_id,destination:n.ref.node_id==='export'?destination:'/own/other.csv',
  }));
  const exportInput=resolveExportInput(savedGraph,{destination,destinations});
  const [read]=selectColdOutputReads(savedGraph,want,{exportInput});
  return matchExpectedOutputs([{node:read.node.ref,type:read.node.type,output_port:read.ports[0].port,data}],want,
   {exportInput,exportCsv:{columns,header:'names'}});
 };
 const unrelated={complete:true,
  nodes:[...saved.nodes,node('other-export','exports.text',[]),node('prepared','imports.text')],
  links:[...links.slice(0,-1),{...links.at(-1),target:'other-export'},{...links.at(-1),source:'prepared'}],
 };
 assert.throws(()=>check(unrelated),/COLD_EXPORT_SOURCE_PATH_MISSING/);
 if(fixture==='s5-pivot'){
  const [pivot]=stagesAndExport;
  const sink=stagesAndExport.at(-1);
  const toExport={source:'stage-0',output:0,target:'export',input:0};
  const direct={complete:true,nodes:[pivot,sink],links:[toExport]};
  const sideBranch={complete:true,nodes:[pivot,node('prepared','imports.text'),node('join','transform.join_data'),sink],
   links:[{source:'prepared',output:0,target:'join',input:0},{...toExport,target:'join',input:1},{...toExport,source:'join'}]};
  assert.throws(()=>check(sideBranch),/COLD_EXPORT_SOURCE_PATH_MISSING/);
  assert.deepEqual(check(direct)[0].export_source_path.links,[toExport]);
  const projection={complete:true,nodes:[pivot,stagesAndExport[1],sink],links:[links[0],{...toExport,source:'stage-1'}]};
  assert.deepEqual(check(projection)[0].export_source_path.links,projection.links);
  for(const [type,ports] of [['transform.filter_data',[0,1]],['preprocessing.sampling',[0]]]){
   const selector=node('selector',type,ports);
   const selectorInput={...projection.links.at(-1),target:'selector'};
   const selectorOutput={...toExport,source:'selector'};
   const selected={complete:true,nodes:[...projection.nodes,selector],
    links:[links[0],selectorInput,selectorOutput]};
   for(const output of ports){
    const fromPort={...selected,links:[links[0],selectorInput,{...selectorOutput,output}]};
    const [proof]=check(fromPort);
    assert.equal(proof.output_port,output);
    assert.deepEqual(proof.export_source_path.links,fromPort.links);
   }
   const mixedInput={...selected,nodes:[...selected.nodes,node('prepared','imports.text')],
    links:[...selected.links,{...selectorInput,source:'prepared',input:1}]};
   assert.throws(()=>check(mixedInput),/COLD_EXPORT_SOURCE_PATH_MISSING/);
   const unsupported=ports.at(-1)+1;
   const wrongOutput={...selected,nodes:[...projection.nodes,{...selector,outputs:[...ports,unsupported]}],
    links:[links[0],selectorInput,{...selectorOutput,output:unsupported}]};
   assert.throws(()=>check(wrongOutput),/COLD_EXPORT_SOURCE_PATH_MISSING/);
  }
  assert.throws(()=>check(saved,names,[{...outputs[0],ordered:true}]),/COLD_EXPORT_SOURCE_PATH_MISSING/);
  const wrongPort={...direct,nodes:[{...pivot,outputs:[0,1]},sink],links:[{...toExport,output:1}]};
  assert.throws(()=>check(wrongPort),/COLD_EXPORT_SOURCE_PATH_MISSING/);
 }
 assert.throws(()=>check(saved,names.toReversed()),/COLD_OUTPUT_NOT_UNIQUELY_MATCHED/);
 if (required.length>1) {
  const wrongOrder=structuredClone(stagesAndExport);
  const first=required[0],last=required.at(-1);
  [wrongOrder[first].type,wrongOrder[last].type]=[wrongOrder[last].type,wrongOrder[first].type];
  assert.throws(()=>check({...saved,nodes:wrongOrder}),/COLD_EXPORT_SOURCE_PATH_MISSING/);
 }
 const [proof]=check(saved);
 assert.equal(proof.node.node_id,stagesAndExport.at(-2).ref.node_id);
 assert.deepEqual(proof.export_source_path.links,links);
 assert.deepEqual(required.map(i=>proof.export_source_path.nodes[i].type),required.map(i=>stages[i]));
});

test('missing or ambiguous export, connection, source and port refuse before output reading',()=>{
 for(const change of [g=>g.complete=false,g=>g.nodes.pop(),g=>g.nodes.push(node('second-export','exports.text',[])),
  g=>g.links.pop(),g=>g.links.push({...g.links[1]}),g=>g.links[1].input=1,
  g=>g.links[1].source='missing',g=>g.nodes.push({...g.nodes[1]}),
  g=>g.links[1].output=2,g=>g.links[1].output=-1,g=>g.links[1].output=0.5]){
  const g=graph();change(g);assert.throws(()=>resolveExportInput(g),/COLD_EXTRA_OR_MISSING_OUTPUT_NODE/);
 }
});

test('export from filter output 1 preserves the connected port for cold readback lookup',()=>{
 const g={complete:true,nodes:[node('filter','transform.filter_data',[0,1]),node('export','exports.text',[])],
  links:[{source:'filter',output:1,target:'export',input:0}]};
 const readback=actual('filter',1),binding=resolveExportInput(g);
 const [match]=matchExpectedOutputs([readback],[output],{exportInput:binding});
 assert.equal(match.output_port,1);
 assert.equal([readback].find(a=>a.node.node_id===match.node.node_id&&a.output_port===match.output_port),readback);
});

test('ordinary outputs retain type, label and port matching beside an export input',()=>{
 const binding=resolveExportInput(graph()),ordinary={...output,output_node_type:'transform.filter_data',output_node_label:'Original',output_port:0};
 const filter={...actual('filter',0),label:'Original'};
 assert.equal(matchExpectedOutputs([filter,actual('rename',1)],[ordinary,output],{exportInput:binding}).length,2);
 assert.throws(()=>matchExpectedOutputs([{...filter,label:'Wrong'},actual('rename',1)],[ordinary,output],{exportInput:binding}));
});

test('export_input follows saved input mapping order, never expected order or transient source layout',()=>{
 const binding=resolveExportInput(graph());
 const fields=[{name:'Code',source_name:'Code',type:'string'},{name:'Status',source_name:'Status',type:'integer'}];
 const a=actual('rename',1);a.data.schema=[{name:'Status',label:'Status',type:'integer'},{name:'Code',label:'Code',type:'string'}];
 a.data.sample=[[{type:'integer',is_null:false,value:'200'},{type:'string',is_null:false,value:'A'}]];
 const want={...output,column_order:'exact',columns:[{name:'Code',type:'string'},{name:'Status',type:'integer'}],rows:[{Code:'A',Status:200}]};
 const original=structuredClone(a);
 assert.throws(()=>matchExpectedOutputs([a],[want],{exportInput:binding}));
 assert.equal(matchExpectedOutputs([a],[want],{exportInput:{...binding,input_fields:fields}}).length,1);
 assert.deepEqual(a,original);
 for(const input_fields of [fields.toReversed(),fields.slice(1),[fields[0],fields[0]],fields.map(f=>({...f,source_name:'Other'})),fields.map(f=>({...f,type:'real'}))])
  assert.throws(()=>matchExpectedOutputs([a],[want],{exportInput:{...binding,input_fields}}));
 const missing=structuredClone(a);missing.data.row_count=0;missing.data.sample=[];
 assert.throws(()=>matchExpectedOutputs([missing],[want],{exportInput:{...binding,input_fields:fields}}));
 const wrong=structuredClone(a);wrong.data.sample[0][0].value='503';
 assert.throws(()=>matchExpectedOutputs([wrong],[want],{exportInput:{...binding,input_fields:fields}}));
 assert.throws(()=>matchExpectedOutputs([a],[{...want,output_node_type:a.type}],{exportInput:{...binding,input_fields:fields}}));
});

test('exact full export destination is additive and valid only on one export_input',()=>{
 const wrap=o=>({package_path:'/own/package.lgp',nodes:[],outputs:[o]});
 const wanted={...output,export_destination:'/own/revenue-ru.csv'};
 assert.equal(parseExpectedOutputs(wrap(wanted)).outputs[0].export_destination,wanted.export_destination);
 assert.equal(parseExpectedOutputs({package_path:'/own/package.lgp',nodes:[],...wanted}).outputs[0].export_destination,wanted.export_destination);
 for(const value of ['',null,undefined,42,'revenue-ru.csv','/own/../revenue-ru.csv','/own//revenue-ru.csv','/own/revenue-ru.csv\0'])
  assert.throws(()=>parseExpectedOutputs(wrap({...wanted,export_destination:value})),/EXPECTED_EXPORT_DESTINATION_INVALID/);
 assert.throws(()=>parseExpectedOutputs(wrap({...wanted,output_node_type:'transform.sorting'})),/EXPECTED_EXPORT_DESTINATION_INVALID/);
 assert.throws(()=>parseExpectedOutputs({...wrap(wanted),outputs:[wanted,{...wanted,export_destination:'/own/other.csv'}]}),/EXPECTED_EXPORT_INPUT_OPTIONS_INVALID/);
});

test('exact destination selects renamed report while the earlier s1 export remains legal',()=>{
 const g=graph();g.nodes.push(node('old-export','exports.text',[]));g.links.push({source:'filter',output:0,target:'old-export',input:0});
 const destination='/own/revenue-ru.csv',destinations=[{node_id:'old-export',destination:'/own/revenue.csv'},{node_id:'export',destination}];
 const binding=resolveExportInput(g,{destination,destinations});
 assert.equal(binding.node.ref.node_id,'rename');assert.equal(binding.output_port,1);
 assert.equal(matchExpectedOutputs([actual('rename',1)],[{...output,export_destination:destination}],{exportInput:binding}).length,1);
 for(const ds of [[],destinations.slice(1),[destinations[1],destinations[1]],
  destinations.map(d=>({...d,destination:'/other/revenue-ru.csv'})),destinations.map(d=>({...d,destination})),
  destinations.map(d=>({...d,destination:d.node_id==='export'?'/own/prefix-revenue-ru.csv':d.destination}))])
  assert.throws(()=>resolveExportInput(g,{destination,destinations:ds}),/COLD_EXTRA_OR_MISSING_OUTPUT_NODE/);
 assert.throws(()=>resolveExportInput(g),/COLD_EXTRA_OR_MISSING_OUTPUT_NODE/);
 const ordered=actual('rename',1);ordered.data.row_count=2;ordered.data.sample.push([{type:'string',is_null:false,value:'B'}]);
 const orderedWant={...output,rows:[{Code:'A'},{Code:'B'}],export_destination:destination};
 assert.equal(matchExpectedOutputs([ordered],[orderedWant],{exportInput:binding}).length,1);
 ordered.data.sample.reverse();assert.throws(()=>matchExpectedOutputs([ordered],[orderedWant],{exportInput:binding}),/COLD_OUTPUT_NOT_UNIQUELY_MATCHED/);
 for(const mutate of [d=>{d.schema[0].name='Wrong'},d=>{d.schema[0].label='Wrong'},d=>{d.schema[0].type='real'},d=>{d.sample[0][0].value='Wrong'},d=>{d.schema.push({...d.schema[0]})}]){
  const a=actual('rename',1);mutate(a.data);
  assert.throws(()=>matchExpectedOutputs([a],[{...output,export_destination:destination}],{exportInput:binding}),/COLD_OUTPUT_NOT_UNIQUELY_MATCHED/);
 }
});

test('exact destination selects CSV or Excel among mixed export types',()=>{
 for(const type of ['exports.text','exports.excel']){
  const g=graph();g.nodes.find(n=>n.ref.node_id==='export').type=type;
  g.nodes.push(node('input-lgd','exports.lgd',[]),node('result-lgd','exports.lgd',[]),
   node('other-export',type==='exports.text'?'exports.excel':'exports.text',[]));
  const destination='/own/report.csv',input_fields=[{name:'Code',source_name:'Code',type:'string'}];
  const destinations=[{node_id:'input-lgd',destination:'/own/input.lgd'},
   {node_id:'export',destination,input_fields},{node_id:'result-lgd',destination:'/own/result.lgd'},
   {node_id:'other-export',destination}];
  const binding=resolveExportInput(g,{type,destination,destinations});
  assert.equal(binding.export_node_id,'export');assert.equal(binding.node.ref.node_id,'rename');
  assert.equal(binding.output_port,1);assert.deepEqual(binding.input_fields,input_fields);
  assert.equal(matchExpectedOutputs([actual('rename',1)],[output],{exportInput:binding}).length,1);
  assert.throws(()=>resolveExportInput(g,{type,destination,destinations:[...destinations,destinations[1]]}),
   /COLD_EXTRA_OR_MISSING_OUTPUT_NODE/);
 }
});

test('two CSV exports still refuse a single observed destination beside LGD',()=>{
 const g=graph();g.nodes.push(node('second-export','exports.text',[]),node('lgd','exports.lgd',[]));
 const destination='/own/report.csv';
 for(const destinations of [
  [{node_id:'export',destination},{node_id:'lgd',destination:'/own/report.lgd'}],
  [{node_id:'export',destination},{node_id:'second-export',destination},{node_id:'lgd',destination:'/own/report.lgd'}],
 ])assert.throws(()=>resolveExportInput(g,{destination,destinations}),/COLD_EXTRA_OR_MISSING_OUTPUT_NODE/);
});

test('cold reveals only an unavailable owned body, preserving clipped-label selection guards',async()=>{
 const {observeExportDestinations}=await import('../static-source-proof.mjs');
 const {preparedGraphSelection}=await import('../../../packages/loginom-runtime/client/lib/node-graph-selection.mjs');
 for(const mode of ['body','label','hidden','foreign']){
  const ref={document_id:'doc',workflow_id:'wf',node_id:'export'},tid='MF;TF-1;Graph;Экспорт_выручки_с_русскими_заголовками';
  // head69/s8 cold journal: body (1188,140)56x104, label (1161,90)111x48;
  // canvas starts y=100, scrollTop=0. Both gesture centers were observed.
  const state={prepared_node_context:{...ref,verified:true,surface:'graph',locked:false,tid},wizard:{status:'absent'},ui:{masks:[],dialogs:[],elements:[
   {tid,ref:'body',graph_node:{part:'body'},bounding_box:{x:1188,y:140,width:56,height:104},allowed_actions:['click'],interaction:{state:'point_observed'}},
   {tid:tid+';Label;Label',ref:'label',graph_node:{part:'label'},bounding_box:{x:1161,y:90,width:111,height:48},allowed_actions:['click'],interaction:{state:'point_observed'}}]}};
  if(mode!=='body')state.ui.elements[0].interaction.state='outside_viewport';
  if(mode==='hidden')state.ui.elements[1].interaction.state='outside_viewport';
  if(mode==='foreign')state.prepared_node_context.node_id='foreign';
  let reveals=0,selected=0;
  const channel={observe:async()=>structuredClone(state),revealGraphNode:async options=>{assert.deepEqual(options,{target:'body'});reveals++;if(mode==='hidden')state.ui.elements[0].interaction.state='point_observed';}};
  const helpers={selectPreparedGraphNode:async(c,s)=>{assert.equal(preparedGraphSelection(s).ref,mode==='label'?'label':'body');selected++;throw Error('SELECTION_REACHED');}};
  const result=observeExportDestinations({load:async()=>helpers,graph:{nodes:[{type:'exports.text',ref}]},channelFor:()=>channel});
  await assert.rejects(result,mode==='foreign'?/export selection owner/:/SELECTION_REACHED/);
  assert.equal(reveals,['foreign','body'].includes(mode)?0:1);assert.equal(selected,mode==='foreign'?0:1);
 }
});

test('cold avoids visible export reveal and waits for stable owned settings after selection',async()=>{
 const {observeExportDestinations}=await import('../static-source-proof.mjs');
 const ref={document_id:'doc',workflow_id:'wf',node_id:'export'},tid='MF;TF-1;Graph;Итоговый_CSV';
 for(const initialSetting of [false,true]){
  const state={prepared_node_context:{...ref,verified:true,surface:'graph',locked:false,tid},wizard:{status:'absent'},
   dom_epoch:{document:'dom',revision:1},active_identity:'Scenario',workflow_navigation:{status:'observed',path:[{label:'Scenario'}]},
   ui:{dialogs:[],masks:[],elements:[{tid,ref:'body',graph_node:{part:'body'},allowed_actions:['click'],interaction:{state:'point_observed'}}]}};
  const setting={tid:tid+';Setting',ref:'setting',allowed_actions:['begin_wizard'],interaction:{state:'point_observed'}};
  if(initialSetting)state.ui.elements.push(setting);
  let settled=false;
  const channel={revealGraphNode:async()=>{throw Error('visible export must not reveal: delayed bg-mask-message replaces SVG');},
   observe:async o=>{
    if(o.condition==='cold export settings settled'){
     const masked=structuredClone(state);masked.ui.masks=[{kind:'busy',target_tid:'MF;TF-1;ModelForm',class_name:'bg-mask-message'}];
     assert.equal(o.ready(masked),false);
     const hidden=structuredClone(state);hidden.ui.elements.at(-1).interaction.state='point_not_observed';assert.equal(o.ready(hidden),false);
     const foreign=structuredClone(state);foreign.prepared_node_context.node_id='other';assert.equal(o.ready(foreign),false);
     assert.equal(typeof o.confirmIdentity,'function');
     const before=structuredClone(o.confirmIdentity(state));state.dom_epoch.revision++;state.ui.elements.at(-1).ref='fresh-setting';
     assert.notDeepEqual(o.confirmIdentity(state),before);settled=true;
    }
    assert.ok(o.ready(state),o.condition);return structuredClone(state);
   }};
  const helpers={selectPreparedGraphNode:async()=>{if(!initialSetting)state.ui.elements.push(structuredClone(setting));},
   openPreparedWizard:async()=>{assert.ok(settled);throw Error('SETTLED_OPEN_REACHED');}};
  await assert.rejects(observeExportDestinations({load:async()=>helpers,graph:{nodes:[{type:'exports.text',ref}]},channelFor:()=>channel}),/SETTLED_OPEN_REACHED/);
 }
});

test('cold reveals a partially visible export before its offscreen Setting and rechecks the fresh owner',async()=>{
 const {observeExportDestinations}=await import('../static-source-proof.mjs');
 const {selectPreparedGraphNode}=await import('../../../packages/loginom-runtime/client/lib/node-graph-selection.mjs');
 for(const fault of [null,'foreign-after-reveal','unknown-reveal']){
  const ref={document_id:'doc',workflow_id:'wf',node_id:'export'},tid='MF;TF-1;Graph;Итоговый_CSV_UTF-8',actions=[];
  const state={prepared_node_context:{...ref,verified:true,surface:'graph',locked:false,tid},wizard:{status:'absent'},
   active_identity:'Scenario',workflow_navigation:{status:'observed',path:[{label:'Scenario'}]},ui:{masks:[],dialogs:[],elements:[
    {tid,ref:'old-body',graph_node:{part:'body'},bounding_box:{x:1256,y:214,width:42,height:78},
     allowed_actions:['click'],interaction:{state:'point_observed',point:{x:1268,y:253}}},
    {tid:tid+';Setting',ref:'setting',bounding_box:{x:1278,y:234,width:18,height:18},
     allowed_actions:['begin_wizard'],interaction:{state:'point_not_observed'}}]}};
  const channel={
   observe:async o=>{
    if(actions.includes('reveal')&&o.condition==='cold exact export selection'){
     const masked=structuredClone(state);masked.ui.masks=[{kind:'busy',target_tid:'MF;TF-1;ModelForm',class_name:'bg-mask-message'}];
     assert.equal(o.ready(masked),false);assert.equal(typeof o.confirmIdentity,'function');
     const stale=structuredClone(state);stale.ui.elements[0].ref='old-body';
     assert.notDeepEqual(o.confirmIdentity(state),o.confirmIdentity(stale));
    }
    assert.ok(o.ready(state),o.condition);actions.push('observe');return structuredClone(state);
   },
   revealGraphNode:async options=>{
    assert.deepEqual(options,{target:'body'});actions.push('reveal');
    if(fault==='unknown-reveal')throw Error('unknown reveal effect');
    state.ui.elements[0].ref='fresh-body';state.ui.elements[0].bounding_box.x=1100;
    state.ui.elements[1].bounding_box.x=1122;state.ui.elements[1].interaction={state:'point_observed',point:{x:1131,y:243}};
    if(fault==='foreign-after-reveal')state.prepared_node_context.node_id='foreign';
   },
   perform:async o=>{
    assert.equal(o.initialObservation.ui.elements[0].ref,state.ui.elements[0].ref);assert.ok(o.ready(state));
    assert.deepEqual(o.resolve(state),{verb:'click',ref:state.ui.elements[0].ref});actions.push('select');
    return {status:'SUCCEEDED',cleanup_complete:true,output:structuredClone(state)};
   }};
  const helpers={selectPreparedGraphNode,openPreparedWizard:async()=>{
   assert.equal(state.ui.elements[1].interaction.state,'point_observed','Setting must have an observed point before opening');
   actions.push('open');throw Error('OWNED_OPEN_REACHED');
  }};
  await assert.rejects(observeExportDestinations({load:async()=>helpers,graph:{nodes:[{type:'exports.text',ref}]},channelFor:()=>channel}),
   fault==='foreign-after-reveal'?/export selection owner/:fault==='unknown-reveal'?/unknown reveal effect/:/OWNED_OPEN_REACHED/);
  assert.equal(actions.filter(a=>a==='reveal').length,1);
  assert.equal(actions.filter(a=>a==='select').length,fault?0:1);
  assert.equal(actions.filter(a=>a==='open').length,fault?0:1);
  if(!fault)assert.deepEqual(actions.slice(0,5),['observe','reveal','observe','select','observe']);
 }
});

test('cold observes both destinations through cancelled owned wizards without exporting or saving',async()=>{
 const {observeExportDestinations}=await import('../static-source-proof.mjs');
 const owner=id=>({document_id:'doc',workflow_id:'wf',node_id:id,verified:true,surface:'wizard'});
 const g=graph();g.workflow_ref={workflow_id:'wf'};g.nodes.push(node('old-export','exports.text',[]));
 for(const n of g.nodes)Object.assign(n.ref,{document_id:'doc',workflow_id:'wf'});
 for(const startParameters of [false,true])for(const includeInputFields of [false,true])for(const fault of includeInputFields?[null,'cleanup','mapping-owner','mapping-source','mapping-incomplete']:[null,'foreign','missing','cleanup']){
  const actions=[],channels=new Map();
  const channelFor=ref=>{
   let stage=null;const c={ref,setStage:s=>{stage=s},revealGraphNode:async()=>actions.push(['reveal',ref.node_id]),
    openInputPort:async port=>{assert.equal(port,0);actions.push(['open-input',ref.node_id]);stage='input_mapping';},
    observe:async o=>{const s={prepared_node_context:{...owner(ref.node_id),surface:stage?'wizard':'graph',tid:'graph;'+ref.node_id},wizard:stage?{status:'observed',stage,root_tid:'wizard'}:{status:'absent'},
     active_identity:'Scenario',workflow_navigation:{status:'observed',path:[{label:'Scenario'}]},ui:{masks:[],dialogs:[],elements:[{tid:'graph;'+ref.node_id,ref:'body',graph_node:{part:'body'},interaction:{state:'point_observed'}},{tid:'graph;'+ref.node_id+';Setting',ref:'setting',allowed_actions:['begin_wizard'],interaction:{state:'point_observed'}},{tid:'wizard;btnNext',ref:'Next',allowed_actions:['wizard_step']}]},
     node_mapping:{verified:true,inventory_complete:fault!=='mapping-incomplete',source_identity_verified:true,settings_applied:false,mapping_wizard:'TuneDataSourceMappingWizard',
      node_context:{...owner(fault==='mapping-owner'?'other':ref.node_id),input_port:{port:0}},
      source_fields:[{name:'Code',type:'string',record_id:'source',field_id:'0'}],
      target_fields:[{index:0,name:'Code',type:'string',source:{name:'Code',type:'string',record_id:fault==='mapping-source'?'foreign':'source',field_id:'0'}}]}};
     assert.ok(o.ready(s),o.condition);return s;},
    perform:async o=>{const s={wizard:{stage,root_tid:'wizard'},ui:{elements:['Next','Prev'].map(b=>({tid:'wizard;btn'+b,ref:b,allowed_actions:['wizard_step']}))}};assert.ok(o.ready(s));
     const a=o.resolve(s);assert.equal(a.verb,'wizard_step');assert.equal(a.expected_stage,stage==='input_mapping'?'text_export_params':'input_mapping');actions.push([a.ref==='Next'?'next':'prev',ref.node_id]);stage=a.expected_stage;}};
   channels.set(ref.node_id,c);return c;
  };
  const helpers={openPreparedWizard:async c=>{actions.push(['open',c.ref.node_id]);c.setStage(startParameters?'text_export_params':'input_mapping')},
   closePreparedWizard:async c=>{actions.push(['cancel',c.ref.node_id]);c.setStage(null);return {verified:fault!=='cleanup',settings_applied:false}},
   selectPreparedGraphNode:async c=>actions.push(['select',c.ref.node_id]),makeTextExportContextCode:b=>b};
  const load=async()=>helpers,execute=async b=>({verified:fault!=='missing',stage:'text_export_params',settings_applied:false,
   node_context:owner(fault==='foreign'?'other':b.node.node_id),values:{destination:{value:b.node.node_id==='export'?'/own/revenue-ru.csv':'/own/revenue.csv'}}});
  const result=observeExportDestinations({load,graph:g,channelFor,execute,includeInputFields});
  if(fault)await assert.rejects(result,/COLD_SOURCE/);
  else assert.deepEqual(await result,includeInputFields?['export','old-export'].map(node_id=>({node_id,input_fields:[{name:'Code',source_name:'Code',type:'string'}]}))
   :[{node_id:'export',destination:'/own/revenue-ru.csv'},{node_id:'old-export',destination:'/own/revenue.csv'}]);
  assert.equal(actions.filter(a=>['open','open-input'].includes(a[0])).length,actions.filter(a=>a[0]==='cancel').length);
  assert.ok(actions.every(a=>['reveal','select','open','open-input','next','cancel'].includes(a[0])));
  if(includeInputFields)assert.ok(actions.every(a=>!['open','next'].includes(a[0])));
 }
});

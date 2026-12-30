import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {makeSamplingExpected,observeSamplingColdMapping} from '../sampling-modes.mjs';

for(const partition of [false,true])for(const mode of ['stratified','biased'])for(const port of partition?[0,1,2]:[0])
test(`${partition?'data_partition':'sampling'} ${mode} port ${port}: cold observes native autosync order and cancels without applying settings`,async()=>{
 const slug=partition?'preprocessing-datapartition':'preprocessing-sampling';
 const proposal=JSON.parse(await readFile(new URL(`../../../docs/node-development/nodes/${slug}/acceptance/modes/expected.json`,import.meta.url),'utf8'));
 const expected=makeSamplingExpected(proposal,mode,'/test/sample.lgp');
 const node={document_id:'doc',workflow_id:'flow',node_id:'sample'};
 const columns=expected.outputs[port].columns.toReversed().map(({name,type})=>({name,type}));
 const mapping={verified:true,inventory_complete:true,source_identity_verified:false,autosync:true,source_fields:[],
  node_context:{...node,output_port:{direction:'output',port}},
  target_fields:columns.map(c=>({...c,source:null,inherited:false,excluded:false}))};
 const load=async()=>({showMissingValuesMappingTable:async()=>{},
  closePreparedWizard:async()=>({verified:true,cleanup_complete:true,settings_applied:false})});
 const observe=observation=>{
  const channel={openOutputPort:async p=>assert.equal(p,port),observe:async o=>{
   assert.equal(o.readMappings,true);assert.ok(o.ready({node_mapping:observation}));return {node_mapping:observation};
  }};
  return observeSamplingColdMapping({load,channel,node,port,expected});
 };
 const proof=await observe(mapping);
 assert.deepEqual(proof.columns,columns);
 assert.equal(proof.autosync,true);
 assert.equal(proof.cleanup_complete,true);
 assert.equal(proof.settings_applied,false);
 for(const [mutate,error] of [
  [m=>m.target_fields.pop(),/SAMPLING_NATIVE_FIELDS/],
  [m=>m.target_fields.find(f=>f.name==='Value').type='string',/SAMPLING_NATIVE_FIELDS/],
  [m=>m.source_fields.push({name:'Class'}),/SAMPLING_MAPPING_OWNER/],
  [m=>m.target_fields[0].source='Class',/SAMPLING_MAPPING_OWNER/],
  [m=>m.target_fields[0].excluded=true,/SAMPLING_MAPPING_OWNER/],
  [m=>m.target_fields[0].inherited=true,/SAMPLING_MAPPING_OWNER/],
  [m=>m.node_context.output_port.port=99,/SAMPLING_MAPPING_OWNER/],
 ]){
  const bad=structuredClone(mapping);mutate(bad);
  await assert.rejects(observe(bad),error);
 }
});

for(const partition of [false,true])test(`${partition?'partition':'sampling'} cold reselects and reactivates after Cancel before reading`,async()=>{
 const source=await readFile(new URL('../cold-check.mjs',import.meta.url),'utf8');
 const body=source.slice(source.indexOf('  const types=new Set'),source.indexOf('  const matched=correspondence.map'));
 const run=new (Object.getPrototypeOf(async function(){}).constructor)('f','with(f){'+body+'return correspondence;}');
 const node={document_id:'doc',workflow_id:'flow',node_id:'sample'},target={ref:node,type:partition?'preprocessing.data_partition':'preprocessing.sampling',label:'sample'};
 const columns=[{name:'RowID',label:'RowID',type:'integer'}],calls=[],ports=partition?[0,1,2]:[0];let active=false,selected=false,materialized=false,sequence=0;
 const result=await run({sampling:{sample_rows:20},samplingBaseline:{},expectedOutputs:ports.map(output_port=>({output_node_type:target.type,output_port,rows:[]})),
  expected:{nodes:[{type:target.type}]},graph:{nodes:[target]},saved:{path:'/own/sample.lgp'},prepared:{document_id:'doc',workflow_ref:{}},
  origin:'https://app.loginom.ai',multiple:true,load:async()=>({}),channelFor:()=>({}),execute:async()=>({}),record:async()=>{},
  session:'cold',createNodeProcedure:()=>({}),createNodeExecutionProcedure:()=>({}),withBrowserReceipt:()=>'',performColdNodeAction:async()=>{},
  coldProcessObservation:()=>({execute:async()=>{},observe:async()=>{}}),staticSources:undefined,
  selectColdOutputReads:()=>[{node:target,ports:ports.map(port=>({port}))}],
  runColdExecution:async()=>{calls.push('execute');active=selected=materialized=true;return {status:'completed',verified:true,owner_verified:true,execution_id:String(++sequence)};},
  observeSamplingColdMapping:async({port})=>{assert.ok(materialized,'definition needs activation');calls.push('definition'+port);active=selected=false;return {verified:true};},
  openNewOutputTable:async()=>{assert.ok(selected,partition?'Requested output is not active':'Requested output port missing');assert.ok(active,'Requested output is not active');return {table:{}};},configureTablePrecision:async()=>({fields:columns.map(c=>({...c,key:c.name}))}),
  prepareTableRead:async()=>({}),readTableOutputPages:async()=>{calls.push('read');return {schema:columns,sample:[]};},decodeTableOutput:raw=>raw,
  returnFromOutputTable:async()=>{},writeFile:async()=>{},join:()=>'',args:{output:''},config:{},loginPassword:'',exportCsv:undefined,state:{},
  checkSamplingCold:(_expected,actual)=>{assert.equal(actual.length,2*ports.length);assert.ok(actual.every(r=>r.sampling_mapping.verified));assert.deepEqual([...new Set(actual.map(r=>r.execution.execution_id))],['2','4']);return {correspondence:[{node,output_port:0}]};}});
 assert.equal(result.length,1);
 const round=['execute',...ports.map(p=>'definition'+p),'execute',...ports.map(()=>'read')];
 assert.deepEqual(calls,[...round,...round]);
});

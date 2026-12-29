import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {makeSamplingExpected,parseSamplingExpected,checkSamplingMain,checkSamplingCold,checkSamplingGraph,observeSamplingColdMapping} from '../sampling-modes.mjs';
import {parseExpectedOutputs,matchExpectedOutputs} from '../expected-outputs.mjs';

const proposal=slug=>JSON.parse(readFileSync(new URL('../../../docs/node-development/nodes/'+slug+'/acceptance/modes/expected.json',import.meta.url)));
function fixture(partition=false,mode='random',relaxed=false){
 const p=proposal(partition?'preprocessing-datapartition':'preprocessing-sampling');
 const expected=makeSamplingExpected(p,mode,'/test/sample.lgp'),source=p.source.rows;
 const train=relaxed?source.slice(0,3).reverse():[...source.slice(0,4),...source.slice(10,14)],held=relaxed?source.slice(0,2):[...source.slice(4,6),...source.slice(14,16)];
 const combined=relaxed?source.slice(8,13).map(r=>({IsTestSet:false,...r})):[...train.map(r=>({IsTestSet:false,...r})),...held.map(r=>({IsTestSet:true,...r}))];
 const tables=partition?[combined,train,held]:[train];
 const actual=['first','second'].flatMap(execution_id=>expected.outputs.map((want,i)=>({
  node:{document_id:'doc',workflow_id:'flow',node_id:'sample'},type:p.node_type,output_port:want.output_port,execution:{status:'completed',execution_id},
  sampling_mapping:{verified:true,node:{document_id:'doc',workflow_id:'flow',node_id:'sample'},port:want.output_port,
   columns:want.columns.map(({name,type})=>({name,type})),cleanup_complete:true,settings_applied:false},
  data:{port:want.output_port,fresh:true,freshness_basis:'completed_execution_port_source',execution_id,
   schema:want.columns.map((c,index)=>({index,name:c.name,label:'free '+c.name,type:c.type})),
   row_count:tables[i].length,sample_complete:true,precision:{numbers_verified:true},
   sample:tables[i].map(r=>want.columns.map(c=>({type:c.type,value:c.type==='integer'?String(r[c.name]):r[c.name],is_null:false})))}})));
 const replies=['first','second'].map(execution_id=>({status:'SUCCEEDED',node:{node_id:'sample'},cleanup_complete:true,
  execution:{status:'completed',execution_id},configuration:{readback:{kind:partition?'data_partition':'sampling',mode,seed:42,
   counts:Object.values(expected.sampling_modes.requested_sizes),test_priority:false,strata_fields:mode==='stratified'?['Class']:[],bias_field:'Class',bias_factors:[{value:'A',factor:0.4},{value:'B',factor:1}],
}},
  output:{ports:actual.filter(r=>r.execution.execution_id===execution_id).map(r=>r.data)}}));
 const csvs=[0,1].flatMap(()=>expected.outputs.map((want,i)=>[want.columns.map(c=>c.name),...tables[i].map(r=>want.columns.map(c=>String(r[c.name])))]));
 return {expected,actual,replies,csvs};
}
for(const partition of [false,true])for(const mode of ['random','stratified','biased'])test(`${partition?'partition':'sampling'} ${mode}: independent repeats, exact types/values, CSV and cold`,()=>{
 const {expected,actual,replies,csvs}=fixture(partition,mode);
 assert.equal(parseSamplingExpected(expected).sample_rows,20);
 const baseline=checkSamplingMain(expected,[{output:{outcome:replies}},...replies],csvs);
 const cold=structuredClone(actual);cold.forEach(r=>r.execution.execution_id='cold-'+r.execution.execution_id);
 const result=checkSamplingCold(expected,cold,baseline);
 assert.deepEqual(result.evidence.repeat_execution_ids,['cold-first','cold-second']);
 assert.equal(result.correspondence.length,partition?3:1);
});
test('proposal remains rejected by stock parser; ordinary exact expectations retain matching and failures',()=>{
 assert.throws(()=>parseExpectedOutputs({...proposal('preprocessing-sampling'),package_path:'/test/x.lgp'}),/EXPECTED_SHAPE_INVALID/);
 const {expected,actual}=fixture();
 const exact={package_path:expected.package_path,nodes:expected.nodes,outputs:[{...expected.outputs[0],rows:[1,2,3,4,11,12,13,14].map(i=>expected.sampling_modes.source[i-1])}]};
 assert.equal(matchExpectedOutputs([actual[0]],parseExpectedOutputs(exact).outputs).length,1);
 exact.outputs[0].rows[0].Value=999;
 assert.throws(()=>matchExpectedOutputs([actual[0]],parseExpectedOutputs(exact).outputs));
 assert.throws(()=>makeSamplingExpected(proposal('preprocessing-sampling'),'uniform','/test/x.lgp'),/GROUP_SIZES_INVALID/);
});
test('random decision 1 accepts variable sizes, source ordering and independent partition subsets',()=>{
 for(const partition of [false,true]){
  const f=fixture(partition,'random',true),baseline=checkSamplingMain(f.expected,f.replies,f.csvs);
  assert.equal(checkSamplingCold(f.expected,f.actual,baseline).evidence.relations,false);
 }

});
test('invariants reject missing or conflicting executions, foreign rows, values/types, repeat ordering, CSV and cleanup',()=>{
 const mutations=[
  f=>f.replies.pop(),
  f=>f.replies[1].execution.execution_id='first',
  f=>f.replies[0].output.ports[0].sample[0][0].value='999',
  f=>f.replies[0].output.ports[0].sample[0][2].value='999',
  f=>f.replies[0].output.ports[0].sample[0][2].type='string',
  f=>f.replies[0].output.ports[0].sample.reverse(),
  f=>f.replies[0].output.ports[0].schema.reverse(),
  f=>f.replies[0].output.ports[0].sample[0]=structuredClone(f.replies[0].output.ports[0].sample[1]),
  f=>f.replies[0].output.ports[0].sample_complete=false,
  f=>f.replies[0].output.ports[0].precision.numbers_verified=false,
  f=>f.replies[0].output.ports[0].execution_id='foreign',
  f=>f.replies[0].cleanup_complete=false,
  f=>f.replies[0].configuration.readback.seed=43,
  f=>f.csvs[1][1][2]='wrong',
  f=>f.csvs.pop(),
 ];
 for(const mutate of mutations){const f=fixture();mutate(f);assert.throws(()=>checkSamplingMain(f.expected,f.replies,f.csvs));}

});
test('partition requires complete ports and repeated values/flags; cold must match main',()=>{
 const f=fixture(true),baseline=checkSamplingMain(f.expected,f.replies,f.csvs);
 for(const mutate of [a=>a[0].data.sample[0][0].value=true,a=>a.splice(1,1),
  a=>a[2].data.sample[0]=structuredClone(a[1].data.sample[0]),a=>a[0].node.node_id='other',
  a=>a[0].execution.status='running',a=>a[3].data.sample.reverse()]){
  const bad=structuredClone(f.actual);mutate(bad);assert.throws(()=>checkSamplingCold(f.expected,bad,baseline));
 }
 assert.throws(()=>checkSamplingCold(f.expected,f.actual,{...baseline,node_id:'foreign'}),/COLD_BASELINE_IDENTITY/);
 const changed=structuredClone(baseline);changed.ports[0].rows[0].Value=999;
 assert.throws(()=>checkSamplingCold(f.expected,f.actual,changed),/COLD_MAIN_MISMATCH/);
});
test('cold graph requires direct source, own target identity and no substitute transformation',()=>{
 const f=fixture(),baseline=checkSamplingMain(f.expected,f.replies,f.csvs);
 const graph={complete:true,nodes:[{type:'imports.text',ref:{node_id:'in'}},{type:'preprocessing.sampling',ref:{node_id:'sample'}},{type:'exports.text',ref:{node_id:'out'}}],
  links:[{source:'in',target:'sample',input:0,output:0},{source:'sample',target:'out',input:0,output:0}]};
 assert.equal(checkSamplingGraph(f.expected,graph,baseline),true);
 const reopened=structuredClone(graph);reopened.nodes[1].ref.node_id='reopened';
 assert.throws(()=>checkSamplingGraph(f.expected,reopened,baseline),error=>error.message.includes('"node_id":"reopened"')&&error.message.includes('"main_node_id":"sample"'));
 for(const mutate of [g=>g.complete=false,g=>g.nodes.push({type:'programming.javascript',ref:{node_id:'js'}}),g=>g.links[0].source='out',g=>g.links[1].output=1]){
  const bad=structuredClone(graph);mutate(bad);assert.throws(()=>checkSamplingGraph(f.expected,bad,baseline));
 }
});
for(const partition of [false,true])for(const type of ['bg-vendor-icon-modelvariables','variables.user'])test(`${partition?'partition':'sampling'} cold admits ${type} only without tabular ports or links`,()=>{
 const f=fixture(partition,'stratified'),baseline=checkSamplingMain(f.expected,f.replies,f.csvs);
 // LAB-915 main-extract.jsonl:1: the built-in service exists before Import,
 // with empty tabular ports and no links; cold.stderr:5 lists it as variables.user.
 const graph={complete:true,nodes:[{type:'imports.text',ref:{node_id:'in'}},{type:f.expected.sampling_modes.node_type,ref:{node_id:'sample'}},
  ...f.expected.outputs.map((o,i)=>({type:'exports.text',ref:{node_id:'out-'+i}})),
  {type,ref:{node_id:'variables'},inputs:[],outputs:[]}],
  links:[{source:'in',target:'sample',input:0,output:0},...f.expected.outputs.map((o,i)=>({source:'sample',target:'out-'+i,input:0,output:o.output_port}))]};
 const service=graph.nodes.at(-1);
 assert.equal(checkSamplingGraph(f.expected,graph,baseline),true);
 for(const mutate of [g=>g.nodes.at(-1).inputs.push(0),g=>g.nodes.at(-1).outputs.push(0),
  g=>delete g.nodes.at(-1).inputs,g=>delete g.nodes.at(-1).outputs,
  g=>g.links.push({source:'variables',target:'sample',input:0,output:0}),
  g=>g.links.push({source:'sample',target:'variables',input:0,output:0}),
  ...['bg-vendor-icon-modelvariables','variables.user'].map(type=>g=>g.nodes.push({...service,type,ref:{node_id:'variables-2'}}))]){
  const bad=structuredClone(graph);mutate(bad);assert.throws(()=>checkSamplingGraph(f.expected,bad,baseline),/SAMPLING_GRAPH_SERVICE/);
 }
});
test('cold native and Table permutations require independently verified field names and types',()=>{
 const f=fixture(true),baseline=checkSamplingMain(f.expected,f.replies,f.csvs),cold=structuredClone(f.actual);
 for(const r of cold){
  const order=r.output_port===0?[0,2,1,3]:[1,0,2];
  r.data.schema=order.map((i,index)=>({...r.data.schema[i],index}));
  r.data.sample=r.data.sample.map(row=>order.map(i=>row[i]));
  r.sampling_mapping.columns.reverse();
 }
 assert.equal(checkSamplingCold(f.expected,cold,baseline).evidence.native_definition_verified,true);
 for(const mutate of [r=>delete r.sampling_mapping,r=>r.sampling_mapping.settings_applied=true,
  r=>r.sampling_mapping.node.node_id='foreign',r=>r.sampling_mapping.columns[0].name='foreign',r=>r.sampling_mapping.port=99,
  r=>r.data.schema[1].name='unknown',r=>r.data.sample[0][2].type='string']){
  const bad=structuredClone(cold);mutate(bad[0]);assert.throws(()=>checkSamplingCold(f.expected,bad,baseline));
 }
});
test('cold output definition uses owned port, complete native schema and verified cancellation without applying settings',async()=>{
 for(const port of [0,1,2])for(const fault of ['', 'order','excluded','owner','port','source','cancel']){
  const f=fixture(true),node=f.actual[0].node,want=f.expected.outputs[port];
  const mapping={verified:true,inventory_complete:true,source_identity_verified:true,node_context:{...node,output_port:{direction:'output',port}},
   target_fields:want.columns.map(c=>({...c,excluded:false}))};
  if(fault==='order')mapping.target_fields[0].name='foreign';
  if(fault==='excluded')mapping.target_fields[0].excluded=true;
  if(fault==='owner')mapping.node_context.node_id='foreign';
  if(fault==='port')mapping.node_context.output_port.port=99;
  if(fault==='source')mapping.source_identity_verified=false;
  const calls=[],channel={openOutputPort:async p=>calls.push(p),observe:async o=>{assert.equal(o.readMappings,true);assert.ok(o.ready({node_mapping:mapping}));return {node_mapping:mapping};}};
  const load=async()=>({showMissingValuesMappingTable:async c=>{assert.equal(c,channel);calls.push('table');},
   closePreparedWizard:async c=>{assert.equal(c,channel);calls.push('cancel');return {verified:true,cleanup_complete:true,settings_applied:fault==='cancel'};}});
  const result=observeSamplingColdMapping({load,channel,node,port,expected:f.expected});
  if(fault)await assert.rejects(result,/SAMPLING_/);
  else assert.deepEqual((await result).columns,want.columns.map(({name,type})=>({name,type})));
  assert.deepEqual(calls,[port,'table','cancel']);
 }
});
test('stratified enforces cardinality, class quotas, port relations and frozen definition order',()=>{
 for(const partition of [false,true]){
  const bad=fixture(partition,'stratified',true);
  assert.throws(()=>checkSamplingMain(bad.expected,bad.replies,bad.csvs),/ROW_COUNT/);
  const f=fixture(partition,'stratified'),baseline=checkSamplingMain(f.expected,f.replies,f.csvs);
  const cold=structuredClone(f.actual);cold[0].sampling_mapping.columns.reverse();
  cold[0].sampling_mapping.autosync=false;
  assert.throws(()=>checkSamplingCold(f.expected,cold,baseline),/COLD_MAPPING_PROOF/);
 }
 const f=fixture(false,'stratified');
 for(const r of f.replies)r.output.ports[0].sample=f.expected.sampling_modes.source.slice(0,8).map(row=>f.expected.outputs[0].columns.map(c=>({type:c.type,value:c.type==='integer'?String(row[c.name]):row[c.name],is_null:false})));
 assert.throws(()=>checkSamplingMain(f.expected,f.replies,f.csvs),/CLASS_QUOTA/);
 const p=fixture(true,'stratified');
 for(const r of p.replies)r.output.ports[0].sample[0][0].value=true;
 assert.throws(()=>checkSamplingMain(p.expected,p.replies,p.csvs),/COMBINED_RELATION/);
});
test('stratified cold compares native autosync columns by name and type',()=>{
 const {expected,actual,replies,csvs}=fixture(false,'stratified');
 const baseline=checkSamplingMain(expected,replies,csvs);
 const cold=structuredClone(actual),order=[1,0,2];
 for(const r of cold){
  r.sampling_mapping.autosync=true;
  r.sampling_mapping.columns=order.map(i=>r.sampling_mapping.columns[i]);
  r.data.schema=order.map((i,index)=>({...r.data.schema[i],index}));
  r.data.sample=r.data.sample.map(row=>order.map(i=>row[i]));
 }
 const {evidence}=checkSamplingCold(expected,cold,baseline);
 assert.deepEqual(evidence.output_definitions[0].columns,[
  {name:'Class',type:'string'},{name:'RowID',type:'integer'},{name:'Value',type:'integer'},
 ]);
 for(const mutate of [columns=>columns.pop(),columns=>columns[0].type='integer']){
  const bad=structuredClone(cold);mutate(bad[0].sampling_mapping.columns);
  assert.throws(()=>checkSamplingCold(expected,bad,baseline),/COLD_MAPPING_PROOF/);
 }
});
test('biased accepts variable sizes and quotas but requires the observed factors',()=>{
 for(const partition of [false,true]){
  const f=fixture(partition,'biased',true),baseline=checkSamplingMain(f.expected,f.replies,f.csvs);
  assert.equal(checkSamplingCold(f.expected,f.actual,baseline).evidence.relations,false);
  const cold=structuredClone(f.actual);
  cold[0].sampling_mapping.autosync=true;
  cold[0].sampling_mapping.columns.reverse();
  assert.throws(()=>checkSamplingCold(f.expected,cold,baseline),/COLD_MAPPING_PROOF/);
  f.replies[0].configuration.readback.bias_factors[0].factor=0.5;
  assert.throws(()=>checkSamplingMain(f.expected,f.replies,f.csvs),/BIAS_CHANGED/);
 }
});

test('cold admits the complete frozen categorical definition without claiming native source links',async()=>{
 for(const mode of ['stratified','biased','random']){
  const f=fixture(false,mode),node=f.actual[0].node,want=f.expected.outputs[0];
  const mapping={verified:true,inventory_complete:true,source_identity_verified:false,autosync:false,source_fields:[],
   node_context:{...node,output_port:{direction:'output',port:0}},
   target_fields:want.columns.map(c=>({...c,excluded:false,inherited:false,source:null}))};
  const channel={openOutputPort:async()=>{},observe:async o=>{assert.ok(o.ready({node_mapping:mapping}));return {node_mapping:mapping};}};
  const load=async()=>({showMissingValuesMappingTable:async()=>{},closePreparedWizard:async()=>({verified:true,cleanup_complete:true,settings_applied:false})});
  const run=()=>observeSamplingColdMapping({load,channel,node,port:0,expected:f.expected});
  if(mode==='random'){await assert.rejects(run(),/MAPPING_OWNER/);continue;}
  assert.deepEqual((await run()).columns,want.columns.map(({name,type})=>({name,type})));
  for(const mutate of [m=>m.source_fields.push({name:'foreign'}),m=>m.target_fields[0].inherited=true]){
   const before=structuredClone(mapping);mutate(mapping);await assert.rejects(run(),/MAPPING_OWNER/);Object.assign(mapping,before);
  }
  if(mode==='biased'){mapping.autosync=true;await assert.rejects(run(),/MAPPING_OWNER/);}
 }
});

for(const partition of [false,true])test('uniform complete membership, repeat, group settings, CSV and cold '+partition,()=>{
 const f=fixture(partition,'stratified');
 f.expected.sampling_modes.mode='uniform';f.expected.sampling_modes.group_size_rows=partition?[1,1]:[1];
 for(const r of f.replies)Object.assign(r.configuration.readback,{mode:'uniform',group_size_rows:partition?[1,1]:[1]});
 const baseline=checkSamplingMain(f.expected,f.replies,f.csvs);
 assert.equal(checkSamplingCold(f.expected,f.actual,baseline).evidence.relations,true);
 const cold=structuredClone(f.actual);
 cold[0].sampling_mapping.autosync=true;
 cold[0].sampling_mapping.columns.reverse();
 assert.throws(()=>checkSamplingCold(f.expected,cold,baseline),/COLD_MAPPING_PROOF/);
 const changed=structuredClone(f.replies);changed[0].configuration.readback.group_size_rows=[9];
 assert.throws(()=>checkSamplingMain(f.expected,changed,f.csvs),/GROUP_SIZES_CHANGED/);
 if(partition){
  const overlap=structuredClone(f.replies);overlap.forEach(r=>r.output.ports[2].sample[0]=structuredClone(r.output.ports[1].sample[0]));
  assert.throws(()=>checkSamplingMain(f.expected,overlap,f.csvs),/TRAIN_TEST_OVERLAP/);
 }
});

test('uniform priority checks beginning and end on one node and retains final cold baseline',()=>{
 const f=fixture(true,'stratified'),source=f.expected.sampling_modes.source;
 Object.assign(f.expected.sampling_modes,{mode:'uniform',group_size_rows:[1,1],test_priority:true,test_priority_position:'both'});
 for(const [index,reply] of f.replies.entries()){
  const test= index===0?source.slice(0,4):source.slice(-4),train=source.slice(4,12);
  const tables=[[...train.map(r=>({IsTestSet:false,...r})),...test.map(r=>({IsTestSet:true,...r}))],train,test];
  Object.assign(reply.configuration.readback,{mode:'uniform',group_size_rows:[1,1],test_priority:true,test_priority_position:index===0?'beginning':'end'});
  for(const [port,data] of reply.output.ports.entries()){
   data.row_count=tables[port].length;
   data.sample=tables[port].map(row=>f.expected.outputs[port].columns.map(c=>({type:c.type,value:c.type==='integer'?String(row[c.name]):row[c.name],is_null:false})));
  }
 }
 const csvs=f.replies.flatMap(reply=>reply.output.ports.map(data=>[data.schema.map(c=>c.name),...data.sample.map(row=>row.map(c=>String(c.value)))]));
 const baseline=checkSamplingMain(f.expected,f.replies,csvs);
 const cold=['cold1','cold2'].flatMap(execution_id=>f.actual.slice(3).map(r=>({...r,execution:{status:'completed',execution_id},data:{...f.replies[1].output.ports[r.output_port],execution_id}})));
 assert.equal(checkSamplingCold(f.expected,cold,baseline).evidence.membership,true);
 const wrong=structuredClone(f.replies);wrong[0].configuration.readback.test_priority_position='end';
 assert.throws(()=>checkSamplingMain(f.expected,wrong,csvs));
 const recreated=structuredClone(f.replies);recreated[1].node.node_id='different';
 assert.throws(()=>checkSamplingMain(f.expected,recreated,csvs));
 const missing=structuredClone(f.replies);missing[0].output.ports.pop();
 assert.throws(()=>checkSamplingMain(f.expected,missing,csvs),/PORTS_INCOMPLETE/);
});

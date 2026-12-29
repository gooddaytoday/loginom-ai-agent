import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {checkSupernodeGraph,checkSupernodeRun,checkLoopForRun,observeSupernodeSaved} from '../supernode-audit.mjs';
import {createHash} from 'node:crypto';

const graph={nodes:[{ref:{node_id:'input'},boundary_role:'input'},{ref:{node_id:'calc'},type:'transform.calculator'},
 {ref:{node_id:'output'},boundary_role:'output'}],links:[{source:'input',output:0,target:'calc',input:0},{source:'calc',output:0,target:'output',input:0}]};
test('supernode audit requires both native boundaries and both local links',()=>{
 assert.deepEqual(checkSupernodeGraph(graph),{input:'input',calculator:'calc',output:'output'});
 assert.throws(()=>checkSupernodeGraph({...graph,links:graph.links.slice(0,1)}),/LOCAL_LINKS/);
 assert.throws(()=>checkSupernodeGraph({...graph,nodes:graph.nodes.filter(n=>n.boundary_role!=='output')}),/BOUNDARIES/);
 assert.throws(()=>checkSupernodeGraph({...graph,links:[...graph.links.slice(0,1),{source:'foreign-calc',output:0,target:'output',input:0}]}),/LOCAL_LINKS/);
});
test('only table ports may carry local data links',()=>{
 const links=kind=>graph.links.map(e=>({...e,kind}));
 for(const kind of ['variables','tree','control'])assert.throws(()=>checkSupernodeGraph({...graph,links:links(kind)}),/LOCAL_LINKS/);
 assert.equal(checkSupernodeGraph({...graph,links:links('table')}).calculator,'calc');
 assert.equal(checkSupernodeGraph({...graph,nodes:graph.nodes.map(n=>({...n,output_kinds:['data','tree']}))}).calculator,'calc');
 const nodes=graph.nodes.map(n=>({...n,output_kinds:['tree']}));
 assert.throws(()=>checkSupernodeGraph({...graph,nodes}),/LOCAL_LINKS/);
});
test('boundary GUIDs must be present and distinct within the nested graph',()=>{
 for(const node_id of [undefined,'','output']){
  const nodes=[{...graph.nodes[0],ref:{node_id}},...graph.nodes.slice(1)];
  assert.throws(()=>checkSupernodeGraph({nodes,links:[{...graph.links[0],source:node_id},graph.links[1]]}),/BOUNDARY_IDENTITY/);
 }
});
test('supernode audit consumes an ordinary NW1 workspace observation',()=>{
 const nodes=graph.nodes.map(n=>({node_id:n.ref.node_id,node_ref:{node_label:n.ref.node_id},...(n.boundary_role?{boundary_role:n.boundary_role}:{})}));
 const links=graph.links.map(e=>'MF;TF-2;Graph;'+e.source+'|Output_Data-0|'+e.target+'|Input_Data-0');
 assert.equal(checkSupernodeGraph({nodes,links},'calc').calculator,'calc');
 assert.throws(()=>checkSupernodeGraph({nodes,links},'foreign-calc'));
});
test('supernode audit requires the requested Calculator even when a typed Calculator is present',()=>{
 assert.throws(()=>checkSupernodeGraph(graph,'foreign-calc'),/BOUNDARIES_AND_CALCULATOR/);
 for(const type of ['transform.calculator','transform.sorting','control.supernode']){
  const nodes=[...graph.nodes,{ref:{node_id:'other'},type}];
  assert.throws(()=>checkSupernodeGraph({...graph,nodes},'calc'),/UNEXPECTED_NODES/);
 }
});
test('supernode-calc delivers only the two approved inputs and excludes empty',()=>{
 const result=JSON.parse(execFileSync('python3',['-c',`import runpy,json; from pathlib import Path
m=runpy.run_path('scripts/node-acceptance/run-check.py'); s=m['scenario']('supernode-calc')
print(json.dumps(dict(files=s['input_files'],supernode=s['supernode'],initial=s['initial_table'],source=str(s['source']))))`],
  {cwd:new URL('../../../',import.meta.url),encoding:'utf8'}));
 assert.deepEqual(result.files,['input.csv','replacement.csv']);assert.equal(result.supernode,true);
 assert.equal(result.initial,'expected-initial.json');assert.ok(result.source.endsWith('control-supernode/acceptance'));
});
const parent={kind:'supernode',node:{node_id:'parent'},mode:'tabular_boundary',boundary:{
 input:{kind:'table',name:'Input',label:'Исходные данные',requirement:'required'},output:{kind:'table',name:'Output',label:'Результат'}}};
const outer={nodes:[{ref:{node_id:'import'},type:'imports.text'},{ref:{node_id:'parent'},type:'control.supernode'}],
 links:[{source:'import',output:0,target:'parent',input:0}]};
const replaced={phase:'node_phase_completed',receipt:{phase:'finish',status:'verified',receipt_id:'replacement.csv:finish'}};
const observed=output=>({phase:'observation_completed',outcome:{status:'SUCCEEDED',output}});
const journalLines=(...events)=>events.map(e=>JSON.stringify(e)).join('\n');

const expectedDirectory=new URL('../../../docs/node-development/nodes/control-supernode/acceptance/',import.meta.url);
const variableGraph={nodes:[...graph.nodes,{ref:{node_id:'convert'},type:'variables.to_table'}],
  links:[{source:'convert',output:0,target:'calc',input:0},graph.links[1]],
  variable_links:[{source:'input',target:'convert',kind:'variables',output:0,input:0},{source:'input',target:'calc',kind:'variables',output:0,input:0}]};
const modelEvents=replies=>journalLines(...replies.map(reply=>({type:'tool_use',part:{state:{status:'completed',output:JSON.stringify(reply)}}})));
async function mainFixture(t,container=parent,root=outer){
 const directory=await mkdtemp(join(tmpdir(),'supernode-private-audit-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const variable=container.mode==='variable_boundary';
 const replies=[container,{kind:'calculator',node:{node_id:'calc'}}];
 if(variable)replies.push({kind:'variables_to_table',node:{node_id:'convert'}});
 for(const file of variable?['variables/expected.json']:['expected-initial.json','expected.json']){
  const expected=JSON.parse(await readFile(new URL(file,expectedDirectory),'utf8')).outputs[0];
  const data={row_count:expected.rows.length,sample_complete:true,precision:{numbers_verified:true},schema:expected.columns.map((c,index)=>({index,name:c.name,type:c.type})),
   sample:expected.rows.map(row=>expected.columns.map(c=>({type:c.type,value:row[c.name]===null?null:c.type==='integer'?String(row[c.name]):row[c.name],is_null:row[c.name]===null,
    ...(c.type==='datetime'?{precision:'millisecond',representation:'local_datetime',timezone:'unspecified'}:{})})))};
  const name=file==='expected-initial.json'?'input.csv':'replacement.csv';
  if(!variable)replies.push({kind:'text_import',node:{node_id:'import'},receipt_ids:[name+':finish'],source:{source_path:'/worker/'+'a'.repeat(64)+'-0-'+name}});
  replies.push({status:'SUCCEEDED',node:{node_id:'parent'},output:{ports:[data]}});
 }
 const events=join(directory,'model.stdout'),journal=join(directory,'execution-events.jsonl');
 await writeFile(events,modelEvents(replies));
 const observation=observed(variable?variableGraph:graph);
 await writeFile(journal,variable?journalLines(observation):journalLines(observation,observed(outer),replaced,observed(root)));
 return {directory,events,journal,observation,replies};
}
test('main audit checks both observed ports against the task',async t=>{
 for(const [side,change] of [['input',{name:'X'}],['input',{requirement:'optional'}],['output',{label:'Wrong'}],['output',{kind:'tree'}]]){
  const altered=structuredClone(parent);Object.assign(altered.boundary[side],change);
  const f=await mainFixture(t,altered);
  await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/BOUNDARY_PORTS/);
 }
});
test('main audit checks variable boundary names and nonempty port GUID',async t=>{
 const dir=new URL('variables/',expectedDirectory);
 const definitions=JSON.parse(await readFile(new URL('expected.json',dir))).supernode_variables;
 const container={...parent,mode:'variable_boundary',boundary:{input:{kind:'variables',name:'Params',label:'Параметры',port_guid:'vars',definitions},
  output:{kind:'table',name:'Answers',label:'Ответы'}}};
 const f=await mainFixture(t,container);
 assert.equal((await checkSupernodeRun(f.events,dir,[f.journal])).status,'PASS');
 for(const [side,change] of [['input',{label:'Wrong'}],['output',{name:'X'}],['input',{port_guid:''}]]){
  const altered=structuredClone(container);Object.assign(altered.boundary[side],change);
  const bad=await mainFixture(t,altered);
  await assert.rejects(checkSupernodeRun(bad.events,dir,[bad.journal]),/BOUNDARY_PORTS|SAVED_DEFINITIONS/);
 }
});
test('main audit recognizes prefixed attachments and verifies replacement without re-entering the supernode',async t=>{
 const f=await mainFixture(t);
 const result=await checkSupernodeRun(f.events,expectedDirectory,[f.journal]);
 assert.equal(result.status,'PASS');assert.equal(result.topology[0].file,f.journal);assert.equal(result.tables.length,2);
 assert.deepEqual(result.topology.map(t=>t.line),[1]);
 assert.equal(result.source,'import');
});
test('main audit rejects missing, stale or unrelated replacement evidence',async t=>{
 const f=await mainFixture(t);
 for(const steps of [[observed(outer)],[observed(outer),replaced,f.observation],
  [{...replaced,receipt:{...replaced.receipt,status:'failed'}},observed(outer)],
  [{...replaced,receipt:{...replaced.receipt,receipt_id:'input.csv:finish'}},observed(outer)]]){
  await writeFile(f.journal,journalLines(f.observation,...steps));
  await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/REPLACEMENT_OBSERVATION/);
 }
});
test('main audit requires the verified switch between initial and final reads of the same container',async t=>{
 const f=await mainFixture(t);
 const [container,calculator,input,initial,replacement,final]=f.replies;
 for(const steps of [[input,initial,final,replacement],[input,replacement,initial,final],[input,initial,replacement,initial],
  [input,initial,{...replacement,node:{node_id:'other'}},final],[input,initial,final]]){
  await writeFile(f.events,modelEvents([container,calculator,...steps]));
  await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/REPLACEMENT|COMPLETE_TYPED_TABLE/);
 }
});
test('main audit rejects reuse of the initial import receipt as replacement proof',async t=>{
 const f=await mainFixture(t);
 const [container,calculator,input,initial,replacement,final]=f.replies;
 await writeFile(f.events,modelEvents([container,calculator,input,initial,{...replacement,receipt_ids:input.receipt_ids},final]));
 const original={...replaced,receipt:{...replaced.receipt,receipt_id:input.receipt_ids[0]}};
 await writeFile(f.journal,journalLines(original,f.observation,observed(outer)));
 await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/REPLACEMENT/);
});
test('main audit rejects a variable graph in the tabular scenario',async t=>{
 const f=await mainFixture(t);
 await writeFile(f.journal,journalLines(observed(variableGraph),replaced,observed(variableGraph),observed(outer)));
 await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/MAIN_NESTED_OBSERVATION/);
});
test('main audit binds the external table link to the same import and container',async t=>{
 for(const links of [[],[{...outer.links[0],source:'other'}],[{...outer.links[0],input:1}],[{...outer.links[0],kind:'variables'}]]){
  const f=await mainFixture(t,parent,{...outer,links});
  await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/EXTERNAL_LINK/);
 }
});
test('main audit resolves an untyped external link by its observed labels',async t=>{
 const nodes=outer.nodes.map(n=>({node_id:n.ref.node_id,node_ref:{node_label:'name-'+n.ref.node_id}}));
 const links=['MF;TF-1;Graph;name-import|Output_Data-0|name-parent|Input_Data-0'];
 const f=await mainFixture(t,parent,{nodes,links});
 assert.equal((await checkSupernodeRun(f.events,expectedDirectory,[f.journal])).source,'import');
 const wrong=await mainFixture(t,parent,{...outer,nodes:[{...outer.nodes[0],type:'transform.sorting'},outer.nodes[1]]});
 await assert.rejects(checkSupernodeRun(wrong.events,expectedDirectory,[wrong.journal]),/EXTERNAL_LINK/);
});
test('saved graph keeps the main container, nested GUIDs and external import link',async t=>{
 const f=await mainFixture(t),main=await checkSupernodeRun(f.events,expectedDirectory,[f.journal]);
 const run=async (audit,root=outer)=>{
  await writeFile(join(f.directory,'supernode-audit.json'),JSON.stringify(audit));
  const graphs=[root,graph,root];
  return observeSupernodeSaved({args:['--config','config.json','--expected',join(f.directory,'expected.json')],prepared:{document_id:'doc',workflow_ref:{}},
   execute:async()=>({status:'READY',created_draft:false,workflow_ref:{}}),makeWorkspacePrepareCode:()=>'',record:async()=>{},
   adapter:{observe:async()=>graphs.shift()}});
 };
 assert.deepEqual(await run(main),outer);
 await assert.rejects(run({...main,container:'changed'}),/COLD_CONTAINER_CHANGED/);
 for(const key of ['input','calculator','output']){
  await assert.rejects(run({...main,topology:[{...main.topology[0],[key]:'changed'}]}),/COLD_BOUNDARY_IDENTITY/);
 }
 await assert.rejects(run(main,{...outer,links:[]}),/EXTERNAL_LINK/);
});
test('main audit permits construction observations before the first complete nested graph',async t=>{
 // Live LAB-1664 execution-events.jsonl:554 (enter) and :579 (Calculator source link).
 const f=await mainFixture(t),empty=structuredClone(f.observation),partial=structuredClone(f.observation);
 empty.outcome.output.nodes.splice(1,1);empty.outcome.output.links=[];
 partial.outcome.output.links.pop();
 await writeFile(f.journal,journalLines(empty,partial,f.observation,replaced,observed(outer)));
 const result=await checkSupernodeRun(f.events,expectedDirectory,[f.journal]);
 assert.equal(result.status,'PASS');assert.deepEqual(result.topology.map(t=>t.line),[3]);
});
test('main audit retains MAIN_NESTED_OBSERVATION when the private journal has no graph',async t=>{
 const f=await mainFixture(t);await writeFile(f.journal,JSON.stringify({phase:'completed',outcome:{status:'SUCCEEDED'}}));
 await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/SUPERNODE_MAIN_NESTED_OBSERVATION/);
 await assert.rejects(checkSupernodeRun(f.events,expectedDirectory),/SUPERNODE_MAIN_NESTED_OBSERVATION/);
});
test('main audit refuses failed observations and incomplete local links',async t=>{
 const f=await mainFixture(t);
 for(const observation of [{...f.observation,outcome:{...f.observation.outcome,status:'FAILED'}},
  {...f.observation,outcome:{status:'SUCCEEDED',output:{...graph,links:graph.links.slice(0,1)}}}]){
  await writeFile(f.journal,JSON.stringify(observation));await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/SUPERNODE_MAIN_NESTED_OBSERVATION/);
 }
});
test('main audit retains boundary identity across journal observations',async t=>{
 const f=await mainFixture(t),other=JSON.parse(JSON.stringify(f.observation));
 other.outcome.output.nodes[0].ref.node_id='other-input';other.outcome.output.links[0].source='other-input';
 await writeFile(f.journal,[f.observation,other].map(x=>JSON.stringify(x)).join('\n'));
 await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/SUPERNODE_BOUNDARY_IDENTITY/);
});
for(const fault of ['foreign-calculator','missing-link'])test('main audit refuses '+fault+' after a valid graph',async t=>{
 const f=await mainFixture(t),other=structuredClone(f.observation);
 if(fault==='missing-link')other.outcome.output.links.pop();
 else{
  other.outcome.output.nodes[1].ref.node_id='foreign-calc';
  other.outcome.output.links[0].target='foreign-calc';other.outcome.output.links[1].source='foreign-calc';
 }
 await writeFile(f.journal,[f.observation,other].map(x=>JSON.stringify(x)).join('\n'));
 await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/SUPERNODE_(MAIN_NESTED_OBSERVATION|CALCULATOR_IDENTITY)/);
});
test('supernode frozen DateTime uses ISO civil representation checked by its independent oracle',async()=>{
 for(const [file,caseName] of [['expected-initial.json','initial'],['expected.json','final'],['expected-empty.json','empty']]){
  const expected=JSON.parse(await readFile(new URL(file,expectedDirectory),'utf8'));
  for(const row of expected.outputs[0].rows)if(row.Moment!==null)assert.match(row.Moment,/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}$/);
  assert.match(execFileSync('python3',[new URL('oracle.py',expectedDirectory).pathname,'--case',caseName,'--check'],{encoding:'utf8'}),/: OK/);
 }
});

test('variable body requires BOTH observed variable links and converter table chain',()=>{
 const g=variableGraph;
 assert.equal(checkSupernodeGraph(g).calculator,'calc');
 assert.throws(()=>checkSupernodeGraph({...g,nodes:[...g.nodes,{ref:{node_id:'extra'},type:'transform.sorting'}]}),/UNEXPECTED_NODES/);
 for(const i of [0,1])assert.throws(()=>checkSupernodeGraph({...g,variable_links:g.variable_links.filter((_,n)=>n!==i)}),/LOCAL_VARIABLE_LINKS/);
 assert.throws(()=>checkSupernodeGraph({...g,links:[graph.links[0],graph.links[1]]}),/LOCAL_LINKS/);
 const raw={nodes:g.nodes.map(n=>({...n,node_ref:{node_label:n.ref.node_id}})),links:[
  'MF;TF-2;Graph;input|Output_Var-0|convert|Input_Var-0','MF;TF-2;Graph;input|Output_Var-0|calc|Input_Var-1',
  'MF;TF-2;Graph;convert|Output_Data-0|calc|Input_Data-0','MF;TF-2;Graph;calc|Output_Data-0|output|Input_Data-0']};
 assert.equal(checkSupernodeGraph(raw,'calc','convert').calculator,'calc');
});

test('variable-boundary kit matches its independent oracle',()=>{
 assert.match(execFileSync('python3',[new URL('variables/oracle.py',expectedDirectory).pathname,'--check'],{encoding:'utf8'}),/OK/);
});

const restGraph={nodes:['input','output','calc','convert','encoder','rest','connection'].map(node_id=>({node_id,node_ref:{node_label:node_id},...(['input','output'].includes(node_id)?{boundary_role:node_id}:{})})),links:[
  'MF;TF-1;Graph;input|Output_Var-0|convert|Input_Var-0','MF;TF-1;Graph;input|Output_Var-0|calc|Input_Var-1',
  'MF;TF-1;Graph;convert|Output_Data-0|calc|Input_Data-0','MF;TF-1;Graph;calc|Output_Data-0|encoder|Input_Data-0',
  'MF;TF-1;Graph;connection|Output_Connection-0|rest|Input_Connection-0',
  'MF;TF-1;Graph;encoder|Output_Data-0|rest|Input_Data-2','MF;TF-1;Graph;rest|Output_Data-0|output|Input_Data-0']};
test('FOR REST topology uses observed IDs when the private graph omits node types',()=>{
 // live2a-rest main execution-events.jsonl:573,783–785: typed encoder receipt, untyped NW1 graph.
 const g=restGraph;
 assert.equal(checkSupernodeGraph(g,'calc','convert','rest',['encoder']).calculator,'calc');
 assert.throws(()=>checkSupernodeGraph({...g,nodes:[...g.nodes,{node_id:'extra',type:'transform.sorting'}]},'calc','convert','rest',['encoder']),/UNEXPECTED_NODES/);
 const direct='MF;TF-1;Graph;calc|Output_Data-0|rest|Input_Data-2';
 assert.throws(()=>checkSupernodeGraph({...g,links:[...g.links,direct]},'calc','convert','rest',['encoder']),/LOCAL_LINKS/);
 const plain={nodes:g.nodes.filter(n=>n.node_id!=='encoder'),links:[...g.links.filter(e=>!e.includes('encoder')),direct]};
 assert.equal(checkSupernodeGraph(plain,'calc','convert','rest').calculator,'calc');
 assert.throws(()=>checkSupernodeGraph(g,'calc','convert','rest',['foreign']),/LOCAL_LINKS/);
 assert.throws(()=>checkSupernodeGraph({...g,links:g.links.slice(0,-1)},'calc','convert','rest',['encoder']),/LOCAL_LINKS/);
 assert.throws(()=>checkSupernodeGraph({...g,links:g.links.map(e=>e.replace('rest|Input_Data-2','rest|Input_Data-0'))},'calc','convert','rest',['encoder']),/LOCAL_LINKS/);
});

test('FOR REST requires exactly one matching connection reference',()=>{
 const check=g=>checkSupernodeGraph(g,'calc','convert','rest',['encoder']);
 const missing=restGraph.nodes.filter(n=>n.node_id!=='connection');
 const other={node_id:'other',type:'bg-vendor-icon-restclientconnection',node_ref:{node_label:'other'}};
 assert.throws(()=>check({...restGraph,nodes:missing}),/REST_CONNECTION/);
 assert.throws(()=>check({...restGraph,nodes:[...missing,{...restGraph.nodes.at(-1),type:'transform.sorting'}]}),/REST_CONNECTION/);
 assert.throws(()=>check({...restGraph,nodes:[...restGraph.nodes,other]}),/UNEXPECTED_NODES/);
 assert.throws(()=>check({...restGraph,nodes:[...restGraph.nodes,other],links:[...restGraph.links,
  'MF;TF-1;Graph;other|Output_Connection-0|rest|Input_Connection-0']}),/REST_CONNECTION/);
});

test('saved FOR REST graph uses the connection reference attached to the request',async()=>{
 const connection={ref:{node_id:'connection'},type:'bg-vendor-icon-restclientconnection'};
 const nodes=[...variableGraph.nodes,{ref:{node_id:'rest'},type:'integration.rest_request'},connection];
 const links=[variableGraph.links[0],{source:'calc',output:0,target:'rest',input:0},{source:'rest',output:0,target:'output',input:0}];
 const edge={source:'connection',output:'connection:0',target:'rest',input:'connection:0'};
 const saved={...variableGraph,nodes,links,rest_connection_links:[edge]};
 const graphs=[outer,saved,outer];
 const result=await observeSupernodeSaved({loopFor:true,prepared:{document_id:'doc',workflow_ref:{}},
  execute:async()=>({status:'READY',created_draft:false,workflow_ref:{}}),makeWorkspacePrepareCode:()=>'',record:async()=>{},
  adapter:{observe:async()=>graphs.shift()}});
 assert.deepEqual(result,outer);
 for(const fault of [{target:'other'},{source:'other'},{input:'connection:1'},{output:'connection:1'}]){
  assert.throws(()=>checkSupernodeGraph({...saved,rest_connection_links:[{...edge,...fault}]},'calc','convert','rest'),/REST_CONNECTION/);
 }
});

test('FOR audit binds the URL encoder to its verified native target receipt',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'for-rest-audit-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const definitions=[{id:0,index:0,name:'Page',label:'Page',type:'integer',value:99,is_null:false},{id:1,index:1,name:'Limit',label:'Limit',type:'integer',value:2,is_null:false}];
 const replies=[{kind:'supernode',node:{node_id:'body'},boundary:{input:{kind:'variables',port_guid:'vars',definitions}}},
  {kind:'calculator',node:{node_id:'calc'}},{kind:'variables_to_table',node:{node_id:'convert'}},{kind:'rest_request',node:{node_id:'rest'}},
  {kind:'loop',node:{node_id:'loop'},mode:'for',count:3,iteration_identifiers:true,body:{ref:{node_id:'body'}},variable:{port_guid:'vars',definition_id:0,name:'Page',type:'integer'}}];
 const events=join(directory,'model.stdout'),journal=join(directory,'execution-events.jsonl');
 const request={operation_id:'rest',target:{type:'integration.rest_request'},parameters:{query_parameters:[{name:'limit',field:'Limit'}]}};
 await writeFile(events,[{type:'tool_use',part:{state:{status:'completed',input:request,output:'{}'}}},
  ...replies.map(reply=>({type:'tool_use',part:{state:{status:'completed',output:JSON.stringify(reply)}}}))].map(e=>JSON.stringify(e)).join('\n'));
 const target={phase:'node_phase_completed',operation_id:'rest-url-'+createHash('sha256').update('rest').digest('hex').slice(0,32),
  receipt:{phase:'target',status:'verified',value:{target:{node:{type:'programming.javascript',ref:{node_id:'encoder'}}}}}};
 const observed={phase:'node_observation_completed',outcome:{status:'SUCCEEDED',output:restGraph}};
 await writeFile(journal,[target,observed].map(e=>JSON.stringify(e)).join('\n'));
 assert.equal((await checkLoopForRun(events,[journal])).status,'PASS');
 for(const fault of [{...target,operation_id:'rest-url-foreign'},{...target,receipt:{...target.receipt,status:'failed'}}]){
  await writeFile(journal,[fault,observed].map(e=>JSON.stringify(e)).join('\n'));
  await assert.rejects(checkLoopForRun(events,[journal]),/LOOP_NESTED_OBSERVATION/);
 }
});

const userVarsObj={ref:{node_id:'vars'},type:'variables.user'};
const userVarsNw1={node_id:'vars',node_ref:{node_label:'Переменные_x20_сценария'},type:'variables.user'};
const nw1CalcGraph={nodes:[...graph.nodes.map(n=>({node_id:n.ref.node_id,node_ref:{node_label:n.ref.node_id},...(n.boundary_role?{boundary_role:n.boundary_role}:{})})),userVarsNw1],
 links:graph.links.map(e=>'MF;TF-2;Graph;'+e.source+'|Output_Data-0|'+e.target+'|Input_Data-0')};
const rawVariableGraph={nodes:variableGraph.nodes.map(n=>({...n,node_ref:{node_label:n.ref.node_id}})),links:[
 'MF;TF-2;Graph;input|Output_Var-0|convert|Input_Var-0','MF;TF-2;Graph;input|Output_Var-0|calc|Input_Var-1',
 'MF;TF-2;Graph;convert|Output_Data-0|calc|Input_Data-0','MF;TF-2;Graph;calc|Output_Data-0|output|Input_Data-0']};
const savedRestGraph={...variableGraph,
 nodes:[...variableGraph.nodes,{ref:{node_id:'rest'},type:'integration.rest_request'},{ref:{node_id:'connection'},type:'bg-vendor-icon-restclientconnection'}],
 links:[variableGraph.links[0],{source:'calc',output:0,target:'rest',input:0},{source:'rest',output:0,target:'output',input:0}],
 rest_connection_links:[{source:'connection',output:'connection:0',target:'rest',input:'connection:0'}]};
const preparedValid={document_id:'doc',workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_0',label:'Model'}]}};
const outerValid={nodes:[{ref:{document_id:'doc',workflow_id:'wf',node_id:'import'},type:'imports.text'},{ref:{document_id:'doc',workflow_id:'wf',node_id:'parent'},type:'control.supernode'}],
 links:[{source:'import',output:0,target:'parent',input:0}]};

test('supernode-calc allows one unlinked builtin variables.user in graph, main audit, and saved check',async t=>{
 assert.deepEqual(checkSupernodeGraph({...graph,nodes:[...graph.nodes,userVarsObj]}),{input:'input',calculator:'calc',output:'output'});
 assert.deepEqual(checkSupernodeGraph(nw1CalcGraph,'calc'),{input:'input',calculator:'calc',output:'output'});
 const f=await mainFixture(t);
 const empty=observed({nodes:nw1CalcGraph.nodes.filter(n=>n.node_id!=='calc'),links:[]});
 const partial=observed({...nw1CalcGraph,links:nw1CalcGraph.links.slice(0,1)});
 await writeFile(f.journal,journalLines(empty,partial,observed(nw1CalcGraph),observed(outer),replaced,observed(outer)));
 const nw1Result=await checkSupernodeRun(f.events,expectedDirectory,[f.journal]);
 assert.equal(nw1Result.status,'PASS');
 assert.deepEqual(nw1Result.topology.map(x=>x.line),[3]);
 const calcWithVars={...graph,nodes:[...graph.nodes,userVarsObj]};
 await writeFile(f.journal,journalLines(observed(calcWithVars),observed(outer),replaced,observed(outer)));
 const objResult=await checkSupernodeRun(f.events,expectedDirectory,[f.journal]);
 assert.equal(objResult.status,'PASS');
 await writeFile(join(f.directory,'supernode-audit.json'),JSON.stringify(objResult));
 const graphs=[outer,calcWithVars,outer];
 const saved=await observeSupernodeSaved({args:['--config','config.json','--expected',join(f.directory,'expected.json')],prepared:{document_id:'doc',workflow_ref:{}},
  execute:async()=>({status:'READY',created_draft:false,workflow_ref:{}}),makeWorkspacePrepareCode:()=>'',record:async()=>{},
  adapter:{observe:async()=>graphs.shift()}});
 assert.deepEqual(saved,outer);
});

test('supernode_variables allows one unlinked builtin variables.user in graph, main audit, and saved check',async t=>{
 assert.equal(checkSupernodeGraph({...variableGraph,nodes:[...variableGraph.nodes,userVarsObj]}).calculator,'calc');
 assert.equal(checkSupernodeGraph({...rawVariableGraph,nodes:[...rawVariableGraph.nodes,userVarsNw1]},'calc','convert').calculator,'calc');
 const dir=new URL('variables/',expectedDirectory);
 const definitions=JSON.parse(await readFile(new URL('expected.json',dir),'utf8')).supernode_variables;
 const container={...parent,mode:'variable_boundary',boundary:{input:{kind:'variables',name:'Params',label:'Параметры',port_guid:'vars',definitions},
  output:{kind:'table',name:'Answers',label:'Ответы'}}};
 const f=await mainFixture(t,container);
 const varWithVars={...variableGraph,nodes:[...variableGraph.nodes,userVarsObj]};
 await writeFile(f.journal,journalLines(observed(varWithVars)));
 const main=await checkSupernodeRun(f.events,dir,[f.journal]);
 assert.equal(main.status,'PASS');
 await writeFile(join(f.directory,'supernode-audit.json'),JSON.stringify(main));
 const runSaved=async(nested,expected={supernode_variables:definitions})=>{
  const graphs=[outerValid,nested,outerValid];
  return observeSupernodeSaved({args:['--config','config.json','--expected',join(f.directory,'expected.json')],
   prepared:structuredClone(preparedValid),expected,origin:'http://example.invalid',session:'s',platform:'linux',
   execute:async code=>code.includes('cold-supernode-vars')
    ?{status:'SUCCEEDED',cleanup_complete:true,variable_boundary:main.variable_boundary}
    :{status:'READY',created_draft:false,workflow_ref:preparedValid.workflow_ref},
   makeWorkspacePrepareCode:()=>'',record:async()=>{},adapter:{observe:async()=>graphs.shift()}});
 };
 const saved=await runSaved(varWithVars);
 assert.deepEqual(saved,{...outerValid,supernode_variable_boundary:main.variable_boundary});
 await assert.rejects(runSaved({...graph,nodes:[...graph.nodes,userVarsObj]}),/UNEXPECTED_NODES/);
 await assert.rejects(runSaved(varWithVars,{}),/UNEXPECTED_NODES/);
 const tab=await mainFixture(t);
 await writeFile(tab.journal,journalLines(observed(varWithVars),replaced,observed(varWithVars),observed(outer)));
 await assert.rejects(checkSupernodeRun(tab.events,expectedDirectory,[tab.journal]),/MAIN_NESTED_OBSERVATION/);
});

test('loop-for-rest allows one unlinked builtin variables.user in graph, saved check, and run audit',async t=>{
 const restWithVars={...restGraph,nodes:[...restGraph.nodes,userVarsNw1]};
 const savedWithVars={...savedRestGraph,nodes:[...savedRestGraph.nodes,userVarsObj]};
 assert.equal(checkSupernodeGraph(restWithVars,'calc','convert','rest',['encoder']).calculator,'calc');
 assert.equal(checkSupernodeGraph(savedWithVars,'calc','convert','rest').calculator,'calc');
 const graphs=[outer,savedWithVars,outer];
 const saved=await observeSupernodeSaved({loopFor:true,prepared:{document_id:'doc',workflow_ref:{}},
  execute:async()=>({status:'READY',created_draft:false,workflow_ref:{}}),makeWorkspacePrepareCode:()=>'',record:async()=>{},
  adapter:{observe:async()=>graphs.shift()}});
 assert.deepEqual(saved,outer);
 const directory=await mkdtemp(join(tmpdir(),'for-rest-vars-audit-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const definitions=[{id:0,index:0,name:'Page',label:'Page',type:'integer',value:99,is_null:false},{id:1,index:1,name:'Limit',label:'Limit',type:'integer',value:2,is_null:false}];
 const replies=[{kind:'supernode',node:{node_id:'body'},boundary:{input:{kind:'variables',port_guid:'vars',definitions}}},
  {kind:'calculator',node:{node_id:'calc'}},{kind:'variables_to_table',node:{node_id:'convert'}},{kind:'rest_request',node:{node_id:'rest'}},
  {kind:'loop',node:{node_id:'loop'},mode:'for',count:3,iteration_identifiers:true,body:{ref:{node_id:'body'}},variable:{port_guid:'vars',definition_id:0,name:'Page',type:'integer'}}];
 const events=join(directory,'model.stdout'),journal=join(directory,'execution-events.jsonl');
 const request={operation_id:'rest',target:{type:'integration.rest_request'},parameters:{query_parameters:[{name:'limit',field:'Limit'}]}};
 await writeFile(events,[{type:'tool_use',part:{state:{status:'completed',input:request,output:'{}'}}},
  ...replies.map(reply=>({type:'tool_use',part:{state:{status:'completed',output:JSON.stringify(reply)}}}))].map(e=>JSON.stringify(e)).join('\n'));
 const target={phase:'node_phase_completed',operation_id:'rest-url-'+createHash('sha256').update('rest').digest('hex').slice(0,32),
  receipt:{phase:'target',status:'verified',value:{target:{node:{type:'programming.javascript',ref:{node_id:'encoder'}}}}}};
 await writeFile(journal,journalLines(target,{phase:'node_observation_completed',outcome:{status:'SUCCEEDED',output:restWithVars}}));
 assert.equal((await checkLoopForRun(events,[journal])).status,'PASS');
 const dupVars={...restGraph,nodes:[...restGraph.nodes,userVarsNw1,{node_id:'vars-2',node_ref:{node_label:'vars-2'},type:'variables.user'}]};
 await writeFile(journal,journalLines(target,{phase:'node_observation_completed',outcome:{status:'SUCCEEDED',output:dupVars}}));
 await assert.rejects(checkLoopForRun(events,[journal]),/LOOP_NESTED_OBSERVATION/);
});

test('linked variables.user is rejected in object and string formats across all three link arrays',async t=>{
 const objBase={...savedRestGraph,nodes:[...savedRestGraph.nodes,userVarsObj]};
 for(const [field,edge] of [
  ['links',{source:'vars',output:0,target:'calc',input:0}],
  ['links',{source:'calc',output:0,target:'vars',input:0}],
  ['variable_links',{source:'vars',output:0,target:'calc',input:0,kind:'variables'}],
  ['variable_links',{source:'input',output:0,target:'vars',input:0,kind:'variables'}],
  ['variable_links',{source:'input',output:0,target:'vars',input:0,kind:'control'}],
  ['rest_connection_links',{source:'vars',output:'connection:0',target:'rest',input:'connection:0'}],
  ['rest_connection_links',{source:'connection',output:'connection:0',target:'vars',input:'connection:0'}],
 ]){
  assert.throws(()=>checkSupernodeGraph({...objBase,[field]:[...objBase[field],edge]},'calc','convert','rest'),/UNEXPECTED_NODES/);
 }
 const labeledVars={ref:{node_id:'vars'},node_ref:{node_label:'vars-label'},type:'variables.user'};
 const tidBase={...savedRestGraph,nodes:[...savedRestGraph.nodes,labeledVars]};
 assert.throws(()=>checkSupernodeGraph({...tidBase,rest_connection_links:[...tidBase.rest_connection_links,
  {source:'connection',output:'connection:0',target:'rest',input:'connection:0',tid:'MF;TF-1;Graph;vars-label|Output_Connection-0|rest|Input_Connection-0'}]},'calc','convert','rest'),/UNEXPECTED_NODES/);
 const strVars={node_id:'vars',node_ref:{node_label:'vars'},type:'variables.user'};
 const strBase={...restGraph,nodes:[...restGraph.nodes,strVars]};
 for(const [field,edge] of [
  ['links','MF;TF-1;Graph;vars|Output_Var-4|calc|Input_Var-1'],
  ['links','MF;TF-1;Graph;calc|Output_Data-0|vars|Input_Data-0'],
  ['variable_links','MF;TF-1;Graph;vars|Output_Var-4|calc|Input_Var-1'],
  ['variable_links','MF;TF-1;Graph;input|Output_Var-0|vars|Input_Var-0'],
  ['rest_connection_links','MF;TF-1;Graph;vars|Output_Connection-0|rest|Input_Connection-0'],
  ['rest_connection_links','MF;TF-1;Graph;connection|Output_Connection-0|vars|Input_Connection-0'],
 ]){
  assert.throws(()=>checkSupernodeGraph({...strBase,[field]:[...(strBase[field]??strBase.links),edge]},'calc','convert','rest',['encoder']),/UNEXPECTED_NODES/);
 }
 const f=await mainFixture(t);
 const linkedCalc={...graph,nodes:[...graph.nodes,userVarsObj],links:[...graph.links,{source:'vars',output:0,target:'calc',input:0}]};
 const validCalc={...graph,nodes:[...graph.nodes,userVarsObj]};
 await writeFile(f.journal,journalLines(observed(linkedCalc),observed(outer),replaced,observed(outer)));
 await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/MAIN_NESTED_OBSERVATION/);
 await writeFile(f.journal,journalLines(observed(validCalc),observed(linkedCalc),observed(outer),replaced,observed(outer)));
 await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/MAIN_NESTED_OBSERVATION/);
 await writeFile(f.journal,journalLines(observed(validCalc),observed(outer),replaced,observed(outer)));
 const main=await checkSupernodeRun(f.events,expectedDirectory,[f.journal]);
 await writeFile(join(f.directory,'supernode-audit.json'),JSON.stringify(main));
 const graphs=[outer,linkedCalc,outer];
 await assert.rejects(observeSupernodeSaved({args:['--config','config.json','--expected',join(f.directory,'expected.json')],prepared:{document_id:'doc',workflow_ref:{}},
  execute:async()=>({status:'READY',created_draft:false,workflow_ref:{}}),makeWorkspacePrepareCode:()=>'',record:async()=>{},
  adapter:{observe:async()=>graphs.shift()}}),/UNEXPECTED_NODES/);
});

test('duplicate variables.user, extra foreign nodes, collisions, and missing identities are rejected',async t=>{
 const dupObj={...graph,nodes:[...graph.nodes,userVarsObj,{ref:{node_id:'vars-2'},type:'variables.user'}]};
 const dupStr={...nw1CalcGraph,nodes:[...nw1CalcGraph.nodes,{node_id:'vars-2',node_ref:{node_label:'vars-2'},type:'variables.user'}]};
 assert.throws(()=>checkSupernodeGraph(dupObj),/UNEXPECTED_NODES/);
 assert.throws(()=>checkSupernodeGraph(dupStr,'calc'),/UNEXPECTED_NODES/);
 assert.throws(()=>checkSupernodeGraph({...graph,nodes:[...graph.nodes,userVarsObj,{ref:{node_id:'extra'},type:'transform.sorting'}]}),/UNEXPECTED_NODES/);
 assert.throws(()=>checkSupernodeGraph({...graph,nodes:[...graph.nodes,{ref:{node_id:'extra'},type:'transform.sorting'}]}),/UNEXPECTED_NODES/);
 for(const collision of ['input','calc','output']){
  assert.throws(()=>checkSupernodeGraph({...graph,nodes:[...graph.nodes,{ref:{node_id:collision},type:'variables.user'}]}),/UNEXPECTED_NODES/);
 }
 assert.throws(()=>checkSupernodeGraph({...nw1CalcGraph,nodes:[...nw1CalcGraph.nodes.slice(0,-1),{node_id:'vars',node_ref:{node_label:'calc'},type:'variables.user'}]},'calc'),/UNEXPECTED_NODES/);
 assert.throws(()=>checkSupernodeGraph({...rawVariableGraph,nodes:[...rawVariableGraph.nodes,{node_id:'vars',type:'variables.user'}]},'calc','convert'),/UNEXPECTED_NODES/);
 assert.throws(()=>checkSupernodeGraph({...graph,nodes:[...graph.nodes,{node_ref:{node_label:'vars'},type:'variables.user'}]}),/UNEXPECTED_NODES/);
 const f=await mainFixture(t);
 await writeFile(f.journal,journalLines(observed(dupObj),observed(outer),replaced,observed(outer)));
 await assert.rejects(checkSupernodeRun(f.events,expectedDirectory,[f.journal]),/MAIN_NESTED_OBSERVATION/);
 await writeFile(f.journal,journalLines(observed({...graph,nodes:[...graph.nodes,userVarsObj]}),observed(outer),replaced,observed(outer)));
 const main=await checkSupernodeRun(f.events,expectedDirectory,[f.journal]);
 await writeFile(join(f.directory,'supernode-audit.json'),JSON.stringify(main));
 const graphs=[outer,dupObj,outer];
 await assert.rejects(observeSupernodeSaved({args:['--config','config.json','--expected',join(f.directory,'expected.json')],prepared:{document_id:'doc',workflow_ref:{}},
  execute:async()=>({status:'READY',created_draft:false,workflow_ref:{}}),makeWorkspacePrepareCode:()=>'',record:async()=>{},
  adapter:{observe:async()=>graphs.shift()}}),/UNEXPECTED_NODES/);
});

async function runDirFixture(t,scenario,request){
 const runDir=await mkdtemp(join(tmpdir(),'supernode-run-'));t.after(()=>rm(runDir,{recursive:true,force:true}));
 const stageDir=join(runDir,scenario,scenario);
 await mkdir(stageDir,{recursive:true});
 const expectedPath=join(stageDir,'expected.json');
 await writeFile(expectedPath,'{}');
 if(request!==undefined){
  const body=typeof request==='string'?request:JSON.stringify(request==='default'?{out:runDir}:typeof request==='function'?request(runDir):request);
  await writeFile(join(runDir,'request.json'),body);
 }
 return {runDir,stageDir,expectedPath};
}

function runSavedFixture({expectedPath,args,nested,expected={},variableBoundary,root=outerValid}){
 const graphs=[root,nested,root];
 const records=[];
 return {records,promise:observeSupernodeSaved({expectedPath,args,
  prepared:structuredClone(preparedValid),expected,origin:'http://example.invalid',session:'s',platform:'linux',
  execute:async code=>code.includes('cold-supernode-vars')
   ?{status:'SUCCEEDED',cleanup_complete:true,variable_boundary:variableBoundary}
   :{status:'READY',created_draft:false,workflow_ref:preparedValid.workflow_ref},
  makeWorkspacePrepareCode:()=>'',record:async entry=>{records.push(entry);},adapter:{observe:async()=>graphs.shift()}})};
}

test('external --cases and --case-root runs pass without supernode-audit.json while retaining structural guards',async t=>{
 const dir=new URL('variables/',expectedDirectory);
 const definitions=JSON.parse(await readFile(new URL('expected.json',dir),'utf8')).supernode_variables;
 const variableBoundary={port_guid:'vars',native_index:0,kind:'variables',definitions};
 const varWithVars={...variableGraph,nodes:[...variableGraph.nodes,userVarsObj]};
 const calcWithVars={...graph,nodes:[...graph.nodes,userVarsObj]};
 const linkedCalc={...graph,nodes:[...graph.nodes,userVarsObj],links:[...graph.links,{source:'vars',output:0,target:'calc',input:0}]};
 const dupCalc={...graph,nodes:[...graph.nodes,userVarsObj,{ref:{node_id:'vars-2'},type:'variables.user'}]};
 for(const [mode,makeRequest] of [
  ['cases',runDir=>({cases:'/external/cases',case_root:null,out:runDir})],
  ['case_root',runDir=>({cases:null,case_root:'/external/root',out:runDir})],
 ]){
  const varsFix=await runDirFixture(t,'supernode-vars',makeRequest);
  const varsRun=runSavedFixture({expectedPath:varsFix.expectedPath,nested:varWithVars,expected:{supernode_variables:definitions},variableBoundary});
  const varsSaved=await varsRun.promise;
  assert.deepEqual(varsSaved,{...outerValid,supernode_variable_boundary:variableBoundary});
  assert.deepEqual(varsRun.records.find(r=>r.phase==='supernode_saved_nested_graph'),{
   phase:'supernode_saved_nested_graph',graph:varWithVars,topology:{input:'input',calculator:'calc',output:'output'},
   main_audit_skipped:true,main_audit_skip_reason:'external_case_run',external_case_mode:mode,settings_applied:false,
  });
  const calcFix=await runDirFixture(t,'supernode-calc',makeRequest);
  const calcRun=runSavedFixture({expectedPath:calcFix.expectedPath,nested:calcWithVars,expected:{}});
  assert.deepEqual(await calcRun.promise,outerValid);
  assert.deepEqual(calcRun.records.find(r=>r.phase==='supernode_saved_nested_graph'),{
   phase:'supernode_saved_nested_graph',graph:calcWithVars,topology:{input:'input',calculator:'calc',output:'output'},
   main_audit_skipped:true,main_audit_skip_reason:'external_case_run',external_case_mode:mode,settings_applied:false,
  });
  await assert.rejects(runSavedFixture({expectedPath:varsFix.expectedPath,nested:calcWithVars,expected:{supernode_variables:definitions},variableBoundary}).promise,/UNEXPECTED_NODES/);
  await assert.rejects(runSavedFixture({expectedPath:calcFix.expectedPath,nested:varWithVars,expected:{}}).promise,/UNEXPECTED_NODES/);
  await assert.rejects(runSavedFixture({expectedPath:calcFix.expectedPath,nested:linkedCalc,expected:{}}).promise,/UNEXPECTED_NODES/);
  await assert.rejects(runSavedFixture({expectedPath:calcFix.expectedPath,nested:dupCalc,expected:{}}).promise,/UNEXPECTED_NODES/);
 }
});

test('missing supernode-audit.json stays fail-closed unless request.json confirms an external run',async t=>{
 const otherDir=await mkdtemp(join(tmpdir(),'supernode-other-'));t.after(()=>rm(otherDir,{recursive:true,force:true}));
 const calcWithVars={...graph,nodes:[...graph.nodes,userVarsObj]};
 const cases=[
  runDir=>({cases:null,case_root:null,out:runDir}),
  undefined,
  '{invalid-json',
  runDir=>({cases:'',case_root:null,out:runDir}),
  runDir=>({cases:'   ',case_root:null,out:runDir}),
  runDir=>({cases:false,case_root:null,out:runDir}),
  runDir=>({cases:0,case_root:null,out:runDir}),
  runDir=>({cases:[],case_root:null,out:runDir}),
  runDir=>({cases:null,case_root:'',out:runDir}),
  runDir=>({cases:null,case_root:'   ',out:runDir}),
  runDir=>({cases:null,case_root:false,out:runDir}),
  runDir=>({cases:null,case_root:0,out:runDir}),
  runDir=>({cases:null,case_root:[],out:runDir}),
  ()=>({cases:'/external/cases',case_root:null,out:otherDir}),
  ()=>({cases:'/external/cases',case_root:null,out:''}),
 ];
 for(const req of cases){
  const fix=await runDirFixture(t,'supernode-calc',req);
  await assert.rejects(runSavedFixture({expectedPath:fix.expectedPath,nested:calcWithVars,expected:{}}).promise,/SUPERNODE_MAIN_AUDIT_MISSING/);
 }
});

test('present supernode-audit.json errors and invalid contents stay fail-closed on external runs',async t=>{
 const ext=await runDirFixture(t,'supernode-calc',runDir=>({cases:'/external/cases',case_root:null,out:runDir}));
 const calcWithVars={...graph,nodes:[...graph.nodes,userVarsObj]};
 await writeFile(join(ext.stageDir,'supernode-audit.json'),'{not-json');
 await assert.rejects(runSavedFixture({expectedPath:ext.expectedPath,nested:calcWithVars,expected:{}}).promise,SyntaxError);
 await writeFile(join(ext.stageDir,'supernode-audit.json'),'null');
 await assert.rejects(runSavedFixture({expectedPath:ext.expectedPath,nested:calcWithVars,expected:{}}).promise,/COLD_CONTAINER_CHANGED/);
 await writeFile(join(ext.stageDir,'supernode-audit.json'),JSON.stringify({status:'FAIL',container:'parent',source:'import',topology:[{input:'input',calculator:'calc',output:'output'}]}));
 await assert.rejects(runSavedFixture({expectedPath:ext.expectedPath,nested:calcWithVars,expected:{}}).promise,/COLD_CONTAINER_CHANGED/);
 await writeFile(join(ext.stageDir,'supernode-audit.json'),JSON.stringify({status:'PASS',container:'wrong',source:'import',topology:[{input:'input',calculator:'calc',output:'output'}]}));
 await assert.rejects(runSavedFixture({expectedPath:ext.expectedPath,nested:calcWithVars,expected:{}}).promise,/COLD_CONTAINER_CHANGED/);
 const eisdir=await runDirFixture(t,'supernode-calc',runDir=>({cases:'/external/cases',case_root:null,out:runDir}));
 await mkdir(join(eisdir.stageDir,'supernode-audit.json'));
 await assert.rejects(runSavedFixture({expectedPath:eisdir.expectedPath,nested:calcWithVars,expected:{}}).promise,{code:'EISDIR'});
});

test('explicit expectedPath is required when provided and takes precedence over args',async t=>{
 const ext=await runDirFixture(t,'supernode-calc',runDir=>({cases:'/external/cases',case_root:null,out:runDir}));
 const builtin=await runDirFixture(t,'supernode-calc',runDir=>({cases:null,case_root:null,out:runDir}));
 const calcWithVars={...graph,nodes:[...graph.nodes,userVarsObj]};
 await assert.rejects(runSavedFixture({expectedPath:'',args:['--expected',ext.expectedPath],nested:calcWithVars,expected:{}}).promise,/SUPERNODE_EXPECTED_PATH/);
 const run=runSavedFixture({expectedPath:ext.expectedPath,args:['--expected',builtin.expectedPath],nested:calcWithVars,expected:{}});
 assert.deepEqual(await run.promise,outerValid);
 assert.equal(run.records.find(r=>r.phase==='supernode_saved_nested_graph')?.main_audit_skipped,true);
 await assert.rejects(runSavedFixture({expectedPath:builtin.expectedPath,args:['--expected',ext.expectedPath],nested:calcWithVars,expected:{}}).promise,/SUPERNODE_MAIN_AUDIT_MISSING/);
});

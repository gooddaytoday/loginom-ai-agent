import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import { inspectNodeTarget, prepareNodeTarget, releaseNodeTarget, verifyNodeTargetEffect } from '../lib/node-target.mjs';
import { describeNodeTypes, validateNodeTargetRequest } from '../lib/node-contracts.mjs';
import {createExecutionJournal,journalCopy} from '../lib/execution-journal.mjs';
const ref = id => ({ document_id: 'doc', workflow_id: 'wf', node_id: id });
const workflow = { workflow_id: 'wf', tab_tid: 'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1', prefix: 'MF;TF-1', navigation_path: [{tid:'path',label:'Scenario'}] };
const source = { ref: ref('source'), type: 'imports.text', label: 'Source', position: {x:8,y:8}, inputs: [], outputs: [0] };
const request = () => ({ document_id:'doc', workflow_ref:workflow, target:{kind:'new',type:'transform.union_data',label:'Target',position:{x:160,y:160}}, inputs:[{source:ref('source'),output:0,input:0},{source:ref('source'),output:0,input:1},{source:ref('source'),output:0,input:2}] });
test('W1 builtin is existing-only before any browser work',()=>{
 assert.throws(()=>validateNodeTargetRequest({...request(),target:{kind:'new',type:'variables.user'},inputs:[]}),/existing/);
});
for(const kind of ['variables','control'])test('W1 '+kind+' links retain table ordinal zero and preserve omitted variable links',async()=>{
 const f=fixture();f.graph.nodes[0].variable_outputs=[{kind:'variables',port:4,port_guid:'same'}];
 f.graph.nodes.push({ref:ref('target'),type:'transform.union_data',label:'Target',inputs:[0,1],outputs:[0],variable_inputs:[{kind:'variables',port:0,port_guid:'v'},{kind:'control',port:0,port_guid:'c'}]});
 const mutate=f.adapter.mutate;f.adapter.mutate=async effect=>{
  if(effect.parameters.edge?.kind){f.calls.push('variable_connect');(f.graph.variable_links??=[]).push({...effect.parameters.edge,source_port_guid:'same',target_port_guid:kind==='variables'?'v':'c'});return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};}
  return mutate(effect);
 };
 const r={...request(),target:{kind:'existing',type:'transform.union_data',ref:ref('target')},inputs:[{source:ref('source'),output:0,input:0}],variable_inputs:[{source:ref('source'),output:4,input:0,kind}]};
 const result=await f.run(r);assert.equal(result.status,'SUCCEEDED',result.error);assert.deepEqual(f.calls,['connect','variable_connect']);
 assert.equal(f.graph.links[0].input,0);assert.equal(result.variable_links[0].kind,kind);
 const next=await prepareNodeTarget({request:{...r,inputs:[],variable_inputs:[]},operation:{id:'next',deadline:Date.now()+10000},adapter:f.adapter,record:async e=>e});
 assert.equal(next.status,'SUCCEEDED',next.error);assert.equal(f.graph.variable_links.length,1);
});
for(const change of [r=>{r.variable_inputs[0].source.workflow_id='foreign';},r=>{r.variable_inputs.push({...r.variable_inputs[0]});},r=>{r.variable_inputs[0].kind='table';},r=>{r.variable_inputs[0].kind='control';r.variable_inputs[0].input=1;}])test('W1 rejects invalid variable inputs before observation',()=>{
 const r={...request(),variable_inputs:[{source:ref('source'),output:4,input:0,kind:'variables'}]};change(r);assert.throws(()=>validateNodeTargetRequest(r));
});
function fixture() {
 let graph={complete:true,document_id:'doc',workflow_ref:workflow,nodes:[structuredClone(source)],links:[]};
 const calls=[],events=[],operation={id:'op',deadline:Date.now()+10000};
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},positionMatches:(n,p)=>JSON.stringify(n.position)===JSON.stringify(p),
  reconcile:async()=>({verified:false}),mutate:async(effect)=>{
   calls.push(effect.kind);const p=effect.parameters;
   if(effect.kind==='create')graph.nodes.push({ref:ref('target'),type:p.type,label:'Union',position:p.position,inputs:[0,1],outputs:[0]});
   if(effect.kind==='rename')graph.nodes[1].label=p.label;
   if(effect.kind==='move')graph.nodes[1].position=p.position;
   if(effect.kind==='connect')graph.links.push(p.edge);
   if(effect.kind==='add_input')graph.nodes[1].inputs.push(p.input);
   if(effect.kind==='remove_link')graph.links=graph.links.filter(e=>JSON.stringify(e)!==JSON.stringify(p.edge));
   return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
  }};
 return {adapter,operation,calls,events,get graph(){return graph;},run:(r=request())=>prepareNodeTarget({request:r,operation,adapter,record:async e=>{events.push(e);return e;}})};
}
// Loginom writes both captions into the tid of a connection and of an execution-order link, and the reader sorts by tid.
function drawForeign(graph,links){
 const label=id=>graph.nodes.find(n=>n.ref.node_id===id).label.replaceAll(' ','_');
 const read=links.map(([source,output,target,input])=>({tid:'MF;TF-1;Graph;'+label(source)+'|'+output+'|'+label(target)+'|'+input,source,target})).sort((a,b)=>a.tid<b.tid?-1:1);
 graph.foreign_links=read.map(l=>l.tid);graph.foreign_link_ends=read.map(({source,target})=>({source,target}));
}
function linkedFixture(){
 const f=fixture(),links=[['server','Output_Connection-0','import','Input_Connection-0'],['source','Output_Order','import','Input_Order'],['server','Output_Connection-0','other','Input_Connection-0']];
 for(const [id,label] of [['import','Импорт'],['server','Сервер'],['other','Другой импорт']])f.graph.nodes.push({ref:ref(id),type:'imports.database',label,position:{x:8,y:8},inputs:[],outputs:[0]});
 drawForeign(f.graph,links);let after=()=>{};
 f.adapter.mutate=async effect=>{
  f.calls.push(effect.kind);f.graph.nodes.find(n=>n.ref.node_id===effect.parameters.ref.node_id).label=effect.parameters.label;
  drawForeign(f.graph,links);after(f.graph,links);return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
 };
 return {...f,graph:f.graph,then:change=>{after=change;},rename:(id,label)=>f.run({...request(),inputs:[],target:{kind:'existing',type:'imports.database',ref:ref(id),label}})};
}
for(const [id,label] of [['import','Ящик'],['server','Архив продаж'],['other','Архив']])test('a node keeps its connection and order links through a rename: '+id,async()=>{
 const f=linkedFixture(),result=await f.rename(id,label);
 assert.equal(result.status,'SUCCEEDED',result.error);assert.deepEqual(f.calls,['rename']);assert.equal(result.node.label,label);
});
for(const [name,change] of [
 ['its own link is gone',(g,links)=>drawForeign(g,links.slice(1))],
 ['its own link leads elsewhere',(g,links)=>drawForeign(g,[['server','Output_Connection-0','source','Input_Connection-0'],...links.slice(1)])],
 ['its own link uses another port',(g,links)=>drawForeign(g,[['server','Output_Connection-0','import','Input_Connection-1'],...links.slice(1)])],
 ['a link of other nodes changed',(g,links)=>drawForeign(g,links.slice(0,2))],
 ['the ends are unknown',g=>{delete g.foreign_link_ends;}],
])test('a rename is not confirmed when '+name,async()=>{
 const f=linkedFixture();f.then(change);const result=await f.rename('import','Ящик');
 assert.equal(result.status,'AMBIGUOUS');assert.deepEqual(f.calls,['rename']);
});
test('manual graph edit after baseline and before the first gesture refuses the step without a write',async()=>{
 const f=fixture();
 const result=await prepareNodeTarget({request:request(),operation:f.operation,adapter:f.adapter,record:async e=>{
  if(e.phase==='node_target_checkpoint')f.graph.nodes[0].label='Edited by hand';
  return e;
 }});
 assert.equal(result.status,'NOT_APPLIED');
 assert.equal(result.error_code,'NODE_GRAPH_CONFLICT');
 assert.equal(result.partial_effect,false);
 assert.deepEqual(f.calls,[]);
 assert.equal(f.graph.nodes[0].label,'Edited by hand');
});
test('manual graph edit after an admitted create retains the new node and stops before any later gesture',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{
  const receipt=await mutate(effect);
  f.graph.nodes[0].label='Edited by hand';
  return receipt;
 };
 const result=await f.run();
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.error_code,undefined);
 assert.deepEqual(f.calls,['create']);
 assert.deepEqual(f.graph.nodes.map(node=>node.label),['Edited by hand','Union']);
});
test('node target saves its graph when the journal has already learned a node label as a secret',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'dock-target-journal-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const f=fixture(),record=createExecutionJournal({directory,metadata:{}});
 const secret='Customer source label';
 await record({phase:'node_apply_prepared',request:{parameters:{soap:{connection:{wsdl_auth:{secret}}}}}});
 f.graph.nodes[0].label=secret;
 const result=await prepareNodeTarget({request:request(),operation:f.operation,adapter:f.adapter,record});
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.equal(f.graph.nodes[0].label,secret);
 const lines=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 const checkpoint=lines.findLast(e=>e.phase==='node_target_checkpoint');
 assert.equal(checkpoint.target_state.final_graph.nodes[0].label,'[redacted]');
});

test('failed native marker records fresh topology privately without node labels or URLs',async()=>{
 const f=fixture();f.graph.nodes[0].label='https://private.invalid/?token=secret';
 const mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{
  if(effect.kind!=='connect')return mutate(effect);
  f.graph.nodes[1].position.x+=8;
  return {status:'AMBIGUOUS',cleanup_complete:true,effect_possible:true,error:{message:'Validated link target is no longer ready'}};
 };
 const r=await prepareNodeTarget({request:request(),operation:f.operation,adapter:f.adapter,record:async e=>{f.events.push(e);return journalCopy(e);}}),event=f.events.find(e=>e.phase==='node_target_link_graph_refused');
 assert.equal(r.status,'AMBIGUOUS',JSON.stringify(r));assert.match(r.error,/Graph effect needs reconciliation/);
 assert.equal(event.after.nodes[1].position.x,event.before.nodes[1].position.x+8);
 assert.deepEqual(event.after.links,[]);
 assert.doesNotMatch(JSON.stringify(event),/https:|private.invalid|secret/);
 assert.doesNotMatch(JSON.stringify(r),/label_digest|node_target_link_graph_refused/);
});
for(const uncertain of [-1,0,1])test('variable union first native caption change never repeats a connection, uncertain='+uncertain,async()=>{
 const f=fixture();f.graph.nodes[0].variable_outputs=[{kind:'variables',port:0,port_guid:'source-var'}];
 f.graph.nodes.push({...structuredClone(f.graph.nodes[0]),ref:ref('right'),label:'Right'});
 f.graph.nodes.push({ref:ref('union'),type:'variables.column_union',label:'Соединение (переменные)',inputs:[],outputs:[],
  variable_inputs:[0,1].map(port=>({kind:'variables',port,port_guid:'input-'+port})),variable_outputs:[{kind:'variables',port:0,port_guid:'out'}]});
 f.adapter.mutate=async effect=>{f.calls.push(effect.kind);const edge=effect.parameters.edge;
  f.graph.variable_links??=[];f.graph.variable_links.push({...edge,source_port_guid:'source-var',target_port_guid:'input-'+edge.input});
  f.graph.nodes[2].label=edge.input===0?'amount, empty':'amount, empty, amount, enabled';
  return {status:edge.input===uncertain?'AMBIGUOUS':'SUCCEEDED',cleanup_complete:edge.input!==uncertain,effect_possible:true};
 };
 const r={document_id:'doc',workflow_ref:workflow,target:{kind:'existing',type:'variables.column_union',ref:ref('union')},inputs:[],
  variable_inputs:['source','right'].map((id,input)=>({kind:'variables',source:ref(id),output:0,input}))};
 const result=await f.run(r);assert.equal(result.status,uncertain>=0?'AMBIGUOUS':'SUCCEEDED',result.error);
 if(uncertain>=0){await f.run(r);assert.deepEqual(f.calls,Array(uncertain+1).fill('connect'));assert.equal(f.graph.variable_links.length,uncertain+1);}
 else {assert.deepEqual(f.calls,['connect','connect']);assert.equal(f.graph.variable_links.length,2);}
});
test('a delayed native Union caption permits the next verified variable link',async()=>{
 const f=fixture();
 f.graph.interaction_ready=true;
 f.graph.foreign_links=[];
 f.graph.nodes[0].variable_outputs=[{kind:'variables',port:0,port_guid:'source-var'}];
 f.graph.nodes.push({...structuredClone(f.graph.nodes[0]),ref:ref('right'),label:'Right',
  variable_outputs:[{kind:'variables',port:0,port_guid:'right-var'}]});
 f.graph.nodes.push({ref:ref('union'),type:'variables.column_union',label:'Соединение (переменные)',inputs:[],outputs:[],
  variable_inputs:[0,1].map(port=>({kind:'variables',port,port_guid:'input-'+port})),
  variable_outputs:[{kind:'variables',port:0,port_guid:'out'}]});
 const observe=f.adapter.observe;
 let delayed;
 f.adapter.observe=async()=>{
  const previous=delayed;delayed=undefined;
  return previous??observe();
 };
 f.adapter.mutate=async effect=>{
  const edge=effect.parameters.edge;
  f.calls.push(effect.kind);
  (f.graph.variable_links??=[]).push({...edge,source_port_guid:edge.input===0?'source-var':'right-var',target_port_guid:'input-'+edge.input});
  if(edge.input===0)delayed=structuredClone(f.graph);
  f.graph.nodes[2].label=edge.input===0?'amount':'amount, enabled';
  return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
 };
 const result=await f.run({document_id:'doc',workflow_ref:workflow,
  target:{kind:'existing',type:'variables.column_union',ref:ref('union')},inputs:[],
  variable_inputs:['source','right'].map((id,input)=>({source:ref(id),output:0,input,kind:'variables'}))});
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.equal(result.node.label,'amount, enabled');
 assert.deepEqual(f.calls,['connect','connect']);
 assert.equal(f.graph.variable_links.length,2);
});
for(const replacement of ['source','output'])test('existing text export refuses '+replacement+' replacement without advising a second export',async()=>{
 const f=fixture();
 f.graph.nodes.push({ref:ref('export'),type:'exports.text',label:'CSV',inputs:[0],outputs:[]});
 f.graph.nodes[0].outputs=[0,1];
 f.graph.nodes.push({...structuredClone(source),ref:ref('formatted')});
 f.graph.links.push({source:'source',output:0,target:'export',input:0});
 const before=structuredClone(f.graph);
 const result=await f.run({document_id:'doc',workflow_ref:workflow,
  target:{kind:'existing',type:'exports.text',ref:ref('export')},
  inputs:[{source:ref(replacement==='source'?'formatted':'source'),output:replacement==='output'?1:0,input:0}]});
 assert.equal(result.status,'NOT_APPLIED');
 assert.equal(result.cleanup_complete,true);
 assert.equal(result.partial_effect,false);
 assert.match(result.error,/unowned link/);
 assert.match(result.error,/upstream chain/);
 assert.match(result.error,/final formatting before.*Export/);
 assert.match(result.error,/Do not create a second Export/);
 assert.doesNotMatch(result.error,/use a NEW exports.text target|target.kind:"new"/);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.graph,before);
 const reconfigure=await prepareNodeTarget({request:{document_id:'doc',workflow_ref:workflow,
  target:{kind:'existing',type:'exports.text',ref:ref('export')},inputs:[]},
  operation:{id:'reconfigure',deadline:Date.now()+10000},adapter:f.adapter,record:async e=>e});
 assert.equal(reconfigure.status,'SUCCEEDED',reconfigure.error);
 assert.deepEqual(f.calls,[]);
 assert.deepEqual(f.graph,before);
});
for(const kind of ['variables','control'])for(const automatic of [false,true])test('W1 creates a target with '+kind+' input and owned automatic link='+automatic,async()=>{
 const f=fixture();f.graph.nodes[0].variable_outputs=[{kind:'variables',port:4,port_guid:'source-var'}];
 const mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{
  const edge=effect.parameters.edge;
  if(effect.kind==='reveal_control'){
   f.calls.push(effect.kind);f.graph.nodes[1].variable_inputs=[{kind:'control',port:0,port_guid:'target-control',native_index:0}];f.graph.nodes[1].other_ports=['Input_ControlVar'];
  }else if(effect.kind==='remove_link'&&edge.kind){f.calls.push('variable_remove');f.graph.variable_links=f.graph.variable_links.filter(e=>e.output!==edge.output);}
  else if(effect.kind==='connect'&&edge.kind){f.calls.push('variable_connect');(f.graph.variable_links??=[]).push({...edge,source_port_guid:'source-var',target_port_guid:'target-'+kind});}
  else {
   const result=await mutate(effect);
   if(effect.kind==='create'){
    if(kind==='variables')f.graph.nodes[1].variable_inputs=[{kind,port:0,port_guid:'target-variables',native_index:0}];
    if(automatic&&kind==='variables')f.graph.variable_links=[{source:'source',output:0,target:'target',input:0,kind,source_port_guid:'auto-source',target_port_guid:'target-variables'}];
   }
   return result;
  }
  return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
 };
 const r={...request(),target:{kind:'new',type:'transform.union_data',position:{x:160,y:160}},inputs:[],variable_inputs:[{source:ref('source'),output:4,input:0,kind}]};
 const result=await f.run(r);assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['create',...(kind==='control'?['reveal_control']:automatic?['variable_remove']:[]),'variable_connect']);
 assert.equal(result.variable_links[0].output,4);assert.equal(result.variable_links[0].kind,kind);
});
test('W1 rejects an absent source variable port before creating a target',async()=>{
 const f=fixture(),r={...request(),variable_inputs:[{source:ref('source'),output:4,input:0,kind:'variables'}]};
 const result=await f.run(r);assert.equal(result.status,'NOT_APPLIED');assert.match(result.error,/Source variable/);assert.deepEqual(f.calls,[]);
});
// Reduced from rest-countries:graph:0, 2026-10-24T11:02:34.527Z:
// native dropped (520,580) at (520,584) and connected a nearby REST reference.
function restServiceCase() {
 const before={complete:true,document_id:'doc',workflow_ref:workflow,dom_epoch:1,nodes:[structuredClone(source),
  {ref:ref('6189a786-6e61-4e63-baf5-d339c733a2dd'),type:'bg-vendor-icon-restclientconnection',label:'↶Frankfurter REST',position:{x:400,y:592},inputs:[],outputs:[],other_ports:['Output_Connection-0']}],links:[],foreign_links:[]};
 const created={ref:ref('3be12285-f45f-4e5b-980b-0f2dd980c3fe'),type:'integration.rest_request',label:'REST-запрос',position:{x:520,y:584},inputs:[0],outputs:[0,1],other_ports:['Input_Connection-0']};
 const edge={tid:'MF;TF-1;Graph;↶Frankfurter_REST|Output_Connection-0|REST-запрос|Input_Connection-0',source:before.nodes[1].ref.node_id,target:created.ref.node_id,output:'connection:0',input:'connection:0'};
 const after={...structuredClone(before),nodes:[...structuredClone(before.nodes),created],foreign_links:[edge.tid],rest_connection_links:[edge]};
 const effect={id:'rest-countries:graph:0',kind:'create',parameters:{kind:'new',type:'integration.rest_request',position:{x:520,y:580}},before};
 return {before,after,effect,edge,created};
}
test('D31 saved REST creation accepts only the native service edge to its new GUID',()=>{
 const c=restServiceCase(),proof=verifyNodeTargetEffect(c.effect,c.after,()=>true);
 assert.equal(proof?.node_id,c.created.ref.node_id);
 assert.deepEqual(proof.auto_created_service_links,[c.edge]);
});
for(const changed of ['untyped','source GUID','source type','target GUID','target document','service output','service input','second service','unknown foreign','unrelated graph','wrong created type'])test('D31 rejects '+changed+' in REST auto connection',()=>{
 const c=restServiceCase(),e=c.after.rest_connection_links[0];
 if(changed==='untyped')delete c.after.rest_connection_links;
 if(changed==='source GUID')e.source='foreign';
 if(changed==='source type')c.after.nodes[1].type=c.before.nodes[1].type='imports.text';
 if(changed==='target GUID')e.target=source.ref.node_id;
 if(changed==='target document')c.created.ref.document_id='foreign';
 if(changed==='service output')e.output=0;
 if(changed==='service input')e.input=0;
 if(changed==='second service'){c.after.rest_connection_links.push({...e,tid:'second'});c.after.foreign_links.push('second');}
 if(changed==='unknown foreign')c.after.foreign_links.push('untyped-new-link');
 if(changed==='unrelated graph')c.after.nodes[0].label='changed';
 if(changed==='wrong created type')c.created.type='transform.union_data';
 assert.equal(verifyNodeTargetEffect(c.effect,c.after,()=>true),null);
});
for(const lostReply of [null,'create','remove_link'])test('D31 removes only its auto service edge without replay after lost '+lostReply,async()=>{
 const c=restServiceCase(),f=fixture();let graph=structuredClone(c.before),lost=false;
 const {createNodeTargetBrowserAdapter}=await import('../lib/node-target-browser.mjs');
 f.adapter.positionMatches=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',execute:async()=>{throw Error('No browser in graph fixture');}}).positionMatches;
 f.adapter.observe=async()=>structuredClone(graph);
 f.adapter.mutate=async effect=>{
  f.calls.push(effect.kind);
  if(effect.kind==='create')graph=structuredClone(c.after);
  if(effect.kind==='remove_link'){
   assert.deepEqual(effect.parameters.edge,c.edge);graph.foreign_links=[];graph.rest_connection_links=[];
  }
  if(effect.kind==='rename'){
   assert.deepEqual(graph.foreign_links,[]);graph.nodes.find(n=>n.ref.node_id===c.created.ref.node_id).label=effect.parameters.label;
  }
  if(effect.kind===lostReply&&!lost){lost=true;throw Error('lost reply');}
  return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};
 };
 const r={document_id:'doc',workflow_ref:workflow,target:{...c.effect.parameters,label:'Countries'},inputs:[]},deadline=f.operation.deadline;
 if(lostReply){assert.equal((await f.run(r)).status,'AMBIGUOUS');f.adapter.reconcile=async()=>({verified:true,cleanup_complete:true});}
 const result=await f.run(r);assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['create','remove_link','rename']);assert.equal(result.node.ref.node_id,c.created.ref.node_id);
 assert.equal(f.operation.deadline,deadline);assert.equal((await f.run(r)).replayed,true);assert.equal(f.calls.length,3);
});
test('graph phase creates, renames and connects three inputs under one operation; replay is read-only',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);assert.equal(r.configured,false);assert.equal(f.graph.links.length,3);
 assert.deepEqual(f.calls,['create','rename','connect','connect','add_input','connect']);const again=await f.run();assert.equal(again.replayed,true);assert.equal(f.calls.length,6);
 assert.equal(f.events.filter(e=>e.phase==='node_target_effect_prepared').length,6);
});
test('invalid source output is rejected before creation',async()=>{
 const f=fixture(),r=request();r.inputs[0].output=4;assert.equal((await f.run(r)).status,'NOT_APPLIED');assert.equal(f.calls.length,0);
});
test('tree_io rejects a tree source for a tabular target before creation',async()=>{
 const f=fixture();f.graph.nodes[0].output_kinds=['tree'];
 const result=await f.run();assert.equal(result.status,'NOT_APPLIED');
 assert.match(result.error,/Incompatible.*port/);assert.deepEqual(f.calls,[]);
});
test('lost response after drop retains pending and never creates a duplicate',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;f.adapter.mutate=async e=>{await mutate(e);throw new Error('lost response');};
 assert.equal((await f.run()).status,'AMBIGUOUS');assert.equal((await f.run()).status,'AMBIGUOUS');assert.deepEqual(f.calls,['create']);assert.equal(f.graph.nodes.length,2);
});
test('automatic placement is retained across a lost creation reply without selecting or creating twice',async()=>{
 const f=fixture(),r=request();delete r.target.position;let choices=0;
 f.adapter.choosePosition=async()=>{choices++;return {x:320,y:256};};
 const mutate=f.adapter.mutate;let lost=true;
 f.adapter.mutate=async effect=>{const receipt=await mutate(effect);if(effect.kind==='create'&&lost){lost=false;throw Error('lost');}return receipt;};
 assert.equal((await f.run(r)).status,'AMBIGUOUS');
 assert.deepEqual(f.operation.targetPhase.newPosition,{x:320,y:256});
 f.adapter.reconcile=async()=>({verified:true,cleanup_complete:true});
 assert.equal((await f.run(r)).status,'SUCCEEDED');
 assert.equal(choices,1);assert.equal(f.calls.filter(k=>k==='create').length,1);
 assert.equal(r.target.position,undefined);
});
test('no free visible position refuses before creating a node',async()=>{
 const f=fixture(),r=request();delete r.target.position;
 f.adapter.choosePosition=async()=>{throw Error('no free visible position');};
 assert.equal((await f.run(r)).status,'NOT_APPLIED');assert.deepEqual(f.calls,[]);
});
test('automatic placement reobserves and revalidates before its first graph gesture',async()=>{
 const f=fixture(),r=request();delete r.target.position;let choices=0;const admitted=[],deadline=f.operation.deadline;
 f.adapter.preflight=async(_,graph,limit)=>{admitted.push(graph.nodes[0].position.x);assert.equal(limit,deadline);};
 f.adapter.choosePosition=async(_,graph,limit)=>{
  assert.equal(limit,deadline);assert.deepEqual(f.calls,[]);assert.equal(graph.nodes[0].position.x,choices*8);
  if(++choices<3){f.graph.nodes[0].position.x=choices*8;throw Object.assign(Error('Graph changed before automatic placement'),{code:'NODE_PLACEMENT_GRAPH_CHANGED'});}
  return {x:320,y:256};
 };
 f.graph.nodes[0].position.x=0;
 const result=await f.run(r);assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(admitted,[0,8,16]);assert.equal(f.calls.filter(k=>k==='create').length,1);
 assert.equal(f.operation.targetPhase.baseline.nodes[0].position.x,16);assert.equal(f.operation.deadline,deadline);
});
test('placement refresh refuses a missing source before any creation',async()=>{
 const f=fixture(),r=request();delete r.target.position;let choices=0;
 f.adapter.choosePosition=async()=>{choices++;f.graph.nodes=[];throw Object.assign(Error('Graph changed before automatic placement'),{code:'NODE_PLACEMENT_GRAPH_CHANGED'});};
 const result=await f.run(r);assert.equal(result.status,'NOT_APPLIED');assert.match(result.error,/Node identity is absent/);
 assert.equal(choices,1);assert.deepEqual(f.calls,[]);
});
for(const changed of ['workflow','source output'])test('placement refresh keeps original '+changed+' admission',async()=>{
 const f=fixture(),r=request();delete r.target.position;let choices=0;
 f.adapter.choosePosition=async()=>{
  choices++;
  if(changed==='workflow')f.graph.workflow_ref={...f.graph.workflow_ref,workflow_id:'foreign'};
  else f.graph.nodes[0].outputs=[];
  throw Object.assign(Error('Graph changed before automatic placement'),{code:'NODE_PLACEMENT_GRAPH_CHANGED'});
 };
 const result=await f.run(r);assert.equal(result.status,'NOT_APPLIED');assert.equal(choices,1);assert.deepEqual(f.calls,[]);
 assert.match(result.error,changed==='workflow'?/original prepared workflow/:/Source tabular output does not exist/);
});
test('placement graph refresh is bounded and retains the original deadline',async t=>{
 t.mock.timers.enable({apis:['Date'],now:10000});
 for(const expire of [false,true]){
  const f=fixture(),r=request();delete r.target.position;let choices=0;
  const deadline=f.operation.deadline;
  f.adapter.choosePosition=async()=>{choices++;if(expire)t.mock.timers.tick(10001);throw Object.assign(Error('Graph changed before automatic placement'),{code:'NODE_PLACEMENT_GRAPH_CHANGED'});};
  const result=await f.run(r);assert.equal(result.status,'NOT_APPLIED');assert.equal(choices,expire?1:3);assert.deepEqual(f.calls,[]);
  assert.equal(f.operation.deadline,deadline);
  assert.match(result.error,expire?/deadline exceeded/:/Graph changed before automatic placement/);
 }
});
test('an unclassified placement error never authorizes observation retry',async()=>{
 const f=fixture(),r=request();delete r.target.position;let choices=0;
 f.adapter.choosePosition=async()=>{choices++;throw Error('Graph changed before automatic placement');};
 assert.equal((await f.run(r)).status,'NOT_APPLIED');assert.equal(choices,1);assert.deepEqual(f.calls,[]);
});
test('native placement mismatch is a classified read-only refusal',async()=>{
 const {createNodeTargetBrowserAdapter}=await import('../lib/node-target-browser.mjs');let calls=0;
 const adapter=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',execute:async code=>{
  calls++;assert.ok(code.includes('async function readGraph'));return {complete:true,nodes:[]};
 }});
 await assert.rejects(adapter.choosePosition(request(),{complete:true,nodes:['old']},Date.now()+1000),{code:'NODE_PLACEMENT_GRAPH_CHANGED'});
 assert.equal(calls,1);
});
test('unrelated graph mutation cannot be accepted as successful creation',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;f.adapter.mutate=async e=>{const r=await mutate(e);f.graph.nodes[0].label='unexpected';return r;};
 assert.equal((await f.run()).status,'AMBIGUOUS');assert.equal(f.calls.length,1);
});
test('existing identity preserves unrequested properties and correct links without gestures',async()=>{
 const f=fixture();await f.run();const r=request();r.target={kind:'existing',type:'transform.union_data',ref:ref('target')};
 const op={id:'existing',deadline:Date.now()+10000};const result=await prepareNodeTarget({request:r,operation:op,adapter:f.adapter,record:async e=>e});
 assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(f.calls.length,6);
});
test('duplicate labels never resolve an existing target by label',async()=>{
 const f=fixture();f.graph.nodes.push({...structuredClone(source),ref:ref('different')});
 const r=request();r.target={kind:'existing',type:'imports.text',ref:ref('absent')};r.inputs=[];
 assert.equal((await f.run(r)).status,'NOT_APPLIED');assert.equal(f.calls.length,0);
});
test('journal failure before effect prevents gesture',async()=>{
 const f=fixture();const result=await prepareNodeTarget({request:request(),operation:f.operation,adapter:f.adapter,record:async()=>{throw new Error('disk');}});
 assert.equal(result.status,'NOT_APPLIED');assert.equal(f.calls.length,0);
});
test('contract rejects foreign references, dual targets and absent ports',()=>{
 const r=request();r.inputs[0].source.workflow_id='foreign';assert.throws(()=>validateNodeTargetRequest(r),/another workflow/);
 const dual=request();dual.target.ref=ref('x');assert.throws(()=>validateNodeTargetRequest(dual));
 const missing=request();missing.target.type='transform.calculator';assert.throws(()=>validateNodeTargetRequest(missing),/does not exist/);
});
test('selected cards distinguish semantics, support and all cache pins',()=>{
 const types=['transform.join_data','transform.union_data'];const a=describeNodeTypes(types,{runtime:'1',skill:'a'});const b=describeNodeTypes(types,{runtime:'1',skill:'b'});
 assert.match(a[0].semantics,/keys/);assert.match(a[1].semantics,/duplicates/);assert.notEqual(a[0].cache_key,b[0].cache_key);assert.equal(a[0].full_node_apply_available,false);
 assert.throws(()=>describeNodeTypes(['transform.not_registered']));assert.throws(()=>describeNodeTypes([types[0],types[0]]));
});
test('lost-reply recovery requires both a completed receipt and the exact graph delta',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;let first=true;
 f.adapter.mutate=async e=>{const r=await mutate(e);if(first){first=false;throw new Error('lost');}return r;};
 assert.equal((await f.run()).status,'AMBIGUOUS');f.adapter.reconcile=async()=>({verified:true,cleanup_complete:true});
 const result=await f.run();assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(f.calls.filter(c=>c==='create').length,1);
});
test('a recovered receipt cannot authorize an unrelated graph change',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;f.adapter.mutate=async e=>{await mutate(e);throw new Error('lost');};await f.run();
 f.adapter.reconcile=async()=>({verified:true,cleanup_complete:true});f.graph.nodes[0].label='foreign';assert.equal((await f.run()).status,'AMBIGUOUS');
});
test('strict pre-effect refusal does not claim a created node',async()=>{
 const f=fixture();f.adapter.mutate=async()=>({status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});const r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.equal(r.partial_effect,false);
});
test('correct automatic link is retained; a wrong owned automatic link alone is removed',async()=>{
 for(const output of [0,1]){
  const f=fixture();f.graph.nodes[0].outputs=[0,1];const mutate=f.adapter.mutate;
  f.adapter.mutate=async e=>{const result=await mutate(e);if(e.kind==='create')f.graph.links.push({source:'source',output,target:'target',input:0});return result;};
  const r=await f.run();assert.equal(r.status,'SUCCEEDED',r.error);
  assert.equal(f.calls.filter(c=>c==='remove_link').length,output===0?0:1);
  assert.equal(f.graph.nodes[0].outputs.length,2);assert.equal(f.graph.links.length,3);
 }
});
test('additional port gaps fail before any creation',async()=>{
 const f=fixture(),r=request();r.inputs=[{source:ref('source'),output:0,input:3}];const result=await f.run(r);
 assert.equal(result.status,'NOT_APPLIED');assert.equal(f.calls.length,0);
});
test('cancellation at the durable pre-gesture boundary does not start a gesture',async()=>{
 const f=fixture(),controller=new AbortController();
 const result=await prepareNodeTarget({request:request(),operation:f.operation,adapter:f.adapter,signal:controller.signal,
  record:async e=>{if(e.phase==='node_target_effect_prepared')controller.abort();return e;}});
 assert.equal(result.status,'NOT_APPLIED');assert.equal(result.pending,null);assert.equal(f.calls.length,0);
});

test('native adapter waits out a transient mask without sending a mutation',async()=>{
 const {createNodeTargetBrowserAdapter}=await import('../lib/node-target-browser.mjs');let reads=0,waits=0;
 const adapter=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',execute:async code=>{
  assert.ok(!code.includes('async function mutateGraph'));
  if(code.includes('waitForFunction')){waits++;return true;}
  if(++reads===1)throw new Error('Graph is blocked');return {complete:true};
 }});
 assert.deepEqual(await adapter.observe(request(),Date.now()+1000),{complete:true});assert.equal(reads,2);assert.equal(waits,1);
});
test('native adapter never retries a foreign-workflow read error',async()=>{
 const {createNodeTargetBrowserAdapter}=await import('../lib/node-target-browser.mjs');let calls=0;
 const adapter=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',execute:async()=>{calls++;throw new Error('Prepared workflow changed');}});
 await assert.rejects(adapter.observe(request(),Date.now()+1000),/workflow changed/);assert.equal(calls,1);
});
for(const [label,persistent,budget] of [
 ['transient paint',false,1000],
 ['caller deadline',true,800],
 ['render deadline',true,20000],
])test('native adapter rechecks full graph and bounds pending port observation: '+label,async t=>{
 const {createNodeTargetBrowserAdapter}=await import('../lib/node-target-browser.mjs');
 t.mock.timers.enable({apis:['Date','setTimeout'],now:10000});
 const started=Date.now(),limit=Math.min(budget,15000),reads=[],outcome={};let paints=0;
 const adapter=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',execute:async code=>{
  assert.ok(!code.includes('async function mutateGraph'));
  if(code.includes('requestAnimationFrame')){paints++;return true;}
  assert.ok(code.includes('async function readGraph'));
  reads.push(Date.now()-started);
  if(persistent||reads.length===1)throw Error('Visible port identity is not rendered');
  return {complete:true,nodes:['unchanged'],links:['unchanged']};
 }});
 void adapter.observe(request(),started+budget).then(result=>{outcome.result=result;},error=>{outcome.error=error;});
 // Flush browser-read microtasks between fake-clock ticks; no real retry delay
 // or mutation is needed to exercise the caller and 15-second render bounds.
 for(let elapsed=0;elapsed<=limit+80;elapsed+=20){
  await new Promise(setImmediate);
  if(outcome.result||outcome.error)break;
  t.mock.timers.tick(20);
 }
 if(persistent){
  assert.match(outcome.error?.message??'observation did not settle',/Visible port identity is not rendered/);
  assert.equal(reads[0],0);assert.ok(reads.length>2);
  assert.ok(reads.at(-1)>=limit);assert.ok(reads.at(-1)<limit+80);
  assert.ok(reads.slice(0,-1).every(elapsed=>elapsed<limit));
  assert.equal(paints,reads.length-1);return;
 }
 assert.deepEqual(outcome.result,{complete:true,nodes:['unchanged'],links:['unchanged']});
 assert.deepEqual(reads,[0,80]);assert.equal(paints,1);
});
test('Union lost Input_Add or connection reply cannot create a duplicate on retry',async()=>{
 for(const kind of ['add_input','connect']){
  const f=fixture(),mutate=f.adapter.mutate;let lost=false;
  f.adapter.mutate=async e=>{const r=await mutate(e);if(e.kind===kind&&!lost){lost=true;throw Error('lost '+kind);}return r;};
  assert.equal((await f.run()).status,'AMBIGUOUS');const before=[...f.calls];assert.equal((await f.run()).status,'AMBIGUOUS');assert.deepEqual(f.calls,before);
  f.adapter.reconcile=async()=>({verified:true,cleanup_complete:true});assert.equal((await f.run()).status,'SUCCEEDED');
  assert.equal(f.calls.filter(x=>x==='add_input').length,1);assert.equal(f.graph.links.length,3);
 }
});

for(const lost of [false,true])test('pre-dispatch refusal cannot clear '+(lost?'lost post-refusal observation':'changed graph'),async()=>{
 const f=fixture();let refused=false;const observe=f.adapter.observe;
 f.adapter.observe=async()=>{if(refused&&lost)throw Error('observation lost');return observe();};
 f.adapter.mutate=async()=>{refused=true;if(!lost)f.graph.nodes[0].label='changed';return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true};};
 const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.equal(r.cleanup_complete,false);assert.ok(r.pending);
 assert.equal(f.operation.targetPhase.refusals?.length??0,0);
});

test('post-refusal graph evidence must be durably acknowledged before clearing pending',async()=>{
 const f=fixture();f.adapter.mutate=async()=>({status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
 const result=await prepareNodeTarget({request:request(),operation:f.operation,adapter:f.adapter,record:async e=>e.phase==='node_target_refusal_observed'?{...e,refusal:{}}:e});
 assert.equal(result.status,'AMBIGUOUS');assert.equal(result.cleanup_complete,false);assert.ok(result.pending);
});

test('selection timeout after create and rename retains partial remove pending even with completed cleanup',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;f.graph.nodes[0].outputs=[0,1];
 f.adapter.mutate=async e=>{
  if(e.kind==='remove_link'){f.calls.push(e.kind);return {status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:'selection timeout'};}
  const result=await mutate(e);if(e.kind==='create')f.graph.links.push({source:'source',output:1,target:'target',input:0});return result;
 };
 const first=await f.run();assert.equal(first.status,'AMBIGUOUS');assert.equal(first.partial_effect,true);
 assert.equal(f.operation.targetPhase.pending.kind,'remove_link');assert.deepEqual(f.calls,['create','rename','remove_link']);
 f.adapter.reconcile=async()=>({verified:true,cleanup_complete:true});
 const resumed=await f.run();assert.equal(resumed.status,'AMBIGUOUS');assert.equal(resumed.partial_effect,true);
 assert.equal(f.operation.targetPhase.pending.kind,'remove_link');assert.deepEqual(f.calls,['create','rename','remove_link']);
 assert.equal(f.graph.links.length,1);assert.equal(f.graph.nodes[1].label,'Target');
});


test('all node connections wait through a transient graph mask and still reject graph drift before linking',async()=>{
 const {createNodeTargetBrowserAdapter}=await import('../lib/node-target-browser.mjs');let reads=0,waits=0;
 const before={complete:true,dom_epoch:1,nodes:[],links:[]},after={complete:true,dom_epoch:2,nodes:[],links:[]};
 const adapter=createNodeTargetBrowserAdapter({origin:'http://example.test',build:'7.4.2',pinned:{},execute:async code=>{
  if(code.includes('waitForFunction')){waits++;return true;}
  assert.ok(code.includes('async function readGraph'));reads++;if(reads===2)throw Error('Graph is blocked');return reads===1?before:after;
 }});
 const r={target:{type:'transform.group_data'}};await adapter.observe(r,Date.now()+1000);
 const result=await adapter.mutate({id:'link',kind:'connect',before,parameters:{edge:{}}},Date.now()+1000);
 assert.equal(result.status,'NOT_APPLIED');assert.equal(result.effect_possible,false);assert.equal(reads,3);assert.equal(waits,1);
});

for(const fault of ['none','late_dom','changed_graph','possible_effect','cleanup_missing'])test('confirmed native connect refusal: '+fault,async()=>{
 const f=fixture(),mutate=f.adapter.mutate;let refused=false;
 f.adapter.mutate=async effect=>{
  if(effect.kind==='connect'&&!refused){refused=true;
   if(fault==='late_dom')f.graph.nodes[0].dom_epoch++;
   if(fault==='changed_graph')f.graph.nodes[0].label='changed';
   return {action_key:'link.create',operation_id:effect.id,status:'FAILED',phase:'preconditions',effect_possible:fault==='possible_effect',cleanup_complete:fault!=='cleanup_missing',error:{code:'CAPABILITY_ERROR',message:'not dispatched'}};
  }
  return mutate(effect);
 };
 const result=await f.run();
 if(['none','late_dom'].includes(fault)){assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(f.graph.links.length,3);assert.equal(f.calls.filter(k=>k==='create').length,1);assert.equal(f.operation.targetPhase.refusals.length,1);assert.equal(f.operation.targetPhase.refusals[0].receipt.native_status,'FAILED');}
 else{assert.equal(result.status,'AMBIGUOUS');assert.ok(f.operation.targetPhase.pending);assert.equal(f.graph.links.length,0);}
});

for(const fault of ['none','incomplete_receipt','changed_graph','wrong_id'])test('lost refused connect response recovery: '+fault,async()=>{
 const f=fixture(),mutate=f.adapter.mutate;let lost=false,receipt;
 f.adapter.mutate=async effect=>{
  if(effect.kind==='connect'&&!lost){lost=true;receipt={action_key:'link.create',operation_id:effect.id,status:'FAILED',phase:'preconditions',effect_possible:false,cleanup_complete:true,error:{code:'CAPABILITY_ERROR',message:'not dispatched'}};throw Error('lost response');}
  return mutate(effect);
 };
 assert.equal((await f.run()).status,'AMBIGUOUS');
 f.adapter.reconcile=async()=>({completed:fault!=='incomplete_receipt',verified:false,cleanup_complete:true,receipt:{...receipt,...(fault==='wrong_id'?{operation_id:'foreign'}:{})}});
 if(fault==='changed_graph')f.graph.nodes[0].label='changed';
 const result=await f.run();
 if(fault==='none'){assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(f.calls.filter(k=>k==='create').length,1);assert.equal(f.graph.links.length,3);assert.equal(f.operation.targetPhase.refusals.length,1);}
 else{assert.equal(result.status,'AMBIGUOUS');assert.ok(f.operation.targetPhase.pending);assert.equal(f.graph.links.length,0);}
});

// D40 live P08 №6 (Beta 2, ses_d81b3f512ffecPW13jXyDy9p7g, calc-sample): the new Calculator's DOM was rebound twice during
// the link drag, the drag lost its native connection owner and ended AMBIGUOUS (applying, mouse released, cleanup done)
// with no link made. The apply stayed AMBIGUOUS «Graph effect needs reconciliation» and recover refused «Original target
// effect remains unresolved». An unchanged complete graph proves the drag changed nothing: refuse it and repeat it once.
const lostDragOwner=effect=>({action_key:'link.create',operation_id:effect.id,status:'AMBIGUOUS',phase:'applying',effect_possible:true,cleanup_complete:true,
 error:{code:'CAPABILITY_ERROR',message:'page.evaluate: Error: Link validation drag owner changed: connection_first,source_cell; observed={"graph_mouse_down":true,"connection_first":false,"source_cell":false,"delegation_mouse_down":true,"graph_mouse_down_value":true,"delegation_mouse_down_value":true}\n    at eval'}});
for(const fault of ['none','moved','cleanup_missing','link_made','owner_seen'])test('D40 a released link drag that changed nothing is refused and repeated: '+fault,async()=>{
 const f=fixture(),mutate=f.adapter.mutate;let dragged=0;
 f.graph.interaction_ready=true;
 f.adapter.mutate=async effect=>{
  if(effect.kind==='connect'&&!dragged++){
   if(fault==='moved')f.graph.nodes[0].position={x:f.graph.nodes[0].position.x+40,y:f.graph.nodes[0].position.y};
   if(fault==='link_made'){await mutate(effect);}
   const r={...lostDragOwner(effect),cleanup_complete:fault!=='cleanup_missing'};
   // A handler that still had its source could have made a link: no graph comparison settles it.
   if(fault==='owner_seen')r.error={...r.error,message:r.error.message.replace('"source_cell":false','"source_cell":true')};
   return r;
  }
  return mutate(effect);
 };
 const result=await f.run();
 if(fault==='none'){
  assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(f.graph.links.length,3);assert.equal(f.calls.filter(k=>k==='create').length,1);
  assert.equal(f.operation.targetPhase.refusals.length,1);assert.equal(f.operation.targetPhase.refusals[0].receipt.native_status,'AMBIGUOUS');
 }else if(fault==='link_made'){
  assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(f.operation.targetPhase.refusals?.length??0,0);
 }else{assert.equal(result.status,'AMBIGUOUS');assert.ok(f.operation.targetPhase.pending);}
});
// Hunt run 08a, 2026-12-27: in a big scheme the press on the source port did not start the native drag. The link was not drawn,
// the scheme stayed as it was, and still the step was unknown for good and every release was refused.
const releasedDrag=effect=>({...lostDragOwner(effect),output:{},trace:[{event:'port_drag_attempt'},{event:'mouse_released'},{event:'action_failed'}],
 error:{code:'CAPABILITY_ERROR',message:'page.evaluate: Error: Link validation drag owner changed: graph_mouse_down,connection_first; observed={"graph_mouse_down":false,"connection_first":false,"source_cell":true,"delegation_mouse_down":true,"graph_mouse_down_value":false,"delegation_mouse_down_value":true}'}});
function releasedDragFixture(fault){
 const f=fixture(),mutate=f.adapter.mutate,observe=f.adapter.observe,waits=[];let dragged=0,late,looks=0;
 f.graph.interaction_ready=true;f.graph.nodes[0].locked=false;
 f.adapter.wait=async ms=>{waits.push(ms);};
 f.adapter.observe=async(...args)=>{
  if(dragged===1&&late&&++looks===2){const edge=late;late=undefined;await mutate(edge);}
  const g=await observe(...args);
  if(fault==='never_ready'&&dragged===1)g.interaction_ready=false;
  if(fault==='incomplete'&&dragged===1)g.complete=false;
  return g;
 };
 f.adapter.mutate=async effect=>{
  if(effect.kind!=='connect'||dragged++){const done=await mutate(effect);for(const n of f.graph.nodes)n.locked=false;return done;}
  const receipt=releasedDrag(effect);
  if(fault==='drawn')await mutate(effect);
  if(fault==='drawn_late')late=effect;
  if(fault==='moved')f.graph.nodes[0].position={x:f.graph.nodes[0].position.x+40,y:f.graph.nodes[0].position.y};
  if(fault==='foreign_link')f.graph.links.push({source:'source',output:1,target:effect.parameters.edge.target,input:0});
  if(fault==='not_released')receipt.trace=[{event:'port_drag_attempt'}];
  if(fault==='cleanup_missing')receipt.cleanup_complete=false;
  f.receipt=receipt;return receipt;
 };
 return {...f,waits,dragged:()=>dragged,get receipt(){return f.receipt;}};
}
for(const fault of ['absent','drawn','drawn_late','moved','foreign_link','never_ready','incomplete','not_released','cleanup_missing'])
test('a finished link drag is judged by the scheme itself: '+fault,async()=>{
 const f=releasedDragFixture(fault),result=await f.run();
 if(['absent','drawn','drawn_late'].includes(fault)){
  assert.equal(result.status,'SUCCEEDED',result.error);assert.equal(f.calls.filter(k=>k==='create').length,1);
  assert.equal(f.graph.links.length,3);assert.equal(new Set(f.graph.links.map(e=>JSON.stringify(e))).size,3);
  assert.equal(f.operation.targetPhase.refusals?.length??0,fault==='absent'?1:0);
  assert.equal(f.waits.length>=2,fault==='absent',JSON.stringify(f.waits));
 }else{assert.equal(result.status,'AMBIGUOUS');assert.ok(f.operation.targetPhase.pending);}
});
for(const fault of ['absent','drawn','foreign_link'])test('a release settles a stopped link drag by the scheme and names the absent link: '+fault,async()=>{
 const f=releasedDragFixture(fault==='absent'?'never_ready':fault);
 if(fault==='drawn'){const mutate=f.adapter.mutate;f.adapter.mutate=async effect=>{const r=await mutate(effect);if(effect.kind==='connect')throw Error('lost reply');return r;};}
 await f.run();
 const pending=f.operation.targetPhase.pending;assert.equal(pending.kind,'connect');
 const {operation}=f,id=operation.targetPhase.targetId;
 f.adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:true,receipt:f.receipt});
 f.adapter.observe=async()=>structuredClone(f.graph);
 f.adapter.verifyWorkflow=async()=>({verified:true,status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,document_id:'doc',workflow_ref:workflow});
 operation.nodeApply={request:request(),phases:[],pending:{phase:'target'}};
 const release=()=>releaseNodeTarget({operation,adapter:f.adapter,record:async e=>e,deadline:Date.now()+10000});
 if(fault==='foreign_link'){await assert.rejects(release(),/remains unresolved/);return;}
 const proof=await release();
 assert.equal(proof.verified,true);assert.equal(proof.node.node_id,id);assert.equal(operation.targetPhase.pending,null);
 // The other two inputs of the request were not reached yet and are named as well.
 const {edge}=pending.parameters,named=proof.warnings.some(w=>w.includes('no link from output '+edge.output+' of «Source» ('+edge.source+') to input '+edge.input+' of this node'));
 assert.equal(named,fault==='absent',JSON.stringify(proof.warnings));assert.equal(proof.warnings.length,fault==='absent'?3:2);
});
test('a release names an absent variable link and never one that is drawn or runs through an encoder',async()=>{
 const release=async({drawn=[],rest})=>{
  const f=fixture(),type=rest?'integration.rest_request':'transform.union_data';f.graph.interaction_ready=true;f.graph.nodes.push({ref:ref('target'),type,label:'Target',inputs:[0,1],outputs:[0]});
  for(const n of f.graph.nodes)n.locked=false;
  f.graph.links.push({source:'source',output:0,target:'target',input:0});
  f.graph.variable_links=drawn.map(kind=>({source:'source',output:4,target:'target',input:0,kind}));
  f.adapter.observe=async()=>structuredClone(f.graph);
  f.adapter.verifyWorkflow=async()=>({verified:true,status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,document_id:'doc',workflow_ref:workflow});
  const r={...request(),target:{kind:'existing',type,ref:ref('target')},inputs:[{source:ref('source'),output:0,input:rest?1:0}],
   variable_inputs:['variables','control'].map(kind=>({source:ref('source'),output:4,input:0,kind}))};
  const operation={...f.operation,targetPhase:{targetId:'target',receipts:[],last_graph:structuredClone(f.graph)},nodeApply:{request:r,phases:[],pending:{phase:'target'}}};
  return (await releaseNodeTarget({operation,adapter:f.adapter,record:async e=>e,deadline:Date.now()+10000})).warnings;
 };
 assert.deepEqual(await release({drawn:['variables','control']}),[]);
 const missing=await release({drawn:['variables']});
 assert.equal(missing.length,1,JSON.stringify(missing));assert.match(missing[0],/no link from output 4 of «Source» \(source\) to control input 0 of this node/);
 assert.deepEqual(await release({drawn:['variables','control'],rest:true}),[]);
});
// Run 08b: a new node dropped past its place in the corner of a large scheme. The drag that had to correct it changed nothing,
// the step called its outcome unknown and the conversation was locked for good. The place of a node is cosmetic.
const wantedPlace={x:2968,y:1288},droppedAt={x:2680,y:1144};
const idleDrag={status:'AMBIGUOUS',effect_possible:true,error:'Readiness timeout: graph_effect_visible_and_drag_idle',cleanup_complete:true,
 move_geometry:{before:{scale:0.7513148009015777,grid_size:8,grid_enabled:true,scale_grid:false,translate:{x:0,y:0},scroll:{x:1217,y:397}},
  after:{scale:0.7513148009015777,grid_size:8,grid_enabled:true,scale_grid:false,translate:{x:0,y:0},scroll:{x:999,y:293}}}};
function misplacedNode(fault){
 const f=fixture(),mutate=f.adapter.mutate,waits=[],observe=f.adapter.observe;let moves=0,pendingPlace;
 f.graph.interaction_ready=true;f.graph.nodes[0].locked=false;
 f.graph.nodes.push({ref:ref('other'),type:'imports.text',label:'Other',position:fault==='never_covering'?{x:2720,y:1160}:{x:2300,y:900},inputs:[],outputs:[0],locked:false});
 const target=()=>f.graph.nodes.find(n=>n.ref.node_id==='target');
 f.adapter.wait=async ms=>{waits.push(ms);if(pendingPlace&&waits.length===1)target().position=pendingPlace;};
 f.adapter.positionMatches=(n,p)=>Math.abs(n.position.x-p.x)<0.1&&Math.abs(n.position.y-p.y)<0.1;
 f.adapter.mutate=async effect=>{
  const p=effect.parameters;
  if(effect.kind==='create'){f.calls.push('create');f.graph.nodes.push({ref:ref('target'),type:p.type,label:'Union',position:droppedAt,inputs:[0,1],outputs:[0],locked:false});return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};}
  if(effect.kind==='rename'){f.calls.push('rename');target().label=p.label;return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};}
  if(effect.kind!=='move')return mutate(effect);
  f.calls.push('move');moves++;
  if(fault==='unreachable')return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:'Requested position and the target node do not fit the reachable canvas',placement_refusal:{kind:'unreachable_move_destination',suggested_position:{x:2800,y:1200}}};
  if(fault==='once'&&moves===2||fault==='completed'){target().position=p.position;return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};}
  if(fault.startsWith('elsewhere'))target().position={x:2840,y:1200};
  if(fault==='covering')target().position={x:2340,y:930};
  if(fault==='late')pendingPlace=p.position;
  if(fault==='foreign')f.graph.nodes[0].label='Changed by a person';
  if(fault==='not_ready')f.graph.interaction_ready=false;
  if(fault==='elsewhere_completed')return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
  return {...structuredClone(idleDrag),...(fault==='cleanup_missing'?{cleanup_complete:false}:{})};
 };
 const r={...request(),target:{kind:'new',type:'transform.union_data',label:'Target',position:wantedPlace},inputs:[{source:ref('source'),output:0,input:0}]};
 return {f,r,waits,target,observe};
}
const placeWarning=(from,to)=>'The new node stands at '+JSON.stringify(from)+' instead of the requested '+JSON.stringify(to)+'. Its place changes nothing in the calculation, and it covers no other node.';
for(const [fault,moves,place] of [['completed',1,wantedPlace],['once',2,wantedPlace],['late',1,wantedPlace],['never',2,droppedAt],['unreachable',1,droppedAt],
 ['elsewhere',1,{x:2840,y:1200}],['elsewhere_completed',1,{x:2840,y:1200}]])
test('a finished drag of a new node never stops the step: '+fault,async()=>{
 const {f,r,target}=misplacedNode(fault),result=await f.run(r);
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['create','rename',...Array(moves).fill('move'),'connect']);
 assert.deepEqual(target().position,place);assert.equal(f.operation.targetPhase.pending,null);assert.equal(result.node.label,'Target');
 assert.deepEqual(result.warnings??[],place===wantedPlace?[]:[placeWarning(place,wantedPlace)]);
 // The saved state remembers the accepted place: the same request again presses nothing.
 assert.equal((await f.run(r)).replayed,true);assert.equal(f.calls.filter(c=>c==='move').length,moves);
});
for(const fault of ['covering','never_covering'])test('a new node over another node is named, and nothing stays pending: '+fault,async()=>{
 const {f,r}=misplacedNode(fault),result=await f.run(r);
 assert.notEqual(result.status,'SUCCEEDED');assert.equal(result.pending,null);assert.equal(result.cleanup_complete,true);assert.equal(result.node_id,'target');
 assert.match(result.error,/covers «Other»/);assert.ok(!f.calls.includes('connect'));
});
for(const fault of ['foreign','not_ready','cleanup_missing'])test('a drag whose scheme cannot be trusted stays unknown: '+fault,async()=>{
 const {f,r}=misplacedNode(fault),result=await f.run(r);
 assert.equal(result.status,'AMBIGUOUS');assert.equal(f.operation.targetPhase.pending?.kind,'move');assert.equal(f.calls.filter(c=>c==='move').length,1);
});
for(const fault of ['never','elsewhere','foreign'])test('inspection and release settle a stopped drag of a new node: '+fault,async()=>{
 const {f,r}=misplacedNode(fault),mutate=f.adapter.mutate;let kept;
 f.adapter.mutate=async effect=>{const receipt=await mutate(effect);if(effect.kind!=='move')return receipt;kept=receipt;throw Error('lost reply');};
 assert.equal((await f.run(r)).status,'AMBIGUOUS');assert.equal(f.operation.targetPhase.pending.kind,'move');
 f.adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:true,receipt:kept});
 f.adapter.verifyWorkflow=async()=>({verified:true,status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,document_id:'doc',workflow_ref:workflow});
 f.operation.nodeApply={request:r,phases:[],pending:{phase:'target'}};
 const release=()=>releaseNodeTarget({operation:f.operation,adapter:f.adapter,record:async e=>e,deadline:Date.now()+10000});
 if(fault==='foreign'){await assert.rejects(release(),/remains unresolved/);return;}
 const proof=await release();
 assert.equal(proof.node.node_id,'target');assert.equal(f.operation.targetPhase.pending,null);assert.equal(f.calls.filter(c=>c==='move').length,1);
 assert.ok(proof.warnings.some(w=>w.includes('no link from output 0')),JSON.stringify(proof.warnings));
});
// The other gestures wait for their effect in the same way. An unchanged scheme after that wait says that nothing happened.
for(const [kind,times] of [['create',1],['rename',3],['remove_link',1],['add_input',1],['delete_node',1],['reveal_control',1]])test('a gesture that waited in vain leaves nothing unknown: '+kind,async()=>{
 const f=fixture(),mutate=f.adapter.mutate,waits=[];f.graph.interaction_ready=true;f.adapter.wait=async ms=>{waits.push(ms);};
 const run=()=>{f.adapter.mutate=async effect=>{if(effect.kind!==kind)return mutate(effect);f.calls.push(effect.kind);
  return {status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:'Readiness timeout: graph_effect_visible_and_drag_idle'};};};
 let r=request();
 if(kind==='remove_link'){f.graph.nodes.push({ref:ref('old'),type:'imports.text',label:'Old',position:{x:8,y:400},inputs:[],outputs:[0]},{ref:ref('target'),type:'transform.union_data',label:'Target',position:{x:160,y:160},inputs:[0,1],outputs:[0]});
  f.graph.nodes.splice(1,2,f.graph.nodes[2],f.graph.nodes[1]);f.graph.links.push({source:'old',output:0,target:'target',input:0});
  r={...r,target:{kind:'existing',type:'transform.union_data',ref:ref('target')},inputs:[{source:ref('source'),output:0,input:0,replace_existing:true}]};}
 if(kind==='delete_node'){f.graph.nodes[0].locked=false;r={document_id:'doc',workflow_ref:workflow,target:{kind:'delete',ref:ref('source')},inputs:[]};}
 if(kind==='reveal_control'){f.graph.nodes[0].variable_outputs=[{kind:'variables',port:4,port_guid:'source-var'}];
  r={...r,target:{kind:'new',type:'transform.union_data',position:{x:160,y:160}},inputs:[],variable_inputs:[{source:ref('source'),output:4,input:0,kind:'control'}]};}
 run();const result=await f.run(r);
 assert.notEqual(result.status,'SUCCEEDED');assert.equal(f.operation.targetPhase.pending,null,result.error);assert.match(result.error,/refused before effect/);
 assert.equal(f.calls.filter(c=>c===kind).length,times);
});
// Live 28.12: Loginom itself drew a link from the selected source of the third input to input 0 of the new node. Its removal was stopped
// after the selection and before the delete command. The scheme had not changed, yet neither the inspection nor the release could
// finish the step, and the conversation was locked with a finished node on the scheme.
const unconfirmed={status:'AMBIGUOUS',effect_possible:true,deletion_unconfirmed:true,cleanup_complete:true,
 error:'Owned link selection or graph changed before deletion: the delete command changed (toolbar → unavailable)'};
function autoLinked(fault){
 const f=fixture(),mutate=f.adapter.mutate;let removals=0;f.graph.interaction_ready=true;f.graph.nodes[0].locked=false;f.adapter.wait=async()=>{};
 f.graph.nodes.push(...['second','third'].map(id=>({...structuredClone(source),ref:ref(id),label:id,locked:false})));
 const target=()=>f.graph.nodes.find(n=>n.ref.node_id==='target'),done={status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
 f.adapter.mutate=async effect=>{
  const p=effect.parameters;
  if(effect.kind==='create'){f.calls.push('create');f.graph.links.push({source:'third',output:0,target:'target',input:0});
   f.graph.nodes.push({ref:ref('target'),type:p.type,label:'Union',position:p.position,inputs:[0,1],outputs:[0],locked:false});return done;}
  if(effect.kind==='rename'){f.calls.push('rename');target().label=p.label;return done;}
  if(effect.kind==='add_input'){f.calls.push('add_input');target().inputs.push(p.input);return done;}
  if(effect.kind!=='remove_link'||fault==='once'&&removals++)return mutate(effect);
  if(fault==='removed'){await mutate(effect);return structuredClone(unconfirmed);}
  f.calls.push('remove_link');
  if(fault==='foreign')f.graph.nodes[0].label='Changed by a person';
  if(fault==='confirmed'){const {deletion_unconfirmed,...receipt}=unconfirmed;return receipt;}
  return {...structuredClone(unconfirmed),...(fault==='cleanup_missing'?{cleanup_complete:false}:{})};
 };
 const r={...request(),inputs:['source','second','third'].map((id,input)=>({source:ref(id),output:0,input}))};
 return {f,r};
}
for(const [fault,removals] of [['once',2],['removed',1]])test('a link that Loginom drew itself is removed after a stopped selection: '+fault,async()=>{
 const {f,r}=autoLinked(fault),result=await f.run(r);
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['create','rename',...Array(removals).fill('remove_link'),'connect','connect','add_input','connect']);
 assert.deepEqual(f.graph.links.map(l=>[l.source,l.input]),[['source',0],['second',1],['third',2]]);
});
test('a removal that never gets past the selection leaves a known node and nothing pending',async()=>{
 const {f,r}=autoLinked('never'),result=await f.run(r);
 assert.equal(result.status,'AMBIGUOUS');assert.equal(result.pending,null);assert.equal(result.cleanup_complete,true);assert.equal(result.node_id,'target');
 assert.match(result.error,/refused before effect: Owned link selection/);assert.equal(f.calls.filter(c=>c==='remove_link').length,2);assert.ok(!f.calls.includes('connect'));
});
test('a node whose deletion was never confirmed stays, is not deleted again and leaves nothing pending',async()=>{
 const f=fixture();f.graph.interaction_ready=true;f.graph.nodes[0].locked=false;f.adapter.wait=async()=>{};
 f.adapter.mutate=async({kind})=>{f.calls.push(kind);return {...unconfirmed,error:'Single node confirmation or selection changed'};};
 const result=await f.run({document_id:'doc',workflow_ref:workflow,target:{kind:'delete',ref:ref('source')},inputs:[]});
 assert.equal(result.status,'NOT_APPLIED');assert.equal(result.pending,null);assert.deepEqual(f.calls,['delete_node']);assert.equal(f.graph.nodes.length,1);
});
for(const fault of ['foreign','cleanup_missing','confirmed'])test('a removal whose outcome the scheme cannot tell stays unknown and is not repeated: '+fault,async()=>{
 const {f,r}=autoLinked(fault),result=await f.run(r);
 assert.equal(result.status,'AMBIGUOUS');assert.equal(f.operation.targetPhase.pending?.kind,'remove_link');assert.equal(f.calls.filter(c=>c==='remove_link').length,1);
});
// D74 (the owner's «Факт по дням» step): a new node drawn over the input port of the next one. The held link found no
// native target, was released over none and changed nothing, yet it stayed unresolved and closed the chat for writes.
const offTarget=(effect,native_target=false)=>({action_key:'link.create',operation_id:effect.id,status:'AMBIGUOUS',phase:'applying',effect_possible:true,cleanup_complete:true,
 output:{},error:{code:'CAPABILITY_ERROR',message:'Validated link target is no longer ready'},
 trace:[{event:'port_drag_attempt'},{event:'link_target_not_ready',state:'ready',native_target},{event:'mouse_released'}]});
function coveredInput(){
 const f=fixture();f.graph.interaction_ready=true;f.graph.nodes[0].position={x:120,y:120};
 f.graph.nodes.push({ref:ref('target'),type:'transform.group_data',label:'Fact',position:{x:304,y:120},inputs:[0],outputs:[0],locked:false});
 f.graph.nodes.push({ref:ref('middle'),type:'transform.calculator',label:'Middle',position:{x:248,y:112},inputs:[0],outputs:[0],locked:false});
 f.graph.links.push({source:'source',output:0,target:'target',input:0},{source:'source',output:0,target:'middle',input:0});
 const r={document_id:'doc',workflow_ref:workflow,target:{kind:'existing',type:'transform.group_data',ref:ref('target')},inputs:[{source:ref('middle'),output:0,input:0,replace_existing:true}]};
 return {f,r};
}
test('D74 a link to an input covered by another node moves the target to a free place and is drawn there',async()=>{
 const {f,r}=coveredInput(),mutate=f.adapter.mutate,chosen=[];
 f.adapter.choosePosition=async value=>{chosen.push(value.target.kind);return {x:424,y:248};};
 f.adapter.mutate=async effect=>{if(effect.kind==='connect'&&f.graph.nodes[1].position.x===304){f.calls.push('covered');return offTarget(effect);}return mutate(effect);};
 const result=await f.run(r);
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['remove_link','covered','covered','covered','move','connect']);
 assert.deepEqual(chosen,['existing']);
 assert.deepEqual(f.graph.nodes[1].position,{x:424,y:248});
 assert.ok(f.graph.links.some(e=>e.source==='middle'&&e.target==='target'));
 assert.equal(f.graph.links.length,2,'other links stay');
});
test('D74 a target that stays covered gets its previous link back and stays resolved',async()=>{
 const {f,r}=coveredInput(),mutate=f.adapter.mutate;
 f.adapter.choosePosition=async()=>({x:424,y:248});
 f.adapter.mutate=async effect=>effect.kind==='connect'&&effect.parameters.edge.source==='middle'?offTarget(effect):mutate(effect);
 const result=await f.run(r);
 assert.equal(result.pending,null);assert.match(result.error,/the replaced link was restored/);
 assert.ok(f.graph.links.some(e=>e.source==='source'&&e.target==='target'));
});
for(const fault of ['none','moved','cleanup_missing','link_made','other_port','old_receipt'])test('D74 an off-target release is settled only by an unchanged graph: '+fault,async()=>{
 const {f,r}=coveredInput(),mutate=f.adapter.mutate,waits=[];f.adapter.wait=async ms=>{waits.push(ms);};
 f.adapter.mutate=async effect=>{
  if(effect.kind!=='connect')return mutate(effect);
  if(fault==='moved')f.graph.nodes[2].position={x:8,y:8};
  if(fault==='link_made')f.graph.links.push(effect.parameters.edge);
  const receipt=offTarget(effect,fault==='other_port');
  if(fault==='cleanup_missing')receipt.cleanup_complete=false;
  if(fault==='old_receipt')receipt.trace=[{event:'mouse_released'}];
  return receipt;
 };
 const result=await f.run(r);
 if(fault==='none'){assert.equal(result.pending,null,'nothing is left to reconcile');assert.deepEqual(waits,[]);}
 // Without the capability's own report the scheme has to stay unchanged through several looks.
 else if(['other_port','old_receipt'].includes(fault)){assert.equal(result.pending,null);assert.ok(waits.length>=2);}
 else if(fault!=='link_made'){assert.equal(result.status,'AMBIGUOUS');assert.notEqual(result.pending,null,'an unproved release stays pending');}
});
test('D74 a new node goes to the place the layout chose, also when the request named a covered one',async()=>{
 const f=fixture();f.adapter.choosePosition=async value=>{assert.deepEqual(value.target.position,{x:160,y:160});return {x:304,y:248};};
 const result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.graph.nodes[1].position,{x:304,y:248});assert.ok(!f.calls.includes('move'),'and is not moved back');
});
test('D74 a chosen place outside the reachable canvas gives way to the measured free one',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;f.adapter.choosePosition=async()=>({x:5584,y:120});
 f.adapter.mutate=async effect=>{
  if(effect.kind!=='create'||effect.parameters.position.x!==5584)return mutate(effect);
  f.calls.push('refused');return {status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:'Requested position is outside the reachable canvas',placement_refusal:{suggested_position:{x:960,y:376}}};
 };
 const result=await f.run();
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls.slice(0,2),['refused','create']);assert.deepEqual(f.graph.nodes[1].position,{x:960,y:376});
});
for(const changed of [false,true])test('D40 inspection settles a lost released link drag only on an unchanged graph: '+changed,async()=>{
 const {inspectNodeTarget}=await import('../lib/node-target.mjs');
 const f=fixture(),mutate=f.adapter.mutate;let receipt;
 f.graph.interaction_ready=true;
 f.adapter.mutate=async effect=>{if(effect.kind==='connect'&&!receipt){receipt=lostDragOwner(effect);throw Error('lost reply');}return mutate(effect);};
 await f.run();f.adapter.reconcile=async()=>({completed:true,verified:false,cleanup_complete:true,receipt});
 if(changed)f.graph.nodes[0].label='changed';
 const count=f.calls.length;const result=await inspectNodeTarget({request:f.request,operation:f.operation,adapter:f.adapter,record:async e=>e,deadline:Date.now()+1000});
 assert.equal(f.calls.length,count);assert.equal(!!f.operation.targetPhase.pending,changed);assert.equal(result.resume_available===true,!changed);
 if(!changed){assert.equal((await f.run()).status,'SUCCEEDED');assert.equal(f.calls.filter(x=>x==='create').length,1);}
});

for(const complete of [true,false])test('read-only inspection resolves only confirmed precondition refusal '+complete,async()=>{
 const {inspectNodeTarget}=await import('../lib/node-target.mjs');
 const f=fixture(),mutate=f.adapter.mutate;let receipt;
 f.adapter.mutate=async effect=>{if(effect.kind==='connect'&&!receipt){receipt={action_key:'link.create',operation_id:effect.id,status:'FAILED',phase:'preconditions',effect_possible:false,cleanup_complete:true,error:{code:'CAPABILITY_ERROR'}};throw Error('lost reply');}return mutate(effect);};
 await f.run();f.adapter.reconcile=async()=>({completed:complete,verified:false,cleanup_complete:true,receipt});
 const count=f.calls.length;const result=await inspectNodeTarget({request:f.request,operation:f.operation,adapter:f.adapter,record:async e=>e,deadline:Date.now()+1000});
 assert.equal(f.calls.length,count);assert.equal(result.resume_available===true,complete);
 assert.equal(!!f.operation.targetPhase.pending,!complete);
 if(complete){assert.equal((await f.run()).status,'SUCCEEDED');assert.equal(f.calls.filter(x=>x==='create').length,1);}
});

function restReplacementFixture(){
 const f=fixture(),raw={source:'source',output:0,target:'rest',input:0};
 f.graph.nodes.push({ref:ref('rest'),type:'integration.rest_request',label:'REST',position:{x:160,y:160},inputs:[0],outputs:[0,1]},
  {ref:ref('encoder'),type:'programming.javascript',label:'URL query encoding',position:{x:320,y:160},inputs:[0],outputs:[0]});
 f.graph.links.push(raw,{source:'source',output:0,target:'encoder',input:0});
 const r={document_id:'doc',workflow_ref:workflow,target:{kind:'existing',type:'integration.rest_request',ref:ref('rest')},inputs:[{source:ref('encoder'),output:0,input:0}]};
 f.operation.parameters={...structuredClone(r),inputs:[{source:ref('source'),output:0,input:0}],mode:'request',finish:'execute',parameters:{connection:{name:'Echo'},query_parameters:[{name:'Key',field:'Key'}]}};
 f.operation.restQueryInput={edge:raw,encoder:ref('encoder')};
 return {f,r,raw};
}
test('D19 inserts the generated encoder only into the confirmed existing REST input',async()=>{
 const {f,r}=restReplacementFixture(),before=structuredClone(f.graph);
 const result=await f.run(r);assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['remove_link','connect']);
 assert.deepEqual(f.graph.nodes,before.nodes);
 assert.deepEqual(f.graph.links,[{source:'source',output:0,target:'encoder',input:0},{source:'encoder',output:0,target:'rest',input:0}]);
 assert.equal((await f.run(r)).replayed,true);assert.deepEqual(f.calls,['remove_link','connect']);
});
for(const mutation of ['different source','different output','foreign encoder','different target','unexecuted','missing authorization','encoder input changed'])test('D19 refuses '+mutation+' before disconnecting an existing input',async()=>{
 const {f,r}=restReplacementFixture();
 if(mutation==='different source')f.operation.parameters.inputs[0].source=ref('rest');
 if(mutation==='different output')f.operation.parameters.inputs[0].output=1;
 if(mutation==='foreign encoder')f.operation.restQueryInput.encoder.workflow_id='foreign';
 if(mutation==='different target')f.operation.parameters.target.ref=ref('encoder');
 if(mutation==='unexecuted')f.operation.parameters.finish='done';
 if(mutation==='missing authorization')delete f.operation.restQueryInput;
 if(mutation==='encoder input changed')f.graph.links[1].source='rest';
 const before=structuredClone(f.graph),result=await f.run(r);assert.equal(result.status,'NOT_APPLIED');
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.graph,before);
});
test('D19 keeps the raw REST input when the encoder link cannot share the canvas',async()=>{
 const {f,r,raw}=restReplacementFixture(),before=structuredClone(f.graph),probes=[];
 f.adapter.probeLink=async effect=>{probes.push(effect.parameters.edge);return {reachable:false,reason:'link_ports_unreachable',error:'Link endpoint ports are unreachable: {}'};};
 const result=await f.run(r);assert.equal(result.status,'NOT_APPLIED');assert.match(result.error,/existing link was kept/);
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.graph,before);assert.ok(f.graph.links.some(e=>JSON.stringify(e)===JSON.stringify(raw)));
 assert.deepEqual(probes,[{source:'encoder',output:0,target:'rest',input:0}]);
});
test('D19 lost disconnect reply remains uncertain and is never repeated',async()=>{
 const {f,r}=restReplacementFixture(),mutate=f.adapter.mutate;
 f.adapter.mutate=async e=>{await mutate(e);throw Error('lost reply');};
 assert.equal((await f.run(r)).status,'AMBIGUOUS');assert.equal((await f.run(r)).status,'AMBIGUOUS');
 assert.deepEqual(f.calls,['remove_link']);assert.ok(f.operation.targetPhase.pending);
});

// Owner, 2026-12-24: another query list of a ready REST. The encoder made for the new list takes the place of the old one.
const oldLabel='URL query encoding '+'d'.repeat(32);
function retiredEncoderFixture(change=()=>{}){
 const {f,r}=restReplacementFixture();
 f.graph.nodes.push({ref:ref('old'),type:'programming.javascript',label:oldLabel,position:{x:320,y:8},inputs:[0],outputs:[0]});
 f.graph.foreign_links=[];f.graph.links=[{source:'source',output:0,target:'old',input:0},{source:'old',output:0,target:'rest',input:0},{source:'source',output:0,target:'encoder',input:0}];
 f.operation.restQueryInput={edge:{source:'old',output:0,target:'rest',input:0},encoder:ref('encoder'),retired:ref('old'),delete_retired:true};
 const mutate=f.adapter.mutate;
 f.adapter.mutate=async effect=>{if(effect.kind!=='delete_node')return mutate(effect);
  f.calls.push('delete '+effect.parameters.ref.node_id);const id=effect.parameters.ref.node_id;
  f.graph.nodes=f.graph.nodes.filter(n=>n.ref.node_id!==id);f.graph.links=f.graph.links.filter(e=>e.source!==id&&e.target!==id);return {status:'SUCCEEDED',effect_possible:true,cleanup_complete:true};};
 change(f);return {f,r};
}
test('the encoder of a new query list replaces the one it generated before and removes it',async()=>{
 const {f,r}=retiredEncoderFixture(),result=await f.run(r);assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['remove_link','connect','delete old']);
 assert.deepEqual(f.graph.links,[{source:'source',output:0,target:'encoder',input:0},{source:'encoder',output:0,target:'rest',input:0}]);
 assert.equal(f.graph.nodes.some(n=>n.ref.node_id==='old'),false);assert.equal(f.operation.restQueryInput.deleted,true);
});
test('an encoder of an earlier session is unlinked but stays: the user could have edited its code',async()=>{
 const {f,r}=retiredEncoderFixture(f=>{f.operation.restQueryInput.delete_retired=false;}),result=await f.run(r);assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['remove_link','connect']);assert.ok(f.graph.nodes.some(n=>n.ref.node_id==='old'));assert.equal(f.operation.restQueryInput.deleted,undefined);
});
for(const [name,change] of Object.entries({'a node of the user':f=>{f.graph.nodes.find(n=>n.ref.node_id==='old').label='Parse';},'an encoder of another table':f=>{f.graph.links[0].source='rest';},
 'an encoder that feeds another node':f=>{f.graph.links.push({source:'old',output:0,target:'encoder',input:1});}}))
test('nothing is unlinked or deleted when the retired encoder is '+name,async()=>{
 const {f,r}=retiredEncoderFixture(change),before=structuredClone(f.graph),result=await f.run(r);
 assert.equal(result.status,'NOT_APPLIED');assert.deepEqual(f.calls,[]);assert.deepEqual(f.graph,before);
});

// LAB-1904 c-r5/model.stdout:82→87: the union was rewired to the new REST before
// the replaced REST was deleted; the bare occupied-input refusal stopped the model.
for(const occupant of ['integration.rest_request','imports.text'])test('LAB-1904 occupied union input names the replaced REST deletion first: '+occupant,async()=>{
 const f=fixture();
 f.graph.nodes.push({ref:ref('old'),type:occupant,label:'Old',position:{x:160,y:8},inputs:[],outputs:[0,1]},
  {ref:ref('new'),type:'integration.rest_request',label:'New',position:{x:160,y:160},inputs:[],outputs:[0,1]},
  {ref:ref('union'),type:'transform.col_union_data',label:'Union',position:{x:320,y:8},inputs:[0,1,2],outputs:[0]});
 f.graph.links.push({source:'old',output:0,target:'union',input:0},{source:'old',output:1,target:'union',input:1},{source:'source',output:0,target:'union',input:2});
 const r={document_id:'doc',workflow_ref:workflow,target:{kind:'existing',type:'transform.col_union_data',ref:ref('union')},
  inputs:[{source:ref('new'),output:0,input:0},{source:ref('new'),output:1,input:1}]};
 const before=structuredClone(f.graph),result=await f.run(r);
 assert.equal(result.status,'NOT_APPLIED');assert.deepEqual(f.calls,[]);assert.deepEqual(f.graph,before);
 assert.match(result.error,/occupied by an unowned link/);
 if(occupant==='integration.rest_request')assert.match(result.error,/first dock_node_delete REST old and its generated URL encoder, then repeat this request with a NEW operation_id/);
 else assert.doesNotMatch(result.error,/dock_node_delete/);
});

for(const fault of ['none','y','ordinary','identity','port'])test('connect verifies native output boundary horizontal relayout: '+fault,()=>{
 const before={complete:true,document_id:'doc',workflow_ref:workflow,dom_epoch:1,nodes:[structuredClone(source),{ref:ref('boundary'),type:'control.supernode_output',boundary_role:'output',position:{x:906,y:272},inputs:[0],outputs:[]}],links:[],foreign_links:[]};
 if(fault==='ordinary'){before.nodes[1].type='transform.calculator';delete before.nodes[1].boundary_role;}
 const after=structuredClone(before),edge={source:'source',output:0,target:'boundary',input:0};
 after.nodes[1].position.x=967;after.links.push(edge);
 if(fault==='y')after.nodes[1].position.y++;
 if(fault==='identity')after.nodes[1].ref.node_id='foreign';
 if(fault==='port')after.nodes[1].inputs.push(1);
 const result=verifyNodeTargetEffect({kind:'connect',before,parameters:{edge}},after);
 if(fault==='none')assert.ok(result);else assert.equal(result,null);
});

test('add_only link ownership is the native GUID recorded at drop',()=>{
 const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
 const before={complete:true,document_id:'doc',workflow_ref:{workflow_id:'wf'},dom_epoch:1,
  nodes:[{ref:ref('source'),type:'imports.text'}],links:[],foreign_links:[]};
 const native={source:'source',output:0,target:'new',input:0,native_link_guid:'drop-link'};
 const after={...before,nodes:[...before.nodes,{ref:ref('new'),type:'exports.text'}],links:[native]};
 const receipt={status:'SUCCEEDED',cleanup_complete:true,after,drop_link_guids:[native.native_link_guid]};
 const effect={kind:'create',before,parameters:{type:'exports.text',add_only:true},receipt};
 assert.deepEqual(verifyNodeTargetEffect(effect,after).auto_created_links,[native]);
 for(const observation of [
  {...after,links:[{...native,native_link_guid:'manual-replacement'}]},
  {...after,links:[{...native,native_link_guid:undefined}]},
 ]){
  const proof=verifyNodeTargetEffect(effect,observation);
  assert.equal(proof.add_only_unowned_links,true);
  assert.deepEqual(proof.auto_created_links,[]);
 }
 const late=verifyNodeTargetEffect({...effect,receipt:{...receipt,drop_link_guids:[]}},after);
 assert.equal(late.add_only_unowned_links,true);
 assert.deepEqual(late.auto_created_links,[]);
});

for(const fault of ['none','inspect','inspect foreign edit','release','foreign edit','first link changed','explicit label',
 'resume explicit label','other explicit label','other caption','other receipt','incomplete cleanup','missing rewritten link',
 'late caption','late caption foreign edit',
 // D74 puts the new node beside its source, so Loginom draws the first link itself and no link.create receipt exists.
 'auto first link','auto first link foreign edit','auto first link other source']){
 test('LAB-2082 second Join input with native caption change: '+fault,async()=>{
  const ref=node_id=>({document_id:'doc',workflow_id:'wf',node_id});
  const workflow={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',
    navigation_path:[{tid:'path',label:'Сценарий'}]};
  const graph={complete:true,document_id:'doc',workflow_ref:workflow,dom_epoch:1,interaction_ready:true,foreign_links:[],links:[],
    nodes:[['source','Заказы'],['customers','Клиенты']].map(([id,label],index)=>({
      ref:ref(id),type:'imports.text',label,position:{x:240+index*320,y:80},inputs:[],outputs:[0],locked:false,
    }))};
  const calls=[],operation={id:'op',deadline:Date.now()+10000};
  const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},
    positionMatches:(node,position)=>JSON.stringify(node.position)===JSON.stringify(position)};
  const r={document_id:'doc',workflow_ref:workflow,target:{kind:'new',type:'transform.join_data',position:{x:400,y:208}},inputs:[
   {source:ref('source'),output:0,input:0},{source:ref('customers'),output:0,input:1},
  ]};
  const explicitLabel=['explicit label','resume explicit label','late caption','late caption foreign edit'].includes(fault);
  if(explicitLabel)r.target.label='Слияние';
  if(fault==='other explicit label')r.target.label='Ручное слияние';
  const tid=(label,caption,input)=>workflow.prefix+`;Graph;${label}|Output_Data-0|${caption}|Input_Data-${input}`;
  const observe=adapter.observe;
  let secondReceipt,beforeSecond;
  adapter.observe=async()=>{
   if(!beforeSecond)return observe();
   const previous=beforeSecond;
   beforeSecond=null;
   return previous;
  };
  adapter.mutate=async effect=>{
   calls.push(effect.kind);
   if(effect.kind==='create'){
    graph.nodes.push({ref:ref('target'),type:effect.parameters.type,label:'Слияние',position:effect.parameters.position,
      inputs:[0,1],outputs:[0],locked:false});
    if(fault.startsWith('auto first link'))graph.links.push({source:'source',output:0,target:'target',input:0});
    return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
   }
   const target=graph.nodes[2];
   if(effect.kind==='rename'){
    target.label=effect.parameters.label;
    return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};
   }
   graph.links.push(effect.parameters.edge);
   const receipt={action_key:'link.create',operation_id:effect.id,cleanup_complete:true,effect_possible:true};
   if(effect.parameters.edge.input===0)return {...receipt,status:'SUCCEEDED',phase:'verified',
    output:{link_ref:{kind:'link',tid:tid('Заказы','Слияние',0)}}};
   if(fault.startsWith('late caption')){
    beforeSecond=structuredClone(graph);
    target.label='Левое';
    if(fault==='late caption foreign edit')graph.nodes[0].label='Ручная правка';
    return {...receipt,status:'SUCCEEDED',phase:'verified'};
   }
   // Windows 608/588: the original first edge now has a different DOM TID,
   // alongside the second edge. The independent graph keeps the first GUID pair.
   target.label=fault==='other caption'?'Правое':'Левое';
   target.dom_epoch=4;
   if(['foreign edit','inspect foreign edit','auto first link foreign edit'].includes(fault))graph.nodes[0].label='Ручная правка';
   if(fault==='first link changed')graph.links[0]={...graph.links[0],source:'customers'};
   secondReceipt={...receipt,status:'AMBIGUOUS',phase:'applying',output:{reason:'unrelated graph changed',
    added_links:[tid('Заказы','Левое',0),tid('Клиенты','Левое',1)],added_ports:[]}};
   if(fault==='other receipt')secondReceipt.operation_id='other';
   if(fault==='incomplete cleanup')secondReceipt.cleanup_complete=false;
   if(fault==='missing rewritten link')secondReceipt.output.added_links.shift();
   if(fault==='auto first link other source')secondReceipt.output.added_links[0]=tid('Клиенты','Левое',0);
   if(['inspect','inspect foreign edit','release','resume explicit label'].includes(fault))beforeSecond=structuredClone(effect.before);
   return secondReceipt;
  };
  const apply=()=>prepareNodeTarget({request:r,operation,adapter,record:async e=>e});
  const result=await apply();
  if(fault==='late caption foreign edit'){
   assert.equal(result.status,'AMBIGUOUS');
   assert.equal(result.error_code,undefined);
   assert.equal(graph.nodes[0].label,'Ручная правка');
   assert.deepEqual(calls,['create','connect','connect']);
   return;
  }
  if(['none','explicit label','late caption'].includes(fault)){
   assert.equal(result.status,'SUCCEEDED',result.error);
   assert.equal(result.node.ref.node_id,'target');
   assert.equal(operation.targetPhase.final_graph.nodes[2].label,explicitLabel?'Слияние':'Левое');
   assert.deepEqual(calls,explicitLabel?['create','connect','connect','rename']:['create','connect','connect']);
   assert.deepEqual(result.links.map(edge=>[edge.source,edge.input]),[['source',0],['customers',1]]);
   return;
  }
  if(fault==='auto first link'){
   assert.equal(result.status,'SUCCEEDED',result.error);
   assert.equal(operation.targetPhase.final_graph.nodes[2].label,'Левое');
   assert.deepEqual(calls,['create','connect']);
   assert.deepEqual(result.links.map(edge=>[edge.source,edge.input]),[['source',0],['customers',1]]);
   return;
  }
  if(fault.startsWith('auto first link')){
   assert.deepEqual(calls,['create','connect']);
   assert.equal(result.status,'AMBIGUOUS');
   return;
  }
  assert.deepEqual(calls,fault==='other explicit label'?['create','rename','connect','connect']:['create','connect','connect']);
  assert.equal(result.status,'AMBIGUOUS');
  assert.equal(operation.targetPhase.pending.kind,'connect');
  if(fault==='inspect'||fault==='inspect foreign edit'){
   const pending=operation.targetPhase.pending.id;
   adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:true,receipt:secondReceipt});
   const inspected=await inspectNodeTarget({request:r,operation,adapter,record:async event=>event,deadline:operation.deadline});
   assert.deepEqual(calls,['create','connect','connect']);
   if(fault==='inspect foreign edit'){
    assert.equal(inspected.phase,'target_incomplete');
    assert.equal(inspected.pending,pending);
    assert.equal(operation.targetPhase.pending.id,pending);
   }else{
    assert.equal(inspected.phase,'target_partial');
    assert.equal(inspected.resume_available,true);
    assert.equal(operation.targetPhase.pending,null);
    assert.deepEqual(operation.targetPhase.receipts.map(receipt=>receipt.kind),calls);
    assert.equal(operation.targetPhase.last_graph.nodes[2].label,'Левое');
    assert.deepEqual(operation.targetPhase.last_graph.links.map(edge=>[edge.source,edge.input]),[['source',0],['customers',1]]);
   }
  }
  if(fault==='resume explicit label'){
   adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:true,receipt:secondReceipt});
   const resumed=await apply();
   assert.equal(resumed.status,'SUCCEEDED',resumed.error);
   assert.equal(resumed.node.label,'Слияние');
   assert.deepEqual(calls,['create','connect','connect','rename']);
  }
  if(fault==='release'){
   operation.nodeApply={request:r,pending:{phase:'target'}};
   adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:true,receipt:secondReceipt});
   adapter.verifyWorkflow=async value=>({...value,verified:true,status:'SUCCEEDED',cleanup_complete:true,effect_possible:false});
   const released=await releaseNodeTarget({operation,adapter,record:async e=>e,deadline:operation.deadline});
   assert.deepEqual(released.node,ref('target'));
   assert.equal(operation.targetPhase.pending,null);
   assert.deepEqual(calls,['create','connect','connect']);
  }
 });
}

// Run 12d: input 3 of a collapsed block was refused by the type table, which knows one input, and the block was taken apart for it.
function block(inputs=[0,1,2]){
 const f=fixture();f.graph.nodes.push({ref:ref('block'),type:'control.supernode',label:'Расчёт',position:{x:300,y:8},inputs,outputs:[0],locked:false},
  {...structuredClone(source),ref:ref('new'),label:'New'});
 for(const input of inputs.slice(0,2))f.graph.links.push({source:'source',output:0,target:'block',input});
 const mutate=f.adapter.mutate;f.adapter.mutate=async e=>{if(e.kind==='remove_link'){f.calls.push(e.kind);const p=e.parameters.edge;f.graph.links=f.graph.links.filter(l=>l.target!==p.target||l.input!==p.input);return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};}return mutate(e);};
 return {...f,graph:f.graph,replace:(input,more={})=>f.run({document_id:'doc',workflow_ref:workflow,target:{kind:'existing',type:'control.supernode',ref:ref('block')},inputs:[{source:ref('new'),output:0,input,replace_existing:true}],...more})};
}
for(const input of [1,2])test('an input of a submodel is replaced or connected by its number: '+input,async()=>{
 const f=block(),result=await f.replace(input);
 assert.equal(result.status,'SUCCEEDED',result.error);assert.deepEqual(f.calls,input===1?['remove_link','connect']:['connect']);
 assert.deepEqual(f.graph.links.find(l=>l.input===input),{source:'new',output:0,target:'block',input});
 assert.equal(f.graph.links.length,input===1?2:3);
});
test('a submodel input that does not exist is refused before any gesture and the existing ones are named',async()=>{
 const f=block(),result=await f.replace(3);
 assert.deepEqual([result.status,result.partial_effect,f.calls],['NOT_APPLIED',false,[]]);
 assert.match(result.error,/Target tabular input does not exist: input 3.*0 \(from «Source», output 0\), 1 \(from «Source», output 0\), 2 \(not connected\)/);
});
test('a new submodel and other types keep the inputs of their type, and the refusal names them',()=>{
 const r=(target,input)=>({document_id:'doc',workflow_ref:workflow,target,inputs:[{source:ref('source'),output:0,input}]});
 assert.throws(()=>validateNodeTargetRequest(r({kind:'new',type:'control.supernode'},1)),/Target tabular input does not exist: input 1.*has input 0$/);
 assert.throws(()=>validateNodeTargetRequest(r({kind:'existing',type:'transform.join_data',ref:ref('join')},2)),/Target tabular input does not exist: input 2.*has inputs 0, 1$/);
});
test('a refusal of the page reaches the model without the stack of its evaluation',async()=>{
 const f=block();f.adapter.mutate=async()=>({status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,
  error:'locator.evaluate: Error: Owned link has no reachable curve point\n    at eval (eval at evaluate (:367:30), <anonymous>:6:15)\n    at UtilityScript.evaluate (<anonymous>:369:16)\n    at UtilityScript.<anonymous> (<anonymous>:1:44)'});
 const result=await f.replace(1);
 assert.equal(result.error,'Graph gesture refused before effect: Owned link has no reachable curve point');
});

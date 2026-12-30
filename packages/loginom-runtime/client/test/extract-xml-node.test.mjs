import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
import {dispatchNodeApi,nodeApiTools} from '../lib/node-api.mjs';
import {applyNode,validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {describeNodeTypes} from '../lib/node-contracts.mjs';
import {alignReadSchema,buildNodeReadRequest,isUnchangedTransformExecution} from '../lib/node-read-contract.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {createUserWorkflowBindings,userNodeTool} from '../lib/user-workflow.mjs';
import {validateActionParameters} from '../lib/action-catalog.mjs';

const type='integration.extract_xml';
const node={document_id:'document',workflow_id:'workflow',node_id:'extract'};
const request={
 operation_id:'extract-apply',contract_revision:'1.0.0',document_id:node.document_id,
 workflow_ref:{workflow_id:node.workflow_id,prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'package',label:'Package'}]},
 target:{kind:'existing',type,ref:node},mode:'xsd',parameters:{xsd_source_node_id:'schema'},inputs:[],mappings:[],
 finish:'execute',read:{ports:[0,1],sample_rows:100,require_exact_numbers:true},
 budgets:{configure_ms:1000,execute_ms:1000,total_ms:1000},
};
const support=createCandidateNodeSupport({targetOrigin:'https://example.test',targetBuild:'7.4.2'});
const graph={
 complete:true,document_id:node.document_id,workflow_ref:request.workflow_ref,foreign_links:[],
 nodes:[{ref:node,type,inputs:[0]},{ref:{...node,node_id:'table'},outputs:[0]},{ref:{...node,node_id:'schema'}}],
 links:[{source:'table',target:node.node_id,output:0,input:0,native_link_guid:'table-link'}],
 xsd_connection_link:{source:'schema',target:node.node_id,output:'Output_Connection-0',input:'Input_Connection-0',
  source_port_guid:'xsd-source-port',target_port_guid:'xsd-target-port',native_link_guid:'xsd-link'},
};
function completedSource(ports,execution_id){
 return {parameters:request,targetPhase:{completed:true,final_graph:graph},outcome:{
  status:'SUCCEEDED',cleanup_complete:true,output:{node,cleanup_complete:true,
   execution:{status:'completed',execution_id},output:{ports}},
 }};
}

test('ExtractXml registers existing XSD execution and rejects edits and one-port reads',async()=>{
 const schema=nodeApiTools.find(tool=>tool.name==='dock_node_apply').inputSchema.properties;
 assert.ok(schema.target.properties.type.enum.includes(type));
 assert.ok(schema.mode.enum.includes(request.mode));
 assert.ok(schema.parameters.properties.xsd_source_node_id);
 const [card]=describeNodeTypes([type],{},new Map(),support.nodeApplyHandlers);
 assert.deepEqual(card.target_modes,['existing']);
 assert.deepEqual(card.candidate_modes,['xsd']);
 assert.equal(card.tabular_inputs,1);
 assert.equal(card.tabular_outputs,2);
 const {handler}=validateNodeApplyRequest(request,support.nodeApplyHandlers,{fresh:true});
 assert.equal(isUnchangedTransformExecution(request,handler),true);
 assert.deepEqual(await dispatchNodeApi({tools:nodeApiTools,startNodeApply(args){
  validateNodeApplyRequest(args,support.nodeApplyHandlers,{fresh:true});
  return args;
 }},'dock_node_apply',request),request);
 assert.throws(()=>validateNodeApplyRequest({...request,parameters:{}},support.nodeApplyHandlers),/XSD source/);
 assert.throws(()=>validateNodeApplyRequest({...request,read:{...request.read,ports:[0]}},support.nodeApplyHandlers),/both/);
 assert.throws(()=>validateNodeApplyRequest({...request,target:{...request.target,position:{x:80,y:80}}},support.nodeApplyHandlers),/configured/);
});

test('user-v1 ExtractXml supplies only missing read settings before validating Execute',()=>{
 const bindings=createUserWorkflowBindings();
 bindings.remember(request);
 const tool=userNodeTool(nodeApiTools.find(tool=>tool.name==='dock_node_apply'));
 const compact={...request,workflow_ref:{workflow_id:node.workflow_id}};
 delete compact.read;
 delete compact.budgets;
 const expand=args=>{
  validateActionParameters(tool.inputSchema,args);
  return bindings.expandNode(args);
 };
 const validate=full=>validateNodeApplyRequest(full,support.nodeApplyHandlers,{fresh:true});
 for(const args of [compact,{...compact,read:{ports:[0,1]}}]){
  const full=expand(args);
  assert.deepEqual(full.read,{ports:[0,1],sample_rows:5,require_exact_numbers:true});
  assert.doesNotThrow(()=>validate(full));
 }
 for(const read of [{ports:[0,1],require_exact_numbers:false},{ports:[0,2],require_exact_numbers:true}]){
  const full=expand({...compact,read});
  assert.deepEqual(full.read,{sample_rows:5,...read});
  assert.throws(()=>validate(full),/ExtractXml requires both table outputs/);
 }
});

test('ExtractXml graph admission keeps the refusal until a native XSD edge is attested',async()=>{
 const confirmed=graph;
 const oldGraph={...confirmed,xsd_connection_link:undefined,foreign_links:['unclassified-edge']};
 const operation={parameters:request,nodeTargetAdapter:{}};
 let observed=oldGraph;
 support.nodeApplyDriverFactory({operation,execute:async()=>structuredClone(observed)});
 const {graph:target}=validateNodeApplyRequest(request,support.nodeApplyHandlers);
 const observe=()=>operation.nodeTargetAdapter.observe(target,Date.now()+1000);
 await assert.rejects(observe,/verified existing XSD edge/);
 observed={...confirmed,foreign_links:oldGraph.foreign_links};
 await assert.rejects(observe,/verified existing XSD edge/);
 observed=confirmed;
 assert.deepEqual(await observe(),confirmed);
 observed={...confirmed,xsd_connection_link:{...confirmed.xsd_connection_link,native_link_guid:'different'}};
 await assert.rejects(observe,/XSD edge changed/);
});

test('ExtractXml refuses a replaced or unproved table link before Execute',async()=>{
 let observed=graph;
 const operation={parameters:request};
 const drivers=support.nodeApplyDriverFactory({operation,async execute(code){
  assert.match(code,/function readGraph/,'the execution driver must not be reached');
  return structuredClone(observed);
 }});
 const {graph:target}=validateNodeApplyRequest(request,support.nodeApplyHandlers);
 await operation.nodeTargetAdapter.observe(target,Date.now()+1000);
 const ctx={node,document_id:request.document_id,workflow_ref:request.workflow_ref,deadline:Date.now()+1000};
 observed={...graph,links:[{...graph.links[0],native_link_guid:'replacement-table-link'}]};
 await assert.rejects(()=>drivers.finishGraph('execute',ctx),/table input changed/);
 observed={...graph,links:[{...graph.links[0],native_link_guid:undefined}]};
 await assert.rejects(()=>drivers.finishGraph('execute',ctx),/verified existing table input/);
});

test('ExtractXml reread keeps both distinct port schemas of one completed execution',()=>{
 // These columns test the receipt contract, independently of any Studio profile.
 const execution_id='completed-execution';
 const ports=[0,1].map(port=>({port,port_guid:'port-'+port,execution_id,fresh:true,
  freshness_basis:'completed_execution_port_source',
  schema:[{index:0,name:'field'+port,label:'Field '+port,type:'string'}]}));
 const source=completedSource(ports,execution_id);
 const args={operation_id:'extract-reread',source_operation_id:request.operation_id};
 const reread=buildNodeReadRequest(args,source);
 assert.deepEqual(reread.read.ports,[0,1]);
 assert.equal(reread.read.require_exact_numbers,true);
 assert.equal(reread.parameters.xsd_source_node_id,'schema');
 assert.deepEqual(reread.parameters.schemas,ports.map(({port,port_guid,schema})=>({port,port_guid,schema})));
 validateNodeApplyRequest(reread,support.nodeApplyHandlers,{fresh:true});
 assert.throws(()=>buildNodeReadRequest({...args,read:{ports:[0]}},source),/both/);
 for(const changes of [{execution_id:'other'},{port_guid:'port-0'},{fresh:false}]){
  const foreign=structuredClone(source);
  Object.assign(foreign.outcome.output.output.ports[1],changes);
  assert.throws(()=>buildNodeReadRequest(args,foreign),/same completed execution/);
 }
});

test('ExtractXml reread refuses drift from the completed source graph',async()=>{
 const execution_id='completed-execution';
 const ports=[0,1].map(port=>({port,port_guid:'port-'+port,execution_id,fresh:true,
  freshness_basis:'completed_execution_port_source',
  schema:[{index:0,name:'Value',label:'Value',type:'string'}]}));
 const source=completedSource(ports,execution_id);
 const args={operation_id:'extract-reread',source_operation_id:request.operation_id};
 for(const execution of ['existing','execute']){
  const parameters=buildNodeReadRequest({...args,execution},source);
  const {graph:target}=validateNodeApplyRequest(parameters,support.nodeApplyHandlers,{fresh:true});
  for(const [observed,pattern] of [
   [{...graph,xsd_connection_link:{...graph.xsd_connection_link,native_link_guid:'replacement-xsd-link'}},/XSD edge changed/],
   [{...graph,links:[{...graph.links[0],native_link_guid:'replacement-table-link'}]},/table input changed/],
  ]){
   const operation={parameters};
   support.nodeApplyDriverFactory({operation,execute:async()=>structuredClone(observed)});
   await assert.rejects(()=>operation.nodeTargetAdapter.observe(target,Date.now()+1000),pattern);
  }
 }
 assert.throws(()=>buildNodeReadRequest(args,{...source,targetPhase:undefined}),/verified source graph/);
});

test('ExtractXml strict reread refuses a change of field order or kind',()=>{
 const schema=['first','second'].map((name,index)=>({index,name,label:name,type:'integer',data_kind:'Дискретный'}));
 const reordered=[schema[1],schema[0]].map((field,index)=>({...field,index}));
 const changedKind=[{...schema[0],data_kind:'Непрерывный'},schema[1]];
 assert.deepEqual(alignReadSchema(schema,schema,{strict:true}),schema);
 for(const actual of [reordered,changedKind])
  assert.throws(()=>alignReadSchema(actual,schema,{strict:true}),{code:'NODE_READ_SCHEMA_CHANGED'});
});

test('ExtractXml acknowledges normalized output independently on DataSet and ErrorData',async t=>{
 for(const [fixturePort,name] of ['DataSet','ErrorData'].entries())await t.test(name,async t=>{
  const directory=await mkdtemp(join(tmpdir(),'extract-xml-journal-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const knownValue='synthetic-xml-journal-value';
  const url='https://fixture-user:fixture-url-value@example.test/xml';
  const redactor=createRedactor([knownValue]);
  const record=createExecutionJournal({directory,metadata:{sessionId:'test'},redactor});
  const execution_id='document:root:1';
  const ports=[0,1].map(port=>({port,port_guid:'extract-output-'+port,execution_id,fresh:true,
   freshness_basis:'completed_execution_port_source',row_count:1,sample_rows:1,sample_complete:true,
   schema:[{index:0,name:'Value',label:'Value',type:'string'},{index:1,name:'Amount',label:'Amount',type:'integer'}],
   sample:[[{type:'string',value:port===fixturePort?knownValue+' '+url:'ordinary text'},
    {type:'integer',value:'9223372036854775807'}]]}));
  const original=structuredClone(ports);
  const source=completedSource(ports.map(({sample,...port})=>port),execution_id);
  const readRequest=buildNodeReadRequest({operation_id:'extract-journal',source_operation_id:request.operation_id},source);
  const operation={id:readRequest.operation_id,action:{action_key:'node.apply',revision:'1.0.0'},parameters:readRequest};
  const progress_state={verified:true,source:'native_progress_record',state:'completed'};
  const node_context={...node,verified:true,surface:'graph'};
  const processes={verified:true,show_completed:true,inventory_complete:true,root_id:'root',node_context,
   native_state:{active:true,running:false,locked:false},processes:[
    {process_id:'1',record_id:'group',parent_id:null,error:false,children_loaded:true,progress_state},
    {process_id:'1.1',record_id:'child',parent_id:'1',error:false,progress_state,
     owner:{verified:true,node_id:node.node_id,source:'native_process_model_identity'}},
   ]};
  const calls=[];
  let normalizations=0;
  const dispatch=createCandidateNodeSupport({targetOrigin:'https://example.test',targetBuild:'7.4.2',
   redactor:{...redactor,redact(value){normalizations++;return redactor.redact(value);}}});
  const drivers=dispatch.nodeApplyDriverFactory({operation,now:Date.now,onRecord:record,async execute(code){
   if(code.includes('function readGraph'))return graph;
   if(code.includes('function readNodeProcesses'))return processes;
   const port=Number(code.match(/"port":([01]),"execution":/)?.[1]);
   assert.ok(ports[port],'expected a browser read of one ExtractXml output');
   calls.push(port);
   return {verified:true,cleanup_complete:true,node_context,output:ports[port]};
  }});
  const outcome=await applyNode({request:readRequest,operation,handlers:dispatch.nodeApplyHandlers,record,drivers:{
   ...drivers,async prepareTarget(target,ctx){
    await drivers.beforeTarget(ctx);
    await operation.nodeTargetAdapter.observe(target,ctx.deadline,ctx.signal);
    return {verified:true,cleanup_complete:true,node};
   },
  }});
  assert.equal(outcome.status,'SUCCEEDED',outcome.error?.message);
  assert.equal(normalizations,1);
  assert.deepEqual(calls,[0,1]);
  assert.deepEqual(ports,original);
  const expected=structuredClone(original);
  expected[fixturePort].sample[0][0].value='[redacted] https://example.test/xml';
  assert.deepEqual(structuredClone(outcome.output.ports),expected);
  const journal=await readFile(join(directory,'execution-events.jsonl'),'utf8');
  const completed=journal.trimEnd().split('\n').map(line=>JSON.parse(line))
   .filter(entry=>entry.phase==='node_phase_completed'&&entry.receipt.phase==='read');
  assert.equal(completed.length,1);
  assert.deepEqual(completed[0].receipt.value.ports,expected);
  for(const value of [knownValue,'fixture-user','fixture-url-value']){
   assert.equal(journal.includes(value),false);
   assert.equal(JSON.stringify(outcome).includes(value),false);
  }
 });
});

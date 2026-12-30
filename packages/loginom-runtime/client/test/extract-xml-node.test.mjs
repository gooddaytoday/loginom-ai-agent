import assert from 'node:assert/strict';
import test from 'node:test';
import {dispatchNodeApi,nodeApiTools} from '../lib/node-api.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {describeNodeTypes} from '../lib/node-contracts.mjs';
import {alignReadSchema,buildNodeReadRequest,isUnchangedTransformExecution} from '../lib/node-read-contract.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';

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

test('ExtractXml graph admission keeps the refusal until a native XSD edge is attested',async()=>{
 const oldGraph={complete:true,document_id:node.document_id,workflow_ref:request.workflow_ref,
  foreign_links:['unclassified-edge'],links:[{source:'table',target:node.node_id,output:0,input:0}]};
 const xsd_connection_link={source:'schema',target:node.node_id,output:'Output_Connection-0',input:'Input_Connection-0',
  source_port_guid:'xsd-source-port',target_port_guid:'xsd-target-port',native_link_guid:'xsd-link'};
 const confirmed={...oldGraph,foreign_links:[],xsd_connection_link};
 const operation={parameters:request,nodeTargetAdapter:{}};
 let graph=oldGraph;
 support.nodeApplyDriverFactory({operation,execute:async()=>structuredClone(graph)});
 const {graph:target}=validateNodeApplyRequest(request,support.nodeApplyHandlers);
 const observe=()=>operation.nodeTargetAdapter.observe(target,Date.now()+1000);
 await assert.rejects(observe,/verified existing XSD edge/);
 graph={...confirmed,foreign_links:oldGraph.foreign_links};
 await assert.rejects(observe,/verified existing XSD edge/);
 graph=confirmed;
 assert.deepEqual(await observe(),confirmed);
 graph={...confirmed,xsd_connection_link:{...xsd_connection_link,native_link_guid:'different'}};
 await assert.rejects(observe,/XSD edge changed/);
});

test('ExtractXml reread keeps both distinct port schemas of one completed execution',()=>{
 // These columns test the receipt contract, independently of any Studio profile.
 const execution_id='completed-execution';
 const ports=[0,1].map(port=>({port,port_guid:'port-'+port,execution_id,fresh:true,
  freshness_basis:'completed_execution_port_source',
  schema:[{index:0,name:'field'+port,label:'Field '+port,type:'string'}]}));
 const source={parameters:request,outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{
  node,cleanup_complete:true,execution:{status:'completed',execution_id},output:{ports},
 }}};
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

test('ExtractXml strict reread refuses a change of field order or kind',()=>{
 const schema=['first','second'].map((name,index)=>({index,name,label:name,type:'integer',data_kind:'Дискретный'}));
 const reordered=[schema[1],schema[0]].map((field,index)=>({...field,index}));
 const changedKind=[{...schema[0],data_kind:'Непрерывный'},schema[1]];
 assert.deepEqual(alignReadSchema(schema,schema,{strict:true}),schema);
 for(const actual of [reordered,changedKind])
  assert.throws(()=>alignReadSchema(actual,schema,{strict:true}),{code:'NODE_READ_SCHEMA_CHANGED'});
});

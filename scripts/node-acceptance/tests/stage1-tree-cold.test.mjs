import assert from 'node:assert/strict';
import test from 'node:test';
import {planStage1ColdTreeReads,readColdTreeOutput} from '../cold-check.mjs';
import {selectStage1SeedTree,verifyStage1ColdTreeRead} from '../expected-outputs.mjs';

test('a cold tree read must belong to the saved port and the verified fresh execution',()=>{
 const owner={port_guid:'verified-port'};
 const execution={status:'completed',verified:true,owner_verified:true,execution_id:'new-execution'};
 const read={verified:true,cleanup_complete:true,output:{
  port:0,port_kind:'tree',port_guid:owner.port_guid,execution_id:execution.execution_id,
  fresh:true,freshness_basis:'completed_execution_port_source',sample_complete:true,
 }};
 assert.equal(verifyStage1ColdTreeRead(read,execution,owner),read.output);
 for(const patch of [
  {port:1},{port_kind:'data'},{port_guid:'foreign-port'},{execution_id:'old-execution'},
  {fresh:false},{freshness_basis:'preview'},{sample_complete:false},
 ]){
  assert.throws(()=>verifyStage1ColdTreeRead({...read,output:{...read.output,...patch}},execution,owner),/COLD_STAGE1_TREE_READ/);
 }
 assert.throws(()=>verifyStage1ColdTreeRead({...read,cleanup_complete:false},execution,owner),/COLD_STAGE1_TREE_READ/);
 assert.throws(()=>verifyStage1ColdTreeRead(read,{...execution,owner_verified:false},owner),/COLD_STAGE1_TREE_READ/);
});

test('the prepared source is selected from the owned graph before calculator edits',()=>{
 const source={label:'OrderSource',ref:{document_id:'opened',workflow_id:'workflow',node_id:'original'},
  outputs:[0],output_kinds:['tree']};
 const copy={...source,label:'Copy',ref:{...source.ref,node_id:'copy'}};
 const graph={complete:true,document_id:'opened',workflow_ref:{workflow_id:'workflow'},nodes:[copy,source]};
 assert.equal(selectStage1SeedTree(graph,'OrderSource'),source);
 assert.throws(()=>selectStage1SeedTree({...graph,nodes:[source,{...copy,label:'OrderSource'}]},'OrderSource'),
  /COLD_STAGE1_SEED_SOURCE/);
 assert.throws(()=>selectStage1SeedTree({...graph,document_id:'foreign'},'OrderSource'),/COLD_STAGE1_SEED_SOURCE/);
});

test('full cold reads pass the native main and terminal Join bindings only for those two ports',async()=>{
 const execution={status:'completed',verified:true,owner_verified:true,execution_id:'fresh-execution'};
 const portGuid='11111111-1111-1111-1111-111111111111';
 const main={node_id:'11111111-1111-1111-1111-111111111112',input:0,port_guid:portGuid,
  edge_guid:'11111111-1111-1111-1111-111111111113'};
 for(const treeJoin of [main,'output',undefined]){
  const output={port:0,port_kind:'tree',port_guid:portGuid,execution_id:execution.execution_id,
   fresh:true,freshness_basis:'completed_execution_port_source',sample_complete:true};
  const channel={async readOutputPort(request){
   assert.deepEqual(request,{port:0,execution,sampleRows:100,requireExactNumbers:true,
    ...(treeJoin===undefined?{}:{treeJoin})});
   return {verified:true,cleanup_complete:true,output};
  }};
  const treeBinding={port_guid:portGuid,...(treeJoin===undefined?{}:{treeJoin})};
  assert.equal((await readColdTreeOutput(channel,{outputPort:0,execution,treeBinding})).output,output);
 }
});

test('cold Join plans use the main edge from a native observation of the opened workflow',async()=>{
 const nodeId=n=>'22222222-2222-2222-2222-'+String(n).padStart(12,'0');
 const prepared={document_id:'opened',workflow_ref:{workflow_id:'wf'}};
 const node=(n,type,ports={})=>({type,ref:{document_id:'opened',workflow_id:'wf',node_id:nodeId(n)},
  outputs:[0],output_kinds:['tree'],...ports});
 const nodes=[node(1,'trees.from_json'),node(2,'trees.from_json'),node(3,'trees.join',{input_kinds:['tree','tree']})];
 const graph={complete:true,...prepared,nodes,links:[
  {source:nodeId(2),output:0,target:nodeId(3),input:1},
  {source:nodeId(1),output:0,target:nodeId(3),input:0},
 ]};
 const expected={tree_outputs:[{output_node_type:'trees.join',output_port:0,stage1_tree:{}}],
  tree_stage1:{scenario:'trees-joindatatree',phases:[{inputs:['main.csv','attached.csv']}],sources:{'main.csv':{},'attached.csv':{}},
   saved:{inputs:[{node_id:nodeId(1),port_guid:nodeId(11)},{node_id:nodeId(2),port_guid:nodeId(12)}],
    target:{node_id:nodeId(3),port_guid:nodeId(13)}}}};
 const fresh=structuredClone(graph);
 fresh.links[1].native_link_guid=nodeId(22);
 const reads=await planStage1ColdTreeReads({graph,expected,prepared,origin:'https://example.test',
  load:async name=>name.endsWith('node-contracts.mjs')?{NODE_TYPES:[]}:{readGraph:function(_page,task){return task;}},
  async execute(code){
   const task=await Function('return ('+code+')')()({});
   assert.deepEqual(task.request,prepared);
   assert.equal(task.track_link_guids,true);
   return fresh;
  }});
 assert.deepEqual(reads.map(read=>read.node.ref.node_id),[nodeId(1),nodeId(2),nodeId(3)]);
 assert.deepEqual(reads.map(read=>read.treeBinding.treeJoin),
  [{node_id:nodeId(3),input:0,edge_guid:nodeId(22),port_guid:nodeId(11)},undefined,'output']);
});

test('cold UnionTree cannot use a private receipt from the warm execution',async()=>{
 const node={document_id:'opened',workflow_id:'wf',node_id:'client'};
 const execution={status:'completed',verified:true,owner_verified:true,execution_id:'warm-id'};
 const output={port:0,port_kind:'tree',port_guid:'client-port',execution_id:execution.execution_id,
  fresh:true,freshness_basis:'completed_execution_port_source',sample_complete:true};
 const treeBinding={node,port_guid:output.port_guid,unionTree:{alias:'Client',edge_guid:'fresh-edge',warm_execution_ids:['warm-id']}};
 const channel={async readOutputPort(){
  return {verified:true,cleanup_complete:true,node_context:{...node,verified:true},output,
   union_tree_metadata:{edge_guid:'fresh-edge',fields:[]}};
 }};
 await assert.rejects(readColdTreeOutput(channel,{outputPort:0,execution,treeBinding}),/COLD_STAGE1_UNION_READ/);
});

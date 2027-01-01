import test from 'node:test';
import assert from 'node:assert/strict';
import { releaseNodeTarget } from '../lib/node-target.mjs';
import { fixture, ref, request, workflow } from './support/node-target-fixture.mjs';

test('UnionTree adds the native third tree input and connects its exact port without changing the first two',async()=>{
 const f=fixture(),mutate=f.adapter.mutate;
 f.graph.nodes[0].output_kinds=['tree'];
 f.graph.nodes[0].tree_output_ports=[{port:0,native_index:0,port_guid:'source-tree'}];
 f.adapter.mutate=async effect=>{
  const receipt=await mutate(effect);
  const target=f.graph.nodes[1];
  if(effect.kind==='create'){
   target.input_kinds=['tree','tree'];target.output_kinds=['tree'];
   target.tree_input_ports=[{port:0,native_index:0,port_guid:'tree-main'},{port:1,native_index:1,port_guid:'tree-joined'}];
   target.tree_output_ports=[{port:0,native_index:0,port_guid:'union-result'}];
  }
  if(effect.kind==='add_input'){
   target.input_kinds.push('tree');target.tree_input_ports.push({port:2,native_index:3,port_guid:'tree-extra'});
  }
  if(effect.kind==='connect')f.graph.links[f.graph.links.length-1]={...f.graph.links.at(-1),native_link_guid:'link-'+effect.parameters.edge.input};
  return receipt;
 };
 const r=request();r.target.type='trees.union';
 const result=await f.run(r);
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['create','rename','connect','connect','add_input','connect']);
 assert.deepEqual(f.graph.links.map(e=>[e.source_port_guid,e.target_port_guid]),[
  ['source-tree','tree-main'],['source-tree','tree-joined'],['source-tree','tree-extra'],
 ]);
 assert.equal((await f.run(r)).replayed,true);
 assert.equal(f.calls.length,6);
});
test('UnionTree refuses a locked replacement source before deleting the old tree link',async()=>{
 const f=unionTreeReplacement();
 f.graph.nodes.find(n=>n.ref.node_id==='repeat').locked=true;
 const result=await f.run(f.replacement);
 assert.equal(result.status,'NOT_APPLIED',result.error);
 assert.deepEqual(f.calls,[]);
 assert.equal(f.graph.links.at(-1).source,'source');
});

test('UnionTree replaces only the named third connection and never replays an unknown deletion',async()=>{
 const f=unionTreeReplacement(),mutate=f.adapter.mutate;
 const retained=structuredClone(f.graph.links.slice(0,2));
 const target=structuredClone(f.graph.nodes[1]);
 f.adapter.mutate=async effect=>{
  const receipt=await mutate(effect);
  if(effect.kind==='remove_link')throw Error('lost deletion reply');
  return receipt;
 };
 assert.equal((await f.run(f.replacement)).status,'AMBIGUOUS');
 assert.equal((await f.run(f.replacement)).status,'AMBIGUOUS');
 assert.deepEqual(f.calls,['remove_link']);
 f.adapter.reconcile=async()=>({verified:true,cleanup_complete:true});
 const result=await f.run(f.replacement);
 assert.equal(result.status,'SUCCEEDED',result.error);
 assert.deepEqual(f.calls,['remove_link','connect']);
 assert.deepEqual(f.graph.nodes[1],target);
 assert.deepEqual(f.graph.links.slice(0,2),retained);
 assert.deepEqual(f.graph.links[2],{source:'repeat',output:0,target:'target',input:2,source_port_guid:'repeat-tree',
  target_port_guid:'tree-extra',native_link_guid:'link-repeat'});
});

test('UnionTree releases a settled partial replacement only after two exact graph reads',async()=>{
 const f=unionTreeReplacement(),{adapter,operation,replacement}=f;
 f.graph.interaction_ready=true;
 for(const node of f.graph.nodes)node.locked=false;
 const mutate=adapter.mutate;
 adapter.mutate=async effect=>{
  assert.equal(effect.kind,'remove_link');
  await mutate(effect);
  throw Error('lost deletion reply');
 };
 assert.equal((await f.run(replacement)).status,'AMBIGUOUS');
 assert.equal(operation.targetPhase.pending.kind,'remove_link');
 operation.nodeApply={request:replacement,pending:{phase:'target'}};
 adapter.reconcile=async()=>({completed:true,verified:true,cleanup_complete:true});
 adapter.verifyWorkflow=async value=>({...value,verified:true,status:'SUCCEEDED',cleanup_complete:true,effect_possible:false});

 const observe=adapter.observe;
 let reads=0,changeAt=0,change;
 adapter.observe=async value=>{
  const graph=await observe(value);
  // The browser reader includes native tree identities only for a UnionTree target.
  if(value.target?.type!=='trees.union'){
   for(const node of graph.nodes){delete node.tree_input_ports;delete node.tree_output_ports;}
   for(const edge of graph.links){delete edge.source_port_guid;delete edge.target_port_guid;delete edge.native_link_guid;}
  }
  if(++reads===changeAt)change(graph);
  return graph;
 };
 const release=()=>releaseNodeTarget({operation,adapter,record:async event=>event,deadline:operation.deadline});
 const released=await release();
 assert.equal(reads,3); // Reconcile the deletion, then verify the settled graph twice.
 assert.equal(released.verified,true);
 assert.deepEqual(released.node,ref('target'));
 assert.deepEqual(released.graph.links.map(edge=>edge.native_link_guid),['link-0','link-1']);
 assert.equal(operation.targetPhase.pending,null);

 for(const [mutateGraph,firstError] of [
  [graph=>{graph.links[0].native_link_guid='foreign-link';},/differs from its settled checkpoint/],
  [graph=>{graph.nodes[1].tree_input_ports[0].port_guid='foreign-port';},/differs from its settled checkpoint/],
  [graph=>{graph.nodes[1].ref=ref('foreign-node');},/differs from its settled checkpoint/],
  [graph=>{graph.complete=false;},/Complete quiet original graph required/],
 ]){
  change=mutateGraph;
  reads=0;changeAt=1;
  await assert.rejects(release(),firstError);
  reads=0;changeAt=2;
  await assert.rejects(release(),/Graph changed during pre-target release/);
 }
 assert.deepEqual(f.calls,['remove_link']);
});

function unionTreeReplacement(){
 const f=fixture(),mutate=f.adapter.mutate;
 f.graph.nodes[0].output_kinds=['tree'];
 f.graph.nodes[0].tree_output_ports=[{port:0,native_index:0,port_guid:'source-tree'}];
 f.graph.nodes.push({ref:ref('target'),type:'trees.union',label:'Union',inputs:[0,1,2],outputs:[0],
  input_kinds:['tree','tree','tree'],output_kinds:['tree'],
  tree_input_ports:[{port:0,native_index:0,port_guid:'tree-main'},{port:1,native_index:1,port_guid:'tree-joined'},
   {port:2,native_index:3,port_guid:'tree-extra'}],tree_output_ports:[{port:0,native_index:0,port_guid:'union-result'}]});
 f.graph.nodes.push({ref:ref('repeat'),type:'trees.from_json',label:'Repeat',inputs:[],outputs:[0],
  output_kinds:['tree'],tree_output_ports:[{port:0,native_index:0,port_guid:'repeat-tree'}]});
 for(const [input,target_port_guid] of ['tree-main','tree-joined','tree-extra'].entries())
  f.graph.links.push({source:'source',output:0,target:'target',input,source_port_guid:'source-tree',target_port_guid,native_link_guid:'link-'+input});
 f.adapter.mutate=async effect=>{
  const receipt=await mutate(effect);
  if(effect.kind==='connect')f.graph.links[f.graph.links.length-1]={...f.graph.links.at(-1),native_link_guid:'link-repeat'};
  return receipt;
 };
 return {...f,replacement:{document_id:'doc',workflow_ref:workflow,target:{kind:'existing',type:'trees.union',ref:ref('target')},
  inputs:[{source:ref('repeat'),output:0,input:2,replace_existing:true}]}};
}

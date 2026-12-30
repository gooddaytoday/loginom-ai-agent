import assert from 'node:assert/strict';
import test from 'node:test';
import { selectDataminingColdRead } from '../expected-outputs.mjs';

test('datamining reopens exactly the trained node and its saved source link', () => {
  const ref = node_id => ({document_id:'fresh',workflow_id:'workflow',node_id});
  const target = {type:'datamining.sonn',ref:ref('trained')};
  const source = {type:'imports.text',ref:ref('holdout')};
  const link = {source:'holdout',target:'trained',input:0,output:0};
  const graph = {complete:true,nodes:[target,source],links:[link]};
  const plan = {type:target.type,node_id:'trained',import_node_id:'holdout',table_ports:[0,1]};
  assert.deepEqual(selectDataminingColdRead(graph,plan),{node:target,ports:[{port:0},{port:1}]});
  for (const bad of [
    {...graph,complete:false},
    {...graph,nodes:[target,source,{...source,ref:{...source.ref,workflow_id:'foreign'}}]},
    {...graph,nodes:[target,{...source,ref:{...source.ref,document_id:'foreign'}}]},
    {...graph,nodes:[...graph.nodes,{...target,ref:ref('substitute')}]},
    {...graph,links:[]},
    {...graph,links:[{...link,output:1}]},
    {...graph,links:[{...link,source:'foreign'}]},
  ]) assert.throws(() => selectDataminingColdRead(bad,plan), /COLD_DATAMINING/);
});

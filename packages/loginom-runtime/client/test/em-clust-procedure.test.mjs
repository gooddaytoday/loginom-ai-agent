import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trainEmClustBeforeExecute} from '../lib/em-clust-procedure.mjs';

const node = {document_id:'document',workflow_id:'workflow',node_id:'em'};
const source = {...node,node_id:'source'};
const context = {node,document_id:node.document_id,workflow_ref:{workflow_id:node.workflow_id},deadline:Date.now()+10000};

test('apply skips the entire native training path',async()=>{
 const result = await trainEmClustBeforeExecute('apply',context,{
  async observe(){assert.fail('apply must not inspect a training graph');},
 },{
  async observe(){assert.fail('apply must not open the training console');},
 });
 assert.deepEqual(result,{});
});

test('fixed mode refuses to train if the prepared graph has no single source at input 0',async()=>{
 const graph = {complete:true,document_id:node.document_id,workflow_ref:context.workflow_ref,
  nodes:[{ref:node},{ref:source}],links:[{source:source.node_id,target:node.node_id,output:0,input:1}]};
 await assert.rejects(trainEmClustBeforeExecute('fixed',context,{async observe(){return graph;}},{
  async observe(){assert.fail('an unbound source must not start training');},
 }),/single connected table source/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {checkedTrialRead} from '../lib/checked-trial.mjs';

const path='/fixture/agent-copy.lgp';
const prepared={operation_id:'prepare',document_id:'doc',workflow_ref:{workflow_id:'flow'}};
const node={ref:{document_id:'doc',workflow_id:'flow',node_id:'last'},type:'transform.calculator',label:'Totals'};
const observation={status:'READY',package_ref:{path},graph:{complete:true,interaction_ready:true,document_id:'doc',
  workflow_ref:prepared.workflow_ref,nodes:[node],native_links:[]}};
test('a diagnostic calculation uses the observed copy and preserves the target settings',()=>{
 const read=checkedTrialRead(prepared,observation,path,'last','trial');
 assert.deepEqual(read.target.ref,node.ref);
 assert.equal(read.mode,'read_existing_output');
 assert.equal(read.finish,'execute');
 assert.deepEqual(read.inputs,[]);
 assert.deepEqual(read.mappings,[]);
 assert.equal(read.parameters.observed_schema,true);
});
test('a different active package or an external export dependency cannot be run as a trial',()=>{
 assert.throws(()=>checkedTrialRead(prepared,observation,'/fixture/original.lgp','last','trial'));
 const before={...node,type:'exports.database',ref:{...node.ref,node_id:'write'}};
 assert.throws(()=>checkedTrialRead(prepared,{...observation,graph:{...observation.graph,nodes:[node,before],
  native_links:[{source:'write',target:'last'}]}},path,'last','trial'));
 const script={...before,type:'programming.python'};
 const upstream={...observation,graph:{...observation.graph,nodes:[node,script],native_links:[{source:'write',target:'last'}]}};
 assert.throws(()=>checkedTrialRead(prepared,upstream,path,'last','trial'), /EXTERNAL_OPERATION/);
 assert.doesNotThrow(()=>checkedTrialRead(prepared,{...upstream,graph:{...upstream.graph,native_links:[]}},path,'last','trial'));
 assert.throws(()=>checkedTrialRead(prepared,observation,path,'missing','trial'));
});

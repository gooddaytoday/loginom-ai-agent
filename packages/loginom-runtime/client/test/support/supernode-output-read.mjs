import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
const href=file=>new URL('../../lib/'+file,import.meta.url).href,real=file=>import(href(file));
let channel;
const execution={verified:true,owner_verified:true,status:'completed',execution_id:'exec'};
mock.module(href('node-procedure.mjs'),{exports:{...await real('node-procedure.mjs'),createNodeProcedure:()=>channel}});
mock.module(href('node-execution-procedure.mjs'),{exports:{...await real('node-execution-procedure.mjs'),
 createNodeExecutionProcedure:()=>({prepare:async()=>{},waitCompleted:async()=>execution})}});
mock.module(href('node-wizard-open.mjs'),{exports:{...await real('node-wizard-open.mjs'),openPreparedWizard:async()=>({})}});
const {createSupernodeNodeSupport}=await real('supernode-node.mjs');

const node={document_id:'doc',workflow_id:'wf',node_id:'body'};
// The settings wizard of a submodel shows its ports but not the fields behind them, so a run is the first place that shows the
// output columns. Two columns may carry one caption; their names differ.
const field=(index,name,label,type='integer')=>({index,name,label,type});
const tables={0:[field(0,'NClicks','Клики'),field(1,'Spend','Расход','real'),field(2,'Clicks','Клики'),field(3,'Cost','Расход','real')],1:[field(0,'Lost','Потери')]};
async function read({mode='tabular_boundary',ports=[0],schemas=tables}={}){
 const reads=[],state=stage=>({prepared_node_context:{...node,verified:true,surface:'wizard'},
  wizard:{status:'observed',stage,root_tid:'W'},node_supernode:{verified:true},ui:{elements:[{tid:'W;btnNext',ref:'next',allowed_actions:['wizard_step']}]}});
 let stage='supernode';
 channel={
  configureSupernode:async()=>({verified:true,cleanup_complete:true,configuration:{verified:true,mode}}),
  async observe({ready,condition}){const s=state(stage);assert.ok(ready(s),condition);return s;},
  async perform({resolve}){assert.equal(resolve(state(stage)).ref,'next');stage='done';},
  async readOutputPort({port,execution:source,sampleRows,requireExactNumbers}){
   assert.equal(source,execution);reads.push({port,sampleRows,requireExactNumbers});
   return {output:{port,fresh:true,execution_id:'exec',schema:structuredClone(schemas[port]),row_count:19,sample:[],sample_rows:2,sample_complete:false}};
  }};
 const request={target:{kind:'existing',type:'control.supernode',ref:node},mode,parameters:{},mappings:[],finish:'execute',
  inputs:[{source:{...node,node_id:'source'},output:0,input:1,replace_existing:true}]};
 const drivers=createSupernodeNodeSupport({}).nodeApplyDriverFactory({now:Date.now,onRecord:async e=>e,execute:async()=>assert.fail('No page call expected'),
  operation:{id:'op',parameters:request,nodeApply:{request,node,phases:[]}}});
 const ctx=phase=>({document_id:'doc',node,deadline:Date.now()+1000,receipt_id:'op:'+phase,execution:{execution_id:'exec'}});
 await drivers.openWizard(ctx('open'));await drivers.configureCalculator(ctx('configure'),{});
 await drivers.mapPorts([],ctx('output_mapping'));await drivers.waitExecution(ctx('execute'));
 return {reads,output:await drivers.readOutput({ports,sample_rows:2,require_exact_numbers:false},ctx('read'))};
}

for(const mode of ['tabular_boundary','variable_boundary'])test('a configured submodel is read with the columns its run shows: '+mode,async()=>{
 const {reads,output}=await read({mode});
 assert.deepEqual(reads,[{port:0,sampleRows:2,requireExactNumbers:false}]);
 assert.deepEqual([output.verified,output.status,output.execution_id,output.evidence_ref],[true,'partial','exec','op:read']);
 assert.deepEqual(output.ports.map(p=>[p.port,p.schema]),[[0,tables[0]]]);
});
test('every requested output of a submodel is read, in the requested order',async()=>{
 const {reads,output}=await read({ports:[1,0]});
 assert.deepEqual(reads.map(r=>r.port),[1,0]);
 assert.deepEqual(output.ports.map(p=>[p.port,p.schema]),[[1,tables[1]],[0,tables[0]]]);
});
test('a submodel output whose columns cannot be told apart by name stays refused',async()=>{
 await assert.rejects(read({schemas:{0:[field(0,'A','Клики'),field(1,'A','Расход')]}}),/schema is empty or ambiguous/);
});

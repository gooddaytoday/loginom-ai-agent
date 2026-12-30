import test from 'node:test';
import assert from 'node:assert/strict';
import {preflightGroupingSource} from '../lib/grouping-preflight.mjs';
import {validateGroupingParameters} from '../lib/grouping-parameters.mjs';
import {applyNode} from '../lib/node-apply.mjs';
import {compactNodeResult} from '../lib/user-results.mjs';

function fixture(ports,{lost=false}={}){
 const upstream={document_id:'doc',workflow_id:'workflow',node_id:'upstream'};
 const request={operation_id:'sum-prefixes',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'workflow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;path',label:'Scenario'}]},
  target:{kind:'new',type:'transform.group_data',label:'Cumulative revenue'},inputs:[{source:upstream,output:0,input:0}],
  mode:'aggregate',parameters:{group_by:[{kind:'input_field',name:'ProductID'}],measures:[{field:{kind:'input_field',name:'Contribution'},function:'sum',name:'CumulativeRevenue',label:'CumulativeRevenue'}]},
  mappings:[],finish:'execute',read:{ports:[0],sample_rows:100,require_exact_numbers:true},
  budgets:{configure_ms:600000,execute_ms:120000,total_ms:600000}};
 const owner={...upstream,verified:true,surface:'graph',locked:false},calls=[],records=[];
 const operation={id:request.operation_id,parameters:request,action:{action_key:'node.apply',revision:'1.0.0'}};
 const record=async event=>{records.push(structuredClone(event));return structuredClone(event);};
 const options={operation,onRecord:record,now:()=>1000,receiptOptions:()=>assert.fail('No mutation receipt is allowed'),execute:async code=>{
  if(code.includes('readOutputContext')){
   calls.push('outputs');if(lost)throw Error('Native output read transport lost');
   return {verified:true,surface:'graph',node_selected:false,ports,node_context:owner};
  }
  calls.push('workspace');
  return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,output:{origin:'http://loginom.invalid',loginom_build:'7.4.2',
   workflow_ref:request.workflow_ref,dom_epoch:{document:'doc'},prepared_node_context:owner,wizard:{status:'absent'},scan:{complete:true},
   ui:{elements:[],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}}};
 }};
 const run=()=>applyNode({request,operation,record,now:()=>1000,
  handlers:new Map([['transform.group_data',{revision:'1',modes:['aggregate'],validate:validateGroupingParameters,configure:()=>assert.fail('No wizard may open')}]]),
  drivers:{verifySource:async()=>({verified:true,cleanup_complete:true,effect_possible:false}),
   activateWorkflow:async()=>({verified:true,cleanup_complete:true,effect_possible:false}),
   prepareTarget:async(graph,ctx)=>{operation.deadline=ctx.deadline;await preflightGroupingSource(options,ctx,{targetOrigin:'http://loginom.invalid',targetBuild:'7.4.2'});assert.fail('No target may be created');}}});
 return {run,operation,calls,records};
}

for(const ports of [[],[{index:1,active:true}]])test('unconfirmed requested output zero refuses without leaving a Grouping target to release: '+JSON.stringify(ports),async()=>{
 const f=fixture(ports),outcome=await f.run();
 assert.equal(outcome.status,'NOT_APPLIED',JSON.stringify(outcome));assert.equal(outcome.effect_possible,false);assert.equal(outcome.cleanup_complete,true);
 assert.equal(outcome.node,null);assert.equal(outcome.pending_phase,null);assert.equal(f.operation.nodeApply.pending,null);
 assert.match(outcome.error.message,/output 0 of node upstream.*not uniquely confirmed/);
 assert.match(outcome.error.message,/No Grouping node or link was created.*SAME existing upstream node.*NEW operation_id/);
 assert.ok(f.records.some(e=>e.phase==='node_phase_refused'&&e.receipt.phase==='target'));
 assert.ok(f.calls.includes('outputs'));assert.ok(f.calls.every(c=>['outputs','workspace'].includes(c)));
 const reply=compactNodeResult({operation_id:'sum-prefixes',state:'settled',outcome:{...outcome,output:outcome}});
 assert.equal(reply.next_step.tool,'dock_node_apply');assert.match(reply.next_step.instruction,/NEW operation_id.*No node mutation or browser recovery/);
});
test('unknown upstream observation failure keeps the target boundary unresolved',async()=>{
 const f=fixture([],{lost:true}),outcome=await f.run();
 assert.equal(outcome.status,'AMBIGUOUS');assert.equal(outcome.cleanup_complete,false);assert.equal(outcome.pending_phase,'target');
 assert.match(outcome.error.message,/transport lost/);assert.ok(f.operation.nodeApply.pending);
 assert.ok(!f.records.some(e=>e.phase==='node_phase_refused'));
});

// П5 (A09 verify): the never-executed side-branch Collapse of a reopened package is inactive; the refusal named no step.
test('П5 an inactive source without a configured schema names the source Execute step before any gesture',async()=>{
 const node={document_id:'doc',workflow_id:'flow',node_id:'source'},tid='MF;TF;Graph;Collapse';
 const workflow={workflow_id:'flow',prefix:'MF;TF',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',navigation_path:[{tid:'path',label:'Scenario'}]};
 const owner={...node,verified:true,surface:'graph',locked:false,tid};
 const port={index:0,native_index:0,port_guid:'output',tid:tid+';Output_Data-0',active:false};
 const operation={id:'p5',action:{action_key:'node.apply',revision:'1'},deadline:100000,parameters:{document_id:'doc',workflow_ref:workflow,target:{kind:'new'},
  parameters:{group_by:[{kind:'input_field',name:'store_code'}],measures:[{field:{kind:'input_field',name:'city'},function:'count',name:'n',label:'n'}]},
  inputs:[{source:node,input:0,output:0}],mappings:[]}};
 const gestures=[];
 const options={operation,now:()=>1000,onRecord:async e=>e,receiptOptions:()=>({}),execute:async code=>{
  if(code.includes('browserReceipt')||code.includes('openPreparedOutputPort'))gestures.push(code);
  if(code.includes('readOutputContext'))return {verified:true,node_context:owner,ports:[port]};
  return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,output:{origin:'https://example.test',loginom_build:'7.4.2',workflow_ref:workflow,
   dom_epoch:{document:'doc'},prepared_node_context:owner,wizard:{status:'absent'},scan:{complete:true},
   ui:{elements:[{tid,ref:'body',signature:{native_graph:{status:'non_script',icon:'bg-vendor-icon-columnflipping',node_id:node.node_id}},allowed_actions:['click']}],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}}};
 }};
 await assert.rejects(()=>preflightGroupingSource(options,{}, {targetOrigin:'https://example.test',targetBuild:'7.4.2'}),
  e=>/verified configured source\..*finish:"execute".*NEW operation_id/.test(e.message)&&e.nodePhaseRefusal?.status==='NOT_APPLIED');
 assert.equal(gestures.length,0);
});

for(const icon of ['bg-vendor-icon-importtextfile','bg-vendor-icon-calcdata'])test('LAB-504 inactive configured source reaches its owned schema editor: '+icon,async()=>{
 const node={document_id:'doc',workflow_id:'flow',node_id:'source'},tid='MF;TF;Graph;Source';
 const workflow={workflow_id:'flow',prefix:'MF;TF',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',navigation_path:[{tid:'path',label:'Scenario'}]};
 const owner={...node,verified:true,surface:'graph',locked:false,tid};
 const port={index:0,native_index:0,port_guid:'output',tid:tid+';Output_Data-0',active:false};
 const operation={id:'l504',action:{action_key:'node.apply',revision:'1'},deadline:100000,parameters:{document_id:'doc',workflow_ref:workflow,target:{kind:'new'},
  parameters:{group_by:[{kind:'input_field',name:'region'}],measures:[{field:{kind:'input_field',name:'amount'},function:'count',name:'Count',label:'Count'}]},
  inputs:[{source:node,input:0,output:0}],mappings:[]}};
 const options={operation,now:()=>1000,onRecord:async e=>e,receiptOptions:()=>({}),execute:async code=>{
  assert.ok(!code.includes('"key":"F3"')&&!code.includes('"verb":"execute_graph_node"'));
  if(code.includes('readOutputContext'))return {verified:true,node_context:owner,ports:[port]};
  if(code.includes('openPreparedOutputPort'))throw Error('OWNED_SCHEMA_EDITOR');
  return {status:'SUCCEEDED',cleanup_complete:true,effect_possible:false,output:{origin:'https://example.test',loginom_build:'7.4.2',workflow_ref:workflow,
   dom_epoch:{document:'doc'},prepared_node_context:owner,wizard:{status:'absent'},scan:{complete:true},
   ui:{elements:[{tid,ref:'body',signature:{native_graph:{status:'non_script',icon,node_id:node.node_id}},allowed_actions:['click']}],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}}};
 }};
 await assert.rejects(()=>preflightGroupingSource(options,{}, {targetOrigin:'https://example.test',targetBuild:'7.4.2'}),/OWNED_SCHEMA_EDITOR/);
});

// D11: Grouping of a non-zero output (Filter rejected rows, Partition test set, Factor analysis loadings) was refused
// as 'requires an active source output zero', though the upstream Preview reads any active output.
function outputFixture({active=true}={}){
 const node={document_id:'doc',workflow_id:'flow',node_id:'filter'},tid='MF;TF;Graph;Filter',root='MF;TF;ModelForm;PreviewWindow';
 const owner={...node,verified:true,surface:'graph',locked:false,tid};
 const ports=[0,1].map(i=>({index:i,native_index:i,port_guid:'filter-output-'+i,tid:tid+';Output_Data-'+i,active:i===1?active:true}));
 const fields=[{name:'region',label:'region',type:'string'},{name:'amount',label:'amount',type:'real'}];
 const workflow_ref={workflow_id:'flow',prefix:'MF;TF',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',navigation_path:[{tid:'path',label:'Scenario'}]};
 const request={document_id:'doc',workflow_ref,finish:'execute',mode:'aggregate',mappings:[],read:{ports:[0]},
  target:{kind:'new',type:'transform.group_data'},inputs:[{source:node,output:1,input:0}],
  parameters:{group_by:[{kind:'input_field',name:'region'}],measures:[{field:{kind:'input_field',name:'amount'},function:'sum',name:'total',label:'total'}]}};
 let preview=false,previewed=null,receipt;
 const operation={id:'group-rejected',action:{action_key:'node.apply',revision:'1.0.0'},deadline:Date.now()+5000,parameters:request};
 const state=()=>({origin:'https://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'doc'},
  prepared_node_context:owner,wizard:{status:'absent'},scan:{complete:true},
  nodes:[{node_ref:{workflow_ref,node_label:'Filter'},bounding_box:{x:10,y:10,width:100,height:40},ports:ports.map(p=>({tid:p.tid,ui_ref:'ui-port-'+p.index}))}],
  ui:{masks:[],dialogs:preview?[{ref:'ui-preview',identity:{anchor_tid:root}}]:[],truncated:{elements:false,masks:false,dialogs:false},
   elements:preview?[{tid:root,ref:'ui-preview',allowed_actions:[]},{tid:root+';p.h;close',ref:'ui-close',allowed_actions:['click']}]
    :ports.map(p=>({tid:p.tid,ref:'ui-port-'+p.index,kind:'port',allowed_actions:['click','press']}))}});
 const options={operation,onRecord:async r=>structuredClone(r),now:Date.now,
  receiptOptions:(id,action_key)=>{receipt={id,action_key};return {};},execute:async code=>{
   if(code.includes('browserReceipt')){
    if(code.includes('"key":"F3"')){preview=true;previewed=code.includes('"ref":"ui-port-1"')?1:0;}
    if(code.includes('"ref":"ui-close"'))preview=false;
    return {status:'SUCCEEDED',action_key:receipt.action_key,operation_id:receipt.id,effect_possible:true,cleanup_complete:true};
   }
   if(code.includes('readOutputContext'))return {verified:true,node_context:owner,ports};
   if(code.includes('readNodePreviewSchema'))return {verified:true,inventory_complete:true,settings_changed:false,fields,root_tid:root,
    port:previewed,port_guid:ports[previewed].port_guid,node_id:node.node_id,node_context:owner};
   return {status:'SUCCEEDED',output:structuredClone(state())};
  }};
 return {run:()=>preflightGroupingSource(options,{deadline:Date.now()+5000},{targetOrigin:'https://example.test',targetBuild:'7.4.2'}),
  get preview(){return preview;},get previewed(){return previewed;}};
}
test('D11 Grouping previews and validates an active non-zero source output',async()=>{
 const f=outputFixture(),proof=await f.run();
 assert.equal(proof.verified,true);assert.equal(proof.port,1);assert.equal(proof.parameters_valid,true);
 assert.equal(f.previewed,1);assert.equal(f.preview,false);
 assert.deepEqual(proof.schema.map(c=>c.name),['region','amount']);
});
test('D11 an inactive non-zero source output is refused before any gesture with the source Execute step',async()=>{
 const f=outputFixture({active:false});
 await assert.rejects(f.run(),e=>/active source output 1\..*finish:"execute".*NEW operation_id/.test(e.message)&&e.nodePhaseRefusal?.status==='NOT_APPLIED');
 assert.equal(f.previewed,null);
});

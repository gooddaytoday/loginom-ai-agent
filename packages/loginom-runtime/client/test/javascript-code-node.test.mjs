import test from 'node:test';
import assert from 'node:assert/strict';
import {AjvJsonSchemaValidator} from '@modelcontextprotocol/sdk/validation/ajv';
import {createJavascriptCodeNodeSupport,validateJavascriptCodeRequest,javascriptCodeReadback,
  verifyJavascriptMappingGraph,javascriptMaterializedMapping} from '../lib/javascript-code-node.mjs';
import {verifyJavascriptUnconnectedInput} from '../lib/javascript-graph-preservation.mjs';
import {nodeApplyResultSchema} from '../lib/node-result-schema.mjs';
import {compactNodeResult} from '../lib/user-results.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {applyNode} from '../lib/node-apply.mjs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
const node={document_id:'doc',workflow_id:'flow',node_id:'node'};
const source={node_id:'source',document_id:'doc',workflow_id:'flow'};
const request={target:{kind:'new',type:'programming.javascript',position:{x:256,y:256}},mode:'script',
  inputs:[{source,output:0,input:0}],parameters:{source_text:'import {OutputTable} from "builtIn/Data";\n',schema_mode:'code'},
  mappings:[],finish:'execute',read:{ports:[0],sample_rows:100,require_exact_numbers:true,coverage:'full'}};

test('unconnected source opt-in admits zero inputs without changing the existing Data branch',()=>{
 const r={...structuredClone(request),inputs:[],parameters:{...request.parameters,input_state:'unconnected'}};
 assert.doesNotThrow(()=>validateJavascriptCodeRequest(r.parameters,'script',r));
 for(const change of [r=>delete r.parameters.input_state,r=>r.inputs=request.inputs,
  r=>r.parameters.input_state='materialized']){
  const invalid=structuredClone(r);change(invalid);
  assert.throws(()=>validateJavascriptCodeRequest(invalid.parameters,'script',invalid));
 }
 assert.doesNotThrow(()=>validateJavascriptCodeRequest(request.parameters,'script',request));
});

test('unconnected variable input is admitted only on the supported JS port',()=>{
 const variableInput={source,output:4,input:0,kind:'variables'};
 const r={...structuredClone(request),inputs:[],variable_inputs:[variableInput],
  parameters:{...request.parameters,input_state:'unconnected'}};
 assert.doesNotThrow(()=>validateJavascriptCodeRequest(r.parameters,'script',r));
 for(const bad of [{...r,variable_inputs:[{...variableInput,input:1}]},
  {...r,variable_inputs:[{...variableInput,kind:'control'}]}]){
  assert.throws(()=>validateJavascriptCodeRequest(bad.parameters,'script',bad),/variable input/);
 }
});

test('filesystem source requires the opt-in even when a source patch is otherwise valid',()=>{
 const p={...structuredClone(request),inputs:[],parameters:{schema_mode:'code',input_state:'unconnected',
  source_text:'import * as fs from "builtIn/FS";\n'}};
 assert.doesNotThrow(()=>validateJavascriptCodeRequest(p.parameters,'script',p));
 const connected={...p,inputs:request.inputs,parameters:{...p.parameters}};delete connected.parameters.input_state;
 assert.throws(()=>validateJavascriptCodeRequest(connected.parameters,'script',connected));
});

test('unconnected executed readback requires the fresh final execution',()=>{
 const p=phases();
 p.find(r=>r.phase==='input_mapping').value.native_mapping={verified:true,source_identity_verified:true,
  input_state:'unconnected',no_incoming_links_verified:true,autosync:true,source_fields:[],target_fields:[]};
 const readback=javascriptCodeReadback({node,phases:p});
 assert.equal(readback.input_state,'unconnected');
 assert.equal(readback.input_mapping.no_incoming_links_verified,true);
 assert.deepEqual(readback.input_mapping.fields,[]);
 const result={operation_id:'op',status:'SUCCEEDED',node,effect_possible:true,cleanup_complete:true,
  phases:p.map(({value,...phase})=>phase),execution:{status:'completed',execution_id:'materialization_execute'},
  output:{status:'not_refreshed',evidence_ref:null,ports:[]},package_saved:false,warnings:[],
  configuration:{status:'applied',readback},persisted_package_verified:false,checkpoint_kind:'local_node_checkpoint'};
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);
 assert.equal(validate(result).valid,true,JSON.stringify(validate(result)));
 for(const change of [r=>delete r.configuration.readback.input_state,
  r=>r.configuration.readback.input_mapping.no_incoming_links_verified=false,
  r=>r.configuration.readback.input_mapping.fields=[{}]]){
  const invalid=structuredClone(result);change(invalid);assert.equal(validate(invalid).valid,false);
 }
 p.find(r=>r.phase==='execute').value.execution_id='materialization_execute';
 assert.throws(()=>javascriptCodeReadback({node,phases:p}),/readback incomplete/);
});

test('unconnected source reactivates output mapping with a fresh second Execute',()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks',
  fileURLToPath(new URL('./support/javascript-materialization-release.mjs',import.meta.url)),'source-execute'],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});

test('reapplying Execute to an existing Data source retains two executions',()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks',
  fileURLToPath(new URL('./support/javascript-materialization-release.mjs',import.meta.url)),'source-reapply'],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
 const {ledger}=JSON.parse(result.stdout.trim());
 assert.deepEqual(ledger,['run','run','run','run']);
});

for(const fault of ['recover-code','recover-table','recover-variable','refuse-blank','refuse-variable','refuse-configured-input',
 'configured-link-free','configured-link-code','configured-link-occupied','configured-link-output-changed',
 'configured-link-source-text','configured-link-graph-changed','configured-link-execute'])
test('stopped existing JavaScript lifecycle: '+fault,()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks',
  fileURLToPath(new URL('./support/javascript-materialization-release.mjs',import.meta.url)),fault],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
});

for(const fault of ['declared-execute','declared-reapply','declared-done-downstream','declared-stale-output','declared-variable-source'])
test('declared single execution lifecycle: '+fault,()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks',
  fileURLToPath(new URL('./support/javascript-materialization-release.mjs',import.meta.url)),fault],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
 const {ledger,outcome}=JSON.parse(result.stdout.trim());
 assert.equal(ledger.length,fault==='declared-reapply'?2:fault==='declared-stale-output'?0:1);
 if(outcome){const validation=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema)(outcome);assert.equal(validation.valid,true,JSON.stringify(validation));}
});

for(const point of ['read','replace','open-ack'])test('JavaScript cancellation during '+point+' retains a releasable phase',()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks',
  fileURLToPath(new URL('./support/javascript-configure-cancel.mjs',import.meta.url)),point],{encoding:'utf8',timeout:10000});
 assert.equal(result.error,undefined,String(result.error));
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
 const outcome=JSON.parse(result.stdout.trim());assert.equal(outcome.pending_phase,point==='open-ack'?'open':'configure');
});

for(const fault of ['effects-new-fs','effects-new-fetch','effects-existing-fs','effects-existing-fetch','effects-existing-fs-replace','effects-existing-late-fs'])
test('effect imports require declared output before mutation: '+fault,()=>{
 const result=spawnSync(process.execPath,['--experimental-test-module-mocks',fileURLToPath(new URL('./support/javascript-materialization-release.mjs',import.meta.url)),fault],{encoding:'utf8',timeout:10000});
 assert.equal(result.status,0,result.stdout+'\n'+result.stderr);
 const {outcome}=JSON.parse(result.stdout.trim());
 const checked=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema)(outcome);assert.equal(checked.valid,true,JSON.stringify(checked));
});

for(const kind of ['new','existing'])test('redaction preflight refuses before the actual target/browser boundary '+kind,async t=>{
 const directory=await mkdtemp(join(tmpdir(),'javascript-preflight-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{sessionId:'javascript-preflight'}});
 const p={...structuredClone(request),operation_id:'redaction-'+kind,contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'nav',label:'Scenario'}]},
  target:kind==='new'?request.target:{kind,type:'programming.javascript',ref:node},inputs:kind==='new'?request.inputs:[],finish:'done',
  parameters:{schema_mode:'code',source_text:'// Bearer abcdefghijklmnop\nconst x=1;',...(kind==='existing'?{expected_source_sha256:'a'.repeat(64)}:{})},
  read:{ports:[],sample_rows:0,require_exact_numbers:false},budgets:{configure_ms:60000,execute_ms:1000,total_ms:60000}};
 const events=[],calls=[],operation={id:p.operation_id,parameters:p};
 const support=createJavascriptCodeNodeSupport({targetOrigin:'http://test',targetBuild:'7.4.2',redactor:createRedactor()});
 const driver=support.nodeApplyDriverFactory({operation,execute:async()=>{calls.push('browser');assert.fail('Must not touch browser');},
  onRecord:async event=>event,now:Date.now,receiptOptions:()=>({})});
 const result=await applyNode({request:p,operation,handlers:support.nodeApplyHandlers,
  drivers:{...driver,prepareTarget:async(graph,ctx)=>{calls.push('target');return driver.beforeTarget(ctx);}},
  record:async event=>{events.push(event);return record(event);}});
 assert.equal(result.status,'NOT_APPLIED');assert.equal(result.cleanup_complete,true);assert.equal(result.pending_phase,null);
 assert.equal(result.effect_possible,false);assert.deepEqual(calls,[]);
 assert.equal(events.some(event=>event.phase==='node_phase_prepared'&&event.receipt.phase==='target'),false);
});

test('Code lifecycle admits complete new source but refuses unsupported scopes before effects',()=>{
 assert.equal(validateJavascriptCodeRequest(request.parameters,'script',request),request.parameters);
 for(const patch of [{target:{kind:'existing',type:'programming.javascript',ref:node}},
  {parameters:{...request.parameters,schema_mode:'declared'}},{finish:'done'},
  {mappings:[{direction:'output',port:0,autosync:false}]}]){
  const bad={...structuredClone(request),...patch};assert.throws(()=>validateJavascriptCodeRequest(bad.parameters,'script',bad));
 }
 assert.throws(()=>validateJavascriptCodeRequest({...request.parameters,source_text:'import fs from "fs";'},'script',request));
});

test('declared lifecycle admits explicit supported columns and rejects unknown picker scopes before effects',()=>{
 const declared={...structuredClone(request),parameters:{source_text:request.parameters.source_text,schema_mode:'declared',
  columns:[{name:'Amount',label:'Amount',type:'integer',data_kind:'Непрерывный',usage:'Выходное'}]}};
 assert.equal(validateJavascriptCodeRequest(declared.parameters,'script',declared),declared.parameters);
 for(const patch of [{type:'variant'},{data_kind:'Дискретный'},{usage:'unknown'}]){
  const bad=structuredClone(declared);Object.assign(bad.parameters.columns[0],patch);
  assert.throws(()=>validateJavascriptCodeRequest(bad.parameters,'script',bad));
 }
});

test('existing lifecycle admits source replace/preserve and rejects invalid edits before effects',()=>{
 const existing={...structuredClone(request),target:{kind:'existing',type:'programming.javascript',ref:node},
  inputs:[],parameters:{source_text:request.parameters.source_text,expected_source_sha256:'a'.repeat(64)}};
 assert.equal(validateJavascriptCodeRequest(existing.parameters,'script',existing),existing.parameters);
 assert.deepEqual(validateJavascriptCodeRequest({},'script',{...existing,parameters:{}}),{});
 for(const schema_mode of ['code','declared']) {
  const parameters={...existing.parameters,schema_mode};
  assert.equal(validateJavascriptCodeRequest(parameters,'script',{...existing,parameters}),parameters);
 }
 for(const change of [r=>r.inputs=[{...request.inputs[0],replace_existing:true}],r=>r.finish='done',
  r=>r.parameters.columns=[{name:'Value',label:'Value',type:'integer',data_kind:'Непрерывный',usage:'Не задано'}],
  r=>delete r.parameters.expected_source_sha256,r=>r.parameters.expected_source_sha256='bad',
  r=>r.parameters.source_text='import fs from "fs";',r=>r.mappings=[{direction:'output',port:0,autosync:false}]]) {
  const bad=structuredClone(existing);change(bad);
  assert.throws(()=>validateJavascriptCodeRequest(bad.parameters,'script',bad));
 }
});

function graph(){return {complete:true,document_id:'doc',workflow_ref:{workflow_id:'flow'},nodes:[
 {ref:source,locked:false,dom_epoch:'old',inputs:[],outputs:[0],position:{x:10,y:10}},
 {ref:node,locked:true,dom_epoch:'old',inputs:[0],outputs:[0],position:{x:256,y:256}}],
 links:[{source:'source',target:'node',input:0,output:0}],foreign_links:[]};}

test('unconnected tabular input requires the exact owned variable link',()=>{
 const edge={source:'source',target:'node',output:4,input:0,kind:'variables',
  source_port_guid:'source-port',target_port_guid:'target-port'};
 const current={...graph(),links:[],variable_links:[edge]};
 assert.equal(verifyJavascriptUnconnectedInput(current,node,[edge]),true);
 assert.throws(()=>verifyJavascriptUnconnectedInput(current,node),/incoming/);
 for(const bad of [{...current,links:graph().links},
  {...current,service_links:[{source:'source',target:'node'}]},
  {...current,variable_links:[]},
  {...current,variable_links:[edge,edge]},
  {...current,variable_links:[{...edge,source_port_guid:'other-port'}]}]){
  assert.throws(()=>verifyJavascriptUnconnectedInput(bad,node,[edge]),/incoming/);
 }
});

test('only a service link into this JavaScript node makes its input connected',()=>{
 const current={...graph(),links:[]},rest={tid:'rest-edge',source:'connection',target:'rest',output:'connection:0',input:'connection:0'};
 for(const ends of [{source:'connection',target:'rest'},{source:'node',target:'source'}])for(const typed of [true,false])
  assert.equal(verifyJavascriptUnconnectedInput({...current,foreign_links:['rest-edge'],foreign_link_ends:[ends],
   ...(typed?{rest_connection_links:[{...rest,...ends}]}:{})},node),true);
 for(const bad of [{foreign_link_ends:[{source:'connection',target:'node'}]},{},{foreign_link_ends:[]},{foreign_link_ends:[{source:'connection'}]},
  {foreign_link_ends:[{source:'connection',target:'rest'}],rest_connection_links:[{...rest,target:'node'}]}])
  assert.throws(()=>verifyJavascriptUnconnectedInput({...current,foreign_links:['rest-edge'],...bad},node),/incoming/);
});

test('mapping close permits only the own lock transition while preserving complete graph structure',()=>{
 const before=graph(),after=structuredClone(before);after.nodes[1].locked=false;
 after.nodes.forEach(item=>item.dom_epoch='new');assert.equal(verifyJavascriptMappingGraph(before,after,node),true);
 for(const change of [v=>v.nodes[0].locked=true,v=>v.links=[],v=>v.nodes[1].position.x++,v=>v.nodes.pop(),
  v=>v.foreign_links=['foreign'],v=>v.nodes[1].ref.node_id='foreign',v=>v.complete=false,
  v=>v.variable_links=[{source:'source',target:'node',output:4,input:0,kind:'variables'}]]){
  const bad=structuredClone(after);change(bad);assert.throws(()=>verifyJavascriptMappingGraph(before,bad,node));
 }
});

function phases(){
 const mapping={verified:true,source_identity_verified:true,autosync:true,target_fields:[{index:0,name:'Amount',label:'Amount',
  type:'integer',data_kind:'Дискретный',excluded:false,source:{name:'Raw'}}]};
 return ['source','workflow','target','input_mapping','open','configure','node_finish','materialization_start',
  'materialization_execute','output_mapping','finish','execute','read'].map(phase=>({phase,receipt_id:'op:'+phase,
  status:'verified',effect_possible:true,value:phase==='node_finish'?{source_readback_verified:true,wizard_commit_verified:true,
    source_sha256:'a'.repeat(64),source_utf8_bytes:80,source_lf_lines:3}
    :phase==='output_mapping'?{native_mapping:structuredClone(mapping)}
    :phase==='input_mapping'?{native_mapping:{...mapping,target_fields:mapping.target_fields.map(({excluded,...field})=>field)}}
    :phase==='materialization_execute'||phase==='execute'?{owner_verified:true,status:'completed',execution_id:phase}: {}}));
}

test('declared executed readback requires observed columns and DefaultUsageType in diagnostic schema',()=>{
 const p=phases(),finish=p.find(phase=>phase.phase==='node_finish');
 finish.value.schema_mode='declared';finish.value.declared_columns=[{index:0,name:'Amount',label:'Amount',type:'integer',
  data_kind:'Непрерывный',usage:'Выходное',usage_type:0,default_usage_type:4,required:false}];
 const readback=javascriptCodeReadback({node,phases:p});
 const result={operation_id:'op',status:'SUCCEEDED',node,effect_possible:true,cleanup_complete:true,
  phases:p.map(({value,...phase})=>phase),execution:{status:'completed',execution_id:'execute'},
  output:{status:'not_refreshed',evidence_ref:null,ports:[]},package_saved:false,warnings:[],
  configuration:{status:'applied',readback},persisted_package_verified:false,checkpoint_kind:'local_node_checkpoint'};
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);
 assert.equal(validate(JSON.parse(JSON.stringify(result))).valid,true);
 assert.equal(readback.columns[0].default_usage_type,4);assert.equal(readback.columns[0].usage_type,0);
 for(const mutate of [r=>delete r.configuration.readback.columns,
  r=>delete r.configuration.readback.columns[0].default_usage_type,
  r=>r.configuration.readback.schema_mode='code',r=>r.configuration.readback.columns[0].source_text='private']){
  const bad=structuredClone(result);mutate(bad);assert.equal(validate(bad).valid,false);
 }
 delete finish.value.declared_columns;
 assert.throws(()=>javascriptCodeReadback({node,phases:p}),/readback incomplete/);
});

test('executed Code readback survives full/user-v1 schemas and retains mapping without raw source',()=>{
 const p=phases(),readback=javascriptCodeReadback({node,phases:p});
 assert.equal(readback.execution_effects.explicit_execute_requested,true);
 assert.equal(readback.execution_effects.internal_execution_started,null);
 assert.equal(readback.output_mapping.fields[0].source_name,'Raw');
 assert.equal(Object.hasOwn(readback.input_mapping.fields[0],'excluded'),false);
 const result={operation_id:'op',status:'SUCCEEDED',node,effect_possible:true,cleanup_complete:true,
  phases:p.map(({value,...phase})=>phase),execution:{status:'completed',execution_id:'execute'},
  output:{status:'not_refreshed',evidence_ref:null,ports:[]},package_saved:false,warnings:[],
  configuration:{status:'applied',readback},persisted_package_verified:false,checkpoint_kind:'local_node_checkpoint'};
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);
 assert.equal(validate(result).valid,true,JSON.stringify(validate(result)));
 assert.equal(validate(JSON.parse(JSON.stringify(result))).valid,true);
 assert.deepEqual(compactNodeResult({operation_id:'op',state:'settled',outcome:{status:'SUCCEEDED',output:result}}).configuration,
  result.configuration);
 for(const change of [r=>r.configuration.readback.execution_effects.explicit_execute_requested=false,
  r=>delete r.configuration.readback.output_mapping,r=>delete r.configuration.readback.output_mapping.fields[0].excluded,
  r=>r.configuration.readback.input_mapping.fields[0].excluded=false,r=>r.configuration.readback.source.raw_text='private',
  r=>r.configuration.readback.receipt_ids=['op:source'],r=>r.pending_phase='retry']){
  const bad=structuredClone(result);change(bad);assert.equal(validate(bad).valid,false);
 }
 for(const change of [v=>v.find(p=>p.phase==='execute').value.execution_id='materialization_execute',
  v=>v.find(p=>p.phase==='execute').value.owner_verified=false,
  v=>v.find(p=>p.phase==='output_mapping').value.native_mapping.source_identity_verified=false]){
  const bad=phases();change(bad);assert.throws(()=>javascriptCodeReadback({node,phases:bad}));
 }
});

test('Code lifecycle has full UI materialization capability in the product catalog',()=>{
 const config={targetOrigin:'http://logi-test-plan.bg.local',targetBuild:'7.4.2',redactor:createRedactor()};
 const support=createJavascriptCodeNodeSupport(config),handler=support.nodeApplyHandlers.get('programming.javascript');
 assert.equal(handler.materialize_output,true);assert.equal(handler.fullUiOutput,true);
 assert.equal(createCandidateNodeSupport(config).nodeApplyHandlers.get('programming.javascript').revision,handler.revision);
});


for(const mode of ['code','declared'])test('general configuration-only Done and existing Close admit preserved scope '+mode,()=>{
 const parameters={source_text:request.parameters.source_text,schema_mode:mode,
  ...(mode==='declared'?{columns:[{name:'Amount',label:'Amount',type:'integer',data_kind:'Непрерывный',usage:'Выходное'}]}:{})};
 const done={...structuredClone(request),parameters,finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false}};
 assert.equal(validateJavascriptCodeRequest(parameters,'script',done),parameters);
 const close={...done,target:{kind:'existing',type:'programming.javascript',ref:node},inputs:[],
  parameters:{source_text:'// draft',expected_source_sha256:'a'.repeat(64),schema_mode:mode},finish:'close'};
 assert.equal(validateJavascriptCodeRequest(close.parameters,'script',close),close.parameters);
 for(const mutate of [r=>r.inputs=request.inputs,r=>r.parameters.columns=parameters.columns??[],
  r=>r.mappings=[{direction:'input',port:0,autosync:true}],r=>r.parameters.source_text='import fs from "fs";',
  r=>r.target={kind:'new',type:'programming.javascript',position:{x:256,y:256}},r=>r.read.ports=[0]]){
  const bad=structuredClone(close);mutate(bad);assert.throws(()=>validateJavascriptCodeRequest(bad.parameters,'script',bad));
 }
});

for(const mode of ['code','declared'])test('configuration-only readback survives actual result/user-v1 schemas without executed output '+mode,()=>{
 const p=phases().filter(p=>['source','workflow','target','input_mapping','open','configure','node_finish','finish'].includes(p.phase));
 const column={index:0,name:'Amount',label:'Amount',type:'integer',data_kind:'Непрерывный',usage:'Выходное',usage_type:0,default_usage_type:4,required:false};
 const value={mode:'done',schema_mode:mode,source_sha256:'a'.repeat(64),source_utf8_bytes:80,source_lf_lines:3,
  settings_sha256:'b'.repeat(64),settings_preserved:true,source_readback_verified:true,wizard_commit_verified:true,
  graph_owner_verified:true,owned_done_settled:true,settings_applied:true,execution_id:null,execution_started:null,
  explicit_execute_requested:false,...(mode==='declared'?{declared_columns:[column]}:{})};
 for(const phase of p.filter(p=>['node_finish','finish'].includes(p.phase)))phase.value=structuredClone(value);
 const readback=javascriptCodeReadback({node,phases:p});assert.equal(readback.execution_effects.explicit_execute_requested,false);
 assert.equal(Object.hasOwn(readback,'output_mapping'),false);
 const result={operation_id:'op',status:'SUCCEEDED',node,effect_possible:true,cleanup_complete:true,
  phases:p.map(({value,...phase})=>phase),execution:{status:'not_requested',execution_id:null},
  output:{status:'not_refreshed',evidence_ref:null,ports:[]},package_saved:false,warnings:[],
  configuration:{status:'applied',readback},persisted_package_verified:false,checkpoint_kind:'local_node_checkpoint'};
 const validate=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema);
 assert.equal(validate(JSON.parse(JSON.stringify(result))).valid,true,JSON.stringify(validate(result)));
 assert.deepEqual(compactNodeResult({operation_id:'op',state:'settled',outcome:{status:'SUCCEEDED',output:result}}).configuration,result.configuration);
 for(const mutate of [v=>v.mode='execute',v=>v.source_sha256='c'.repeat(64),v=>v.source_utf8_bytes++,v=>v.source_lf_lines++,
  v=>v.settings_sha256='c'.repeat(64),v=>v.execution_id='made-up',v=>v.execution_started=false,
  v=>v.explicit_execute_requested=true,v=>v.graph_owner_verified=false,v=>v.owned_done_settled=false,
  v=>v.settings_preserved=false,v=>v.declared_columns=[]]){
  const bad=structuredClone(p);mutate(bad.find(p=>p.phase==='finish').value);
  assert.throws(()=>javascriptCodeReadback({node,phases:bad}),/readback incomplete/);
 }
 for(const phase of ['materialization_start','materialization_execute','output_mapping','read'])
  assert.throws(()=>javascriptCodeReadback({node,phases:[...p,{phase,value:{}}]}),/readback incomplete/);
 const forged=structuredClone(result);forged.configuration.readback.output_mapping={port:0,fields:[]};
 assert.equal(validate(forged).valid,false);
});

test('declared script failure closes the original apply after exactly one execution',()=>{
 const r=spawnSync(process.execPath,['--experimental-test-module-mocks',fileURLToPath(new URL('./support/javascript-materialization-release.mjs',import.meta.url)),'declared-execution-error'],{encoding:'utf8',timeout:10000});
 assert.equal(r.status,0,r.stdout+'\n'+r.stderr);
});

// D5 (verify-run s3a03; lab-3 JS→JS chain): the unchanged existing JavaScript of a reopened package refused Execute
// with "JavaScript materialized mapping unavailable": its source has not run, so the autosynced input is empty.
test('D5 an unchanged existing JavaScript accepts the empty autosynced input of an unexecuted source',()=>{
 const empty={source_fields:[],target_fields:[],autosync:true},field={name:'region'};
 const unchanged={target:{kind:'existing'},inputs:[],parameters:{}};
 const ok=(mapping,options)=>javascriptMaterializedMapping(mapping,{direction:'input',unconnected:false,request:unchanged,...options});
 assert.equal(ok(empty),true);
 assert.equal(ok({...empty,source_fields:[field],target_fields:[field]}),true);
 for(const [name,mapping,options] of [
  ['new node',empty,{request:{...unchanged,target:{kind:'new'}}}],
  ['changed code',empty,{request:{...unchanged,parameters:{source_text:'x'}}}],
  ['relinked input',empty,{request:{...unchanged,inputs:[{input:0}]}}],
  ['manual mapping',{...empty,autosync:false},{}],
  ['output port',empty,{direction:'output'}],
  ['half-materialized source',{...empty,source_fields:[field]},{}],
  ['half-materialized target',{...empty,target_fields:[field]},{}],
 ])assert.equal(ok(mapping,options),false,name);
});

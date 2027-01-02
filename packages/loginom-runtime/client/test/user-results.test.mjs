import test from 'node:test';
import assert from 'node:assert/strict';
import { compactNodeResult, compactActionResult, compactKnowledgeBundle, userResultSchema } from '../lib/user-results.mjs';
import { nodeResultReply } from '../lib/node-result-reply.mjs';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv';
const validate = new AjvJsonSchemaValidator().getValidator(userResultSchema);

test('compact variable snapshots retain complete exact values and source identity without UI traces',()=>{
 const port={port:4,kind:'variables',port_guid:'user-port',fresh:true,source:'snapshot',native_source:'VariablesEditValuesWizard',read_id:'snapshot-1',execution_id:null,
  complete:true,count:4,package_modified:false,completeness:{loaded:true,count:4,store_count:4,unique_ids:4},internal:'UI trace',
  variables:[['integer',null],['integer','0'],['boolean',false],['string','']].map(([type,value],id)=>({id,index:id,name:'v'+id,label:'v'+id,type,
   cell:{type,is_null:value===null,value,precision:'exact'},internal:'UI trace'}))};
 const raw={operation_id:'snapshot',outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{execution:{status:'not_requested',execution_id:null},output:{ports:[],variable_ports:[port]}}}};
 const before=structuredClone(raw),result=compactNodeResult(raw);
 assert.equal(validate(result).valid,true);assert.equal(result.output.variable_ports[0].count,4);
 assert.deepEqual(result.output.variable_ports[0].variables.map(v=>v.cell.value),[null,'0',false,'']);
 assert.equal(result.output.variable_ports[0].source,'snapshot');assert.equal(result.output.variable_ports[0].execution_id,null);
 assert.equal(result.output.variable_ports[0].read_id,'snapshot-1');assert.ok(!JSON.stringify(result).includes('UI trace'));
 assert.deepEqual(raw,before);
});

test('compact dirty port 4 snapshot retains the exact Variant subtype',()=>{
 const cell={type:'variant',cell_type:'integer',is_null:false,value:'9007199254740993',decimal:'9007199254740993',
  precision:'exact_native',representation:'decimal_integer',native:{tag:20,encoding:'signed-int64-le',bits:64,bytes_le:'0100000000002000'}};
 const port={port:4,kind:'variables',port_guid:'user-port',fresh:true,source:'snapshot',native_source:'VariablesEditValuesWizard',
  read_id:'snapshot-1',execution_id:null,complete:true,count:1,package_modified:true,
  completeness:{loaded:true,count:1,store_count:1,unique_ids:1},variables:[{id:7,index:0,name:'Big',label:'Big',type:'variant',cell}]};
 const result=compactNodeResult({operation_id:'snapshot',outcome:{status:'SUCCEEDED',cleanup_complete:true,output:{output:{variable_ports:[port]}}}});
 assert.deepEqual(result.output.variable_ports,[port]);
 assert.equal(validate(result).valid,true);
});

for(const [source,native_source,port,execution_id,value,truncated] of [
 ['execution','VariablesForm',0,'run-1','abCD012?'.repeat(1000),false],
 ['snapshot','VariablesEditValuesWizard',4,null,'abCD012?'.repeat(1000),false],
 ['snapshot','VariablesEditValuesWizard',4,null,'"'.repeat(8000),true],
])test(`dock_node_read delivers an 8,000-character Variant string from ${native_source} (truncated=${truncated})`,()=>{
 const utf8_hex=Buffer.from(value,'utf8').toString('hex');
 const cell={type:'variant',cell_type:'string',is_null:false,value,precision:'exact_native',representation:'native_string',
  native:{tag:8,encoding:'utf8',utf8_hex}};
 const variablePort={port,kind:'variables',port_guid:'variable-port',fresh:true,source,native_source,read_id:'read-1',execution_id,
  complete:true,count:1,completeness:{loaded:true,count:1,store_count:1,unique_ids:1},
  variables:[{id:7,index:0,name:'LongText',label:'LongText',type:'variant',cell}]};
 const raw={operation_id:'read-1',state:'settled',outcome:{status:'SUCCEEDED',cleanup_complete:true,
  output:{output:{status:'complete',ports:[],variable_ports:[variablePort]}}}};
 const reply=nodeResultReply(raw,{userProfile:true,tool:'dock_node_read'});
 const delivered=JSON.parse(reply.content[0].text);
 assert.equal(delivered.result_delivery,undefined,delivered.error?.code);
 assert.equal(validate(delivered).valid,true);
 assert.deepEqual(reply.structuredContent,delivered);
 const publicCell=delivered.output.variable_ports[0].variables[0].cell;
 if(truncated)assert.deepEqual(publicCell,{type:'variant',cell_type:'string',is_null:false,native:{tag:8,encoding:'utf8'},
  subtype:'string',length:8000,truncated:true});
 else assert.deepEqual(publicCell,{...cell,native:{tag:8,encoding:'utf8'}});
 assert.equal(variablePort.variables[0].cell.value,value);
 assert.equal(cell.native.utf8_hex,utf8_hex);
 assert.ok(Buffer.byteLength(JSON.stringify(reply),'utf8')<20_000);
});

test('input Done readiness failure explains the retained checkpoint and recovery route',()=>{
 for(const phase of ['target','input_mapping']) {
  const raw={operation_id:'combine-first',state:'settled',outcome:{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,
   error:{code:'NODE_APPLY_STOPPED',message:'Node procedure readiness timeout: calculator done available; no mutation was authorized'},
   output:{pending_phase:phase,node:null,package_saved:false,output:{status:'not_refreshed',ports:[]}}}};
  const before=structuredClone(raw),reply=compactNodeResult(raw);
  assert.equal(validate(reply).valid,true);
  assert.equal(reply.next_step.tool,'dock_operation_inspect');
  assert.equal(reply.next_step.arguments.operation_id,'combine-first');
  assert.match(reply.next_step.instruction,/input mapping.*Done/);
  assert.match(reply.next_step.instruction,/earlier.*effects/);
  assert.match(reply.next_step.instruction,/abandon_operation.*dock_browser_recovery/);
  assert.deepEqual(raw,before);
 }
});

test('zero interpretation warning counts only explicit numeric zeros in returned cells',()=>{
 const sample=[[{type:'integer',value:'0',is_null:false},{type:'real',value:0,is_null:false},
  {type:'string',value:'0',is_null:false},{type:'real',value:0,is_null:true},
  {type:'real',value:0},{type:'real',value:1,is_null:false},
  {type:'real',decimal:'-0.00E+02',is_null:false},
  {type:'real',decimal:'1e-400',is_null:false},
  {type:'real',value:1,decimal:'0',is_null:false}]];
 const raw={operation_id:'read',outcome:{status:'SUCCEEDED',output:{output:{ports:[{
  port:0,row_count:100,schema:[],sample,sample_complete:false,
 }]}}}};
 const r=compactNodeResult(raw);
 assert.ok(r.limitations.some(s=>s.includes('3 returned numeric cells')&&s.includes('separate source metadata')));
 assert.deepEqual(r.output.ports[0].sample,sample);
 raw.outcome.output.output.ports[0].sample=[sample[0].filter((_,i)=>![0,1,6].includes(i))];
 assert.ok(!compactNodeResult(raw).limitations.some(s=>s.includes('explicit zero')));
});

test('partial previews explicitly limit report claims without changing analytical data',()=>{
 const raw={operation_id:'group',outcome:{status:'SUCCEEDED',output:{warnings:['existing warning'],output:{ports:[{
  port:0,row_count:23,schema:[],sample:Array.from({length:10},()=>[]),sample_complete:false,
 }]}}}};
 const result=compactNodeResult(raw);
 assert.equal(validate(result).valid,true);
 assert.ok(result.limitations.some(x=>x.includes('10 of 23')&&x.includes('unseen')));
 assert.ok(result.limitations.includes('existing warning'));
 assert.deepEqual(raw.outcome.output.warnings,['existing warning']);
 assert.deepEqual(result.output.ports[0].sample,raw.outcome.output.output.ports[0].sample);
 raw.outcome.output.output.ports[0].row_count=10;
 raw.outcome.output.output.ports[0].sample_complete=true;
 assert.deepEqual(compactNodeResult(raw).limitations,['existing warning']);
});

test('compact node result keeps references, precision and errors without configuration traces', () => {
  const raw = { operation_id: 'job', attempt: 1, state: 'settled', progress: null, error: null,
    outcome: { status: 'SUCCEEDED', cleanup_complete: true, effect_possible: true, trace: [{ large: 'trace' }],
      output: { node: { document_id: 'doc', workflow_id: 'wf', node_id: 'node' }, package_saved: false,
        configuration: { readback: { node: { document_id: 'doc', workflow_id: 'wf', node_id: 'node' }, receipt_ids: ['job:configure'], source: { source_path: '/test/data.csv' }, values_are: 'observed_ui_values' } }, output: { status: 'partial', evidence_ref: 'receipt', ports: [
          { port: 0, port_guid: 'port', fresh: true, row_count: 12, schema: [{ index: 0, name: 'amount', label: 'Amount', type: 'real', header_tid: 'internal' }],
            sample: [[{ display_text: '1.2', precision: 'unverified' }]], sample_rows: 1, sample_complete: false,
            precision: { numbers_verified: false, limitations: ['numeric_display_precision'] } },
        ] } } } };
  const before = JSON.stringify(raw), result = compactNodeResult(raw);
  assert.equal(validate(result).valid, true);
  assert.equal(JSON.stringify(raw), before);
  assert.equal(result.node.node_id, 'node');assert.equal(result.package_saved, false);
  assert.equal(result.output.ports[0].precision.numbers_verified, false);
  assert.equal(result.output.ports[0].row_count, 12);
  assert.deepEqual(result.configuration, raw.outcome.output.configuration);
  assert.ok(!JSON.stringify(result).includes('internal'));
  const port = raw.outcome.output.output.ports[0];
  port.sample = Array.from({length:6},(_,i)=>[{value:String(i),precision:'exact_integer',is_null:false}]);
  port.sample_complete = true;
  const complete = compactNodeResult(raw).output.ports[0];
  assert.equal(complete.sample.length,6); assert.equal(complete.sample_complete,true);
  raw.outcome.status = 'AMBIGUOUS';raw.outcome.error = { code: 'UNCERTAIN', message: 'inspect same ID' };
  assert.equal(compactNodeResult(raw).error.code, 'UNCERTAIN');
});
test('compact JavaScript Done result retains the typed readback and unknown internal effect',()=>{
 const readback={kind:'javascript',scope:'observed_after_verified_finish',node:{document_id:'d',workflow_id:'w',node_id:'n'},
  receipt_ids:['source','target','input_mapping','open','configure','output_mapping','finish'],
  values_are:'independent_owned_source_readback',schema_mode:'code',
  source:{sha256:'a'.repeat(64),utf8_bytes:420,lf_lines:9},settings_preserved:true,wizard_commit_verified:true,
  execution_effects:{explicit_execute_requested:false,internal_execution_started:null},package_persistence_verified:false};
 const raw={operation_id:'js',state:'settled',outcome:{status:'SUCCEEDED',action_key:'node.apply',
  effect_possible:true,cleanup_complete:true,output:{node:readback.node,configuration:{status:'applied',readback},
   execution:{status:'not_requested',execution_id:null},output:{status:'not_refreshed',evidence_ref:null,ports:[]},package_saved:false}}};
 const compact=compactNodeResult(raw);
 assert.equal(validate(compact).valid,true);assert.deepEqual(compact.configuration.readback,readback);
 assert.equal(compact.output.status,'not_refreshed');assert.equal(compact.execution.status,'not_requested');
 assert.ok(!JSON.stringify(compact).includes('source_text'));
});
test('all-null sample warning is bounded and never treats missing values or unseen rows as NULL',()=>{
 const port={port:0,row_count:72,schema:[{name:'converted',type:'integer'},{name:'present',type:'integer'},{name:'unknown',type:'integer'}],
  sample:[[{is_null:true},{is_null:false,value:'1'},{}],[{is_null:true},{is_null:true},{}]],sample_complete:false};
 const raw={operation_id:'calc',outcome:{status:'SUCCEEDED',output:{output:{ports:[port]}}}};
 let r=compactNodeResult(raw);assert.equal(validate(r).valid,true);const warning=r.limitations.find(s=>s.includes('every returned cell'));
 assert.match(warning,/converted/);assert.match(warning,/only the 2 returned rows/);assert.ok(!warning.includes('present')&&!warning.includes('unknown'));
 assert.deepEqual(r.output.ports[0].sample,port.sample);
 port.sample=[];r=compactNodeResult(raw);assert.ok(!r.limitations.some(s=>s.includes('every returned cell')));
});
test('compact actions retain navigation and issued UI controls needed for recovery', () => {
  const raw = { operation_id: 'save', status: 'SUCCEEDED', output: { workflow_ref: { workflow_id: 'new' },
    observation_id: 'obs', ui: { elements: [{ ref: 'visible', allowed_actions: ['click'] }] } }, trace: ['internal'] };
  const result = compactActionResult(raw);
  assert.deepEqual(result.output, raw.output);assert.equal(result.trace, undefined);assert.equal(raw.trace.length, 1);
});

test('compact Save retains optional arrangement warnings after dropping its internal trace', () => {
  for (const status of ['attempted','skipped']) {
    const arrangement = { event: 'package_arrangement', at_ms: 100, status,
      reason: status === 'attempted' ? 'result_unconfirmed' : 'button_unavailable', warning: true };
    const raw = { operation_id: 'save', status: 'SUCCEEDED', action_key: 'package.save_checkpoint',
      output: { package_ref: { path: '/own/result.lgp' } }, trace: [arrangement] };
    const result = compactActionResult(raw);
    assert.deepEqual(result.output.arrangement, { status, reason: arrangement.reason, warning: arrangement.warning });
    assert.equal(result.trace, undefined);
    assert.equal(validate(result).valid, true);
  }
});
test('initial knowledge bundle omits per-type schemas, cache hashes and repeated handler identities', () => {
  const schema = { type: 'object', required: ['keys'] };
  const sorting = { type: 'transform.sorting', modes: ['keys'], semantics: 'Sort rows.' };
  const unavailable = { type: 'fixture.unavailable', modes: ['existing'], semantics: 'Fixture.',
    candidate_node_apply_available: false, limitations: ['Requires a handler.'], knowledge_sha256: 'fixture-hash', validated_for: '7.4.2' };
  const result = compactKnowledgeBundle({ session_manifest: { digest: 'pin' }, actions: [{ action_key: 'save', input_schema: schema, revision: '2' }],
    node_types: [{ ...sorting, contract_revision: '1.0.0', parameter_schema: schema, cache_key: 'cache', source: 'internal references',
      candidate_node_apply_available: true, candidate_apply_tool: 'dock_node_apply', configuration_handler: 'sorting-v1' }, unavailable] });
  const { node_type_defaults: defaults, node_type_columns: columns, node_types: rows, session_manifest: manifest } =
    JSON.parse(JSON.stringify(result));
  assert.equal(manifest.digest, 'pin');
  assert.deepEqual(defaults, { candidate_node_apply_available: true });
  assert.deepEqual(columns, ['type', 'modes', 'semantics']);
  const { type, modes, semantics, ...details } = unavailable;
  assert.deepEqual(rows, [[sorting.type, sorting.modes, sorting.semantics], [type, modes, semantics, details]]);
  const restored = rows.map(row => ({ ...defaults, ...Object.fromEntries(columns.map((key, index) => [key, row[index]])), ...row[3] }));
  assert.equal(restored[0].parameter_schema, undefined);
  assert.equal(restored[0].cache_key, undefined);assert.equal(restored[0].source, undefined);
  // Identical in every type or handler-internal; dock_action_describe keeps them per type.
  for (const key of ['contract_revision', 'candidate_apply_tool', 'configuration_handler']) assert.equal(restored[0][key], undefined, key);
  assert.deepEqual(restored, [{ ...sorting, candidate_node_apply_available: true }, unavailable]);
});

test('user-v1 retains exact scalar representation and an explicitly unverified variant without type guessing',()=>{
 const sample=[[{type:'integer',value:'9223372036854775807',representation:'decimal_integer',precision:'exact_integer',is_null:false},{type:'real',value:1,decimal:'1E+00',representation:'binary64',precision:'17_significant_digits',is_null:false},{type:'variant',display_text:'1',representation:'formatted_display',precision:'unverified',is_null:false}]];
 const r=compactNodeResult({operation_id:'x',outcome:{status:'SUCCEEDED',output:{output:{ports:[{sample,schema:[]}]}}}});assert.deepEqual(r.output.ports[0].sample,sample);assert.equal(validate(r).valid,true);
});

test('export result retains byte evidence but excludes host paths and private binding',()=>{
 const file={artifact_id:'file',destination:'/test-2/file.csv',bytes:12,sha256:'a'.repeat(64),execution_id:'run',verification_id:'download',freshness_basis:'native_absence_check_and_completed_execution',path:'/private/host/file.csv',session_id:'private-session'};
 const r=compactNodeResult({operation_id:'export',state:'settled',outcome:{status:'SUCCEEDED',output:{output:{status:'complete',ports:[],file_artifacts:[file]}}}});
 assert.equal(r.output.file_artifacts[0].sha256,file.sha256);assert.equal(r.output.file_artifacts[0].destination,file.destination);
 assert.equal(r.output.file_artifacts[0].path,undefined);assert.equal(r.output.file_artifacts[0].session_id,undefined);assert.equal(validate(r).valid,true);
});

test('installed import discovery supplies its complete parameter vocabulary on the selected-type route', async () => {
  const { createCandidateNodeSupport } = await import('../lib/node-support.mjs');
  const { describeNodeTypes } = await import('../lib/node-contracts.mjs');
  const { nodeApplyInputSchema } = await import('../lib/node-api.mjs');
  const support = createCandidateNodeSupport({ targetOrigin: 'http://example.test', targetBuild: '7.4.2' });
  const cards = [...support.nodeApplyHandlers.keys()].flatMap(type=>describeNodeTypes([type], { runtime: 'pin' }, new Map(), support.nodeApplyHandlers, '7.4.2'));
  // The initial prepare bundle only lists installed types; the schema of a
  // selected type comes from dock_action_describe({node_types:[type]}).
  const knowledge = JSON.parse(JSON.stringify(compactKnowledgeBundle({ session_manifest: { runtime: 'pin' }, actions: [], node_types: cards })));
  const retainedKeys = ['type', 'candidate_node_apply_available', 'modes', 'semantics', 'limitations', 'knowledge_sha256', 'validated_for'];
  const expected = cards.map(card => Object.fromEntries(retainedKeys.filter(key => card[key] !== undefined).map(key => [key, card[key]])));
  const restored = knowledge.node_types.map(row => Array.isArray(row)
    ? { ...knowledge.node_type_defaults, ...Object.fromEntries(knowledge.node_type_columns.map((key, index) => [key, row[index]])), ...row[3] }
    : row);
  assert.deepEqual(restored, expected);
  assert.deepEqual(knowledge.node_types.find(row => row.type === 'programming.javascript'),
    expected.find(card => card.type === 'programming.javascript'));
  for (const card of restored) { assert.equal(card.candidate_node_apply_available, true, card.type); assert.equal(card.parameter_schema, undefined, card.type); }
  for (const card of cards) assert.ok(card.parameter_schema, card.type);
  const schema = cards.find(card => card.type === 'imports.text').parameter_schema;
  assert.deepEqual(schema.required, ['settings']);
  assert.match(schema.properties.source.description, /Required except unchanged Execute/);
  assert.match(schema.properties.source.description, /Unchanged existing Execute may omit source/);
  for (const key of ['source', 'settings']) {
    const { description, ...shape } = schema.properties[key];
    assert.deepEqual(shape, nodeApplyInputSchema.properties.parameters.properties[key]);
  }
  assert.deepEqual(Object.keys(schema.properties.settings.properties), ['source', 'format', 'columns', 'analysis', 'node_title']);
  assert.deepEqual(schema.properties.settings.properties.node_title.properties.mode.enum, ['automatic', 'custom']);
  schema.properties.settings.properties.columns.maxItems = 0;
  const fresh = describeNodeTypes(['imports.text'], {}, new Map(), support.nodeApplyHandlers)[0];
  assert.equal(fresh.parameter_schema.properties.settings.properties.columns.maxItems, 1000);
  assert.equal(nodeApplyInputSchema.properties.parameters.properties.settings.properties.columns.maxItems, 1000);
});

test('verified calculator rejection exposes its concrete corrected-request continuation',()=>{
 const next={tool:'dock_node_apply',original_operation_id:'bad',instruction:'Retain the existing node; correct the request with a new ID.'};
 const r=compactNodeResult({operation_id:'bad',state:'settled',outcome:{status:'FAILED',effect_possible:true,cleanup_complete:true,
  output:{node:{document_id:'d',workflow_id:'w',node_id:'n'},next_step:next,output:{status:'not_refreshed',ports:[]}}}});
 assert.deepEqual(r.next_step,next);assert.equal(validate(r).valid,true);
});

test('compact ordinary output preserves source freshness and typed values without workflow evidence',()=>{
 const port={port:0,port_guid:'p',fresh:true,execution_id:'e',freshness_basis:'completed_execution_port_source',
  read_limit:'preview_cell_or_byte_budget',schema:[],row_count:1,sample_rows:1,sample_complete:true,sample:[[{type:'real',value:-0,decimal:'-0',precision:'17_significant_digits',representation:'binary64',is_null:false},
  {type:'integer',value:'9223372036854775807',precision:'exact_integer',is_null:false},
  {type:'string',value:'  \r\n😀',precision:'source_text',representation:'data_source_string',is_null:false}]]};
 const original={operation_id:'read',outcome:{status:'SUCCEEDED',output:{output:{ports:[port]}}}},before=structuredClone(original);
 const compact=compactNodeResult(original);
 assert.equal(compact.output.ports[0].freshness_basis,'completed_execution_port_source');
 assert.equal(compact.output.ports[0].read_limit,'preview_cell_or_byte_budget');
 assert.equal(Object.hasOwn(compact.output,'workflow_returned'),false);
 assert.deepEqual(compact.output.ports[0].sample,port.sample);assert.deepEqual(original,before);
});

test('compact large-file status preserves bytes, percent, elapsed time and ready identity',()=>{
 const progress={operation_id:'large',upload_operation_id:'large:upload',state:'running',phase:'upload',status:'uploading',
  bytes:2**32,total_bytes:2**32+1048576,percent:99.975,elapsed_ms:20000,deadline_at:999999,poll_after_ms:5000,outcome:null,error:null};
 const running=compactNodeResult(progress);assert.equal(running.upload_status,'uploading');assert.equal(running.progress.bytes,2**32);
 assert.equal(running.progress.poll_after_ms,5000);assert.equal(validate(running).valid,true);
 const ready=compactNodeResult({...progress,state:'settled',status:'ready',outcome:{status:'SUCCEEDED',destination:'/user/file.csv',
  upload_operation_id:'large:upload',bytes:progress.total_bytes,source_sha256:'a'.repeat(64),bytes_source:'native_file_store',cleanup_complete:true,upload_completion_verified:true}});
 assert.equal(ready.upload_status,'ready');assert.equal(ready.output.destination,'/user/file.csv');assert.equal(ready.output.bytes_source,'native_file_store');assert.equal(validate(ready).valid,true);
});

// LAB-2008: the import source needs the upload ID, not the delivery request ID
// (bh-a10 lab2006-1 model.stdout:22,68; lab2006-2 model.stdout:39).
test('a verified delivery receipt names the exact upload ID for the node source',()=>{
 const settled={operation_id:'deliver-sales',state:'settled',phase:'completed',upload_operation_id:'deliver-sales:upload',error:null,
  outcome:{status:'SUCCEEDED',upload_operation_id:'deliver-sales:upload',destination:'/user/sales.csv',bytes:761,sha256:'a'.repeat(64),
   verification_id:'deliver-sales:verify',cleanup_complete:true,upload_completion_verified:true}};
 const before=JSON.stringify(settled),receipt=compactNodeResult(settled);
 assert.equal(receipt.output.upload_operation_id,'deliver-sales:upload');
 assert.match(receipt.next_step.instruction,/use upload_operation_id "deliver-sales:upload"/);
 assert.match(receipt.next_step.instruction,/not the delivery operation_id "deliver-sales"/);
 assert.equal(receipt.next_step.tool,undefined);assert.equal(validate(receipt).valid,true);
 assert.equal(JSON.stringify(settled),before);
 for(const unverified of [{...settled,state:'running',outcome:null},
  {...settled,outcome:{...settled.outcome,status:'FAILED',upload_completion_verified:false}},
  {...settled,outcome:{...settled.outcome,upload_completion_verified:false}}])
  assert.doesNotMatch(JSON.stringify(compactNodeResult(unverified).next_step??null),/deliver-sales:upload/);
});

test('nodeResultReply preserves public branch_activity for dock_node_apply and dock_node_wait without leaking internals',()=>{
 const schema=[{index:0,name:'OrderID',label:'OrderID',type:'integer'},{index:1,name:'Region',label:'Region',type:'string'},
  {index:2,name:'Amount',label:'Amount',type:'real'},{index:3,name:'Paid',label:'Paid',type:'boolean'},{index:4,name:'Note',label:'Note',type:'string'}];
 const sample=[
  [{type:'integer',value:'101',precision:'exact_integer',is_null:false},{type:'string',value:'North',precision:'source_text',is_null:false},{type:'real',value:12.5,decimal:'12.5',precision:'17_significant_digits',is_null:false},{type:'boolean',value:true,precision:'exact_boolean',is_null:false},{type:'string',value:'first',precision:'source_text',is_null:false}],
  [{type:'integer',value:'102',precision:'exact_integer',is_null:false},{type:'string',value:'South',precision:'source_text',is_null:false},{type:'real',value:null,precision:'exact_null',is_null:true},{type:'boolean',value:false,precision:'exact_boolean',is_null:false},{type:'string',value:'',precision:'source_text',is_null:false}],
  [{type:'integer',value:'103',precision:'exact_integer',is_null:false},{type:'string',value:'North',precision:'source_text',is_null:false},{type:'real',value:-3.25,decimal:'-3.25',precision:'17_significant_digits',is_null:false},{type:'boolean',value:null,precision:'exact_null',is_null:true},{type:'string',value:null,precision:'exact_null',is_null:true}],
  [{type:'integer',value:'104',precision:'exact_integer',is_null:false},{type:'string',value:null,precision:'exact_null',is_null:true},{type:'real',value:0,decimal:'0',precision:'17_significant_digits',is_null:false},{type:'boolean',value:true,precision:'exact_boolean',is_null:false},{type:'string',value:'last',precision:'source_text',is_null:false}],
 ];
 for(const [port,execId,active] of [[0,'e1',[true,false]],[1,'e2',[false,true]]]){
  const expectedActivity=[{port:0,label:'Detailed - Порт1',executed:active[0]},{port:1,label:'Иначе - Порт1',executed:active[1]}];
  const raw={operation_id:'cond-'+execId,attempt:1,state:'settled',progress:null,error:null,
   outcome:{status:'SUCCEEDED',action_key:'node.apply',effect_possible:true,cleanup_complete:true,
    output:{node:{document_id:'d',workflow_id:'w',node_id:'c'},execution:{status:'completed',execution_id:execId},
     output:{status:'complete',evidence_ref:'cond-'+execId+':read',execution_id:execId,
      branch_activity:expectedActivity.map(b=>({...b,port_guid:'secret-guid-'+b.port,table_state:b.executed?'active':'partial_warning',native_status:b.executed?1:2})),
      ports:[{port,port_guid:'port-guid-'+port,fresh:true,execution_id:execId,freshness_basis:'completed_execution_port_source',
       schema,row_count:4,sample,sample_rows:4,sample_complete:true,precision:{numbers_verified:true,limitations:[]}}]}}}};
  for(const tool of ['dock_node_apply','dock_node_wait']){
   const reply=nodeResultReply(raw,{userProfile:true,tool});
   const textBody=JSON.parse(reply.content[0].text);
   assert.equal(validate(textBody).valid,true,tool+' text schema: '+JSON.stringify(validate(textBody).error));
   assert.equal(validate(reply.structuredContent).valid,true,tool+' structured schema');
   assert.equal(textBody.output.execution_id,execId);
   assert.equal(reply.structuredContent.output.execution_id,execId);
   assert.deepEqual(textBody.output.branch_activity,expectedActivity,tool+' content branch_activity');
   assert.deepEqual(reply.structuredContent.output.branch_activity,expectedActivity,tool+' structured branch_activity');
   if(tool==='dock_node_wait'){
    assert.equal(textBody.output.ports.length,1);
    assert.equal(Object.hasOwn(reply.structuredContent.output,'ports'),false);
   }
  }
 }
 // Non-condition results do not gain branch_activity.
 const ordinary=compactNodeResult({operation_id:'ord',outcome:{status:'SUCCEEDED',output:{output:{status:'complete',evidence_ref:'r',ports:[]}}}});
 assert.equal(Object.hasOwn(ordinary.output,'branch_activity'),false);
});

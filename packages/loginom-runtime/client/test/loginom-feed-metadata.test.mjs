import assert from 'node:assert/strict';
import {win32} from 'node:path';
import test from 'node:test';
import {createNodeOperationRunner} from '../lib/node-operation-runner.mjs';
import {nodeResultReply} from '../lib/node-result-reply.mjs';
import {loginomFeedMetadata,loginomSaveMetadata,createSaveTextMask,withSavedPackageGraph} from '../lib/user-results.mjs';
import {savedGraphMessage} from '../lib/saved-package-graph.mjs';
import {withLoginomMetadata} from '../lib/loginom-feed-metadata.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {nativeErrorKnownValue, nativeErrorPlainTexts, nativeErrorRedactionCases, nativeErrorRedactionClasses,
  nativeErrorRedactionFailures} from './support/native-error-redaction-cases.mjs';
import {buildNodeReadRequest} from '../lib/node-read-contract.mjs';

const node = {document_id:'document', workflow_id:'workflow', node_id:'node-guid'};
const facts = {kind:'execute', node:{ref:node, label:'Фильтр', type:'transform.filter_data'}};
const column = {index:0, name:'Value', label:'Значение', type:'string'};
const cell = value => ({type:'string', is_null:false, value});
const port = (sample, index=0) => ({port:index, port_guid:'port-'+index, fresh:true, execution_id:'exec',
  schema:[column], row_count:sample.length, sample, sample_complete:true});
const receipt = ({ports, artifacts, failure, warnings=['Read limitation'], status='SUCCEEDED', execution={status:'completed', execution_id:'exec'}} = {}) => ({
  operation_id:'operation', attempt:1, state:'settled', outcome:{status, action_key:'node.apply', phase:'node_ready',
    effect_possible:true, cleanup_complete:true, error:failure, output:{node, execution, configuration:{status:'applied'},
      output:{...(ports && {ports}), ...(artifacts && {file_artifacts:artifacts})}, warnings}},
});

test('reading existing output proves sample coverage, not a new execution', () => {
  const tool = 'dock_node_read';
  const sample = {...port([[cell('first')], [cell('second')]]), row_count:12, sample_complete:false};
  const reply = nodeResultReply(receipt({ports:[sample]}), {userProfile:true, tool});
  assert.deepEqual(loginomFeedMetadata(reply, {tool, facts:{...facts, kind:'read'}}).evidence, [
    {kind:'tableRead', port:0, portGuid:'port-0', rowsRead:2, rowCount:12, executionId:'exec'},
  ]);
});

test('read evidence counts only delivered rows after the model budget, not the native or feed sample', () => {
  const tool = 'dock_node_wait';
  const sample = {...port(Array.from({length:50}, (_, index) => [cell(index+'Ж'.repeat(1100))])),
    row_count:500, sample_complete:false};
  const reply = nodeResultReply(receipt({ports:[sample]}), {userProfile:true, tool});
  const deliveredRows = JSON.parse(reply.content[0].text).output.ports[0].sample.length;
  assert.ok(deliveredRows > 10 && deliveredRows < 50);
  const metadata = loginomFeedMetadata(reply, {tool, facts:{...facts, readPorts:[sample]}});
  assert.ok(metadata.ports[0].preview.sample.length < deliveredRows);
  assert.deepEqual(metadata.evidence, [
    {kind:'tableRead', port:0, portGuid:'port-0', rowsRead:deliveredRows, rowCount:500, executionId:'exec'},
  ]);
});

test('completed launch proves execution even when no output was requested', () => {
  const tool = 'dock_node_wait';
  const reply = nodeResultReply(receipt(), {userProfile:true, tool});
  assert.deepEqual(loginomFeedMetadata(reply, {tool, facts:{...facts, launchedExecutionId:'exec'}}).evidence, [
    {kind:'executed', executionId:'exec', scope:'activeWorkflow'},
  ]);
  assert.equal(loginomFeedMetadata(reply, {tool, facts:{...facts, launchedExecutionId:'another-exec'}}).evidence, undefined);
});

test('save proves only the path unless the reopened workflow graph was checked', () => {
  const path = '/analyst/result.lgp';
  const save = {operation_id:'save', status:'SUCCEEDED', action_key:'package.save_checkpoint',
    output:{package_ref:{path, active_identity:path}, reopened:false}};
  assert.deepEqual(loginomSaveMetadata(save).evidence, [{kind:'saved', path}]);
  assert.deepEqual(loginomSaveMetadata({...save, output:{...save.output, reopened:true}, trace:[
    {event:'reopened_package_observed', actual_path:path, path_matches:true, graph_matches:true, graph:{nodes:['first','second']}},
  ]}).evidence, [{kind:'saved', path}, {kind:'reopenedGraphRead', nodeCount:2, scope:'activeWorkflow'}]);
  assert.equal(loginomSaveMetadata({...save,status:'AMBIGUOUS'}),undefined);
});

test('a 200-port result over the wire limit keeps its settled receipt and execution proof', () => {
  const tool = 'dock_node_wait';
  const ports = Array.from({length:200}, (_, index) => ({...port([[cell('value')]], index),
    port_guid:'port-'+index+'Ж'.repeat(100)}));
  const reply = {content:[{type:'text',text:'Result'}], structuredContent:{result_version:'user-v1',
    operation_id:'operation', state:'settled', status:'SUCCEEDED', node,
    execution:{status:'completed',execution_id:'exec'},output:{ports}}};
  const receipt = loginomFeedMetadata(reply, {tool, facts:{...facts,launchedExecutionId:'exec'}});
  const delivered = withLoginomMetadata(reply, {receipt})._meta.loginom;
  assert.equal(delivered.state,'settled');
  assert.equal(delivered.operationId,'operation');
  assert.equal(delivered.status,'SUCCEEDED');
  assert.deepEqual(delivered.evidence[0],{kind:'executed',executionId:'exec',scope:'activeWorkflow'});
  assert.ok(delivered.omitted.evidence > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(delivered)) <= 16 * 1024);
});

test('feed describes the admitted variable snapshot before the node produces any output', async () => {
  const operationId = 'snapshot';
  const workflowRef = {workflow_id:node.workflow_id, tab_tid:'tab', prefix:'prefix', navigation_path:[]};
  const read = buildNodeReadRequest({operation_id:operationId, source_operation_id:'configure'}, {
    parameters:{target:{type:'variables.user'}, workflow_ref:workflowRef},
    outcome:{status:'SUCCEEDED', cleanup_complete:true, output:{node, cleanup_complete:true,
      execution:{status:'not_requested', execution_id:null}}},
  });
  assert.deepEqual(read.read.ports, []);
  assert.deepEqual(read.read.variable_ports, [4]);
  const runner = createNodeOperationRunner({validate:()=>1, progress:()=>null, run:async()=>({status:'FAILED'})});
  const tool = 'dock_node_read';
  const reply = nodeResultReply(runner.start(read), {userProfile:true, tool});
  const result = withLoginomMetadata(reply, {receipt:loginomFeedMetadata(reply, {tool,
    facts:{verificationRequest:runner.verificationRequest(operationId),readSelection:runner.readSelection(operationId)}})});
  assert.equal(result._meta.loginom.operationId, operationId);
  assert.deepEqual(result._meta.loginom.verificationRequest, {kind:'node', execute:false, tableRead:false});
  assert.deepEqual(result._meta.loginom.readSelection, {ports:[], variablePorts:[4]});
  assert.equal(result._meta.loginom.evidence, undefined);
  await runner.close();
});

test('feed producers compose one operation block without replacing the reply or other fields', () => {
  const tool = 'dock_node_wait';
  const reply = {...nodeResultReply(receipt(), {userProfile:true, tool}), _meta: {outputFiles: []}};
  const busy = {version:1, windowId:'32ef40ff-08d2-476a-ad73-1ef3feb17ce8', operationId:'operation', active:false};
  const withBusy = withLoginomMetadata(reply, {operationId:'operation', state:'running', busy});
  const projection = loginomFeedMetadata(reply, {tool, facts});
  const withReceipt = withLoginomMetadata(withBusy, {receipt:projection});
  const combined = withLoginomMetadata(withReceipt, {verificationStale:false});
  assert.deepEqual(combined, {...reply, _meta:{...reply._meta, loginom:{...projection, busy, verificationStale:false}}});
  assert.equal(withLoginomMetadata(combined, {operationId:'another', verificationStale:true}), combined);
  assert.deepEqual(withBusy._meta.loginom, {v:1, operationId:'operation', state:'running', busy});
});

const feedIdentity = {operationId:'operation', state:'settled'};
const executionProof = {kind:'executed', executionId:'exec', scope:'activeWorkflow'};
const executionWindow = {runtimeId:'runtime', documentId:'document', startSequence:1, confirmedSequence:2};

test('feed reads evidence and its window from the receipt, including updates to existing proof', () => {
  const first = withLoginomMetadata({}, {receipt:{
    ...feedIdentity, evidence:[executionProof], receiptWindow:executionWindow,
  }});
  assert.deepEqual(first._meta.loginom.evidence, [executionProof]);
  assert.deepEqual(first._meta.loginom.receiptWindow, executionWindow);

  const readProof = {kind:'tableRead', port:0, portGuid:'port-0', rowsRead:2, rowCount:5, executionId:'exec'};
  const nextWindow = {...executionWindow, confirmedSequence:3};
  const last = withLoginomMetadata(first, {receipt:{
    ...feedIdentity, evidence:[executionProof, readProof], receiptWindow:nextWindow,
  }});
  assert.deepEqual(last._meta.loginom.evidence, [executionProof, readProof]);
  assert.deepEqual(last._meta.loginom.receiptWindow, nextWindow);
});

test('feed still accepts evidence and its window beside an old receipt', () => {
  const { _meta: {loginom} } = withLoginomMetadata({}, {
    receipt:feedIdentity, evidence:[executionProof], receiptWindow:executionWindow,
  });
  assert.deepEqual(loginom.evidence, [executionProof]);
  assert.deepEqual(loginom.receiptWindow, executionWindow);
});

test('feed prefers receipt evidence and its window over conflicting legacy fields', () => {
  const { _meta: {loginom} } = withLoginomMetadata({}, {
    receipt:{...feedIdentity, evidence:[executionProof], receiptWindow:executionWindow},
    evidence:[{...executionProof, executionId:'old'}],
    receiptWindow:{...executionWindow, documentId:'old'},
  });
  assert.deepEqual(loginom.evidence, [executionProof]);
  assert.deepEqual(loginom.receiptWindow, executionWindow);
});

test('feed drops over-limit fields individually and preserves the other fields', () => {
  const reply = {content:[{type:'text', text:'original'}]};
  const identity = {operationId:'operation', state:'settled'};
  const busy = {version:1, windowId:'32ef40ff-08d2-476a-ad73-1ef3feb17ce8', operationId:'operation', active:true};
  const step = {outcome:'completed', retryAvailable:false, persistence:'saved_through',
    save:{operationId:'save', path:'Ж'.repeat(1024), throughStep:{operationId:'operation', label:'Фильтр'}}};
  const manualEdits = {edits:[{kind:'node_renamed', guid:'node', from:'Фильтр', to:'Ж'.repeat(2048)}], omitted:2};
  const savedPackageGraph = {saveOperationId:'save', packagePath:'Ж'.repeat(4096), status:'unavailable'};
  const result = withLoginomMetadata(reply, {...identity, busy, step, manualEdits, savedPackageGraph, verificationStale:true});
  assert.deepEqual(result._meta.loginom, {v:1, ...identity, busy, verificationStale:true, manualEdits:{edits:[], omitted:3},
    dropped:['step', 'savedPackageGraph']});
  const updated = withLoginomMetadata(result, {busy:{...busy, operationId:'a'.repeat(256)}, verificationStale:'invalid'});
  assert.deepEqual(updated._meta.loginom, {...result._meta.loginom,
    dropped:['step', 'savedPackageGraph', 'busy', 'verificationStale']});
});

test('feed reduces previews and limitations before dropping scenario facts', () => {
  const tool = 'dock_node_wait';
  const warnings = Array.from({length:6}, (_, index) => index+'Ж'.repeat(999));
  const sample = port(Array.from({length:10}, (_, index) => [cell(index+'Ю'.repeat(499))]));
  const reply = nodeResultReply(receipt({ports:[sample], warnings}), {userProfile:true, tool});
  const projection = loginomFeedMetadata(reply, {tool, facts});
  const base = withLoginomMetadata(reply, {receipt:projection});
  const manualEdits = {edits:[{kind:'node_renamed', guid:'node', from:'Фильтр', to:'Ж'.repeat(1000)}], omitted:0};
  assert.ok(Buffer.byteLength(JSON.stringify({...projection, manualEdits})) > 16 * 1024);
  const result = withLoginomMetadata(base, {manualEdits});
  const metadata = result._meta.loginom;
  const {preview} = metadata.ports[0];
  assert.ok(preview.sample.length > 0 && preview.sample.length < projection.ports[0].preview.sample.length);
  assert.deepEqual(preview.sample, projection.ports[0].preview.sample.slice(0, preview.sample.length));
  assert.equal(preview.sampleComplete, false);
  assert.deepEqual(metadata.manualEdits, manualEdits);
  assert.deepEqual(metadata.limitations, warnings);
  assert.ok(Buffer.byteLength(JSON.stringify(metadata)) <= 16 * 1024);
  const savedPackageGraph = {saveOperationId:'save', packagePath:'Ж'.repeat(1500), status:'unavailable'};
  const extended = withLoginomMetadata(result, {savedPackageGraph})._meta.loginom;
  assert.deepEqual(extended.savedPackageGraph, savedPackageGraph);
  assert.deepEqual(extended.manualEdits, manualEdits);
  assert.equal(extended.omitted.previewRows, projection.ports[0].preview.sample.length);
  assert.deepEqual(extended.limitations, warnings.slice(0, -extended.omitted.limitations));
  assert.ok(Buffer.byteLength(JSON.stringify(extended)) <= 16 * 1024);
  assert.deepEqual(base._meta.loginom, projection);
});

test('a nearly full receipt keeps a prefix of manual edits and counts all omitted entries', () => {
  const limitations = Array.from({length:8}, (_, index) => index+'Ж'.repeat(910));
  const receipt = {operationId:'operation', state:'settled', limitations};
  const reply = withLoginomMetadata({content:[]}, {receipt});
  const edits = Array.from({length:12}, (_, index) => ({
    kind:'node_renamed', guid:'node-'+index, from:'Фильтр', to:'Ж'.repeat(220),
  }));
  const result = withLoginomMetadata(reply, {manualEdits:{edits, omitted:2}, verificationStale:true})._meta.loginom;
  assert.equal(result.verificationStale, true);
  assert.ok(result.manualEdits.edits.length > 0 && result.manualEdits.edits.length < edits.length);
  assert.deepEqual(result.manualEdits.edits, edits.slice(0, result.manualEdits.edits.length));
  assert.equal(result.manualEdits.omitted, 2 + edits.length - result.manualEdits.edits.length);
  assert.ok(result.omitted.limitations > 0);
  assert.equal(result.omitted.limitations, limitations.length - result.limitations.length);
  assert.equal(result.dropped, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(result)) <= 16 * 1024);
});

test('feed keeps manual-edit omissions only with the edits', () => {
  const identity = {operationId:'operation', state:'settled'};
  const manualEdits = {edits:[], omitted:2};
  const receipt = {...identity, manualEdits, omitted:{manualEdits:2, 'manualEdits.edits':2, ports:3}};
  const expected = {v:1, ...identity, manualEdits, omitted:{ports:3}};
  assert.deepEqual(withLoginomMetadata({content:[]}, {receipt})._meta.loginom, expected);
  assert.deepEqual(withLoginomMetadata({_meta:{loginom:{v:1, ...receipt}}}, {})._meta.loginom, expected);
  assert.deepEqual(withLoginomMetadata({_meta:{loginom:expected}}, {
    manualEdits, omitted:{manualEdits:2, 'manualEdits.edits':2},
  })._meta.loginom, expected);
});

test('feed migrates the only manual-edit count in a legacy block or receipt', () => {
  const identity = {operationId:'operation', state:'settled'};
  const legacy = {...identity, omitted:{manualEdits:2, ports:3}};
  const expected = {v:1, ...identity, manualEdits:{edits:[], omitted:2}, omitted:{ports:3}};
  assert.deepEqual(withLoginomMetadata({_meta:{loginom:{v:1, ...legacy}}}, {})._meta.loginom, expected);

  const edits = [{kind:'node_renamed', guid:'node', from:'Old', to:'New'}];
  assert.deepEqual(withLoginomMetadata({}, {receipt:{...legacy, manualEdits:edits}})._meta.loginom,
    {...expected, manualEdits:{edits, omitted:2}});
  assert.deepEqual(withLoginomMetadata({_meta:{loginom:{v:1, ...legacy, manualEdits:{edits, omitted:0}}}}, {})._meta.loginom,
    {...expected, manualEdits:{edits, omitted:0}});
});

test('configuration keeps the model text and exposes only the observed node and signals', () => {
  const tool = 'dock_node_apply';
  const reply = nodeResultReply(receipt({execution:{status:'not_requested', execution_id:null}}), {userProfile:true, tool});
  const snapshot = '{"result_version":"user-v1","operation_id":"operation","attempt":1,"state":"settled","status":"SUCCEEDED","action_key":"node.apply","phase":"node_ready","effect_possible":true,"cleanup_complete":true,"node":{"document_id":"document","workflow_id":"workflow","node_id":"node-guid"},"execution":{"status":"not_requested","execution_id":null},"configuration":{"status":"applied"},"output":{},"error":null,"limitations":["Read limitation"]}';
  assert.equal(reply.content[0].text, snapshot);
  const metadata = loginomFeedMetadata(reply, {tool, facts:{...facts, kind:'configure'}});
  assert.equal(metadata.kind, 'configure');
  assert.deepEqual(metadata.node, {guid:'node-guid', label:'Фильтр', type:'transform.filter_data'});
  assert.deepEqual(metadata.limitations, ['Read limitation']);
  assert.equal(metadata.ports, undefined);
  assert.equal(reply.content[0].text, snapshot);
});

test('wait previews are limited by rows and total UTF-8 bytes and come only from delivered rows', () => {
  const tool = 'dock_node_wait';
  const small = port(Array.from({length:13}, (_, index) => [cell('row '+index)]));
  const large = port(Array.from({length:40}, (_, index) => [cell(index+'Ж'.repeat(1050))]), 1);
  const wide = port([[cell('Ю'.repeat(6400))]], 2);
  const reply = nodeResultReply(receipt({ports:[small, large, wide]}), {userProfile:true, tool});
  assert.equal(reply.isError, undefined);
  const before = structuredClone(reply);
  assert.equal(reply.structuredContent.output.ports, undefined);
  const delivered = JSON.parse(reply.content[0].text).output.ports;
  assert.ok(delivered[1].sample.length < large.sample.length);
  const {ports} = loginomFeedMetadata(reply, {tool, facts});
  assert.equal(ports[0].rowCount, 13);
  assert.equal(ports[0].preview.sample.length, 10);
  assert.equal(ports[0].preview.sampleComplete, false);
  assert.ok(ports[1].preview.sample.length > 0 && ports[1].preview.sample.length < 10);
  for (const table of ports.filter(table => table.preview)) {
    assert.deepEqual(table.preview.sample, delivered[table.index].sample.slice(0, table.preview.sample.length));
  }
  assert.equal(ports[2].preview, undefined);
  assert.ok(ports.reduce((size, table) => size+(table.preview ? Buffer.byteLength(JSON.stringify(table.preview)) : 0), 0) <= 12288);
  assert.deepEqual(reply, before);
});

test('runtime-omitted rows and tree ports never become previews', () => {
  const tool = 'dock_node_wait';
  const empty = port([], 0);
  const omitted = {...port([], 1), row_count:8, sample_complete:false};
  const tree = {...port([], 2), port_kind:'tree'};
  const reply = nodeResultReply(receipt({ports:[empty, omitted, tree]}), {userProfile:true, tool});
  const {ports} = loginomFeedMetadata(reply, {tool, facts});
  assert.equal(ports.length, 2);
  assert.deepEqual(ports[0].preview.sample, []);
  assert.equal(ports[0].preview.sampleComplete, true);
  assert.equal(ports[1].preview, undefined);
});

test('exports use only verified runtime files, never local paths or server destinations', () => {
  const tool = 'dock_node_wait';
  const reply = nodeResultReply(receipt({artifacts:[{artifact_id:'file-1', bytes:42, destination:'server/path'},
    {artifact_id:'unverified', bytes:2}]}), {userProfile:true, tool});
  const metadata = loginomFeedMetadata(reply, {tool, outputFiles:[{artifact_id:'file-1', name:'report.csv', path:'local/path'}]});
  assert.equal(metadata.kind, 'export');
  assert.deepEqual(metadata.files, [{artifactId:'file-1', name:'report.csv', bytes:42}]);
  assert.equal(metadata.export, undefined);
});

test('only the verified artifact of this completed execution yields a redacted export receipt', () => {
  const tool = 'dock_node_wait';
  const artifact = {artifact_id:'file-1', bytes:0, sha256:'a'.repeat(64), execution_id:'exec',
    verification_id:'operation:export-download', destination:'/exports/credential-example.csv',
    freshness_basis:'native_absence_check_and_completed_execution'};
  const native = receipt({artifacts:[artifact]});
  native.outcome.output.output.status = 'complete';
  const project = (value, options = {}) => loginomFeedMetadata(nodeResultReply(value, {userProfile:true, tool}), {
    tool, outputFiles:[{artifact_id:'file-1', name:'credential-example.csv', path:'local/path'}],
    knownSecrets:['credential-example'], ...options,
  });
  assert.deepEqual(project(native).export, {
    artifactId:'file-1', verificationId:'operation:export-download', bytes:0, sha256:'a'.repeat(64),
    destination:'/exports/[redacted].csv', name:'[redacted].csv',
    freshnessBasis:'native_absence_check_and_completed_execution',
    node:{documentId:'document', workflowId:'workflow', nodeId:'node-guid'},
  });
  artifact.freshness_basis = 'explicit_replace_and_completed_native_execution';
  assert.equal(project(native).export.freshnessBasis, 'explicit_replace_and_completed_native_execution');
  assert.equal(project(native, {outputFiles:[]}).export, undefined);
  assert.equal(project(native, {tool:'dock_node_read'}).export, undefined);
  native.outcome.output.execution.execution_id = 'different';
  assert.equal(project(native).export, undefined);
  native.outcome.output.execution.execution_id = 'exec';
  native.outcome.cleanup_complete = false;
  assert.equal(project(native).export, undefined);
});

test('all node calls delivering a settled export return the same receipt without rerunning the job', async t => {
  const artifact = {artifact_id:'exported', bytes:4, sha256:'a'.repeat(64), execution_id:'exec',
    verification_id:'operation:export-download', destination:'/exports/report.csv',
    freshness_basis:'native_absence_check_and_completed_execution'};
  const {outcome} = receipt({artifacts:[artifact]});
  outcome.output.output.status = 'complete';
  let executions = 0;
  const runner = createNodeOperationRunner({validate:() => 1, progress:() => null, run:() => {
    executions++;
    return outcome;
  }});
  const request = {operation_id:'operation'};
  runner.start(request);
  const settled = await runner.wait(request.operation_id);
  const outputFiles = [{artifact_id:'exported', name:'report.csv'}];
  const expected = {
    artifactId:'exported', verificationId:'operation:export-download', bytes:4, sha256:artifact.sha256,
    name:'report.csv', destination:'/exports/report.csv',
    freshnessBasis:artifact.freshness_basis,
    node:{documentId:'document', workflowId:'workflow', nodeId:'node-guid'},
  };
  for (const [tool, result] of [
    ['dock_node_apply', settled],
    ['dock_node_wait', settled],
    ['dock_node_status', runner.status(request.operation_id)],
    ['dock_node_resume', runner.start(request, {resume:true})],
    ['dock_node_stop', runner.stop(request.operation_id)],
    ['dock_node_cancel', runner.cancel(request.operation_id)],
  ]) {
    await t.test(tool, () => {
      assert.deepEqual(result, settled);
      const reply = nodeResultReply(result, {userProfile:true, tool});
      const metadata = loginomFeedMetadata(reply, {tool, outputFiles});
      assert.deepEqual(metadata.files, [{artifactId:'exported', name:'report.csv', bytes:4}]);
      assert.deepEqual(metadata.export, expected);
    });
  }
  assert.equal(executions, 1);
});

test('node errors retain native attribution and mask credentials without changing model text', () => {
  const tool = 'dock_node_wait';
  const message = 'Ошибка: credential-example; Password=fixture several words;UID=reader';
  const ref = {...node,node_id:'fc94c88b-6b37-451b-9d57-a9378122d8a3'};
  const failure = {code:'NODE_EXECUTION_FAILED', message, native:{source:'loginom_error_toast', message, node:ref}};
  const reply = nodeResultReply(receipt({status:'FAILED', failure, ports:[port([[cell('irrelevant')]])]}), {userProfile:true, tool});
  const before = reply.content[0].text;
  const metadata = loginomFeedMetadata(reply, {tool, facts, knownSecrets:['credential-example']});
  assert.deepEqual(metadata.error, {code:'NODE_EXECUTION_FAILED', message:'Ошибка: [redacted]; Password= [redacted];UID=reader',
    source:'loginom', attribution:'verified_node',node:ref});
  assert.equal(metadata.ports, undefined);
  assert.ok(before.includes('credential-example'));
  assert.equal(reply.content[0].text, before);
});

for (const [message, expected] of [
  ['ODBC: pWd={sample-first;sample-second,sample-third}}sample-last};UID=reader', 'ODBC: [redacted];UID=reader'],
  ['ODBC: PWD={sample-first}};sample-last', 'ODBC: [redacted]'],
  ['ODBC: pWd=sample phrase, second part;UID=reader\r\nPWD=sample tail with spaces\nNext line',
    'ODBC: [redacted];UID=reader\r\n[redacted]\nNext line'],
  ['Driver: Password=fixture several words;UID=reader\r\nPASSWORD=fixture last words\nNext line',
    'Driver: Password= [redacted];UID=reader\r\nPASSWORD= [redacted]\nNext line'],
  ['Driver: Password={fixture part;other part}}tail};UID=reader', 'Driver: Password= [redacted];UID=reader'],
  ['Driver: Password="fixture part;escaped \\" quote and tail";UID=reader', 'Driver: Password= [redacted];UID=reader'],
  ['Driver: Password="fixture double"";masked tail";UID=reader', 'Driver: Password= [redacted];UID=reader'],
  ["Driver: PWD='fixture single'';masked tail';UID=reader", 'Driver: [redacted];UID=reader'],
  ['Driver: Password="fixture double"";masked tail\\\nNext line', 'Driver: Password= [redacted]'],
  [`Файлы «${win32.join('C:\\', 'Users', 'Example Name', 'input.csv')}» и “${win32.join('D:\\', 'Users', 'Second Name', 'output.csv')}” недоступны`,
    'Файлы «[путь скрыт]\\input.csv» и “[путь скрыт]\\output.csv” недоступны'],
]) test(`v1 metadata sanitizes native diagnostics: ${expected}`, () => {
  const tool = 'dock_node_wait';
  const failure = {code:'NODE_EXECUTION_FAILED', message, native:{source:'native_group_error_details', message}};
  const reply = nodeResultReply(receipt({status:'FAILED', failure}), {userProfile:true, tool});
  const metadata = withLoginomMetadata(reply, {receipt:loginomFeedMetadata(reply, {tool})})._meta.loginom;
  assert.equal(metadata.error.message, expected);
  assert.equal(metadata.error.attribution, 'after_launch');
  assert.equal(metadata.error.node, undefined);
});

for (const [label, message, expected] of nativeErrorRedactionCases) test('v1 redacts native diagnostic: '+label, () => {
  const tool = 'dock_node_wait';
  const ref = {...node,node_id:'fc94c88b-6b37-451b-9d57-a9378122d8a3'};
  const failure = {code:'NODE_EXECUTION_FAILED', message, native:{source:'loginom_error_toast', message, node:ref}};
  const reply = nodeResultReply(receipt({status:'FAILED', failure}), {userProfile:true, tool});
  const metadata = withLoginomMetadata(reply, {receipt:loginomFeedMetadata(reply, {tool})})._meta.loginom;
  assert.deepEqual(metadata.error, {code:'NODE_EXECUTION_FAILED', message:expected, source:'loginom', attribution:'verified_node', node:ref});
});

const verifiedNativeError = message => {
  const tool = 'dock_node_wait';
  const ref = {...node,node_id:'fc94c88b-6b37-451b-9d57-a9378122d8a3'};
  const failure = {code:'NODE_EXECUTION_FAILED', message, native:{source:'loginom_error_toast', message, node:ref}};
  const reply = nodeResultReply(receipt({status:'FAILED', failure}), {userProfile:true, tool});
  return withLoginomMetadata(reply, {receipt:loginomFeedMetadata(reply, {tool, knownSecrets:[nativeErrorKnownValue]})})._meta.loginom;
};

for (const [name, variants] of Object.entries(nativeErrorRedactionClasses))
  test(`v1 hides every ${name} variant of a native diagnostic and keeps the text around it`, () => {
    const failures = nativeErrorRedactionFailures(variants, variant => {
      const metadata = verifiedNativeError(variant.message);
      return metadata.error.message + '\n' + JSON.stringify(metadata);
    });
    assert.deepEqual(failures.slice(0, 5), [], `${failures.length} of ${variants.length} variants failed`);
  });

test('v1 keeps ordinary native diagnostics, captions and bare file names unchanged', () => {
  assert.deepEqual(nativeErrorPlainTexts.map(message => verifiedNativeError(message).error.message), nativeErrorPlainTexts);
});

for (const [label, message, expected] of [
  ['quote-heavy field', 'token=«qz7left ' + '«x» '.repeat(17_070) + 'qz7right» — отказ', 'token= [redacted] — отказ'],
  ['unfinished key blocks', '-----BEGIN PRIVATE KEY-----\n'.repeat(3_658), '-----BEGIN PRIVATE KEY-----'],
  ['near-miss JWT segments', 'eyJa-'.repeat(20_480), 'eyJa-'],
  ['near-miss user info', 'user:!'.repeat(17_067), 'user:!'],
]) test(`native diagnostics scan 100 KiB of ${label} within one second`, () => {
  const redact = createRedactor().nativeText;
  assert.ok(Buffer.byteLength(message) >= 100 * 1024);
  const start = performance.now();
  const masked = redact(message);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 1_000, `100 KiB took ${elapsed.toFixed(1)} ms`);
  assert.ok(masked.startsWith(expected));
  if (label === 'quote-heavy field') assert.equal(masked, expected);
  assert.equal(redact(masked), masked);
});

test('native diagnostics preserve the baseline mask across repeated address fields', () => {
  const redact = createRedactor().nativeText;
  const message = 'Server=https://fixture.example.test;'.repeat(32_000);
  const start = performance.now();
  const masked = redact(message);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 1_000, `Repeated address fields took ${elapsed.toFixed(1)} ms`);
  assert.equal(masked, 'Server=https://fixture.example.test');
  assert.equal(redact(masked), masked);
});

test('projection masks credential columns and recognizable tokens but preserves nulls', () => {
  const tool = 'dock_node_wait';
  const sensitive = {...port([[cell('abc')], [{type:'string', is_null:true, value:null}]]), schema:[{...column, name:'Password'}]};
  const ordinary = port([[cell('Bearer abc.def')], [cell('known-example')]], 1);
  const reply = nodeResultReply(receipt({ports:[sensitive, ordinary]}), {userProfile:true, tool});
  const {ports} = loginomFeedMetadata(reply, {tool, knownSecrets:['known-example']});
  assert.deepEqual(ports.map(table => table.preview.sample.map(row => row[0].value)), [['[redacted]', null], ['[redacted]', '[redacted]']]);
});

test('projection masks explicit secret names and keeps analytics keys visible', () => {
  const tool = 'dock_node_wait';
  const secretNames = ['db_pwd', 'dbPass', 'Ключ доступа', 'credential', 'api_key', 'apikey', 'apiKey',
    'secret', 'access_token', 'password', 'Пароль', 'API.Key', 'Ключ'];
  const visibleNames = ['compass', 'Ключ клиента', 'Ключ заказа', 'tokenizer', 'invoiceTokenizer', 'tokenization'];
  const schema = [...secretNames, 'service_auth', ...visibleNames].map((name, index) => ({
    ...column, name, index, label: name === 'service_auth' ? 'Ключ API' : column.label,
  }));
  const sample = {...port([schema.map(() => cell('visible'))]), schema};
  const reply = nodeResultReply(receipt({ports:[sample]}), {userProfile:true, tool});
  const {ports} = loginomFeedMetadata(reply, {tool});
  assert.deepEqual(ports[0].preview.sample[0].map(cell => cell.value),
    [...secretNames.map(() => '[redacted]'), '[redacted]', ...visibleNames.map(() => 'visible')]);
});

test('projection preserves identifiers that contain a known secret', () => {
  const tool = 'dock_node_wait';
  const sample = {...port([[cell('secret-example')]]), port_guid:'secret-example-port', execution_id:'secret-example-exec'};
  const artifact = {artifact_id:'secret-example-file', bytes:42};
  const outcome = receipt({ports:[sample], artifacts:[artifact], execution:{status:'completed', execution_id:sample.execution_id}});
  outcome.operation_id = 'secret-example-op';
  outcome.outcome.output.node = {...node, node_id:'secret-example-node'};
  const reply = nodeResultReply(outcome, {userProfile:true, tool});
  const metadata = loginomFeedMetadata(reply, {tool, knownSecrets:['secret-example'],
    facts:{...facts, node:{...facts.node, ref:outcome.outcome.output.node}},
    outputFiles:[{artifact_id:artifact.artifact_id, name:'report.csv'}]});
  assert.equal(metadata.operationId, outcome.operation_id);
  assert.equal(metadata.node.guid, outcome.outcome.output.node.node_id);
  assert.equal(metadata.executionId, sample.execution_id);
  assert.equal(metadata.ports[0].guid, sample.port_guid);
  assert.equal(metadata.files[0].artifactId, artifact.artifact_id);
  assert.equal(metadata.ports[0].preview.sample[0][0].value, '[redacted]');
});

test('projected text truncates at a Unicode code point boundary', () => {
  const tool = 'dock_node_wait';
  const label = 'a'.repeat(999) + '😀';
  const reply = nodeResultReply(receipt(), {userProfile:true, tool});
  const metadata = loginomFeedMetadata(reply, {tool, facts:{...facts, node:{...facts.node, label:label+'z'}}});
  assert.equal(metadata.node.label.isWellFormed(), true);
  assert.equal(metadata.node.label, label);
});

test('the block budget reduces preview rows before dropping limitations', () => {
  const tool = 'dock_node_wait';
  const warnings = Array.from({length:6}, (_, index) => index+'Ж'.repeat(999));
  const sample = port(Array.from({length:10}, (_, index) => [cell(index+'Ю'.repeat(499))]));
  const reply = nodeResultReply(receipt({ports:[sample], warnings}), {userProfile:true, tool});
  const {ports, limitations, ...rest} = loginomFeedMetadata(reply, {tool, facts});
  assert.deepEqual(limitations.slice(0, warnings.length), warnings);
  assert.equal(ports[0].rowCount, 10);
  assert.ok(ports[0].preview.sample.length > 0 && ports[0].preview.sample.length < 10);
  assert.deepEqual(ports[0].preview.sample, sample.sample.slice(0, ports[0].preview.sample.length));
  assert.equal(ports[0].preview.sampleComplete, false);
  assert.ok(Buffer.byteLength(JSON.stringify({...rest, ports, limitations})) <= 16 * 1024);
});

test('the block budget also applies to results without previews', () => {
  const tool = 'dock_node_apply';
  const warnings = Array.from({length:20}, (_, index) => index < 8 ? index+'Ж'.repeat(800)+'😀'.repeat(196) : 'Limitation '+index);
  const reply = nodeResultReply(receipt({warnings}), {userProfile:true, tool});
  const metadata = loginomFeedMetadata(reply, {tool, facts});
  assert.equal(metadata.operationId, 'operation');
  assert.equal(metadata.status, 'SUCCEEDED');
  assert.deepEqual(metadata.limitations, warnings.slice(0, metadata.limitations.length));
  assert.ok(metadata.limitations.length > 0 && metadata.limitations.length < 8);
  assert.equal(metadata.omitted.limitations, warnings.length - metadata.limitations.length);
  assert.ok(Buffer.byteLength(JSON.stringify(metadata)) <= 16 * 1024);
});

test('Save receipt identifies the action without claiming a successful write after uncertainty', () => {
  const reply={content:[{type:'text',text:'original Save receipt'}]};
  const save={action_key:'package.save_checkpoint',operation_id:'save-id',status:'AMBIGUOUS'};
  const verificationRequest={kind:'save',original:true,runtimeId:'runtime',documentId:'document',startSequence:1};
  const result=withLoginomMetadata(reply,{receipt:loginomSaveMetadata(save,{verificationRequest})});
  assert.deepEqual(result._meta.loginom,
    {v:1,operationId:'save-id',state:'settled',status:'AMBIGUOUS',kind:'save',verificationRequest});
  assert.deepEqual(result.content,reply.content);
});

test('the Save projector distinguishes confirmed absence from unknown presence without changing the receipt', () => {
  const reply={content:[{type:'text',text:'Save succeeded'}]};
  const path='/account/result.lgp', operationId='save-id';
  const save={action_key:'package.save_checkpoint',operation_id:operationId,status:'SUCCEEDED',
    output:{package_ref:{path,active_identity:path}}};
  for (const fileExists of [false,null,true]) {
    const receipt=loginomSaveMetadata(save,{savedFile:{fileExists}});
    const projected=withLoginomMetadata(reply,{receipt});
    assert.deepEqual(projected.content,reply.content);
    assert.equal(projected._meta.loginom.status,'SUCCEEDED');
    assert.deepEqual(projected._meta.loginom.evidence,[{kind:'saved',path},{kind:'savedFilePresence',fileExists}]);
  }
  assert.deepEqual(loginomSaveMetadata(save).evidence,[{kind:'saved',path}]);
});

test('one Save receipt keeps both graph evidence kinds and masks only recognized secrets in the path', () => {
  const reply={content:[{type:'text',text:'Save succeeded'}]};
  const packagePath='/account/x/credential-example.lgp', operationId='save-id';
  const save={action_key:'package.save_as',operation_id:operationId,status:'SUCCEEDED',
    output:{package_ref:{path:packagePath,active_identity:packagePath},reopened:true},trace:[{
      event:'reopened_package_observed',actual_path:packagePath,path_matches:true,graph_matches:true,graph:{nodes:['node-199']},
    }]};
  const receiptWindow={runtimeId:'09a4db75-00cf-4ee0-912d-c252afbaba0f',documentId:'document',startSequence:1,confirmedSequence:2};
  const savedFileRead={kind:'savedFileRead',scope:'package',nodeCount:200,workflowGuidMatch:true,
    file:{mtime:'2026-11-27T15:00:00.000Z',size:10157,hash:'a'.repeat(64)}};
  const savedFile={fileExists:true,evidence:savedFileRead};
  const knownSecrets=['x','credential-example'];
  const receipt=loginomSaveMetadata(save,{savedFile,receiptWindow,knownSecrets});
  const mask=createSaveTextMask(knownSecrets);
  const graph={status:'compared',package_path:packagePath,save_operation_id:operationId,unchecked_sorting:[],
    saved_labels:[],changes:[{kind:'node_renamed',node_id:'node-199',before:'Source',saved:packagePath}]};
  const maskedPath='/account/[redacted]/[redacted].lgp';
  assert.equal(withSavedPackageGraph(reply,save,graph,mask)._meta.loginomFields.savedPackageGraph.packagePath,maskedPath);
  assert.ok(savedGraphMessage(graph,mask).includes(maskedPath));
  const metadata=withLoginomMetadata(reply,{receipt})._meta.loginom;
  assert.equal(metadata.v,1);
  assert.deepEqual(metadata.receiptWindow,receiptWindow);
  assert.deepEqual(metadata.evidence,[{kind:'saved',path:maskedPath},
    {kind:'reopenedGraphRead',nodeCount:1,scope:'activeWorkflow'},{kind:'savedFilePresence',fileExists:true},savedFileRead]);
  assert.equal(loginomSaveMetadata({...save,output:{package_ref:{path:packagePath,active_identity:'/other.lgp'}}},
    {savedFile,receiptWindow}),undefined);
});

test('feed reports a whole files field discarded by the runtime projection budget', () => {
  const tool = 'dock_node_apply';
  const large = 'x'.repeat(16 * 1024);
  const reply = nodeResultReply(receipt({artifacts:[{artifact_id:large, bytes:42}]}), {userProfile:true, tool});
  const metadata = loginomFeedMetadata(reply, {tool, facts, outputFiles:[{artifact_id:large, name:'report.csv'}]});
  assert.deepEqual(metadata.dropped, ['files']);
  assert.equal(metadata.files, undefined);
  assert.ok(Buffer.byteLength(JSON.stringify(metadata)) <= 16 * 1024);
});

test('a full block makes room for a step by shortening its largest scenario list before the port or files', () => {
  const identity = {operationId:'operation', state:'settled'};
  const ports = [{index:0, guid:'port', rowCount:20, columnCount:1}];
  const files = [{artifactId:'artifact', name:'', bytes:1}];
  const definitions = Array.from({length:22}, (_, index) => ({name:'variable-'+index+'x'.repeat(250), type:'string'}));
  const packageVariables = {source:'saved', definitionsCoverage:'complete', defaultsCoverage:'unavailable',
    usagesCoverage:'partial', definitions, defaults:null, usages:[]};
  const busy = {version:1, operationId:'operation', windowId:'32ef40ff-08d2-476a-ad73-1ef3feb17ce8', active:true};
  const initial = {v:1, ...identity, ports, files, packageVariables, busy};
  files[0].name = 'x'.repeat(16 * 1024 - Buffer.byteLength(JSON.stringify(initial)) - 64);
  const step = {outcome:'completed', retryAvailable:false, persistence:'saved_through',
    save:{operationId:'save', path:'/package.lgp', throughStep:{operationId:'operation', label:'Фильтр'}}};
  const { _meta: {loginom} } = withLoginomMetadata({_meta:{loginom:initial}}, {step});
  assert.deepEqual(loginom.step, step);
  assert.deepEqual(loginom.busy, busy);
  assert.deepEqual(loginom.ports, ports);
  assert.deepEqual(loginom.files, files);
  assert.ok(loginom.packageVariables.definitions.length < definitions.length);
  assert.equal(loginom.omitted['packageVariables.definitions'], definitions.length - loginom.packageVariables.definitions.length);
  assert.equal(loginom.packageVariables.definitionsCoverage, 'partial');
  assert.ok(Buffer.byteLength(JSON.stringify(loginom)) <= 16 * 1024);
});

test('saved package graph preserves host fields, redacts labels and marks omitted items', () => {
  const packagePath='/account/result.lgp', operationId='save-id';
  const save={action_key:'package.save_checkpoint',operation_id:operationId,status:'SUCCEEDED', output:{package_ref:{path:packagePath}}};
  const busy={version:1,windowId:'09a4db75-00cf-4ee0-912d-c252afbaba0f',operationId,active:false};
  const packageAccess={kind:'writable',packagePath};
  const reply={content:[{type:'text',text:'Save succeeded'}],_meta:{loginomFields:{busy,packageAccess}}};
  const saved_labels=Array.from({length:200},(_,index)=>({node_id:'node-'+index,label:index===199?'Левое':'credential-example'+'Ж'.repeat(200)}));
  const savedPackageGraph={status:'compared',package_path:packagePath,save_operation_id:operationId,
    unchecked_sorting:[],saved_labels,changes:[{kind:'node_renamed',node_id:'node-199',before:'Слияние',saved:'Левое',
      observed_before_save:'Слияние',repair:{label:'Попросить исправить',prompt:'Проверить узел node-199'}}]};
  const mask=createRedactor(['credential-example']).text;
  const {loginomFields}=withSavedPackageGraph(reply,save,savedPackageGraph,mask)._meta;
  assert.deepEqual(loginomFields.busy,busy);
  assert.deepEqual(loginomFields.packageAccess,packageAccess);
  const graph=loginomFields.savedPackageGraph;
  assert.equal(graph.scope,'activeWorkflow');
  assert.equal(loginomFields.omitted['savedPackageGraph.savedLabels'],200-graph.savedLabels.length);
  assert.ok(graph.savedLabels.length<=32);
  assert.deepEqual(graph.savedLabels[0],{nodeId:'node-199',label:'Левое'});
  assert.equal(graph.changes[0].repair.label,'Попросить исправить');
  assert.doesNotMatch(JSON.stringify(graph),/credential-example/);
  assert.ok(Buffer.byteLength(JSON.stringify(graph))<=8*1024);
  assert.equal(withSavedPackageGraph(reply,save,{...savedPackageGraph,save_operation_id:'other'},mask),reply);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExecutionJournal } from '../lib/execution-journal.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {diagnosticTailCases, oauthCodeFields, quotedUrlDiagnostics, runtimeBoundaryDiagnostics} from './support/quoted-url-diagnostics.mjs';

test('JSON business text retains its exact whitespace in durable evidence and ACK',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'dock-json-text-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{}});
 const value=' {\n  "args": {"Code": "CHK12", "Route": "west"},\n  "message": "quoted \\\" space ",\n  "method": "GET"\n}\n';
 const saved=await record({phase:'node_phase_completed',receipt:{value}});
 assert.equal(saved.receipt.value,value);
 assert.equal(JSON.parse((await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim()).receipt.value,value);
});

for(const value of ['{ "password": "first-private", "password": "safe-value" }',
 '{ "text": "first-private", "text": "safe-value" }',
 '{ "nested": { "api_key": "first-private" } }',
 '{ "escaped": "first\\u002dprivate" }'])
test('JSON text preservation cannot retain discarded or sensitive input: '+value,()=>{
 const cleaned=createRedactor(['first-private']).redact({value},{preserveJsonText:true}).value;
 assert.doesNotMatch(cleaned,/first-private|first\\u002dprivate/);
 assert.notEqual(cleaned,value);
});

test('journal JSON preservation does not change default source redaction',()=>{
 const redactor=createRedactor(),value='[ 1, 2 ]';
 assert.equal(redactor.redact({value}).value,'[1,2]');
 assert.equal(redactor.redact({value},{preserveJsonText:true}).value,value);
 assert.equal(redactor.redact({value}).value,'[1,2]');
});

test('REST redaction consumes the full OData path including RFC 3986 sub-delimiters',()=>{
 const redactor=createRedactor();
 const url="https://example.invalid/odata/Items('sample-id',Region='test')/part;v=1";
 assert.equal(redactor.redact({provider:'rest',label:url}).label,'https://example.invalid/');
 assert.equal(redactor.text('REST connection-ref label: '+url),'REST connection-ref label: https://example.invalid/');
  assert.equal(redactor.text("REST connection-ref label: '"+url+"',"),"REST connection-ref label: 'https://example.invalid/',");
  assert.equal(redactor.text("REST connection-ref label: '"+url+"';PWD=FIXTURE1;Server=db"),
    "REST connection-ref label: 'https://example.invalid/';PWD= [redacted];Server=db");
});

test('operation evidence is durable, ordered and redacted independently of transcripts', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const metadata = { sessionId: 'session', clientRevision: 'runtime', actionManifestDigest: 'manifest' };
  const redactor=createRedactor(['private-key-value']);
  const record = createExecutionJournal({ directory, metadata, redactor });
  await Promise.all([
    record({ operation_id: 'one', phase: 'intent', detail: 'value private-key-value', password: 'user-password' }),
    record({ operation_id: 'one', phase: 'completed', detail: 'user-password' }),
  ]);
  const path = join(directory, 'execution-events.jsonl');
  const text = await readFile(path, 'utf8');
  assert.doesNotMatch(text, /private-key-value|user-password/);
  const records = text.trim().split('\n').map(JSON.parse);
  assert.deepEqual(records.map(item => item.phase), ['intent', 'completed']);
  assert.equal(records[0].manifest_sha256, 'manifest');
  assert.equal(redactor.text('user-password'),'[redacted]',
    'the source reader must inherit secrets learned by the same journal');
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test('journal hides embedded quotes and the rest of unquoted ODBC passwords', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const record = createExecutionJournal({ directory, metadata: {} });
  const detail = 'Driver=db;Password=ab"fixture;Server=db\nUid=sa;Pwd = ab\'fixture tail\nPasswd=ab"fixture';
  const saved = await record({ phase: 'completed', detail });
  const persisted = JSON.parse(await readFile(join(directory, 'execution-events.jsonl'), 'utf8'));
  const expected = 'Driver=db;Password= [redacted];Server=db\nUid=sa;Pwd = [redacted]\nPasswd= [redacted]';
  assert.equal(saved.detail, expected);
  assert.equal(persisted.detail, expected);
});

test('journal masks a sensitive URL path parameter outside REST diagnostics', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const record = createExecutionJournal({ directory, metadata: {} });
  const origin = 'https://example.invalid';
  const safeUrl = origin + '/item;format=demo';
  const saved = await record({
    phase: 'completed',
    detail: 'Request failed at ' + safeUrl + ';password=' + 'fictional-value' + '/result',
    safeUrl,
  });
  const persisted = JSON.parse(await readFile(join(directory, 'execution-events.jsonl'), 'utf8'));

  for (const entry of [saved, persisted]) {
    assert.ok(entry.detail === 'Request failed at ' + origin + '/', 'mask the path in the journal and ACK');
    assert.ok(entry.safeUrl === safeUrl, 'retain a URL with a non-sensitive path parameter');
  }
});

test('journal masks an OAuth user code in a diagnostic URL', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const redactor = createRedactor();
  const record = createExecutionJournal({ directory, metadata: {}, redactor });
  const detail = 'https://example.invalid/activate?user_code=FIXTURE1';
  const expected = 'https://example.invalid/activate?user_code=%5Bredacted%5D';
  const saved = await record({ phase: 'completed', detail });
  const persisted = JSON.parse(await readFile(join(directory, 'execution-events.jsonl'), 'utf8'));

  assert.equal(persisted.detail, expected);
  assert.equal(saved.detail, expected);
  assert.equal(redactor.text(detail), expected);
});

test('JSONL diagnostics redact adjacent fields and compact URL lists', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const record = createExecutionJournal({ directory, metadata: {} });
  const detail = quotedUrlDiagnostics.map(([, input]) => input).join('\n');
  const expected = quotedUrlDiagnostics.map(([, , output]) => output).join('\n');
  const saved = await record({phase: 'completed', detail});
  const persisted = JSON.parse(await readFile(join(directory, 'execution-events.jsonl'), 'utf8'));
  assert.equal(persisted.detail, expected);
  assert.equal(saved.detail, expected);
});

test('JSONL and ACK redact ODBC, URL and OAuth diagnostic tails', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const record = createExecutionJournal({ directory, metadata: {} });
  const label = diagnosticTailCases.map(([, input]) => input).join('\n');
  const expected = diagnosticTailCases.map(([, , output]) => output).join('\n');
  const connectionExpected = diagnosticTailCases.map(([, , output, connectionOutput = output]) => connectionOutput).join('\n');
  const saved = await record({phase: 'completed', detail: label, connection: {provider: 'rest', label}});
  const persisted = JSON.parse(await readFile(join(directory, 'execution-events.jsonl'), 'utf8'));
  for (const entry of [persisted, saved]) {
    assert.equal(entry.detail, expected);
    assert.equal(entry.connection.label, connectionExpected);
  }
});

test('JSONL and ACK redact runtime boundaries and structured OAuth user codes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const record = createExecutionJournal({ directory, metadata: {} });
  const detail = runtimeBoundaryDiagnostics.map(([, input]) => input).join('\n');
  const expected = runtimeBoundaryDiagnostics.map(([, , output]) => output).join('\n');
  const connectionExpected = runtimeBoundaryDiagnostics.map(([, , output, connectionOutput = output]) => connectionOutput).join('\n');
  const payload = JSON.stringify(oauthCodeFields);
  const saved = await record({phase: 'completed', detail, connection: {provider: 'rest', label: detail}, payload, oauth: oauthCodeFields});
  const persisted = JSON.parse(await readFile(join(directory, 'execution-events.jsonl'), 'utf8'));
  const expectedOAuth = {...oauthCodeFields, user_code: '[redacted]', userCode: '[redacted]', 'user-code': '[redacted]'};
  for (const entry of [persisted, saved]) {
    assert.equal(entry.detail, expected);
    assert.equal(entry.connection.label, connectionExpected);
    assert.equal(entry.payload, JSON.stringify(expectedOAuth));
    assert.deepEqual({...entry.oauth}, expectedOAuth);
  }
});

test('journal fails before mutation when evidence cannot be persisted safely', async t => {
  if (process.platform === 'win32') return t.skip('POSIX symlink protection');
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-symlink-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const target = join(directory, 'untouched');
  await writeFile(target, 'unchanged');
  await symlink(target, join(directory, 'execution-events.jsonl'));
  const record = createExecutionJournal({ directory, metadata: {} });
  await assert.rejects(record({ phase: 'intent' }));
  assert.equal(await readFile(target, 'utf8'), 'unchanged');
});

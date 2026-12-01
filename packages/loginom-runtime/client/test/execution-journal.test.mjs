import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExecutionJournal } from '../lib/execution-journal.mjs';
import {createRedactor} from '../lib/redact.mjs';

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

test('a cancelled append to a stalled journal does not hold the process exit', async t => {
  if (process.platform === 'win32') return t.skip('POSIX FIFO');
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-fifo-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  // A FIFO without a reader blocks open() like an unresponsive disk.
  assert.equal(spawnSync('mkfifo', [join(directory, 'execution-events.jsonl')]).status, 0);
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    const { createExecutionJournal } = await import(${JSON.stringify(new URL('../lib/execution-journal.mjs', import.meta.url).href)});
    const record = createExecutionJournal({ directory: ${JSON.stringify(directory)}, metadata: {} });
    const controller = new AbortController();
    const writing = record({ phase: 'native_connection_timeline' }, { signal: controller.signal });
    // The caller stops waiting at its deadline, then exits with the cleanup failure.
    await Promise.race([writing, new Promise(resolve => setTimeout(resolve, 100))]).catch(() => {});
    controller.abort();
    process.exit(1);
  `], { stdio: 'ignore' });
  const outcome = await once(child, 'exit', { signal: AbortSignal.timeout(5000) })
    .catch(error => { child.kill('SIGKILL'); return error.code; });
  assert.deepEqual(outcome, [1, null], 'the exit must not wait for a stalled journal request');
});

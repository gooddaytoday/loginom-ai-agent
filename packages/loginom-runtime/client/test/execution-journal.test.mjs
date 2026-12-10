import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createExecutionJournal, journalCopy } from '../lib/execution-journal.mjs';
import {createRedactor} from '../lib/redact.mjs';

test('JSON business text retains its exact whitespace in durable evidence and ACK',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'dock-json-text-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{}});
 const value=' {\n  "args": {"Code": "CHK12", "Route": "west"},\n  "message": "quoted \\\" space ",\n  "ui": {"messages": [{"text": "business text"}]},\n  "method": "GET"\n}\n';
 const saved=await record({phase:'node_phase_completed',receipt:{value}});
 assert.equal(saved.receipt.value,value);
 assert.equal(JSON.parse((await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim()).receipt.value,value);
});

test('LAB-2760 journal strips UI blocker text from every receipt while keeping readback evidence',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'dock-ui-text-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const record=createExecutionJournal({directory,metadata:{}});
  const output={ui:{
    dialogs:[{ref:'window',title:'popup-title-canary',text:'popup-body-canary',
      error_toast:{kind:'error',caption:'popup-title-canary',message:'popup-body-canary'}}],
    messages:[{ref:'message',text:'popup-message-canary'}],
    masks:[{ref:'mask',kind:'modal_background',text:'popup-mask-canary'}],
    elements:[{ref:'message',label:'popup-message-canary',signature:{label:'popup-message-canary',dialog_ref:'window'}},
      {ref:'field',label:'Field',value:'business readback'}],
  },wizard:{root_ref:'owner'}};
  for(const [status,phase] of [['SUCCEEDED','node_step_completed'],['AMBIGUOUS','browser_recovery_receipt'],
    ['NOT_APPLIED','node_observation_context_refused']]){
    const receipt={status,output};
    const event={phase,receipt,nested:{outcome:JSON.stringify(receipt)}};
    const ack=await record(event);
    assert.deepEqual(Object.fromEntries(Object.keys(event).map(key=>[key,ack[key]])),{...journalCopy(event)});
    assert.equal(ack.receipt.status,status);
    assert.deepEqual(JSON.parse(ack.nested.outcome),JSON.parse(JSON.stringify(ack.receipt)));
    assert.equal(ack.receipt.output.ui.dialogs[0].ref,'window');
    assert.equal(ack.receipt.output.ui.masks[0].kind,'modal_background');
    assert.equal(ack.receipt.output.ui.elements[1].value,'business readback');
    assert.equal(ack.receipt.output.wizard.root_ref,'owner');
  }
  const saved=await readFile(join(directory,'execution-events.jsonl'),'utf8');
  assert.doesNotMatch(saved,/popup-(?:title|body|message|mask)-canary/);
  assert.equal(output.ui.dialogs[0].title,'popup-title-canary');
});

test('calculator dialog text is omitted from the rollback proof and propagated error',async t=>{
  const directory=await mkdtemp(join(tmpdir(),'calculator-proof-journal-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const record=createExecutionJournal({directory,metadata:{},redactor:createRedactor([],{sanitizeNativeErrors:true})});
  const message='calculator-dialog-canary',code='WIZARD_CALCULATOR_VALIDATION_FAILED';
  const validation_receipt={
    error:{code,message},
    output:{wizard:{calculator_validation:{source:'loginom_calculator_preview_error_dialog',field_name:'Expr1',message}}},
    trace:['wizard_calculator_preview_error_dismissed','wizard_calculator_validation_failed'].map(event=>({event,root_ref:'owner',message})),
  };
  const refusal={phase:'node_phase_refused',receipt:{proof:{validation_receipt}}};
  const saved=await record(refusal);
  assert.deepEqual(saved.receipt,journalCopy(refusal).receipt);
  assert.equal(saved.receipt.proof.validation_receipt.error.code,code);
  assert.equal(saved.receipt.proof.validation_receipt.output.wizard.calculator_validation.field_name,'Expr1');
  assert.equal(saved.receipt.proof.validation_receipt.trace[1].root_ref,'owner');
  const outcome={error:{code:'NODE_APPLY_STOPPED',message:'Node procedure refused: '+message,cause:{code,message}}};
  await record({phase:'completed',outcome});
  const inline=await record({phase:'node_step_completed',outcome:{
    error:{code,message:'Unknown MID'},
    output:{wizard:{calculator_validation:{source:'loginom_wizard_error_tooltip',message:'Unknown MID'}}},
    trace:[{event:'wizard_calculator_validation_failed',message:'Unknown MID'}],
  }});
  assert.equal(inline.outcome.error.message,'Unknown MID');
  assert.equal(inline.outcome.trace[0].message,'Unknown MID');
  assert.doesNotMatch(await readFile(join(directory,'execution-events.jsonl'),'utf8'),/calculator-dialog-canary/);
  assert.equal(validation_receipt.trace[1].message,message);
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

test('journal masks browser cookie arrays and URL sessions while keeping its Dock ID', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-session-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const record = createExecutionJournal({ directory, metadata: { sessionId: 'fixture-dock-id' } });
  const cookie = 'fixture-cookie-"quoted"';
  const session = 'fixture-browser-session';
  const payload = {
    cookies: [{name:'LGSID', value:cookie}],
    url: 'https://app.loginom.ai/app/api/users/42/profile?sessionid=' + session + '&view=tree',
    message: 'cleared cookies: 3 entries',
  };
  const escaped = JSON.stringify({
    cookies: [{name:'LGSID', value:encodeURIComponent(cookie)}],
    url: 'https://app.loginom.ai/app/?%73id=' + encodeURIComponent(session+' "quoted"') + '&view=tree',
  });
  await record({phase:'node_step_completed', payload, escaped});
  const bytes = await readFile(join(directory,'execution-events.jsonl'), 'utf8');
  const entry = JSON.parse(bytes);
  assert.equal(entry.session_id,'fixture-dock-id');
  assert.equal(entry.payload.cookies,'[redacted]');
  assert.equal(entry.payload.url,'https://app.loginom.ai/app/api/users/42/profile?sessionid=%5Bredacted%5D&view=tree');
  assert.equal(entry.payload.message,'cleared cookies: 3 entries');
  assert.deepEqual(JSON.parse(entry.escaped),{
    cookies:'[redacted]', url:'https://app.loginom.ai/app/?%73id=%5Bredacted%5D&view=tree',
  });
  assert.doesNotMatch(bytes,/fixture-cookie-|fixture-browser-session/);
});

test('acknowledgement copy uses the secrets known when its record was written', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-journal-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const record = createExecutionJournal({ directory, metadata: {} });
  const event = { phase: 'prepared', detail: 'example word' };
  const [before] = await Promise.all([record(event), record({ phase: 'other', secret: 'example word' })]);
  const after = await record(event);
  assert.equal(journalCopy(event, before).detail, 'example word');
  assert.equal(journalCopy(event, after).detail, '[redacted]');
  before.detail = 'altered';
  assert.equal(journalCopy(event, before).detail, 'example word');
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

test('a stalled journal does not delay a write to another journal', { skip: process.platform === 'win32' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-concurrent-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const blockedDirectory = join(directory, 'blocked');
  await mkdir(blockedDirectory);
  assert.equal(spawnSync('mkfifo', [join(blockedDirectory, 'execution-events.jsonl')]).status, 0);
  const blocked = createExecutionJournal({ directory: blockedDirectory, metadata: {} });
  const healthy = createExecutionJournal({ directory, metadata: {} });
  const controller = new AbortController();
  const deadline = AbortSignal.timeout(5000);
  await healthy({ phase: 'before' }, { signal: deadline });
  const refused = assert.rejects(blocked({ phase: 'blocked' }, { signal: controller.signal }), { name: 'AbortError' });
  try {
    await healthy({ phase: 'during' }, { signal: deadline });
  } finally {
    controller.abort();
    await refused;
  }
  await healthy({ phase: 'after' }, { signal: deadline, terminal: true });
  const contents = await readFile(join(directory, 'execution-events.jsonl'), 'utf8');
  assert.deepEqual(contents.trim().split('\n').map(line => JSON.parse(line).phase), ['before', 'during', 'after']);
});

async function fifoOpenPending(pid) {
  const task = `/proc/${pid}/task`;
  const threads = await readdir(task);
  const waitPoints = await Promise.all(threads.map(tid => readFile(join(task, tid, 'wchan'), 'utf8').catch(error => {
    if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
  })));
  return waitPoints.includes('wait_for_partner');
}

for (const duringStartup of [false, true]) test(
  `a journal writer exits after its runtime is killed ${duringStartup ? 'during writer startup' : 'during a stalled append'}`,
  { skip: process.platform !== 'linux' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-orphan-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const journal = join(directory, 'execution-events.jsonl');
  assert.equal(spawnSync('mkfifo', [journal]).status, 0);
  const marker = join(directory, 'startup-listening');
  const env = { ...process.env };
  if (duringStartup) {
    const preload = join(directory, 'wait-for-disconnect.mjs');
    const writerEntry = fileURLToPath(new URL('../lib/audit-file-writer.mjs', import.meta.url));
    await writeFile(preload, `
      import { once } from 'node:events';
      import { writeFileSync } from 'node:fs';
      if (process.argv[1] === ${JSON.stringify(writerEntry)}) {
        const disconnected = once(process, 'disconnect');
        writeFileSync(${JSON.stringify(marker)}, '');
        await disconnected;
      }
    `);
    env.NODE_OPTIONS = '--import=' + pathToFileURL(preload).href;
  }
  const runtime = spawn(process.execPath, ['--input-type=module', '-e', `
    const { createExecutionJournal } = await import(${JSON.stringify(new URL('../lib/execution-journal.mjs', import.meta.url).href)});
    const record = createExecutionJournal({ directory: ${JSON.stringify(directory)}, metadata: {} });
    const keepAlive = setInterval(() => {}, 1000);
    await record({ phase: 'native_connection_timeline' }, { signal: new AbortController().signal });
    clearInterval(keepAlive);
  `], { stdio: ['ignore', 'ignore', 'inherit'], env });
  const exited = once(runtime, 'exit');
  let writerPid;
  try {
    const startup = AbortSignal.timeout(5000);
    while (!writerPid) {
      const children = await readFile(`/proc/${runtime.pid}/task/${runtime.pid}/children`, 'utf8');
      writerPid = Number(children.trim().split(/\s+/)[0]);
      if (!writerPid) await delay(10, undefined, { signal: startup });
    }
    const ready = duringStartup ? () => stat(marker).then(() => true, error => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    }) : () => fifoOpenPending(writerPid);
    while (!await ready()) await delay(10, undefined, { signal: startup });
    runtime.kill('SIGKILL');
    assert.deepEqual(await exited, [null, 'SIGKILL']);
    const deadline = AbortSignal.timeout(5000);
    while (true) {
      const status = await readFile(`/proc/${writerPid}/status`, 'utf8').catch(error => {
        if (!['ENOENT', 'ESRCH'].includes(error.code)) throw error;
      });
      if (!status || /^State:\s+Z/m.test(status)) {
        writerPid = undefined;
        return;
      }
      assert.equal(deadline.aborted, false, 'the writer is still running after its runtime exited');
      await delay(10);
    }
  } finally {
    if (runtime.kill('SIGKILL')) await exited;
    // Clean up any orphan left by a failing implementation.
    if (writerPid) {
      try { process.kill(writerPid, 'SIGKILL'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
});

test('an append started before close cannot stall runtime exit', { skip: process.platform !== 'linux' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'dock-execution-before-close-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  assert.equal(spawnSync('mkfifo', [join(directory, 'execution-events.jsonl')]).status, 0);
  const runtime = spawn(process.execPath, ['--input-type=module', '-e', `
    const { createExecutionJournal } = await import(${JSON.stringify(new URL('../lib/execution-journal.mjs', import.meta.url).href)});
    const record = createExecutionJournal({ directory: ${JSON.stringify(directory)}, metadata: {} });
    process.once('message', () => process.exit(0));
    void record({ phase: 'intent' }).catch(() => {});
  `], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const exited = once(runtime, 'exit');
  try {
    const startup = AbortSignal.timeout(5000);
    while (true) {
      const tasks = `/proc/${runtime.pid}/task/${runtime.pid}/children`;
      const children = (await readFile(tasks, 'utf8')).trim().split(/\s+/).filter(Boolean);
      if ((await Promise.all([runtime.pid, ...children].map(fifoOpenPending))).some(Boolean)) break;
      await delay(10, undefined, { signal: startup });
    }
    const stopped = once(runtime, 'exit', { signal: AbortSignal.timeout(5000) });
    runtime.send('exit');
    const outcome = await stopped.catch(error => error.code);
    assert.deepEqual(outcome, [0, null], 'an already pending journal write blocked forced runtime exit');
  } finally {
    if (runtime.kill('SIGKILL')) await exited;
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createJavascriptSourceReader,javascriptSourceDeliveryRefusal,javascriptSourceIdentity,prepareJavascriptSourceDelivery} from '../lib/javascript-source-read.mjs';
import {createRedactor} from '../lib/redact.mjs';
import {javascriptSourceOwner,sourceFixture} from './support/javascript-source-fixture.mjs';
const owner=javascriptSourceOwner;
export function readerFixture(source,options={}) {
 const browser=sourceFixture(source),events=[],calls=[];
 const adapter={open:async()=>{calls.push('open');return browser.capture();},read:async held=>{calls.push('read');return {...browser.read(held),settings:{mode:'code'}};},discard:async()=>{calls.push('discard');return {closed:true,owner};}};
 const reader=createJavascriptSourceReader({owner,deadline:Date.now()+60000,adapter,record:async e=>{events.push(e);return e;},redactor:createRedactor(),...options});
 return {browser,events,calls,adapter,reader};
}
async function collect(f) {
 let request={owner},source='',count=0;
 do {const {receipt}=await f.reader.read(request);assert.ok(Buffer.byteLength(JSON.stringify(receipt))<=16384);assert.ok(receipt.source_text.isWellFormed());assert.equal(receipt.offset_utf8_bytes,Buffer.byteLength(source));source+=receipt.source_text;count++;request=receipt.cursor?{owner,cursor:receipt.cursor,expected_source_sha256:receipt.source_sha256}:null;}while(request);
 return {source,count};
}
test('source production procedure + serialized browser success/empty',async()=>{for(const source of ['','const value="Сумма ё😀";']){const f=readerFixture(source);assert.equal((await collect(f)).source,source);assert.deepEqual(f.calls,['open','read','read','read','discard']);assert.equal(f.reader.uncertain,false);assert.equal(f.events.at(-1).phase,'source_delivery_verified');}});
for(const source of ['😀'.repeat(8192),'\"\\\t'.repeat(7000),'x\n'.repeat(1023)+'x','const text="'+'\u0001'.repeat(4096)+'";','const text="'+'\u0001'.repeat(32754)+'";'])test('source complete escaped/Unicode delivery '+Buffer.byteLength(source),async()=>{if(source.startsWith('const'))new vm.Script(source);const f=readerFixture(source),result=await collect(f);assert.equal(result.source,source);assert.ok(result.count>=(Buffer.byteLength(source)>4096?2:1));assert.equal(f.calls.filter(x=>x==='open').length,f.calls.filter(x=>x==='discard').length);});
for(const source of ['x'.repeat(32769),'\n'.repeat(1024),'\r','\0','\ud800','\udc00'])test('source invalid bound/characters '+JSON.stringify(source.slice(0,3)),async()=>{assert.throws(()=>javascriptSourceIdentity(source));await assert.rejects(()=>collect(readerFixture(source)));});
test('source immutable owner and foreign owner before effects',async()=>{const original={...owner},f=readerFixture('x',{owner:original});original.node_id='foreign';await assert.rejects(()=>f.reader.read({owner:original}),/owner/);assert.equal(f.calls.length,0);assert.equal((await f.reader.read({owner})).receipt.owner.node_id,'node');});
test('source cursor/digest refusal and changed source',async()=>{const f=readerFixture('abcdefgh',{chunkBytes:4}),{receipt}=await f.reader.read({owner});for(const req of [{owner,cursor:'foreign',expected_source_sha256:receipt.source_sha256},{owner,cursor:receipt.cursor,expected_source_sha256:'foreign'}])await assert.rejects(()=>f.reader.read(req),/cursor/);f.browser.setSource('abcdEfgh');await assert.rejects(()=>f.reader.read({owner,cursor:receipt.cursor,expected_source_sha256:receipt.source_sha256}),/digest/);assert.equal(f.calls.filter(x=>x==='discard').length,2);await assert.rejects(()=>f.reader.read({owner}),/uncertain/);});
test('source consumed cursor cannot replay',async()=>{const f=readerFixture('abcdefghijkl',{chunkBytes:4}),first=await f.reader.read({owner}),req={owner,cursor:first.receipt.cursor,expected_source_sha256:first.receipt.source_sha256};await f.reader.read(req);await assert.rejects(()=>f.reader.read(req),/cursor/);assert.equal(f.calls.filter(x=>x==='open').length,2);});
for(const source of ['abSECRETcd','// Bearer abcdefghijklmnop','[ 1, 2 ]'])test('source full cross-chunk redaction '+source,async()=>{const f=readerFixture(source,{chunkBytes:4,redactor:createRedactor(['SECRET'])});await assert.rejects(()=>f.reader.read({owner}),/redaction/);assert.equal(f.events.some(e=>e.phase==='source_delivery_verified'),false);assert.equal(f.calls.at(-1),'discard');});
test('source with a pwd identifier passes the write preflight and is read back unchanged',async()=>{
 for(const source of ['const pwd = InputTable.Get("p");\n','const conn = {user: "u", pwd: x};\n','if (pwd === "") f();\n',
   'const conn = {\n  user: u,\n  pwd: x,\n};\n','let pwd;\npwd = f();\n','const o = {pwd: x};\n','a(); pwd = 1;\n']) {
  prepareJavascriptSourceDelivery({source,owner,redactor:createRedactor()});
  assert.equal((await collect(readerFixture(source))).source,source);
 }
});
test('source JSON-like chunk refused though whole valid JS unchanged',async()=>{const source='aaaaaaa;[ 1, 2 ]';new vm.Script(source);const redactor=createRedactor();assert.equal(redactor.redact({source_text:source}).source_text,source);const f=readerFixture(source,{chunkBytes:8,redactor});await assert.rejects(()=>f.reader.read({owner}),/structured redaction/);assert.equal(f.events.some(e=>e.phase==='source_delivery_verified'),false);});
for(const fault of ['open','read','discard','open-ack','close-ack','delivery-ack'])test('source lost reply/ACK '+fault,async()=>{const f=readerFixture('x');if(['open','read','discard'].includes(fault))f.adapter[fault]=async()=>{f.calls.push(fault);throw Error('lost reply');};const reader=createJavascriptSourceReader({owner,deadline:Date.now()+60000,adapter:f.adapter,redactor:createRedactor(),record:async e=>e.phase===({'open-ack':'source_open_settled','close-ack':'source_discard_settled','delivery-ack':'source_delivery_verified'}[fault])?{}:e});await assert.rejects(()=>reader.read({owner}));const calls=[...f.calls];await assert.rejects(()=>reader.read({owner}),/uncertain/);assert.deepEqual(f.calls,calls);});
test('source timeout/late reply never publish/replay',async()=>{let finish;const f=readerFixture('x');f.adapter.open=()=>new Promise(resolve=>{finish=resolve;f.calls.push('open');});const reader=createJavascriptSourceReader({owner,deadline:Date.now()+30,adapter:f.adapter,redactor:createRedactor(),record:async e=>e});await assert.rejects(()=>reader.read({owner}),/timeout|deadline/);finish(f.browser.capture());await assert.rejects(()=>reader.read({owner}),/uncertain/);assert.deepEqual(f.calls,['open']);});
const changes={page:f=>f.codePage.isConnected=false,document:f=>f.environment.__loginomDockPreparationV1.document={},prepared:f=>f.environment.__loginomDockPreparationV1.id='foreign',workflow:f=>f.binding.workflow={},node:f=>f.node.FGuid='foreign',cell:f=>f.node.FCell={},root:f=>f.model.FView.el.dom={},doc:f=>f.cm.getDoc=()=>({...f.doc}),input:f=>f.cm.getInputField=()=>({...f.input}),wrapper:f=>f.wrapper.CodeMirror={...f.cm},focus:f=>f.document.activeElement={},epoch:f=>f.binding.wizardAddress.epoch++,readonly:f=>f.cm.getOption=()=>true,account:f=>f.environment.bg.app.Application.FInstance.FMainForm.FMapTree.FServerConnection.UserName='other'};
for(const [name,change] of Object.entries(changes))test('source serialized reader rejects '+name,()=>{const f=sourceFixture(),held=f.capture();change(f);assert.throws(()=>f.read(held),/Source browser/);});
test('source drift between two owned reads',async()=>{const f=readerFixture('a'),read=f.adapter.read;let count=0;f.adapter.read=async h=>{if(count++)f.browser.setSource('b');return read(h);};await assert.rejects(()=>f.reader.read({owner}),/changed during/);assert.equal(f.calls.includes('discard'),false);});
for(const change of [f=>f.processRecord.data.Status=1,f=>f.processRecord.data={...f.processRecord.data},f=>f.processRoot.childNodes.push({...f.processRecord}),f=>f.processRoot.childNodes=[]])test('source process cache refs/scalars unchanged',()=>{const f=sourceFixture(),held=f.processes({capture:true});assert.equal(f.processes({held}).unchanged,true);change(f);assert.throws(()=>f.processes({held}),/process/);});
for(const field of ['source_sha256','source_utf8_bytes','source_lf_lines','offset_utf8_bytes','chunk_utf8_bytes','chunk_sha256'])for(const mode of ['missing','altered'])test('source receipt ACK '+field+' '+mode,async()=>{
 const f=readerFixture('abc');const reader=createJavascriptSourceReader({owner,deadline:Date.now()+60000,adapter:f.adapter,redactor:createRedactor(),record:async event=>{
  if(event.phase!=='source_delivery_verified')return event;
  const ack=structuredClone(event);if(mode==='missing')delete ack.receipt[field];else ack.receipt[field]='different';return ack;
 }});await assert.rejects(()=>reader.read({owner}),/ACK/);assert.equal(reader.uncertain,true);assert.equal(f.calls.at(-1),'discard');
});
test('source redactor context expansion during final ACK prevents publication',async()=>{
 const f=readerFixture('abcdef'),redactor=createRedactor();const reader=createJavascriptSourceReader({owner,deadline:Date.now()+60000,adapter:f.adapter,redactor,record:async event=>{if(event.phase==='source_delivery_verified')redactor.prime({password:'abcdef'});return event;}});
 await assert.rejects(()=>reader.read({owner}),/redaction/);assert.equal(reader.uncertain,true);
});

test('source rejects source drift after discard intent ACK before any Close',async()=>{
 const f=readerFixture('initial');const reader=createJavascriptSourceReader({owner,deadline:Date.now()+60000,adapter:f.adapter,redactor:createRedactor(),record:async e=>{if(e.phase==='source_discard_dispatch')f.browser.setSource('changed');return e;}});
 await assert.rejects(()=>reader.read({owner}),/before discard/);assert.equal(f.calls.includes('discard'),false);
});
test('source detects mutable shared settings changed between reads',async()=>{
 const f=readerFixture('text'),settings={mode:'code'};let reads=0;f.adapter.read=async held=>{if(reads++)settings.mode='declared';return {...f.browser.read(held),settings};};
 await assert.rejects(()=>f.reader.read({owner}),/changed during/);assert.equal(f.calls.includes('discard'),false);
});

test('source durable production journal ACK binds delivered digest and chunk without raw source',async t=>{
 const {mkdtemp,readFile,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const {createExecutionJournal}=await import('../lib/execution-journal.mjs');
 const directory=await mkdtemp(join(tmpdir(),'source97-journal-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{sessionId:'source97',clientRevision:'test'}}),source='const unusualName = "Сумма ё";',f=readerFixture(source,{record});
 const {receipt}=await f.reader.read({owner});
 const {readdir}=await import('node:fs/promises');const names=await readdir(directory);
 const text=(await Promise.all(names.filter(name=>name.endsWith('.jsonl')).map(name=>readFile(join(directory,name),'utf8')))).join('\n');
 assert.ok(text.includes(receipt.source_sha256));assert.ok(text.includes('chunk_sha256'));assert.ok(!text.includes('unusualName'));assert.ok(!text.includes('source_text'));
});


test('pure source preparation uses identical UTF-8/escaped chunks before and after actual node identity',()=>{
 const source='const text="'+'\u0001'.repeat(32754)+'";';
 const before=prepareJavascriptSourceDelivery({source,owner:{...owner,node_id:null},redactor:createRedactor()});
 const longest='\u0001'.repeat(256);
 const worst={document_id:longest,workflow_id:longest,node_id:longest,operation_id:longest,ui_epoch:Number.MAX_SAFE_INTEGER};
 const after=prepareJavascriptSourceDelivery({source,owner:worst,redactor:createRedactor()});
 assert.deepEqual(before.chunks,after.chunks);assert.deepEqual(before.metadata,after.metadata);
 assert.equal(after.chunks.join(''),source);
 let offset=0;
 for(const chunk of after.chunks){
  assert.ok(chunk.isWellFormed()&&Buffer.byteLength(chunk)<=4096);
  const receipt={kind:'source',owner:worst,...after.metadata,source_text:chunk,offset_utf8_bytes:offset,
   chunk_utf8_bytes:Buffer.byteLength(chunk),cursor:'00000000-0000-4000-8000-000000000000'};
  assert.ok(Buffer.byteLength(JSON.stringify(receipt))<=16384);
  offset+=Buffer.byteLength(chunk);
 }
});

test('actual source reader delivers 32KiB escaped source under maximum escaped operation identity',async()=>{
 const source='const text="'+'\u0001'.repeat(32754)+'";',browser=sourceFixture(source);
 const bound={...owner,operation_id:'\u0001'.repeat(256),ui_epoch:Number.MAX_SAFE_INTEGER};
 const reader=createJavascriptSourceReader({owner:bound,deadline:Date.now()+60000,redactor:createRedactor(),record:async e=>e,
  adapter:{open:async()=>browser.observe({context:browser.context,owner:bound,epoch:1,capture:true}),
   read:async held=>({...browser.observe({context:browser.context,owner:bound,epoch:1,held}),settings:{mode:'code'}}),
   discard:async()=>({closed:true,owner:bound})}});
 let request={owner:bound},assembled='',count=0;
 do{
  const {receipt}=await reader.read(request);count++;
  assert.ok(Buffer.byteLength(JSON.stringify(receipt))<=16384);
  assert.equal(receipt.offset_utf8_bytes,Buffer.byteLength(assembled));assembled+=receipt.source_text;
  request=receipt.cursor?{owner:bound,cursor:receipt.cursor,expected_source_sha256:receipt.source_sha256}:null;
 }while(request);
 assert.equal(assembled,source);assert.ok(count>8);assert.equal(reader.uncertain,false);
});

test('source cancellation before first work does not open or consume the read',async()=>{
 const f=readerFixture('const value=1;'),controller=new AbortController(),reason=Error('source cancelled');controller.abort(reason);
 await assert.rejects(f.reader.read({owner},{signal:controller.signal}),error=>error===reason);
 assert.deepEqual(f.calls,[]);assert.deepEqual(f.events,[]);assert.equal(f.reader.uncertain,false);
 assert.equal((await f.reader.read({owner})).receipt.source_text,'const value=1;');
});

for(const held of ['open','read','discard'])test('source cancellation waits for known '+held+' and closes exactly once without delivery',async()=>{
 const f=readerFixture('const value=1;'),controller=new AbortController(),reason=Error('source cancelled');
 const original=f.adapter[held];let release,entered;
 const entry=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 let waiting=true;f.adapter[held]=async(...args)=>{
  assert.equal(args.at(-1).signal,undefined);
  if(waiting){waiting=false;entered();await gate;}
  return original(...args);
 };
 let settled=false;const pending=f.reader.read({owner},{signal:controller.signal}).finally(()=>{settled=true;});
 await entry;controller.abort(reason);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 release();await assert.rejects(pending,error=>error===reason);
 assert.deepEqual(f.calls,['open','read','read','read','discard']);
 assert.equal(f.events.filter(e=>e.phase==='source_discard_settled').length,1);
 assert.equal(f.events.some(e=>e.phase==='source_delivery_verified'),false);
});

test('source cancelled after open retains integrity guards before its owned Close',async()=>{
 const f=readerFixture('initial'),controller=new AbortController(),reason=Error('source cancelled'),open=f.adapter.open,read=f.adapter.read;
 f.adapter.open=async(...args)=>{const handle=await open(...args);controller.abort(reason);return handle;};
 let reads=0;f.adapter.read=async handle=>{if(reads++)f.browser.setSource('changed');return read(handle);};
 await assert.rejects(f.reader.read({owner},{signal:controller.signal}),/changed during owned read/);
 assert.equal(f.calls.includes('discard'),false);assert.equal(f.reader.uncertain,true);
});

for(const failed of ['open','read','discard'])test('source cancellation preserves unknown '+failed+' without replaying Close',async()=>{
 const f=readerFixture('initial'),controller=new AbortController(),reason=Error('source cancelled'),unknown=Error('transport unknown');
 f.adapter[failed]=async()=>{f.calls.push(failed);controller.abort(reason);throw unknown;};
 await assert.rejects(f.reader.read({owner},{signal:controller.signal}),error=>error===unknown);
 assert.equal(f.calls.filter(call=>call==='discard').length,failed==='discard'?1:0);
 assert.equal(f.reader.uncertain,true);const calls=[...f.calls];
 await assert.rejects(f.reader.read({owner}),/uncertain/);assert.deepEqual(f.calls,calls);
});

test('source cancellation during discard ACK waits for ACK without a second Close',async()=>{
 const controller=new AbortController(),reason=Error('source cancelled');let release,entered;
 const entry=new Promise(resolve=>{entered=resolve;}),gate=new Promise(resolve=>{release=resolve;});
 const f=readerFixture('initial',{record:async event=>{if(event.phase==='source_discard_settled'){entered();await gate;}return event;}});
 let settled=false;const pending=f.reader.read({owner},{signal:controller.signal}).finally(()=>{settled=true;});
 await entry;controller.abort(reason);await new Promise(resolve=>setImmediate(resolve));assert.equal(settled,false);
 release();await assert.rejects(pending,error=>error===reason);assert.equal(f.calls.filter(call=>call==='discard').length,1);
 assert.equal(f.events.some(event=>event.phase==='source_delivery_verified'),false);
});

test('source cancellation after dispatch ACK prevents the first opening gesture',async()=>{
 const controller=new AbortController(),reason=Error('source cancelled');
 const f=readerFixture('initial',{record:async event=>{if(event.phase==='source_open_dispatch')controller.abort(reason);return event;}});
 await assert.rejects(f.reader.read({owner},{signal:controller.signal}),error=>error===reason);
 assert.deepEqual(f.calls,[]);
});

test('source cancelled after opening performs cleanup-only reads without preparing secret delivery',async()=>{
 const f=readerFixture('const secret="SECRET";',{redactor:createRedactor(['SECRET'])}),controller=new AbortController(),reason=Error('source cancelled'),open=f.adapter.open;
 f.adapter.open=async(...args)=>{const handle=await open(...args);controller.abort(reason);return handle;};
 await assert.rejects(f.reader.read({owner},{signal:controller.signal}),error=>error===reason);
 assert.deepEqual(f.calls,['open','read','read','read','discard']);
 assert.equal(f.events.some(event=>event.phase==='source_delivery_verified'),false);
});

test('source cancellation during delivery ACK cannot return a prepared chunk',async()=>{
 const controller=new AbortController(),reason=Error('source cancelled');
 const f=readerFixture('initial',{record:async event=>{if(event.phase==='source_delivery_verified')controller.abort(reason);return event;}});
 await assert.rejects(f.reader.read({owner},{signal:controller.signal}),error=>error===reason);
 assert.equal(f.calls.filter(call=>call==='discard').length,1);
});

test('source pre-dispatch continuation cancellation leaves its cursor unconsumed',async()=>{
 const f=readerFixture('abcdefgh',{chunkBytes:4}),first=await f.reader.read({owner}),controller=new AbortController(),reason=Error('source cancelled');
 const next={owner,cursor:first.receipt.cursor,expected_source_sha256:first.receipt.source_sha256};controller.abort(reason);
 const calls=[...f.calls];await assert.rejects(f.reader.read(next,{signal:controller.signal}),error=>error===reason);
 assert.deepEqual(f.calls,calls);assert.equal((await f.reader.read(next)).receipt.source_text,'efgh');
});

test('source delivery preserves operators and non-secret query text byte for byte',()=>{
 const source="if(row.ok&&row.kind==='A') return flags&mask===0 ? '?q=a%20b&x=1,2' : 'https://example.test/?q=a%20b&x=1,2';";
 const redactor=createRedactor();
 assert.equal(redactor.text(source),source);
 assert.equal(redactor.text('?q=a%20b&x=1,2'),'?q=a%20b&x=1,2');
 assert.equal(prepareJavascriptSourceDelivery({source,owner,redactor}).chunks.join(''),source);
});

test('Dock replies keep access and refresh fields; only service logs mask OAuth pairs',()=>{
 const reply=[{node:'Import',access:'Full',refresh:'Manual'},'Full table import, Manual mode'];
 assert.equal(JSON.stringify(createRedactor().redact(reply)),JSON.stringify(reply));
 const logs=createRedactor([],{logQueries:true});
 assert.equal(JSON.stringify(logs.redact({access:'fixture-access',refresh:'fixture-refresh'})),'{"access":"[redacted]","refresh":"[redacted]"}');
});

test('a source refused for key-like names tells which lines to rename and never repeats the value',()=>{
 const redactor=createRedactor(),source='const total = 1;\nconst monthKey = row.a;\nlet sessionToken = "s3cr3t-value";\n';
 assert.throws(()=>prepareJavascriptSourceDelivery({source,owner,redactor}),/redaction refused/);
 const error=javascriptSourceDeliveryRefusal(source,redactor);
 assert.match(error.message,/^JavaScript source delivery preflight refused/);
 assert.match(error.message,/line 2 \(monthKey\), line 3 \(sessionToken\)/);assert.match(error.message,/[Rr]ename/);
 assert.doesNotMatch(error.message,/s3cr3t|row\.a/);assert.equal(redactor.text(error.message),error.message);
 assert.deepEqual(error.nodePhaseRefusal,{phase:'source',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true});
 assert.equal(javascriptSourceDeliveryRefusal('const a = 1;',redactor).message,'JavaScript source delivery preflight refused');
});

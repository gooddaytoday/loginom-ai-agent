import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createExecutionJournal } from '../lib/execution-journal.mjs';
import { createNodeProcedure } from '../lib/node-procedure.mjs';
import { closePreparedWizard } from '../lib/node-wizard-close.mjs';
import { validateTextImportRequest } from '../lib/text-import-procedure.mjs';
import { readImportDefinitionPages, readOutputDefinitionPages } from '../lib/import-definition-pages.mjs';

test('Reform numbered cache dropdown remains a bounded owned portal',async()=>{
 for(const suffix of ['', '-1']){
  const base='MF;TF-1;WizrdMCF',state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:{prefix:'MF;TF-1',tab_tid:'tab'},dom_epoch:{document:'doc'},scan:{complete:true},
   wizard:{status:'observed',stage:'field_parameters',root_tid:base,root_ref:'wizard'},
   ui:{elements:[{tid:base+';ReformColumnsWizard;pedDataSourceCachingMethod;ValueControl;boundlist'+suffix,ref:'choices'}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
  let clock=1;const roots=[];
  const channel=createNodeProcedure({operation:{id:'cache',action:{action_key:'node.apply',revision:'1'},deadline:10000,checkpoint:{document_id:'doc',workflow_ref:state.workflow_ref}},targetOrigin:state.origin,targetBuild:state.loginom_build,
   now:()=>clock++,record:async e=>structuredClone(e),execute:async code=>{
    if(!code.includes('"discover_roots":true'))roots.push(/"root_ref":"([^"]+)"/.exec(code)?.[1]);
    return {status:'SUCCEEDED',output:structuredClone(state)};
   }});
  await channel.observe({condition:'cache portal',ready:()=>true});assert.deepEqual(roots,['choices']);
 }
});

test('input definition rediscovery retains its native owner and original deadline without gestures',async()=>{
 for(const fault of [null,'root','stage','port','node','dialog','expired']) {
  let time=1,mutations=0;
  const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
  const node={document_id:'doc',workflow_id:'wf',node_id:'node'};
  const operation={id:'definition',deadline:30000,action:{action_key:'node.apply',revision:'1'}};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
   prepared_node_context:{...node,input_port:{index:0},verified:true,surface:'wizard',tid:'MF;TF-1;WizrdMCF'},
   wizard:{status:'observed',root_ref:'wizard',root_tid:'MF;TF-1;WizrdMCF',stage:'input_mapping',output_columns:{fields:[],page:{status:'unverified_definition_page',offset:0,limit:8}}},
   ui:{elements:[],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}};
  const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:workflow,node},targetOrigin:state.origin,targetBuild:state.loginom_build,
   now:()=>time,monotonicNow:()=>time,wait:async ms=>{time+=ms;
    if(time<25000)return;
    if(fault==='root')state.wizard.root_ref='other';
    if(fault==='stage')state.wizard.stage='output_mapping';
    if(fault==='port')state.prepared_node_context.input_port={index:1};
    if(fault==='node')state.prepared_node_context.node_id='other';
    if(fault==='dialog')state.ui.dialogs=[{ref:'foreign'}];
    if(fault!=='expired')state.wizard.output_columns={fields:[{index:0,status:'observed',name:'OrderID'}],page:{status:'complete_definition_page',schema_id:'schema',offset:0,limit:8,total_columns:1,returned:1,next_offset:null}};
   },record:async e=>structuredClone(e),execute:async code=>{assert.equal(typeof code,'string');return {status:'SUCCEEDED',output:structuredClone(state)};},wrapMutation:()=>{mutations++;}});
  const run=()=>readOutputDefinitionPages(channel,{expectedCount:1});
  if(fault)await assert.rejects(run());else{assert.equal((await run()).definition_complete,true);assert.ok(time>=25000);}
  assert.equal(operation.deadline,30000);assert.ok(time<=30000);assert.equal(mutations,0);
 }
});

function fixture({ journal, recordFailure, onRecord, executeFailure, changedDocument, foreignReceipt, movingEpoch, dialogsAtRead, readRefusal, onRead, wait = async () => {}, staleReads = 0, staleEffect = false, loadingSamples = 0, maxSteps = 8, signal, sharedOperation, now = () => 1, monotonicNow } = {}) {
  const events = [], records = []; let reads = 0;
  const operation = sharedOperation ?? { id: 'parent', action: { action_key: 'node.import.configure', revision: '1' },
    deadline: 10000, checkpoint: { workflow_ref: { prefix: 'MF;TF-1', tab_tid: 'tab' }, document_id: 'doc' } };
  const state = { origin: 'http://example.test', loginom_build: '7.4.2', workflow_ref: operation.checkpoint.workflow_ref,
    dom_epoch: { document: changedDocument ? 'foreign' : 'doc', revision: 1 }, scan: { complete: true }, wizard: staleReads ? {status:'observed',root_ref:'ui-root',root_tid:'Wizard'} : { status: 'absent' },
    ui: { masks: [], dialogs: [], truncated: { elements: false, masks: false, dialogs: false },
      elements: [{ ref: 'ui-button', allowed_actions: ['click'] }] } };
  const channel = createNodeProcedure({ operation, maxSteps, signal, now, monotonicNow, wait,
    targetOrigin: 'http://example.test', targetBuild: '7.4.2',
    record: async entry => { events.push(entry.phase); if (recordFailure && entry.phase === recordFailure) throw new Error('disk failure'); records.push(entry); await onRecord?.(entry); return journal ? journal(entry) : structuredClone(entry); },
    wrapMutation: (code, options) => { events.push('wrapped'); return { code, options }; },
    execute: async (code, options) => {
      if (typeof code === 'string') { reads++;
        onRead?.(options);
        const refusal=readRefusal?.(reads);if(refusal)return refusal;
        if(reads%2===0 && reads<=staleReads*2)return {status:'NOT_APPLIED',action_key:'workspace.observe',phase:'observing',effect_possible:staleEffect,cleanup_complete:true,error:{code:'UI_ROOT_STALE'}};
        const output = structuredClone(state);
        if(staleReads && reads%2===1){output.observation_kind='roots';output.ui.truncated.dialogs=true;output.ui.truncated.masks=true;}
        if (movingEpoch) output.dom_epoch.revision = reads; if (dialogsAtRead) output.ui.dialogs = dialogsAtRead(reads); if (reads <= loadingSamples) output.ui.masks = [{ kind: 'busy' }]; return { status: 'SUCCEEDED', output }; }
      events.push('mutated'); if (executeFailure) throw new Error('transport');
      return { status: 'SUCCEEDED', operation_id: foreignReceipt ? 'foreign' : code.options.id, action_key: 'ui.act', cleanup_complete: true, effect_possible: true, output: state };
    } });
  return { channel, operation, events, records, state };
}
// D67: the journal masks `MonthKey = 202612` as a key assignment, so the prepared step matches its masked copy.
for(const changed of [false,true])test('a formula that contains a masked known secret '+(changed?'still requires its own journal record':'reaches the browser unmasked'),async t=>{
  const directory=await mkdtemp(join(tmpdir(),'node-procedure-key-'));t.after(()=>rm(directory,{recursive:true,force:true}));
  const text='IF(Code = "known-value" and SaleDate < Expr.Cutoff, DayNet, 0)',record=createExecutionJournal({directory,metadata:{},knownSecrets:['known-value']});
  const f=fixture({journal:async entry=>{
    const saved=await record(entry);
    if(changed&&entry.phase==='node_step_prepared')saved.action.text='IF(Code = "[redacted]", 0, 0)';
    return saved;
  }});
  f.state.ui.elements[0].allowed_actions=['replace_expression'];
  await f.channel.observe({condition:'editor usable',ready:()=>true});
  const step=f.channel.act({verb:'replace_expression',ref:'ui-button',text});
  if(changed){await assert.rejects(step,/not durably preserved/);assert.ok(!f.events.includes('mutated'));return;}
  await step;
  assert.ok(f.events.includes('mutated'));
  assert.equal(f.records.find(r=>r.phase==='node_step_prepared').action.text,text);
  assert.match(await readFile(join(directory,'execution-events.jsonl'),'utf8'),/Code = \\"\[redacted\]/);
});
test('a disappearing read root permits at most two rediscoveries without gestures',async()=>{
  for(const staleReads of [1,2,3]) {
    const f=fixture({staleReads});
    const read=()=>f.channel.observe({condition:'dialog closed',ready:()=>true});
    if(staleReads<3)await read();else await assert.rejects(read(),/observation is incomplete/);
    assert.equal(f.records.filter(r=>r.phase==='node_observation_root_refreshed').length,Math.min(2,staleReads));
    assert.ok(!f.events.includes('mutated'));
  }
  for(const config of [{staleReads:1,staleEffect:true},{staleReads:1,changedDocument:true}]) {
    const f=fixture(config);await assert.rejects(f.channel.observe({condition:'dialog closed',ready:()=>true}));
    assert.ok(!f.events.includes('node_observation_root_refreshed'));
  }
});
const timedScanRefusal = (action_key='workspace.observe') => ({status:'NOT_APPLIED',action_key,phase:'observing',effect_possible:false,cleanup_complete:true,
 error:{code:'UI_SCAN_LIMIT'},output:{observation_required:true,scan:{complete:false,limit_exceeded:true}},trace:[{event:'ui_scan_limit',limit_kind:'time',scan_stage:'controls'}]});
for(const failedRead of [1,2])test('a transient time scan refusal rediscoveries safely at read '+failedRead,async()=>{
 const f=fixture({readRefusal:n=>n===failedRead?timedScanRefusal():undefined});
 await f.channel.observe({condition:'field settled',ready:()=>true});
 assert.equal(f.records.filter(r=>r.phase==='node_observation_scan_retried').length,1);
 assert.ok(!f.events.includes('mutated'));
 await f.channel.act({verb:'click',ref:'ui-button'});assert.equal(f.events.filter(e=>e==='mutated').length,1);
});
test('a time scan refusal resets consecutive identity confirmation',async()=>{
 const f=fixture({readRefusal:n=>n===4?timedScanRefusal():undefined});
 await f.channel.observe({condition:'field settled',ready:()=>true,confirmIdentity:()=>({node:'same'})});
 assert.equal(f.records.filter(r=>r.phase==='node_observation_sample').length,3);
});
for(const [name,alter] of Object.entries({work:r=>{r.trace[0].limit_kind='work'},elements:r=>{r.trace[0].limit_kind='elements'},traversal:r=>{r.trace[0].limit_kind='traversal'},unknown:r=>{r.trace=[]},effect:r=>{r.effect_possible=true},cleanup:r=>{r.cleanup_complete=false},gesture:r=>{r.trace.push({event:'ui_gesture_applied'})},precondition:r=>{r.trace.push({event:'ui_preconditions_verified'})}}))test('scan retry rejects '+name,async()=>{
 const refusal=timedScanRefusal();alter(refusal);
 const f=fixture({readRefusal:n=>n===2?refusal:undefined});await assert.rejects(f.channel.observe({condition:'field settled',ready:()=>true}));
 assert.ok(!f.events.includes('node_observation_scan_retried'));assert.ok(!f.events.includes('mutated'));
});
test('persistent time scan failures consume the original observation deadline and leave no usable refs',async()=>{
 let time=1,reads=0;const f=fixture({now:()=>time,monotonicNow:()=>time,wait:async ms=>{time+=ms},readRefusal:()=>{reads++;time+=600;return timedScanRefusal()}});
 const deadline=f.operation.deadline;
 await assert.rejects(f.channel.observe({condition:'field settled',ready:()=>true,timeoutMs:1500}),/readiness timeout/);
 assert.equal(f.operation.deadline,deadline);assert.ok(reads<=3);
 await assert.rejects(f.channel.act({verb:'click',ref:'ui-button'}),/fresh internal observation/);
});
test('a foreign document after a retried scan never authorizes a gesture',async()=>{
 const f=fixture({changedDocument:true,readRefusal:n=>n===1?timedScanRefusal():undefined});
 await assert.rejects(f.channel.observe({condition:'field settled',ready:()=>true}),/document or workflow changed/);
 assert.ok(!f.events.includes('mutated'));
});
test('durable internal preparation precedes mutation; next action requires fresh observation', async () => {
  const f = fixture(); await f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') }); await f.channel.act({ verb: 'click', ref: 'ui-button' });
  assert.deepEqual(f.events.filter(x => x !== 'node_observation_sample'), ['node_observation_completed', 'node_step_prepared', 'wrapped', 'mutated', 'node_step_completed']);
  assert.equal(f.records.find(r => r.phase === 'node_step_prepared').internal_operation_id, 'parent:n2');
  assert.match(f.records.find(r => r.phase === 'node_step_prepared').observation_sha256, /^[a-f0-9]{64}$/);
  await assert.rejects(f.channel.act({ verb: 'click', ref: 'ui-button' }), /fresh internal observation/);
});
test('journal failure prevents mutation', async () => {
  const f = fixture({ recordFailure: 'node_step_prepared' }); await f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') });
  await assert.rejects(f.channel.act({ verb: 'click', ref: 'ui-button' }), /disk failure/);
  assert.ok(!f.events.includes('mutated'));
});

for(const fault of [null,'missing verification','missing acknowledgement','foreign acknowledgement'])
  test('batch readback requires proof and its journal acknowledgement: '+fault,async()=>{
    const workflow={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
    const node={document_id:'doc',workflow_id:'wf',node_id:'node'};
    const preparedNodeContext={document_id:'doc',workflow_ref:workflow,node};
    const fields=['delimiter','null_marker'];
    const refOf=name=>'ui-'+name.replace('_','-');
    const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:workflow,
      dom_epoch:{document:'dom',revision:1},scan:{complete:true},prepared_node_context:{...node,verified:true,surface:'wizard'},
      wizard:{status:'observed',stage:'text_import_format',root_ref:'ui-root',owner_context:{status:'observed'},
        settings:{fields:Object.fromEntries(fields.map(name=>[name,{status:'observed',input_ref:refOf(name),owner_ref:'ui-owner-'+name}]))}},
      ui:{dialogs:[],masks:[],truncated:{dialogs:false,masks:false},
        elements:[{ref:'ui-next',allowed_actions:['click']},...fields.map(name=>({ref:refOf(name),allowed_actions:['set_wizard_field'],
          wizard_field:{name,scope:'import_format',root_ref:'ui-root',owner_ref:'ui-owner-'+name}}))]}};
    let reads=0,gestures=0;
    const channel=createNodeProcedure({operation:{id:'batch',deadline:10000,action:{action_key:'node.apply',revision:'1'}},
      preparedNodeContext,targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>1,
      wrapMutation:(_,ref)=>ref,execute:async ref=>{
        if(typeof ref==='string'){reads++;return {status:'SUCCEEDED',output:structuredClone(state)};}
        gestures++;
        return {status:'SUCCEEDED',operation_id:ref.id,action_key:'ui.act',cleanup_complete:true,effect_possible:true,
          output:structuredClone(state),trace:fault==='missing verification'?[]:[{event:'wizard_fields_verified'}]};
      },record:async event=>{
        const ack=structuredClone(event);
        if(ack.phase==='node_step_completed'&&gestures===1){
          if(fault==='missing acknowledgement')delete ack.outcome.output;
          if(fault==='foreign acknowledgement')ack.outcome.operation_id='foreign';
        }
        return ack;
      }});
    const observe=()=>channel.observe({condition:'wizard ready',ready:()=>true});
    const next=()=>channel.act({verb:'click',ref:'ui-next'});
    await observe();
    const initialReads=reads;
    const batch=channel.act({verb:'set_wizard_fields',fields:fields.map((name,i)=>({ref:refOf(name),text:i?'?':';'}))});
    if(fault){
      await assert.rejects(batch,/durable completion receipt/);
      await assert.rejects(next(),/fresh internal observation/);
      assert.equal(gestures,1);
      assert.equal(reads,initialReads);
      await observe();
    }else await batch;
    const readsBeforeNext=reads;
    await next();
    assert.equal(gestures,2);
    assert.equal(readsBeforeNext>initialReads,!!fault);
    assert.equal(reads,readsBeforeNext);
  });
test('transport uncertainty retains unresolved cleanup', async () => {
  const f = fixture({ executeFailure: true }); await f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') });
  await assert.rejects(f.channel.act({ verb: 'click', ref: 'ui-button' }), /transport/);
  assert.equal(f.operation.transportUncertain, true); assert.equal(f.operation.cleanupConfirmed, false);
});
test('document replacement rejects identical-looking refs', async () => {
  const f = fixture({ changedDocument: true }); await assert.rejects(f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') }), /document or workflow changed/);
  assert.ok(!f.events.includes('mutated'));
});
test('step budget cannot be bypassed with additional observations', async () => {
  const f = fixture({ maxSteps: 1 }); await f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') });
  await assert.rejects(f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') }), /budget exhausted/);
  await assert.rejects(f.channel.act({ verb: 'click', ref: 'ui-button' }), /budget exhausted/);
});
const request = () => ({ source: { source_path: '/user/input.csv', encoding: 'UTF-8 (65001)', rows_to_skip: 0, first_line_as_title: true },
  format: { delimiter: ';', decimal_separator: '.', null_marker: '?', text_qualifier: '"' },
  columns: [{ name: 'Count', label: 'Count', type: 'integer', data_kind: 'Непрерывный', used: true }] });
test('typed request admits different values without a scenario recipe', () => { validateTextImportRequest(request()); });
for (const path of ['/user/*.csv', '/user/a.csv|/user/b.csv', '/user/../input.csv', 'https://host/a', '/user/a%2fb']) {
  test('rejects nonliteral source ' + path, () => { const p = request(); p.source.source_path = path; assert.throws(() => validateTextImportRequest(p), /storage path/); });
}
test('rejects unknown steps, duplicate schema and unsupported column count', () => {
  const p = request(); p.steps = []; assert.throws(() => validateTextImportRequest(p), /Unexpected/); delete p.steps;
  p.columns.push({ ...p.columns[0] }); assert.throws(() => validateTextImportRequest(p), /Duplicate/);
  p.columns = Array.from({ length: 9 }, (_, i) => ({ ...p.columns[0], name: 'C' + i })); assert.throws(() => validateTextImportRequest(p), /1–8/);
});

test('bounded observation waits for loading without permitting a masked mutation', async () => {
  const f = fixture({ loadingSamples: 6 }); await f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') });
  assert.ok(f.records.filter(r => r.phase === 'node_observation_sample').length >= 4);
  await f.channel.act({ verb: 'click', ref: 'ui-button' });
});
test('ready condition completes without redundant identical snapshots', async () => {
  const f = fixture(); await f.channel.observe({ condition: 'button usable', ready: () => true });
  assert.equal(f.records.filter(r => r.phase === 'node_observation_sample').length, 1);
});
for(const delayedPhase of ['node_observation_sample','node_observation_completed'])test('Table nulls observed at 172.8 ms survives late '+delayedPhase+' acknowledgement',async()=>{
  let clock=0,started=0,delayed=false;
  const f=fixture({now:()=>clock,onRead:()=>{clock+=86.4},
    onRecord:r=>{
      if(r.phase===delayedPhase&&r.readiness.condition==='Table nulls enabled'){
        assert.equal(r.readiness.satisfied,true);
        clock=started+15069;delayed=true;
      }
    }});
  f.operation.deadline=600000;
  f.operation.nodeStepSequence=81;
  await f.channel.observe({condition:'enable Table nulls',ready:()=>true});
  await f.channel.act({verb:'click',ref:'ui-button'});
  started=clock;
  await f.channel.observe({condition:'Table nulls enabled',ready:()=>true,timeoutMs:15000});
  assert.equal(delayed,true);
  const completed=f.records.at(-1);
  assert.equal(completed.phase,'node_observation_completed');
  assert.equal(completed.step,84);
  assert.equal(completed.readiness.timeout_ms,15000);
  assert.ok(Math.abs(completed.readiness.elapsed_ms-172.8)<0.001);
  assert.equal(f.records.some(r=>r.phase==='node_observation_timeout'),false);
  assert.equal(f.events.filter(e=>e==='mutated').length,1);
  assert.equal(f.operation.deadline,600000);
});
test('late journal acknowledgement cannot satisfy a false condition',async()=>{
  let clock=0;
  const f=fixture({now:()=>clock,onRead:()=>{clock+=86.4},
    onRecord:r=>{if(r.phase==='node_observation_sample')clock=15069}});
  f.operation.deadline=600000;
  await assert.rejects(f.channel.observe({condition:'Table nulls enabled',ready:()=>false,timeoutMs:15000}),
    {name:'NodeReadinessTimeout'});
  assert.equal(f.records.at(-1).phase,'node_observation_timeout');
  await assert.rejects(f.channel.act({verb:'click',ref:'ui-button'}),/fresh internal observation/);
  assert.ok(!f.events.includes('mutated'));
});
for(const phase of ['node_observation_sample','node_observation_completed'])test('failed '+phase+' write invalidates a previously usable observation',async()=>{
  let fail=false;
  const f=fixture({onRecord:r=>{if(fail&&r.phase===phase)throw Error('disk failure')}});
  await f.channel.observe({condition:'button ready',ready:()=>true});
  fail=true;
  await assert.rejects(f.channel.observe({condition:'Table nulls enabled',ready:()=>true}),/disk failure/);
  await assert.rejects(f.channel.act({verb:'click',ref:'ui-button'}),/fresh internal observation/);
  assert.ok(!f.events.includes('mutated'));
});
for(const phase of ['node_observation_sample','node_observation_completed'])test(phase+' acknowledgement past the parent deadline reports a journal failure',async()=>{
  let clock=0;
  const f=fixture({now:()=>clock,onRecord:r=>{if(r.phase===phase)clock=f.operation.deadline}});
  await assert.rejects(f.channel.observe({condition:'Table nulls enabled',ready:()=>true}),
    error=>error.name!=='NodeReadinessTimeout'&&/journal acknowledgement.*deadline/i.test(error.message));
  assert.equal(f.records.some(r=>r.phase==='node_observation_timeout'),false);
  assert.ok(!f.events.includes('mutated'));
  assert.equal(f.operation.deadline,10000);
});
test('a journal delay before the second identity sample does not extend readiness',async()=>{
  let clock=0;
  const f=fixture({now:()=>clock,onRecord:r=>{if(r.phase==='node_observation_sample')clock=15069}});
  f.operation.deadline=600000;
  await assert.rejects(f.channel.observe({condition:'stable Table',ready:()=>true,confirmIdentity:()=>({table:'same'}),timeoutMs:15000}),
    {name:'NodeReadinessTimeout'});
  assert.equal(f.records.filter(r=>r.phase==='node_observation_sample').length,1);
  await assert.rejects(f.channel.act({verb:'click',ref:'ui-button'}),/fresh internal observation/);
});
for(const phase of ['node_observation_sample','node_observation_completed'])test('a stalled '+phase+' acknowledgement is bounded by the original deadline',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  let clock=0,writing;
  const started=new Promise(resolve=>{writing=resolve});
  const f=fixture({now:()=>clock,onRecord:r=>{
    if(r.phase===phase){writing();return new Promise(()=>{});}
  }});
  const failed=assert.rejects(f.channel.observe({condition:'Table nulls enabled',ready:()=>true}),
    error=>error.name!=='NodeReadinessTimeout'&&/journal acknowledgement.*deadline/i.test(error.message));
  await started;
  clock=f.operation.deadline;
  t.mock.timers.tick(10000);
  await failed;
  clock=0;
  await assert.rejects(f.channel.act({verb:'click',ref:'ui-button'}),/fresh internal observation/);
  assert.ok(!f.events.includes('mutated'));
});
for(const readMs of [20,350])test('pending polling includes the read time in its 200 ms interval: '+readMs,async()=>{
  let clock=1,checks=0,reads=0;const starts=[],waits=[];
  const f=fixture({now:()=>clock,monotonicNow:()=>clock,
    onRead:()=>{if(++reads%2)starts.push(clock);clock+=readMs;},
    wait:async ms=>{waits.push(ms);clock+=ms;}});
  await f.channel.observe({condition:'prepared node available for process console',ready:()=>++checks===3});
  assert.deepEqual(starts,readMs===350?[1,701,1401]:[1,201,401]);
  assert.deepEqual(waits,readMs===350?[]:[160,160]);
  assert.equal(f.records.at(-1).readiness.elapsed_ms,readMs===350?2100:440);
  assert.equal(f.records.filter(r=>r.phase==='node_observation_sample').length,3);
  assert.ok(!f.events.includes('mutated'));
});
test('pending polls accelerate without shortening the two ready identity confirmations',async()=>{
  let clock=1,checks=0;const waits=[];
  const f=fixture({now:()=>clock,monotonicNow:()=>clock,onRead:()=>{clock+=350;},
    wait:async ms=>{waits.push(ms);clock+=ms;}});
  await f.channel.observe({condition:'new Table card bound to output',ready:()=>++checks>1,
    confirmIdentity:()=>({view:'same-owned-table'})});
  assert.deepEqual(waits,[200]);
  assert.deepEqual(f.records.filter(r=>r.phase==='node_observation_sample').map(r=>r.readiness.satisfied),[false,true,true]);
  assert.equal(f.records.at(-1).readiness.required_samples,2);
  assert.equal(f.records.at(-1).readiness.elapsed_ms,2300);
});
test('pending polling retains the original deadline and leaves no refs after expiry',async()=>{
  let clock=1;const f=fixture({now:()=>clock,monotonicNow:()=>clock,onRead:()=>{clock+=350;},
    wait:async ms=>{clock+=ms;}});
  const deadline=f.operation.deadline;
  await assert.rejects(f.channel.observe({condition:'pending table',timeoutMs:1500,ready:()=>false}),/readiness timeout/);
  assert.equal(f.operation.deadline,deadline);
  assert.equal(f.records.find(r=>r.phase==='node_observation_timeout').effect_possible,false);
  await assert.rejects(f.channel.act({verb:'click',ref:'ui-button'}),/fresh internal observation/);
  assert.ok(!f.events.includes('mutated'));
});
test('foreign receipt cannot confirm original cleanup', async () => {
  const f = fixture({ foreignReceipt: true }); await f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') });
  await assert.rejects(f.channel.act({ verb: 'click', ref: 'ui-button' }), /receipt identity differs/);
  assert.equal(f.operation.transportUncertain, true); assert.equal(f.operation.cleanupConfirmed, false);
});

test('completion journal failure preserves the already performed effect', async () => {
  const f = fixture({ recordFailure: 'node_step_completed' }); await f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') });
  await assert.rejects(f.channel.act({ verb: 'click', ref: 'ui-button' }), /disk failure/);
  assert.equal(f.operation.nodeEffectPossible, true);
  assert.equal(f.operation.cleanupConfirmed, true);
});

test('public import action rejects a fabricated upload identifier before browser access', async () => {
  const { runtime, Page } = await import('./support/executor-fixture.mjs');
  const page = new Page(); let called = 0;
  const engine = runtime(page, { execute: async () => { called++; throw new Error('Unexpected browser call'); } });
  const result = await engine.run('node.configure_text_import', {
    node_ref: { kind: 'node', node_label: 'Import', workflow_ref: { prefix: 'MF;TF-1', tab_tid: 'tab' } },
    source_transfer_operation_id: 'invented', settings: request(),
  }, { operationId: 'configure-test' });
  assert.equal(result.status, 'FAILED'); assert.equal(result.effect_possible, false); assert.equal(called, 0);
  assert.match(result.error.message, /completed verified upload/);
});


test('stable DOM cannot satisfy a pending semantic condition', async () => {
  const f = fixture(); let checks = 0;
  await f.channel.observe({ condition: 'requested value read back', ready: () => ++checks >= 6 });
  const samples = f.records.filter(r => r.phase === 'node_observation_sample');
  assert.equal(samples.length, 6);
  assert.ok(samples.slice(0, 5).every(r => r.readiness.satisfied === false));
  assert.ok(samples.slice(-1).every(r => r.readiness.satisfied === true));
});
test('readiness timeout names the missing result and invalidates old refs', async () => {
  const f = fixture(); await f.channel.observe({ condition: 'button usable', ready: s => s.ui.elements.some(e => e.ref === 'ui-button') });
  await assert.rejects(f.channel.observe({ condition: 'column editor bound', ready: () => false }), /readiness timeout: column editor bound/);
  await assert.rejects(f.channel.act({ verb: 'click', ref: 'ui-button' }), /fresh internal observation/);
  assert.ok(!f.events.includes('mutated'));
});

test('readiness timeout names the settings page that Loginom shows and the runtime could not read', async () => {
  const wrong = fixture(); wrong.state.node_grouping = { verified: false, reason: 'grouping_order' };
  await assert.rejects(wrong.channel.observe({ condition: 'grouping configuration', ready: () => false }),
    /readiness timeout: grouping configuration; no mutation was authorized; could not read node_grouping \(grouping_order\)$/);
  const read = fixture(); read.state.node_grouping = { verified: true, keys: [] };
  await assert.rejects(read.channel.observe({ condition: 'grouping configuration', ready: () => false }), /no mutation was authorized$/);
});

test('an observation ending mid-read reports readiness timeout, not a clipped transport timeout', async () => {
  let time = 1;
  const f = fixture({ now: () => time, monotonicNow: () => time, wait: async ms => { time += ms; },
    onRead: options => { if (options.timeout < 200) throw new Error('MCP error -32001: Request timed out'); time += 200; } });
  await assert.rejects(f.channel.observe({ condition: 'column editor: 3/data_kind', ready: () => false, timeoutMs: 1500 }),
    /readiness timeout: column editor: 3\/data_kind/);
  assert.equal(f.records.filter(r => r.phase === 'node_observation_timeout').length, 1);
  await assert.rejects(f.channel.act({ verb: 'click', ref: 'ui-button' }), /fresh internal observation/);
  assert.ok(!f.events.includes('mutated'));
});

test('a visible toast blocks readiness until it disappears', async () => {
  const f = fixture({ dialogsAtRead: n => n <= 10 ? [{ identity: { anchor_tid: 'toast' } }] : [] });
  await f.channel.observe({ condition: 'wizard usable', ready: () => true });
  const samples = f.records.filter(r => r.phase === 'node_observation_sample');
  assert.ok(samples.some(r => r.outcome.output.ui.dialogs.length && !r.readiness.satisfied));
  assert.ok(samples.slice(-1).every(r => r.outcome.output.ui.dialogs.length === 0));
  await f.channel.act({ verb: 'click', ref: 'ui-button' });
});
test('an unexpected dialog fails immediately without a mutation', async () => {
  const f = fixture({ dialogsAtRead: () => [{ identity: { anchor_tid: 'MessageBox' } }] });
  await assert.rejects(f.channel.observe({ condition: 'wizard usable', ready: () => true }), /blocked/);
  assert.ok(!f.events.includes('mutated'));
});

test('a blocker outside the selected root is inspected for the journal without authorizing a gesture', async () => {
  for(const mode of ['detail','stale','transport','budget']) {
    const records=[];let inspections=0,nativeInspections=0,mutations=0,readinessCalls=0;
    const operation={id:'blocked',action:{action_key:'node.apply',revision:'1'},deadline:10000,
      checkpoint:{workflow_ref:{prefix:'MF;TF-1',tab_tid:'tab'},document_id:'doc'}};
    if(mode==='budget')operation.deadline=5000;
    const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:operation.checkpoint.workflow_ref,
      dom_epoch:{document:'doc',revision:1},scan:{complete:true},wizard:{status:'absent'},
      observation_root:{ref:'ui-node'},ui:{masks:[],dialogs:[{ref:'ui-blocker',text:'[outside selected root]',identity:{anchor_tid:null,path:[1,7]}}],
        elements:[],truncated:{dialogs:false,masks:false}}};
    const channel=createNodeProcedure({operation,now:()=>1,targetOrigin:state.origin,targetBuild:'7.4.2',
      record:async e=>{records.push(structuredClone(e));return e},wrapMutation:code=>({code}),
      execute:async code=>{
        if(typeof code!=='string'){mutations++;throw Error('Unexpected mutation')}
        if(code.includes('function readBlockingWindows')) {
          nativeInspections++;
          if(mode==='transport')throw Error('Disconnected');
          return {status:'observed',windows:[{ref:'ui-blocker',native_owner:{hidden:false},bounding_box:{y:-2327}}]};
        }
        if(code.includes('"root_ref":"ui-blocker"')) {
          inspections++;
          if(mode==='transport')throw Error('Disconnected');
          if(mode==='stale')return {status:'NOT_APPLIED',effect_possible:false,error:{code:'UI_ROOT_STALE'}};
          const detail=structuredClone(state);detail.observation_root.ref='ui-blocker';
          detail.ui.dialogs[0].text='Connection was interrupted';
          detail.ui.elements=[{tid:'msgbox;cnt;cnt;txt',label:'Connection was interrupted'},
            {tid:'msgbox;tlb;ok',ref:'ui-ok',allowed_actions:['click']}];
          return {status:'SUCCEEDED',output:detail};
        }
        return {status:'SUCCEEDED',output:structuredClone(state)};
      }});
    await assert.rejects(channel.observe({condition:'prepared port visualizer cards',ready:()=>{readinessCalls++;return true}}),/blocked by a mask or dialog/);
    assert.equal(inspections,mode==='budget'?0:1,mode);assert.equal(readinessCalls,0,mode);
    assert.equal(nativeInspections,mode==='budget'?0:1,mode);
    if(mode!=='budget')assert.ok(records.some(r=>r.phase===(mode==='transport'?'node_blocking_window_native_unavailable':'node_blocking_window_native')));
    assert.equal(records.find(r=>r.phase==='node_observation_context_refused').outcome.output.ui.dialogs[0].text,'[outside selected root]');
    if(mode==='detail') {
      const detail=records.find(r=>r.phase==='node_blocking_dialog_observed');
      assert.equal(detail.outcome.output.ui.dialogs[0].text,'Connection was interrupted');
      assert.equal(detail.outcome.output.ui.elements[0].tid,'msgbox;cnt;cnt;txt');
    } else if(mode!=='budget')assert.ok(records.some(r=>r.phase===(mode==='stale'?'node_blocking_dialog_observed':'node_blocking_dialog_observation_failed')));
    await assert.rejects(channel.act({verb:'click',ref:'ui-ok'}),/fresh internal observation/);
    assert.equal(mutations,0,mode);
  }
});

test('target incarnation confirmation waits for the same identity twice', async () => {
  const f = fixture(); let reads = 0;
  await f.channel.observe({ condition: 'saved node incarnation', ready: () => true,
    confirmIdentity: () => ++reads < 3 ? 'old-' + reads : 'new-node' });
  assert.equal(f.records.filter(r => r.phase === 'node_observation_sample').length, 4);
  assert.equal(f.records.at(-1).readiness.required_samples, 2);
});

function recoveryFixture({ initialSequence = 0, refusals = 1, receipt = {}, changedIdentity = false, changedIntent = false, recordFailure = false, confirmIdentity, refreshReplacedBody, onRefresh, now=()=>1, signal } = {}) {
  let reads = 0, mutations = 0; const records = [];
  const operation = {nodeStepSequence:initialSequence,id:'recovery',action:{action_key:'node.apply',revision:'1'},deadline:10000,
    checkpoint:{document_id:'doc',workflow_ref:{prefix:'MF;TF-1',tab_tid:'tab'}}};
  const channel = createNodeProcedure({operation,now,signal,wait:async()=>{},maxSteps:20,targetOrigin:'http://example.test',targetBuild:'7.4.2',
    record:async e=>{records.push(e);if(e.phase==='node_step_refresh_authorized'){if(recordFailure)throw Error('disk failure');onRefresh?.();}return structuredClone(e)},
    wrapMutation:(code,reference)=>({reference}),execute:async code=>{
      if(typeof code==='string') {reads++;return {status:'SUCCEEDED',output:{origin:'http://example.test',loginom_build:'7.4.2',
        workflow_ref:{tab_tid:'tab',prefix:'MF;TF-1'},dom_epoch:{document:'doc',revision:reads},scan:{complete:true},wizard:{status:'absent'},
        binding:{node:'node-guid',field:changedIdentity&&mutations?'other':'UnitPrice'},desired:changedIntent&&mutations?'2':'1',
        ui:{masks:[],dialogs:[],truncated:{masks:false,dialogs:false},elements:[{ref:'ui-'+reads,allowed_actions:['click','fill'],kind:'input',editable:true}]}}};}
      mutations++;
      return {operation_id:code.reference.id,action_key:'ui.act',cleanup_complete:true,effect_possible:mutations>refusals,
        status:mutations>refusals?'SUCCEEDED':'NOT_APPLIED',phase:mutations>refusals?'completed':'preconditions',
        error:{code:'UI_EPOCH_CHANGED'},trace:[],...(typeof receipt==='function'?receipt(mutations):receipt)};
    }});
  const perform=()=>channel.perform({condition:'same field editor',ready:()=>true,identity:s=>s.binding,confirmIdentity,refreshReplacedBody,
    resolve:s=>({verb:'fill',ref:s.ui.elements[0].ref,text:s.desired})});
  return {perform,records,get mutations(){return mutations}};
}
test('strict pre-gesture epoch refusal refreshes and rebinds one unchanged field',async()=>{
  const f=recoveryFixture();await f.perform();assert.equal(f.mutations,2);
  const auth=f.records.find(e=>e.phase==='node_step_refresh_authorized');assert.equal(auth.effect_possible,false);
  assert.equal(f.records.filter(e=>e.phase==='node_step_prepared').length,2);
  assert.equal(new Set(f.records.filter(e=>e.phase==='node_step_prepared').map(e=>e.internal_operation_id)).size,2);
});
test('local epoch recovery stops after two refreshes',async()=>{
  const f=recoveryFixture({refusals:10});await assert.rejects(f.perform(),/did not confirm/);assert.equal(f.mutations,3);
});
test('a proven pre-gesture time scan refusal rebinds the same action with a new receipt',async()=>{
 const f=recoveryFixture({receipt:n=>n===1?timedScanRefusal('ui.act'):{}});await f.perform();assert.equal(f.mutations,2);
 const refresh=f.records.find(r=>r.phase==='node_step_refresh_authorized');assert.equal(refresh.reason,'read_scan_time_limit');
 assert.equal(new Set(f.records.filter(r=>r.phase==='node_step_prepared').map(r=>r.internal_operation_id)).size,2);
});
test('time scan action refresh stays bounded and refuses changed intent',async()=>{
 const f=recoveryFixture({refusals:10,receipt:timedScanRefusal('ui.act')});await assert.rejects(f.perform());assert.equal(f.mutations,3);
 const changed=recoveryFixture({changedIntent:true,receipt:n=>n===1?timedScanRefusal('ui.act'):{}});await assert.rejects(changed.perform(),/intent changed/);assert.equal(changed.mutations,1);
});
for(const [name,receipt] of Object.entries({effect:{effect_possible:true},unknown:{status:'AMBIGUOUS'},cleanup:{cleanup_complete:false},phase:{phase:'applying'},trace:{trace:[{event:'ui_preconditions_verified'}]},missingTrace:{trace:undefined},foreignCode:{error:{code:'UI_CONTEXT_CHANGED'}}})){
  test('epoch recovery refuses '+name,async()=>{const f=recoveryFixture({receipt});await assert.rejects(f.perform());assert.equal(f.mutations,1)});
}
for(const changed of ['changedIdentity','changedIntent'])test('refresh refuses '+changed,async()=>{
  const f=recoveryFixture({[changed]:true});await assert.rejects(f.perform(),/target or intent changed/);assert.equal(f.mutations,1);
});
test('recovery journal failure prevents a second gesture',async()=>{
  const f=recoveryFixture({recordFailure:true});await assert.rejects(f.perform(),/disk failure/);assert.equal(f.mutations,1);
});

// Three runs of one day: the hint of a port lay over the port, a source lay past the window, and Loginom moved «Выполнить» while
// it was about to be pressed. The refusal says only that the control had no free point then, so any step looks again and acts once more.
function coveredFixture({freeAt=6000,free=()=>true,deadline=60000,after,receipts=[{}],element=()=>({}),over={},signal,onLook,verb='click',reached}={}){
 let clock=1000,mutations=0,reads=0,lostReply=false;const records=[],refs=[];
 const operation={id:'covered',action:{action_key:'node.apply',revision:'1'},deadline,checkpoint:{document_id:'doc',workflow_ref:{prefix:'MF;TF-1',tab_tid:'tab'}}};
 const output=()=>({origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:{tab_tid:'tab',prefix:'MF;TF-1'},dom_epoch:{document:'doc',revision:mutations},
  scan:{complete:true},wizard:{status:'absent'},binding:{node:'node-guid'},ui:{masks:[],dialogs:[],...(mutations&&clock<freeAt?over:{}),truncated:{masks:false,dialogs:false},elements:[{ref:'ui-'+mutations,tid:'MF;TF-1;ModelForm;btnRun',
   identity:{anchor_tid:'MF;TF-1;ModelForm;btnRun',path:[]},kind:'control',allowed_actions:[verb],signature:{tag:'a'},bounding_box:{x:864+50*mutations,y:75,width:22,height:22},
   interaction:!mutations||clock>=freeAt&&free()?{state:'point_observed',point:{x:875,y:86}}:{state:'point_not_observed',point:null},...element(mutations)}]}});
 const channel=createNodeProcedure({operation,signal,now:()=>clock,monotonicNow:()=>clock,wait:async ms=>{clock+=ms;},maxSteps:400,targetOrigin:'http://example.test',targetBuild:'7.4.2',
  record:async e=>{records.push(e);return structuredClone(e);},wrapMutation:(code,reference)=>({reference}),execute:async code=>{
   if(typeof code==='string'){reads++;onLook?.(mutations);return {status:'SUCCEEDED',output:output()};}
   if(lostReply)throw Error('reply lost');
   const refused=receipts[mutations++];refs.push(records.filter(e=>e.phase==='node_step_prepared').at(-1).action.ref);
   const seen=output();if(after)Object.assign(seen.ui.elements[0],after);
   return {operation_id:code.reference.id,action_key:'ui.act',cleanup_complete:true,effect_possible:!refused,status:refused?'NOT_APPLIED':'SUCCEEDED',phase:refused?'preconditions':'completed',
    error:refused?{code:'UI_REFERENCE_OBSCURED',message:'no free point'}:null,trace:[],output:seen,...refused};
  }});
 const perform=()=>channel.perform({condition:'run the node',ready:()=>true,...(reached?{reached}:{}),identity:s=>s.binding,resolve:s=>({verb,ref:s.ui.elements[0].ref})});
 return {perform,records,refs,operation,lose:()=>{lostReply=true;},clock:()=>clock,get mutations(){return mutations;},reasons:()=>records.filter(e=>e.phase==='node_step_refresh_authorized').map(e=>e.reason)};
}
for(const [name,options,from,to] of [['a hint that leaves after five seconds',{},6000,8000],['a toolbar that was moving',{freeAt:0},1000,2500],
 ['the loading mask of the scheme',{over:{masks:[{kind:'busy',target_tid:'MF;TF-1;ModelForm',dialog_ref:null}]}},6000,8000],
 ['a late cover after two changed epochs',{receipts:[{error:{code:'UI_EPOCH_CHANGED'}},{error:{code:'UI_EPOCH_CHANGED'}},{}]},6000,8000],
 ['a changed epoch after the cover has gone',{receipts:[{},{error:{code:'UI_EPOCH_CHANGED'}}]},6000,8000]])
test('a step refused under a cover looks again and acts once more: '+name,async()=>{
 const f=coveredFixture(options);await f.perform();
 const refusals=options.receipts?.length??1;assert.equal(f.mutations,refusals+1);assert.equal(f.reasons().filter(r=>r==='control_covered').length,1);
 assert.ok(f.clock()>=from&&f.clock()<to,'waited until '+f.clock());assert.equal(new Set(f.refs).size,refusals+1,'a fresh look before each gesture');
});
for(const [name,options,until] of [['the cover never leaves',{free:()=>false},17000],['the deadline of the operation comes first',{free:()=>false,deadline:4000},5000],
 ['the control lies past the window, where waiting cannot help',{free:()=>false,after:{interaction:{state:'outside_viewport',point:null}}},1500],
 ['the control lies under the edge of the diagram',{free:()=>false,after:{interaction:{state:'point_not_observed',point:null,beyond_diagram:true}}},1500],
 ['another control has taken its place',{element:n=>n?{identity:{anchor_tid:'MF;TF-1;ModelForm;btnOther',path:[]}}:{}},17000],
 ['its button now does something else',{element:n=>({graph_execution:{node_id:'node-guid',mode:n?'deactivate':'execute'}})},17000]])
test('a step refused under a cover keeps its refusal when '+name,async()=>{
 const f=coveredFixture(options);
 await assert.rejects(f.perform(),error=>{assert.equal(error.receipt?.error.code,'UI_REFERENCE_OBSCURED');return true;});
 assert.equal(f.mutations,1);assert.ok(f.clock()<=until,'waited until '+f.clock());
});
for(const [name,receipt] of Object.entries({effect:{effect_possible:true},unknown:{status:'AMBIGUOUS'},cleanup:{cleanup_complete:false},phase:{phase:'applying'},
 gesture:{trace:[{event:'ui_gesture_applied'}]},preconditions:{trace:[{event:'ui_preconditions_verified'}]},missingTrace:{trace:undefined}}))
test('a covered step whose act may have happened is never repeated: '+name,async()=>{
 const f=coveredFixture({freeAt:0,receipts:[receipt]});await assert.rejects(f.perform());assert.equal(f.mutations,1);assert.deepEqual(f.reasons(),[]);
});
test('a step covered a second time ends with that refusal',async()=>{
 const f=coveredFixture({receipts:[{},{},{}]});await assert.rejects(f.perform(),/no free point/);assert.equal(f.mutations,2);
});
// Run 05c: Loginom redrew the control while it was about to be pressed. Nothing was done with the old one, so the new one is pressed once.
const redrawn={error:{code:'UI_REFERENCE_STALE',message:'Observed control is detached, hidden, disabled, or replaced'}};
const nativeNode=(native={status:'non_script',identity:['ui-node','ui-cell'],node_id:'node-guid'},rest={})=>({...rest,signature:{tag:'g',native_graph:native}});
for(const [name,options,mutations,reasons] of [['it is back at once',{freeAt:0,element:()=>nativeNode(),receipts:[redrawn]},2,['control_redrawn']],['it is back under a cover',{element:()=>nativeNode(),receipts:[redrawn]},2,['control_redrawn']],
 ['a changed epoch comes first',{freeAt:0,element:()=>nativeNode(),receipts:[{error:{code:'UI_EPOCH_CHANGED'}},redrawn]},3,[undefined,'control_redrawn']]])
test('a control that was redrawn before the gesture is pressed again: '+name,async()=>{
 const f=coveredFixture(options);await f.perform();assert.equal(f.mutations,mutations);assert.deepEqual(f.reasons(),reasons);
});
for(const [name,options] of [['it is redrawn a second time',{freeAt:0,element:()=>nativeNode(),receipts:[redrawn,redrawn,redrawn]}],['another control is there',{freeAt:0,receipts:[redrawn],element:n=>nativeNode(undefined,n?{label:'Другая'}:{})}],
 ['another node stands there under the same name',{freeAt:0,receipts:[redrawn],element:n=>nativeNode({status:'non_script',identity:[n?'ui-other':'ui-node','ui-cell'],node_id:n?'other-guid':'node-guid'})}],
 ['the native node behind it is not known',{freeAt:0,receipts:[redrawn]}],['its native node is not confirmed',{freeAt:0,receipts:[redrawn],element:()=>nativeNode({status:'unconfirmed'})}],
 ['it acted',{freeAt:0,element:()=>nativeNode(),receipts:[{...redrawn,effect_possible:true}]}],['the gesture was applied',{freeAt:0,element:()=>nativeNode(),receipts:[{...redrawn,trace:[{event:'ui_gesture_applied'}]}]}]])
test('a redrawn control keeps its refusal when '+name,async()=>{
 const f=coveredFixture(options);await assert.rejects(f.perform(),/detached/);assert.equal(f.mutations,name==='it is redrawn a second time'?2:1);
 if(name.includes('not known')||name.includes('not confirmed'))assert.deepEqual(f.reasons(),[]);
});
test('a refused step whose goal is already on the page ends without another gesture',async()=>{
 const f=coveredFixture({receipts:[redrawn],reached:s=>s.ui.elements.length===1}),r=await f.perform();
 assert.equal(f.mutations,1);assert.equal(r.status,'NOT_APPLIED');assert.deepEqual(f.reasons(),[]);
 const acted=coveredFixture({receipts:[{...redrawn,effect_possible:true}],reached:()=>true});await assert.rejects(acted.perform());
});
test('a gesture that may have changed something leaves its mark even when its reply is lost',async()=>{
 const lost=coveredFixture({receipts:[]}),acted=coveredFixture({receipts:[]}),refused=coveredFixture({freeAt:0,receipts:[redrawn,redrawn]}),looked=coveredFixture({receipts:[],element:()=>({graph_node:{part:'body'}})});
 lost.lose();await assert.rejects(lost.perform(),/reply lost/);assert.equal(lost.operation.nodeChangePossible,true);
 await acted.perform();assert.equal(acted.operation.nodeChangePossible,true);
 await assert.rejects(refused.perform());assert.equal(refused.operation.nodeChangePossible,false);
 await looked.perform();assert.notEqual(looked.operation.nodeChangePossible,true);
});
test('a cancelled step does not wait for a cover to leave',async()=>{
 const controller=new AbortController(),f=coveredFixture({free:()=>false,signal:controller.signal,onLook:n=>{if(n)controller.abort(Error('stopped by the user'));}});
 await assert.rejects(f.perform(),/stopped by the user/);assert.equal(f.mutations,1);
});

test('bound action consumes an already journalled observation without another read',async()=>{
 const f=fixture();const observed=await f.channel.observe({condition:'button ready',ready:()=>true});
 await f.channel.perform({condition:'same button ready',ready:()=>true,initialObservation:observed,
   identity:()=>({node:'node1',control:'button'}),resolve:s=>({verb:'click',ref:s.ui.elements[0].ref})});
 assert.equal(f.records.filter(e=>e.phase==='node_observation_completed').length,1);
});
test('bound action rejects a stale initial observation before any gesture',async()=>{
 const f=fixture();const observed=await f.channel.observe({condition:'button ready',ready:()=>true});observed.dom_epoch.revision++;
 await assert.rejects(f.channel.perform({condition:'same button',ready:()=>true,initialObservation:observed,
   identity:()=>({node:'node1'}),resolve:s=>({verb:'click',ref:s.ui.elements[0].ref})}),/no longer current/);
 assert.ok(!f.events.includes('mutated'));
});

test('native process, port and mapping reads share the prepared node and durable observation',async()=>{
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Scenario',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const node={verified:true,document_id:'doc',workflow_id:'flow',node_id:'node',surface:'graph',tid:'MF;TF-1;Graph;Import'};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:binding.workflow_ref,dom_epoch:{document:'dom',revision:1},
   prepared_node_context:node,scan:{complete:true},wizard:{status:'absent'},ui:{elements:[{tid:'ConsoleForm',ref:'ui-console'}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
 const calls=[],records=[];
 const make=(changed=false)=>createNodeProcedure({operation:{id:'native',deadline:10000,action:{action_key:'node.apply',revision:'1'}},
   preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>1,
   record:async r=>{records.push(r);return structuredClone(r)},wrapMutation:()=>{throw Error('unexpected mutation')},
   execute:async code=>{
     calls.push(code);
     if(code.includes('function workspaceUiCapability'))return {status:'SUCCEEDED',output:structuredClone(state)};
     if(code.includes('async function readNodeProcesses'))state.dom_epoch.revision++;
     return {verified:true,node_context:{...node,node_id:changed?'foreign':'node'},processes:[],ports:[]};
   }});
 const s=await make().observe({condition:'native state',readProcesses:true,readOutputs:true,readMappings:true,ready:s=>s.node_processes?.verified&&s.node_outputs?.verified&&s.node_mapping?.verified});
 assert.equal(s.node_processes.verified,true);assert.equal(calls.length,5);
 assert.equal(s.dom_epoch.revision,state.dom_epoch.revision,'issued UI epoch follows the native process transport');
 assert.equal(records.at(-1).outcome.output.dom_epoch.revision,state.dom_epoch.revision);
 assert.ok(calls[1].includes('async function readNodeProcesses'));
 assert.ok(calls[2].includes('"root_ref":"ui-console"'));
 assert.equal(records.at(-1).outcome.output.node_outputs.node_context.node_id,'node');
 assert.equal(records.at(-1).outcome.output.node_mapping.node_context.node_id,'node');
 await assert.rejects(make(true).observe({condition:'native mapping',readMappings:true,ready:()=>true}),/context changed/);
 await assert.rejects(make(true).observe({condition:'native state',readProcesses:true,ready:()=>true}),/context changed/);
 calls.length=0;
 state.ui.elements=[{tid:'MF;cntMain;tlbMainToolbar',ref:'ui-toolbar'}];
 await make().observe({condition:'closed console is opened from its toolbar',readProcesses:true,ready:()=>true});
 assert.ok(calls[2].includes('"root_ref":"ui-toolbar"'));
 calls.length=0;
 const controls=await make().observe({condition:'console controls without history',readProcessControls:true,ready:()=>true});
 assert.equal(calls.length,2,'only root and UI reads; no native process history');
 assert.ok(calls[1].includes('"root_ref":"ui-toolbar"'));
 assert.equal(controls.node_process_controls_read,true);
 assert.equal(controls.node_processes,undefined);
 assert.equal(records.at(-1).outcome.output.node_process_controls_read,true);
 await assert.rejects(fixture().channel.observe({condition:'unbound controls',readProcessControls:true,ready:()=>true}),/prepared node/);
});

function preparedLockStepFixture({locked=true,change={},fault,continuous=false}={}) {
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'crumb',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:binding.workflow_ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},wizard:{status:'absent'},
  prepared_node_context:{verified:true,...binding.node,surface:'graph',tid:'MF;TF-1;Graph;Reform',locked:!locked},
  ui:{elements:[{ref:'ui-old',tid:'progress',allowed_actions:['click']}],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}};
 const records=[],actions=[],ready=[];let reads=0,clock=1,gestures=0;const controller=new AbortController();
 const operation={id:'cold',deadline:10000,action:{action_key:'acceptance.cold_read',revision:'1'}};
 const channel=createNodeProcedure({operation,preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>clock,signal:controller.signal,
  record:async e=>{records.push(structuredClone(e));if(e.phase==='node_step_refresh_authorized'){if(fault==='cancel')controller.abort();if(fault==='deadline')clock=operation.deadline;}return structuredClone(e)},
  wrapMutation:(code,r)=>({code,r}),execute:async code=>{
   if(typeof code==='string'){reads++;return {status:'SUCCEEDED',output:structuredClone(state)}}
   actions.push(code.r);
   if(actions.length===1||continuous){
    if(fault==='transport')throw Error('unknown reply');
    const before=structuredClone(state.prepared_node_context),after={...before,locked:!before.locked,...change};
    const trace=[{event:'prepared_node_context_changed_before_gesture',before,after}];
    if(fault==='missing_pair')delete trace[0].after;
    if(fault==='duplicate_pair')trace.push(structuredClone(trace[0]));
    if(fault==='gesture')trace.push({event:'ui_gesture_applied'});
    state.prepared_node_context=after;state.ui.elements[0].ref='ui-fresh';
    return {status:'NOT_APPLIED',action_key:'ui.act',operation_id:code.r.id,phase:fault==='phase'?'observing':'preconditions',effect_possible:fault==='effect',cleanup_complete:fault!=='cleanup',
     error:{code:'PREPARED_NODE_CONTEXT_CHANGED'},trace,output:structuredClone(state)};
   }
   assert.ok(code.code.includes('"ref":"ui-fresh"'),'freshly resolved UI ref replaces the rejected ref');gestures++;
   return {status:'SUCCEEDED',action_key:'ui.act',operation_id:code.r.id,effect_possible:true,cleanup_complete:true,output:structuredClone(state),trace:[]};
  }});
 return {channel,records,actions,ready,operation,get reads(){return reads},get gestures(){return gestures},
  run:()=>channel.perform({condition:'cold process console',ready:s=>{ready.push(structuredClone(s));return true},
   resolve:s=>({verb:'click',ref:s.ui.elements[0].ref}),identity:s=>({tid:s.ui.elements[0].tid})})};
}

for(const locked of [false,true])test('D50 lock-only precondition refusal obtains a full fresh observation before one gesture: '+locked,async()=>{
 const f=preparedLockStepFixture({locked});await f.run();
 assert.equal(f.actions.length,2);assert.equal(f.gestures,1);assert.equal(f.reads,4);assert.equal(f.ready.length,2);
 assert.equal(f.ready[0].prepared_node_context.locked,!locked);assert.equal(f.ready[1].prepared_node_context.locked,locked);
 assert.equal(f.records.filter(e=>e.phase==='node_step_refresh_authorized'&&e.reason==='prepared_node_lock_changed').length,1);
});

for(const change of [{document_id:'foreign'},{workflow_id:'foreign'},{node_id:'foreign'},{tid:'other'},{surface:'wizard'},{verified:false},{locked:undefined},{navigation_node:{tid:'foreign'}}])
test('D50 retry refuses another native context difference '+JSON.stringify(change),async()=>{
 const f=preparedLockStepFixture({change});await assert.rejects(f.run());assert.equal(f.actions.length,1);assert.equal(f.gestures,0);
 assert.equal(f.records.filter(e=>e.phase==='node_step_refresh_authorized').length,0);
});

for(const fault of ['missing_pair','duplicate_pair','phase','effect','cleanup','gesture','transport','cancel','deadline'])test('D50 retry retains '+fault+' guard',async()=>{
 const f=preparedLockStepFixture({fault});await assert.rejects(f.run());assert.equal(f.actions.length,1);assert.equal(f.gestures,0);
 if(!['cancel','deadline'].includes(fault))assert.equal(f.records.filter(e=>e.phase==='node_step_refresh_authorized').length,0);
 assert.equal(f.operation.deadline,10000);
});

test('D50 continuous pre-gesture lock churn stays bounded without a gesture',async()=>{
 const f=preparedLockStepFixture({continuous:true});await assert.rejects(f.run());assert.equal(f.actions.length,3);assert.equal(f.gestures,0);
 assert.equal(f.operation.deadline,10000);assert.equal(f.records.filter(e=>e.phase==='node_step_refresh_authorized').length,2);
});

function processLockFixture(onProcessRead,{deadline=10000}={}) {
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'crumb',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const node={verified:true,...binding.node,surface:'graph',tid:'MF;TF-1;Graph;JS',locked:true};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:binding.workflow_ref,dom_epoch:{document:'dom',revision:1},
  prepared_node_context:node,scan:{complete:true},wizard:{status:'absent'},ui:{elements:[{tid:'MF;ConsoleForm',ref:'ui-console'}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
 const records=[],timeouts=[];let clock=1,reads=0,gestures=0;
 const channel=createNodeProcedure({operation:{id:'replace',deadline,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,
  targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>clock,wait:async ms=>{clock+=ms},
  record:async r=>{records.push(structuredClone(r));return structuredClone(r)},wrapMutation:()=>{gestures++;throw Error('unexpected gesture')},
  execute:async(code,options)=>{
   timeouts.push(options?.timeout);
   if(code.includes('function workspaceUiCapability'))return {status:'SUCCEEDED',output:structuredClone(state)};
   if(code.includes('async function readNodeProcesses')){
    const context=structuredClone(node);onProcessRead(reads++,node,context);
    return {verified:true,node_context:context,processes:[]};
   }
   throw Error('unexpected native read');
  }});
 return {channel,records,timeouts,state,get reads(){return reads},get gestures(){return gestures},get clock(){return clock}};
}

test('execution polling batches the native read before the scoped UI read and retains the readiness deadline',async()=>{
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'crumb',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const node={verified:true,...binding.node,surface:'graph',tid:'MF;TF-1;Graph;JS',locked:false};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:binding.workflow_ref,dom_epoch:{document:'dom',revision:1},
  prepared_node_context:node,scan:{complete:true},wizard:{status:'absent'},ui:{elements:[{tid:'MF;ConsoleForm',ref:'ui-console'}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
 const records=[],transports=[];
 const controller=new AbortController();
 let now=0,foreign=false,lastRead,retryAt,afterWait;
 const channel=createNodeProcedure({operation:{id:'execution',deadline:1600,action:{action_key:'node.apply',revision:'1'}},
  preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,signal:controller.signal,
  now:()=>now,wait:async ms=>{now+=ms;afterWait?.()},record:async r=>{records.push(r);return structuredClone(r)},
  execute:async code=>{
   transports.push(code);
   const result={status:'SUCCEEDED',output:structuredClone(state)};
   result.output.dom_epoch.revision=now;
   if(code.includes('"discover_roots":true'))return result;
   const group={process_id:'1',record_id:'group',parent_id:null,state:'pending_or_failed'};
   const nativeProcesses={verified:true,node_context:{...node,node_id:foreign?'foreign':node.node_id},processes:[
    {...group,...(now>=200?{owner:{verified:true,node_id:node.node_id,source:'native_process_model_identity'}}:{})},
   ]};
   if(!code.includes('function workspaceUiCapability'))return nativeProcesses;
   assert.ok(code.indexOf('async function readNodeProcesses')>=0);
   assert.ok(code.indexOf('async function readNodeProcesses')<code.indexOf('function workspaceUiCapability'));
   assert.match(code,/"root_ref":"ui-console"/);
   if(now===retryAt)return {result:{status:'NOT_APPLIED',action_key:'workspace.observe',phase:'observing',
    effect_possible:false,cleanup_complete:true,error:{code:'UI_ROOT_STALE'}},nativeProcesses};
   lastRead=result;
   return {result,nativeProcesses};
  }});
 const options={condition:'owned execution group',timeoutMs:350,readProcesses:true,pollExecution:true};
 const ready=await channel.observe({...options,ready:()=>now>=300});
 assert.equal(now,300);
 assert.equal(ready.node_processes.verified,true);
 assert.equal(transports.length,8);
 const samples=records.filter(e=>e.phase==='node_observation_sample');
 assert.deepEqual(samples.map(e=>e.sample),[0,1,2]);
 assert.deepEqual(samples.map(e=>e.attempts),[1,3,4]);
 assert.deepEqual(samples.map(e=>e.outcome.output.dom_epoch.revision),[0,200,300]);
 assert.equal(samples[0].outcome.output.node_processes.processes[0].owner,undefined);
 assert.equal(samples[1].outcome.output.node_processes.processes[0].owner.node_id,node.node_id);
 assert.equal(records.at(-1).readiness.timeout_ms,350);
 assert.equal(records.at(-1).outcome.output.dom_epoch.revision,300);
 assert.equal(records.at(-1).attempts,4);
 foreign=true;
 await assert.rejects(channel.observe({...options,ready:()=>true}),/context changed/);
 foreign=false;
 const beforeTimeout=records.length;
 await assert.rejects(channel.observe({...options,timeoutMs:250,ready:()=>false}),/readiness timeout/);
 assert.equal(now,550);
 assert.deepEqual(records.slice(beforeTimeout).filter(e=>e.phase==='node_observation_sample').map(e=>e.sample),[0]);
 assert.equal(records.at(-1).phase,'node_observation_timeout');
 assert.equal(records.at(-1).elapsed_ms,250);
 assert.equal(records.at(-1).outcome.output.dom_epoch.revision,500);
 assert.equal(records.at(-1).attempts,3);
 await assert.rejects(channel.act({verb:'click',ref:'ui-console'}),/fresh internal observation/);

 const waitError=Error('Execution group replaced while waiting');
 await assert.rejects(channel.observe({...options,ready:()=>{
  if(now===750)throw waitError;
  return false;
 }}),error=>error===waitError);
 assert.equal(records.at(-1).phase,'node_observation_failed');
 assert.equal(records.at(-1).sample,1);
 assert.equal(records.at(-1).attempts,3);
 assert.equal(records.at(-1).outcome.output.dom_epoch.revision,650);

 retryAt=950;
 const beforeRetry=records.length;
 await assert.rejects(channel.observe({...options,ready:()=>{if(now===1050)throw waitError;return false}}),error=>error===waitError);
 const afterRetry=records.slice(beforeRetry);
 assert.deepEqual(afterRetry.map(e=>[e.phase,e.sample,e.attempts]),[
  ['node_observation_sample',0,1],['node_observation_root_refreshed',1,3],
 ]);

 afterWait=()=>{
  if(now!==1250)return;
  lastRead.output.dom_epoch.revision=-1;
  controller.abort(Error('local cancel after duplicate sample'));
 };
 const beforeCancel=records.length;
 await assert.rejects(channel.observe({...options,ready:()=>false}),error=>error===controller.signal.reason);
 assert.deepEqual(records.slice(beforeCancel).map(e=>e.phase),['node_observation_sample','node_observation_interrupted']);
 const interrupted=records.at(-1);
 assert.equal(interrupted.sample,1);
 assert.equal(interrupted.attempts,2);
 assert.equal(interrupted.outcome.output.dom_epoch.revision,1150);
 assert.equal(interrupted.effect_possible,false);
});

for(const locked of [false,true])test('process observation discards a lock-only transition to '+locked+' and rereads',async()=>{
 const f=processLockFixture((n,node)=>{if(!n){node.locked=locked;node.tid='MF;TF-1;Graph;JS'};});
 f.state.prepared_node_context.locked=!locked;
 const ready=[];
 const result=await f.channel.observe({condition:'execution after JS Done',readProcesses:true,ready:s=>{ready.push(s);return s.node_processes.verified}});
 assert.equal(f.reads,2);assert.equal(ready.length,1,'mixed read is never passed to readiness');assert.equal(f.gestures,0);
 assert.equal(result.prepared_node_context.locked,locked);assert.deepEqual(result.node_processes.node_context,result.prepared_node_context);
 const retried=f.records.filter(e=>e.phase==='node_observation_lock_retried');assert.equal(retried.length,1);
 assert.equal(retried[0].native_node_context.locked,!locked);assert.equal(retried[0].ui_node_context.locked,locked);
});

test('lock-only retry resets consecutive execution identity confirmation',async()=>{
 const f=processLockFixture((n,node)=>{if(n===1)node.locked=false});
 await f.channel.observe({condition:'stable execution',readProcesses:true,ready:()=>true,confirmIdentity:()=>({execution:'same'})});
 assert.equal(f.reads,4);assert.deepEqual(f.records.filter(e=>e.phase==='node_observation_sample').map(e=>e.sample),[0,2,3]);
 assert.equal(f.records.filter(e=>e.phase==='node_observation_completed').length,1);
});

for(const change of [{node_id:'foreign'},{document_id:'foreign'},{workflow_id:'foreign'},{surface:'wizard'},
 {tid:'MF;TF-1;Graph;Other'},{verified:false},{locked:undefined},{navigation_node:{tid:'other',label:'Other'}}])
test('process lock change cannot hide another context change '+JSON.stringify(change),async()=>{
 const f=processLockFixture((n,node,native)=>{node.locked=false;Object.assign(native,change)});
 await assert.rejects(f.channel.observe({condition:'execution',readProcesses:true,ready:()=>true}),/context changed/);
 assert.equal(f.reads,1);assert.equal(f.records.filter(e=>e.phase==='node_observation_lock_retried').length,0);assert.equal(f.gestures,0);
});

test('continuous process lock changes exhaust the original observation deadline without a usable snapshot',async()=>{
 const f=processLockFixture((n,node)=>{node.locked=!node.locked},{deadline:451});
 await assert.rejects(f.channel.observe({condition:'execution',readProcesses:true,timeoutMs:1000,ready:()=>true}),/readiness timeout/);
 assert.equal(f.clock,451);assert.equal(f.reads,3);assert.equal(f.gestures,0);
 assert.equal(f.records.filter(e=>e.phase==='node_observation_completed').length,0);
 await assert.rejects(f.channel.act({verb:'click',ref:'ui-console'}),/budget exhausted|observation/i);
});

for(const fault of ['other field','source connection','port owner','incomplete mapping'])
test('actual generated input mapping gate blocks post-ACK '+fault+' before UI dispatch',async()=>{
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  navigation_path:[{tid:'crumb',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const editor={opening_operation_id:'input:n1',port_guid:'00000000-0000-4000-8000-000000000001',record_id:'target-customer'};
 const owner={verified:true,...binding.node,surface:'wizard',tid:'MF;TF-1;WizrdMCF',
  input_port:{direction:'input',port:0,port_guid:editor.port_guid,opening_operation_id:editor.opening_operation_id}};
 const mapping={verified:true,inventory_complete:true,source_identity_verified:true,node_context:owner,
  target_fields:[{record_id:editor.record_id,name:'Customer',source:{record_id:'source-customer'}},{name:'Qty'}],rendered_indices:[0,1]};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:binding.workflow_ref,prepared_node_context:owner,
  dom_epoch:{document:'doc',revision:1},scan:{complete:true},wizard:{status:'observed',stage:'input_mapping',root_tid:owner.tid,root_ref:'ui-root'},
  ui:{elements:[{ref:'ui-button',allowed_actions:['click']}],masks:[],dialogs:[],truncated:{elements:false,masks:false,dialogs:false}}};
 const receipts=[];let nativeReads=0;
 const page={evaluate:async(fn)=>{nativeReads++;return structuredClone(fn.name==='readMappingBrowser'?mapping:owner);}};
 const channel=createNodeProcedure({operation:{id:'owned-gate',deadline:10000,action:{action_key:'diagnostic.input',revision:'1'}},
  preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>1,
  record:async event=>{receipts.push(structuredClone(event));
   if(event.phase==='node_step_prepared'){
    if(fault==='other field')mapping.target_fields[1].name='foreign';
    if(fault==='source connection')mapping.target_fields[0].source.record_id='foreign';
    if(fault==='port owner')owner.input_port.port_guid='foreign';
    if(fault==='incomplete mapping')mapping.inventory_complete=false;
   }return event;},wrapMutation:(code,options)=>({code,options}),
  execute:async code=>{
   if(typeof code==='string')return code.includes('function workspaceUiCapability')?{status:'SUCCEEDED',output:structuredClone(state)}:structuredClone(mapping);
   return Function('return ('+code.code+')')()(page);
  }});
 const observed=await channel.observe({condition:'original complete mapping',readMappings:true,mappingEditor:editor,ready:()=>true});
 editor.record_id='caller-mutated';assert.equal(observed.node_mapping_editor.record_id,'target-customer');
 await assert.rejects(channel.perform({condition:'same owned field ready',initialObservation:observed,ready:()=>true,
  identity:()=>({node:binding.node,field:'Customer'}),resolve:()=>({verb:'click',ref:'ui-button'})}),
  error=>error.receipt?.status==='NOT_APPLIED'&&error.receipt.effect_possible===false
   &&error.receipt.cleanup_complete===true&&error.receipt.error.code==='MAPPING_BINDING_CHANGED');
 assert.equal(nativeReads,fault==='port owner'?1:3);
 assert.equal(receipts.filter(e=>e.phase==='node_step_prepared').length,1);
 assert.equal(receipts.filter(e=>e.phase==='node_step_completed').length,1);
});

test('JavaScript schema read uses the prepared node channel and journals its exact owner',async()=>{
 const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Scenario',label:'Scenario'}]};
 const binding={document_id:'doc',workflow_ref,node:{document_id:'doc',workflow_id:'flow',node_id:'js'}};
 const context={verified:true,document_id:'doc',workflow_id:'flow',node_id:'js',surface:'wizard',tid:'MF;TF-1;WizrdMCF'};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},
  prepared_node_context:context,scan:{complete:true},wizard:{status:'observed',root_ref:'wizard',root_tid:context.tid},
  ui:{elements:[],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
 const calls=[],records=[];
 const channel=createNodeProcedure({operation:{id:'js-schema',deadline:10000,action:{action_key:'node.apply',revision:'1'}},
  preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>1,
  record:async entry=>{records.push(entry);return structuredClone(entry)},execute:async code=>{
   calls.push(code);
   if(code.includes('function workspaceUiCapability'))return {status:'SUCCEEDED',output:structuredClone(state)};
   assert.ok(code.includes('function readJavascriptSchemaContext'));
   return {verified:true,node_context:context,form:'JavaScriptColumnsWizard',grids:[]};
  }});
 const observed=await channel.observe({condition:'owned JavaScript schema',readJavascript:true,
  ready:value=>value.node_javascript_schema?.verified===true});
 assert.equal(observed.node_javascript_schema.form,'JavaScriptColumnsWizard');
 assert.equal(records.at(-1).outcome.output.node_javascript_schema.node_context.node_id,'js');
 assert.equal(calls.length,3);
});

test('Table dialogs require an explicit active port binding and never waive unrelated dialogs',async()=>{
 const table={view_guid:'11111111-1111-1111-1111-111111111111',port_guid:'22222222-2222-2222-2222-222222222222',table_tid:'MF;TF-1;ViewsForm;BrowseView'};
 for(const mode of ['valid','closing','undeclared','foreign_dialog','foreign_port']) {
  const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Scenario',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
  const node={verified:true,document_id:'doc',workflow_id:'flow',node_id:'node',surface:'views',tid:'MF;TF-1;ViewsForm'};
  const modal=table.table_tid+';ModalWindow_BrowseFormat';
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:binding.workflow_ref,dom_epoch:{document:'dom',revision:1},prepared_node_context:node,
   scan:{complete:true},wizard:{status:'absent'},ui:{elements:[{tid:modal,ref:'ui-modal'},{ref:'ui-input',allowed_actions:['press']}],masks:[],dialogs:[{identity:{anchor_tid:mode==='foreign_dialog'?'msgbox':modal}}],truncated:{dialogs:false,masks:false}}};
  let mutations=0,reads=0;
  const channel=createNodeProcedure({operation:{id:'table',deadline:10000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,
   targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>1,wait:async()=>{},record:async r=>structuredClone(r),
   wrapMutation:(code,r)=>({code,r}),execute:async code=>{
    if(typeof code!=='string'){mutations++;return {operation_id:code.r.id,action_key:'ui.act',status:'SUCCEEDED',cleanup_complete:true,effect_possible:true};}
    if(code.includes('function workspaceUiCapability')){
     const output=structuredClone(state);
     if(mode==='closing'){reads++;if(reads<=2)output.ui.masks=[{kind:'busy'}];else output.ui.dialogs=[];}
     return {status:'SUCCEEDED',output};
    }
    return {verified:true,node_context:node,tables:[{...table,port_guid:mode==='foreign_port'?'foreign':table.port_guid,active:true}]};
   }});
  const observe=()=>channel.observe({condition:'bound Table format',tableDialog:mode==='undeclared'?undefined:{table,kind:'format'},ready:s=>mode==='closing'?s.ui.dialogs.length===0:true});
  if(mode==='closing'){const s=await observe();assert.equal(s.ui.dialogs.length,0);assert.equal(reads,4);assert.equal(mutations,0);}
  else if(mode!=='valid') {await assert.rejects(observe);assert.equal(mutations,0);}
  else {await observe();await channel.act({verb:'press',ref:'ui-input',key:'Tab'});assert.equal(mutations,1);}
 }
});

test('strict pre-gesture refresh preserves the requested Table page even for an offscreen result',async()=>{
 const table={view_guid:'11111111-1111-1111-1111-111111111111',port_guid:'22222222-2222-2222-2222-222222222222',table_tid:'MF;TF-1;ViewsForm;BrowseView'};
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Scenario',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const node={verified:true,document_id:'doc',workflow_id:'flow',node_id:'node',surface:'views'};
 const request={table,page:{row_offset:0,row_limit:10,column_offset:64,column_limit:2}};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:binding.workflow_ref,dom_epoch:{document:'dom',revision:1},prepared_node_context:node,
  scan:{complete:true},wizard:{status:'absent'},ui:{elements:[{ref:'ui-scroll',allowed_actions:['scroll_horizontal']}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
 let attempts=0,tableReads=0;
 const channel=createNodeProcedure({operation:{id:'table-page-refresh',deadline:10000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,
  targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>1,record:async r=>structuredClone(r),wrapMutation:(code,r)=>({r}),
  execute:async code=>{
   if(typeof code!=='string')return {operation_id:code.r.id,action_key:'ui.act',status:++attempts===1?'NOT_APPLIED':'SUCCEEDED',
    phase:attempts===1?'preconditions':'completed',cleanup_complete:true,effect_possible:attempts>1,error:{code:'UI_EPOCH_CHANGED'},trace:[]};
   if(code.includes('function workspaceUiCapability'))return {status:'SUCCEEDED',output:structuredClone(state)};
   if(code.includes('function readNodeTable')){tableReads++;assert.ok(code.includes('"column_offset":64'));return {verified:false,reason:'cell_not_visible',horizontal_window:{left:0}};}
   return {verified:true,node_context:node,tables:[{...table,active:true}]};
  }});
 const ready=s=>s.node_table?.reason==='cell_not_visible';
 const observed=await channel.observe({condition:'offscreen Table page',tablePage:request,ready});
 assert.deepEqual(observed.node_table_request,request);
 await channel.perform({condition:'reveal same Table page',initialObservation:observed,ready,
  resolve:()=>({verb:'scroll_horizontal',ref:'ui-scroll',delta_x:1000}),identity:()=>({table,page:request.page})});
 assert.equal(attempts,2);assert.equal(tableReads,2);
});

test('prepared graph and navigation observations select separate bounded roots',async()=>{
 const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const binding={document_id:'doc',workflow_ref,node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},
  prepared_node_context:{...binding.node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Import'},scan:{complete:true},wizard:{status:'absent'},
  ui:{elements:[{tid:'MF;TF-1;ModelForm;cmpDiagram',ref:'ui-graph'},{tid:'MF;TF-1;NavigationBar;NavigationPanel',ref:'ui-navigation'}],
   masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
 const roots=[];
 const channel=createNodeProcedure({operation:{id:'roots',deadline:10000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,
  targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>1,wait:async()=>{},record:async e=>structuredClone(e),wrapMutation:()=>{throw Error('Unexpected mutation');},
  execute:async code=>{if(!code.includes('"discover_roots":true'))roots.push(/"root_ref":"([^"]+)"/.exec(code)?.[1]);return {status:'SUCCEEDED',output:structuredClone(state)};}});
 await channel.observe({condition:'graph',ready:()=>true});
 const navigation=await channel.observe({condition:'navigation',readNavigation:true,ready:()=>true});
 assert.deepEqual(roots,['ui-graph','ui-navigation']);assert.equal(navigation.node_navigation_read,true);
 state.ui.elements.pop();await assert.rejects(channel.observe({condition:'missing navigation',readNavigation:true,ready:()=>true}),/navigation region unavailable/);
});

test('only the bound native output editor can pass the node procedure dialog guard',async()=>{
 for(const mode of ['bound','unbound','foreign','extra']) {
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:{prefix:'MF;TF-1',tab_tid:'tab'},dom_epoch:{document:'doc'},scan:{complete:true},
   wizard:{status:'observed',stage:'output_mapping',column_parameters:{status:'observed',portal_bound:mode!=='unbound',root_tid:'EditColumnDefForm',root_ref:'editor',selected_column:{status:'observed'}}},
   ui:{elements:[],masks:[],dialogs:[{ref:mode==='foreign'?'other':'editor',identity:{anchor_tid:'EditColumnDefForm'}}],truncated:{dialogs:false,masks:false}}};
  if(mode==='extra')state.ui.dialogs.push({ref:'question',identity:{anchor_tid:'msgbox'}});
  const channel=createNodeProcedure({operation:{id:'editor',action:{action_key:'node.apply',revision:'1'},deadline:10000,checkpoint:{document_id:'doc',workflow_ref:state.workflow_ref}},
   targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>1,wait:async()=>{},record:async e=>structuredClone(e),execute:async()=>({status:'SUCCEEDED',output:structuredClone(state)})});
  const read=()=>channel.observe({condition:'bound column editor',ready:()=>true});
  if(mode==='bound')assert.equal((await read()).wizard.column_parameters.root_ref,'editor');else await assert.rejects(read(),/mask or dialog/);
 }
});

test('output port opening uses the parent journal and receipt wrapper before any effect',async()=>{
 for(const mode of ['success','journal','transport','foreign','owner','completion','budget']) {
  const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
  const binding={document_id:'doc',workflow_ref,node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},
   prepared_node_context:{...binding.node,verified:true,surface:'graph',locked:false,tid:'MF;TF-1;Graph;Import'},scan:{complete:true},wizard:{status:'absent'},
   ui:{elements:[{tid:'MF;TF-1;ModelForm;cmpDiagram',ref:'graph'}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
  const entries=[],order=[],op={id:'parent',deadline:100000,action:{action_key:'node.apply',revision:'1'}};
  const channel=createNodeProcedure({operation:op,preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,
   now:()=>1,wait:async()=>{},maxSteps:mode==='budget'?1:5,
   record:async e=>{order.push(e.phase);entries.push(e);if(mode==='journal'&&e.phase==='node_step_prepared')throw Error('disk');if(mode==='completion'&&e.phase==='node_step_completed')return {};return structuredClone(e);},
   wrapMutation:(code,r)=>{order.push('wrapped');return {code,r};},execute:async(code,options)=>{
    if(typeof code==='string')return {status:'SUCCEEDED',output:structuredClone(state)};
    assert.ok(code.code.includes('"deadline":100000'));assert.equal(options.timeout,104999);
    order.push('effect');if(mode==='transport')throw Error('transport');
    return {status:'SUCCEEDED',operation_id:mode==='foreign'?'other':code.r.id,action_key:code.r.action_key,effect_possible:true,cleanup_complete:true,
     output:{verified:true,direction:'output',port:0,opening_operation_id:code.r.id,...binding.node,node_id:mode==='owner'?'other':'node'}};
   }});
  if(mode==='success'){
   assert.equal((await channel.openOutputPort(0)).status,'SUCCEEDED');
   assert.ok(order.indexOf('node_step_prepared')<order.indexOf('wrapped'));assert.ok(order.indexOf('wrapped')<order.indexOf('effect'));
   assert.equal(entries.find(e=>e.phase==='node_step_prepared').action.verb,'open_output_port');assert.equal(op.nodeEffectPossible,true);
   await assert.rejects(channel.act({verb:'click',ref:'graph'}),/fresh internal observation/);
  }else {await assert.rejects(channel.openOutputPort(0));
   if(['journal','budget'].includes(mode))assert.ok(!order.includes('effect'));
   if(['foreign','transport'].includes(mode)){assert.equal(op.transportUncertain,true);assert.equal(op.cleanupConfirmed,false);}
  }
 }
});

for(const direction of ['input','output'])for(const cut of [false,true])test('offscreen '+direction+' port'+(cut?' of a node with a visible sliver of its body':'')+' reveals its owned node before opening and refuses changed or uncertain navigation',async()=>{
 for(const fault of [null,'owner','transport','journal']) {
  const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
  const node={document_id:'doc',workflow_id:'flow',node_id:'node'},binding={document_id:'doc',workflow_ref,node};
  const records=[],effects=[];let revealed=false;
  const operation={id:'port',deadline:100000,action:{action_key:'node.apply',revision:'1'}};
  const channel=createNodeProcedure({operation,preparedNodeContext:binding,targetOrigin:'http://example.test',targetBuild:'7.4.2',now:()=>1,wait:async()=>{},
   record:async e=>{records.push(e);if(fault==='journal'&&e.phase==='node_step_prepared')throw Error('disk');return structuredClone(e);},
   wrapMutation:(code,r)=>({code,r}),execute:async code=>{
    if(typeof code==='string')return {status:'SUCCEEDED',output:{origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
     prepared_node_context:{...node,node_id:revealed&&fault==='owner'?'foreign':'node',verified:true,surface:'graph',locked:false,tid:'body'},wizard:{status:'absent'},
     ui:{elements:[{tid:'body',ref:'body',graph_node:{part:'body'},interaction:{state:revealed||cut?'point_observed':'outside_viewport'}},
      {tid:'body;Output_Data-0',ref:'port',interaction:{state:revealed?'point_observed':'outside_viewport'}}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}}};
    assert.equal(records.at(-1).phase,'node_step_prepared');effects.push(code.r.action_key);
    if(code.r.action_key==='node.viewport.reveal.internal'){
     if(fault==='transport')throw Error('unknown viewport reply');revealed=true;
     return {status:'SUCCEEDED',operation_id:code.r.id,action_key:code.r.action_key,effect_possible:true,cleanup_complete:true,
      output:{verified:true,node,graph_unchanged:true,fully_visible:true,settings_applied:false}};
    }
    assert.equal(revealed,true);
    return {status:'SUCCEEDED',operation_id:code.r.id,action_key:code.r.action_key,effect_possible:true,cleanup_complete:true,
     output:{verified:true,direction,port:0,opening_operation_id:code.r.id,...node}};
   }});
  if(!fault){
   assert.equal((await channel.openPort(direction,0)).status,'SUCCEEDED');
   assert.deepEqual(effects,['node.viewport.reveal.internal','node.'+direction+'_port.open.internal']);
   assert.deepEqual(records.filter(e=>e.phase==='node_step_prepared').map(e=>e.action.verb),['reveal_prepared_node','open_'+direction+'_port']);
  }else{
   await assert.rejects(channel.openPort(direction,0));
   assert.deepEqual(effects,fault==='journal'?[]:['node.viewport.reveal.internal']);
   if(fault==='transport'){assert.equal(operation.transportUncertain,true);assert.equal(operation.cleanupConfirmed,false);}
  }
 }
});

// Hunt run 05a: the values of the scenario variables open their port inside one browser call, past openPort. The view stood at
// the other end of a long scenario, so the port lay 79 px left of the window and the step was refused without any effect.
for(const fault of [null,'variables preview','still hidden','effect','other refusal','covered in view'])test('a private step whose port is out of sight runs again after its node is shown: '+(fault??'shown'),async()=>{
 const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const node={document_id:'doc',workflow_id:'flow',node_id:'node'},steps=[],records=[];let revealed=false;
 const message=fault==='other refusal'?'Existing user variable type differs; no edits applied':fault==='variables preview'?'page.evaluate: Error: Variable read target covered':'page.evaluate: Error: Port has no observed interaction point: {"port_tid":"body;Output_Var-4","port_box":[-79,152,6,9]}';
 const channel=createNodeProcedure({operation:{id:'values',deadline:100000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:{document_id:'doc',workflow_ref,node},
  targetOrigin:'http://example.test',targetBuild:'7.4.2',now:()=>1,wait:async()=>{},record:async e=>{records.push(e.phase);return structuredClone(e);},
  wrapMutation:(code,r)=>({code,r}),execute:async code=>{
   if(typeof code==='string')return {status:'SUCCEEDED',output:{origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
    prepared_node_context:{...node,verified:true,surface:'graph',locked:false,tid:'body'},wizard:{status:'absent'},
    ui:{elements:[{tid:'body',ref:'body',graph_node:{part:'body'},interaction:{state:revealed||fault==='covered in view'?'point_observed':'outside_viewport'}}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}}};
   const {id,action_key}=code.r,reply=(status,extra)=>({status,operation_id:id,action_key,effect_possible:false,cleanup_complete:true,...extra});steps.push(action_key.split('.').at(-2));
   if(action_key==='node.viewport.reveal.internal'){assert.ok(code.code.includes('"scroll":true'));revealed=true;return reply('SUCCEEDED',{output:{verified:true,node,graph_unchanged:true,fully_visible:true,settings_applied:false}});}
   if(!revealed||fault==='still hidden')return reply('NOT_APPLIED',{effect_possible:fault==='effect',output:{verified:false},error:{code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message}});
   return reply('SUCCEEDED',{effect_possible:true,output:{verified:true,node_context:node}});
  }});
 if(fault==='variables preview'){
  assert.equal((await channel.readBuiltinVariablesPreview({port_guid:'port'})).verified,true);
  assert.deepEqual(steps,['user_runtime_read','reveal','user_runtime_read']);return;
 }
 const run=channel.configureUserVariables([{name:'Month',type:'string',value:'2026-10'}],'done');
 if(fault)await assert.rejects(run,e=>e.receipt?.error?.message===message);else assert.equal((await run).verified,true);
 assert.deepEqual(steps,fault&&fault!=='still hidden'?['user_values']:['user_values','reveal','user_values']);
});

// D50 live A10 №5: the output wizard never settled, so the native opening stopped at its own deadline with a typed
// receipt. The transport timed out at that same instant (MCP -32001) and the run ended AMBIGUOUS without the reason.
// Each native step of this path keeps time after its deadline to return the receipt, as input opening already did.
for(const direction of ['input','output'])test('D50 '+direction+' port opening and its reveal outlive their native deadline to return the receipt',async()=>{
 const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const node={document_id:'doc',workflow_id:'flow',node_id:'node'},binding={document_id:'doc',workflow_ref,node};
 const timeouts={};let revealed=false;
 const channel=createNodeProcedure({operation:{id:'port',deadline:100000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,
  targetOrigin:'http://example.test',targetBuild:'7.4.2',now:()=>1,wait:async()=>{},record:async e=>structuredClone(e),
  wrapMutation:(code,r)=>({code,r}),execute:async(code,options)=>{
   if(typeof code==='string')return {status:'SUCCEEDED',output:{origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
    prepared_node_context:{...node,verified:true,surface:'graph',locked:false,tid:'body'},wizard:{status:'absent'},
    ui:{elements:[{tid:'body',ref:'body',graph_node:{part:'body'},interaction:{state:revealed?'point_observed':'outside_viewport'}}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}}};
   assert.ok(code.code.includes('"deadline":100000'));timeouts[code.r.action_key]=options.timeout;
   if(code.r.action_key==='node.viewport.reveal.internal'){revealed=true;
    return {status:'SUCCEEDED',operation_id:code.r.id,action_key:code.r.action_key,effect_possible:true,cleanup_complete:true,
     output:{verified:true,node,graph_unchanged:true,fully_visible:true,settings_applied:false}};}
   return {status:'SUCCEEDED',operation_id:code.r.id,action_key:code.r.action_key,effect_possible:true,cleanup_complete:true,
    output:{verified:true,direction,port:0,opening_operation_id:code.r.id,...node}};
  }});
 assert.equal((await channel.openPort(direction,0)).status,'SUCCEEDED');
 assert.deepEqual(timeouts,{'node.viewport.reveal.internal':104999,['node.'+direction+'_port.open.internal']:104999});
});

test('calculator parameter portal admits only its bound modal background',async()=>{
 for(const mode of ['bound','foreign_dialog','foreign_selection','foreign_mask','busy','extra_dialog']) {
  const base='MF;TF-1;WizrdMCF';
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:{prefix:'MF;TF-1',tab_tid:'tab'},dom_epoch:{document:'doc'},scan:{complete:true},
   wizard:{status:'observed',stage:'calculator',root_tid:base,root_ref:'wizard',expression_selection:{status:'observed',name:'Expr1'},
    expression_parameters:{status:'observed',root_ref:'editor',selected_expression:{tid:base+';CalcDataWizard;colExpressionName_Expr1'}}},
   ui:{elements:[{tid:base+';ExprDataEditForm',ref:'editor'}],masks:[{kind:'modal_background',target_tid:base,ref:'wizard'}],
    dialogs:[{ref:'editor',identity:{anchor_tid:base+';ExprDataEditForm'}}],truncated:{dialogs:false,masks:false}}};
  if(mode==='foreign_dialog')state.ui.dialogs[0].ref='other';
  if(mode==='foreign_selection')state.wizard.expression_parameters.selected_expression.tid+='Other';
  if(mode==='foreign_mask')state.ui.masks[0].target_tid='Other';
  if(mode==='busy')state.ui.masks[0].kind='loading';
  if(mode==='extra_dialog')state.ui.dialogs.push({ref:'other',identity:{anchor_tid:'msgbox'}});
  let clock=1;const roots=[];
  const channel=createNodeProcedure({operation:{id:'calc',action:{action_key:'node.apply',revision:'1'},deadline:10000,checkpoint:{document_id:'doc',workflow_ref:state.workflow_ref}},
   targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>clock++,wait:async()=>{clock+=1000},record:async e=>structuredClone(e),
   execute:async code=>{if(!code.includes('"discover_roots":true'))roots.push(code.includes('"root_ref":"editor"'));return {status:'SUCCEEDED',output:structuredClone(state)};}});
  const read=()=>channel.observe({condition:'calculator editor',ready:()=>true,timeoutMs:2000});
  if(mode==='bound'){assert.equal((await read()).wizard.expression_parameters.root_ref,'editor');assert.ok(roots.every(Boolean));}
  else await assert.rejects(read());
 }
});


test('cancelled observation is journaled as read-only and cannot authorize a gesture',async()=>{
 let controller=new AbortController();
 const signal={throwIfAborted:()=>controller.signal.throwIfAborted(),get aborted(){return controller.signal.aborted;},get reason(){return controller.signal.reason;}};
 const f=fixture({signal});
 await assert.rejects(f.channel.observe({condition:'identified execution wait',ready:()=>{controller.abort(Error('local cancel'));return false;}}),/local cancel/);
 const interrupted=f.records.at(-1);assert.equal(interrupted.phase,'node_observation_interrupted');assert.equal(interrupted.step,1);
 assert.equal(interrupted.effect_possible,false);assert.equal(interrupted.cleanup_complete,true);assert.ok(!f.events.includes('mutated'));
 controller=new AbortController();
 await assert.rejects(f.channel.act({verb:'click',ref:'ui-button'}),/fresh internal observation/);
 await f.channel.observe({condition:'fresh resumed read',ready:()=>true});assert.equal(f.channel.steps,2);
});
test('failed interruption journal cannot supply a safe continuation proof',async()=>{
 const controller=new AbortController(),f=fixture({signal:controller.signal,recordFailure:'node_observation_interrupted'});
 await assert.rejects(f.channel.observe({condition:'wait',ready:()=>{controller.abort(Error('local cancel'));return false;}}),/disk failure/);
 assert.ok(!f.records.some(e=>e.phase==='node_observation_interrupted'));assert.ok(!f.events.includes('mutated'));
});


test('preflight and configuration channels share collision-free internal receipts', async () => {
  const preflight = fixture();
  const configure = fixture({sharedOperation: preflight.operation});
  for (const f of [preflight, configure, preflight]) {
    await f.channel.observe({condition: 'owned field', ready: () => true});
    await f.channel.act({verb: 'click', ref: 'ui-button'});
  }
  const ids = [...preflight.records, ...configure.records]
    .filter(r => r.phase === 'node_step_prepared').map(r => r.internal_operation_id);
  assert.deepEqual(ids.sort(), ['parent:n2', 'parent:n4', 'parent:n6']);
  assert.equal(new Set(ids).size, 3);
});

test('refresh authorization keeps the shared operation sequence after preflight',async()=>{
 const f=recoveryFixture({initialSequence:7});await f.perform();
 for(const e of f.records)assert.equal(e.internal_operation_id,'recovery:n'+e.step);
 const auth=f.records.find(e=>e.phase==='node_step_refresh_authorized');assert.ok(auth.step>7);
});

test('reform global editor and its dropdown use bounded roots with strict owner guards',async()=>{
 for(const mode of ['bound','dropdown','unbound','foreign','busy','duplicate']){
  const base='MF;TF-1;WizrdMCF',editor='EditReformColumnDefForm';
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:{prefix:'MF;TF-1',tab_tid:'tab'},dom_epoch:{document:'doc'},scan:{complete:true},
   wizard:{status:'observed',stage:'field_parameters',root_tid:base,root_ref:'wizard',reform_parameters:{status:'observed',portal_bound:mode!=='unbound',root_tid:editor,root_ref:'editor',selected_column:{status:'observed',name:'Amount'}}},
   ui:{elements:[{tid:editor,ref:'editor'}],masks:[{kind:mode==='busy'?'loading':'modal_background',target_tid:base,ref:'wizard'}],
    dialogs:[{ref:mode==='foreign'?'other':'editor',identity:{anchor_tid:editor}}],truncated:{dialogs:false,masks:false}}};
  if(mode==='dropdown')state.ui.elements.push({tid:editor+';cbxDataType;boundlist',ref:'choices'});
  if(mode==='duplicate')state.ui.elements.push({tid:base+';EditReformColumnDefForm',ref:'duplicate'});
  let clock=1;const roots=[];
  const channel=createNodeProcedure({operation:{id:'reform',action:{action_key:'node.apply',revision:'1'},deadline:10000,checkpoint:{document_id:'doc',workflow_ref:state.workflow_ref}},targetOrigin:state.origin,targetBuild:state.loginom_build,
   now:()=>clock++,wait:async()=>{clock+=1000},record:async e=>structuredClone(e),execute:async code=>{if(!code.includes('"discover_roots":true'))roots.push(/"root_ref":"([^"]+)"/.exec(code)?.[1]);return {status:'SUCCEEDED',output:structuredClone(state)};}});
  const read=()=>channel.observe({condition:'bound reform editor',ready:()=>true,timeoutMs:2000});
  if(['bound','dropdown'].includes(mode)){await read();assert.deepEqual(roots,[mode==='dropdown'?'choices':'editor']);}else await assert.rejects(read());
 }
});

test('detached root before a gesture refreshes only the unchanged bound action',async()=>{
 const receipt={phase:'observing',error:{code:'UI_ROOT_STALE'}};
 const good=recoveryFixture({receipt});await good.perform();assert.equal(good.mutations,2);
 for(const patch of [{effect_possible:true},{cleanup_complete:false},{phase:'applying'},{trace:[{event:'ui_gesture_applied'}]}]){
  const bad=recoveryFixture({receipt:{...receipt,...patch}});await assert.rejects(bad.perform());assert.equal(bad.mutations,1);
 }
 for(const changed of ['changedIdentity','changedIntent']){
  const bad=recoveryFixture({receipt,[changed]:true});await assert.rejects(bad.perform(),/target or intent changed/);assert.equal(bad.mutations,1);
 }
 const limit=recoveryFixture({receipt,refusals:10});await assert.rejects(limit.perform());assert.equal(limit.mutations,3);
});

test('readiness elapsed time and timeout survive a backward wall-clock correction', async () => {
  let wall = 1000, monotonic = 0;
  const f = fixture({ now: () => (wall -= 100), monotonicNow: () => (monotonic += 5) });
  await f.channel.observe({ condition: 'button usable', ready: () => true });
  const completed = f.records.find(r => r.phase === 'node_observation_completed');
  assert.ok(completed.readiness.elapsed_ms > 0);
  await assert.rejects(f.channel.observe({ condition: 'missing editor', ready: () => false, timeoutMs: 30 }), /readiness timeout/);
  assert.ok(f.records.find(r => r.phase === 'node_observation_timeout').elapsed_ms >= 30);
  assert.ok(!f.events.includes('mutated'));
});

for(const mode of ['ready_after_load','still_loading','foreign_dialog','wrong_operator'])
 test('filter modal loading is wait-only: '+mode,async()=>{
  let clock=0;
  const f=fixture({now:()=>++clock});
  const root='MF;TF-1;WizrdMCF',tid=root+';ModalWindow_BetweenValuesEditor';
  f.state.wizard={status:'observed',stage:'row_filter',root_tid:root,root_ref:'wizard'};
  f.state.node_filter={verified:true,rows:[{record_id:'row',operator_code:mode==='wrong_operator'?4:8}],selection:['row'],dialogs:[]};
  f.state.ui.dialogs=[{ref:'range',identity:{anchor_tid:mode==='foreign_dialog'?'foreign':tid}}];
  f.state.ui.masks=[{kind:'busy',ref:'range',dialog_ref:'range',target_tid:tid}];
  const read=f.channel.observe({condition:'owned filter range',timeoutMs:30,ready:()=>true});
  if(mode==='ready_after_load'){
   // Initial asynchronous observation sees loading; the next one sees a bound editor.
   await Promise.resolve();await Promise.resolve();await Promise.resolve();
   f.state.ui.masks=[];f.state.node_filter.dialogs=[{root_tid:tid,record_id:'row'}];
   await read;
   assert.equal(f.records.find(r=>r.phase==='node_observation_sample').readiness.satisfied,false);
  }else await assert.rejects(read,mode==='still_loading'?/readiness timeout/:/blocked/);
  assert.ok(!f.events.includes('mutated'));
 });

for(const mode of ['ready','loading','unverified_without_mask','foreign_dialog','foreign_mask'])test('preview loading permits only a bounded owned wait: '+mode,async()=>{
 const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const binding={document_id:'doc',workflow_ref,node:{document_id:'doc',workflow_id:'flow',node_id:'source'}};
 const root=workflow_ref.prefix+';ModelForm;PreviewWindow',node={...binding.node,verified:true,surface:'graph'};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'doc',revision:1},prepared_node_context:node,scan:{complete:true},wizard:{status:'absent'},
  ui:{elements:[],masks:mode==='unverified_without_mask'?[]:[{kind:'busy',dialog_ref:'preview',target_tid:mode==='foreign_mask'?'foreign':root+';PreviewForm'}],
   dialogs:[{ref:'preview',identity:{anchor_tid:mode==='foreign_dialog'?'foreign':root}}],truncated:{dialogs:false,masks:false}}};
 let clock=0,reads=0;const records=[];
 const channel=createNodeProcedure({operation:{id:'preview',deadline:10000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,
  now:()=>++clock,wait:async()=>{},record:async e=>{records.push(e);return structuredClone(e);},execute:async code=>{
   if(code.includes('function workspaceUiCapability'))return {status:'SUCCEEDED',output:structuredClone(state)};
   reads++;if(mode==='ready'&&reads>1){state.ui.masks=[];return {verified:true,node_id:'source',root_tid:root};}
   return {verified:false,reason:'preview_visible_form'};
  }});
 const read=channel.observe({condition:'preview ready',readPreview:true,timeoutMs:60,ready:s=>s.node_preview_schema?.verified===true});
 if(mode==='ready'){await read;assert.equal(records.find(r=>r.phase==='node_observation_sample').readiness.satisfied,false);}
 else await assert.rejects(read,mode==='loading'?/readiness timeout/:/blocked/);
 assert.equal(records.some(r=>r.phase==='node_step_prepared'),false);
 if(['unverified_without_mask','foreign_dialog','foreign_mask'].includes(mode)){
  const refused=records.find(r=>r.phase==='node_observation_context_refused');
  assert.equal(refused.reason,'Node procedure is blocked by a mask or dialog');
  assert.equal(refused.outcome.output.node_preview_schema.reason,'preview_visible_form');
  assert.deepEqual(refused.outcome.output.ui,state.ui);
  await assert.rejects(channel.act({verb:'click',ref:'preview'}),/fresh internal observation/);
 }
});

test('replacement type menu uses its unique portal only during replacement observation',async()=>{
 const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const binding={document_id:'doc',workflow_ref,node:{document_id:'doc',workflow_id:'flow',node_id:'replace'}};
 const node={...binding.node,verified:true,surface:'wizard'},base='MF;TF-1;WizrdMCF';
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},prepared_node_context:node,scan:{complete:true},
  wizard:{status:'observed',stage:'replacement',root_tid:base,root_ref:'wizard'},ui:{elements:[{tid:base+';ReplaceColumnsWizard;btnTypeChange;mn',ref:'menu'}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
 const roots=[];
 const channel=createNodeProcedure({operation:{id:'replacement-menu',deadline:10000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,
  now:()=>1,wait:async()=>{},record:async e=>structuredClone(e),execute:async code=>{
   if(code.includes('function workspaceUiCapability')){if(!code.includes('"discover_roots":true'))roots.push(/"root_ref":"([^"]+)"/.exec(code)?.[1]);return {status:'SUCCEEDED',output:structuredClone(state)};}
   return {verified:true,node_context:node};
  }});
 await channel.observe({condition:'replacement result type menu',readReplacement:true,ready:()=>true});assert.equal(roots.at(-1),'menu');
 await channel.observe({condition:'ordinary wizard',ready:()=>true});assert.equal(roots.at(-1),'wizard');
 state.ui.elements.push({...state.ui.elements[0],ref:'other'});await assert.rejects(channel.observe({condition:'ambiguous type menu',readReplacement:true,ready:()=>true}),/menu is ambiguous/);
});

test('Join link menu uses a unique bounded portal only during Join observation',async()=>{
 const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const binding={document_id:'doc',workflow_ref,node:{document_id:'doc',workflow_id:'flow',node_id:'join'}};
 const node={...binding.node,verified:true,surface:'wizard'};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},prepared_node_context:node,scan:{complete:true},
  wizard:{status:'observed',stage:'join',root_tid:'MF;TF-1;WizrdMCF',root_ref:'wizard'},ui:{elements:[{tid:'mn',ref:'menu'}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
 const roots=[];
 const channel=createNodeProcedure({operation:{id:'join-menu',deadline:10000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,
  now:()=>1,wait:async()=>{},record:async e=>structuredClone(e),execute:async code=>{
   if(code.includes('function workspaceUiCapability')){if(!code.includes('"discover_roots":true'))roots.push(/"root_ref":"([^"]+)"/.exec(code)?.[1]);return {status:'SUCCEEDED',output:structuredClone(state)};}
   return {verified:true,node_context:node};
  }});
 await channel.observe({condition:'Join remove menu',readJoin:true,ready:()=>true});assert.equal(roots.at(-1),'menu');
 await channel.observe({condition:'ordinary wizard',ready:()=>true});assert.equal(roots.at(-1),'wizard');
 state.ui.elements.push({tid:'mn',ref:'other'});await assert.rejects(channel.observe({condition:'ambiguous menu',readJoin:true,ready:()=>true}),/menu is ambiguous/);
});

test('Union automatic menu is read outside the wizard and refuses duplicate portals',async()=>{
 const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
 const binding={document_id:'doc',workflow_ref,node:{document_id:'doc',workflow_id:'flow',node_id:'union'}};
 const node={...binding.node,verified:true,surface:'wizard'};
 const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},prepared_node_context:node,scan:{complete:true},
  wizard:{status:'observed',stage:'union',root_tid:'MF;TF-1;WizrdMCF',root_ref:'wizard'},ui:{elements:[{tid:'mnUnionGrid',ref:'menu'}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
 const roots=[];
 const channel=createNodeProcedure({operation:{id:'union-menu',deadline:10000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,
  now:()=>1,wait:async()=>{},record:async e=>structuredClone(e),execute:async code=>{
   if(code.includes('function workspaceUiCapability')){if(!code.includes('"discover_roots":true'))roots.push(/"root_ref":"([^"]+)"/.exec(code)?.[1]);return {status:'SUCCEEDED',output:structuredClone(state)};}
   return {verified:true,node_context:node};
  }});
 await channel.observe({condition:'Union automatic menu',readUnion:true,ready:()=>true});assert.equal(roots.at(-1),'menu');
 await channel.observe({condition:'ordinary wizard',ready:()=>true});assert.equal(roots.at(-1),'wizard');
 state.ui.elements.push({tid:'mnUnionGrid',ref:'other'});await assert.rejects(channel.observe({condition:'duplicate Union menu',readUnion:true,ready:()=>true}),/menu is ambiguous/);
});

test('CrossTable editors are read through their portal only with matching native selected role',async()=>{
 for(const name of ['ColumnEditDialog','FactorEditDialog'])for(const fault of ['none','role','record','owner','duplicate','foreign_dialog']){
  const ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'path',label:'Scenario'}]};
  const base=ref.prefix+';WizrdMCF',tid=base+';'+name,node={document_id:'doc',workflow_id:'wf',node_id:'cross'};
  const owner={...node,verified:true,surface:'wizard',tid:base};
  const native={verified:true,node_context:owner,selected_used:['r'],input_fields:[{record_id:'r',disposition:name==='ColumnEditDialog'?1:3}],dialogs:[{name,tid}]};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:ref,dom_epoch:{document:'dom',revision:1},prepared_node_context:owner,scan:{complete:true},
   wizard:{status:'observed',stage:'crosstable',root_tid:base,root_ref:'wizard'},
   ui:{elements:[{tid,ref:'editor'}],dialogs:[{ref:'editor',identity:{anchor_tid:tid}}],masks:[],truncated:{dialogs:false,masks:false}}};
  if(fault==='role')native.input_fields[0].disposition=0;
  if(fault==='record')native.selected_used=['foreign'];
  if(fault==='owner')native.node_context={...owner,node_id:'foreign'};
  if(fault==='duplicate')state.ui.elements.push({tid:base+';'+(name==='ColumnEditDialog'?'FactorEditDialog':'ColumnEditDialog'),ref:'other'});
  if(fault==='foreign_dialog')state.ui.dialogs[0].identity.anchor_tid='Other;'+name;
  const roots=[];let clock=1;
  const channel=createNodeProcedure({operation:{id:'cross',deadline:10000,action:{action_key:'node.apply',revision:'1'}},preparedNodeContext:{document_id:'doc',workflow_ref:ref,node},
   targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>clock++,wait:async()=>{clock+=1000},record:async e=>structuredClone(e),execute:async code=>{
    if(code.includes('function readCrossTableBrowser'))return structuredClone(native);
    if(!code.includes('"discover_roots":true'))roots.push(/"root_ref":"([^"]+)"/.exec(code)?.[1]);
    return {status:'SUCCEEDED',output:structuredClone(state)};
   }});
  const read=()=>channel.observe({condition:'CrossTable editor',readCrossTable:true,ready:()=>true,timeoutMs:2000});
  if(fault==='none'){await read();assert.ok(roots.length&&roots.every(r=>r==='editor'));}
  else await assert.rejects(read());
 }
});

test('pre-gesture recovery retains the handler stability condition',async()=>{const f=recoveryFixture({confirmIdentity:s=>s.binding});await f.perform();const observations=f.records.filter(e=>e.phase==='node_observation_completed');assert.equal(observations.length,2);assert.ok(observations.every(e=>e.readiness.required_samples===2));assert.equal(f.records.filter(e=>e.phase==='node_observation_sample').length,4);assert.equal(f.mutations,2);});

test('duplicate global role editor and its dropdown use bounded roots with strict owner guards',async()=>{
 for(const mode of ['bound','dropdown','unbound','foreign','busy','duplicate']){
  const base='MF;TF-1;WizrdMCF',editor='EditTuneColumnDefForm';
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:{prefix:'MF;TF-1',tab_tid:'tab'},dom_epoch:{document:'doc'},scan:{complete:true},
   wizard:{status:'observed',stage:'input_mapping',root_tid:base,root_ref:'wizard',column_parameters:{status:'observed',portal_bound:mode!=='unbound',root_tid:editor,root_ref:'editor',selected_column:{status:'observed',name:'Amount'}}},
   ui:{elements:[{tid:editor,ref:'editor'}],masks:mode==='busy'?[{kind:'loading',target_tid:base,ref:'wizard'}]:[],
    dialogs:[{ref:mode==='foreign'?'other':'editor',identity:{anchor_tid:editor}}],truncated:{dialogs:false,masks:false}}};
  if(mode==='dropdown')state.ui.elements.push({tid:editor+';cbxUsageType;boundlist',ref:'choices'});
  if(mode==='duplicate')state.ui.elements.push({tid:editor,ref:'duplicate'});
  let clock=1;const roots=[];
  const channel=createNodeProcedure({operation:{id:'reform',action:{action_key:'node.apply',revision:'1'},deadline:10000,checkpoint:{document_id:'doc',workflow_ref:state.workflow_ref}},targetOrigin:state.origin,targetBuild:state.loginom_build,
   now:()=>clock++,wait:async()=>{clock+=1000},record:async e=>structuredClone(e),execute:async code=>{if(!code.includes('"discover_roots":true'))roots.push(/"root_ref":"([^"]+)"/.exec(code)?.[1]);return {status:'SUCCEEDED',output:structuredClone(state)};}});
  const read=()=>channel.observe({condition:'bound duplicate editor',ready:()=>true,timeoutMs:2000});
  if(['bound','dropdown'].includes(mode)){await read();assert.deepEqual(roots,[mode==='dropdown'?'choices':'editor']);}else await assert.rejects(read());
 }
});
for(const box of ['msgbox','msgbox-1'])
test('missing values prompt is read through its portal and requires a bound constant field'+(box==='msgbox'?'':' [numbered '+box+', D48b]'),async()=>{
 for(const fault of ['none','title','field','method','control','signature']){
  const node={document_id:'doc',workflow_id:'wf',node_id:'node'},ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'path',label:'workflow'}]},base='MF;TF-1;WizrdMCF';
  const native={verified:true,node_context:{verified:true,...node,surface:'wizard',tid:base},method_context:{field_name:'Note',record_id:'r'},fields:[{name:fault==='field'?'other':'Note',record_id:'r',used:true,type:'string',method:fault==='method'?'mean':'constant'}]};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:ref,dom_epoch:{document:'doc'},prepared_node_context:native.node_context,scan:{complete:true},wizard:{status:'observed',stage:'missing_values',root_ref:'wizard',root_tid:base},ui:{masks:[],dialogs:[{ref:'portal',title:fault==='title'?'Other':'Редактирование значения замены для пропусков'}],truncated:{dialogs:false,masks:false},elements:['cnt;cnt;txt','tlb;ok','tlb;cancel'].map(part=>{const tid=box+';'+part;return {tid,ref:tid,identity:{anchor_tid:tid},signature:{dialog_ref:fault==='signature'?'other':'portal'}};})}};
  if(fault==='control')state.ui.elements.pop();let clock=1;const roots=[];
  const channel=createNodeProcedure({operation:{id:'mv-prompt',action:{action_key:'node.apply',revision:'1'},deadline:10000},preparedNodeContext:{document_id:'doc',workflow_ref:{...ref,workflow_id:'wf'},node},targetOrigin:state.origin,targetBuild:state.loginom_build,now:()=>clock++,wait:async()=>{clock+=1000},record:async e=>structuredClone(e),execute:async code=>{
   if(code.includes('function readMissingValuesBrowser'))return structuredClone(native);
   if(!code.includes('"discover_roots":true'))roots.push(/"root_ref":"([^"]+)"/.exec(code)?.[1]);
   return {status:'SUCCEEDED',output:structuredClone(state)};
  }});
  const read=()=>channel.observe({condition:'owned prompt',readMissingValues:true,ready:()=>true,timeoutMs:2000});
  if(fault==='none'){await read();assert.ok(roots.includes('portal'));}else await assert.rejects(read());
 }
});

for(const code of ['UI_REFERENCE_STALE'])test('a source body proof permits only one strict '+code+' refusal refresh',async()=>{
 for(const refusals of [1,2]){
  const f=recoveryFixture({refusals,receipt:{error:{code}},refreshReplacedBody:()=>true});
  if(refusals===1)await f.perform();else await assert.rejects(f.perform());
  assert.equal(f.mutations,2);const events=f.records.filter(e=>e.phase==='node_step_refresh_authorized');
  assert.equal(events.length,1);assert.equal(events[0].reason,'prepared_graph_body_replaced');
 }
});
for(const code of ['UI_REFERENCE_STALE','UI_REFERENCE_OBSCURED'])for(const [name,options] of Object.entries({
 noOptIn:{refreshReplacedBody:undefined},unproved:{refreshReplacedBody:()=>false},
 effect:{receipt:{effect_possible:true}},ambiguous:{receipt:{status:'AMBIGUOUS'}},cleanup:{receipt:{cleanup_complete:false}},
 gesture:{receipt:{trace:[{event:'ui_gesture_applied'}]}},preconditions:{receipt:{trace:[{event:'ui_preconditions_verified'}]}},
 missingTrace:{receipt:{trace:undefined}},wrongPhase:{receipt:{phase:'applying'}},wrongError:{receipt:{error:{code:'UI_CONTEXT_CHANGED'}}},
 journal:{recordFailure:true},identity:{changedIdentity:true},intent:{changedIntent:true},
}))test(code+' source body refresh refuses '+name,async()=>{
 const f=recoveryFixture({refreshReplacedBody:()=>true,...options,receipt:{error:{code},...options.receipt}});
 await assert.rejects(f.perform());assert.equal(f.mutations,1);
});
for(const code of ['UI_REFERENCE_STALE','UI_REFERENCE_OBSCURED'])for(const kind of ['cancel','deadline'])test(code+' source body refresh respects fresh '+kind,async()=>{
 const controller=new AbortController();let clock=1;
 const f=recoveryFixture({receipt:{error:{code}},refreshReplacedBody:()=>true,now:()=>clock,signal:controller.signal,
 onRefresh:()=>{if(kind==='cancel')controller.abort();else clock=10000;}});
 await assert.rejects(f.perform());assert.equal(f.mutations,1);
});


test('an incomplete observation preserves the original refusal in the journal',async()=>{
 const f=fixture({staleReads:3});
 await assert.rejects(f.channel.observe({condition:'closed dialog',ready:()=>true}),error=>{
  assert.match(error.message,/UI_ROOT_STALE/);
  assert.equal(error.nodeObservationRefusal.error.code,'UI_ROOT_STALE');return true;
 });
 const refused=f.records.filter(r=>r.phase==='node_observation_refused');
 assert.equal(refused.length,1);assert.equal(refused[0].outcome.error.code,'UI_ROOT_STALE');
 assert.ok(!f.events.includes('mutated'));
});

// Run 09a: a page too large to read stopped the step, and the release read the same page and asked the person to press
// Cancel. Whose wizard it is and its buttons are read with any region, also with the Close button alone.
for(const fault of [null,'ui-close'])test('a wizard too large to read is released by its own Close button: '+(fault??'none'),async()=>{
 const ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]},node={document_id:'doc',workflow_id:'wf',node_id:'node'};
 let open=true;const roots=[],actions=[],records=[];
 const state=()=>({origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
  prepared_node_context:{...node,verified:true,surface:open?'wizard':'graph',locked:false,tid:open?'MF;TF-1;WizrdMCF':'MF;TF-1;Graph;Calc'},
  wizard:open?{status:'observed',root_ref:'ui-wizard',root_tid:'MF;TF-1;WizrdMCF',stage:'calculator',owner_context:{status:'observed'}}:{status:'absent'},
  ui:{elements:open?[{ref:'ui-close',tid:'MF;TF-1;WizrdMCF;btnClose',allowed_actions:['click']}]:[{ref:'ui-graph',tid:'MF;TF-1;ModelForm;cmpDiagram',allowed_actions:[]}],
   dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}});
 const limit={status:'NOT_APPLIED',action_key:'workspace.observe',phase:'observing',effect_possible:false,cleanup_complete:true,
  error:{code:'UI_SCAN_LIMIT'},output:{observation_required:true,scan:{complete:false,limit_exceeded:true}},trace:[{event:'ui_scan_limit',limit_kind:'elements',scan_stage:'collect'}]};
 const channel=createNodeProcedure({operation:{id:'release',deadline:90000,action:{action_key:'node.apply',revision:'1'}},
  preparedNodeContext:{document_id:'doc',workflow_ref:ref,node},targetOrigin:'http://example.test',targetBuild:'7.4.2',now:()=>1,monotonicNow:()=>1,
  record:async e=>{records.push(e.phase);return structuredClone(e);},wrapMutation:(code,reference)=>({code,reference}),
  execute:async code=>{
   if(typeof code!=='string'){actions.push(code.reference.id);open=false;
    return {status:'SUCCEEDED',action_key:'ui.act',operation_id:code.reference.id,cleanup_complete:true,effect_possible:true,output:state()};}
   if(code.includes('"discover_roots":true')){
    // Discovery names regions, without actions; the Close button is one of them.
    const output=state();for(const e of output.ui.elements)e.allowed_actions=[];
    return {status:'SUCCEEDED',output};}
   const root=/"root_ref":"([^"]+)"/.exec(code)?.[1];roots.push(root);
   return root==='ui-wizard'||root===fault?structuredClone(limit):{status:'SUCCEEDED',output:state()};
  }});
 const release=()=>channel.observe({condition:'stopped node release surface',releaseWizard:true,ready:s=>['absent','observed'].includes(s.wizard?.status)});
 if(fault){await assert.rejects(release(),/UI_SCAN_LIMIT/);assert.deepEqual(roots,['ui-wizard','ui-close']);return;}
 const closed=await closePreparedWizard(channel,{initialObservation:await release()});
 assert.equal(closed.draft_discarded,true);
 assert.equal(actions.length,1);
 assert.equal(roots.filter(root=>root==='ui-wizard').length,1);
 assert.ok(records.includes('node_observation_narrowed'));
});

test('D74 receipt guards every unmasked read and the first transport deadline',async()=>{
 for(const fault of [null,'graph_return','replacement','late_replacement','graph_only','port','expired','slow_roots','slow_detail','slow_ack']) {
  let clock=fault==='expired'?1000:1,reads=0;
  const ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]},node={document_id:'doc',workflow_id:'wf',node_id:'node'};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
   prepared_node_context:{...node,verified:true,surface:fault==='graph_return'?'graph':'wizard',tid:'MF;TF-1;WizrdMCF'},
   wizard:fault==='graph_return'?{status:'absent'}:{status:'observed',root_ref:fault==='replacement'?'ui-replacement':'ui-original',root_tid:'MF;TF-1;WizrdMCF',stage:'sorting',owner_context:{status:'observed'}},
   ui:{elements:[],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}};
  const operation={id:'release',deadline:90000,action:{action_key:'node.apply',revision:'1'}};
  const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:ref,node},targetOrigin:state.origin,targetBuild:state.loginom_build,
   now:()=>clock,monotonicNow:()=>clock,record:async e=>{if(fault==='slow_ack'&&e.phase==='node_observation_completed')clock=1000;return structuredClone(e);},
   execute:async(_code,options)=>{
    assert.ok(options.timeout>0&&options.timeout<=1000-clock);reads++;
    if(fault==='slow_roots')clock+=1200;
    if(fault==='slow_detail')clock+=600;
    if(fault==='late_replacement'&&reads===2)state.wizard.root_ref='ui-replacement';
    return {status:'SUCCEEDED',output:structuredClone(state)};
   },wrapMutation:()=>{throw Error('No gesture permitted');}});
  const run=()=>channel.observe({condition:'receipt-bound release',releaseWizard:true,
   settleWizard:{root_ref:'ui-original',graph_only:['graph_only','graph_return'].includes(fault),deadline:1000,
    node:{...node,...(fault==='port'?{input_port:{port_guid:'original'}}:{})}},ready:()=>true});
  if(!fault||fault==='graph_return')await run();else await assert.rejects(run(),/context|deadline|timeout/i);
  if(fault==='expired')assert.equal(reads,0);
  if(fault==='slow_roots')assert.equal(reads,1);
  if(fault==='slow_detail')assert.equal(reads,2);
  assert.equal(operation.deadline,90000);
 }
});

test('D74 ordinary readiness waits only for its own wizard mask under the original deadline',async()=>{
 for(const fault of [null,'foreign','node','expired']) {
  let time=1,mutations=0;
  const ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]},node={document_id:'doc',workflow_id:'wf',node_id:'node'};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
   prepared_node_context:{...node,verified:true,surface:'wizard',tid:'MF;TF-1;WizrdMCF'},
   wizard:{status:'observed',root_ref:'wizard',root_tid:'MF;TF-1;WizrdMCF',stage:'output_mapping'},
   ui:{elements:[],dialogs:[],masks:[{kind:'busy',ref:'wizard',target_tid:'MF;TF-1;WizrdMCF',dialog_ref:null}],truncated:{dialogs:false,masks:false}}};
  const operation={id:'parent',deadline:30000,action:{action_key:'node.apply',revision:'1'}};
  const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:ref,node},targetOrigin:state.origin,targetBuild:state.loginom_build,
   now:()=>time,monotonicNow:()=>time,wait:async ms=>{time+=ms;if(!fault&&time>=25000)state.ui.masks=[];
    if(fault==='foreign'&&time>=1000)state.ui.masks[0].target_tid='foreign';if(fault==='node'&&time>=1000)state.prepared_node_context.node_id='other';},
   record:async e=>structuredClone(e),execute:async code=>{assert.equal(typeof code,'string');return {status:'SUCCEEDED',output:structuredClone(state)};},wrapMutation:()=>{mutations++;}});
  const run=()=>channel.observe({condition:'owned wizard ready',ready:()=>true,timeoutMs:1000});
  if(fault)await assert.rejects(run());else{await run();assert.ok(time>=25000);}
  assert.equal(operation.deadline,30000);assert.equal(mutations,0);
 }
});

test('D74 receipt returning to graph cannot authorize another wizard during settlement',async()=>{
 for(const fault of [null,'wizard','foreign']) {
  let time=1,mutations=0;
  const ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]},node={document_id:'doc',workflow_id:'wf',node_id:'node'};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
   prepared_node_context:{...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Import'},wizard:{status:'absent'},
   ui:{elements:[],dialogs:[],masks:[{kind:'busy',ref:'model',target_tid:'MF;TF-1;ModelForm',graph_loading_owner_ref:'model',dialog_ref:null}],truncated:{dialogs:false,masks:false}}};
  const operation={id:'parent',deadline:30000,action:{action_key:'node.apply',revision:'1'}};
  const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:ref,node},targetOrigin:state.origin,targetBuild:state.loginom_build,
   now:()=>time,monotonicNow:()=>time,wait:async ms=>{time+=ms;
    if(fault==='wizard'){state.prepared_node_context.surface='wizard';state.prepared_node_context.tid='MF;TF-1;WizrdMCF';
     state.wizard={status:'observed',root_ref:'wizard',root_tid:'MF;TF-1;WizrdMCF'};
     state.ui.masks=[{kind:'busy',ref:'wizard',target_tid:'MF;TF-1;WizrdMCF',dialog_ref:null}];}
    if(fault==='foreign')state.ui.masks[0].target_tid='foreign';
    if(!fault&&time>=25000)state.ui.masks=[];},record:async e=>structuredClone(e),
   execute:async()=>({status:'SUCCEEDED',output:structuredClone(state)}),wrapMutation:()=>{mutations++;}});
  const run=()=>channel.observe({condition:'cancelled graph ready',releaseWizard:true,settleWizard:{graph_only:true,node,deadline:30000},ready:()=>true,timeoutMs:1000});
  if(fault)await assert.rejects(run());else{await run();assert.ok(time>=25000);}
  assert.equal(operation.deadline,30000);assert.equal(mutations,0);
 }
});

test('D75 launched own graph waits read-only through running epochs before console gesture',async()=>{
 for(const fault of [null,'epoch','foreign','unknown','expired']) {
  let time=1,mutatedAt,attempts=0,gestures=0;
  const ref={workflow_id:'wf',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]},node={document_id:'doc',workflow_id:'wf',node_id:'node'};
  const button={tid:'MF;cntMain;tlbMainToolbar;btnProgress',ref:'ui-progress',signature:{tag:'button'},allowed_actions:['click'],enabled:true};
  const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref:ref,dom_epoch:{document:'dom',revision:1},scan:{complete:true},
   prepared_node_context:{...node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Import',locked:fault!=='epoch'},wizard:{status:'absent'},
   ui:{elements:[{tid:'MF;cntMain;tlbMainToolbar',ref:'toolbar'},button],dialogs:[],masks:[],truncated:{dialogs:false,masks:false}}};
  const operation={id:'parent',deadline:30000,action:{action_key:'node.apply',revision:'1'}};
  const channel=createNodeProcedure({operation,preparedNodeContext:{document_id:'doc',workflow_ref:ref,node},targetOrigin:state.origin,targetBuild:state.loginom_build,
   now:()=>time,monotonicNow:()=>time,wait:async ms=>{time+=ms;state.dom_epoch.revision++;
    if((!fault||fault==='epoch')&&time>=25000)state.prepared_node_context.locked=false;
    if(fault==='foreign')state.prepared_node_context.node_id='other';
    if(fault==='unknown')delete state.prepared_node_context.locked;},record:async e=>structuredClone(e),
   execute:async code=>{
    if(typeof code==='string')return {status:'SUCCEEDED',output:structuredClone(state)};
    attempts++;
    if(fault==='epoch'&&attempts===1){state.prepared_node_context.locked=true;
     return {status:'NOT_APPLIED',operation_id:code.reference.id,action_key:'ui.act',phase:'preconditions',cleanup_complete:true,effect_possible:false,
      error:{code:'UI_EPOCH_CHANGED'},trace:[],output:structuredClone(state)};}
    gestures++;return {status:'SUCCEEDED',operation_id:code.reference.id,action_key:'ui.act',cleanup_complete:true,effect_possible:true,output:state};},
   wrapMutation:(code,reference)=>{mutatedAt=time;return {code,reference}}});
  const initial=await channel.observe({condition:'console button',readProcessControls:true,ready:()=>true});
  const run=()=>channel.perform({condition:'execution control '+button.tid,initialObservation:initial,ready:()=>true,
   settleProcessConsole:{ref:button.ref,signature:button.signature},identity:()=>node,resolve:()=>({verb:'click',ref:button.ref})});
  if(fault&&!['epoch'].includes(fault))await assert.rejects(run());else{await run();assert.ok(mutatedAt>=25000);assert.equal(gestures,1);}
  if(fault&&fault!=='epoch')assert.equal(mutatedAt,undefined);
  assert.equal(attempts,fault==='epoch'?2:fault?0:1);
  assert.equal(operation.deadline,30000);
 }
});

test('bound completion gives mask settlement only the remaining parent deadline',async()=>{
  for(const verb of ['open_wizard','begin_wizard','confirm_wizard_deactivation','wizard_step','open_node_views','finish_wizard','execute_wizard','apply_output_column','cancel_output_column','apply_reform_column','cancel_reform_column','click']) {
    const workflow_ref={workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'flow',label:'Scenario'}]};
    const binding={document_id:'doc',workflow_ref,node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
    const state={origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,dom_epoch:{document:'dom',revision:1},
      prepared_node_context:{...binding.node,verified:true,surface:'graph',tid:'MF;TF-1;Graph;Import'},scan:{complete:true},wizard:{status:'absent'},
      ui:{elements:[{ref:'ui-button',allowed_actions:[verb]}],masks:[],dialogs:[],truncated:{dialogs:false,masks:false}}};
    const operation={id:'parent',deadline:65000,action:{action_key:'node.apply',revision:'1'}};
    const channel=createNodeProcedure({operation,preparedNodeContext:binding,targetOrigin:state.origin,targetBuild:state.loginom_build,
      now:()=>1000,wait:async()=>{},record:async e=>structuredClone(e),wrapMutation:(code,receipt)=>({code,receipt}),
      execute:async(code,options)=>{
        if(typeof code==='string')return {status:'SUCCEEDED',output:structuredClone(state)};
        assert.equal(options.timeout,verb==='click'?35000:69000);
        if(verb==='click')assert.doesNotMatch(code.code,/"deadline":/);
        else assert.match(code.code,/"deadline":65000/);
        if(verb==='click')assert.doesNotMatch(code.code,/"settlement_timeout_ms":/);
        else assert.match(code.code,['open_wizard','begin_wizard','confirm_wizard_deactivation','wizard_step','open_node_views'].includes(verb)?/"opening_timeout_ms":64000/:/"settlement_timeout_ms":64000/);
        return {status:'SUCCEEDED',operation_id:code.receipt.id,action_key:'ui.act',cleanup_complete:true,effect_possible:true,output:state};
      }});
    if(verb==='wizard_step')state.wizard={status:'observed',stage:'text_import_file'};
    await channel.observe({condition:'bound completion',ready:()=>true});
    await channel.act({verb,ref:'ui-button',...(verb==='wizard_step'?{expected_stage:'done'}:{})});
    assert.equal(operation.deadline,65000);
  }
});

test('readiness expiry retains last geometry without a diagnostic browser round trip',async()=>{
  let time=1,reads=0;
  const f=fixture({now:()=>time,monotonicNow:()=>time,wait:async ms=>{time+=ms},onRead:()=>{time+=250;reads++}});
  f.state.geometry={device_pixel_ratio:1.25,failure:{condition:'rows_end',actual:200.25,expected:200,delta:0.25,tolerance:1/64}};
  await assert.rejects(f.channel.observe({condition:'complete definitions',ready:()=>false,timeoutMs:1000}),/readiness timeout/);
  assert.deepEqual(f.records.find(r=>r.phase==='node_observation_timeout').geometry,f.state.geometry);
  assert.equal(reads,4);
  assert.ok(!f.events.includes('mutated'));
});

test('readiness expiry retains geometry across a final incomplete scan',async()=>{
  let time=1;
  const f=fixture({now:()=>time,monotonicNow:()=>time,wait:async ms=>{time+=ms},onRead:()=>{time+=250},
    readRefusal:n=>n===4?timedScanRefusal():undefined});
  f.state.geometry={device_pixel_ratio:1.75,failure:{condition:'rows_end',actual:200.25,expected:200,delta:0.25,tolerance:1/64}};
  await assert.rejects(f.channel.observe({condition:'complete definitions',ready:()=>false,timeoutMs:1000}),/readiness timeout/);
  assert.deepEqual(f.records.find(r=>r.phase==='node_observation_timeout').geometry,f.state.geometry);
});


test('root refusal retains bounded code and trace without payloads, retries or usable references',async()=>{
 const refusal={status:'NOT_APPLIED',action_key:'workspace.observe',phase:'observing',effect_possible:false,cleanup_complete:true,
  error:{code:'PREPARED_NODE_CONTEXT_CHANGED',message:'secret payload'},output:{secret:'secret payload'},
  trace:Array.from({length:20},()=>({event:'node_surface_wait',secret:'secret payload'}))};
 let reads=0;const f=fixture({readRefusal:()=>{reads++;return refusal;}});
 await assert.rejects(f.channel.observe({condition:'views ready',ready:()=>true}),e=>{
   assert.match(e.message,/PREPARED_NODE_CONTEXT_CHANGED/);assert.equal(e.nodeObservationRefusal.trace.length,12);return true;
 });
 assert.equal(reads,1);const event=f.records.find(r=>r.phase==='node_observation_refused');
 assert.equal(event.stage,'roots');assert.equal(JSON.stringify(event).includes('secret payload'),false);
 await assert.rejects(f.channel.act({verb:'click',ref:'ui-button'}),/fresh internal observation/);
 assert.ok(!f.events.includes('mutated'));
});

test('import paging gives no column-count advice for other root scan limits',async()=>{
 for(const [limit_kind,scan_stage] of [['elements','collect'],['work','import_definitions']]){
  const refusal=timedScanRefusal();
  refusal.error.message='reduce the number of source columns before retrying';
  refusal.trace=[{event:'ui_scan_limit',limit_kind,scan_stage}];
  const f=fixture({readRefusal:()=>refusal});
  await assert.rejects(readImportDefinitionPages(f.channel),/Node procedure roots could not be observed: UI_SCAN_LIMIT$/);
  const outcome=f.records.find(r=>r.phase==='node_observation_refused').outcome;
  assert.deepEqual(outcome.error,{code:'UI_SCAN_LIMIT'});
  assert.ok(!f.events.includes('mutated'));
 }
});

function portReadFixture({signal,afterDispatch,executeFailure,envelope,now=()=>1,onRecord}={}) {
 const binding={document_id:'doc',workflow_ref:{workflow_id:'flow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Scenario',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const request={port:0,sampleRows:1,requireExactNumbers:true,execution:{verified:true,owner_verified:true,status:'completed',execution_id:'doc:root:1',process_id:'1.1',process_record_id:'child'}};
 const records=[],calls=[],operation={id:'read-port',deadline:10000,cleanupConfirmed:true,action:{action_key:'node.apply',revision:'1'}};
 const result={verified:true,cleanup_complete:true,node_context:{verified:true,document_id:'doc',workflow_id:'flow',node_id:'node'},output:{port:0,port_guid:'11111111-1111-1111-1111-111111111111',fresh:true,execution_id:'doc:root:1',freshness_basis:'completed_execution_port_source',schema:[],sample:[],row_count:0,sample_rows:0,sample_complete:true,precision:{numbers_verified:true,limitations:[]}}};
 const channel=createNodeProcedure({operation,preparedNodeContext:binding,targetOrigin:'http://example.test',targetBuild:'7.4.2',signal,now,
  record:async r=>{await onRecord?.(r);records.push(r);return structuredClone(r)},wrapMutation:()=>{throw Error('Unexpected mutation')},execute:async(code,options)=>{calls.push({code,options});if(executeFailure)throw Error('transport');afterDispatch?.();return envelope??result;}});
 return {channel,operation,request,records,calls,result};
}
test('direct output read dispatches once and journals only confirmed bounded result',async()=>{
 const f=portReadFixture(),result=await f.channel.readOutputPort(f.request);
 assert.deepEqual(result,f.result);assert.equal(f.calls.length,1);assert.equal(f.calls[0].options.timeout,14999);
 assert.match(f.calls[0].code,/readNodePortOutput/);assert.equal(f.operation.cleanupConfirmed,true);
 assert.equal(f.records.at(-1).phase,'node_port_output_read');
});

test('direct tree refusal journals the bounded native diagnostic while the thrown error contains only its code',async()=>{
 const diagnostic={stage:'container',parameters:{schema_index:0,row:0},native_response:{name:'NativeError',message:'private native reply'}};
 const f=portReadFixture({envelope:{verified:false,cleanup_complete:true,reason:'tree_rpc_container',read_diagnostic:diagnostic}});
 await assert.rejects(f.channel.readOutputPort(f.request),error=>{
  assert.match(error.message,/tree_rpc_container/);assert.equal(error.message.includes('private native reply'),false);return true;
 });
 assert.equal(f.records.length,1);assert.equal(f.records[0].phase,'node_port_output_read_refused');
 assert.deepEqual(f.records[0].diagnostic,diagnostic);assert.equal(f.operation.cleanupConfirmed,true);
});

test('direct output cancellation before dispatch publishes nothing and makes no call',async()=>{
 const controller=new AbortController();controller.abort(Error('cancelled'));
 for(const previous of [undefined,true,false]){
  const f=portReadFixture({signal:controller.signal});
  if(previous!==undefined)f.operation.portReadCleanupComplete=previous;
  await assert.rejects(f.channel.readOutputPort(f.request),/cancelled/);
  assert.equal(f.calls.length,0);assert.equal(f.records.length,0);assert.equal(f.operation.cleanupConfirmed,true);
  assert.equal(f.operation.portReadCleanupComplete,previous);
 }
});

test('direct output cancellation after dispatch preserves confirmed cleanup without publishing',async()=>{
 const controller=new AbortController(),f=portReadFixture({signal:controller.signal,afterDispatch:()=>controller.abort(Error('cancelled'))});
 await assert.rejects(f.channel.readOutputPort(f.request),/cancelled/);
 assert.equal(f.calls.length,1);assert.equal(f.records.length,0);assert.equal(f.operation.cleanupConfirmed,true);
 assert.notEqual(f.operation.transportUncertain,true);
});

test('direct output lost reply retains uncertainty and never retries or journals values',async()=>{
 const f=portReadFixture({executeFailure:true});
 await assert.rejects(f.channel.readOutputPort(f.request),/transport/);
 assert.equal(f.calls.length,1);assert.equal(f.records.length,0);assert.equal(f.operation.cleanupConfirmed,false);assert.equal(f.operation.transportUncertain,true);
});

test('direct output unknown reply cannot confirm cleanup or publish values',async()=>{
 const f=portReadFixture({envelope:{cleanup_complete:true}});
 await assert.rejects(f.channel.readOutputPort(f.request),/refused/);
 assert.equal(f.calls.length,1);assert.equal(f.records.length,0);assert.equal(f.operation.cleanupConfirmed,false);
 assert.notEqual(f.operation.transportUncertain,true);
});


test('direct output abort during journal ACK prevents late return and preserves cleanup',async()=>{
 const controller=new AbortController(),f=portReadFixture({signal:controller.signal,onRecord:async()=>{await Promise.resolve();controller.abort(Error('cancelled during journal'));}});
 let published=false;
 await assert.rejects(f.channel.readOutputPort(f.request).then(()=>{published=true;}),/cancelled during journal/);
 assert.equal(published,false);assert.equal(f.calls.length,1);assert.equal(f.records.length,1);assert.equal(f.operation.cleanupConfirmed,true);
 assert.notEqual(f.operation.transportUncertain,true);
});

test('direct output deadline during journal ACK prevents late return and preserves cleanup',async()=>{
 let time=1;
 const f=portReadFixture({now:()=>time,onRecord:async()=>{await Promise.resolve();time=10000;}});
 let published=false;
 await assert.rejects(f.channel.readOutputPort(f.request).then(()=>{published=true;}),/budget exhausted/);
 assert.equal(published,false);assert.equal(f.calls.length,1);assert.equal(f.records.length,1);assert.equal(f.operation.cleanupConfirmed,true);
 assert.notEqual(f.operation.transportUncertain,true);
});

// Run 03c: a step inside one browser call ended with "error": null, and nobody could tell why.
test('a step inside one browser call always names a reason when it is not confirmed',async()=>{
 const refs={document_id:'doc',workflow_ref:{workflow_id:'flow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},node:{document_id:'doc',workflow_id:'flow',node_id:'node'}};
 const page={evaluate:async()=>{throw Error('');}},records=[];
 const channel=createNodeProcedure({operation:{id:'op',action:{action_key:'node.apply',revision:'1'},deadline:Date.now()+10000},preparedNodeContext:refs,
  targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2',execute:async code=>eval('('+code+')')(page),wrapMutation:code=>code,record:async e=>{records.push(e);return structuredClone(e);}});
 const execution={verified:true,owner_verified:true,status:'completed',execution_id:'doc:1:2',process_id:'2.1',process_record_id:'3'};
 await assert.rejects(channel.readVariablePort({port:0,execution}),/variable_output ended unconfirmed and named no reason/);
 const {outcome}=records.at(-1);
 assert.equal(outcome.status,'NOT_APPLIED');assert.match(outcome.error?.message??'',/named no reason/);
});

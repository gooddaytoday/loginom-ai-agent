import {journalCopy} from '../lib/execution-journal.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createTabularTransformNodeSupport} from '../lib/calculator-node.mjs';
import {unaskedBefore} from '../lib/source-activation.mjs';
import {groupingLostInput} from '../lib/grouping-parameters.mjs';
import {resolveConfiguredOutputMapping} from '../lib/port-mapping-procedure.mjs';

// Live r03 №10 and №12 (P2a): an existing Calculator behind a Join was applied before the chain through it
// had run in this session. Loginom then knew only the Join key, so four saved input fields showed no
// connected source; the input Done and the later output check worked on that partial schema.
const node={document_id:'doc',workflow_id:'flow',node_id:'calc'};
const field=(name,connected=true)=>({record_id:'t-'+name,name,label:name,type:'real',data_kind:'Непрерывный',
  source:connected?{record_id:'s-'+name,name,label:name,type:'real'}:null});
const partial={verified:true,inventory_complete:true,source_identity_verified:true,state_source:'cached_mapping_stores',autosync:false,mapping_wizard:'TuneDataSourceMappingWizard',
  node_context:{...node,verified:true,surface:'wizard',input_port:{direction:'input',port:0}},
  source_fields:[{record_id:'s-key',name:'key',label:'key',type:'real'}],
  target_fields:[field('a',false),field('b',false),field('c',false),field('d',false),field('key')]};
// D5b: a reopened, unexecuted package shows a linked Python input with no fields at all.
const empty={...partial,source_fields:[],target_fields:[]};
const complete={...partial,source_fields:['a','b','c','d','key','e'].map(n=>({record_id:'s-'+n,name:n,label:n,type:'real'})),
  target_fields:['a','b','c','d','key','e'].map(n=>field(n))};

// D18 live A13 №2 (ses_d84f64095ffe5aMudPl3HzulOU, event 2632): the Calculator was relinked to the import, so
// region_code changed from string to integer above «Условие». The existing «Итоги по регионам» input kept its saved key
// field region_code (string) without a source and Loginom bound the integer source as COL10. Execute then failed with
// «Порт "Входной источник данных" не настроен» and the repair request ran that failing Execute again as materialization.
const typed=(name,type,source=name)=>({record_id:'t-'+name,name,label:name,type,data_kind:'Непрерывный',
  source:source?{record_id:'s-'+source,field_id:source,name:source,label:source,type:type}:null});
const retypedMapping={...partial,autosync:true,
  source_fields:[['margin','integer'],['revenue','integer'],['cost','integer'],['store_id','string'],['region_code','integer'],['payroll','integer']]
    .map(([name,type])=>({record_id:'s-'+name,field_id:name,name,label:name,type})),
  target_fields:[typed('margin','integer'),typed('region_code','string',null),typed('revenue','integer'),typed('cost','integer'),
    typed('store_id','string'),{...typed('COL10','integer','region_code')},typed('payroll','integer')]};

function fixture({materialized=false,executionFails=false,mappings=[],finish='execute',python=false,noFields=false,tabular,linked=true,stays=false,initial,failure,timeoutCondition,edits=false,graph={},skippedSource,grouping,ran=true}={}){
  const calls=[],records=[];
  let surface='graph',executed=materialized;
  const state=()=>({prepared_node_context:{...node,verified:true,surface,locked:false},
    wizard:surface==='graph'?{status:'absent'}:{status:'observed',stage:'input_mapping',root_tid:'W',root_ref:'w'},
    node_mapping:structuredClone(initial??(executed?complete:python||noFields?empty:partial)),node_outputs:{verified:true},dom_epoch:{document:'d'},
    ui:{elements:surface==='graph'?[]:[{tid:'W;btnDone',ref:'done',allowed_actions:['finish_wizard']}],dialogs:[],masks:[]}});
  const channel={
    async observe({ready,condition}){const s=state();
      if(!ready(s)&&condition===timeoutCondition)throw Object.assign(Error('Node procedure readiness timeout: '+condition),{name:'NodeReadinessTimeout',condition});
      assert.ok(ready(s),condition);return s;},
    async perform({resolve}){const action=resolve(state());calls.push(action.verb);surface='graph';},
    async openInputPort(){calls.push('openInputPort');surface='wizard';},
  };
  const create=vm.runInNewContext('('+createTabularTransformNodeSupport.toString()+')',{
    structuredClone,Error,JSON,Object,Math,unaskedBefore,
    requireValue:(v,m)=>{if(!v)throw Error(m);},verified:v=>({verified:true,cleanup_complete:true,effect_possible:false,...v}),
    control:(s,key,verb)=>{const es=s.ui.elements.filter(e=>e.tid===s.wizard.root_tid+';'+key&&e.allowed_actions.includes(verb));if(es.length!==1)throw Error('control '+key);return es[0];},
    createNodeProcedure:()=>channel,calculatorParametersSchema:{},calculatorConfigurationReadback:()=>{},validateCalculatorParameters:()=>{},
    inputMappingGraph:g=>g,inputMappingOrigin:()=>'origin',inputMappingState:()=>({}),sameInputRecovery:()=>true,journalCopy,
    resolveConfiguredOutputMapping,configureOutputFields:async(c,requested)=>{if(!edits)throw Error('no field edits expected');calls.push('edit');
      if(edits==='adds'){initial=complete;return {edits:[{added:true}],definition:complete};}return {fields:requested.fields.length};},
    reorderOutputFields:async(c,ids)=>{if(!edits)throw Error('no reorder expected');if(edits==='adds')calls.push(ids);return {};},
    configureOutputAutosync:async(c,value)=>{calls.push('autosync:'+value);return {autosync:value};},
    readOutputDefinitionPages:async(c,{expectedCount})=>{const fields=state().node_mapping.target_fields;
      assert.equal(fields.length,expectedCount);return {fields:fields.map(({name,label,type,data_kind})=>({name,label,type,data_kind})),total_columns:fields.length};},
    closePreparedWizard:async()=>{calls.push('close');surface='graph';
      return {verified:true,cleanup_complete:true,mode:'close',settings_applied:false,draft_discarded:true,execution_started:false};},
    createNodeExecutionProcedure:()=>({async prepare(){calls.push('prepare');},
      async waitCompleted(){calls.push('wait');return failure??(executionFails
        ?{verified:true,owner_verified:true,status:'failed',cleanup_complete:true,effect_possible:false}
        :{verified:true,owner_verified:true,status:'completed',execution_id:'pre'});}}),
    finishConfiguredGraph:async(c,driver,mode)=>{calls.push('execute:'+mode);if(!executionFails&&!stays)executed=true;return {execution_id:'pre',mode};},
  });
  const support=create({targetOrigin:'origin',targetBuild:'7.4.2'},python?{type:'programming.python',mode:'script',skipInputMapping:()=>false,
    configurationObservation:{condition:'python wizard',ready:()=>true}}:tabular?{type:tabular,mode:'group',
    configurationObservation:{condition:'node wizard',ready:()=>true}}:grouping?{type:'transform.group_data',mode:'aggregate',lostInput:groupingLostInput,
    configurationObservation:{condition:'node wizard',ready:()=>true}}:undefined);
  const request={operation_id:'calc-apply',contract_revision:'1.0.0',document_id:'doc',workflow_ref:{workflow_id:'flow'},
    target:{kind:'existing',type:'transform.calculator',ref:node},inputs:grouping?[{source:{...node,node_id:'above'},output:0,input:0}]:[],mappings,mode:'expression',parameters:grouping??{expressions:[]},finish};
  const operation={id:'calc-apply',deadline:Date.now()+60000,skippedSource,...(grouping&&ran?{activatedSources:new Set(['above'])}:{}),nodeApply:{request,node,phases:[]},
    // The graph adapter refuses while a wizard is open (stand: «Workflow navigation changed»).
    nodeTargetAdapter:{observe:async()=>{if(surface!=='graph')throw Error('Workflow navigation changed');return {complete:true,document_id:'doc',workflow_ref:{workflow_id:'flow'},nodes:[],
      links:linked?[{source:'join',output:0,target:node.node_id,input:0}]:[],foreign_links:[],...graph};}}};
  const driver=support.nodeApplyDriverFactory({operation,onRecord:async e=>{records.push(e);return e;},now:Date.now,receiptOptions:()=>({})});
  const ctx={node,document_id:'doc',workflow_ref:request.workflow_ref,deadline:operation.deadline,receipt_id:'calc-apply:input_mapping'};
  return {calls,records,run:()=>driver.mapPorts(mappings,ctx)};
}

test('an unmaterialized existing input runs the saved configuration once before its input is read and committed',async()=>{
  const f=fixture();
  const value=await f.run();
  assert.deepEqual(f.calls,['openInputPort','close','prepare','execute:execute','wait','openInputPort','finish_wizard']);
  assert.equal(value.input_materialization.unconnected_before,4);
  assert.ok(value.native_mapping.target_fields.every(t=>t.source));
  assert.equal(f.records.filter(e=>e.phase==='node_input_materialized').length,1);
});

// Hunt finding 110: a node above lost a key of a Grouping. The request with new keys first ran the old settings, which could only fail.
const lost={...complete,source_fields:complete.source_fields.filter(f=>f.name!=='b'),target_fields:complete.target_fields.map(f=>f.name==='b'?{...f,source:null}:f)};
const byKey={group_by:[{kind:'input_field',name:'key'}],measures:[]};
test('a Grouping that gets new settings does not run the old ones when a field is gone from its input',async()=>{
  for(const finish of ['execute','done']){
    const f=fixture({initial:lost,grouping:byKey,finish}),value=await f.run();
    assert.deepEqual(f.calls,['openInputPort','finish_wizard']);assert.equal(value.input_materialization,undefined);
  }
});
test('a Grouping that keeps settings over a field that is gone is refused, with the field and what to send',async()=>{
  const f=fixture({initial:lost,grouping:{}}),error=await f.run().then(()=>assert.fail('refusal expected'),e=>e);
  assert.deepEqual(f.calls,['openInputPort','close']);
  assert.match(error.message,/no longer has «b»/);assert.ok(error.message.indexOf('group_by')<error.message.indexOf('a, c, d'));assert.match(error.message,/group_by and parameters\.measures/);assert.match(error.message,/a, c, d, key, e/);
  assert.deepEqual([error.nodePhaseRefusal.status,error.nodePhaseRefusal.cleanup_complete,error.nodePhaseRefusal.settings_unchanged],['FAILED',true,true]);
  assert.deepEqual(error.nodePhaseRefusal.proof.gone,['b']);
});
test('a field that only changed its type is not called gone',async()=>{
  const f=fixture({initial:retypedMapping,grouping:{}}),error=await f.run().then(()=>assert.fail('refusal expected'),e=>e);
  assert.equal(error.nodePhaseRefusal.verification,'tabular_input_retyped_refused');
  // Together with a field that is really gone, only that one is named.
  const both=structuredClone(retypedMapping);both.target_fields.push(typed('Balance','real',null));
  const g=fixture({initial:both,grouping:{}}),mixed=await g.run().then(()=>assert.fail('refusal expected'),e=>e);
  assert.deepEqual(mixed.nodePhaseRefusal.proof.gone,['Balance']);assert.doesNotMatch(mixed.message,/«region_code»/);
});
test('the old settings still run once where a missing field may only be unread',async()=>{
  // The source has not run in this session, or another node names its fields itself.
  for(const options of [{grouping:byKey,ran:false},{grouping:{},ran:false},{}]){
    const f=fixture({initial:lost,stays:true,...options});await f.run();assert.ok(f.calls.includes('execute:execute'),JSON.stringify(options));
  }
});

test('a Done-only apply materializes the same way before committing the input',async()=>{
  const f=fixture({finish:'done'});
  await f.run();
  assert.deepEqual(f.calls.slice(0,5),['openInputPort','close','prepare','execute:execute','wait']);
});

// Loginom runs an export ordered before this node together with it (measured on 7.4.2, 25.12.2026).
const ordered={nodes:[{ref:{...node,node_id:'export'},type:'exports.text'}],foreign_links:['Выгрузка|Output_Order|Итог|Input_Order'],foreign_link_ends:[{source:'export',target:node.node_id}]};
// The input of a submodel goes on outside it, where this scenario does not show what would run.
const inside={nodes:[{ref:{...node,node_id:'join'},type:'control.supernode_output',boundary_role:'input'}]};
for(const [name,graph] of [['a node that an export is ordered before',ordered],['a node fed by the input of its submodel',inside]])
test('a Done-only apply does not run '+name,async()=>{
  const f=fixture({finish:'done',graph});
  const error=await f.run().then(()=>assert.fail('refusal expected'),e=>e);
  assert.deepEqual(f.calls,['openInputPort','close']);
  assert.match(error.message,/finish:"execute" and a NEW operation_id/);
  assert.deepEqual({...error.nodePhaseRefusal,proof:undefined},{phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,
    settings_unchanged:true,verification:'tabular_input_materialization_failed',proof:undefined});
  assert.equal(error.nodePhaseRefusal.proof.closed.draft_discarded,true);
  // The person has agreed to the run, or nothing ordered before the node acts outside.
  for(const options of [{finish:'execute',graph},{finish:'done',graph:{...ordered,nodes:[{...ordered.nodes[0],type:'transform.sorting'}]}}]){
    const g=fixture(options);await g.run();assert.ok(g.calls.includes('execute:execute'));
  }
});

for(const options of [{},{noFields:true}])
test('a Done-only apply behind a source that was left idle does not run the node to read '+(options.noFields?'an empty input':'unlinked fields'),async()=>{
  const f=fixture({...options,finish:'done',skippedSource:true});
  await assert.rejects(f.run(),error=>error.nodePhaseRefusal?.proof.run_unasked===true&&/finish:"execute" and a NEW operation_id/.test(error.message));
  assert.deepEqual(f.calls,['openInputPort','close']);
  // An input that shows all its fields needs no run, and Execute was asked about.
  const ready=fixture({materialized:true,finish:'done',skippedSource:true});await ready.run();assert.ok(!ready.calls.includes('execute:execute'));
  const execute=fixture({...options,skippedSource:true});await execute.run();assert.ok(execute.calls.includes('execute:execute'));
});

test('a materialized input keeps the single read and commit',async()=>{
  const f=fixture({materialized:true});
  const value=await f.run();
  assert.deepEqual(f.calls,['openInputPort','finish_wizard']);
  assert.equal(value.input_materialization,undefined);
});

test('a failed saved-configuration execution refuses before the input is committed',async()=>{
  const f=fixture({executionFails:true});
  await assert.rejects(f.run(),/Input materialization/);
  assert.ok(!f.calls.includes('finish_wizard'));assert.equal(f.calls.filter(c=>c==='openInputPort').length,1);
});

test('requested input mapping changes are not preceded by a materialization run',async()=>{
  const f=fixture({materialized:true,mappings:[{direction:'input',port:0,autosync:true}]});
  await f.run();
  assert.ok(!f.calls.includes('close'));assert.ok(f.calls.includes('autosync:true'));
});

test('a reopened Python input without fields runs the saved configuration once before its input is read and committed',async()=>{
  const f=fixture({python:true});
  const value=await f.run();
  assert.deepEqual(f.calls,['openInputPort','close','prepare','execute:execute','wait','openInputPort','finish_wizard']);
  assert.equal(value.input_materialization.reason,'empty_input_fields');
  assert.ok(value.native_mapping.target_fields.length>0&&value.native_mapping.target_fields.every(t=>t.source));
});

for(const [name,options] of [['calculator',{noFields:true}],['group',{noFields:true,tabular:'transform.group_data'}]])
test('a reopened '+name+' input without fields runs the saved configuration once before its input is read and committed',async()=>{
  const f=fixture(options);
  const value=await f.run();
  assert.deepEqual(f.calls,['openInputPort','close','prepare','execute:execute','wait','openInputPort','finish_wizard']);
  assert.equal(value.input_materialization.reason,'empty_input_fields');
  assert.ok(value.native_mapping.target_fields.length>0&&value.native_mapping.target_fields.every(t=>t.source));
});

test('an empty calculator input that stays empty after the run is refused before any commit',async()=>{
  const f=fixture({noFields:true,stays:true});
  await assert.rejects(f.run(),/still has no fields/);
  assert.ok(!f.calls.includes('finish_wizard'));
});

test('an empty Python input that stays empty after the run is refused before any commit',async()=>{
  const f=fixture({python:true,stays:true});
  await assert.rejects(f.run(),/Input materialization/);
  assert.ok(!f.calls.includes('finish_wizard'));
});

// An input column edit on a reopened, unexecuted package needs the whole upstream schema just as an unchanged input does.
const rename=[{direction:'input',port:0,fields:['a','b','c','d','key','e'].map(n=>({source:{kind:'configured_field',name:n},
  name:n==='a'?'amount':n,label:n==='a'?'Amount':n}))}];
for(const [name,options] of [['partial',{}],['empty',{noFields:true}]])
test('a requested input column edit on a '+name+' reopened input runs the saved configuration once first',async()=>{
  const f=fixture({...options,mappings:rename,edits:true});
  const value=await f.run();
  assert.deepEqual(f.calls,['openInputPort','close','prepare','execute:execute','wait','openInputPort','edit','finish_wizard']);
  assert.ok(value.input_materialization);
});

test('a requested input column edit on a complete input starts no run',async()=>{
  const f=fixture({materialized:true,mappings:rename,edits:true});
  await f.run();
  assert.deepEqual(f.calls,['openInputPort','edit','finish_wizard']);
});

// Finding 114: the new field has no record until its column is made, so the order takes the records after the edit.
test('a named new input field is put in its place with the column that the edit made',async()=>{
  const names=['e','a','b','c','d','key'],f=fixture({edits:'adds',initial:{...complete,target_fields:complete.target_fields.filter(t=>t.name!=='e')},
    mappings:[{direction:'input',port:0,fields:names.map(name=>({source:{kind:'configured_field',name}}))}]});
  await f.run();
  assert.deepEqual(f.calls,['openInputPort','edit',names.map(n=>'t-'+n),'finish_wizard']);
});

test('a reopened Python input without fields is run before a requested input edit too',async()=>{
  const f=fixture({python:true,mappings:[{direction:'input',port:0,autosync:true}]});
  await f.run();
  assert.deepEqual(f.calls,['openInputPort','close','prepare','execute:execute','wait','openInputPort','autosync:true','finish_wizard']);
});

for(const [name,mappings] of [['an unchanged',[]],['an autosync',[{direction:'input',port:0,autosync:true}]]])
test('D18 '+name+' existing input with a retyped saved field refuses before materialization or Done',async()=>{
  const f=fixture({initial:retypedMapping,mappings});
  await assert.rejects(f.run(),e=>/region_code \(string\) lost its source: upstream region_code is now integer and Loginom bound it as new input field COL10/.test(e.message)
    &&e.nodePhaseRefusal?.phase==='input_mapping'&&e.nodePhaseRefusal.status==='FAILED'&&e.nodePhaseRefusal.settings_unchanged===true
    &&e.nodePhaseRefusal.verification==='tabular_input_retyped_refused'
    &&JSON.stringify(e.nodePhaseRefusal.proof.retyped)===JSON.stringify([{name:'region_code',type:'string',source_type:'integer',bound_as:'COL10'}]));
  assert.deepEqual(f.calls,['openInputPort','close']);
  assert.equal(f.records.filter(e=>e.phase==='tabular_input_retyped_refused').length,1);
  assert.equal(f.records.filter(e=>e.phase==='node_input_materialized').length,0);
});

// Guard: the refusal is only for the observed signature. An unbound field without a same-named source (a939, partial
// upstream schema) or a retyped field without its autosynced twin keeps the saved-configuration materialization.
for(const [name,extra] of [['an absent-source orphan next to a retyped field',typed('legacy','integer',null)],['a retyped field without its autosynced twin',null]])
test('D18 '+name+' still materializes instead of refusing',async()=>{
  const initial=structuredClone(retypedMapping);
  if(extra)initial.target_fields.push(extra);else initial.target_fields=initial.target_fields.filter(t=>t.name!=='COL10');
  const f=fixture({initial});
  await f.run().catch(()=>{});
  assert.deepEqual(f.calls.slice(0,5),['openInputPort','close','prepare','execute:execute','wait']);
  assert.equal(f.records.filter(e=>e.phase==='tabular_input_retyped_refused').length,0);
});

// D46 live B20 №2/№3 call 62: a reopened Grouping was reconnected to the Condition output that the current variable value
// leaves inactive. The materialization run ended in a verified Loginom failure after the untouched input draft had been
// discarded, yet the operation ended AMBIGUOUS. It is now a durable verified refusal with the inactive-branch route.
test('D46 a verified failure of the materialization run is a recorded refusal with the inactive-branch route',async()=>{
  const failure={verified:true,status:'failed',execution_id:'doc:root:7',failure_verified:true,output_refreshed:false,cleanup_complete:true,effect_possible:false,
    error:{code:'NODE_EXECUTION_FAILED',message:'Узел не выполнен: ветка неактивна',native:{source:'native_group_error_details',message:'Узел не выполнен: ветка неактивна'}}};
  const f=fixture({executionFails:true,failure,finish:'done'});
  const error=await f.run().then(()=>assert.fail('refusal expected'),e=>e);
  assert.match(error.message,/could not run the saved configuration of this node \(Узел не выполнен: ветка неактивна\)/);
  assert.match(error.message,/inactive, set the variable value that activates this branch, execute the Condition, then repeat/);
  assert.deepEqual({...error.nodePhaseRefusal,proof:undefined},{phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,
    settings_unchanged:true,verification:'tabular_input_materialization_failed',proof:undefined});
  assert.equal(error.nodePhaseRefusal.proof.closed.draft_discarded,true);assert.equal(error.nodePhaseRefusal.proof.execution.execution_id,'doc:root:7');
  assert.deepEqual(f.records.filter(e=>e.phase==='tabular_input_materialization_failed').map(e=>e.proof),[error.nodePhaseRefusal.proof]);
  assert.deepEqual(f.calls,['openInputPort','close','prepare','execute:execute','wait']);
  // An unverified failure stays an unknown effect.
  const unverified=fixture({executionFails:true,failure:{...failure,failure_verified:false}});
  await assert.rejects(unverified.run(),e=>/did not execute successfully \(status failed\)/.test(e.message)&&!e.nodePhaseRefusal);
});

// D47 live B05 №6 (smooth-restored): the saved field consumption and Loginom's twin COL6 stayed bound to one source after
// the import type went back to integer; the input never read as complete and the run ended AMBIGUOUS on a readiness
// timeout. That exact state now closes the untouched draft and ends as a recorded refusal.
test('D47 a duplicate source binding after a restored upstream type is a recorded refusal, not a timeout',async()=>{
  const duplicates=[{name:'consumption',type:'integer',twin:'COL6',source:'consumption'}];
  const stuck={verified:false,reason:'mapping_duplicate_source',source_identity_verified:false,duplicates};
  const f=fixture({initial:stuck,timeoutCondition:'calculator incoming port schema'});
  const error=await f.run().then(()=>assert.fail('refusal expected'),e=>e);
  assert.match(error.message,/field consumption and the field COL6 that Loginom added for it are both bound to upstream consumption/);
  assert.equal(error.nodePhaseRefusal.verification,'tabular_input_duplicate_source_refused');
  assert.equal(error.nodePhaseRefusal.status,'FAILED');assert.equal(error.nodePhaseRefusal.settings_unchanged,true);
  const plain=value=>JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(error.nodePhaseRefusal.proof),{duplicates});
  assert.deepEqual(plain(f.records.filter(e=>e.phase==='tabular_input_duplicate_source_refused').map(e=>e.proof.duplicates)),[duplicates]);
  assert.deepEqual(f.calls,['openInputPort','close']);
  // Another unreadable input keeps the original timeout.
  const other=fixture({initial:{...stuck,reason:'mapping_connected_record',duplicates:undefined},timeoutCondition:'calculator incoming port schema'});
  await assert.rejects(other.run(),e=>e.name==='NodeReadinessTimeout'&&!e.nodePhaseRefusal);
});

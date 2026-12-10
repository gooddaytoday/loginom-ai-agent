import test from 'node:test';
import assert from 'node:assert/strict';
import {configureSorting,advanceSortingInputColumns} from '../lib/sorting-procedure.mjs';

function inputColumnsFixture(change=()=>{},lost=false){
 const node={verified:true,surface:'wizard',document_id:'doc',workflow_id:'flow',node_id:'sort'};
 const s={prepared_node_context:node,wizard:{status:'observed',stage:'input_mapping',title_status:'observed',title:'Настройка входных столбцов',root_ref:'wizard',root_tid:'root',
  owner_context:{status:'observed',node:{tid:'workflow>Sort'},path:[]},controls:{btnNext:{status:'observed',enabled:true},btnPrev:{status:'observed',enabled:false}}},ui:{elements:[
   {tid:'root;TuneDataSourceInputPortWizard;btnAddMappingColumn'},
   {tid:'root;btnNext',ref:'ui-next',allowed_actions:['wizard_step']}
  ]}};
 const request={target:{kind:'existing',ref:{document_id:'doc',workflow_id:'flow',node_id:'sort'}}},actions=[];
 change(s,request);
 const channel={observe:async spec=>{assert.equal(spec.readSorting,true);if(!spec.ready(s))throw Error('Readiness refused');return structuredClone(s);},
  perform:async spec=>{assert.ok(spec.ready(s));assert.deepEqual(spec.identity(s),{node_context:s.prepared_node_context,owner:s.wizard.owner_context,root_ref:s.wizard.root_ref});
   const a=spec.resolve(s);actions.push(a);if(lost)throw Error('Lost Next reply');s.wizard.stage='sorting';}};
 return {s,request,actions,run:()=>advanceSortingInputColumns(channel,request)};
}
test('existing Sorting advances only its owned initial input columns once to sorting',async()=>{
 const f=inputColumnsFixture();await f.run();assert.deepEqual(f.actions,[{verb:'wizard_step',ref:'ui-next',expected_stage:'sorting'}]);
});
test('Sorting already on its verified configuration page does not click Next',async()=>{
 const f=inputColumnsFixture(s=>{s.wizard.stage='sorting';s.node_sorting={verified:true};});await f.run();assert.deepEqual(f.actions,[]);
});
test('Sorting input-columns transition refuses other owners, ports, pages and unavailable controls',async()=>{
 for(const change of [s=>s.prepared_node_context.node_id='other',s=>s.prepared_node_context.workflow_id='other',s=>s.prepared_node_context.document_id='other',
  s=>s.prepared_node_context.verified=false,s=>s.prepared_node_context.surface='graph',s=>s.prepared_node_context.input_port={},s=>s.prepared_node_context.output_port={},
  s=>s.wizard.input_port_context={status:'observed'},s=>s.wizard.port_context={status:'observed'},s=>s.wizard.owner_context.status='unobserved',
  s=>s.wizard.title='Другой мастер',s=>s.wizard.title_status='ambiguous',s=>s.wizard.stage=null,s=>s.wizard.controls.btnNext.enabled=false,
  s=>s.wizard.controls.btnPrev.enabled=true,s=>s.ui.elements.shift(),(_s,r)=>r.target.kind='new']){
  const f=inputColumnsFixture(change);await assert.rejects(f.run(),/Readiness refused/);assert.deepEqual(f.actions,[]);
 }
 const f=inputColumnsFixture(s=>s.ui.elements[1].allowed_actions=[]);await assert.rejects(f.run(),/Next unavailable/);assert.deepEqual(f.actions,[]);
});
test('lost Sorting initial Next reply is never replayed',async()=>{
 const f=inputColumnsFixture(()=>{},true);await assert.rejects(f.run(),/Lost Next reply/);assert.equal(f.actions.length,1);
});

function fixture({newNode=false,locale=true,build='7.4.2',optionPrefix}={}) {
 const fields=[{name:'Amount',label:'Сумма',type:'real'},{name:'Name',label:'Имя',type:'string'}];
 const node_context={verified:true,document_id:'doc',workflow_id:'flow',node_id:'sort',surface:'wizard'};
 const configuration={verified:true,node_context,input_fields:fields,keys:[{...fields[0],record_id:'a',order:0,direction:'ASC'}],selections:{selected:[]},options:{chkLocaleAware:{value:locale,switch_pressed:false},chkBufferWhole:{value:false},cbxMaxThreadCount:{value:0,switch_pressed:false}}};
 const optBase=s=>optionPrefix??(s.rootTid+';SortingWizard;'+(build==='7.5.0-beta+build.8672'?'':'SortingColumnCollection;'));
 const gestures=[];const flags={};
 const snapshot=()=>{
  const rootTid=flags.replacedWizard&&flags.pickerOpen?'root-2':'root';
  const ownerRef=flags.replacedFieldOwner&&flags.pickerOpen?'max-owner-2':'max-owner';
  const base=optBase({rootTid});
  return {loginom_build:build,prepared_node_context:{...node_context,...(flags.foreignPicker&&flags.pickerOpen?{node_id:'foreign'}:{})},wizard:{stage:'sorting',root_tid:rootTid,root_ref:flags.replacedWizard&&flags.pickerOpen?'wizard-2':'wizard-1',settings:{fields:{max_threads:{status:'observed',truncated:false,value:String(configuration.options.cbxMaxThreadCount.value),owner_ref:flags.foreignCommitOwner&&flags.uncommittedAuto?'foreign':ownerRef,input_ref:'max-input'}}}},node_sorting:{...structuredClone(configuration),...(flags.pickerOpen&&flags.openChoiceUnknown||flags.uncommittedAuto?{verified:false,reason:'sorting_option'}:{})},ui:{elements:[
  ...configuration.keys.flatMap(k=>['field','direction','delete',...(k.type==='string'?['case']:[])].map(part=>({ref:k.name+':'+part,tid:part,sorting_field:{field_key:k.name,record_id:k.record_id,role:'selected',part},allowed_actions:['click']}))),
  ...configuration.input_fields.filter(f=>!configuration.keys.some(k=>k.name===f.name)).map(f=>({ref:f.name+':available',tid:'available',sorting_field:{field_key:f.name,record_id:'input-'+f.name,role:'available',part:'field'},allowed_actions:['click']})),
  {ref:'max-input',tid:null,allowed_actions:['press']},
  {ref:'threads',tid:base+'cbxMaxThreadCount;ValueControl;trg_picker',wizard_combo:{kind:'picker',field:{scope:'sorting',name:'max_threads',owner_ref:ownerRef,input_ref:'max-input'}},allowed_actions:['click']},
  ...[0,1,2,4,8,16,32].map(n=>({ref:'threads:'+n,tid:base+'cbxMaxThreadCount;ValueControl;boundlist;'+(n||'Автоопределение'),label:n?String(n):'Автоопределение',wizard_combo:{kind:'option',label:n?String(n):'Автоопределение',field:{scope:'sorting',name:'max_threads',owner_ref:ownerRef,input_ref:'max-input'}},allowed_actions:['select_wizard_option']})),
  {ref:'locale',tid:base+'chkLocaleAware;ValueControl;DisplayEl',signature:{check_state:{kind:'checkbox',source:'loginom_ext',owner_ref:'locale-owner'}},allowed_actions:['set_checked']}
 ]}};};
 const channel={observe:async spec=>{const s=snapshot();if(!spec.ready(s))throw Error('Readiness refused');return s;},perform:async spec=>{
  const action=spec.resolve(snapshot());gestures.push(action);
  if(flags.failBeforeGesture)throw Error('ownership changed before gesture');
  if(action.ref==='max-input'&&action.verb==='press'&&action.key==='Tab')flags.uncommittedAuto=false;
  if(action.ref==='threads')flags.pickerOpen=true;
  if(action.ref.startsWith('threads:'))flags.pickerOpen=false;
  if(action.ref==='threads:0'&&flags.autoNeedsCommit)flags.uncommittedAuto=true;
  if(action.ref.startsWith('threads:')&&!flags.lostThreads)configuration.options.cbxMaxThreadCount.value=Number(action.ref.split(':')[1]);
  if(action.ref==='locale')configuration.options.chkLocaleAware.value=action.checked;
  const key=configuration.keys.find(k=>action.ref.startsWith(k.name+':'));
  if(action.ref===key?.name+':field')configuration.selections.selected=[key.record_id];
  if(action.ref===key?.name+':case')key.case_sensitive=!key.case_sensitive;
  if(action.ref===key?.name+':direction'&&!flags.lostChange)key.direction=key.direction==='ASC'?'DESC':'ASC';
  if(action.ref===key?.name+':delete'&&!flags.lostRemoval){configuration.keys=configuration.keys.filter(k=>k!==key);configuration.keys.forEach((k,i)=>k.order=i);configuration.selections.selected=configuration.selections.selected.filter(id=>id!==key.record_id);}
  const available=configuration.input_fields.find(f=>action.ref===f.name+':available');
  if(available&&action.verb==='double_click')configuration.keys.push({...available,record_id:'added-'+available.name,order:configuration.keys.length,direction:'ASC',case_sensitive:true});
  if(flags.changeCache)configuration.options.chkBufferWhole.value=true;
  if(flags.changeBinding)configuration.options.chkLocaleAware.binding={name:'Other'};
  if(flags.bindDuringEdit)configuration.options.chkLocaleAware.switch_pressed=true;
 }};
 return {configuration,flags,gestures,run:(p,options={})=>configureSorting(channel,p,{newNode,...options})};
}

test('existing empty parameters preserve observed keys and locale without toggles',async()=>{
 const f=fixture({locale:false});const r=await f.run({});assert.equal(r.configuration.options.chkLocaleAware.value,false);assert.deepEqual(f.gestures,[]);
});
function renamedInputFixture(){
 const f=fixture();Object.assign(f.configuration.input_fields[0],{name:'RevenueAlias',label:'Выручка alias'});
 Object.assign(f.configuration.keys[0],{name:'total_revenue',label:'total_revenue',type:null,missing_input:true,direction:'DESC'});return f;
}
test('explicit replacement removes the missing input key and selects the real renamed input field',async()=>{
 const f=renamedInputFixture();const r=await f.run({keys:[{field:{kind:'input_field',name:'RevenueAlias'},direction:'DESC'}]});
 assert.deepEqual(r.configuration.keys.map(k=>({name:k.name,type:k.type,direction:k.direction})),[{name:'RevenueAlias',type:'real',direction:'DESC'}]);
 assert.equal(r.configuration.keys.some(k=>k.missing_input),false);
 assert.deepEqual(r.configuration.selections.selected,['added-RevenueAlias']);
 assert.deepEqual(f.gestures.map(g=>[g.verb,g.ref]),[['click','total_revenue:delete'],['double_click','RevenueAlias:available'],['click','RevenueAlias:field'],['click','RevenueAlias:direction']]);
});
test('empty parameters cannot preserve a missing input key as a valid sorting configuration',async()=>{
 for(const p of [{},{compare_with_locale:false}]){const f=renamedInputFixture();await assert.rejects(f.run(p),/missing|unavailable|replace/i);assert.deepEqual(f.gestures,[]);}
});
test('failed removal of a missing input key stops before adding its replacement',async()=>{
 const f=renamedInputFixture();f.flags.lostRemoval=true;
 await assert.rejects(f.run({keys:[{field:{kind:'input_field',name:'RevenueAlias'},direction:'DESC'}]}),/removal not applied/);
 assert.deepEqual(f.gestures,[{verb:'click',ref:'total_revenue:delete'}]);
});
test('explicit direction changes once and unrequested cache and threads remain unchanged',async()=>{
 const f=fixture();const r=await f.run({keys:[{field:{kind:'input_field',name:'Amount'},direction:'DESC'}],compare_with_locale:false});
 assert.equal(r.configuration.keys[0].direction,'DESC');assert.equal(r.configuration.options.chkBufferWhole.value,false);
 assert.equal(f.gestures.filter(g=>g.ref==='Amount:direction').length,1);assert.deepEqual(f.gestures.at(-1),{verb:'set_checked',ref:'locale',checked:false});
});
test('unknown field fails before any gesture',async()=>{
 const f=fixture();await assert.rejects(f.run({keys:[{field:{kind:'input_field',name:'Missing'},direction:'ASC'}]}),/missing/);assert.deepEqual(f.gestures,[]);
});
test('unconfirmed change never retries a blind direction toggle',async()=>{
 const f=fixture();f.flags.lostChange=true;await assert.rejects(f.run({keys:[{field:{kind:'input_field',name:'Amount'},direction:'DESC'}]}),/direction differs/);
 assert.equal(f.gestures.filter(g=>g.ref==='Amount:direction').length,1);
});
test('foreign ownership and changes to unrelated options cannot succeed',async()=>{
 for(const flag of ['failBeforeGesture','changeCache']){const f=fixture();f.flags[flag]=true;await assert.rejects(f.run({compare_with_locale:false}),/ownership|Unrequested/);}
});
test('new node uses explicit locale default and existing saved binding is preserved',async()=>{
 const f=fixture({newNode:true,locale:false});await f.run({});assert.equal(f.gestures[0].checked,true);
 const g=fixture();g.configuration.options.chkLocaleAware.switch_pressed=true;await g.run({});assert.deepEqual(g.gestures,[]);
});
test('existing key replacement preserves a saved locale binding when bindings are omitted or empty',async()=>{
 for(const bindings of [undefined,[]]){
  const f=fixture();Object.assign(f.configuration.options.chkLocaleAware,{switch_pressed:true,binding:{name:'Flag',index:0}});
  const before=structuredClone(f.configuration.options.chkLocaleAware);
  await f.run({keys:[{field:{kind:'input_field',name:'Amount'},direction:'DESC'}]},{bound:!!bindings?.length});
  assert.deepEqual(f.configuration.options.chkLocaleAware,before);assert.ok(!f.gestures.some(g=>g.ref==='locale'));
 }
});
test('literal locale with a saved binding refuses before even a requested key gesture',async()=>{
 for(const bound of [false,true]){
  const f=fixture();f.configuration.options.chkLocaleAware.switch_pressed=true;
  await assert.rejects(f.run({keys:[{field:{kind:'input_field',name:'Amount'},direction:'DESC'}],compare_with_locale:false},{bound}),/literal|Variable-driven/);
  assert.deepEqual(f.gestures,[]);assert.equal(f.configuration.keys[0].direction,'ASC');
 }
});
test('bound locale skips literal toggles and refuses changed binding metadata',async()=>{
 for(const newNode of [false,true]){
  const f=fixture({newNode,locale:false});Object.assign(f.configuration.options.chkLocaleAware,{switch_pressed:true,binding:{name:'Flag'}});
  await f.run({keys:[{field:{kind:'input_field',name:'Amount'},direction:'DESC'}]},{bound:true});
  assert.ok(!f.gestures.some(g=>g.ref==='locale'));assert.equal(f.configuration.options.chkLocaleAware.value,false);
 }
 const g=fixture();Object.assign(g.configuration.options.chkLocaleAware,{switch_pressed:true,binding:{name:'Flag'}});g.flags.changeBinding=true;
 await assert.rejects(g.run({keys:[{field:{kind:'input_field',name:'Amount'},direction:'DESC'}]},{bound:true}),/Sorting locale differs/);
});
test('Sorting refuses a variable-mode race after key gestures before touching locale',async()=>{
 const f=fixture();f.flags.bindDuringEdit=true;
 await assert.rejects(f.run({keys:[{field:{kind:'input_field',name:'Amount'},direction:'DESC'}],compare_with_locale:false}),/Variable-driven/);
 assert.ok(!f.gestures.some(g=>g.ref==='locale'));
});

test('sorting changes the maximum on the same node and explicitly selects zero-auto',async()=>{
 const f=fixture();
 for(const max_threads of [1,2,0]){
  const r=await f.run({max_threads});assert.equal(r.configuration.options.cbxMaxThreadCount.value,max_threads);
  assert.equal(r.configuration.options.chkLocaleAware.value,true);assert.equal(r.configuration.options.chkBufferWhole.value,false);
 }
 assert.deepEqual(f.gestures.map(a=>a.ref),['threads','threads:1','threads','threads:2','threads','threads:0','max-input']);
 await f.run({max_threads:0});assert.equal(f.gestures.length,7);
});
test('sorting refuses variable-driven or unconfirmed maximum without blind retries',async()=>{
 const f=fixture();f.configuration.options.cbxMaxThreadCount.switch_pressed=true;
 await assert.rejects(f.run({max_threads:2}),/Variable-driven/);assert.deepEqual(f.gestures,[]);
 const g=fixture();g.flags.lostThreads=true;await assert.rejects(g.run({max_threads:2}),/maximum|threads/i);assert.equal(g.gestures.length,2);
});
test('sorting changes literal maximum while preserving locale binding on new and existing nodes',async()=>{
 for(const newNode of [false,true]){
  const f=fixture({newNode,locale:false});
  Object.assign(f.configuration.options.chkLocaleAware,{switch_pressed:true,binding:{name:'Flag',index:0}});
  const locale=structuredClone(f.configuration.options.chkLocaleAware);
  for(const max_threads of [2,0]){
   const result=await f.run({max_threads},{bound:newNode});
   assert.deepEqual(result.configuration.options.chkLocaleAware,locale);
   assert.equal(result.configuration.options.cbxMaxThreadCount.value,max_threads);
   assert.equal(result.preservation.threads,false);
  }
  assert.ok(!f.gestures.some(action=>action.ref==='locale'));
 }
});
test('variable-driven maximum refuses requested key or locale changes before any gesture',async()=>{
 for(const change of [{keys:[{field:{kind:'input_field',name:'Amount'},direction:'DESC'}]},{compare_with_locale:false}]){
  const f=fixture();f.configuration.options.cbxMaxThreadCount.switch_pressed=true;
  await assert.rejects(f.run({...change,max_threads:2}),/Variable-driven sorting maximum unsupported/);
  assert.deepEqual(f.gestures,[]);
 }
});
test('sorting toggles case on the same string key while retaining secondary key and literal options',async()=>{
 const f=fixture();f.configuration.keys.unshift({...f.configuration.input_fields[1],record_id:'name',order:0,direction:'ASC',case_sensitive:false});f.configuration.keys[1].order=1;
 // The production gesture is bound to the native per-key case icon.
 const base=f.configuration.options.cbxMaxThreadCount.value;
 for(const case_sensitive of [true,false]){
  // The fixture handles case below alongside direction; no replacement key.
  const r=await f.run({keys:[{field:{kind:'input_field',name:'Name'},direction:'ASC',case_sensitive},{field:{kind:'input_field',name:'Amount'},direction:'ASC'}]});
  assert.equal(r.configuration.keys[0].case_sensitive,case_sensitive);assert.equal(r.configuration.options.cbxMaxThreadCount.value,base);
 }
 assert.equal(f.gestures.filter(a=>a.ref==='Name:case').length,2);
});

test('sorting selects an owned open picker while native literal value is temporarily unavailable',async()=>{
 const f=fixture();f.flags.openChoiceUnknown=true;
 const r=await f.run({max_threads:1});assert.equal(r.configuration.options.cbxMaxThreadCount.value,1);
 assert.deepEqual(f.gestures.map(a=>a.ref),['threads','threads:1']);
 const g=fixture();g.flags.openChoiceUnknown=true;g.flags.foreignPicker=true;
 await assert.rejects(g.run({max_threads:2}),/Readiness/);assert.deepEqual(g.gestures.map(a=>a.ref),['threads']);
});

test('sorting commits native zero with Tab before requesting the strict literal readback',async()=>{
 const f=fixture();f.configuration.options.cbxMaxThreadCount.value=2;f.flags.autoNeedsCommit=true;
 const r=await f.run({max_threads:0});assert.equal(r.configuration.options.cbxMaxThreadCount.value,0);
 assert.deepEqual(f.gestures.map(a=>[a.verb,a.ref,a.key]),[['click','threads',undefined],['select_wizard_option','threads:0',undefined],['press','max-input','Tab']]);
 const g=fixture();g.configuration.options.cbxMaxThreadCount.value=2;g.flags.autoNeedsCommit=true;g.flags.foreignCommitOwner=true;
 await assert.rejects(g.run({max_threads:0}),/Readiness/);assert.equal(g.gestures.some(a=>a.verb==='press'),false);
});
test('sorting configures locale and max_threads via SortingWizard option TIDs on Studio 7.5 and refuses cross-version TIDs',async()=>{
 const f=fixture({build:'7.5.0-beta+build.8672'});
 const r=await f.run({compare_with_locale:false,max_threads:4});
 assert.equal(r.configuration.options.chkLocaleAware.value,false);
 assert.equal(r.configuration.options.cbxMaxThreadCount.value,4);
 assert.deepEqual(f.gestures.map(a=>[a.verb,a.ref]),[['set_checked','locale'],['click','threads'],['select_wizard_option','threads:4']]);
 await assert.rejects(fixture({build:'7.5.0-beta+build.8672',optionPrefix:'root;SortingWizard;SortingColumnCollection;'}).run({compare_with_locale:false}),/Sorting locale control unavailable/);
 await assert.rejects(fixture({build:'7.4.2',optionPrefix:'root;SortingWizard;'}).run({max_threads:4}),/Sorting maximum picker unavailable/);
 for(const build of ['7.4.2','7.5.0-beta+build.8672'])for(const flag of ['replacedWizard','replacedFieldOwner']){
  const g=fixture({build});g.flags[flag]=true;
  await assert.rejects(g.run({max_threads:4}),/Readiness/);
  assert.deepEqual(g.gestures.map(a=>[a.verb,a.ref]),[['click','threads']]);
 }
 for(const build of ['7.4.2','7.5.0-beta+build.8672']){
  // Simulate createNodeProcedure refresh after UI_EPOCH_CHANGED before click:
  // if the refreshed snapshot exposes a different max_threads owner_ref with the same TID,
  // open-picker ready/identity/resolve must refuse before issuing any click.
  const fields=[{name:'Amount',label:'Сумма',type:'real'}];
  const node_context={verified:true,document_id:'doc',workflow_id:'flow',node_id:'sort',surface:'wizard'};
  const configuration={verified:true,node_context,input_fields:fields,keys:[{...fields[0],record_id:'a',order:0,direction:'ASC'}],selections:{selected:[]},options:{chkLocaleAware:{value:true,switch_pressed:false},chkBufferWhole:{value:false},cbxMaxThreadCount:{value:0,switch_pressed:false}}};
  const base='root;SortingWizard;'+(build==='7.5.0-beta+build.8672'?'':'SortingColumnCollection;');
  const makeSnap=ownerRef=>({loginom_build:build,prepared_node_context:node_context,wizard:{stage:'sorting',root_tid:'root',root_ref:'wizard-1',settings:{fields:{max_threads:{status:'observed',truncated:false,value:'0',owner_ref:ownerRef,input_ref:'max-input'}}}},node_sorting:structuredClone(configuration),ui:{elements:[{ref:'threads-'+ownerRef,tid:base+'cbxMaxThreadCount;ValueControl;trg_picker',wizard_combo:{kind:'picker',field:{scope:'sorting',name:'max_threads',owner_ref:ownerRef,input_ref:'max-input'}},allowed_actions:['click']}]}});
  const gestures=[];
  const channel={observe:async spec=>{const s=makeSnap('max-owner-1');assert.ok(spec.ready(s));return s;},
   perform:async spec=>{const initial=spec.initialObservation,refreshed=makeSnap('max-owner-2');
    const sameId=JSON.stringify(spec.identity(initial))===JSON.stringify(spec.identity(refreshed));
    if(!spec.ready(refreshed)||!sameId)throw Error('REFRESH_REFUSED');
    gestures.push(spec.resolve(refreshed));}};
  await assert.rejects(configureSorting(channel,{max_threads:4}),/REFRESH_REFUSED|owner|unavailable/i);
  assert.deepEqual(gestures,[]);
 }
 // Detached role="button" trg_picker without wizard_combo, and aria-only / unowned DisplayEl must be refused before any gesture.
 for(const build of ['7.4.2','7.5.0-beta+build.8672']){
  const fields=[{name:'Amount',label:'Сумма',type:'real'}];
  const node_context={verified:true,document_id:'doc',workflow_id:'flow',node_id:'sort',surface:'wizard'};
  const configuration={verified:true,node_context,input_fields:fields,keys:[{...fields[0],record_id:'a',order:0,direction:'ASC'}],selections:{selected:[]},options:{chkLocaleAware:{value:true,switch_pressed:false},chkBufferWhole:{value:false},cbxMaxThreadCount:{value:0,switch_pressed:false}}};
  const base='root;SortingWizard;'+(build==='7.5.0-beta+build.8672'?'':'SortingColumnCollection;');
  const snap={loginom_build:build,prepared_node_context:node_context,wizard:{stage:'sorting',root_tid:'root',root_ref:'wizard-1',settings:{fields:{max_threads:{status:'observed',truncated:false,value:'0',owner_ref:'max-owner',input_ref:'max-input'}}}},node_sorting:structuredClone(configuration),ui:{elements:[
   {ref:'detached-picker',tid:base+'cbxMaxThreadCount;ValueControl;trg_picker',allowed_actions:['click']},
   {ref:'aria-locale',tid:base+'chkLocaleAware;ValueControl;DisplayEl',signature:{check_state:{kind:'checkbox',source:'aria',checked:true}},allowed_actions:['set_checked']}
  ]}};
  const gestures=[];
  const channel={observe:async spec=>{assert.ok(spec.ready(snap));return snap;},perform:async spec=>{gestures.push(spec.resolve(snap));}};
  await assert.rejects(configureSorting(channel,{max_threads:4}),/Sorting maximum picker unavailable/);
  await assert.rejects(configureSorting(channel,{compare_with_locale:false}),/Sorting locale control unavailable/);
  assert.deepEqual(gestures,[]);
 }
});

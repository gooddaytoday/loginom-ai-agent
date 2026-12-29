import test from 'node:test';
import assert from 'node:assert/strict';
import {createNodeProcedure} from '../lib/node-procedure.mjs';
import {configureTextImportPatch,ImportInitialSettingsError} from '../lib/text-import-procedure.mjs';

function fixture({samePath=false,emptyPatch=false,control='valid',drift=false,incompleteNewField=false,unconfigured=false,sourceColumns}={}) {
 const retained=[{name:'Id',label:'Identifier',type:'integer',data_kind:'Дискретный',used:true},
  {name:'Title',label:'Custom title',type:'string',data_kind:'Дискретный',used:true}];
 const extra={name:'Zone',label:'Zone',type:'string',data_kind:'Дискретный',used:true};
 const owner={status:'observed',node:{tid:'node'},path:[{tid:'path',label:'Scenario'}]};
 const gestures=[];
 let stage='text_import_file',sourcePath=unconfigured?'':'/test/old.csv',columns=structuredClone(sourceColumns??retained),refreshes=0,decimal='.';
 const source={source_path:sourcePath,connection:'Server',encoding:'UTF-8 (65001)',rows_to_skip:'0',first_line_as_title:true};
 const parameters=emptyPatch?{}:{source:{source_path:samePath?sourcePath:'/test/new.csv'},...(!samePath?{columns:[{...extra}]}:{})};
 if(unconfigured)Object.assign(parameters,{source:{source_path:'/test/new.csv',encoding:'UTF-8',rows_to_skip:0,first_line_as_title:true},format:{delimiter:';',text_qualifier:'"',null_marker:'NULL',decimal_separator:'.'},columns:structuredClone(retained)});
 if(incompleteNewField)delete parameters.columns[0].data_kind;
 const values=o=>Object.fromEntries(Object.entries(o).map(([k,value])=>[k,{status:'observed',truncated:false,value,input_ref:k,display_ref:k}]));
 const state=(offset=0)=>({wizard:{status:'observed',stage,root_tid:'wizard',root_ref:'wizard-ref',owner_context:owner,
  import_source:{fields:values({...source,source_path:sourcePath})},settings:{fields:values({delimiter:';',text_qualifier:'"',null_marker:'NULL',decimal_separator:decimal})},
  import_columns:{initial_layout:{status:'rendered_definition_layout'},fields:columns.slice(offset,offset+8).map((c,i)=>({...c,index:i+offset,status:'observed',cell_refs:{}})),
   page:{status:'complete_definition_page',schema_id:columns.map(c=>c.name).join(','),offset,limit:8,returned:columns.length,total_columns:columns.length,next_offset:null}}},
  ui:{elements:[{tid:'wizard;btnNext',ref:'next',allowed_actions:['wizard_step']},{tid:'wizard;btnPrev',ref:'prev',allowed_actions:['wizard_step']},
   ...(control==='missing'?[]:Array.from({length:control==='duplicate'?2:1},(_,i)=>({tid:(control==='foreign'?'other':'wizard')+';ImportTextFileParamsWizard;ColumnDefsTuning;btnRefreshAll',ref:'refresh'+i,allowed_actions:['click']})))]}});
 const channel={observe:async options=>{const s=structuredClone(state(options.importColumnPage?.offset??0));if(!options.ready(s))throw Error('Observation refused: '+options.condition);return s;},
  act:async action=>{
   gestures.push(action);
   if(action.verb==='wizard_step'){assert.ok(sourcePath,'Cannot advance without source');stage=action.expected_stage;return;}
   if(action.verb==='fill'&&action.ref==='source_path'){sourcePath=action.text;return;}
   if(action.verb==='press'&&action.ref==='source_path'&&action.key==='Tab')return;
   if(action.verb==='click'&&action.ref==='refresh0'){
    assert.equal(sourcePath,'/test/new.csv');refreshes++;columns=[retained[1],retained[0],extra].map(c=>({...c}));if(drift)decimal=',';return;
   }
   assert.fail('Unexpected gesture '+JSON.stringify(action));
  }};
 channel.perform=async ({initialObservation,resolve})=>channel.act(resolve(initialObservation));
 return {parameters,owner,channel,retained,extra,gestures,state,get refreshes(){return refreshes;}};
}

function repaintingFormat(fault='delayed',button='Back') {
 const f=fixture({samePath:button==='Back'}),records=[],workflow_ref={prefix:'MF;TF-1',tab_tid:'tab'};
 const ref=button==='Back'?'ui-prev':'ui-refresh';
 const condition=button==='Back'?'Previous control available':'replacement source definitions refresh available';
 const operation={id:'replace',action:{action_key:'node.apply',revision:'1'},deadline:2000,
  checkpoint:{document_id:'doc',workflow_ref}};
 let elapsed=0,revision=1,armed=false,attempts=0,prepared,lastReadRevision;
 const state=()=>{
  const s=structuredClone(f.state());
  Object.assign(s,{origin:'http://example.test',loginom_build:'7.4.2',workflow_ref,
   dom_epoch:{document:'doc',revision},scan:{complete:true}});
  Object.assign(s.ui,{masks:fault==='mask'&&elapsed<450?[{kind:'busy'}]:[],dialogs:[],truncated:{masks:false,dialogs:false}});
  s.wizard.root_ref='ui-wizard';
  s.ui.elements.find(e=>e.ref===(button==='Back'?'prev':'refresh0')).ref=ref;
  if(fault==='foreign'&&attempts)s.wizard.owner_context.node.tid='foreign';
  if(fault==='fields'&&attempts)s.wizard.settings.fields.decimal_separator.value=',';
  if(fault==='root'&&attempts){
   s.wizard.root_tid='foreign-wizard';
   for(const e of s.ui.elements)e.tid=e.tid.replace(/^wizard;/,'foreign-wizard;');
  }
  if(fault==='document'&&attempts)s.dom_epoch.document='foreign-document';
  return s;
 };
 const tick=ms=>{elapsed+=ms;if(armed&&(fault==='delayed'||fault==='mask'))revision=elapsed<150?1:elapsed<450?3:5;
  if(fault==='deadline')revision++;};
 const act=f.channel.act,observe=f.channel.observe,perform=f.channel.perform;
 const channel=createNodeProcedure({operation,now:()=>elapsed,wait:async ms=>tick(ms),
  targetOrigin:'http://example.test',targetBuild:'7.4.2',
  record:async e=>{records.push(e);if(e.phase==='node_step_prepared')prepared=e.action;return structuredClone(e);},
  wrapMutation:(code,reference)=>({reference}),execute:async code=>{
   if(typeof code==='string'){tick(25);const output=state();lastReadRevision=revision;return {status:'SUCCEEDED',output};}
   attempts++;tick(125);
   const late=['late','foreign','effect','unconfirmed','fields','root','document','possible'].includes(fault)&&attempts===1;
   if(late)revision+=2;
   const failed=revision!==lastReadRevision;
   if(!failed||fault==='effect')await act({...prepared,ref:button==='Back'?prepared.ref:'refresh0'});
   return {operation_id:code.reference.id,action_key:'ui.act',cleanup_complete:fault!=='unconfirmed',
    effect_possible:['effect','possible'].includes(fault)||!failed,status:failed?(fault==='effect'?'AMBIGUOUS':'NOT_APPLIED'):'SUCCEEDED',
    phase:failed?(fault==='effect'?'applying':'preconditions'):'completed',output:state(),
    error:failed?{code:'UI_EPOCH_CHANGED'}:null,trace:[]};
  }});
 f.channel.observe=options=>{
  if(options.condition!=='text_import_format: '+condition)return observe(options);
  armed=true;return channel.observe(options);
 };
 f.channel.act=action=>action.ref===ref?channel.act(action):act(action);
 f.channel.perform=options=>options.condition==='text_import_format: '+condition?channel.perform(options):perform(options);
 return {...f,records,operation,get elapsed(){return elapsed;},get attempts(){return attempts;}};
}

for(const fault of ['delayed','mask','late'])test('existing Import waits for its format repaint before Back: '+fault,async()=>{
 const f=repaintingFormat(fault);
 await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/old.csv');
 assert.equal(f.gestures.filter(a=>a.ref==='ui-prev').length,1);
 assert.ok(f.elapsed>=450);
 assert.equal(f.attempts,fault==='late'?2:1);
 assert.equal(f.records.filter(e=>e.phase==='node_step_refresh_authorized').length,fault==='late'?1:0);
 assert.ok(f.records.some(e=>e.readiness?.required_samples===2));
});

for(const fault of ['foreign','effect','unconfirmed','deadline'])test('existing Import format settlement refuses '+fault,async()=>{
 const f=repaintingFormat(fault);
 await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/old.csv'));
 assert.equal(f.operation.deadline,2000);
 assert.ok(f.elapsed<=f.operation.deadline);
 assert.equal(f.gestures.filter(a=>a.ref==='ui-prev').length,fault==='effect'?1:0);
 assert.equal(f.attempts,fault==='deadline'?0:1);
});

for(const fault of ['delayed','mask','late'])test('existing Import waits for its format repaint before Refresh: '+fault,async()=>{
 const f=repaintingFormat(fault,'Refresh');
 const result=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv');
 assert.equal(result.verified,true);
 assert.equal(f.gestures.filter(a=>a.ref==='refresh0').length,1);
 assert.ok(f.elapsed>=450);
 assert.equal(f.attempts,fault==='late'?2:1);
 assert.equal(f.records.filter(e=>e.phase==='node_step_refresh_authorized').length,fault==='late'?1:0);
 assert.ok(f.records.some(e=>e.readiness?.required_samples===2));
 assert.equal(f.operation.deadline,2000);
});

for(const fault of ['foreign','fields','root','document','effect','possible','unconfirmed','deadline'])test('existing Import Refresh settlement refuses '+fault,async()=>{
 const f=repaintingFormat(fault,'Refresh');
 await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv'));
 assert.equal(f.operation.deadline,2000);
 assert.ok(f.elapsed<=f.operation.deadline);
 assert.equal(f.gestures.filter(a=>a.ref==='refresh0').length,fault==='effect'?1:0);
 assert.equal(f.attempts,fault==='deadline'?0:1);
 assert.equal(f.records.filter(e=>e.phase==='node_step_refresh_authorized').length,['foreign','fields','root','document'].includes(fault)?1:0);
});

test('changed existing source refreshes stale native definitions and reconciles new order by name',async()=>{
 const f=fixture();const r=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv');
 assert.equal(r.verified,true);assert.equal(f.refreshes,1);assert.equal(r.preservation.source_schema_refreshed,true);
 assert.deepEqual(r.columns.map(({name,label,type,data_kind,used})=>({name,label,type,data_kind,used})),[f.retained[1],f.retained[0],f.extra]);
 assert.deepEqual(r.preservation.columns_before.map(c=>c.name),['Id','Title']);
});

test('a missing saved source is replaced before Next and retains the observed schema',async()=>{
 const f=fixture(),act=f.channel.act,events=[];
 f.channel.act=async action=>{
  if(action.verb==='wizard_step'&&action.expected_stage==='text_import_format')
   assert.equal(f.state().wizard.import_source.fields.source_path.value,'/test/new.csv','old source no longer exists');
  await act(action);
 };
 const r=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv',{
  captureOutputLayout:async()=>{events.push(f.state().wizard.stage);}
 });
 assert.equal(r.verified,true);assert.equal(f.refreshes,1);
 assert.deepEqual(events,['text_import_format']);
 assert.deepEqual(r.preservation.columns_before.map(c=>c.name),['Id','Title']);
 assert.deepEqual(r.columns.map(c=>c.name),['Title','Id','Zone']);
});

test('sample to full changes only source_path and never refreshes definitions',async()=>{
 const f=fixture();
 const result=await configureTextImportPatch(f.channel,{source:{source_path:'/test/new.csv'}},f.owner,'/test/new.csv',{preserveSchema:true});
 assert.equal(result.verified,true);assert.equal(f.refreshes,0);
 assert.deepEqual(result.columns.map(({name,label,type,data_kind,used})=>({name,label,type,data_kind,used})),f.retained);
 assert.equal(result.preservation.source_schema_refreshed,false);
});
test('sample to full refuses a regenerated definition before any refresh or column edit',async()=>{
 const f=fixture(),act=f.channel.act;
 f.channel.act=async action=>{await act(action);if(action.verb==='fill'){
  const observe=f.channel.observe;
  f.channel.observe=async options=>{const state=await observe({...options,ready:()=>true});
   state.wizard.import_columns.fields[0].label='Regenerated';options.ready(state);return state;};
 }};
 await assert.rejects(configureTextImportPatch(f.channel,{source:{source_path:'/test/new.csv'}},f.owner,'/test/new.csv',{preserveSchema:true}),/LOGINOM_IMPORT_SCHEMA_CHANGED/);
 assert.equal(f.refreshes,0);
});
for(const options of [{samePath:true},{emptyPatch:true}])test('same source and empty patch preserve definitions without refresh '+JSON.stringify(options),async()=>{
 const f=fixture(options);const r=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/old.csv');
 assert.equal(r.verified,true);assert.equal(f.refreshes,0);assert.equal(r.preservation.source_schema_refreshed,false);
});
for(const control of ['missing','duplicate','foreign'])test('source refresh refuses '+control+' control',async()=>{
 const f=fixture({control});await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv'));assert.equal(f.refreshes,0);
});
test('source refresh cannot silently change parsing options',async()=>{
 const f=fixture({drift:true});await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv'),/changed parsing settings/);
});
test('new source field still requires complete explicit semantics after refresh',async()=>{
 const f=fixture({incompleteNewField:true});await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv'),/New source field requires explicit/);assert.equal(f.refreshes,1);
});

test('discarded initial configuration applies full source before inspecting a retained schema',async()=>{
 const f=fixture({unconfigured:true});const r=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv');
 assert.equal(r.verified,true);assert.equal(f.refreshes,0);
 assert.deepEqual(r.columns.map(c=>c.name),['Id','Title']);
});
test('unconfigured existing import requires complete settings and verified source before mutation',async()=>{
 const f=fixture({unconfigured:true});
 await assert.rejects(configureTextImportPatch(f.channel,{source:f.parameters.source},f.owner,'/test/new.csv'),/explicitly configured columns/);
 await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/foreign.csv'),/verified upload/);
 assert.equal(f.refreshes,0);
});

test('an observed filename binding satisfies the existing Import slot without a literal or a path write',async()=>{
 const f=fixture({unconfigured:true});delete f.parameters.source.source_path;
 const before=structuredClone(f.parameters),observe=f.channel.observe;
 f.channel.observe=options=>observe({...options,ready:s=>{
  Object.assign(s.wizard.import_source.fields.source_path,{variable_mode:true,variable_caption:'CsvPath'});
  return options.ready(s);
 }});
 const acts=[];f.channel.act=async action=>{acts.push(action);throw Error('STOP_AT_NATIVE_NEXT');};
 await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv',{boundSource:true}),/STOP_AT_NATIVE_NEXT/);
 assert.equal(acts.length,1);assert.equal(acts[0].verb,'wizard_step');
 assert.deepEqual(f.parameters,before);
});
test('bound existing patches reject a literal conflict or an unobserved variable mode before settings gestures',async()=>{
 for(const literal of [false,true]){
  const f=fixture({unconfigured:true});if(!literal)delete f.parameters.source.source_path;
  await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv',{boundSource:true}),literal?/BINDING_CONFLICT/:/BINDING_SOURCE_UNVERIFIED/);
  assert.deepEqual(f.gestures,[]);
 }
});

 test('unconfigured patch uses the verified single path with readback and leaves request intact',async()=>{
  const f=fixture({unconfigured:true});delete f.parameters.source.source_path;
  const before=structuredClone(f.parameters);
  const result=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv');
  assert.equal(result.verified,true);
  assert.equal(result.source.fields.source_path.value,'/test/new.csv');
  assert.deepEqual(result.columns.map(c=>c.name),['Id','Title']);
  assert.deepEqual(f.parameters,before);
  assert.equal(f.refreshes,0);
 });
 test('unconfigured patch defaults omitted column usage while retaining explicit exclusions',async()=>{
  const f=fixture({unconfigured:true});delete f.parameters.source.source_path;
  delete f.parameters.columns[0].used;f.parameters.columns[1].used=false;
  const before=structuredClone(f.parameters),observe=f.channel.observe;
  f.channel.observe=options=>observe({...options,ready:s=>{
   s.wizard.import_columns.fields[1].used=false;
   return options.ready(s);
  }});
  const result=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv');
  assert.equal(result.verified,true);
  assert.equal(result.source.fields.source_path.value,'/test/new.csv');
  assert.deepEqual(result.columns.map(c=>c.used),[true,false]);
  assert.deepEqual(f.parameters,before);
 });
 test('unconfigured patch derives missing names and labels from ASCII source headers with verified readback',async()=>{
  const sourceColumns=[{name:'Id',label:'Id',type:'integer',data_kind:'Дискретный',used:true},
   {name:'Title',label:'Title',type:'string',data_kind:'Дискретный',used:true}];
  const f=fixture({unconfigured:true,sourceColumns});
  f.parameters.columns=sourceColumns.map(c=>({source_name:c.name,type:c.type}));
  const before=structuredClone(f.parameters);
  const result=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv');
  assert.equal(result.verified,true);
  assert.deepEqual(result.columns.map(({name,label,type,data_kind,used})=>({name,label,type,data_kind,used})),sourceColumns);
  assert.deepEqual(f.parameters,before);
  assert.equal(f.refreshes,0);
 });
 test('unconfigured patch retains explicit names and labels independently',async()=>{
  const sourceColumns=[{name:'Id',label:'Identifier',type:'integer',data_kind:'Дискретный',used:true},
   {name:'Title',label:'DisplayTitle',type:'string',data_kind:'Дискретный',used:true}];
  const f=fixture({unconfigured:true,sourceColumns});
  f.parameters.columns=[{source_name:'Id',label:'Identifier',type:'integer'},
   {source_name:'DisplayTitle',name:'Title',type:'string'}];
  const before=structuredClone(f.parameters);
  const result=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv');
  assert.equal(result.verified,true);
  assert.deepEqual(result.columns.map(({name,label,type,data_kind,used})=>({name,label,type,data_kind,used})),sourceColumns);
  assert.deepEqual(f.parameters,before);
 });
 test('unconfigured patch preserves fully explicit names and labels',async()=>{
  const f=fixture({unconfigured:true});
  f.parameters.columns=f.parameters.columns.map(c=>({source_name:c.label,...c}));
  const before=structuredClone(f.parameters);
  const result=await configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv');
  assert.equal(result.verified,true);
  assert.deepEqual(result.columns.map(({name,label,type,data_kind,used})=>({name,label,type,data_kind,used})),f.retained);
  assert.deepEqual(f.parameters,before);
 });
 for(const source_name of ['Код','Order ID','1Value'])test('unconfigured patch requires explicit technical name for source header '+source_name,async()=>{
  const f=fixture({unconfigured:true});
  f.parameters.columns=[{source_name,type:'integer'},{source_name:'Title',type:'string'}];
  const before=structuredClone(f.parameters);
  await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv'),
   e=>e instanceof ImportInitialSettingsError&&/settings.columns.name.*ASCII/.test(e.message)&&!/Duplicate column names/.test(e.message));
  assert.deepEqual(f.gestures,[]);
  assert.deepEqual(f.parameters,before);
 });
 test('unconfigured patch still refuses duplicate derived technical names before mutation',async()=>{
  const f=fixture({unconfigured:true});
  f.parameters.columns=[{source_name:'Id',type:'integer'},{source_name:'Title',name:'Id',type:'string'}];
  await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv'),
   e=>e instanceof ImportInitialSettingsError&&/Duplicate column names/.test(e.message));
  assert.deepEqual(f.gestures,[]);
 });
 test('unconfigured patch with incomplete settings refuses before any settings gesture and leaves request intact',async()=>{
  for(const change of [p=>delete p.source,p=>p.columns=[],p=>p.columns.forEach(c=>c.used=false),p=>p.source.source_path='/test/foreign.csv']) {
   const f=fixture({unconfigured:true});change(f.parameters);const before=structuredClone(f.parameters);
   await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv'),e=>e instanceof ImportInitialSettingsError&&/complete settings.source.*explicit source_path/.test(e.message));
   assert.deepEqual(f.gestures,[]);assert.deepEqual(f.parameters,before);
  }
 });
 test('unconfigured state transport or owner loss is not a local settings refusal',async()=>{
  for(const failure of ['transport','owner']) {
   const f=fixture({unconfigured:true});delete f.parameters.source.source_path;
   const observe=f.channel.observe;
   f.channel.observe=async options=>{if(failure==='transport')throw Error('transport lost');const s=await observe({...options,ready:()=>true});s.wizard.owner_context={status:'observed',node:{tid:'foreign'},path:[]};options.ready(s);return s;};
   await assert.rejects(configureTextImportPatch(f.channel,f.parameters,f.owner,'/test/new.csv'),e=>!(e instanceof ImportInitialSettingsError));
   assert.deepEqual(f.gestures,[]);
  }
 });

test('a patch that names no file is refused before any gesture when the import reads another one than its verified source',async()=>{
 const f=fixture({emptyPatch:true}),patch={columns:[{name:'Title',label:'Название'}]};
 await assert.rejects(configureTextImportPatch(f.channel,patch,f.owner,'/test/new.csv'),
  /^ImportSourceMismatchError: Existing source does not match the verified upload: parameters\.source names \/test\/new\.csv, and this Import reads \/test\/old\.csv\. Add settings\.source\.source_path to switch the file, or the same bindings/);
 assert.deepEqual(f.gestures,[]);
 // The file it reads already needs no name.
 const same=fixture({emptyPatch:true});
 await configureTextImportPatch(same.channel,{},same.owner,'/test/old.csv');
});

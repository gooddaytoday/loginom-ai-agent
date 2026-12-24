import test from 'node:test';
import assert from 'node:assert/strict';
import {linRegressionOutputColumns,configureLinRegressionOutputs,readLinRegressionOutputs,refuseReducedCoefficients} from '../lib/linregression-output.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {describeNodeTypes} from '../lib/node-contracts.mjs';
import {releaseNodeApply,validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createLinRegressionNodeSupport} from '../lib/linregression-node.mjs';
import vm from 'node:vm';
const configuration={fields:[{name:'RowID',label:'RowID',type:'integer',usage_type:0},{name:'Factor',label:'Фактор',type:'real',usage_type:3},{name:'Response',label:'Цель',type:'real',usage_type:4}]};

test('saved-model application defers intrinsic output schemas until execution without opening a wizard',async()=>{
 const channel={openOutputPort:()=>assert.fail('apply must not open the inactive coefficient wizard'),
  observe:()=>assert.fail('apply must not read an unmaterialized coefficient inventory'),perform:()=>assert.fail('apply must preserve output settings')};
 const before=structuredClone(configuration);
 for(let i=0;i<2;i++){
  const result=await configureLinRegressionOutputs(channel,{...configuration,mode:'apply'},{},[],()=>assert.fail('no commit'));
  assert.equal(result.verified,true);assert.equal(result.effect_possible,false);assert.equal(result.deferred_schema,true);
  assert.deepEqual(result.ports,[0,1].map(port=>({port,schema:linRegressionOutputColumns(configuration,port)})));
  assert.deepEqual(configuration,before);
 }
});

test('apply still refuses changed coefficient fields when reading the fresh executed output',async()=>{
 const mapped={ports:[{port:1,schema:linRegressionOutputColumns(configuration,1)}]};
 const actual={port:1,schema:[{name:'Name',label:'Имена входных полей',type:'string'},{name:'Different',label:'Цель|Коэффициенты',type:'real'}]};
 const channel={readOutputPort:async()=>({output:actual})};
 await assert.rejects(readLinRegressionOutputs(channel,{ports:[1],sample_rows:10,require_exact_numbers:true},
  {portExecution:{},execution:{execution_id:'fresh'},receipt_id:'read'},mapped));
});

function configuredCoefficients(){
 const columns=[['Name','Имена входных полей','string'],['DisplayName','Метки входных полей','string'],['UniqueValues','Уникальные значения','string'],['Response_coefficients','Цель|Коэффициенты','real'],...['stdError','TStat','PValue','lowerBound','upperBound'].map(s=>['Response_'+s,'Цель|'+s,'real'])];
 const source_fields=columns.map(([name,label,type],index)=>({record_id:'source-'+index,field_id:String(index),index,name,label,type,required:false}));
 const ordered=[source_fields[0],source_fields[3],...source_fields.filter((_,i)=>i!==0&&i!==3)];
 return {verified:true,inventory_complete:true,mapping_wizard:'DerivedDataSourceOutputSocketWizard',autosync:true,source_fields,
  target_fields:ordered.map((source,index)=>({record_id:'target-'+index,field_id:String(index),index,name:source.name,label:index<2?source.label:source.name,type:source.type,required:false,inherited:false,excluded:index>=2,source:index<2?source:null,exclusion_source:index>=2?source:null}))};
}
async function configureExisting(mapping){
 let finished=0,gestures=0;
 const channel={async openOutputPort(port){assert.equal(port,1);},async perform(){gestures++;throw Error('Already configured output must not be mutated');},
  async observe(options){
   const offset=options.outputColumnPage?.offset??0,fields=mapping.target_fields.slice(offset,offset+8).map(f=>({...f,status:'observed'}));
   const state={node_mapping:mapping,wizard:{stage:'output_mapping',root_ref:'coefficients',output_columns:{fields,page:{status:'complete_definition_page',schema_id:'coefficient-schema',offset,limit:8,total_columns:mapping.target_fields.length,returned:fields.length,next_offset:offset+fields.length===mapping.target_fields.length?null:offset+fields.length}}}};
   assert.equal(options.ready(state),true);return state;
  }};
 const result=await configureLinRegressionOutputs(channel,configuration,{},[],async(stage,output,definition)=>{finished++;assert.equal(stage,'done');assert.equal(output,true);assert.equal(definition.definition_complete,true);});
 assert.equal(finished,1);assert.equal(gestures,0);return result;
}
test('reopened native coefficient output keeps its exact selection and source/exclusion bindings without gestures',async()=>{
 const mapping=configuredCoefficients(),before=structuredClone(mapping),result=await configureExisting(mapping);
 assert.equal(result.verified,true);assert.deepEqual(result.ports.map(p=>p.port),[0,1]);assert.deepEqual(mapping,before);
});
test('reopened coefficient output still refuses changed selection, source bindings and nonoptional fields',async()=>{
 for(const change of [m=>m.source_fields.pop(),m=>m.target_fields[0].source={...m.target_fields[0].source,record_id:'foreign'},
  m=>m.target_fields[2].exclusion_source=null,m=>m.target_fields[2].name='Renamed',m=>m.target_fields[1].label='Changed',
  m=>m.target_fields[1].type='integer',m=>m.target_fields[0].required=true,m=>m.target_fields[0].inherited=true,
  m=>m.target_fields[2].excluded=false,m=>m.source_fields[2]={...m.source_fields[1]},m=>m.target_fields[2].exclusion_source=m.target_fields[3].exclusion_source]){
  const mapping=structuredClone(configuredCoefficients());change(mapping);
  await assert.rejects(configureExisting(mapping),/only optional native coefficient fields/);
 }
});
test('a fresh intrinsic coefficient selection without source inventory remains supported',async()=>{
 const mapping=configuredCoefficients();mapping.source_fields=[];mapping.target_fields=mapping.target_fields.slice(0,2).map(f=>({...f,source:null}));
 assert.equal((await configureExisting(mapping)).verified,true);
});

function unfinishedCoefficients(){
 const mapping=configuredCoefficients();
 mapping.target_fields=mapping.source_fields.map((source,index)=>({...source,record_id:'target-'+index,
  source,exclusion_source:null,excluded:false,inherited:false}));
 let selected=null;const actions=[];
 const state=options=>{
  const offset=options.outputColumnPage?.offset??0,fields=mapping.target_fields.slice(offset,offset+8)
   .map(f=>({...f,status:'observed',name_ref:f.record_id,selected:selected===f.record_id}));
  return {node_mapping:structuredClone(mapping),wizard:{stage:'output_mapping',root_ref:'coefficients',root_tid:'W',
   output_columns:{fields,page:{status:'complete_definition_page',schema_id:'coefficient-schema',offset,limit:8,
    total_columns:mapping.target_fields.length,returned:fields.length,next_offset:offset+fields.length===mapping.target_fields.length?null:offset+fields.length}}},
   ui:{elements:[...mapping.target_fields.map(f=>({ref:f.record_id,allowed_actions:['click']})),
    {tid:'W;DerivedDataSourceOutputSocketWizard;btnAddMappingToExcluded',ref:'exclude',allowed_actions:['click']}]}};
 };
 const channel={async openOutputPort(port){assert.equal(port,1);},async observe(options){const s=state(options);assert.ok(options.ready(s),options.condition);return s;},
  async perform(options){
   const current=options.initialObservation??state({});assert.ok(options.ready(current),options.condition);
   const action=options.resolve(current);actions.push(action);
   if(action.ref!=='exclude'){selected=action.ref;return;}
   const field=mapping.target_fields.find(f=>f.record_id===selected),source=field.source;
   mapping.target_fields=mapping.target_fields.filter(f=>f!==field);
   mapping.target_fields.push({...field,label:field.name,excluded:true,source:null,exclusion_source:source});
   mapping.target_fields.forEach((f,index)=>{f.index=index;});
  }};
 return {mapping,channel,actions};
}

test('released unexecuted LinRegression can finish the native coefficient selection with a new operation',async()=>{
 const node={document_id:'doc',workflow_id:'flow',node_id:'regression'},support=createCandidateNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'});
 const request={operation_id:'stopped',contract_revision:'1.0.0',document_id:'doc',workflow_ref:{workflow_id:'flow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'existing',type:'datamining.lin_regression',ref:node},inputs:[],mode:'enter',parameters:{input_fields:['Factor'],target_field:'Response'},mappings:[],finish:'execute',
  read:{ports:[0,1],sample_rows:100,require_exact_numbers:true},budgets:{configure_ms:600000,execute_ms:600000,total_ms:600000}};
 const operation={id:request.operation_id,nodeApply:{request,node,pending:{phase:'output_mapping'},signature:'sig',
  phases:[{phase:'node_finish'}],execution:{status:'not_requested',execution_id:null},output:{status:'not_refreshed'}}};
 const released=await releaseNodeApply({operation,handlers:support.nodeApplyHandlers,record:async e=>e,
  drivers:{releasePending:async()=>({verified:true,cleanup_complete:true,node_context:node,cleanup:{wizard_closed:true}})}});
 assert.equal(released.checkpoint_kind,'local_node_released');assert.equal(released.execution.status,'not_requested');
 assert.equal(released.configuration.status,'unknown');assert.equal(operation.nodeApply.pending,null);
 assert.match(released.next_step.instruction,/NEW operation_id/);
 assert.doesNotThrow(()=>validateNodeApplyRequest({...request,operation_id:'after-release'},support.nodeApplyHandlers));
 const f=unfinishedCoefficients(),sources=structuredClone(f.mapping.source_fields);let finished=0;
 const result=await configureLinRegressionOutputs(f.channel,configuration,request.parameters,[],async()=>{finished++;});
 assert.equal(result.verified,true);assert.equal(finished,1);
 assert.deepEqual(f.mapping.target_fields.filter(f=>!f.excluded).map(f=>f.name),['Name','Response_coefficients']);
 assert.deepEqual(f.mapping.source_fields,sources);assert.equal(f.actions.filter(a=>a.ref==='exclude').length,7);
 assert.equal(operation.nodeApply.execution.status,'not_requested');
});

test('initial coefficient selection still excludes intrinsic fields before native sources materialize',async()=>{
 const f=unfinishedCoefficients();f.mapping.source_fields=[];f.mapping.target_fields.forEach(f=>{f.source=null;});
 assert.equal((await configureLinRegressionOutputs(f.channel,configuration,{},[],async()=>{})).verified,true);
 assert.deepEqual(f.mapping.target_fields.filter(f=>!f.excluded).map(f=>f.name),['Name','Response_coefficients']);
});

test('unfinished native coefficient selection refuses incomplete, changed and nonoptional bindings before gestures',async()=>{
 for(const change of [m=>m.source_fields.pop(),m=>m.target_fields[0].source=null,
  m=>m.target_fields[1].source=m.target_fields[2].source,m=>m.target_fields[0].label='Changed',
  m=>m.target_fields[3].type='integer',m=>m.target_fields[2].name='Renamed',
  m=>m.target_fields[2].required=true,m=>m.target_fields[2].inherited=true]){
  const f=unfinishedCoefficients();change(f.mapping);
  await assert.rejects(configureLinRegressionOutputs(f.channel,configuration,{},[],async()=>{assert.fail('Invalid selection must not finish');}));
  assert.deepEqual(f.actions,[]);
 }
});

test('a partially reduced native coefficient selection preserves exclusions already committed',async()=>{
 const f=unfinishedCoefficients(),field=f.mapping.target_fields.splice(1,1)[0];
 f.mapping.target_fields.push({...field,label:field.name,excluded:true,source:null,exclusion_source:field.source});
 f.mapping.target_fields.forEach((field,index)=>{field.index=index;});
 const excluded=structuredClone(f.mapping.target_fields.at(-1));
 assert.equal((await configureLinRegressionOutputs(f.channel,configuration,{},[],async()=>{})).verified,true);
 assert.deepEqual(f.mapping.target_fields.find(f=>f.name==='DisplayName'),{...excluded,index:2});
 assert.equal(f.actions.filter(a=>a.ref==='exclude').length,6);
});

test('coefficient exclusion refuses source inventory drift before another exclusion or Done',async()=>{
 const f=unfinishedCoefficients(),perform=f.channel.perform;
 f.channel.perform=async options=>{await perform(options);if(f.actions.at(-1).ref==='exclude')f.mapping.source_fields.pop();};
 await assert.rejects(configureLinRegressionOutputs(f.channel,configuration,{},[],async()=>{assert.fail('Changed inventory must not finish');}),/exclusion changed the coefficient inventory/);
 assert.equal(f.actions.filter(a=>a.ref==='exclude').length,1);
});
test('native prediction and coefficient schemas follow the target technical name and label',()=>{
 assert.deepEqual(linRegressionOutputColumns(configuration,0).map(f=>f.name),['Response_rergession','RowID','Factor','Response']);
 assert.deepEqual(linRegressionOutputColumns(configuration,1),[{name:'Name',label:'Имена входных полей',type:'string'},{name:'Response_coefficients',label:'Цель|Коэффициенты',type:'real'}]);
 assert.throws(()=>linRegressionOutputColumns({fields:configuration.fields.filter(f=>f.usage_type!==4)},0),/configured target/);
});
test('the installed catalog and request validator admit Enter with both tabular outputs',()=>{
 const support=createCandidateNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'});
 const card=describeNodeTypes(['datamining.lin_regression'],{},new Map(),support.nodeApplyHandlers,'7.4.2')[0];
 assert.equal(card.tabular_outputs,2);assert.equal(card.palette_group,'Data_Mining');
 assert.equal(card.parameter_schema.properties.target_field.type,'string');
 const source={document_id:'doc',workflow_id:'flow',node_id:'input'};
 const request={operation_id:'regression',contract_revision:'1.0.0',document_id:'doc',workflow_ref:{workflow_id:'flow',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Сервер',label:'Scenario'}]},target:{kind:'new',type:'datamining.lin_regression'},inputs:[{source,output:0,input:0}],mode:'enter',parameters:{input_fields:['Factor'],target_field:'Response'},mappings:[],finish:'execute',read:{ports:[0,1],sample_rows:100,require_exact_numbers:true},budgets:{configure_ms:600000,execute_ms:600000,total_ms:600000}};
 assert.equal(validateNodeApplyRequest(request,support.nodeApplyHandlers).handler,support.nodeApplyHandlers.get('datamining.lin_regression'));
 assert.throws(()=>validateNodeApplyRequest({...request,mode:'ridge'},support.nodeApplyHandlers),/ridge requires/);
 assert.equal(validateNodeApplyRequest({...request,mode:'ridge',parameters:{...request.parameters,linear_regression:{lambda_l2:1}}},support.nodeApplyHandlers).handler,support.nodeApplyHandlers.get('datamining.lin_regression'));
 assert.equal(card.parameter_schema.properties.linear_regression.properties.lambda_l2.minimum,0);
 assert.equal(validateNodeApplyRequest({...request,mode:'lasso',parameters:{...request.parameters,linear_regression:{lambda_l1:1}}},support.nodeApplyHandlers).handler,support.nodeApplyHandlers.get('datamining.lin_regression'));
 assert.equal(card.parameter_schema.properties.linear_regression.properties.lambda_l1.minimum,0);
 assert.equal(validateNodeApplyRequest({...request,mode:'elastic',parameters:{...request.parameters,linear_regression:{lambda_l1:1,lambda_l2:3}}},support.nodeApplyHandlers).handler,support.nodeApplyHandlers.get('datamining.lin_regression'));
});

for(const mode of ['lasso','elastic','partition','categorical'])for(const mixed of [false,true])test(mode+' keeps native prediction order and autosync, mixed='+mixed,async()=>{
 const c={...configuration,...(mode==='categorical'?{statistics:'full',indicators:[{field:'Factor',method:'indicator',reference:'first',reference_value:'A'}]}:mode==='partition'?{partition:{method:'sequential',train_count:16,test_count:2}}:{mode})},predicted=linRegressionOutputColumns(c,0);
 const prediction={verified:true,inventory_complete:true,mapping_wizard:'DerivedDataSourceOutputSocketWizard',autosync:true,
  target_fields:predicted.map((f,index)=>({...f,index,record_id:'p'+index,required:false,inherited:false,excluded:false})),source_fields:[]};
 if(mixed){
  prediction.source_identity_verified=true;
  prediction.source_fields=predicted.map((f,index)=>({...f,index,record_id:'s'+index,field_id:String(index)}));
  prediction.target_fields=prediction.target_fields.map((f,index)=>({...f,source:prediction.source_fields[index]})).reverse()
   .map((f,index)=>({...f,index,group_index:index}));
 }
 const originalSources=structuredClone(prediction.source_fields);
 const originalOrder=prediction.target_fields.map(f=>f.name);
 const coefficient=configuredCoefficients(),finished=[],actions=[];let port,selected;
 const channel={async openOutputPort(value){port=value;},async observe(options){
  const mapping=port===0?prediction:coefficient,offset=options.outputColumnPage?.offset??0;
  const fields=mapping.target_fields.slice(offset,offset+8).map(f=>({...f,status:'observed',name_ref:f.record_id,selected:f.record_id===selected}));
  const s={node_mapping:structuredClone(mapping),wizard:{status:'observed',stage:'output_mapping',root_tid:'W',root_ref:'port-'+port,
   output_columns:{auto_sync:{status:'observed',value:mapping.autosync,ref:'auto'},fields,
    page:{status:'complete_definition_page',schema_id:'schema-'+port,offset,limit:8,total_columns:mapping.target_fields.length,returned:fields.length,next_offset:offset+fields.length===mapping.target_fields.length?null:offset+fields.length}}},
   ui:{elements:[{tid:'W;DerivedDataSourceOutputSocketWizard;btnAutoSyncThroughColumns',ref:'auto',allowed_actions:['click']},{tid:'W;DerivedDataSourceOutputSocketWizard;btnMoveMappingColumnUp',ref:'move',allowed_actions:['click']},...mapping.target_fields.map(f=>({ref:f.record_id,allowed_actions:['click']}))]}};
  assert.ok(options.ready(s),options.condition);return s;
 },async perform(options){
  const s=options.initialObservation;assert.ok(options.ready(s));const action=options.resolve(s);actions.push(action);
  assert.equal(port,0);assert.equal(action.verb,'click');
  if(action.ref==='auto'){prediction.autosync=false;return;}
  if(action.ref!=='move'){assert.ok(prediction.target_fields.some(f=>f.record_id===action.ref));selected=action.ref;return;}
  const index=prediction.target_fields.findIndex(f=>f.record_id===selected);assert.ok(index>0);
  [prediction.target_fields[index-1],prediction.target_fields[index]]=[prediction.target_fields[index],prediction.target_fields[index-1]];
  prediction.target_fields=prediction.target_fields.map((f,index)=>({...f,index,group_index:index}));
 }};
 await configureLinRegressionOutputs(channel,c,{},[],async()=>{finished.push(port);});
 assert.deepEqual(finished,mode==='categorical'?[0]:[0,1]);assert.equal(prediction.autosync,true);assert.deepEqual(actions,[]);
 assert.deepEqual(prediction.source_fields,originalSources);
 assert.deepEqual(prediction.target_fields.map(f=>f.name),originalOrder);
});

const fullNames=['Name','DisplayName','UniqueValues',...['coefficients','stdError','TStat','PValue','lowerBound','upperBound'].map(s=>'Response_'+s)];
const fullTypes=['string','string','string','real','real','real','real','real','real'];
const fullOutput=()=>({port:1,port_guid:'p1',sample_complete:true,schema:fullNames.map((name,index)=>({index,name,label:index===0?'Имена входных полей':index===3?'Цель|Коэффициенты':name,type:fullTypes[index]}))});
test('full statistics keep all nine native coefficient columns without coefficient-wizard gestures',async()=>{
 const full={...configuration,statistics:'full'};
 assert.deepEqual(linRegressionOutputColumns(full,1).map(f=>[f.name,f.type]),fullNames.map((n,i)=>[n,fullTypes[i]]));
 assert.deepEqual(linRegressionOutputColumns(full,0),linRegressionOutputColumns(configuration,0));
 assert.equal(linRegressionOutputColumns({...configuration,statistics:'coefficients'},1).length,2);
 const channel={openOutputPort:()=>assert.fail('full statistics must not exclude native columns'),observe:()=>assert.fail('no wizard'),perform:()=>assert.fail('no gestures')};
 const mapped=await configureLinRegressionOutputs(channel,full,{},[],()=>assert.fail('no coefficient wizard to finish'));
 assert.equal(mapped.verified,true);assert.equal(mapped.effect_possible,false);
 const read=await readLinRegressionOutputs({readOutputPort:async()=>({output:fullOutput()})},{ports:[1],sample_rows:10,require_exact_numbers:true},{portExecution:{},execution:{execution_id:'x'},receipt_id:'r'},mapped);
 assert.deepEqual(read.ports[0].schema.map(f=>f.name),fullNames);
 for(const change of [o=>o.schema.pop(),o=>o.schema[4].type='string',o=>{[o.schema[4],o.schema[5]]=[o.schema[5],o.schema[4]];o.schema.forEach((f,i)=>f.index=i);}]){
  const output=fullOutput();change(output);
  await assert.rejects(readLinRegressionOutputs({readOutputPort:async()=>({output})},{ports:[1],sample_rows:10,require_exact_numbers:true},{portExecution:{},execution:{execution_id:'x'},receipt_id:'r'},mapped),/coefficient/);
 }
});
test('apply reads a saved full coefficient table or the two-column table without reconfiguration',async()=>{
 const channel={openOutputPort:()=>assert.fail(),observe:()=>assert.fail(),perform:()=>assert.fail()};
 const mapped=await configureLinRegressionOutputs(channel,{...configuration,mode:'apply'},{},[],()=>assert.fail());
 const read=output=>readLinRegressionOutputs({readOutputPort:async()=>({output})},{ports:[1],sample_rows:10,require_exact_numbers:true},{portExecution:{},execution:{execution_id:'x'},receipt_id:'r'},mapped);
 assert.deepEqual((await read(fullOutput())).ports[0].schema.length,9);
 const two={port:1,port_guid:'p1',sample_complete:true,schema:linRegressionOutputColumns(configuration,1).map((f,index)=>({...f,index}))};
 assert.deepEqual((await read(two)).ports[0].schema.map(f=>f.name),['Name','Response_coefficients']);
 const eight=fullOutput();eight.schema.pop();await assert.rejects(read(eight),/unexpected coefficient/);
});

test('full statistics on a node reduced to coefficients is refused before its settings open',async()=>{
 const request={mode:'enter',finish:'execute',target:{kind:'existing'},parameters:{linear_regression:{statistics:'full'}}};
 const state=stage=>({prepared_node_context:{verified:true,document_id:'doc',workflow_id:'wf',node_id:'n',surface:stage?'wizard':'graph',locked:false,
   ...(stage?{output_port:{direction:'output',port:1,native_index:1,port_guid:'p1',opening_operation_id:'o'}}:{})},
  wizard:stage?{status:'observed',stage:'output_mapping',root_ref:'w',root_tid:'W',port_context:{status:'observed',kind:'output_data',node:{ref:'n'},port:{ref:'p'}}}:{status:'absent'},
  ui:{dialogs:[],masks:[],elements:stage?[{tid:'W;btnClose',ref:'close',allowed_actions:['click']}]:[]}});
 const run=async(mapping,r=request)=>{
  let open=false;const events=[];
  const channel={async openOutputPort(port){events.push('open '+port);open=true;},
   async observe({ready}){const s={...state(open),node_mapping:mapping};assert.equal(ready(s),true);return s;},
   async perform({ready,resolve}){const s=state(open);assert.equal(ready(s),true);events.push(resolve(s).ref);open=false;}};
  try{await refuseReducedCoefficients(channel,r);}catch(error){return {events,error};}
  return {events};
 };
 const reduced=await run(configuredCoefficients());
 assert.match(reduced.error.message,/statistics:"full".*nothing was changed/);
 assert.deepEqual(reduced.events,['open 1','close']);
 const full=configuredCoefficients();full.target_fields=full.target_fields.map(f=>({...f,excluded:false}));
 assert.deepEqual(await run(full),{events:['open 1','close']});
 for(const other of [{...request,target:{kind:'new'}},{...request,finish:'close'},{...request,parameters:{}},{...request,mode:'apply'}])
  assert.deepEqual(await run(configuredCoefficients(),other),{events:[]});
});

// Why the refusal has to come first: the full output path touches no port, so a
// reduced node passes configuration and the two columns show up only when read.
test('full statistics configure a reduced node without gestures and fail only on reading port 1',async()=>{
 const full={...configuration,statistics:'full'},untouched={openOutputPort:()=>assert.fail('no port'),observe:()=>assert.fail('no wizard'),perform:()=>assert.fail('no gestures')};
 const mapped=await configureLinRegressionOutputs(untouched,full,{},[],()=>assert.fail('no commit'));
 const output={port:1,port_guid:'p1',sample_complete:true,schema:linRegressionOutputColumns(configuration,1).map((f,index)=>({...f,index}))};
 await assert.rejects(readLinRegressionOutputs({readOutputPort:async()=>({output})},{ports:[1],sample_rows:10,require_exact_numbers:true},
  {portExecution:{},execution:{execution_id:'x'},receipt_id:'r'},mapped),/statistics:"full" needs all nine/);
});
test('the linear regression handler runs that check, then drops the old result, before it opens the settings',async()=>{
 let implementation;const calls=[];
 vm.runInNewContext('('+createLinRegressionNodeSupport.toString()+')',{refuseReducedCoefficients:async()=>{calls.push('check');},deactivateBeforeEdit:async(_,node)=>{calls.push('inactive '+node);},
  createTabularTransformNodeSupport:(_,value)=>{implementation=value;return {};},linRegressionParametersSchema:{},validateLinRegressionParameters:null,
  linRegressionConfigurationReadback:null,configureLinRegressionOutputs:null,readLinRegressionOutputs:null})({});
 const run=async(change={})=>{calls.length=0;await implementation.beforeOpen({},{mode:'enter',finish:'execute',target:{kind:'existing'},...change},'node');return [...calls];};
 assert.deepEqual(await run(),['check','inactive node']);
 for(const change of [{mode:'apply'},{finish:'close'},{target:{kind:'new'}}])assert.deepEqual(await run(change),['check']);
});

// Live 2026-12-24: Response -> Factor and back. Loginom keeps the excluded columns of the earlier target without a source,
// and lists the table of the new one after its own «get source columns».
const retargeted=()=>{
 const m=configuredCoefficients(),left=['Factor_stdError','Factor_TStat'].map((name,i)=>({record_id:'left-'+i,field_id:'9'+i,index:m.target_fields.length+i,name,label:name,type:'real',required:false,inherited:false,excluded:true,source:null,exclusion_source:null}));
 return {...m,verified:false,source_identity_verified:false,reason:'mapping_excluded_source_absent',target_fields:[...m.target_fields,...left]};
};
test('the coefficient table of a changed target is read past the excluded columns of the earlier one',async()=>{
 const mapping=retargeted(),before=structuredClone(mapping),result=await configureExisting(mapping);
 assert.equal(result.verified,true);assert.deepEqual(mapping,before);
 assert.deepEqual(result.ports[1].schema.map(f=>f.name),['Name','Response_coefficients']);
 for(const change of [m=>m.reason='mapping_source_pending',m=>m.inventory_complete=false,m=>m.target_fields[1].source=null,m=>m.target_fields.at(-1).excluded=false]){
  const broken=retargeted();change(broken);await assert.rejects(configureExisting(broken));
 }
});
test('a saved table of another target is read again with the native button before it is judged',async()=>{
 const stale=configuredCoefficients();stale.source_fields=[];stale.target_fields=stale.target_fields.map(f=>({...f,name:f.name.replace('Response','Factor'),source:null,exclusion_source:null}));
 stale.node_context={node_id:'regression'};const fresh={...retargeted(),node_context:stale.node_context};let mapping=stale;const clicks=[];
 const form='W;DerivedDataSourceOutputSocketWizard;',button=key=>({tid:form+key,ref:key,allowed_actions:['click']});
 const channel={async openOutputPort(){},async observe(options){
   const offset=options.outputColumnPage?.offset??0,fields=mapping.target_fields.slice(offset,offset+8).map(f=>({...f,status:'observed'})),end=offset+fields.length;
   const s={node_mapping:structuredClone(mapping),prepared_node_context:stale.node_context,ui:{elements:['rbLinks;DisplayEl','btnGetSourceColumns','rbTable;DisplayEl'].map(button)},
    wizard:{stage:'output_mapping',root_ref:'w',root_tid:'W',output_columns:{fields,page:{status:'complete_definition_page',schema_id:'x',offset,limit:8,total_columns:mapping.target_fields.length,returned:fields.length,next_offset:end===mapping.target_fields.length?null:end}}}};
   assert.equal(options.ready(s),true,options.condition);return s;},
  async perform({resolve}){const s={ui:{elements:['rbLinks;DisplayEl','btnGetSourceColumns','rbTable;DisplayEl'].map(button)},wizard:{root_tid:'W'}},action=resolve(s);clicks.push(action.ref);if(action.ref==='btnGetSourceColumns')mapping=fresh;}};
 const result=await configureLinRegressionOutputs(channel,configuration,{},[],async()=>{});
 assert.equal(result.verified,true);assert.deepEqual(clicks,['rbLinks;DisplayEl','btnGetSourceColumns','rbTable;DisplayEl']);
});

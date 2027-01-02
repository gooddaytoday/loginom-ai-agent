import test from 'node:test';
import assert from 'node:assert/strict';
import {nodeApiTools,deliveryApiTools,dispatchNodeApi,clusteringParametersSchema} from '../lib/node-api.mjs';
import {validateTextImportNodeParameters} from '../lib/text-import-node.mjs';
import {createUserWorkflowBindings,userNodeTool} from '../lib/user-workflow.mjs';
import {createHash} from 'node:crypto';

test('model schema inventory pins W1 variable inputs and excludes private cold windows',()=>{
 // #1281: optional inputs[].replace_existing adds 222 bytes to apply and resume
 // (+444 full, +222 compact). #1282: json_field object-array guidance adds
 // 16 bytes twice (+32 full, 0 compact). #1277 changes replies only (+0).
 // #1310 lists control input support (+272 full, +136 compact).
 // LAB-2021 adds the graph-only mode and its empty request constraints.
 // #1383 expands composite_names guidance (+112 full, 0 compact).
 // LAB-4493 lists the supported SQLite extensions (+88 full, 0 compact).
 // LAB-4523 updates port 4 name matching and deletion guidance (+2 full, 0 compact).
 // LAB-5413 pins the PostgreSQL import source selectors and guidance from #2070 (+4748 full, 0 compact).
 // LAB-5431 documents PostgreSQL function restrictions (+1664 full, 0 compact).
 // LAB-5493 expands REST connection settings and shortens the guidance (-791 full, 0 compact).
 // LAB-5507 documents typed REST URL bindings (+270 full, 0 compact).
 // LAB-8203 adds Firebird warehouse import modes and its closed parameter schema.
 // LAB-8254 requires a connection GUID and ASCII output names (+4 full, 0 compact).
 // LAB-9903 adds the fixed EM request shape and its two model flags.
 for(const [tools,bytes,hash] of [
  [nodeApiTools,218550,'0584067c966e62a8170f6466c1ffb3382585cc5db9c29328ff6605dca3900b7a'],
  [nodeApiTools.map(userNodeTool),14881,'6ac4b3e5dd25aa5f704023c229239808ab3128d661f9261164be1f0316dcada3'],
 ]){
  const json=JSON.stringify(tools.map(t=>t.inputSchema));
  assert.equal(Buffer.byteLength(json),bytes);
  assert.equal(createHash('sha256').update(json).digest('hex'),hash);
 }
});

for(const key of ['rowOffset','row_offset'])test('model read tool rejects internal window parameter '+key,async()=>{
 let calls=0;const runtime={tools:nodeApiTools,startNodeRead(){calls++;}};
 const base={operation_id:'read',source_operation_id:'source',read:{sample_rows:100,require_exact_numbers:true}};
 for(const request of [{...base,[key]:1},{...base,read:{...base.read,[key]:1}}])
  await assert.rejects(dispatchNodeApi(runtime,'dock_node_read',request),/unknown|Invalid/);
 await dispatchNodeApi(runtime,'dock_node_read',base);
 assert.equal(calls,1);
});
const fixture=()=>{
 const calls=[];
 const runtime={tools:[...nodeApiTools,...deliveryApiTools]};
 for(const name of ['startNodeApply','nodeApplyStatus','waitNodeApply','cancelNodeApply','stopNodeApply','deliverArtifact','resumeArtifactDelivery','artifactDeliveryStatus'])
  runtime[name]=(...args)=>{calls.push({name,args});return {operation_id:'op',state:'running'};};
 return {runtime,calls};
};
test('W1 variable_inputs is optional and dispatched independently from table inputs',async()=>{
 const f=fixture(),request={operation_id:'w1',contract_revision:'1.0.0',document_id:'doc',workflow_ref:{workflow_id:'wf',tab_tid:'tab',prefix:'wf',navigation_path:[{tid:'crumb',label:'Scenario'}]},
  target:{kind:'existing',type:'integration.rest_request',ref:{document_id:'doc',workflow_id:'wf',node_id:'target'}},inputs:[],mode:'request',parameters:{},mappings:[],finish:'execute',
  read:{ports:[0],sample_rows:5,require_exact_numbers:false},budgets:{configure_ms:1000,execute_ms:1000,total_ms:1000}};
 await dispatchNodeApi(f.runtime,'dock_node_apply',request);
 const link={source:{document_id:'doc',workflow_id:'wf',node_id:'source'},output:4,input:0,kind:'variables'};
 await dispatchNodeApi(f.runtime,'dock_node_apply',{...request,variable_inputs:[link]});
 assert.deepEqual(f.calls[1].args[0].variable_inputs,[link]);
 await assert.rejects(dispatchNodeApi(f.runtime,'dock_node_apply',{...request,variable_inputs:[{...link,kind:'data'}]}));
 assert.equal(f.calls.length,2);
});

test('public add_only reaches the graph handler with empty settings, including for CSV export',async()=>{
 const {validateNodeApplyRequest}=await import('../lib/node-apply.mjs');
 const workflows=createUserWorkflowBindings();
 const workflow_ref={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',
  prefix:'MF;TF-1',navigation_path:[{tid:'scenario',label:'Scenario'}]};
 workflows.remember({document_id:'doc',workflow_ref});
 const base={operation_id:'add-only',contract_revision:'1.0.0',document_id:'doc',workflow_ref:{workflow_id:'wf'},
  target:{kind:'new',type:'exports.text'},inputs:[],mode:'add_only',parameters:{},finish:'done'};
 const runtime={tools:nodeApiTools,startNodeApply:args=>validateNodeApplyRequest(args,new Map(),{fresh:true})};
 for(const type of ['exports.text','programming.javascript','programming.python','transform.sorting']){
  const compact={...base,target:{...base.target,type}};
  assert.equal(workflows.checkNodeDescription(compact),null);
  const {graph}=await dispatchNodeApi(runtime,'dock_node_apply',workflows.expandNode(compact));
  assert.equal(graph.target.type,type);
 }
 for(const patch of [{finish:'execute'},{parameters:{encoding:'UTF-8'}},{read:{ports:[0]}},
  {target:{kind:'existing',type:'exports.text',ref:{document_id:'doc',workflow_id:'wf',node_id:'node'}}}]){
  await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',workflows.expandNode({...base,...patch})),/Invalid/);
 }
});
test('public apply mode reaches only the existing LinRegression handler',async()=>{
 const {createCandidateNodeSupport}=await import('../lib/node-support.mjs');
 const {validateNodeApplyRequest}=await import('../lib/node-apply.mjs');
 const support=createCandidateNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'});
 const request={operation_id:'apply',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'existing',type:'datamining.lin_regression',ref:{document_id:'doc',workflow_id:'wf',node_id:'regression'}},inputs:[],mode:'apply',
  parameters:{input_fields:['X'],target_field:'Y'},mappings:[],finish:'execute',read:{ports:[0,1],sample_rows:10,require_exact_numbers:true},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const runtime={tools:nodeApiTools,startNodeApply:args=>validateNodeApplyRequest(args,support.nodeApplyHandlers)};
 await dispatchNodeApi(runtime,'dock_node_apply',request);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...request,target:{...request.target,type:'transform.calculator'},parameters:{expressions:[]}}),/Unsupported node configuration mode/);
});
test('g-means public schema reaches the production handler with bounded automatic parameters',async()=>{
 const {createCandidateNodeSupport}=await import('../lib/node-support.mjs');
 const {validateNodeApplyRequest}=await import('../lib/node-apply.mjs');
 const support=createCandidateNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'});
 const request={operation_id:'gmeans',contract_revision:'1.0.0',document_id:'doc',workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},target:{kind:'new',type:'datamining.clustering',position:{x:320,y:280}},inputs:[{source:{document_id:'doc',workflow_id:'wf',node_id:'source'},output:0,input:0}],mode:'g_means',parameters:{features:[{kind:'input_field',name:'X'},{kind:'input_field',name:'Y'}],min_clusters:2,max_clusters:4,threshold:1,seed:42,normalization:'none'},mappings:[],finish:'execute',read:{ports:[0,1],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const runtime={tools:nodeApiTools,startNodeApply:args=>validateNodeApplyRequest(args,support.nodeApplyHandlers)};
 await dispatchNodeApi(runtime,'dock_node_apply',request);
 assert.equal(clusteringParametersSchema.properties.threshold.minimum,0.1);
 assert.equal(clusteringParametersSchema.properties.threshold.maximum,5);
 for(const threshold of [0.099,5.001])await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...request,parameters:{...request.parameters,threshold}}),/threshold|Invalid/);
 const apply={...request,mode:'apply',target:{kind:'existing',type:'datamining.clustering',ref:{document_id:'doc',workflow_id:'wf',node_id:'saved'}},parameters:{},inputs:[]};
 await dispatchNodeApi(runtime,'dock_node_apply',apply);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...apply,parameters:{seed:42}}),/apply/);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...request,parameters:{...request.parameters,clusters:3}}),/unsupported parameter/);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...request,target:{...request.target,type:'transform.calculator'}}),/Unsupported node configuration mode/);
});
test('EM fixed and Apply requests admit the fixed slice at the public schema boundary',async()=>{
 const {runtime,calls}=fixture();
 const workflow_ref={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
 const ref={document_id:'doc',workflow_id:'wf',node_id:'source'};
 const fixed={operation_id:'em-fixed',contract_revision:'1.0.0',document_id:'doc',workflow_ref,
  target:{kind:'new',type:'datamining.em_clust'},inputs:[{source:ref,output:0,input:0}],mode:'fixed',
  parameters:{features:['X','Y'].map(name=>({kind:'input_field',name})),clusters:2,seed:42,independent_variables:true,median_modification:false},
  mappings:[],finish:'execute',read:{ports:[0,1],sample_rows:10,require_exact_numbers:true},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const apply={...fixed,operation_id:'em-apply',target:{kind:'existing',type:fixed.target.type,ref},mode:'apply',parameters:{},inputs:[]};
 await dispatchNodeApi(runtime,'dock_node_apply',fixed);
 await dispatchNodeApi(runtime,'dock_node_apply',apply);
 assert.deepEqual(calls.map(call=>call.args[0]),[fixed,apply]);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...fixed,mode:'g_means'}),/mode/);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...fixed,parameters:{...fixed.parameters,normalization:'standardize'}}),/normalization/);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...apply,parameters:{clusters:2}}),/parameters/);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...apply,inputs:fixed.inputs}),/unchanged links/);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...fixed,parameters:{clusters:2}}),/require features and clusters/);
 assert.equal(calls.length,2);
});
test('compact EM Execute defaults to both observed table ports',()=>{
 const bindings=createUserWorkflowBindings();
 const workflow_ref={workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]};
 bindings.remember({document_id:'doc',workflow_ref});
 const target={kind:'existing',type:'datamining.em_clust',ref:{document_id:'doc',workflow_id:'wf',node_id:'em'}};
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf'},target,inputs:[],mode:'apply',parameters:{},finish:'execute'};
 assert.deepEqual(bindings.expandNode(request).read.ports,[0,1]);
 assert.deepEqual(bindings.expandNode({...request,read:{ports:[1]}}).read.ports,[1]);
 assert.deepEqual(bindings.expandNode({...request,mode:'fixed',finish:'done'}).read.ports,[]);
});
test('lifecycle dispatch retains ID, local cancellation and independent server stop',async()=>{
 const {runtime,calls}=fixture(),signal=new AbortController().signal;
 for(const name of ['status','wait','cancel','stop'])await dispatchNodeApi(runtime,'dock_node_'+name,{operation_id:'op'},{signal});
 assert.deepEqual(calls.map(c=>c.name),['nodeApplyStatus','waitNodeApply','cancelNodeApply','stopNodeApply']);
 assert.ok(calls.every(c=>c.args[0]==='op'));assert.equal(calls[1].args[1].timeoutMs,1000);assert.equal(calls[1].args[1].signal,signal);
});
test('invalid, unavailable and aborted API calls never dispatch work',async()=>{
 const {runtime,calls}=fixture();
 for(const args of [{operation_id:'op',timeout_ms:60001},{operation_id:'op',timeout_ms:Infinity},{operation_id:'op',extra:true},{}])
  await assert.rejects(dispatchNodeApi(runtime,'dock_node_wait',args),/Invalid/);
 const controller=new AbortController();controller.abort();
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_cancel',{operation_id:'op'},{signal:controller.signal}));
 await assert.rejects(dispatchNodeApi({...runtime,tools:[]},'dock_node_cancel',{operation_id:'op'}),/unavailable/);
 assert.deepEqual(calls,[]);
});
test('delivery dispatch preserves grant and resume IDs without exposing a raw path',async()=>{
 const {runtime,calls}=fixture(),request={operation_id:'op',artifact_id:'csv',upload_grant_id:'grant',budget_ms:60000};
 await dispatchNodeApi(runtime,'dock_artifact_deliver',request);
 const resume={operation_id:'op',resume_id:'resume',budget_ms:30000};
 await dispatchNodeApi(runtime,'dock_artifact_delivery_resume',resume);
 assert.deepEqual(calls.map(c=>c.args[0]),[request,resume]);
 await assert.rejects(dispatchNodeApi(runtime,'dock_artifact_deliver',{...request,path:'/other'}),/unknown field/);
 assert.equal(calls.length,2);
});
test('complete import and existing patch pass the public schema and installed handler together',async()=>{
 const {runtime,calls}=fixture();
 const request={operation_id:'op',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'new',type:'imports.text',position:{x:320,y:280},label:'Source'},inputs:[],mode:'delimited',
  parameters:{source:{artifact_id:'csv',upload_operation_id:'delivery:upload',bytes:10,sha256:'a'.repeat(64)},
   settings:{source:{source_path:'/user/dock-p3/source.csv',encoding:'UTF-8',rows_to_skip:0,first_line_as_title:true},
    format:{delimiter:';',decimal_separator:'.',null_marker:'',text_qualifier:'"'},
    columns:[{name:'Id',label:'Id',type:'integer',data_kind:'Дискретный',used:true}]}},
  mappings:[{direction:'output',port:0,autosync:false,fields:[{source:{kind:'configured_field',name:'Id'},name:'Code',label:'Code'}]}],
  finish:'execute',read:{ports:[0],sample_rows:3,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 runtime.startNodeApply=(args,options)=>{validateTextImportNodeParameters(args.parameters,args.mode,args);calls.push({args,options});return {state:'running'};};
 await dispatchNodeApi(runtime,'dock_node_apply',request);
 await dispatchNodeApi(runtime,'dock_node_resume',request);
 assert.deepEqual(calls[1].options,{resume:true});
 const patch=structuredClone(request);patch.target={kind:'existing',type:'imports.text',ref:{document_id:'doc',workflow_id:'wf',node_id:'node'}};
 patch.parameters.settings={columns:[{source_name:'Id',label:'Identifier'}]};
 await dispatchNodeApi(runtime,'dock_node_apply',patch);
 const incomplete=structuredClone(request);delete incomplete.parameters.settings.format;
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',incomplete));
 const short=structuredClone(request);delete short.parameters.source.bytes;delete short.parameters.source.sha256;
 await dispatchNodeApi(runtime,'dock_node_apply',short);
 await dispatchNodeApi(runtime,'dock_node_resume',short);
 assert.equal(calls.length,5);
 for(const node_title of [{mode:'automatic'},{mode:'custom',label:'Ежедневные продажи'}]){
  await dispatchNodeApi(runtime,'dock_node_apply',{...request,parameters:{...request.parameters,settings:{...request.parameters.settings,node_title}}});
  await dispatchNodeApi(runtime,'dock_node_apply',{...patch,parameters:{...patch.parameters,settings:{node_title}}});
 }
 for(const node_title of [{mode:'custom'},{mode:'automatic',label:'Wrong'}])
  await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...patch,parameters:{...patch.parameters,settings:{node_title}}}));
});

test('published JavaScript full UI request requires the bounded exact read window',async()=>{
 const {runtime,calls}=fixture();
 const request={operation_id:'js-full',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'wf',tab_tid:'tab',prefix:'prefix',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'new',type:'programming.javascript',position:{x:128,y:128},label:'JavaScript'},
  inputs:[{source:{document_id:'doc',workflow_id:'wf',node_id:'input'},output:0,input:0}],
  mode:'script',parameters:{source_text:'',schema_mode:'code'},mappings:[],finish:'execute',
  read:{ports:[0],sample_rows:100,require_exact_numbers:true,coverage:'full'},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 await dispatchNodeApi(runtime,'dock_node_apply',request);
 for(const read of [{...request.read,sample_rows:10},{...request.read,require_exact_numbers:false}])
  await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...request,read}));
 assert.equal(calls.length,1);
});

test('Field Parameters dispatch uses the catalog scalar mode and rejects malformed changes',async()=>{
 const {createCandidateNodeSupport}=await import('../lib/node-support.mjs');
 const {runtime,calls}=fixture(),support=createCandidateNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'});
 const handler=support.nodeApplyHandlers.get('transform.reform_columns');
 const request={operation_id:'reform',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'wf',tab_tid:'tab',prefix:'prefix',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'existing',type:'transform.reform_columns',ref:{document_id:'doc',workflow_id:'wf',node_id:'n'}},inputs:[],
  mode:'scalar',parameters:{changes:[{field:{kind:'input_field',name:'Raw'},name:'Clean',type:'real',excluded:false}]},mappings:[],finish:'done',
  read:{ports:[0],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 runtime.startNodeApply=args=>{handler.validate(args.parameters,args.mode,args);calls.push(args);return {state:'running'};};
 await dispatchNodeApi(runtime,'dock_node_apply',request);assert.equal(calls.length,1);
 for(const patch of [{field:{kind:'input_field',name:'Raw'},type:'variant'},{field:{kind:'input_field',name:'Raw'},label:''},{field:{kind:'configured_field',name:'Raw'},name:'Clean'},{field:{kind:'input_field',name:'Raw'}}])
  await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...request,parameters:{changes:[patch]}}));
 assert.equal(calls.length,1);
 assert.deepEqual(handler.modes,['scalar']);
});

test('Filter dispatch accepts ordered conditions and selected outputs, refusing unsupported requests',async()=>{
 const {createCandidateNodeSupport}=await import('../lib/node-support.mjs');
 const {runtime,calls}=fixture(),handler=createCandidateNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'}).nodeApplyHandlers.get('transform.filter_data');
 const request={operation_id:'filter',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'wf',tab_tid:'tab',prefix:'prefix',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'existing',type:'transform.filter_data',ref:{document_id:'doc',workflow_id:'wf',node_id:'n'}},inputs:[],mode:'conditions',
  parameters:{groups:[[{field:{kind:'input_field',name:'Id'},operator:'between',type:'integer',lower:2,upper:4}]]},
  mappings:[{direction:'input',port:0},{direction:'output',port:0},{direction:'output',port:1}],finish:'execute',
  read:{ports:[0,1],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 runtime.startNodeApply=args=>{handler.validate(args.parameters,args.mode,args);calls.push(args);return {state:'running'};};
 await dispatchNodeApi(runtime,'dock_node_apply',request);assert.equal(calls.length,1);assert.deepEqual(handler.modes,['conditions']);
 for(const ports of [[0],[1]])await dispatchNodeApi(runtime,'dock_node_apply',{...request,read:{...request.read,ports}});
 for(const patch of [{parameters:{groups:[]}},{read:{...request.read,ports:[]}},{read:{...request.read,ports:[2]}},{mode:'scalar'},{mappings:[{direction:'input',port:1}]}])
  await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...request,...patch}));
 assert.equal(calls.length,3);
});

test('published placement bounds and internal validation agree before mutations',async()=>{
 const {nodeApplyInputSchema}=await import('../lib/node-api.mjs');
 const {validateActionParameters}=await import('../lib/action-catalog.mjs');
 const {validateNodeTargetRequest}=await import('../lib/node-contracts.mjs');
 const schema=nodeApplyInputSchema.properties.target.properties.position;
 const request={document_id:'doc',workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},target:{kind:'new',type:'imports.text'},inputs:[]};
 for(const axis of ['x','y'])for(const number of [8,63.9,64,128,10000,10001]){
  const position={x:128,y:128,[axis]:number};const valid=number>=64&&number<=10000;
  const published=()=>validateActionParameters(schema,position),internal=()=>validateNodeTargetRequest({...request,target:{...request.target,position}});
  if(valid){assert.doesNotThrow(published);assert.doesNotThrow(internal);}else{assert.throws(published);assert.throws(internal,new RegExp('target\\.position\\.'+axis));}
 }
 assert.doesNotThrow(()=>validateNodeTargetRequest(request));
});

test('CrossTable and JavaScript keep distinct columns in the published schema and actual dispatch',async()=>{
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {validateCrossTableParameters}=await import('../lib/crosstable-parameters.mjs');
 const schema=nodeApiTools.find(tool=>tool.name==='dock_node_apply').inputSchema;
 const validate=new AjvJsonSchemaValidator().getValidator(schema);
 const {runtime,calls}=fixture();
 const source={document_id:'doc',workflow_id:'wf',node_id:'source'};
 const cross={operation_id:'cross',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'new',type:'transform.cross_table'},inputs:[{source,output:0,input:0}],mode:'pivot',
  parameters:{row_keys:[],columns:[{kind:'input_field',name:'Category'}],
   facts:[{field:{kind:'input_field',name:'Amount'},functions:['sum']}],category_mode:'sliding'},
  mappings:[],finish:'execute',read:{ports:[0],sample_rows:10,require_exact_numbers:false},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const javascript={...cross,operation_id:'javascript',target:{kind:'new',type:'programming.javascript'},mode:'script',
  parameters:{source_text:'',schema_mode:'declared',columns:[{name:'Result',label:'Result',type:'integer',
   data_kind:'Непрерывный',usage:'Активное'}]}};
 runtime.startNodeApply=args=>{
  if(args.target.type==='transform.cross_table')validateCrossTableParameters(args.parameters,args.mode,args);
  calls.push(args);return {state:'running'};
 };
 for(const request of [cross,javascript,{...cross,parameters:{...cross.parameters,columns:[]}}]){
  assert.equal(validate(request).valid,true);
  await dispatchNodeApi(runtime,'dock_node_apply',request);
 }
 const invalid=[
  {...cross,parameters:{...cross.parameters,columns:javascript.parameters.columns}},
  {...javascript,parameters:{...javascript.parameters,columns:cross.parameters.columns}},
  {...cross,parameters:{...cross.parameters,source_text:''}},
  {...javascript,parameters:{...javascript.parameters,category_mode:'sliding'}},
  {...cross,target:{kind:'new',type:'transform.group_data'},mode:'aggregate',parameters:{columns:cross.parameters.columns}},
  {...javascript,parameters:{...javascript.parameters,columns:[]}},
 ];
 for(const request of invalid){
  assert.equal(validate(request).valid,false);
  await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',request));
 }
 const incomplete=structuredClone(cross);delete incomplete.parameters.facts;
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',incomplete),/typed facts required/);
 assert.equal(calls.length,3);
});

test('W1 variable reread selection is additive and distinct from table ports',async()=>{
 let received;const runtime={tools:nodeApiTools,startNodeRead:args=>{received=args;return {status:'pending'};}};
 const args={operation_id:'fresh',source_operation_id:'executed',read:{ports:[],variable_ports:[0]}};
 await dispatchNodeApi(runtime,'dock_node_read',args);assert.deepEqual(received,args);
 await assert.rejects(()=>dispatchNodeApi(runtime,'dock_node_read',{...args,read:{...args.read,variable_ports:[100]}}));
});

test('Forward scoped selection passes the public schema and real registered handler together',async()=>{
 const {createCandidateNodeSupport}=await import('../lib/node-support.mjs');
 const {validateNodeApplyRequest}=await import('../lib/node-apply.mjs');
 const support=createCandidateNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'});
 const request={operation_id:'forward',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'existing',type:'datamining.lin_regression',ref:{document_id:'doc',workflow_id:'wf',node_id:'regression'}},inputs:[],mode:'forward',
  parameters:{input_fields:['X'],target_field:'Y',linear_regression:{selection:{criterion:'f',add_significance:0.05,remove_significance:0.1}}},mappings:[],finish:'execute',read:{ports:[0,1],sample_rows:100,require_exact_numbers:true},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const runtime={tools:nodeApiTools,startNodeApply:args=>validateNodeApplyRequest(args,support.nodeApplyHandlers)};
 await dispatchNodeApi(runtime,'dock_node_apply',request);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...request,mode:'enter'}),/only in forward/);
});

test('replacement Boolean, mixed and external registrations reach the production parameter validator',async()=>{
 const {NODE_TYPES}=await import('../lib/node-contracts.mjs');
 assert.equal(NODE_TYPES['transform.replace_columns'].additional_tabular_inputs,true);
 const {createCandidateNodeSupport}=await import('../lib/node-support.mjs');
 const {validateNodeApplyRequest}=await import('../lib/node-apply.mjs');
 const support=createCandidateNodeSupport({targetOrigin:'http://example.test',targetBuild:'7.4.2'});
 const request={operation_id:'replacement',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',prefix:'MF;TF-1',navigation_path:[{tid:'path',label:'Scenario'}]},
  target:{kind:'existing',type:'transform.replace_columns',ref:{document_id:'doc',workflow_id:'wf',node_id:'replacement'}},inputs:[],mode:'exact',
  parameters:{rules:[{field:{kind:'input_field',name:'Status'},type:'string',result_type:'boolean',case_sensitive:true,pairs:[{from:{type:'string',value:'no'},to:{type:'boolean',value:false}}],other:{mode:'null'}}]},mappings:[],finish:'execute',read:{ports:[0],sample_rows:10,require_exact_numbers:true},
  budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000}};
 const runtime={tools:nodeApiTools,startNodeApply:args=>validateNodeApplyRequest(args,support.nodeApplyHandlers)};
 await dispatchNodeApi(runtime,'dock_node_apply',request);
 const mixed=structuredClone(request);mixed.mode='mixed';const rule=mixed.parameters.rules[0];delete rule.result_type;rule.pairs[0].to={type:'string',value:'EXACT-FIRST'};rule.regex_pairs=[{from:{type:'string',value:'AB-([0-9]{2})'},to:{type:'string',value:'REGEX'}}];rule.other={mode:'keep'};
 await dispatchNodeApi(runtime,'dock_node_apply',mixed);
 await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',{...mixed,mode:'exact'}),/mixed/);
 const external=structuredClone(request);external.mode='external';external.parameters.rules=[{field:{kind:'input_field',name:'Code'},type:'string',case_sensitive:true,other:{mode:'keep'},external:{port:1,value:'Value',replacement:'Replacement',information:['Info'],unused:['Ignored']}}];
 await dispatchNodeApi(runtime,'dock_node_apply',external);
 external.parameters.rules[0].pairs=[];await assert.rejects(dispatchNodeApi(runtime,'dock_node_apply',external),/external replacement/);
});

test('existing export preserves manual settings after add_only and admits the same request again',async()=>{
 const bindings=createUserWorkflowBindings();
 const scope={document_id:'doc',workflow_ref:{workflow_id:'wf',navigation_path:[]}};
 bindings.remember(scope);
 await bindings.rememberWorkspace?.(scope);
 const ref={document_id:'doc',workflow_id:'wf',node_id:'export'};
 bindings.recordNodePhase?.({phase:'node_apply_prepared',operation_id:'add',
  request:{mode:'add_only',target:{kind:'new',type:'exports.text'}}});
 bindings.recordNodePhase?.({phase:'node_checkpoint',operation_id:'add',
  result:{status:'SUCCEEDED',cleanup_complete:true,configuration:{status:'not_requested'},node:ref}});
 const native={delimiter:';',encoding:'Windows-1251',header:'none'};
 const request={operation_id:'patch',document_id:'doc',workflow_ref:{workflow_id:'wf'},
  target:{kind:'existing',type:'exports.text',ref},mode:'delimited',finish:'done',parameters:{destination:'/test/out.csv'}};
 const first=bindings.expandNode(request);
 assert.deepEqual({...native,...first.parameters},{...native,destination:'/test/out.csv'});
 bindings.recordNodePhase?.({phase:'node_apply_prepared',operation_id:'patch',request:first});
 bindings.recordNodePhase?.({phase:'node_phase_prepared',operation_id:'patch',receipt:{phase:'finish'}});
 assert.deepEqual(bindings.expandNode(request),first);
});

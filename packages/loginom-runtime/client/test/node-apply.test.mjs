import {columnlessNotices} from '../lib/mapping-coverage.mjs';
import {releaseGraph} from '../lib/node-pending-release.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {applyNode,releaseNodeApply,validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {createTabularTransformNodeSupport} from '../lib/calculator-node.mjs';
import {NodeProcedureStepError} from '../lib/node-procedure.mjs';
import {javascriptSourceSettingsDigest} from '../lib/javascript-source-admission.mjs';
import {createUserWorkflowBindings} from '../lib/user-workflow.mjs';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
import {validateNodeTargetRequest} from '../lib/node-contracts.mjs';
import {preflightBooleanBindings} from '../lib/variable-binding-source.mjs';
import {booleanBindingSchema} from '../lib/variable-binding-parameters.mjs';
import {validateGroupingParameters} from '../lib/grouping-parameters.mjs';
import {validateSortingParameters} from '../lib/sorting-parameters.mjs';
import {compactNodeResult} from '../lib/user-results.mjs';
import {resolveConfiguredOutputMapping} from '../lib/port-mapping-procedure.mjs';
import {runRestStep} from '../lib/rest-step.mjs';
for(const cleanup of [true,false])test('proved native error uses NODE_EXECUTION_FAILED and standard release; cleanup='+cleanup,async()=>{
 const f=fixture(),message='Количество строк (2) в обучающем наборе не должно быть меньше количества коэффициентов (4) модели';
 f.drivers.finish=async()=>{throw Object.assign(Error(message),{nodeExecutionFailure:{code:'NODE_EXECUTION_FAILED',message,native:{source:'loginom_error_toast'}}});};
 f.drivers.releasePending=async()=>{
  if(!cleanup)throw Error('unconfirmed cleanup');
  return {verified:true,cleanup_complete:true,node_context:{document_id:'doc',workflow_id:'workflow',node_id:'node1'},cleanup:{wizard_closed:false}};
 };
 const result=await f.run();assert.equal(result.error.code,'NODE_EXECUTION_FAILED');assert.equal(result.error.message,message);
 assert.equal(result.cleanup_complete,cleanup);assert.equal(result.status,cleanup?'FAILED':'AMBIGUOUS');
 assert.ok(!f.calls.includes('execute')&&!f.calls.includes('read'));
});
// Live 2026-12-23: smoothing, outliers, clustering and logistic regression on a discrete number left an unknown outcome.
const released=f=>{f.drivers.releasePending=async()=>{f.calls.push('released');
 return {verified:true,cleanup_complete:true,node_context:{document_id:'doc',workflow_id:'workflow',node_id:'node1'},cleanup:{wizard_closed:true}};};};
for(const [phase,arrange] of [['configure',(f,stop)=>{f.handlers.get('imports.text').configure=stop;}],['input_mapping',(f,stop)=>{f.drivers.mapPorts=stop;}]])
 test('a handler check refused in '+phase+' closes its own draft and names the reason at once',async()=>{
  const f=fixture();released(f);arrange(f,async()=>{throw Error('Smoothing: continuous field required: Amount');});
  const result=await f.run();
  assert.equal(result.status,'FAILED');assert.equal(result.error.message,'Smoothing: continuous field required: Amount');
  assert.equal(result.cleanup_complete,true);assert.equal(result.pending_phase,null);assert.equal(result.node.node_id,'node1');
  assert.equal(result.next_step.tool,'dock_node_apply');assert.match(result.next_step.instruction,/NEW operation_id/);
  assert.equal(f.calls.filter(c=>c==='released').length,1);assert.ok(!f.calls.includes('execute'));
 });
test('an input committed earlier in the same phase is not reported as discarded',async()=>{
 for(const committed of [false,true]){
  const f=fixture();released(f);
  f.drivers.mapPorts=async()=>{if(committed)f.operation.wizardCommitted=true;throw Error('Union input changed after validation');};
  assert.equal((await f.run()).configuration.status,committed?'unknown':'discarded');
 }
});
test('a page refused by Loginom itself closes the draft at once with the reason Loginom gave',async()=>{
 const f=fixture();released(f);
 f.handlers.get('imports.text').configure=async()=>{throw new NodeProcedureStepError({status:'AMBIGUOUS',error:{code:'WIZARD_PAGE_REFUSED',message:'Loginom refused to leave this wizard page: Не задан источник'}});};
 const result=await f.run();assert.equal(result.status,'FAILED');assert.equal(result.cleanup_complete,true);
 assert.equal(result.error.message,'Loginom refused to leave this wizard page: Не задан источник');
});
test('an unconfirmed gesture or an unproved cleanup keeps the phase for the inspection',async()=>{
 const gesture=fixture();released(gesture);
 gesture.handlers.get('imports.text').configure=async()=>{throw new NodeProcedureStepError({status:'AMBIGUOUS',error:{message:'Selected cell lost'}});};
 const stopped=await gesture.run();assert.equal(stopped.status,'AMBIGUOUS');assert.equal(stopped.pending_phase,'configure');
 assert.ok(!gesture.calls.includes('released'));
 const unproved=fixture();unproved.drivers.releasePending=async()=>{throw Error('node still locked');};
 unproved.handlers.get('imports.text').configure=async()=>{throw Error('Smoothing: continuous field required: Amount');};
 const kept=await unproved.run();assert.equal(kept.status,'AMBIGUOUS');assert.equal(kept.pending_phase,'configure');
 assert.equal(kept.error.message,'Smoothing: continuous field required: Amount');
});
const request=()=>({operation_id:'apply1',contract_revision:'1.0.0',document_id:'doc',
  workflow_ref:{workflow_id:'workflow',prefix:'MF;TF-1',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb-1',navigation_path:[{tid:'MF;TF-1;cnrNaviMode;b.s_Сервер',label:''}]},
  target:{kind:'new',type:'imports.text',label:'Import',position:{x:96,y:80}},inputs:[],mode:'delimited',parameters:{},mappings:[],finish:'execute',
  read:{ports:[0],sample_rows:10,require_exact_numbers:true},budgets:{configure_ms:1000,execute_ms:1000,total_ms:10000}});
test('Union automatic ambiguity preserves its typed pre-effect refusal through the public result',async()=>{
 const f=fixture();f.drivers.prepareTarget=async()=>{throw Object.assign(Error('UNION_AUTO_MATCH_AMBIGUOUS: competing label/type pairs'),{
  nodePhaseRefusal:{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}});};
 const r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.equal(r.error.code,'UNION_AUTO_MATCH_AMBIGUOUS');
 assert.equal(r.effect_possible,false);assert.equal(r.cleanup_complete,true);assert.ok(!f.calls.includes('execute'));
});
function fixture({badPhase,badResult,failJournal,failAfter,signal}={}){
 const calls=[],records=[],operation={id:'apply1'};let time=1;
 const respond=(name,value={})=>async(...args)=>{calls.push(name);if(name===failAfter)throw Error('transport lost');return {verified:true,cleanup_complete:true,effect_possible:false,...value,...(name===badPhase?badResult:{})}};
 const handlers=new Map([['imports.text',{revision:'1',modes:['delimited'],validate:p=>{if(p.unsupported)throw Error('unsupported format')},configure:respond('configure')}]]);
 const drivers={verifySource:respond('source'),prepareTarget:respond('target',{node:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}}),
  mapPorts:respond('mapping'),openWizard:respond('open'),finish:async mode=>respond('finish',{mode,execution_started:mode==='execute',execution_id:mode==='execute'?'execution1':null})(),
  waitExecution:respond('execute',{execution_id:'execution1',status:'completed'}),readOutput:respond('read',{status:'complete',evidence_ref:'evidence1',execution_id:'execution1',ports:[{port:0,fresh:true,row_count:0,schema:[],sample:[]}]}),
  verifyContinuation:async()=>true};
 const record=async e=>{records.push(structuredClone(e));if(e.phase===failJournal)throw Error('disk unavailable');return structuredClone(e)};
 const run=(r=request(),extra={})=>applyNode({request:r,operation,handlers,drivers,record,signal,now:()=>time,...extra});
 return {run,calls,records,operation,handlers,drivers,setTime:v=>{time=v}};
}
test('required Enrich output field waits for explicit release and guides column projection',async()=>{
 const f=fixture(),p=request(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 p.target={kind:'existing',type:'transform.enrich_data',ref:node};p.mode='left';
 p.parameters={enrichment:{tables:[{port:1,keys:[{main:'Cluster',lookup:'Cluster'}]}]}};
 const sources=['X','Y','PointCount','Cluster'].map((name,index)=>({name,label:name,type:'integer',used:true,
  required:name==='Cluster',record_id:'source-'+index,field_id:index}));
 p.mappings=[{direction:'output',port:0,fields:sources.map(({name})=>({source:{kind:'configured_field',name},
  ...(name==='Cluster'?{excluded:true}:{})}))}];
 const native={verified:true,inventory_complete:true,source_identity_verified:true,mapping_wizard:'DerivedDataSourceOutputSocketWizard',
  source_fields:sources,target_fields:sources.map(source=>({...source,source,required:false,data_kind:'continuous'}))};
 f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['left'],output_wizard:'separate'});
 f.drivers.finish=async mode=>({verified:true,cleanup_complete:true,mode,settings_applied:true,execution_started:false});
 f.drivers.finishGraph=async()=>assert.fail('Refused output mapping must not launch execution');
 const mapPorts=f.drivers.mapPorts;
 f.drivers.mapPorts=(mappings,ctx)=>mappings.length?resolveConfiguredOutputMapping(mappings[0],sources,native):mapPorts(mappings,ctx);
 let releases=0;
 f.drivers.releasePending=async()=>{
  releases++;
  return {verified:true,cleanup_complete:true,node_context:node,cleanup:{wizard_closed:true}};
 };
 const result=await f.run(p);
 assert.equal(result.error.code,'NODE_OUTPUT_FIELD_REQUIRED');
 assert.match(result.error.message,/Cluster/);
 assert.equal(result.cleanup_complete,false);
 assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.pending_phase,'output_mapping');
 assert.equal(releases,0);
 const replyFor=outcome=>compactNodeResult({operation_id:p.operation_id,state:'settled',
  outcome:{status:outcome.status,error:outcome.error,output:outcome}});
 const refused=replyFor(result);
 assert.equal(refused.next_step.tool,'dock_operation_inspect');
 assert.deepEqual(refused.next_step.arguments,{operation_id:p.operation_id});
 assert.match(refused.next_step.instruction,/manual edits.*abandon_operation.*transform\.reform_columns/);
 const settled=await releaseNodeApply({operation:f.operation,handlers:f.handlers,drivers:f.drivers,
  record:async event=>structuredClone(event)});
 assert.equal(releases,1);
 assert.equal(settled.error.code,'NODE_OUTPUT_FIELD_REQUIRED');
 assert.deepEqual(settled.node,node);
 assert.equal(settled.execution.status,'not_requested');
 assert.equal(settled.package_saved,false);
 const released=replyFor(settled);
 assert.equal(released.next_step.tool,'dock_node_apply');
 assert.match(released.next_step.instruction,/mappings:\[\].*transform\.reform_columns.*parameters\.changes/);
});
for(const {username,secret,wsdl} of [
 {username:'admin',secret:'admin',wsdl:'https://example.com/service?wsdl'},
 {username:'reader',secret:'soap',wsdl:'https://soap.example.com/service?wsdl'},
]) test('SOAP step accepts a durable redacted acknowledgement for '+wsdl,async t=>{
 const directory=await mkdtemp(join(tmpdir(),'dock-soap-journal-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{}}),f=fixture(),r=request();
 const connection={wsdl:{kind:'url',url:wsdl},wsdl_auth:{mode:'username_password',username}};
 await record({phase:'node_apply_prepared',request:{parameters:{soap:{connection:{
  ...connection,wsdl_auth:{...connection.wsdl_auth,secret},
 }}}}});
 const output={verified:true,connection};
 const received=await runRestStep({operation:f.operation,onRecord:record,receiptOptions:()=>({}),execute:async()=>({
  status:'SUCCEEDED',operation_id:'apply1:n1',action_key:'node.soap.connection.internal',cleanup_complete:true,
  effect_possible:true,output,
 })},{document_id:r.document_id,workflow_ref:r.workflow_ref,deadline:Date.now()+1000},
 'connection',()=> 'async () => ({})',{connection},{},'soap');
 assert.deepEqual(received,output);
 const lines=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n');
 const [prepared,completed]=lines.slice(1).map(JSON.parse);
 assert.equal(prepared.phase,'node_step_prepared');
 assert.equal(completed.phase,'node_step_completed');
 assert.doesNotMatch(JSON.stringify(prepared.action.connection),new RegExp(secret));
 assert.doesNotMatch(JSON.stringify(completed.outcome.output.connection),new RegExp(secret));
});

test('a later node accepts journal acknowledgements containing previously learned secrets',async t=>{
 const directory=await mkdtemp(join(tmpdir(),'dock-session-journal-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{}}),f=fixture(),r=request();
 await record({phase:'node_apply_prepared',request:{parameters:{soap:{connection:{wsdl_auth:{secret:'admin'}}}}}});
 r.target.label='admin notes';
 const result=await f.run(r,{record});
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result));
 const lines=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n');
 assert.equal(JSON.parse(lines[1]).request.target.label,'[redacted] notes');
 assert.ok(f.calls.includes('target'));
});
test('verified relink receipt survives node checkpoint and compact model delivery',async()=>{
 const f=fixture(),prepare=f.drivers.prepareTarget,r=request();r.finish='done';r.read.ports=[];
 const removed={source:'original',output:0,target:'node1',input:0},created={source:'filter',output:1,target:'node1',input:0};
 f.drivers.prepareTarget=async(...args)=>({...await prepare(...args),target:{replaced_links:[{removed:{...removed,guid:'native-link'},created}]}});
 const result=await f.run(r);assert.equal(result.status,'SUCCEEDED');
 assert.deepEqual(result.replaced_links,[{removed,created}]);
 const reply=compactNodeResult({operation_id:'apply1',state:'settled',outcome:{status:result.status,output:result}});
 assert.deepEqual(reply.replaced_links,result.replaced_links);
 const {nodeApplyResultSchema}=await import('../lib/node-result-schema.mjs');
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const {userResultSchema}=await import('../lib/user-results.mjs');
 const validator=new AjvJsonSchemaValidator();
 for(const [schema,value] of [[nodeApplyResultSchema,result],[userResultSchema,reply]]){
  const validation=validator.getValidator(schema)(value);assert.equal(validation.valid,true,validation.errorMessage);
 }
});
test('successful text preview tells the caller to continue on its existing import node',async()=>{
 const f=fixture(),r=request();
 r.parameters={preview_only:true};r.finish='close';r.read.ports=[];
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'close',execution_started:false,
  settings_applied:false,draft_discarded:true,server_profile:{destination:'/example/input.csv'}});
 const result=await f.run(r);
 assert.equal(result.status,'SUCCEEDED');
 assert.equal(result.node.node_id,'node1');
 assert.equal(result.configuration.status,'discarded');
 assert.equal(result.next_step?.tool,'dock_node_apply');
 assert.match(result.next_step.instruction,/target.kind="existing".*target.ref.*node/);
 const reply=compactNodeResult({operation_id:r.operation_id,state:'settled',outcome:{status:result.status,output:result}});
 assert.deepEqual(reply.next_step,result.next_step);
});
for(const [type,mode,parameter] of [['transform.group_data','aggregate','/sort_result'],['transform.sorting','keys','/compare_with_locale']])
test(type+' target preflight retains the builtin source node required by v040',async()=>{
 const f=fixture(),p=request(),source={document_id:'doc',workflow_id:'workflow',node_id:'variables'},table={...source,node_id:'table'};
 p.target={kind:'new',type};p.mode=mode;
 p.parameters=type==='transform.group_data'?{group_by:[{kind:'input_field',name:'Region'}],measures:[{field:{kind:'input_field',name:'Amount'},function:'sum',name:'Metric',label:'Metric'}]}:{keys:[{field:{kind:'input_field',name:'Region'},direction:'ASC',case_sensitive:false}]};
 p.inputs=[{source:table,output:0,input:0}];
 p.bindings=[{parameter,variable:{kind:'control',input:0,name:'Flag'}}];
 p.variable_inputs=[{source,output:4,input:0,kind:'control'}];
 f.handlers.set(type,{...f.handlers.get('imports.text'),modes:[mode],binding_schema:booleanBindingSchema(type),validate:type==='transform.group_data'?validateGroupingParameters:validateSortingParameters});
 const sourceNode={ref:source,type:'variables.user',variable_outputs:[{kind:'variables',port:4,port_guid:'runtime-port'}]};
 f.operation.parameters=p;
 f.operation.action={action_key:'node.apply',revision:'1.0.0'};
 f.operation.nodeTargetAdapter={observe:async()=>({complete:true,document_id:p.document_id,workflow_ref:p.workflow_ref,nodes:[sourceNode,{ref:table,type:'imports.text',outputs:[0]}]})};
 let previews=0,preflightError;
 const options={operation:f.operation,now:()=>1,onRecord:async e=>{f.records.push(structuredClone(e));return e;},receiptOptions:()=>({}),execute:async code=>{
  previews++;assert.ok(code.includes('runtime-port'));assert.ok(code.includes('variables'));
  const prepared=f.records.at(-1);
  return {status:'SUCCEEDED',operation_id:prepared.internal_operation_id,action_key:'node.variables.user_runtime_read.internal',effect_possible:false,cleanup_complete:true,
   output:{verified:true,cleanup_complete:true,independent_readback:true,source_active:true,settings_applied:false,node_context:source,
    variables:[{id:7,name:'Flag',type:'boolean',cell:{type:'boolean',is_null:false,value:false}}]}};
 }};
 const prepare=f.drivers.prepareTarget;
 f.drivers.prepareTarget=async(graph,ctx)=>{
  assert.deepEqual(Object.keys(graph).sort(),['document_id','inputs','target','variable_inputs','workflow_ref']);
  validateNodeTargetRequest(graph);
  f.operation.deadline=ctx.deadline;
  try{await preflightBooleanBindings(options,ctx,{targetOrigin:'https://app.loginom.ai',targetBuild:'7.4.2'});}
  catch(error){preflightError=error.stack;throw error;}
  return prepare(graph,ctx);
 };
 const result=await f.run(p);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error)+'\n'+(preflightError??''));
 assert.equal(previews,1);assert.deepEqual(f.operation.variableBindingSource.source,source);
 assert.ok(f.records.some(e=>e.phase==='node_phase_completed'&&e.receipt.phase==='target'));
 assert.deepEqual(sourceNode.variable_outputs,[{kind:'variables',port:4,port_guid:'runtime-port'}]);
});
for(const fault of [null,'type','transport','receipt','question','button','journal'])test('variables calculator deactivation refusal automatically releases only its owned question: '+fault,async()=>{
 const f=fixture({failJournal:fault==='journal'?'node_operation_released':undefined}),p=request();p.target.type=fault==='type'?'imports.text':'variables.calculator';p.mode='expressions';f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['expressions']});
 const n={document_id:'doc',workflow_id:'workflow',node_id:'node1',verified:true,surface:'graph',tid:'MF;TF-1;Graph;Source',locked:false,pending_wizard_node:{tid:p.workflow_ref.navigation_path.at(-1).tid+'>Source',label:'Source'}};
 f.drivers.openWizard=async()=>{f.operation.lastReceipt={id:'apply1:n8',operation_id:'apply1:n8',action_key:'ui.act'};if(fault==='transport')f.operation.transportUncertain=true;
  throw Object.assign(Error('Deactivation opening context changed'),{receipt:{operation_id:fault==='receipt'?'other':'apply1:n8',action_key:'ui.act',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,error:{code:'WIZARD_CONTEXT_CHANGED'},trace:[{event:'ui_preconditions_verified',verb:'begin_wizard'},{event:'ui_gesture_applied',verb:'begin_wizard'}],
   output:{authenticated:true,origin:'https://app.loginom.ai/',loginom_build:'7.4.2',active_tab_ref:'tab',dom_epoch:{document:'browser'},workflow_ref:p.workflow_ref,package_identity:{path:null},prepared_node_context:n,wizard:{status:'absent'},workflow_navigation:{status:'observed',path:p.workflow_ref.navigation_path,current_path:p.workflow_ref.navigation_path},
    ui:{dialogs:[{ref:'question',title:'Loginom 7.4.2',text:fault==='question'?'Удалить пакет?':'Loginom 7.4.2 Настройка узла приведет к его деактивации. Вы действительно хотите начать настраивать узел? Да Да, больше не спрашивать Нет'}],masks:[{kind:'modal_background',target_tid:'MF;TF-1',dialog_ref:null}],elements:Object.entries({yes:'Да',no:'Да, больше не спрашивать',cancel:'Нет'}).map(([id,label])=>({tid:'msgbox;tlb;'+id,label:fault==='button'?'Other':label,signature:{dialog_ref:'question'},allowed_actions:['click']}))}}}});};
 f.drivers.releasePending=async()=>{f.calls.push('cancel-vars-question');return {verified:true,cleanup_complete:true,node_context:{document_id:'doc',workflow_id:'workflow',node_id:'node1'},cleanup:{wizard_closed:false}};};
 const result=await f.run(p);assert.equal(result.status,fault?'AMBIGUOUS':'FAILED');assert.equal(result.cleanup_complete,!fault);assert.equal(result.pending_phase,fault?'open':null);assert.equal(f.calls.includes('cancel-vars-question'),!fault||fault==='journal');assert.ok(!f.calls.includes('configure')&&!f.calls.includes('execute'));
});
for(const fault of [null,'type','transport','receipt','gesture','journal'])test('Union opening refusal automatically uses guarded release and durable ACK: '+fault,async()=>{
 const f=fixture({failJournal:fault==='journal'?'node_operation_released':undefined}),p=request();p.target.type=fault==='type'?'imports.text':'variables.column_union';p.mode='append_variables';
 f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['append_variables']});
 f.drivers.openWizard=async()=>{
  f.operation.lastReceipt={id:'apply1:n8',operation_id:'apply1:n8',action_key:'ui.act'};if(fault==='transport')f.operation.transportUncertain=true;
  throw Object.assign(Error('Node procedure step did not confirm completion'),{receipt:{operation_id:fault==='receipt'?'other':'apply1:n8',action_key:'ui.act',phase:'observing',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,
   output:{prepared_node_context:{document_id:'doc',workflow_id:'workflow',node_id:'node1',verified:true,surface:'graph'},wizard:{status:'absent'}},
   trace:[{event:'ui_preconditions_verified',verb:'begin_wizard'},{event:'ui_gesture_applied',verb:fault==='gesture'?'execute_wizard':'begin_wizard'}],error:{code:'WIZARD_CONTEXT_CHANGED'}}});
 };
 f.drivers.releasePending=async()=>{f.calls.push('cancel-owned-union-opening');return {verified:true,cleanup_complete:true,node_context:{document_id:'doc',workflow_id:'workflow',node_id:'node1'},cleanup:{wizard_closed:true}};};
 const result=await f.run(p);assert.equal(result.status,fault?'AMBIGUOUS':'FAILED');assert.equal(result.cleanup_complete,!fault);assert.equal(result.pending_phase,fault?'open':null);
 assert.equal(result.error.code,'NODE_APPLY_STOPPED');assert.equal(f.calls.includes('cancel-owned-union-opening'),!fault||fault==='journal');assert.ok(!f.calls.includes('configure')&&!f.calls.includes('execute'));
});
for(const fault of [null,'other-node','transport','receipt','journal'])test('Calculator variable mapping refusal cleanup is scoped and durably acknowledged: '+fault,async()=>{
 const f=fixture({failJournal:fault==='journal'?'node_operation_released':undefined}),p=request();p.target.type=fault==='other-node'?'imports.text':'transform.calculator';p.mode='expression';f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['expression']});
 f.drivers.mapPorts=async()=>{f.operation.lastReceipt={id:'apply1:n8',operation_id:'apply1:n8',action_key:'node.variables.variable_mapping.internal'};
  if(fault==='transport')f.operation.transportUncertain=true;
  throw Object.assign(Error('Unique connected variable source required: missing'),{receipt:{operation_id:fault==='receipt'?'other':'apply1:n8',action_key:'node.variables.variable_mapping.internal',phase:'variable_mapping',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false,output:{verified:false,cleanup_complete:false},error:{code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message:'Unique connected variable source required: missing'}}});};
 f.drivers.releasePending=async()=>{f.calls.push('cancel-owned-variable-mapping');return {verified:true,cleanup_complete:true,node_context:{document_id:'doc',workflow_id:'workflow',node_id:'node1'},cleanup:{wizard_closed:true}};};
 const r=await f.run(p);assert.equal(r.status,fault?'AMBIGUOUS':'FAILED');assert.equal(r.cleanup_complete,!fault);assert.equal(r.pending_phase,fault?'input_mapping':null);assert.equal(r.error.code,'NODE_APPLY_STOPPED');
 assert.equal(f.calls.includes('cancel-owned-variable-mapping'),!fault||fault==='journal');assert.ok(!f.calls.includes('configure')&&!f.calls.includes('execute'));
});
for(const corruptAck of [false,true])test('Calculator JSON Response read uses exact durable phase ACK: '+corruptAck,async t=>{
 const directory=await mkdtemp(join(tmpdir(),'node-json-ack-'));t.after(()=>rm(directory,{recursive:true,force:true}));
 const journal=createExecutionJournal({directory,metadata:{}}),f=fixture();
 const value='{\n  "args": {\n    "Code": "CHK12",\n    "Route": "west"\n  },\n  "method": "GET"\n}';
 f.drivers.readOutput=async()=>({verified:true,cleanup_complete:true,effect_possible:false,status:'complete',execution_id:'execution1',evidence_ref:'evidence1',
  ports:[{port:0,fresh:true,row_count:1,schema:[{name:'Response',type:'string'}],sample:[[{type:'string',is_null:false,value}]]}]});
 const result=await f.run(request(),{record:async event=>{
  const saved=await journal(event);
  if(corruptAck&&event.phase==='node_phase_completed'&&event.receipt.phase==='read')saved.receipt.value.ports[0].sample[0][0].value='changed';
  return saved;
 }});
 const records=(await readFile(join(directory,'execution-events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
 const read=records.find(e=>e.phase==='node_phase_completed'&&e.receipt.phase==='read');
 assert.equal(read.receipt.value.ports[0].sample[0][0].value,value);
 if(corruptAck){assert.equal(result.status,'AMBIGUOUS');assert.match(result.error.message,/journal acknowledgement differs/);assert.equal(result.pending_phase,'read');assert.ok(!records.some(e=>e.phase==='node_checkpoint'));}
 else {assert.equal(result.status,'SUCCEEDED');assert.equal(result.output.ports[0].sample[0][0].value,value);assert.ok(records.some(e=>e.phase==='node_checkpoint'));}
});
for(const mode of ['done','execute'])test('Import reports its observed Finish caption and an existing-node correction: '+mode,async()=>{
 const f=fixture(),p=request();p.finish=mode;if(mode==='done')p.read.ports=[];
 const finish=f.drivers.finish;
 f.drivers.finish=async mode=>({...await finish(mode),node_label:'data.csv'});
 const result=await f.run(p);
 assert.equal(result.status,'SUCCEEDED');
 assert.match(result.warnings.join(' '),/data\.csv/);
 assert.match(result.warnings.join(' '),/target.label/);
 assert.match(result.warnings.join(' '),/settings:\{\}/);
 assert.match(result.warnings.join(' '),/node1/);
 assert.deepEqual(await f.run(p),result);
});
test('a Text Import caption confirmed on the first apply does not suggest a second apply',async()=>{
 const f=fixture(),p=request(),finish=f.drivers.finish;
 f.drivers.finish=async mode=>({...await finish(mode),node_label:p.target.label});
 const result=await f.run(p);
 assert.equal(result.status,'SUCCEEDED');
 assert.match(result.warnings.join(' '),/observed caption "Import"/);
 assert.doesNotMatch(result.warnings.join(' '),/NEW dock_node_apply/);
});
test('full shell orders configuration before execution and binds empty fresh output',async()=>{
 const f=fixture(),r=await f.run();assert.equal(r.status,'SUCCEEDED');assert.equal(r.execution.status,'completed');assert.equal(r.output.ports[0].row_count,0);
 assert.deepEqual(f.calls,['source','target','mapping','open','configure','mapping','finish','execute','read']);
 assert.equal(r.package_saved,false);assert.equal(r.persisted_package_verified,false);assert.equal(f.records.at(-1).phase,'node_checkpoint');
});

for(const [type,mode,preserve] of [['datamining.assn_rules','apply',true],['datamining.assn_rules','fp_growth',false],['preprocessing.coarse_classes','apply',true],['preprocessing.coarse_classes','internal',false],['preprocessing.binning','apply',true],['datamining.lin_regression','apply',true],['preprocessing.binning','internal',false],['datamining.clustering','apply',true],['datamining.clustering','k_means',false]])
for(const close of [true,false])test('saved-model intermediate finish guard '+type+'/'+mode+' close='+close,async()=>{
 const f=fixture(),p=request(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 p.target={kind:'existing',type,ref:node};p.mode=mode;
 f.handlers.set(type,{revision:'guard-test',modes:[mode],validate:()=>{},output_wizard:'separate',configure:async()=>({verified:true,cleanup_complete:true})});
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:close?'close':'done',settings_applied:!close,draft_discarded:close,execution_started:false});
 f.drivers.finishGraph=async mode=>({verified:true,cleanup_complete:true,mode,settings_applied:!preserve,execution_id:'execution1'});
 const result=await f.run(p);
 assert.equal(result.status,close===preserve?'SUCCEEDED':'AMBIGUOUS',JSON.stringify(result.error));
 if(close!==preserve){assert.equal(result.pending_phase,'node_finish');assert.ok(!f.calls.includes('execute'));}
});

test('saved factor analysis apply accepts Cancel and rejects committing its inspection draft',async()=>{
 const {createFactorAnalysisNodeSupport}=await import('../lib/factor-analysis-node.mjs');
 const f=fixture(),p=request(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 p.target={kind:'existing',type:'research.factor_analysis',ref:node};p.mode='apply';p.parameters={};
 f.handlers.set(p.target.type,createFactorAnalysisNodeSupport({}).nodeApplyHandlers.get(p.target.type));
 f.drivers.configureCalculator=async()=>({verified:true,cleanup_complete:true,settings_applied:false,
  configuration:{verified:true,mode:'apply',node_context:node,fields:['X','Y'].map(name=>({name,usage_type:3})),criterion:'fixed',factors:2,rotation:'none',output_cap:false},
  validation:{status:'observed_saved_settings'}});
 f.drivers.mapPorts=async()=>({verified:true,cleanup_complete:true,ports:[]});
 f.drivers.finish=async mode=>{assert.equal(mode,'done');return {verified:true,cleanup_complete:true,mode:'close',settings_applied:false,draft_discarded:true,execution_started:false};};
 f.drivers.finishGraph=async mode=>({verified:true,cleanup_complete:true,mode,settings_applied:false,execution_id:'execution1'});
 const result=await f.run(p);assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(result.configuration.readback.mode,'apply');assert.equal(result.configuration.readback.training.status,'not_requested');
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'done',settings_applied:true,execution_started:false});
 const rejected=await applyNode({request:p,operation:{id:p.operation_id},handlers:f.handlers,drivers:f.drivers,record:async e=>e,now:()=>1});
 assert.equal(rejected.status,'AMBIGUOUS');assert.match(rejected.error.message,/must discard/);
});

for(const phase of ['configure','output_mapping'])test('known factor apply refusal releases only the cancelled owned draft: '+phase,async()=>{
 const f=fixture(),p=request(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 p.target={kind:'existing',type:'research.factor_analysis',ref:node};p.mode='apply';
 const refusal=()=>{throw Object.assign(Error('unsupported saved PCA settings'),{nodePhaseRefusal:{phase,status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
  verification:'factor_analysis_apply_preserved',proof:{closed:{verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,node_context:{...node,verified:true}}}}});};
 f.handlers.set(p.target.type,{revision:'apply',modes:['apply'],validate:()=>{},output_wizard:'separate',configure:phase==='configure'?refusal:async()=>({verified:true,cleanup_complete:true})});
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'close',settings_applied:false,draft_discarded:true,execution_started:false});
 f.drivers.finishGraph=()=>assert.fail('refused apply cannot execute');
 if(phase==='output_mapping')f.drivers.mapPorts=async(_,ctx)=>ctx.receipt_id.endsWith(':output_mapping')?refusal():{verified:true,cleanup_complete:true};
 const result=await f.run(p);assert.equal(result.status,'FAILED');assert.equal(result.cleanup_complete,true);assert.equal(f.operation.nodeApply.pending,null);
 assert.ok(!f.calls.includes('execute'));
});

test('saved LinRegression apply discards its inspection draft and reports no training',async()=>{
 const {createLinRegressionNodeSupport}=await import('../lib/linregression-node.mjs');
 const f=fixture(),p=request(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 p.target={kind:'existing',type:'datamining.lin_regression',ref:node};p.mode='apply';p.parameters={input_fields:['X'],target_field:'Y'};
 f.handlers.set(p.target.type,createLinRegressionNodeSupport({}).nodeApplyHandlers.get(p.target.type));
 f.drivers.configureCalculator=async()=>({verified:true,cleanup_complete:true,configuration:{verified:true,mode:'apply',node_context:node,
  fields:[{name:'X',usage_type:3},{name:'Y',usage_type:4}],target_field:'Y',intercept:true},validation:{status:'accepted_by_loginom_next'}});
 f.drivers.finish=async mode=>{assert.equal(mode,'done');return {verified:true,cleanup_complete:true,mode:'close',settings_applied:false,draft_discarded:true,execution_started:false};};
 f.drivers.finishGraph=async mode=>({verified:true,cleanup_complete:true,mode,settings_applied:false,execution_id:'execution1'});
 const result=await f.run(p);assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 assert.equal(result.configuration.readback.mode,'apply');assert.equal(result.configuration.readback.training.status,'not_requested');
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'done',settings_applied:true,execution_started:false});
 const bad=fixture();bad.handlers=f.handlers;
 const rejected=await applyNode({request:p,operation:bad.operation,handlers:f.handlers,drivers:f.drivers,record:async e=>e,now:()=>1});
 assert.equal(rejected.status,'AMBIGUOUS');assert.match(rejected.error.message,/must discard/);
});

for(const phase of ['configure','output_mapping'])test('known LinRegression apply refusal keeps the same graph usable: '+phase,async()=>{
 const {linRegressionApplyRefusal}=await import('../lib/linregression-procedure.mjs');
 const f=fixture(),p=request(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 p.target={kind:'existing',type:'datamining.lin_regression',ref:node};p.mode='apply';
 const refusal=()=>{throw linRegressionApplyRefusal('saved model unavailable',{verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,node_context:{...node,verified:true}},phase);};
 f.handlers.set(p.target.type,{revision:'apply',modes:['apply'],validate:()=>{},output_wizard:'separate',
  configure:phase==='configure'?refusal:async()=>({verified:true,cleanup_complete:true})});
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'close',settings_applied:false,draft_discarded:true,execution_started:false});
 f.drivers.finishGraph=()=>assert.fail('refused apply cannot execute');
 if(phase==='output_mapping')f.drivers.mapPorts=async(_,ctx)=>ctx.receipt_id.endsWith(':output_mapping')?refusal():{verified:true,cleanup_complete:true};
 const result=await f.run(p);assert.equal(result.status,'FAILED');assert.equal(result.cleanup_complete,true);assert.equal(f.operation.nodeApply.pending,null);
 assert.ok(!f.calls.includes('execute'));
});

test('native missing-model failure ends apply without reading output or requesting training',async()=>{
 const f=fixture(),p=request(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 p.target={kind:'existing',type:'datamining.lin_regression',ref:node};p.mode='apply';
 f.handlers.set(p.target.type,{revision:'apply',modes:['apply'],validate:()=>{},output_wizard:'separate',
  configure:async()=>({verified:true,cleanup_complete:true})});
 f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'close',settings_applied:false,draft_discarded:true,execution_started:false});
 f.drivers.finishGraph=async()=>({verified:true,cleanup_complete:true,mode:'execute',settings_applied:false,execution_id:'doc:root:group'});
 f.drivers.waitExecution=async()=>({verified:true,cleanup_complete:true,status:'failed',failure_verified:true,output_refreshed:false,
  execution_id:'doc:root:group',node,root_id:'root',group_id:'group',group_record_id:'record',
  error:{code:'NODE_EXECUTION_FAILED',message:'Модель не построена. Необходимо обучить узел перед применением'}});
 const result=await f.run(p);assert.equal(result.status,'FAILED');assert.equal(result.cleanup_complete,true);
 assert.equal(result.execution.status,'failed');assert.match(result.error.message,/Модель не построена/);
 assert.ok(!f.calls.includes('read'));assert.equal(f.operation.nodeApply.pending,null);
});
for(const expired of [false,true])test('host configuration beyond five minutes retains the original shared total deadline '+expired,async()=>{
 const f=fixture(),bindings=createUserWorkflowBindings(),p=request();
 bindings.remember({document_id:p.document_id,workflow_ref:p.workflow_ref});delete p.budgets;
 const expanded=bindings.expandNode(p),configure=f.handlers.get('imports.text').configure,read=f.drivers.readOutput;
 f.handlers.get('imports.text').configure=async(...args)=>{f.setTime(350001);return configure(...args)};
 f.drivers.readOutput=async(options,ctx)=>{assert.equal(ctx.deadline,600001);f.setTime(expired?600002:445001);return read(options,ctx)};
 const result=await f.run(expanded);assert.equal(result.status,expired?'AMBIGUOUS':'SUCCEEDED');
 assert.ok(f.calls.includes('read'));
 assert.equal(f.operation.nodeApply.deadline,600001);
 if(expired){assert.match(result.error.message,/deadline/);assert.ok(!f.records.some(r=>r.phase==='node_checkpoint'));}
});
test('Done never waits or reads stale output',async()=>{
 const f=fixture(),p=request();p.finish='done';p.read.ports=[];const r=await f.run(p);
 assert.equal(r.status,'SUCCEEDED');assert.deepEqual(r.execution,{status:'not_requested',execution_id:null});assert.equal(r.output.status,'not_refreshed');
 assert.ok(!f.calls.includes('execute')&&!f.calls.includes('read'));
});
test('JavaScript Done accepts a settled commit while retaining unknown internal execution',async()=>{
 const f=fixture(),p=request();p.target={kind:'existing',type:'programming.javascript',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
 p.mode='script';p.parameters={source_text:'// unchanged schema\n',expected_source_sha256:'a'.repeat(64)};
 p.finish='done';p.read.ports=[];
 f.handlers.set('programming.javascript',{revision:'js-trial',modes:['script'],validate:()=>{},configure:async()=>({verified:true,cleanup_complete:true,effect_possible:true})});
 f.drivers.finish=async mode=>({verified:true,cleanup_complete:true,effect_possible:true,mode,
  execution_id:null,execution_started:null,explicit_execute_requested:false,settings_applied:true,
  wizard_commit_verified:true,graph_owner_verified:true,source_readback_verified:true,owned_done_settled:true});
 const result=await f.run(p);
 assert.equal(result.status,'SUCCEEDED');assert.equal(result.configuration.status,'applied');
 assert.deepEqual(result.execution,{status:'not_requested',execution_id:null});
 assert.equal(result.output.status,'not_refreshed');assert.ok(!f.calls.includes('execute')&&!f.calls.includes('read'));
 for(const field of ['wizard_commit_verified','graph_owner_verified','source_readback_verified','owned_done_settled']){
  const bad=fixture(),finish=f.drivers.finish;
  bad.handlers.set('programming.javascript',f.handlers.get('programming.javascript'));
  bad.drivers.finish=async mode=>({...await finish(mode),[field]:false});
  const rejected=await bad.run(p);assert.equal(rejected.status,'AMBIGUOUS');assert.equal(rejected.pending_phase,'finish');
 }
 const other=fixture();other.drivers.finish=async mode=>({...await f.drivers.finish(mode)});
 const standard=request();standard.finish='done';standard.read.ports=[];
 assert.equal((await other.run(standard)).status,'AMBIGUOUS');
});
test('Close requires discarded settings and never executes or refreshes output',async()=>{
 for(const discarded of [true,false]) {
  const f=fixture(),p=request();p.finish='close';p.read.ports=[];
  f.handlers.get('imports.text').configurationReadback=()=>{throw Error('Discarded settings must not produce an applied readback')};
  f.drivers.finish=async()=>({verified:true,cleanup_complete:true,mode:'close',execution_started:false,settings_applied:!discarded,draft_discarded:discarded});
  const result=await f.run(p);
  assert.equal(result.status,discarded?'SUCCEEDED':'AMBIGUOUS');
  assert.ok(!f.calls.includes('execute')&&!f.calls.includes('read'));
  if(discarded){assert.equal(result.configuration.status,'discarded');assert.equal(result.checkpoint_kind,'local_node_cancellation');}
 }
});
test('repeated operation ID returns the original result without new effects',async()=>{
 const f=fixture(),r=await f.run(),count=f.calls.length;assert.deepEqual(await f.run(),r);assert.equal(f.calls.length,count);
 const p=request();p.parameters.changed=true;await assert.rejects(f.run(p),/different parameters/);
});
test('configuration projection uses accepted receipts once and survives replay',async()=>{
 const f=fixture();let projections=0;
 f.handlers.get('imports.text').configurationReadback=({node,phases,operation_id})=>{
  projections++;assert.equal(operation_id,'apply1');assert.ok(phases.every(p=>p.status==='verified'));
  assert.ok(phases.some(p=>p.phase==='finish'));assert.ok(phases.some(p=>p.phase==='read'));
  return {node:structuredClone(node),receipt_ids:phases.map(p=>p.receipt_id)};
 };
 const result=await f.run();assert.equal(result.status,'SUCCEEDED');assert.equal(projections,1);
 assert.deepEqual(result.configuration.readback.node,result.node);
 assert.deepEqual(await f.run(),result);assert.equal(projections,1);
});
test('unsupported parameters reject before journal or graph',async()=>{
 const f=fixture(),p=request();p.parameters.unsupported=true;await assert.rejects(f.run(p),/unsupported/);assert.equal(f.calls.length,0);assert.equal(f.records.length,0);
});
test('an unimplemented handler cannot create a partial node',()=>{assert.throws(()=>validateNodeApplyRequest(request(),new Map()),/No local configuration handler/)});
for(const [name,alter] of Object.entries({doneRead:p=>{p.finish='done'},budget:p=>{p.budgets.configure_ms=Infinity},sample:p=>{p.read.sample_rows=101},mode:p=>{p.mode='fixed_width'},revision:p=>{p.contract_revision='2'},duplicatePorts:p=>{p.read.ports=[0,0]},recipe:p=>{p.steps=[]}})){
 test('reject invalid contract '+name,()=>{const f=fixture(),p=request();alter(p);assert.throws(()=>validateNodeApplyRequest(p,f.handlers))});
}
for(const [phase,value,error] of [
 ['target',{node:{document_id:'other',workflow_id:'workflow',node_id:'node1'}},/foreign node/],
 ['finish',{mode:'done'},/finish mode/],['finish',{execution_id:null},/execution identity/],
 ['execute',{execution_id:'previous'},/verified terminal outcome/],['execute',{status:'running'},/verified terminal outcome/],
 ['read',{execution_id:'previous'},/bound/],['read',{ports:[{port:1,fresh:true}]},/bound/],['read',{ports:[{port:0,fresh:false}]},/bound/],
 ['configure',{verified:false},/did not verify/],['finish',{cleanup_complete:false},/did not verify/]]){
 test('reject bad '+phase+' fact '+JSON.stringify(value),async()=>{const f=fixture({badPhase:phase,badResult:value}),r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.match(r.error.message,error);assert.equal(r.pending_phase,phase);assert.ok(!f.records.some(e=>e.phase==='node_checkpoint'));assert.ok(!f.records.some(e=>e.phase==='node_phase_completed'&&e.receipt.phase===phase))});
}
test('unknown execution effect is retained and never launched twice',async()=>{
 const f=fixture({failAfter:'finish'}),r=await f.run();assert.equal(r.pending_phase,'finish');assert.equal(r.cleanup_complete,false);
 const count=f.calls.length;await assert.rejects(f.run(request(),{resume:true}),/unresolved/);assert.equal(f.calls.length,count);
});
test('pre-effect journal failure prevents any phase call',async()=>{
 const f=fixture({failJournal:'node_phase_prepared'}),r=await f.run();assert.equal(r.status,'NOT_APPLIED');assert.equal(f.calls.length,0);
});
test('completion journal failure keeps the phase pending',async()=>{
 const f=fixture({failJournal:'node_phase_completed'}),r=await f.run();assert.equal(r.pending_phase,'source');assert.equal(r.cleanup_complete,false);assert.deepEqual(f.calls,['source']);
});
test('checkpoint failure cannot produce success',async()=>{
 const f=fixture({failJournal:'node_checkpoint'}),r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.equal(f.operation.nodeApply.result,undefined);
});
test('cancellation before starting creates no operation',async()=>{
 const c=new AbortController();c.abort();const f=fixture({signal:c.signal});await assert.rejects(f.run());assert.equal(f.calls.length,0);assert.equal(f.operation.nodeApply,undefined);
});
test('a changed live package rejects resume even with a matching journal',async()=>{
 const f=fixture({failJournal:'node_checkpoint'});await f.run();f.drivers.verifyContinuation=async()=>false;
 const count=f.calls.length;await assert.rejects(f.run(request(),{resume:true}),/Live package/);assert.equal(f.calls.length,count);
});
test('total deadline also applies to the final read',async()=>{
 const f=fixture();const read=f.drivers.readOutput;f.drivers.readOutput=async(...args)=>{const result=await read(...args);f.setTime(11000);return result};
 const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.match(r.error.message,/deadline/);assert.ok(!f.records.some(e=>e.phase==='node_checkpoint'));
});

test('configuration phases share one budget instead of restarting it per call',async()=>{
 const f=fixture();const configure=f.handlers.get('imports.text').configure;
 f.handlers.get('imports.text').configure=async(...args)=>{const r=await configure(...args);f.setTime(1002);return r};
 const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.match(r.error.message,/deadline/);assert.ok(!f.calls.includes('finish'));
});
test('cancellation between phases cannot launch the configured node',async()=>{
 const controller=new AbortController(),f=fixture({signal:controller.signal}),configure=f.handlers.get('imports.text').configure;
 f.handlers.get('imports.text').configure=async(...args)=>{const r=await configure(...args);controller.abort();return r};
 const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.ok(!f.calls.includes('finish'));assert.equal(r.cleanup_complete,true);
});

test('phase acknowledgements accept the real fsync journal metadata',async()=>{
 const fs=await import('node:fs/promises');const os=await import('node:os');const path=await import('node:path');
 const {createExecutionJournal}=await import('../lib/execution-journal.mjs');const dir=await fs.mkdtemp(path.join(os.tmpdir(),'dock-node-apply-'));
 try{const f=fixture();const r=await f.run(request(),{record:createExecutionJournal({directory:dir,metadata:{sessionId:'session1',clientRevision:'runtime1'}})});
 assert.equal(r.status,'SUCCEEDED');const rows=(await fs.readFile(path.join(dir,'execution-events.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
 assert.equal(rows.at(-1).phase,'node_checkpoint');assert.ok(rows.every(e=>e.session_id==='session1'&&e.runtime_revision==='runtime1'));
 }finally{await fs.rm(dir,{recursive:true,force:true})}
});

test('source validation preserves a bounded cause and partial effects without finish or replay',async()=>{
 const f=fixture();f.handlers.get('imports.text').configure=async()=>{
  const error=new Error('Node procedure failed');error.receipt={error:{code:'WIZARD_SOURCE_VALIDATION_FAILED',message:'Файл не найден '+'.'.repeat(400)},raw:'must not escape'};throw error;
 };
 const result=await f.run();assert.equal(result.status,'AMBIGUOUS');assert.equal(result.pending_phase,'configure');
 assert.equal(result.error.cause.code,'WIZARD_SOURCE_VALIDATION_FAILED');assert.equal(result.error.cause.message.length,240);
 assert.ok(!JSON.stringify(result).includes('must not escape'));assert.ok(!f.calls.includes('finish'));
 const reply=compactNodeResult({operation_id:'apply1',state:'settled',outcome:{status:result.status,effect_possible:true,cleanup_complete:false,error:result.error,output:result}});
 assert.equal(reply.next_step.tool,'dock_operation_inspect');
 assert.match(reply.next_step.instruction,/SAME import node/);
 assert.match(reply.next_step.instruction,/dock_artifact_deliver.*dock_storage_source/);
 assert.match(reply.next_step.instruction,/XML/);
 const count=f.calls.length;await assert.rejects(f.run(request(),{resume:true}),/unresolved/);assert.equal(f.calls.length,count);
});
test('native step diagnostics survive a previously unlisted Loginom failure code',async()=>{
 const f=fixture();
 f.handlers.get('imports.text').configure=async()=>{throw new NodeProcedureStepError({error:{
  code:'WIZARD_COLUMN_VALIDATION_FAILED',message:'Недопустимый тип поля'}});};
 const result=await f.run();
 assert.equal(result.status,'AMBIGUOUS');
 assert.match(result.error.message,/Недопустимый тип поля/);
 assert.deepEqual(result.error.cause,{code:'WIZARD_COLUMN_VALIDATION_FAILED',message:'Недопустимый тип поля'});
});

test('import source binding refusal releases only a verified discarded draft of the same node',async()=>{
 for(const invalid of [null,'owner','applied','execution','cleanup','journal']) {
  const f=fixture(invalid==='journal'?{failJournal:'node_phase_refused'}:{});
  f.handlers.get('imports.text').configure=async()=>{
   const error=new Error('Requested source field is missing or ambiguous: Missing');
   const closed={verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,
    execution_started:false,node_context:{verified:true,surface:'graph',document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
   if(invalid==='owner')closed.node_context.node_id='foreign';
   if(invalid==='applied')closed.settings_applied=true;
   if(invalid==='execution')closed.execution_started=true;
   if(invalid==='cleanup')closed.cleanup_complete=false;
   error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,
    settings_unchanged:true,verification:'text_import_binding_draft_discarded',proof:{closed}};
   throw error;
  };
  const result=await f.run();
  assert.equal(result.status,invalid?'AMBIGUOUS':'FAILED');
  assert.equal(result.cleanup_complete,!invalid);
  assert.equal(result.pending_phase,invalid?'configure':null);
  assert.ok(!f.calls.includes('finish')&&!f.calls.includes('execute'));
  if(!invalid) {
   assert.equal(result.next_step.tool,'dock_node_apply');
   assert.match(result.next_step.instruction,/NEW operation_id/);
   assert.ok(result.next_step.instruction.includes(JSON.stringify({kind:'existing',type:'imports.text',ref:result.node})));
  }
 }
});

test('unconfigured import settings refusal releases only a verified discarded draft of the same node',async()=>{
 for(const invalid of [null,'owner','applied','execution','cleanup','journal']) {
  const f=fixture(invalid==='journal'?{failJournal:'node_phase_refused'}:{});
  f.handlers.get('imports.text').configure=async()=>{
   const error=new Error('Existing import has no saved source. Supply complete settings.source including explicit source_path');
   const closed={verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,
    execution_started:false,node_context:{verified:true,surface:'graph',document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
   if(invalid==='owner')closed.node_context.node_id='foreign';
   if(invalid==='applied')closed.settings_applied=true;
   if(invalid==='execution')closed.execution_started=true;
   if(invalid==='cleanup')closed.cleanup_complete=false;
   error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,
    settings_unchanged:true,verification:'text_import_initial_settings_draft_discarded',proof:{closed}};
   throw error;
  };
  const result=await f.run();
  assert.equal(result.status,invalid?'AMBIGUOUS':'FAILED');
  assert.equal(result.cleanup_complete,!invalid);
  assert.equal(result.pending_phase,invalid?'configure':null);
  assert.ok(!f.calls.includes('finish')&&!f.calls.includes('execute'));
  if(!invalid) {
   assert.equal(result.next_step.tool,'dock_node_apply');
   assert.match(result.next_step.instruction,/NEW operation_id/);
   assert.match(result.next_step.instruction,/explicit source_path equal to the verified upload destination/);
   assert.match(result.next_step.instruction,/complete settings.format/);
   assert.ok(result.next_step.instruction.includes(JSON.stringify({kind:'existing',type:'imports.text',ref:result.node})));
  }
 }
});

test('import readiness timeout releases only a verified discarded draft and asks to repeat the same settings',async()=>{
 for(const invalid of [null,'owner','applied','cleanup','verification']) {
  const f=fixture();
  f.handlers.get('imports.text').configure=async()=>{
   const error=new Error('Node procedure readiness timeout: text_import_format: column editor: 3/data_kind; no mutation was authorized');
   const closed={verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,
    execution_started:false,node_context:{verified:true,surface:'graph',document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
   if(invalid==='owner')closed.node_context.node_id='foreign';
   if(invalid==='applied')closed.settings_applied=true;
   if(invalid==='cleanup')closed.cleanup_complete=false;
   error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
    verification:invalid==='verification'?'text_import_timeout':'text_import_readiness_draft_discarded',proof:{closed}};
   throw error;
  };
  const result=await f.run();
  assert.equal(result.status,invalid?'AMBIGUOUS':'FAILED');
  assert.equal(result.cleanup_complete,!invalid);assert.equal(result.pending_phase,invalid?'configure':null);
  assert.match(result.error.message,/readiness timeout: text_import_format: column editor/);
  if(!invalid) {
   assert.equal(result.next_step.tool,'dock_node_apply');
   // The discarded first wizard of a new node saved no source; repeat with it explicitly.
   assert.match(result.next_step.instruction,/explicit source_path equal to the verified upload destination/);assert.doesNotMatch(result.next_step.instruction,/observed source names/);
   assert.ok(result.next_step.instruction.includes(JSON.stringify({kind:'existing',type:'imports.text',ref:result.node})));
  }
 }
});

for(const kind of ['new','existing'])test('import configure refused before a gesture discards only its verified '+kind+' draft and names the retry settings',async()=>{
 const f=fixture(),r=request();
 if(kind==='existing')r.target={kind:'existing',type:'imports.text',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
 f.handlers.get('imports.text').configure=async()=>{
  const error=new Error('Node procedure step did not confirm completion; inspect before retry: The document changed since this observation');
  error.receipt={status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,trace:[],error:{code:'UI_EPOCH_CHANGED',message:'The document changed since this observation'}};
  error.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
   verification:'text_import_refresh_draft_discarded',proof:{closed:{verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,
    execution_started:false,node_context:{verified:true,surface:'graph',document_id:'doc',workflow_id:'workflow',node_id:'node1'}}}};
  throw error;
 };
 const result=await f.run(r);
 assert.equal(result.status,'FAILED',JSON.stringify(result.error));assert.equal(result.cleanup_complete,true);assert.equal(result.pending_phase,null);
 assert.equal(result.error.cause.code,'UI_EPOCH_CHANGED');
 assert.match(result.next_step.instruction,kind==='new'?/explicit source_path equal to the verified upload destination/:/SAME settings/);
 assert.ok(result.next_step.instruction.includes(JSON.stringify({kind:'existing',type:'imports.text',ref:result.node})));
});

test('self source references name the current port source and cannot mix opaque IDs',()=>{
 const f=fixture(),p=request();p.mappings=[{direction:'output',port:0,fields:[{source:{kind:'configured_field',name:'Сумма'}}]}];
 assert.doesNotThrow(()=>validateNodeApplyRequest(p,f.handlers));
 p.mappings[0].direction='input';assert.doesNotThrow(()=>validateNodeApplyRequest(p,f.handlers));
 p.mappings[0].direction='output';p.mappings[0].fields[0].source.schema_id='foreign';assert.throws(()=>validateNodeApplyRequest(p,f.handlers));
});

function separateFixture(){
 const f=fixture();f.handlers.get('imports.text').output_wizard='separate';
 f.drivers.finish=async mode=>{f.calls.push('node-'+mode);return {verified:true,cleanup_complete:true,effect_possible:true,mode,settings_applied:mode==='done',draft_discarded:mode==='close',execution_started:false};};
 f.drivers.finishGraph=async mode=>{f.calls.push('graph-'+mode);return {verified:true,cleanup_complete:true,effect_possible:mode==='execute',mode,settings_applied:true,execution_started:mode==='execute',execution_id:mode==='execute'?'execution1':null};};
 return f;
}
for(const kind of ['grouping','sorting'])test(kind+' projects independent binding receipts into configuration.bindings',async()=>{
 const f=separateFixture(),bindings=[{parameter:kind==='grouping'?'/sort_result':'/compare_with_locale',mode:'variable',verified:true,variable:{name:'Flag',type:'boolean',id:5}}];
 f.handlers.get('imports.text').configurationReadback=()=>({kind});
 const finish=f.drivers.finish;f.drivers.finish=async mode=>({...await finish(mode),bindings});
 const result=await f.run();assert.equal(result.status,'SUCCEEDED');assert.deepEqual(result.configuration.bindings,bindings);
 bindings[0].variable.name='changed';assert.equal(result.configuration.bindings[0].variable.name,'Flag');
});
for(const mode of ['done','execute','close'])test('separate output wizard preserves complete '+mode+' lifecycle',async()=>{
 const f=separateFixture(),p=request();p.finish=mode;if(mode!=='execute')p.read.ports=[];
 const r=await f.run(p);assert.equal(r.status,'SUCCEEDED');
 assert.deepEqual(f.calls,mode==='close'?['source','target','mapping','open','configure','node-close']:
 ['source','target','mapping','open','configure','node-done','mapping','graph-'+mode,...(mode==='execute'?['execute','read']:[])]);
 assert.equal(r.execution.status,mode==='execute'?'completed':'not_requested');
 const intermediate=f.operation.nodeApply.phases.find(p=>p.phase==='node_finish');
 assert.equal(!!intermediate,mode!=='close');if(intermediate)assert.equal(intermediate.value.execution_started,false);
});
for(const change of [v=>v.execution_started=true,v=>v.execution_id='unexpected',v=>v.settings_applied=false,v=>v.mode='execute'])test('separate wizard rejects an incorrect intermediate Done before port changes',async()=>{
 const f=separateFixture(),finish=f.drivers.finish;f.drivers.finish=async mode=>{const v=await finish(mode);change(v);return v;};
 const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.equal(r.pending_phase,'node_finish');
 assert.equal(f.calls.filter(c=>c==='mapping').length,1);assert.ok(!f.calls.includes('graph-execute'));
});
test('failed separate port mapping cannot launch the graph or repeat intermediate Done',async()=>{
 const f=separateFixture();let count=0;f.drivers.mapPorts=async()=>{f.calls.push('mapping');if(++count===2)throw Error('lost port response');return {verified:true,cleanup_complete:true};};
 const r=await f.run();assert.equal(r.pending_phase,'output_mapping');assert.ok(!f.calls.includes('graph-execute'));
 await assert.rejects(f.run(request(),{resume:true}),/unresolved original/);assert.equal(f.calls.filter(c=>c==='node-done').length,1);
});
test('separate output wizard without graph finish is rejected before any phase',async()=>{
 const f=separateFixture();delete f.drivers.finishGraph;await assert.rejects(f.run(),/graph finish driver/);assert.deepEqual(f.calls,[]);assert.deepEqual(f.records,[]);
});

for(const verification of ['reform_mapped_preflight_completed','missing_values_preflight_completed','crosstable_preflight_completed'])test('completed read-only validation '+verification+' rejects with clean settings and requires explicit resume',async()=>{
 const f=fixture();f.drivers.prepareTarget=async()=>{
  f.calls.push('target');const e=Error('Reform output name collision');
  e.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,
   settings_unchanged:true,verification};throw e;
 };
 const r=await f.run();assert.equal(r.status,'FAILED');assert.equal(r.cleanup_complete,true);assert.equal(r.pending_phase,null);
 assert.equal(r.effect_possible,true);assert.deepEqual(f.calls,['source','target']);
 const count=f.calls.length;await assert.rejects(f.run(),/Explicit inspected resume/);assert.equal(f.calls.length,count);
 assert.equal(f.records.filter(e=>e.phase==='node_phase_refused').length,1);
});
for(const verification of ['reform_mapped_preflight_completed','missing_values_preflight_completed','crosstable_preflight_completed'])test('incomplete or unacknowledged refusal '+verification+' retains uncertainty',async()=>{
 for(const fail of ['cleanup_complete','settings_unchanged','verification','journal']){
  const f=fixture({failJournal:fail==='journal'?'node_phase_refused':undefined});f.drivers.prepareTarget=async()=>{
   const e=Error('Invalid patch');e.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,
    settings_unchanged:true,verification};
   if(fail!=='journal')delete e.nodePhaseRefusal[fail];throw e;
  };
  const r=await f.run();assert.equal(r.status,'AMBIGUOUS');assert.equal(r.pending_phase,'target');assert.equal(r.cleanup_complete,false);
 }
});

test('replacement collision is a clean refusal only after an owned verified cancellation',async()=>{
 for(const failure of [null,'journal','owner','discarded','verification']){
  const f=fixture({failJournal:failure==='journal'?'node_phase_refused':undefined}),p=request();
  p.target={kind:'existing',type:'transform.replace_columns',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};p.mode='exact';
  f.handlers.set(p.target.type,{revision:'1',modes:['exact'],validate:()=>{},configure:async()=>{
   const e=Error('Replacement output collision: A_Replace');
   e.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'replacement_effective_preflight_completed',proof:{closed:{verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,node_context:{verified:true,...p.target.ref}}}};
   if(failure==='owner')e.nodePhaseRefusal.proof.closed.node_context.node_id='foreign';
   if(failure==='discarded')e.nodePhaseRefusal.proof.closed.draft_discarded=false;
   if(failure==='verification')delete e.nodePhaseRefusal.verification;
   throw e;
  }});
  const r=await f.run(p);assert.equal(r.status,failure?'AMBIGUOUS':'FAILED');assert.equal(r.cleanup_complete,!failure);assert.equal(r.pending_phase,failure?'configure':null);
  assert.ok(!f.calls.includes('execute'));assert.ok(!f.calls.includes('read'));
 }
});

test('calculator request refusal requires unchanged readback, both owned closes and durable acknowledgement',async()=>{
 for(const failure of [null,'journal','owner','changed','close','inputs','mappings']){
  const f=fixture({failJournal:failure==='journal'?'node_phase_refused':undefined}),p=request();
  p.target={kind:'existing',type:'transform.calculator',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};p.mode='expression';
  if(failure==='inputs')p.inputs=[{source:{document_id:'doc',workflow_id:'workflow',node_id:'upstream'},output:0,input:0}];
  if(failure==='mappings')p.mappings=[{direction:'output',port:0,autosync:true}];
  f.handlers.set(p.target.type,{revision:'1',modes:['expression'],validate:()=>{},configure:async()=>{
   const e=Error('collision'),closed={verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,node_context:{verified:true,...p.target.ref}};
   e.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'calculator_request_rejected_before_edit',proof:{node:p.target.ref,before:{formula:'1'},after:{formula:'1'},first_close:structuredClone(closed),closed,settings_readback_verified:true}};
   if(failure==='owner')closed.node_context.node_id='foreign';
   if(failure==='changed')e.nodePhaseRefusal.proof.after.formula='2';
   if(failure==='close')closed.settings_applied=true;
   throw e;
  }});
  const r=await f.run(p);assert.equal(r.status,failure?'AMBIGUOUS':'FAILED');assert.equal(r.cleanup_complete,!failure);
  assert.equal(r.next_step?.tool,failure?undefined:'dock_node_apply');assert.ok(!f.calls.includes('execute'));
 }
});

test('invalid Duplicates input ends conclusively only with durable unchanged-draft cleanup proof',async()=>{
 for(const failure of ['none','cleanup_complete','settings_unchanged','verification','phase','journal','foreign_type']){
  const f=fixture({failJournal:failure==='journal'?'node_phase_refused':undefined}),p=request();
  p.target={kind:'existing',type:failure==='foreign_type'?'imports.text':'research.duplicates',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
  p.mode='mark';f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['mark']});
  f.drivers.mapPorts=async()=>{const e=Error('Unknown field');e.nodePhaseRefusal={phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'duplicates_input_validation_refused'};if(!['none','journal','foreign_type'].includes(failure))delete e.nodePhaseRefusal[failure];throw e;};
  const r=await f.run(p);assert.equal(r.status,failure==='none'?'FAILED':'AMBIGUOUS',failure);
  assert.equal(r.cleanup_complete,failure==='none',failure);assert.equal(r.pending_phase,failure==='none'?null:'input_mapping',failure);
  assert.ok(!f.calls.includes('configure')&&!f.calls.includes('execute'));
 }
});

test('new Join input 0 refusal settles only with owned and durably acknowledged Close',async()=>{
 for(const fault of [null,'existing','owner','transport','cleanup','journal']){
  const f=fixture({failJournal:fault==='journal'?'node_phase_refused':undefined}),p=request();
  const node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
  p.target=fault==='existing'?{kind:'existing',type:'transform.join_data',ref:node}:{...p.target,type:'transform.join_data'};
  p.mode='inner';
  p.inputs=['left','right'].map((node_id,input)=>({source:{...node,node_id},input,output:0}));
  f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['inner']});
  f.operation.cleanupConfirmed=fault!=='cleanup';
  f.operation.transportUncertain=fault==='transport';
  const closed={verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,mode:'close',execution_started:false,
   node_context:{...node,node_id:fault==='owner'?'foreign':node.node_id,verified:true,surface:'graph',locked:false}};
  f.drivers.mapPorts=async()=>{throw Object.assign(Error('Join input changed after validation'),{nodePhaseRefusal:{
   phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
   verification:'join_first_input_schema_refused',proof:{closed},
  }});};
  const r=await f.run(p);
  assert.equal(r.status,fault?'AMBIGUOUS':'FAILED',fault);
  assert.equal(r.effect_possible,true,fault);
  assert.equal(r.cleanup_complete,!fault,fault);
  assert.equal(r.pending_phase,fault?'input_mapping':null,fault);
  assert.ok(!f.calls.includes('open')&&!f.calls.includes('configure')&&!f.calls.includes('execute'));
 }
});

test('invalid Excel variable binding ends conclusively at input mapping only when the refusal reports the saved input',async()=>{
 for(const failure of ['none','cleanup_complete','input_saved','claims_unchanged','verification','phase','journal','foreign_type']){
  const f=fixture({failJournal:failure==='journal'?'node_phase_refused':undefined}),p=request();
  p.target={kind:'existing',type:failure==='foreign_type'?'exports.text':'exports.excel',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
  p.read={ports:[],sample_rows:0,require_exact_numbers:false};f.handlers.set(p.target.type,{...f.handlers.get('imports.text')});
  f.drivers.mapPorts=async()=>{const e=Error('Excel binding requires one connected non-NULL string variable: sheet_name');e.nodePhaseRefusal={phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:false,input_saved:true,verification:'excel_export_binding_refused'};
   if(failure==='claims_unchanged')e.nodePhaseRefusal.settings_unchanged=true;else if(!['none','journal','foreign_type'].includes(failure))delete e.nodePhaseRefusal[failure];throw e;};
  const r=await f.run(p);assert.equal(r.status,failure==='none'?'FAILED':'AMBIGUOUS',failure);
  assert.equal(r.cleanup_complete,failure==='none',failure);assert.equal(r.pending_phase,failure==='none'?null:'input_mapping',failure);
  assert.ok(!f.calls.includes('open')&&!f.calls.includes('configure')&&!f.calls.includes('execute'));
 }
});

test('calculator syntax refusal retains the node and names its restored default expression for new and existing targets',async()=>{
 for(const kind of ['new','existing'])for(const failure of [null,'journal','graph','receipt','identity']){
  const f=fixture({failJournal:failure==='journal'?'node_phase_refused':undefined}),p=request();p.target.type='transform.calculator';p.mode='expression';
  if(kind==='existing')p.target={kind,type:'transform.calculator',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
  p.inputs=[{source:{document_id:'doc',workflow_id:'workflow',node_id:'source'},output:0,input:0}];
  f.handlers.set(p.target.type,{revision:'1',modes:['expression'],validate:()=>{},configure:async()=>{
   const node={document_id:'doc',workflow_id:'workflow',node_id:'node1'},context={verified:true,...node};
   const closed={verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,node_context:context};
   const validation={status:'observed',root_ref:'wizard',source:'loginom_wizard_error_tooltip',message:'Unknown MID'};
   const receipt={action_key:'ui.act',operation_id:'apply1:n10',status:'AMBIGUOUS',effect_possible:true,cleanup_complete:true,
    error:{code:'WIZARD_CALCULATOR_VALIDATION_FAILED',message:validation.message},output:{prepared_node_context:context,wizard:{stage:'calculator',root_ref:'wizard',calculator_validation:validation}},
    trace:[{event:'wizard_calculator_validation_failed',root_ref:'wizard',message:validation.message}]};
   const before={expressions:[{name:'Expr1',formula:''}]},graph={nodes:['source','node1'],links:['source:node1']};
   const proof={node,before,after:structuredClone(before),first_close:closed,closed,settings_readback_verified:true,
    syntax_failure_verified:true,graph_before:graph,graph_after:structuredClone(graph),validation_receipt:receipt,validation_baseline:{prepared_node_context:context,wizard:{root_ref:'wizard'}}};
   if(failure==='graph')proof.graph_after.links=[];
   if(failure==='receipt')receipt.cleanup_complete=false;
   if(failure==='identity')proof.validation_baseline.prepared_node_context={verified:true,...node,node_id:'foreign'};
   const e=Error('syntax refused');e.receipt=receipt;e.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'calculator_syntax_rejected_draft_restored',proof};throw e;
  }});
  const r=await f.run(p);assert.equal(r.status,failure?'AMBIGUOUS':'FAILED');assert.equal(r.cleanup_complete,!failure);
  assert.equal(r.node.node_id,'node1');assert.ok(!f.calls.includes('execute'));
  if(!failure){assert.match(r.next_step.instruction,/Expr1/);assert.match(r.next_step.instruction,/SAME existing target/);assert.equal(r.pending_phase,null);}
 }
});

test('date configure resumes the original pending phase only after its verifier',async()=>{
 const f=fixture(),p=request();p.target.type='transform.date_time';p.mode='calendar';p.finish='done';p.read.ports=[];
 const original=f.handlers.get('imports.text');let calls=0,verified=0;
 f.handlers.set('transform.date_time',{...original,modes:['calendar'],configure:async()=>{calls++;if(calls===1)throw Error('lost flag');assert.equal(verified,1);return {verified:true,cleanup_complete:true,effect_possible:true};}});
 const first=await f.run(p);assert.equal(first.pending_phase,'configure');const boundary=structuredClone(f.operation.nodeApply.pending);
 f.drivers.verifyPendingConfigure=async state=>{verified++;assert.deepEqual(state.pending,boundary);return true;};
 const result=await f.run(p,{resume:true});assert.equal(result.status,'SUCCEEDED');assert.equal(result.operation_id,p.operation_id);
 assert.equal(f.records.filter(e=>e.phase==='node_phase_prepared'&&e.receipt.phase==='configure').length,1);
 assert.equal(f.records.filter(e=>e.phase==='node_phase_completed'&&e.receipt.phase==='configure').length,1);
});
test('refused date configure proof preserves the original pending boundary',async()=>{
 const f=fixture({failAfter:'configure'}),p=request();p.target.type='transform.date_time';p.mode='calendar';
 f.handlers.set('transform.date_time',{...f.handlers.get('imports.text'),modes:['calendar']});
 await f.run(p);const boundary=structuredClone(f.operation.nodeApply.pending),count=f.calls.length;
 f.drivers.verifyPendingConfigure=async()=>false;
 await assert.rejects(f.run(p,{resume:true}),/Live package/);assert.deepEqual(f.operation.nodeApply.pending,boundary);assert.equal(f.calls.length,count);
});

for(const variablePorts of [false,true])test('verified failed execution settles once without output and refuses unproven failure receipts; variable ports='+variablePorts,async()=>{
 const proof={verified:true,cleanup_complete:true,status:'failed',execution_id:'doc:root:1',node:{document_id:'doc',workflow_id:'workflow',node_id:'node1'},
  root_id:'root',group_id:'1',group_record_id:'record',failure_verified:true,output_refreshed:false,error:{code:'NODE_EXECUTION_FAILED',message:'Input file not found'}};
 for(const mutate of [null,p=>p.failure_verified=false,p=>p.cleanup_complete=false,p=>p.node.node_id='foreign',p=>p.root_id='other',p=>p.error.message='',p=>p.output_refreshed=true]){
  const f=fixture(),p=structuredClone(proof);mutate?.(p);
  f.drivers.finish=async()=>({mode:'execute',verified:true,cleanup_complete:true,execution_id:'doc:root:1',execution_started:true});
  f.drivers.waitExecution=async()=>p;
  const r=request();if(variablePorts)r.read.variable_ports=[0];
  const result=await f.run(r);assert.equal(result.status,mutate?'AMBIGUOUS':'FAILED');assert.ok(!f.calls.includes('read'));
  if(!mutate){assert.equal(result.execution.status,'failed');assert.equal(result.cleanup_complete,true);assert.equal(result.error.message,proof.error.message);
   assert.equal(result.next_step.tool,'dock_node_apply');assert.match(result.next_step.instruction,/NEW operation_id/);
   assert.ok(result.next_step.instruction.includes(JSON.stringify({kind:'existing',type:'imports.text',ref:result.node})));
   const calls=f.calls.length;assert.deepEqual(await f.run(r),result);assert.equal(f.calls.length,calls);}
 }
 for(const failure of ['phase','checkpoint']) {
  const f=fixture();f.drivers.finish=async()=>({mode:'execute',verified:true,cleanup_complete:true,execution_id:'doc:root:1'});f.drivers.waitExecution=async()=>proof;
  const r=request();if(variablePorts)r.read.variable_ports=[0];
  const result=await f.run(r,{record:async e=>{if(failure==='phase'&&e.phase==='node_phase_completed'&&e.receipt.phase==='execute'||failure==='checkpoint'&&e.phase==='node_checkpoint')throw Error('disk unavailable');return structuredClone(e);}});
  assert.equal(result.status,'AMBIGUOUS');assert.equal(f.operation.nodeApply.result,undefined);
 }
});

test('unsupported retained export settings require acknowledged cleanup proof before refusal',async()=>{
 for(const fail of [null,'cleanup_complete','settings_unchanged','verification','journal']){
  const f=fixture({failJournal:fail==='journal'?'node_phase_refused':undefined}),p=request();p.target={kind:'existing',type:'exports.text',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};p.read={ports:[],sample_rows:0,require_exact_numbers:false};
  f.handlers.set('exports.text',{...f.handlers.get('imports.text'),configure:async()=>{const e=Error('Unsupported retained export decimal_separator');e.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'text_export_unsupported_retained'};if(fail&&fail!=='journal')delete e.nodePhaseRefusal[fail];throw e;}});
  const r=await f.run(p);assert.equal(r.status,fail?'AMBIGUOUS':'FAILED');assert.equal(r.cleanup_complete,!fail);assert.equal(r.pending_phase,fail?'configure':null);assert.ok(!f.calls.includes('finish')&&!f.calls.includes('execute')&&!f.calls.includes('read'));
 }
});

test('export destination conflict advice requires acknowledged unchanged-settings cleanup and preserves overwrite authorization',async()=>{
 for(const finish of ['done','execute'])for(const fail of [null,'cleanup_complete','settings_unchanged','verification','journal']){
  const f=fixture({failJournal:fail==='journal'?'node_phase_refused':undefined}),p=request();
  p.target={kind:'existing',type:'exports.text',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
  p.finish=finish;p.read={ports:[],sample_rows:0,require_exact_numbers:false};
  p.parameters={destination:'/test-2/debts.csv',overwrite:'reject'};
  const before=structuredClone(p);
  f.handlers.set('exports.text',{...f.handlers.get('imports.text'),configure:async()=>{
   const e=Error('Export destination exists; reject policy preserved it');
   e.nodePhaseRefusal={phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'text_export_conflict_rejected'};
   if(fail&&fail!=='journal')delete e.nodePhaseRefusal[fail];throw e;
  }});
  const r=await f.run(p);
  assert.equal(r.status,fail?'AMBIGUOUS':'FAILED');assert.equal(r.cleanup_complete,!fail);
  if(!fail){
   assert.equal(r.next_step.tool,'dock_node_apply');
   for(const text of ['NEW operation_id','parameters.destination','parameters.overwrite:"replace"','ONLY if the user authorized','Otherwise retain reject','finish:"done"','Do not restore an older destination'])
    assert.ok(r.next_step.instruction.includes(text),text);
   assert.ok(r.next_step.instruction.includes(JSON.stringify(p.target)));
  }else assert.equal(r.next_step,undefined);
  assert.deepEqual(p,before);
  assert.ok(!f.calls.includes('finish')&&!f.calls.includes('execute')&&!f.calls.includes('read'));
 }
});

for(const finish of ['done','close'])test('incompatible '+finish+' read identifies the rejected field before effects',()=>{
 const p=request();p.finish=finish;
 assert.throws(()=>validateNodeApplyRequest(p,fixture().handlers),/Invalid parameters\.read\.ports:.*finish=execute/);
 p.read.ports=[];assert.doesNotThrow(()=>validateNodeApplyRequest(p,fixture().handlers));
});
test('unsupported full coverage identifies its field before graph changes',()=>{
 const p=request();p.read.coverage='full';
 assert.throws(()=>validateNodeApplyRequest(p,fixture().handlers),/Invalid parameters\.read\.coverage:.*JavaScript UI full-read support/);
 p.read.coverage='sample';assert.doesNotThrow(()=>validateNodeApplyRequest(p,fixture().handlers));
});

test('JavaScript full UI read requires an installed capability and the complete bounded window before effects',()=>{
 const f=fixture(),p=request();p.target.type='programming.javascript';p.mode='script';p.read={ports:[0],sample_rows:100,require_exact_numbers:true,coverage:'full'};
 f.handlers.set(p.target.type,{revision:'javascript-test',modes:['script'],validate(){},configure(){}});
 assert.throws(()=>validateNodeApplyRequest(p,f.handlers),/full-read support/);
 f.handlers.get(p.target.type).fullUiOutput=true;
 assert.doesNotThrow(()=>validateNodeApplyRequest(p,f.handlers));
 p.read.sample_rows=10;
 assert.throws(()=>validateNodeApplyRequest(p,f.handlers),/full-read support/);
 p.read.sample_rows=100;p.read.require_exact_numbers=false;
 assert.throws(()=>validateNodeApplyRequest(p,f.handlers),/full-read support/);
 p.read.require_exact_numbers=true;p.read.ports=[];
 assert.throws(()=>validateNodeApplyRequest(p,f.handlers),/full-read support/);
});

test('tabular handler publishes JavaScript full UI capability only when its implementation opts in',()=>{
 const config={targetOrigin:'http://logi-test-plan.bg.local',targetBuild:'7.4.2'};
 const implementation={type:'programming.javascript',mode:'script',revision:'javascript-test',validate(){},configure(){}};
 assert.equal(createTabularTransformNodeSupport(config,implementation).nodeApplyHandlers.get(implementation.type).fullUiOutput,undefined);
 assert.equal(createTabularTransformNodeSupport(config,{...implementation,fullUiOutput:true}).nodeApplyHandlers.get(implementation.type).fullUiOutput,true);
});

for(const complete of [true,false])test('JavaScript full UI read accepts only complete observed rows '+complete,async()=>{
 const f=fixture(),p=request();p.target.type='programming.javascript';p.mode='script';p.read={ports:[0],sample_rows:100,require_exact_numbers:true,coverage:'full'};
 f.handlers.set(p.target.type,{revision:'javascript-test',modes:['script'],fullUiOutput:true,validate(){},configure:f.handlers.get('imports.text').configure});
 f.drivers.readOutput=async()=>({verified:true,cleanup_complete:true,status:complete?'complete':'partial',
  evidence_ref:'evidence1',execution_id:'execution1',ports:[{port:0,fresh:true,row_count:2,sample_rows:complete?2:1,sample_complete:complete}]});
 const result=await f.run(p);
 assert.equal(result.status,complete?'SUCCEEDED':'AMBIGUOUS');
 if(!complete){assert.equal(result.pending_phase,'read');assert.match(result.error.message,/full JavaScript row coverage/);}
});

test('output sample accepts the expanded 100-row boundary',()=>{const f=fixture(),p=request();p.read.sample_rows=100;assert.doesNotThrow(()=>validateNodeApplyRequest(p,f.handlers));});

for(const exceedsTotal of [false,true])test('read uses remaining total budget, preserving its hard bound '+exceedsTotal,async()=>{
 const f=fixture(),p=request();p.budgets={configure_ms:1000,execute_ms:1000,total_ms:10000};
 const original=f.drivers.readOutput;
 f.drivers.readOutput=async(read,ctx)=>{assert.equal(ctx.deadline,10001);f.setTime(exceedsTotal?10002:2500);return original(read,ctx);};
 const result=await f.run(p);
 assert.equal(result.status,exceedsTotal?'AMBIGUOUS':'SUCCEEDED');
 assert.equal(f.calls.filter(c=>c==='execute').length,1);
 if(exceedsTotal)assert.match(result.error.message,/deadline elapsed/);
});


function javascriptMaterializationFixture() {
 const f=separateFixture(),p=request();
 p.target={kind:'existing',type:'programming.javascript',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
 p.mode='script';p.parameters={source_text:'// code',expected_source_sha256:'a'.repeat(64)};
 f.handlers.set('programming.javascript',{revision:'js-materialization-test',modes:['script'],output_wizard:'separate',
  materialize_output:true,validate:()=>{},configure:async()=>{f.calls.push('configure');return {verified:true,cleanup_complete:true};}});
 f.drivers.finish=async mode=>{f.calls.push('node-'+mode);return {verified:true,cleanup_complete:true,effect_possible:true,mode,
  execution_id:null,execution_started:null,explicit_execute_requested:false,settings_applied:true,
  wizard_commit_verified:true,graph_owner_verified:true,source_readback_verified:true,owned_done_settled:true};};
 f.drivers.materializeOutput=async()=>{f.calls.push('materialize');return {verified:true,cleanup_complete:true,
  effect_possible:true,mode:'execute',execution_id:'materialization1'};};
 f.drivers.waitExecution=async ctx=>{f.calls.push('await-'+ctx.execution.execution_id);return {verified:true,
  cleanup_complete:true,status:'completed',owner_verified:true,execution_id:ctx.execution.execution_id};};
 return {...f,p,run:extra=>f.run(p,extra)};
}

test('JavaScript materialization is an awaited public phase before mapping and a distinct final Execute',async()=>{
 const f=javascriptMaterializationFixture(),result=await f.run();
 assert.equal(result.status,'SUCCEEDED');assert.equal(result.execution.execution_id,'execution1');
 assert.deepEqual(f.calls,['source','target','mapping','open','configure','node-done','materialize',
  'await-materialization1','mapping','graph-execute','await-execution1','read']);
 assert.equal(result.phases.find(p=>p.phase==='materialization_start').status,'verified');
 assert.equal(result.phases.find(p=>p.phase==='materialization_execute').status,'verified');
 assert.equal(f.operation.nodeApply.phases.find(p=>p.phase==='node_finish').value.execution_started,null);
});

for(const proof of [true,false])test('unconnected JS rejects reuse even with empty-input proof '+proof,async()=>{
 const f=javascriptMaterializationFixture();f.p.inputs=[];f.p.parameters.input_state='unconnected';
 f.drivers.mapPorts=async()=>{f.calls.push('mapping');return {verified:true,cleanup_complete:true,
  native_mapping:{input_state:'unconnected',no_incoming_links_verified:proof}};};
 f.drivers.finishGraph=async()=>({verified:true,cleanup_complete:true,mode:'execute',execution_id:'materialization1',
  input_state:'unconnected',execution_reused:true});
 const read=f.drivers.readOutput;
 f.drivers.readOutput=async(options,ctx)=>({...await read(options,ctx),execution_id:ctx.execution.execution_id});
 const result=await f.run();
 assert.equal(result.status,'AMBIGUOUS',JSON.stringify(result));
 assert.equal(f.calls.filter(c=>c==='materialize').length,1);
 assert.ok(!f.calls.includes('graph-execute'));
 assert.equal(f.calls.includes('read'),false);
});

for(const field of ['wizard_commit_verified','graph_owner_verified','source_readback_verified','owned_done_settled'])
 test('JS intermediate Done rejects missing '+field+' before materialization',async()=>{
 const f=javascriptMaterializationFixture(),finish=f.drivers.finish;
 f.drivers.finish=async(...args)=>({...await finish(...args),[field]:false});
 const result=await f.run();assert.equal(result.pending_phase,'node_finish');assert.ok(!f.calls.includes('materialize'));
});

for(const stage of ['start','wait','mapping'])test('lost '+stage+' reply cannot replay materialization or launch final Execute',async()=>{
 const f=javascriptMaterializationFixture();
 if(stage==='start')f.drivers.materializeOutput=async()=>{f.calls.push('materialize');throw Error('lost start reply');};
 if(stage==='wait')f.drivers.waitExecution=async()=>{throw Error('lost wait reply');};
 if(stage==='mapping'){let maps=0;f.drivers.mapPorts=async()=>{f.calls.push('mapping');if(++maps===2)throw Error('lost mapping reply');return {verified:true,cleanup_complete:true};};}
 const result=await f.run();assert.equal(result.status,'AMBIGUOUS');
 assert.equal(result.pending_phase,stage==='start'?'materialization_start':stage==='wait'?'materialization_execute':'output_mapping');
 await assert.rejects(()=>f.run({resume:true}),/unresolved original/);
 assert.equal(f.calls.filter(x=>x==='materialize').length,1);assert.ok(!f.calls.includes('graph-execute'));assert.ok(!f.calls.includes('read'));
});

test('verified cancellation of materialization stops before mapping, final Execute and read',async()=>{
 const f=javascriptMaterializationFixture(),stop=new AbortController();stop.abort(Error('stop requested'));
 f.drivers.waitExecution=async ctx=>({verified:true,cleanup_complete:true,status:'cancelled',stop_verified:true,
  owner_verified:true,execution_id:ctx.execution.execution_id});
 const result=await f.run({stopSignal:stop.signal});assert.equal(result.status,'FAILED');
 assert.equal(result.execution.execution_id,'materialization1');assert.equal(result.execution.status,'cancelled');
 assert.equal(result.checkpoint_kind,'local_node_stopped');assert.equal(result.cleanup_complete,true);
 assert.equal(f.calls.filter(x=>x==='mapping').length,1);assert.ok(!f.calls.includes('graph-execute'));
});

test('unowned materialization terminal and reused final identity cannot produce a fresh read',async()=>{
 for(const changed of ['owner','identity']){
  const f=javascriptMaterializationFixture();
  if(changed==='owner')f.drivers.waitExecution=async ctx=>({verified:true,cleanup_complete:true,status:'completed',
   owner_verified:false,execution_id:ctx.execution.execution_id});
  if(changed==='identity')f.drivers.finishGraph=async()=>({verified:true,cleanup_complete:true,mode:'execute',execution_id:'materialization1'});
  const result=await f.run();assert.equal(result.status,'AMBIGUOUS');assert.ok(!f.calls.includes('read'));
 }
});

test('materialization requires explicit Execute and cannot be enabled for another node type',async()=>{
 const f=javascriptMaterializationFixture();
 const other=separateFixture();other.handlers.get('imports.text').materialize_output=true;
 other.drivers.materializeOutput=f.drivers.materializeOutput;
 await assert.rejects(()=>other.run(),/materialization requires/);assert.deepEqual(other.calls,[]);
});

for(const failure of [null,'owner','operation','mode','settings','digest','close','mutation','execute','verification','journal','foreign_type'])test('owned JavaScript mode mismatch refuses safely '+failure,async()=>{
 const f=fixture({failJournal:failure==='journal'?'node_phase_refused':undefined}),p=request();p.target={kind:'existing',type:'programming.javascript',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};p.mode='script';p.parameters={schema_mode:'declared'};
 f.handlers.set('programming.javascript',{...f.handlers.get('imports.text'),modes:['script']});
 f.drivers.prepareTarget=async()=>{
  const e=Error('JavaScript existing lifecycle preserves observed schema');
  e.nodePhaseRefusal={phase:'target',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'javascript_existing_schema_mode_refused',proof:{
   node:p.target.ref,owner:{...p.target.ref,operation_id:p.operation_id,ui_epoch:1},admission_id:'00000000-0000-4000-8000-000000000000',observed_schema_mode:'code',requested_schema_mode:'declared',
   unconfigured:false,reason:'configured_schema_preserved',
   source_identity:{source_sha256:'a'.repeat(64),source_utf8_bytes:0,source_lf_lines:1},settings:{generation:true,grids:[]},settings_sha256:javascriptSourceSettingsDigest({generation:true,grids:[]}),
   source_read_discard_verified:true,settings_unchanged:true,editor_mutation_started:false,explicit_execute_requested:false}};
  const proof=e.nodePhaseRefusal.proof;
  if(failure==='owner')proof.owner.node_id='foreign';
  if(failure==='operation')proof.owner.operation_id='foreign';
  if(failure==='mode')proof.requested_schema_mode='code';
  if(failure==='settings')proof.settings.generation=false;
  if(failure==='digest')proof.source_identity.source_sha256='invalid';
  if(failure==='close')proof.source_read_discard_verified=false;
  if(failure==='mutation')proof.editor_mutation_started=true;
  if(failure==='execute')proof.explicit_execute_requested=true;
  if(failure==='verification')e.nodePhaseRefusal.verification='other';
  throw e;
 };
 if(failure==='foreign_type'){p.target.type='imports.text';p.mode='delimited';}
 const r=await f.run(p);
 if(failure){assert.equal(r.status,'AMBIGUOUS');assert.equal(r.cleanup_complete,false);assert.equal(r.pending_phase,'target');return;}
 assert.equal(r.status,'FAILED');assert.equal(r.cleanup_complete,true);assert.equal(r.pending_phase,null);
 assert.equal(r.effect_possible,true);assert.equal(r.execution.status,'not_requested');assert.deepEqual(f.calls,['source']);
});


for(const mode of ['done','close'])test('actual generic JS lifecycle '+mode+' omits materialization/output mapping and never calls Execute',async()=>{
 const f=javascriptMaterializationFixture();f.p.finish=mode;f.p.read.ports=[];
 if(mode==='done')f.drivers.finishGraph=async received=>{
  assert.equal(received,'done');f.calls.push('graph-done');
  return {verified:true,cleanup_complete:true,effect_possible:true,mode:received,execution_id:null,execution_started:null,
   explicit_execute_requested:false,settings_applied:true,wizard_commit_verified:true,graph_owner_verified:true,
   source_readback_verified:true,owned_done_settled:true};
 };
 if(mode==='close')f.drivers.finish=async received=>{
  assert.equal(received,'close');f.calls.push('node-close');
  return {verified:true,cleanup_complete:true,effect_possible:true,mode:received,execution_id:null,execution_started:false,
   settings_applied:false,draft_discarded:true};
 };
 const result=await f.run();assert.equal(result.status,'SUCCEEDED');
 assert.deepEqual(f.calls,['source','target','mapping','open','configure',...(mode==='done'?['node-done','graph-done']:['node-close'])]);
 assert.equal(result.configuration.status,mode==='done'?'applied':'discarded');
 assert.deepEqual(result.execution,{status:'not_requested',execution_id:null});assert.equal(result.output.status,'not_refreshed');
 assert.deepEqual(result.output.ports,[]);
 assert.ok(result.phases.every(p=>!['materialization_start','materialization_execute','output_mapping','execute','read'].includes(p.phase)));
});

// Hunt run 05c, 27.12.2026: the calculator ran, 71 rows were read, and only the description of its columns failed. The agent told the
// person that the settings could not be confirmed. Such a step has succeeded; what is missing goes into a warning.
test('a node that ran and was read succeeds with a warning when its settings cannot be described',async()=>{
 const f=fixture(),p=request();let reads=0;
 f.handlers.get('imports.text').configurationReadback=()=>{reads++;throw Error('Sorting readback: derived source coverage');};
 const result=await f.run(p);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));assert.equal(result.error,undefined);
 assert.equal(result.checkpoint_kind,'local_node_checkpoint');assert.equal(result.next_step,undefined);
 assert.deepEqual(result.configuration,{status:'applied'});assert.equal(result.execution.status,'completed');assert.equal(result.output.status,'complete');
 assert.equal(result.warnings.length,1);assert.match(result.warnings[0],/could not be described.*Sorting readback: derived source coverage/);
 assert.deepEqual(f.records.at(-1).result,result);
 const calls=[...f.calls];assert.deepEqual(await f.run(p),result);assert.deepEqual(f.calls,calls);assert.equal(reads,1);
});
for(const [finish,type] of [['done','imports.text'],['execute','programming.javascript']])test('final configuration readback failure checkpoints verified effects without stranding the operation: '+finish+' '+type,async()=>{
 const f=fixture(),p=request();p.finish=finish;if(finish==='done')p.read.ports=[];
 if(type!=='imports.text'){p.target.type=type;f.handlers.set(type,f.handlers.get('imports.text'));}
 let reads=0;
 f.handlers.get('imports.text').configurationReadback=()=>{reads++;throw Error('Sorting readback: derived source coverage');};
 const result=await f.run(p);
 assert.equal(result.status,'FAILED');assert.equal(result.error.code,'NODE_CONFIGURATION_READBACK_FAILED');
 assert.equal(result.error.message,'Sorting readback: derived source coverage');
 assert.equal(result.cleanup_complete,true);assert.equal(result.pending_phase,null);
 assert.deepEqual(result.configuration,{status:'applied'});
 assert.equal(result.execution.status,finish==='execute'?'completed':'not_requested');
 assert.equal(result.output.status,finish==='execute'?'complete':'not_refreshed');
 assert.equal(result.checkpoint_kind,'local_node_failed');
 assert.equal(f.operation.nodeApply.pending,null);assert.deepEqual(f.operation.nodeApply.result,result);
 assert.equal(f.records.at(-1).phase,'node_checkpoint');assert.deepEqual(f.records.at(-1).result,result);
 assert.ok(result.phases.every(p=>p.status==='verified'));
 assert.match(result.next_step.instruction,/Do not resume/);
 const calls=[...f.calls];assert.deepEqual(await f.run(p),result);assert.deepEqual(f.calls,calls);assert.equal(reads,1);
});
test('a proven release of a stopped output read does not depend on the description of the settings',async()=>{
 const f=fixture(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 f.handlers.get('imports.text').configurationReadback=()=>{throw Error('Calculator readback: incomplete mapping');};
 f.drivers.readOutput=async()=>{throw Error('Output read stopped');};
 assert.equal((await f.run()).status,'AMBIGUOUS');
 f.drivers.releasePending=async()=>({verified:true,cleanup_complete:true,node_context:node,cleanup:{wizard_closed:false}});
 const released=await releaseNodeApply({operation:f.operation,handlers:f.handlers,drivers:f.drivers,record:async e=>structuredClone(e)});
 assert.equal(released.checkpoint_kind,'local_node_released');assert.equal(released.cleanup_complete,true);
 assert.deepEqual(released.configuration,{status:'applied'});assert.equal(released.execution.status,'completed');
});
test('failed final readback cannot certify settlement without an exact durable checkpoint ACK',async()=>{
 for(const corrupt of [false,true]){
  const f=fixture({failJournal:corrupt?undefined:'node_checkpoint'});
  f.handlers.get('imports.text').configurationReadback=()=>{throw Error('readback rejected');};
  const result=await f.run(request(),corrupt?{record:async e=>e.phase==='node_checkpoint'?{...e,result:{...e.result,status:'FAILED'}}:e}:{});
  assert.equal(result.status,'AMBIGUOUS');assert.match(result.error.message,/disk unavailable|acknowledgement differs/);
  assert.equal(f.operation.nodeApply.result,undefined);
 }
});

for(const owned of [false,true])test('W1 variable output requires an owned completed process before reading: '+owned,async()=>{
 const f=fixture(),r=request();r.read.variable_ports=[0];
 f.drivers.waitExecution=async()=>{f.calls.push('execute');return {verified:true,cleanup_complete:true,status:'completed',execution_id:'execution1',...(owned?{owner_verified:true,process_id:'1.1',process_record_id:'p'}:{})};};
 f.drivers.readOutput=async()=>{f.calls.push('read');return {verified:true,cleanup_complete:true,status:'complete',execution_id:'execution1',evidence_ref:'e',ports:[{port:0,fresh:true}],variable_ports:[{port:0,kind:'variables',source:'execution',native_source:'VariablesForm',execution_id:'execution1',fresh:true,complete:true,read_id:'new-read',count:0,variables:[],completeness:{count:0,store_count:0,unique_ids:0}}]};};
 const result=await f.run(r);assert.equal(result.status,owned?'SUCCEEDED':'AMBIGUOUS');assert.equal(f.calls.includes('read'),owned);
});
test('a refusal that knows the way puts it into the next step',async()=>{
 const instruction='Repeat the same request with finish:"execute" and a NEW operation_id.';
 const f=fixture();f.drivers.prepareTarget=async()=>{throw Object.assign(Error('The source has not run. '+instruction),
  {nodePhaseRefusal:{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,instruction}});};
 const r=await f.run();assert.equal(r.status,'NOT_APPLIED');
 assert.deepEqual({tool:r.next_step?.tool,instruction:r.next_step?.instruction},{tool:'dock_node_apply',instruction});
});
for(const code of ['BINDING_TYPE_MISMATCH','BINDING_NULL_UNSUPPORTED'])test('binding refusal keeps its public reason '+code,async()=>{
 const f=fixture();f.drivers.prepareTarget=async()=>{throw Object.assign(Error(code+': /groups/0/0/value'),{nodePhaseRefusal:{phase:'target',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true}});};
 const r=await f.run();assert.equal(r.error.code,code);assert.equal(r.status,'NOT_APPLIED');assert.equal(r.effect_possible,false);
});
// LAB-1963: a REST variable-port refusal before any gesture keeps no draft; release the node through the same proof.
// Run 05c: so does every refusal before the act, whatever node or step it belongs to.
for(let fault of [null,'other-node','transport','receipt','effect','phase','journal'])test('REST no-effect variable mapping refusal is released through guarded release: '+fault,async()=>{
 const f=fixture({failJournal:fault==='journal'?'node_operation_released':undefined}),p=request();p.target.type=fault==='other-node'?'imports.text':'integration.rest_request';p.mode='request';f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['request']});
 f.drivers.mapPorts=async()=>{f.operation.lastReceipt={id:'apply1:n8',operation_id:'apply1:n8',action_key:'node.variables.variable_mapping.internal'};
  if(fault==='transport')f.operation.transportUncertain=true;
  const effect=fault==='effect';
  throw Object.assign(Error('Port opening blocked'),{receipt:{operation_id:fault==='receipt'?'other':'apply1:n8',action_key:'node.variables.variable_mapping.internal',phase:fault==='phase'?'variable_mapping_read':'variable_mapping',status:effect?'AMBIGUOUS':'NOT_APPLIED',effect_possible:effect,cleanup_complete:!effect,output:{status:effect?'AMBIGUOUS':'NOT_APPLIED',verified:false,effect_possible:effect,cleanup_complete:!effect,error:'page.evaluate: Error: Port opening blocked'},error:{code:'CROSSTABLE_VARIABLE_STEP_UNCONFIRMED',message:'page.evaluate: Error: Port opening blocked'}}});};
 f.drivers.releasePending=async()=>{f.calls.push('release-rest-variable-refusal');return {verified:true,cleanup_complete:true,node_context:{document_id:'doc',workflow_id:'workflow',node_id:'node1'},cleanup:{wizard_closed:false}};};
 const general=['other-node','phase'].includes(fault);if(general)fault=null;
 const r=await f.run(p);assert.equal(r.status,fault?'AMBIGUOUS':'FAILED',JSON.stringify(r.error));assert.equal(r.cleanup_complete,!fault);assert.equal(r.pending_phase,fault?'input_mapping':null);assert.equal(r.error.code,'NODE_APPLY_STOPPED');
 assert.equal(f.calls.includes('release-rest-variable-refusal'),!fault||fault==='journal');assert.ok(!f.calls.includes('configure')&&!f.calls.includes('execute'));
});
// Run p3a: «Выполнить» of an existing node had no free point, nothing was pressed, and the step called its outcome unknown.
const covered=(verb,receipt={})=>Object.assign(Error('Node procedure step did not confirm completion; inspect before retry: no free point'),{verb,
 receipt:{operation_id:'apply1:n8',action_key:'ui.act',phase:'preconditions',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:{code:'UI_REFERENCE_OBSCURED',message:'no free point'},...receipt}});
const stopping=(phase,error,{unproved=false,unchanged=false}={})=>{
 const f=fixture(),p=request(),released={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 if(unchanged){Object.assign(p,{target:{kind:'existing',type:'imports.text',ref:released},parameters:{settings:{}},inputs:[],mappings:[]});
  f.drivers.prepareTarget=async()=>({verified:true,cleanup_complete:true,effect_possible:false,node:released});}
 const stop=async()=>{throw error;};
 if(phase==='configure')f.handlers.get('imports.text').configure=stop;else f.drivers[{input_mapping:'mapPorts',open:'openWizard',finish:'finish'}[phase]]=stop;
 f.drivers.finishGraph=stop;
 f.drivers.releasePending=async()=>{if(unproved)throw Error('the node is not quiet');return {verified:true,cleanup_complete:true,node_context:released,cleanup:{wizard_closed:phase!=='finish'}};};
 return f.run(p);
};
for(const phase of ['input_mapping','open','configure','finish'])test('a step whose control never came free ends with its reason and leaves nothing to release: '+phase,async()=>{
 const r=await stopping(phase,covered(phase==='finish'?'execute_graph_node':'click'));
 assert.deepEqual([r.status,r.cleanup_complete,r.pending_phase],['FAILED',true,null],JSON.stringify(r.error));
 assert.equal(r.node.node_id,'node1');assert.match(r.error.message,/no free point/);assert.equal(r.execution.status,'not_requested');
});
test('an unchanged node whose Execute was never pressed is not applied',async()=>{
 const r=await stopping('finish',covered('execute_graph_node'),{unchanged:true});
 assert.deepEqual([r.status,r.effect_possible,r.cleanup_complete,r.execution.status],['NOT_APPLIED',false,true,'not_requested'],JSON.stringify(r.error));
});
test('a covered control after the launch leaves the execution unknown',async()=>{
 const r=await stopping('finish',covered('click'),{unchanged:true});
 assert.deepEqual([r.status,r.effect_possible,r.execution.status],['FAILED',true,'unknown'],JSON.stringify(r.error));
});
for(const [name,receipt,options] of [['an applied gesture',{trace:[{event:'ui_gesture_applied'}]}],['an unknown act',{status:'AMBIGUOUS',effect_possible:true}],
 ['an unfinished cleanup',{cleanup_complete:false}],['a node that is not proved quiet',{},{unproved:true}]])
test('a stopped step keeps its phase for the inspection: '+name,async()=>{
 const r=await stopping('finish',covered('execute_graph_node',receipt),options);
 assert.deepEqual([r.status,r.cleanup_complete,r.pending_phase],['AMBIGUOUS',false,'finish'],JSON.stringify(r.error));
});
// Run 05c: every gesture before the refused one only selected a node, yet the step called its outcome unknown and had to be released by hand.
const graph05c={complete:true,interaction_ready:true,document_id:'doc',workflow_ref:{workflow_id:'workflow'},links:[],foreign_links:[],
 nodes:[{ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'},type:'imports.text',label:'Чеки',position:{x:8,y:8},inputs:[],outputs:[0],locked:false,dom_epoch:3}]};
const looking=async(phase,{verb='click',kind='existing',type='imports.text',keys=['ui.act','node.viewport.reveal.internal','node.variables.user_runtime_read.internal'],changed=false,graph=graph05c,receipts=[],closed=false}={})=>{
 const f=fixture(),p=request(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 if(kind==='existing')Object.assign(p,{target:{kind,type,ref:node},inputs:[]});
 f.drivers.prepareTarget=async()=>({verified:true,cleanup_complete:true,effect_possible:kind==='new',node});
 Object.assign(f.operation,{stepKeys:new Set(keys),nodeChangePossible:changed,targetPhase:{pending:null,receipts,final_graph:graph05c}});
 const stop=async()=>{throw covered(verb,{error:{code:'UI_REFERENCE_STALE',message:'Observed control is detached'}});};
 if(phase==='configure')f.handlers.get('imports.text').configure=stop;else f.drivers[{input_mapping:'mapPorts',open:'openWizard',finish:'finish'}[phase]]=stop;
 f.drivers.releasePending=async()=>({verified:true,cleanup_complete:true,node_context:node,graph:releaseGraph(graph),effect_possible:closed,cleanup:{wizard_closed:closed}});
 return f.run(p);
};
for(const phase of ['input_mapping','open'])test('a gesture refused before anything changed ends as not applied: '+phase,async()=>{
 const r=await looking(phase);
 assert.deepEqual([r.status,r.effect_possible,r.cleanup_complete,r.pending_phase,r.configuration.status],['NOT_APPLIED',false,true,null,'not_requested'],JSON.stringify(r.error));
 assert.match(r.error.message,/refused before it acted: Observed control is detached\. The scheme is unchanged\. Nothing was created or changed, so no inspection or release is needed\. Repeat this request with a NEW operation_id\./);
 assert.equal(r.next_step.tool,'dock_node_apply');assert.match(r.next_step.instruction,/Repeat this request/);assert.equal(r.error.cause.code,'UI_REFERENCE_STALE');
});
for(const [name,options] of [['a node was created',{kind:'new',receipts:[{kind:'create',verified:true}]}],['a wizard was opened',{changed:true}],['a step of another kind ran',{keys:['ui.act','node.rest.configure.internal']}],
 ['the release closed a wizard',{closed:true}],['the scheme differs',{graph:{...graph05c,links:[{source:'a',output:0,target:'b',input:0}]}}]])
test('a refused gesture names what stands when '+name,async()=>{
 const r=await looking('open',options);
 assert.deepEqual([r.status,r.effect_possible,r.cleanup_complete,r.pending_phase],['FAILED',true,true,null],JSON.stringify(r.error));
 assert.equal(r.node.node_id,'node1');assert.match(r.error.message,/refused before it acted: Observed control is detached/);
});
test('a run that never came to its launch says so',async()=>{
 const renamed=await looking('finish',{receipts:[{kind:'rename',verified:true}]});
 assert.deepEqual([renamed.status,renamed.execution.status],['FAILED','not_requested'],JSON.stringify(renamed.error));
 const later=await looking('finish',{receipts:[{kind:'rename',verified:true}],changed:true});
 assert.deepEqual([later.status,later.execution.status],['FAILED','unknown']);
});
test('a new node stays named when a later gesture on the scheme was refused',async()=>{
 const f=fixture(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 for(const settled of [true,false]){
  const g=fixture();g.drivers.prepareTarget=async()=>{throw Object.assign(Error('Graph gesture refused before effect: the ports do not fit'),settled?{refusedStep:true}:{});};
  const r=await g.run(request(),{releaseStoppedTarget:async()=>({verified:true,cleanup_complete:true,target_state:'found',node,warnings:['no link']})});
  assert.deepEqual([r.status,r.cleanup_complete,r.pending_phase],settled?['FAILED',true,null]:['AMBIGUOUS',false,'target'],JSON.stringify(r.error));
  if(settled){assert.equal(r.node.node_id,'node1');assert.match(r.error.message,/ports do not fit/);assert.deepEqual(r.warnings,['no link']);assert.match(r.next_step.instruction,/node1/);}
 }
});
// Run 08b: a new node may stand past the requested place, and the reply says so.
test('a warning of the target phase reaches the reply',async()=>{
 const f=fixture(),prepare=f.drivers.prepareTarget;
 f.drivers.prepareTarget=async(...args)=>{const v=await prepare(...args);return {...v,target:{...v.target,warnings:['The new node stands elsewhere.']}};};
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));assert.ok(r.warnings.includes('The new node stands elsewhere.'),JSON.stringify(r.warnings));
});
// Finding 96: an excluded column left the output list because it has no source any more. Filter reports each of its two outputs.
test('the answer says that a replaced input took every field of its new source',async()=>{
 const f=fixture();
 f.drivers.mapPorts=async mappings=>{f.calls.push('mapPorts:'+mappings.length);return {verified:true,cleanup_complete:true,effect_possible:true,synchronized_inputs:[{port:1,added:['Note','TaxNo']}]};};
 const result=await f.run();
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.error));
 const told=result.warnings.filter(w=>/^Input 1 of this node now has every field of its new source: /.test(w));
 assert.equal(told.length,1,JSON.stringify(result.warnings));assert.match(told[0],/previous set of columns was not kept.*New there: «Note», «TaxNo»\./);
});
for(const [name,value,said] of [['one output',{changes:[{gone_columns:['Old']},{verified:true}]},/without a source: «Old»\./],
 ['two outputs',{ports:[{port:0,changes:[{gone_columns:['Old','Older']}]},{port:1,changes:[{gone_columns:['Old']}]}]},/without a source: «Old», «Older»\./],
 ['the page inside the wizard',{inline_mapping:{gone_columns:['Old']}},/without a source: «Old»\./],
 ['nothing gone',{inline_mapping:{gone_columns:[]},changes:[{verified:true}],ports:[{port:0,changes:[]}]},null]])
test('the reply names an excluded column that lost its source: '+name,async()=>{
 const f=fixture(),map=f.drivers.mapPorts;f.drivers.mapPorts=async(...args)=>({...await map(...args),...value});
 const r=await f.run();assert.equal(r.status,'SUCCEEDED',JSON.stringify(r.error));
 if(said)assert.match(r.warnings.join(' '),said);else assert.deepEqual(r.warnings,[]);
});
// Run 12f: the new column was on no output, and the replies did not say so.
test('the reply names a source field without a column and gives the mapping that adds it',()=>{
 const f={name:'New',label:'Новое',type:'real'},saved=n=>Array.from({length:n},(_,i)=>({name:'Own'+i,source_name:'F'+i})),configured=name=>({source:{kind:'configured_field',name}});
 const input=n=>({port:1,autosync:false,fields:saved(n),sources_without_column:[f]}),ready=t=>JSON.parse(t.slice(t.indexOf('mappings:')+9,t.lastIndexOf('. The other columns')));
 const notices=columnlessNotices({input_mappings:[{port:0,autosync:true,fields:[]},input(2)],output_mapping:{port:0,autosync:false,fields:[],sources_without_column:[f,...Array(9).fill({name:'X',label:'x',type:'real'})]}});
 assert.equal(notices.length,2);assert.match(notices[0],/^Input 1 has no column for New \(«Новое»\): /);assert.match(notices[1],/^Output 0 has no column for New .* and 2 more source fields: /);
 assert.deepEqual(notices.map(ready),[[{direction:'input',port:1,fields:['F0','F1','New'].map(configured)}],[{direction:'output',port:0,changes:[{...configured('New'),excluded:false}]}]]);
 assert.match(columnlessNotices({input_mapping:input(21)})[0],/with an input mapping whose fields list every field/);
 assert.deepEqual(columnlessNotices({output_mapping:{port:0,fields:[]}}),[]);assert.deepEqual(columnlessNotices(undefined),[]);
});
// Run 03c: a read of variables that was refused before its first gesture opened nothing, so only its reason is left.
for(const [name,receipt] of [['refused before the first gesture',{}],['opened its preview',{status:'AMBIGUOUS',effect_possible:true,cleanup_complete:false}],['another step',{action_key:'node.variables.user_values.internal'}]])
test('a read of variables that '+name,async()=>{
 const f=fixture(),r=request();r.read.variable_ports=[0];
 f.drivers.waitExecution=async()=>({verified:true,cleanup_complete:true,status:'completed',execution_id:'execution1',owner_verified:true,process_id:'1.1',process_record_id:'p'});
 f.drivers.readOutput=async()=>{f.operation.cleanupConfirmed=receipt.cleanup_complete??true;throw Object.assign(Error('Node procedure step did not confirm completion; inspect before retry: port gone'),{name:'NodeProcedureStepError',
  receipt:{operation_id:'apply1:n8',action_key:'node.variables.variable_output.internal',phase:'variable_output',status:'NOT_APPLIED',effect_possible:false,cleanup_complete:true,error:{code:'X',message:'port gone'},...receipt}});};
 f.drivers.releasePending=async()=>({verified:true,cleanup_complete:true,node_context:{document_id:'doc',workflow_id:'workflow',node_id:'node1'},cleanup:{wizard_closed:false}});
 const out=await f.run(r),settled=name!=='opened its preview';
 assert.deepEqual([out.status,out.cleanup_complete,out.pending_phase],settled?['FAILED',true,null]:['AMBIGUOUS',false,'read'],JSON.stringify(out.error));
 assert.match(out.error.message,/port gone/);assert.equal(out.execution.status,'completed');
 if(settled)assert.match(out.error.message,name==='another step'?/refused before it acted/:/variables were not read/);
});
for(const field of ['created','configured','executed','unconnected_verified'])test('add_only needs verified '+field+' in the target receipt',async()=>{
 const f=fixture(),prepare=f.drivers.prepareTarget;
 const args={...request(),mode:'add_only',finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false}};
 const target={created:true,configured:false,executed:false,unconnected_verified:true};
 delete target[field];
 f.drivers.prepareTarget=async(...parameters)=>({...await prepare(...parameters),target,effect_possible:true});
 const result=await f.run(args);
 assert.equal(result.status,'AMBIGUOUS');
 assert.match(result.error.message,/Creation without configuration was not verified/);
 assert.ok(!f.records.some(e=>e.phase==='node_checkpoint'));
 assert.ok(!f.calls.includes('open'));
});

// LAB-2024: a caption Done did not preserve keeps its own public code. Done has
// already committed, so the node_finish effect is possible and unresolved.
test('node_finish caption refusal is public NODE_LABEL_NOT_PRESERVED, never NODE_APPLY_STOPPED',async()=>{
 const f=fixture();f.handlers.get('imports.text').output_wizard='separate';
 const message='NODE_LABEL_NOT_PRESERVED: Done left caption "Revenue по Region" instead of target.label';
 f.drivers.finish=async mode=>{f.calls.push('finish:'+mode);throw Error(message);};f.drivers.finishGraph=async()=>{throw Error('unexpected graph finish');};
 const result=await f.run();
 assert.equal(result.error.code,'NODE_LABEL_NOT_PRESERVED');assert.equal(result.error.message,message);
 assert.equal(result.status,'AMBIGUOUS');assert.equal(result.effect_possible,true);assert.equal(result.pending_phase,'node_finish');
 assert.deepEqual(f.calls.filter(c=>c.startsWith('finish')),['finish:done']);assert.ok(!f.calls.includes('execute')&&!f.calls.includes('read'));
 const {nodeApplyResultSchema}=await import('../lib/node-result-schema.mjs');
 const {AjvJsonSchemaValidator}=await import('@modelcontextprotocol/sdk/validation/ajv');
 const validation=new AjvJsonSchemaValidator().getValidator(nodeApplyResultSchema)(result);assert.equal(validation.valid,true,validation.errorMessage);
});

// Owner decision node-rename-graph: the target phase renames an existing node on the graph. A caption-only
// request must not reopen its wizard, whose input re-validation needs data an unexecuted copy may lack.
const captionOnly=()=>{
 const f=fixture(),node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 f.handlers.set('transform.group_data',{...f.handlers.get('imports.text'),modes:['aggregate']});
 const p={...request(),target:{kind:'existing',type:'transform.group_data',label:'Выручка по городам',ref:node},mode:'aggregate',
  parameters:{},finish:'done',read:{ports:[],sample_rows:0,require_exact_numbers:false}};
 return {f,p,node};
};
test('caption-only change of an existing node completes after the graph rename without its wizard',async()=>{
 const {f,p,node}=captionOnly(),result=await f.run(p);
 assert.equal(result.status,'SUCCEEDED');
 assert.deepEqual(f.calls,['source','target']);
 assert.equal(result.configuration.status,'not_requested');
 assert.deepEqual(result.node,node);
 assert.ok(f.records.some(e=>e.phase==='node_checkpoint'));
});
test('a configuration change of an existing node still applies its wizard',async()=>{
 const {f,p}=captionOnly();p.parameters={measures:[]};
 const result=await f.run(p);
 assert.equal(result.status,'SUCCEEDED');
 assert.ok(['mapping','open','configure','finish'].every(call=>f.calls.includes(call)));
});

// A10: the new target was created, then its input link was refused before effect.
// The stopped operation names the created node instead of node:null.
test('a stop after the new target was created reports that node, not null',async()=>{
 const f=fixture();
 f.drivers.prepareTarget=async()=>{
  f.operation.targetPhase={targetId:'created-node',effect_possible:true,receipts:[]};
  throw Error('Graph gesture refused before effect: Unsafe Loginom selector parameter');
 };
 const r=await f.run();
 assert.equal(r.status,'AMBIGUOUS');
 assert.deepEqual(r.node,{document_id:'doc',workflow_id:'workflow',node_id:'created-node'});
 const existing=fixture(),p=request();p.target={kind:'existing',type:'imports.text',ref:{document_id:'doc',workflow_id:'workflow',node_id:'node1'}};
 existing.drivers.prepareTarget=async()=>{existing.operation.targetPhase={targetId:'node1',effect_possible:false,receipts:[]};throw Error('lost reply');};
 assert.equal((await existing.run(p)).node,null);
});

// D18 live A13 №2 (ses_d84f64095ffe5aMudPl3HzulOU): after «Порт "Входной источник данных" не настроен» the released
// next_step said inputs:[] with complete settings, which grouping refuses (call 53); with an explicit input the repeat
// then ran the failing Execute again. The retyped saved field now ends as a verified input refusal with a working route.
const groupingNode={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
const groupingRequest=()=>{const p=request();
 p.target={kind:'existing',type:'transform.group_data',ref:groupingNode};p.mode='aggregate';
 p.inputs=[{source:{...groupingNode,node_id:'condition'},output:0,input:0}];
 p.parameters={group_by:[{kind:'input_field',name:'region_code'}],measures:[{field:{kind:'input_field',name:'revenue'},function:'sum',name:'revenue_total',label:'revenue_total'}]};
 p.read={ports:[0],sample_rows:100,require_exact_numbers:true};return p;};
test('D18 a retyped saved grouping input field ends FAILED with a replace-node next_step, without configure or execute',async()=>{
 const f=fixture(),p=groupingRequest();
 f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['aggregate']});
 const retyped=[{name:'region_code',type:'string',source_type:'integer',bound_as:'COL10'}];
 f.drivers.mapPorts=async()=>{throw Object.assign(Error('Saved input field region_code (string) lost its source'),{nodePhaseRefusal:{phase:'input_mapping',status:'FAILED',
  effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'tabular_input_retyped_refused',proof:{retyped}}});};
 const r=await f.run(p);
 assert.equal(r.status,'FAILED');assert.equal(r.cleanup_complete,true);assert.equal(r.pending_phase,null);
 assert.ok(!f.calls.includes('configure')&&!f.calls.includes('execute'));
 assert.equal(r.next_step.tool,'dock_node_apply');
 assert.match(r.next_step.instruction,/region_code \(string -> integer\)/);
 assert.match(r.next_step.instruction,/first create a NEW transform\.group_data.*same upstream output.*then dock_node_delete the old node \{"document_id":"doc","workflow_id":"workflow","node_id":"node1"\}/);
 assert.doesNotMatch(r.next_step.instruction,/Do not recreate/);
});
// D47 live B05 №6: the D18 route offered to keep the upstream type; the agent restored it and Loginom kept the twin, so
// the restored run timed out. The retyped route now leads only to replacement, and the duplicate state ends FAILED with it.
test('D47 the retyped route no longer offers restoring the type, and the duplicate input ends FAILED with the replace route',async()=>{
 const f=fixture(),p=groupingRequest();
 f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['aggregate']});
 f.drivers.mapPorts=async()=>{throw Object.assign(Error('retyped'),{nodePhaseRefusal:{phase:'input_mapping',status:'FAILED',
  effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'tabular_input_retyped_refused',proof:{retyped:[{name:'region_code',type:'string',source_type:'integer',bound_as:'COL10'}]}}});};
 const r=await f.run(p);
 assert.doesNotMatch(r.next_step.instruction,/keep the upstream type/);
 assert.match(r.next_step.instruction,/restoring the upstream type does not either/);
 assert.match(r.next_step.instruction,/the node then runs again, but only as it was saved/);
 const g=fixture(),q=groupingRequest();q.parameters={};q.inputs=[];
 g.handlers.set(q.target.type,{...g.handlers.get('imports.text'),modes:['aggregate']});
 const duplicates=[{name:'consumption',type:'integer',twin:'COL6',source:'consumption'}];
 g.drivers.mapPorts=async()=>{throw Object.assign(Error('duplicate'),{nodePhaseRefusal:{phase:'input_mapping',status:'FAILED',
  effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'tabular_input_duplicate_source_refused',proof:{duplicates}}});};
 const d=await g.run(q);
 assert.equal(d.status,'FAILED');assert.equal(d.cleanup_complete,true);assert.equal(d.pending_phase,null);
 assert.match(d.next_step.instruction,/consumption and its added twin COL6 \(both bound to upstream consumption\)/);
 assert.match(d.next_step.instruction,/first create a NEW transform\.group_data.*then dock_node_delete the old node \{"document_id":"doc","workflow_id":"workflow","node_id":"node1"\}/);
 const n=fixture(),nr=groupingRequest();nr.target={kind:'new',type:'transform.group_data',position:{x:96,y:80}};
 n.handlers.set(nr.target.type,{...n.handlers.get('imports.text'),modes:['aggregate']});
 n.drivers.mapPorts=g.drivers.mapPorts;assert.equal((await n.run(nr)).status,'AMBIGUOUS');
});
test('D18 the retyped refusal is not accepted for a new node',async()=>{
 const f=fixture(),p=groupingRequest();p.target={kind:'new',type:'transform.group_data',position:{x:96,y:80}};
 f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['aggregate']});
 f.drivers.mapPorts=async()=>{throw Object.assign(Error('retyped'),{nodePhaseRefusal:{phase:'input_mapping',status:'FAILED',
  effect_possible:true,cleanup_complete:true,settings_unchanged:true,verification:'tabular_input_retyped_refused',proof:{retyped:[{name:'a',type:'string',source_type:'integer',bound_as:null}]}}});};
 const r=await f.run(p);assert.equal(r.status,'AMBIGUOUS');assert.equal(r.pending_phase,'input_mapping');
});
// D46 live B20 №2/№3 call 62: the materialization run of a reopened Grouping failed in Loginom on an inactive Condition
// branch after its input draft was discarded. The verified refusal ends FAILED with the inactive-branch route, not AMBIGUOUS.
test('D46 a failed input materialization of an existing node ends FAILED with the inactive-branch route',async()=>{
 const refusal=closed=>({nodePhaseRefusal:{phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
  verification:'tabular_input_materialization_failed',proof:{verified:true,settings_unchanged:true,cleanup_complete:true,
   closed,execution:{execution_id:'doc:root:7',error:{code:'NODE_EXECUTION_FAILED',message:'ветка неактивна'}}}}});
 const discarded={verified:true,cleanup_complete:true,mode:'close',settings_applied:false,draft_discarded:true,execution_started:false};
 const f=fixture(),p=groupingRequest();p.parameters={};p.read={ports:[],sample_rows:0,require_exact_numbers:false};p.finish='done';
 f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['aggregate']});
 f.drivers.mapPorts=async()=>{throw Object.assign(Error('Input materialization: Loginom could not run the saved configuration'),refusal(discarded));};
 const r=await f.run(p);
 assert.equal(r.status,'FAILED');assert.equal(r.cleanup_complete,true);assert.equal(r.pending_phase,null);
 assert.ok(!f.calls.includes('configure')&&!f.calls.includes('execute'));
 assert.equal(r.next_step.tool,'dock_node_apply');
 assert.match(r.next_step.instruction,/before reading its input \(ветка неактивна\)/);
 assert.match(r.next_step.instruction,/set the variable value that activates this branch, execute the Condition, then repeat this request with a NEW operation_id on the SAME target \{"document_id":"doc","workflow_id":"workflow","node_id":"node1"\}/);
 for(const [kind,closed] of [['new',discarded],['existing',{...discarded,draft_discarded:false}]]){
  const g=fixture(),q=groupingRequest();q.parameters={};q.read={ports:[],sample_rows:0,require_exact_numbers:false};q.finish='done';
  if(kind==='new'){q.target={kind:'new',type:'transform.group_data',position:{x:96,y:80}};q.parameters={group_by:[{kind:'input_field',name:'region_code'}],measures:[]};}
  g.handlers.set(q.target.type,{...g.handlers.get('imports.text'),modes:['aggregate']});
  g.drivers.mapPorts=async()=>{throw Object.assign(Error('Input materialization'),refusal(closed));};
  assert.equal((await g.run(q)).status,'AMBIGUOUS');
 }
});
// Hunt finding 110: the field that the old settings used is gone. The refusal names it, and the route is the same node with new settings.
test('a Grouping whose field is gone from the input ends FAILED with its own words and the route to the same node',async()=>{
 const f=fixture(),p=groupingRequest(),message='This Grouping was not changed: its input no longer has «Balance»';p.parameters={};
 f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['aggregate']});
 f.drivers.mapPorts=async()=>{throw Object.assign(Error(message),{nodePhaseRefusal:{phase:'input_mapping',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,
  verification:'tabular_input_materialization_failed',proof:{verified:true,settings_unchanged:true,cleanup_complete:true,gone:['Balance'],closed:{verified:true,cleanup_complete:true,settings_applied:false,draft_discarded:true}}}});};
 const r=await f.run(p);assert.deepEqual([r.status,r.cleanup_complete,r.pending_phase],['FAILED',true,null]);assert.equal(r.error.message,message);
 assert.match(r.next_step.instruction,/Correct the indicated settings/);assert.doesNotMatch(r.next_step.instruction,/before reading its input/);
});
test('D18 a released grouping execution failure names the explicit input that complete settings require',async()=>{
 const f=fixture(),p=groupingRequest(),message='Loginom сообщил после запуска: Порт "Входной источник данных" не настроен';
 p.inputs=[];p.parameters={};p.target.label='Итоги по регионам';
 f.handlers.set(p.target.type,{...f.handlers.get('imports.text'),modes:['aggregate']});
 f.drivers.finish=async()=>{throw Object.assign(Error(message),{nodeExecutionFailure:{code:'NODE_EXECUTION_FAILED',message,native:{source:'loginom_post_launch_error_toast',message:'Порт "Входной источник данных" не настроен'}}});};
 f.drivers.releasePending=async()=>({verified:true,cleanup_complete:true,node_context:groupingNode,cleanup:{wizard_closed:false}});
 const r=await f.run(p);assert.equal(r.status,'FAILED');assert.equal(r.error.code,'NODE_EXECUTION_FAILED');
 assert.doesNotMatch(r.next_step.instruction,/inputs:\[\] \(existing links stay\), supplying the complete intended settings/);
 assert.doesNotMatch(r.next_step.instruction,/parameters:\{\} with inputs:\[\]/);
 assert.match(r.next_step.instruction,/and complete group_by and measures with one explicit input zero naming the observed source\/output/);
 // Loginom's words name the port, not the reason.
 assert.match(r.warnings.join(' '),/no longer in its input/);
 // Proven live: with the previous type above the node runs again as it was saved; settings sent first are refused.
 assert.match(r.warnings.join(' '),/changed at a node above, set the previous type there first: this node then runs again as it was saved.*Otherwise compare the settings/);
});

// D24 live P08 №1 (Beta 2, ses_d846f24f1ffeu6HIUxACCPEmxW): header_rows 4 named the Excel columns differently from the
// requested source_name values; the step ended AMBIGUOUS and recover refused («no confirmed cleanup»). A discarded draft
// with the observed native names is a verified refusal with a correcting next_step on the same node.
test('D24 Excel source-name mismatch with a discarded draft is FAILED with a same-node source_name correction',async()=>{
 const node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 for(const fault of [null,'owner','draft']){
  const f=fixture(),p=request();
  p.target={kind:'new',type:'imports.excel',position:{x:96,y:80}};p.mode='xlsx';
  f.handlers.set('imports.excel',{...f.handlers.get('imports.text'),modes:['xlsx']});
  const closed={verified:true,cleanup_complete:true,mode:'close',draft_discarded:fault!=='draft',settings_applied:false,execution_started:false,
   node_context:{...node,node_id:fault==='owner'?'other':'node1',verified:true,surface:'graph',locked:false}};
  f.handlers.get('imports.excel').configure=async()=>{throw Object.assign(Error('Excel import: Excel import: source column names differ; use exact source_name headers. Observed source columns in order: ["Остатки на 01.12.2026_item_code"]'),
   {nodePhaseRefusal:{phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,execution_started:false,
    verification:'excel_import_source_names_refused',proof:{closed}}});};
  const r=await f.run(p);
  if(fault){assert.equal(r.status,'AMBIGUOUS',fault);continue;}
  assert.equal(r.status,'FAILED');assert.equal(r.cleanup_complete,true);assert.equal(r.pending_phase,null);
  assert.match(r.error.message,/Observed source columns in order: \["Остатки на 01\.12\.2026_item_code"\]/);
  assert.match(r.next_step.instruction,/SAME node.*"kind":"existing","type":"imports\.excel","ref":\{"document_id":"doc","workflow_id":"workflow","node_id":"node1"\}.*source_name equal to each observed name/);
  assert.ok(!f.calls.includes('execute'));
 }
});

// D31 live B20 №2 (Beta 1, ses_d83c77bbbffeGU2li8ps57X1z5, calls 32 and 36): the Condition step stopped, closed its own
// wizard unsaved and saw the same node back on its graph, yet the apply stayed AMBIGUOUS. Opening a node that was
// already inactive deactivated nothing: NOT_APPLIED; opening an active one deactivated it: FAILED. Without the graph
// proof of the same unlocked node it stays AMBIGUOUS.
test('D31 a Condition stop with its own discarded draft is NOT_APPLIED, or FAILED when opening deactivated the node',async()=>{
 const node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 for(const [variant,expected] of [['inactive','NOT_APPLIED'],['active','FAILED'],['wizard','AMBIGUOUS'],['other','AMBIGUOUS'],['locked','AMBIGUOUS']]){
  const f=fixture(),p=request();
  p.target={kind:'existing',type:'control.condition',ref:node};p.mode='variable_branch';p.parameters={};
  f.handlers.set('control.condition',{...f.handlers.get('imports.text'),modes:['variable_branch']});
  f.drivers.openWizard=async()=>({verified:true,cleanup_complete:true,effect_possible:true,node_was_inactive:variant!=='active',deactivation_required:variant==='active'});
  const closed={verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,execution_started:false,
   node_context:{...node,node_id:variant==='other'?'node2':'node1',verified:true,surface:variant==='wizard'?'wizard':'graph',locked:variant==='locked'}};
  f.handlers.get('control.condition').configure=async()=>{throw Object.assign(Error('Node procedure step did not confirm completion; inspect before retry: [branches] locator.click: Timeout 15000ms exceeded.'),
   {nodePhaseRefusal:{phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,execution_started:false,
    verification:'condition_draft_discarded',proof:{closed}}});};
  const r=await f.run(p);
  assert.equal(r.status,expected,variant);
  if(expected==='AMBIGUOUS')continue;
  assert.equal(r.cleanup_complete,true,variant);assert.equal(r.pending_phase,null,variant);assert.ok(!f.calls.includes('execute'),variant);
  if(expected==='FAILED')assert.match(r.next_step.instruction,/cleanup is verified.*"kind":"existing","type":"control\.condition"/);
 }
});

// D54 live A13 №6 (Beta 2, ses_d7f20a015ffe34w6fJ5JQGCrmW): the new Condition's branch page was not ready, the step
// discarded its draft, and the agent was told to correct settings it had right. A readiness refusal asks for the same
// request again: a new node without ports is removed first (ports does not accept an existing node), an existing one is repeated.
test('D54 a Condition wizard readiness refusal asks for the same request with a NEW operation_id, not for corrections',async()=>{
 const node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 for(const [kind,notReady] of [['new',true],['existing',true],['new',false]]){
  const f=fixture(),p=request();
  p.target=kind==='new'?{kind:'new',type:'control.condition'}:{kind:'existing',type:'control.condition',ref:node};
  p.mode=kind==='new'?'ports':'variable_branch';p.finish='done';p.read={ports:[],sample_rows:0,require_exact_numbers:false};
  f.handlers.set('control.condition',{...f.handlers.get('imports.text'),modes:['ports','variable_branch']});
  f.drivers.openWizard=async()=>({verified:true,cleanup_complete:true,effect_possible:true,node_was_inactive:false,deactivation_required:true});
  const closed={verified:true,cleanup_complete:true,draft_discarded:true,settings_applied:false,execution_started:false,
   node_context:{...node,verified:true,surface:'graph',locked:false}};
  f.handlers.get('control.condition').configure=async()=>{throw Object.assign(Error('Node procedure step did not confirm completion; inspect before retry: [branches] Condition branch inventory did not settle: branches'),
   {nodePhaseRefusal:{phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,execution_started:false,
    verification:'condition_draft_discarded',...(notReady?{wizard_not_ready:true}:{}),proof:{closed}}});};
  const r=await f.run(p);
  assert.equal(r.status,'FAILED',kind);assert.equal(r.cleanup_complete,true);assert.equal(r.pending_phase,null);
  if(!notReady){assert.match(r.next_step.instruction,/Correct the indicated settings/);continue;}
  assert.doesNotMatch(r.next_step.instruction,/Correct/);
  assert.match(r.next_step.instruction,/did not become ready.*not an error in the request/);
  if(kind==='new')assert.match(r.next_step.instruction,/without ports.*dock_node_delete.*"node_id":"node1".*then repeat the SAME request unchanged.*NEW operation_id/);
  else assert.match(r.next_step.instruction,/Repeat the SAME request unchanged with a NEW operation_id on the SAME target \{"kind":"existing","type":"control\.condition","ref":\{"document_id":"doc","workflow_id":"workflow","node_id":"node1"\}\}/);
 }
});

// D29 live P08 №2 (Beta 2, ses_d83f8aefeffeX0eITFoe2dIqiw): the owned dropdown never opened and the step held the whole
// 10-minute deadline, then stayed AMBIGUOUS. A bounded UI reaction refusal with a discarded draft is FAILED with a
// same-node repeat of the same settings; without a verified discard it stays AMBIGUOUS.
test('D29 an unresponsive Excel wizard gesture with a discarded draft is FAILED with a same-node repeat',async()=>{
 const node={document_id:'doc',workflow_id:'workflow',node_id:'node1'};
 for(const fault of [null,'owner','draft','graph']){
  const f=fixture(),p=request();
  p.target={kind:'new',type:'imports.excel',position:{x:96,y:80}};p.mode='xlsx';
  f.handlers.set('imports.excel',{...f.handlers.get('imports.text'),modes:['xlsx']});
  const closed={verified:true,cleanup_complete:true,mode:'close',draft_discarded:fault!=='draft',settings_applied:false,execution_started:false,
   node_context:{...node,node_id:fault==='owner'?'other':'node1',verified:true,surface:fault==='graph'?'wizard':'graph',locked:false}};
  f.handlers.get('imports.excel').configure=async()=>{throw Object.assign(Error('LOGINOM_EXCEL_UI_UNRESPONSIVE: owned dropdown did not follow the gesture within 12000 ms'),
   {nodePhaseRefusal:{phase:'configure',status:'FAILED',effect_possible:true,cleanup_complete:true,settings_unchanged:true,execution_started:false,
    verification:'excel_import_wizard_unresponsive',proof:{closed}}});};
  const r=await f.run(p);
  if(fault){assert.equal(r.status,'AMBIGUOUS',fault);continue;}
  assert.equal(r.status,'FAILED');assert.equal(r.cleanup_complete,true);assert.equal(r.pending_phase,null);
  assert.match(r.error.message,/LOGINOM_EXCEL_UI_UNRESPONSIVE: owned dropdown/);
  assert.match(r.next_step.instruction,/did not react.*SAME node.*without saved settings.*"kind":"existing","type":"imports\.excel","ref":\{"document_id":"doc","workflow_id":"workflow","node_id":"node1"\}.*SAME source and excel settings/);
  assert.doesNotMatch(r.next_step.instruction,/source_name equal/);
  assert.ok(!f.calls.includes('execute'));
 }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {dispatchNodeApi,nodeApplyInputSchema,validateNodeApplyEnvelope} from '../lib/node-api.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {createActionRuntime} from '../lib/executor.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {inputMappingGraph} from '../lib/node-input-mapping-recovery.mjs';
import {WAREHOUSE_REFERENCE_ICON,warehouseConnectionReference} from '../lib/imports-warehouse-connection.mjs';
import {makeWarehouseExportConfigureCode,planWarehouseExportLinks} from '../lib/exports-warehouse-procedure.mjs';
import {compactKnowledgeBundle} from '../lib/user-results.mjs';
import {warehouseExportReadback} from '../lib/exports-warehouse-readback.mjs';
import {Page} from './support/workspace-ui-fixture.mjs';

const connection_id='11111111-2222-3333-4444-555555555555';
const node={document_id:'doc',workflow_id:'wf',node_id:'export'};
const links=[{source_column:'ProductKey',target_field:'PRODUCT_EXPORT'},{source_column:'Amount',target_field:'AMOUNT'}];
const makeRequest=()=>({
 operation_id:'dw',contract_revision:'1.0.0',document_id:'doc',
 workflow_ref:{workflow_id:'wf',tab_tid:'MF;cntMain;cntWorkspace;Workspace;t.br;tb',prefix:'MF;TF',navigation_path:[{tid:'a',label:'Scenario'}]},
 target:{kind:'new',type:'exports.warehouse'},mode:'dimension',finish:'done',
 inputs:[{source:{...node,node_id:'csv'},input:0,output:0}],mappings:[],
 read:{ports:[],sample_rows:0,require_exact_numbers:false},
 budgets:{configure_ms:10000,execute_ms:10000,total_ms:30000},
 parameters:{warehouse:{connection_id,object_id:'PRODUCT_EXPORT',links:structuredClone(links)}},
});
const {nodeApplyHandlers,nodeApplyDriverFactory}=createCandidateNodeSupport({targetOrigin:'https://example.test',targetBuild:'7.4.2'});
const validate=request=>validateNodeApplyRequest(request,nodeApplyHandlers,{fresh:true});

test('warehouse export has one logical table input and zero outputs',()=>{
 const card=NODE_TYPES['exports.warehouse'];
 assert.deepEqual([card.tabular_inputs,card.tabular_outputs,card.palette_group],[1,0,'Экспорт']);
 assert.equal(card.icon_class,'bg-vendor-icon-ddwexport');
 assert.match(card.semantics,/external write/i);
 const prepared=compactKnowledgeBundle({actions:[],node_types:[{...card,candidate_node_apply_available:true}]});
 assert.deepEqual(prepared.node_types,[{type:card.type,candidate_node_apply_available:true,modes:['dimension']}]);
 const schema=nodeApplyHandlers.get(card.type).parameter_schema;
 assert.equal(schema.additionalProperties,false);
 assert.equal(schema.properties.warehouse.additionalProperties,false);
 assert.deepEqual(schema.properties.warehouse.required,['connection_id','object_id','links']);
 assert.ok(nodeApplyInputSchema.properties.target.properties.type.enum.includes(card.type));
 const request=makeRequest();
 assert.doesNotThrow(()=>validate(request));
 const existing={kind:'existing',type:card.type,ref:node};
 assert.doesNotThrow(()=>validate({...request,target:existing,inputs:[]}));
 assert.doesNotThrow(()=>validate({...request,target:existing,inputs:[{...request.inputs[0],replace_existing:true}]}));
 const execute={...makeRequest(),finish:'execute'};
 assert.doesNotThrow(()=>validate(execute));
 assert.doesNotThrow(()=>validateNodeApplyEnvelope(execute));
});

test('warehouse export installs the full node lifecycle and refuses replay',async()=>{
 const parameters=makeRequest();
 const driver=nodeApplyDriverFactory({operation:{id:parameters.operation_id,parameters}});
 for(const method of ['verifySource','mapPorts','openWizard','finish','waitExecution','readOutput','verifyContinuation','releasePending'])
  assert.equal(typeof driver[method],'function',method);
 assert.equal(await driver.verifyContinuation(),false);
});

const databasePath='/fixtures/warehouse-demo.fdb';
const firebirdError='I/O error during "open" operation for file "'+databasePath+'"\nError while trying to open file';

// Keep the procedure, execution driver and journal real. Supply Studio
// observations and receipts at the browser transport boundary.
async function warehouseBrowserFixture(t,parameters,{acknowledgeStop=true,priorFailure=false}={}){
 const {workflow_ref}=parameters;
 let clockOffset=0;
 const deadline=Date.now()+15000,records=[],actions=[];
 const directory=await mkdtemp(join(tmpdir(),'warehouse-journal-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{sessionId:'test',clientRevision:'test'}});
 const controller=new AbortController();
 const operation={id:parameters.operation_id,action:{action_key:'node.apply',revision:'1'},parameters};
 const toolbar='MF;cntMain;tlbMainToolbar;btnProgress',grid='ConsoleForm;ProgressForm;trpProgress;grd;tbl';
 const close='ConsoleForm;btnClose',filter='mnContextMenu;mniShowCompletedProcesses',cancel='mnContextMenu;mniCancel';
 const showNode='mnContextMenu;mniShowNodeToProcess',upstream={...node,node_id:'csv'};
 const port={index:0,port_guid:'source-guid',tid:workflow_ref.prefix+';Graph;Source;Output_Data-0',active:true};
 const previewRoot='Preview',previewClose=previewRoot+';p.h;close';
 const graph={complete:true,interaction_ready:true,document_id:node.document_id,workflow_ref,
  dom_epoch:{document:'browser',revision:1},foreign_links:[],
  nodes:[{ref:upstream,type:'imports.text',inputs:[],outputs:[0],locked:false},
   {ref:node,type:'exports.warehouse',inputs:[0],outputs:[],locked:false},
   {ref:{...node,node_id:'dw-ref'},type:WAREHOUSE_REFERENCE_ICON,inputs:[],outputs:[],locked:false}],
  links:[{source:upstream.node_id,output:0,target:node.node_id,input:0}],
  rest_connection_links:[{source:'dw-ref',output:'connection:0',target:node.node_id,input:'connection:0'}]};
 const proof={root_id:'root',record_id:'child',process_id:'4.1',node_id:node.node_id,owner_verified:true,
  can_cancel:true,source:'native_process_model_identity'};
 let pending,consoleOpen=false,menu=false,wizard=false,launched=false,toast=false,messageBox,state='running',failureUi={};
 let childSelected=false,preview=false,selectedNode=node;
 let activated=false;
 const waiting=Promise.withResolvers();
 const uiRef=tid=>'ui-'+tid.replace(/[^a-zA-Z0-9-]/g,'-');
 const element=(tid,allowed_actions=['click'],extra={})=>({tid,ref:uiRef(tid),signature:{tid},enabled:true,allowed_actions,...extra});
 const context=()=>({...selectedNode,tid:'body',verified:true,surface:wizard?'wizard':'graph',locked:false});
 const inventory=()=>{
  const progress_state={verified:true,state,terminal:state!=='running',can_cancel:state==='running',source:'native_progress_record'};
  const error=state==='failed';
  return {verified:consoleOpen,inventory_complete:true,root_id:'root',show_completed:true,node_context:context(),
   processes:[...(priorFailure?[{process_id:'2',record_id:'previous',parent_id:null,
    state:'pending_or_failed',error:true,error_details:firebirdError}]:[]),
    ...(activated?[{process_id:'3',record_id:'activation',parent_id:null,state:'completed',error:false}]:[]),...(launched?[
    {process_id:'4',record_id:'group',parent_id:null,rendered:true,expanded:true,children_loaded:true,
     progress_state,state:state==='completed'?'completed':'pending_or_failed',error,...(error?{error_details:firebirdError}:{})},
    {process_id:'4.1',record_id:'child',parent_id:'4',rendered:true,process_tid:'child-row',caption:'Export',
     progress_state,state:state==='completed'?'completed':'pending_or_failed',error,selected:childSelected,...(error?{error_details:firebirdError}:{}),
     owner:{verified:true,node_id:node.node_id,source:'native_process_model_identity'}},
   ]:[])]};
 };
 const owner={tid:'a>Export',label:'Export'};
 const snapshot=withToast=>({origin:'https://example.test',loginom_build:'7.4.2',workflow_ref,
  dom_epoch:graph.dom_epoch,scan:{complete:true},geometry:{viewport:{width:1280,height:800}},
  navigation_context:{status:'observed'},prepared_node_context:context(),
  nodes:[{bounding_box:{x:60,y:80,width:40,height:80},node_ref:{workflow_ref,node_label:'Source'},
   ports:[{tid:port.tid,ui_ref:uiRef(port.tid)}]}],
  wizard:wizard?{status:'observed',stage:'done',root_tid:'W',owner_context:{status:'observed',
   node:owner,path:[...workflow_ref.navigation_path,owner,{tid:'settings',label:'Settings'}]}}:{status:'absent'},
  ui:{dialogs:toast?[{ref:'ui-toast',identity:{anchor_tid:'toast'},text:firebirdError,
   ...(withToast?{error_toast:{kind:'error',caption:'Export:',message:firebirdError,text:firebirdError,details:firebirdError}}:{})}]
   :messageBox?.ui.dialogs??[],
   messages:messageBox?.ui.messages??[],
   table_cells:failureUi.table_cells??[],masks:failureUi.masks??[],
   truncated:{elements:false,dialogs:false,masks:false},elements:[
   element(toolbar),
   element(workflow_ref.prefix+';NavigationBar;NavigationPanel'),
   ...(consoleOpen?[element(grid,['right_click']),element(close),
    element('child-row',['right_click'],{process_row:{record_id:'child'}})]:[]),
   ...(menu?[element(filter,['click','press']),element(cancel,['cancel_process'],{process_menu:{cancellation:proof}}),
    element(showNode,['show_process_node'])]:[]),
   element('body',['click'],{graph_node:{part:'body'},interaction:{state:'point_observed',point:{x:200,y:200}},
    bounding_box:{x:180,y:160,width:40,height:80}}),
   element('body;Setting',['begin_wizard'],{wizard_open:{node:{node_label:'Export'},workflow_path:workflow_ref.navigation_path}}),
   ...(wizard?[element('W;btnDone',['finish_wizard']),element('W;btnClose')]:[]),
   ...(!wizard&&selectedNode===node?[element('graph-execute',['execute_graph_node'],{graph_execution:{
    node_id:node.node_id,node_ref:uiRef('body'),mode:'execute',source:'native_selected_graph_node',
   }})]:[]),
   ...(selectedNode===upstream?[element(port.tid,['click','press'],{kind:'port'})]:[]),
   ...(preview?[element(previewClose)]:[]),
   ...(toast&&withToast?[element('toast;p.h;close',['click'],{signature:{dialog_ref:'ui-toast'}})]:[]),
   ...(failureUi.elements??[]),
  ]}});
 const sources=links.map(({source_column:name},index)=>({name,index,type:5}));
 let stage=0;
 const wizardPage={
  evaluate:async code=>{
   if(typeof code==='function')return context();
   if(code.includes(',"state",null,'))return {stage:['DWObjectWizard','DWExportWizard','DoneWizard'][stage],
    quiet:true,connection_present:true,connected:activated,can_connect:!activated};
   if(code.includes(',"control","btnConnect",'))return 'btnConnect';
   if(code.includes(',"control","btnNext",'))return 'btnNext';
   if(code.includes(',"object",null,'))return {item:'dimension',id:'PRODUCT_EXPORT'};
   if(code.includes(',"links",null,'))return {sources,branches:[],leaves:links.map(({target_field:name},i)=>({
    name,type:5,group:i===0?1:6,linked:{...sources[i],current:true},
   }))};
   assert.fail('Unexpected wizard observation');
  },
  locator:control=>({click:async options=>{
   if(options.trial)return;
   if(control==='btnConnect'){
    assert.ok(wizard&&stage===0);
    activated=true;
    return;
   }
   assert.equal(control,'btnNext');
   stage++;
  }}),
 };
 const onRecord=async event=>{
   records.push(structuredClone(event));
   if(event.phase==='node_server_stop_requested'&&!acknowledgeStop)return null;
   if(event.phase==='node_step_prepared')pending=event;
   if(event.phase==='node_observation_sample'&&event.readiness.condition==='new node execution completed')waiting.resolve();
   if(event.phase==='node_continuation_checked'&&event.verified)state='completed';
   return record(event);
 };
 const execute=async code=>{
   const withToast=code.includes('"node_error_toast_observation":true');
   if(code.includes('function readOutputContext')){
    selectedNode=code.includes('"node_id":"csv"')?upstream:node;
    return {verified:true,node_context:context(),node_selected:true,ports:selectedNode===upstream?[port]:[]};
   }
   if(code.includes('function readNodePreviewSchema'))return {verified:preview,settings_changed:false,
    node_id:upstream.node_id,port_guid:port.port_guid,port:0,root_tid:previewRoot,
    fields:[{name:'RawProductKey',type:'string'},{name:'Amount',type:'string'}]};
   if(messageBox&&code.includes('function readBlockingWindows'))return {status:'observed',windows:[]};
   if(messageBox?.readDetail&&code.includes('"root_ref":'+JSON.stringify(messageBox.ui.dialogs[0].ref)))
    return messageBox.readDetail();
   if(code.includes('return {nativeProcesses,result}'))
    return {nativeProcesses:inventory(),result:{status:'SUCCEEDED',output:snapshot(withToast)}};
   if(code.includes('function readNodeProcesses'))return inventory();
   if(!pending&&code.includes('"node_id":"csv"'))selectedNode=upstream;
   if(!pending&&code.includes('"node_id":"export"'))selectedNode=node;
   if(!pending)return {status:'SUCCEEDED',output:snapshot(withToast)};
   const step=pending;pending=null;
   const {verb,ref}=step.action;
   actions.push(step.action);
   const receipt={status:'SUCCEEDED',operation_id:step.internal_operation_id,action_key:'ui.act',effect_possible:true,cleanup_complete:true};
   if(verb==='rest_warehouse_export_configure'){
    const result=await Function('return '+code)()(wizardPage);
    return result.output?.value??result;
   }
   if(['rest_connection','rest_warehouse_reference','rest_warehouse_link'].includes(verb)){
    const output={verified:true,effect_possible:false,cleanup_complete:true,
     connection:{provider:'warehouse',connection_id},reference_node_id:'dw-ref'};
    return {...receipt,action_key:'node.rest.'+verb.slice(5)+'.internal',effect_possible:false,output};
   }
   if(verb==='reveal_prepared_node')return {...receipt,action_key:'node.viewport.reveal.internal',
    output:{verified:true,graph_unchanged:true,fully_visible:true,settings_applied:false,node}};
   if(ref===uiRef(toolbar))consoleOpen=true;
   if(ref===uiRef(close))consoleOpen=false;
   if(verb==='right_click'){menu=true;if(ref===uiRef('child-row'))childSelected=true;}
   if(verb==='press')menu=false;
   if(step.action.key==='F3')preview=true;
   if(ref===uiRef(previewClose))preview=false;
   if(verb==='begin_wizard')wizard=true;
   if(verb==='finish_wizard'||ref===uiRef('W;btnClose'))wizard=false;
   if(verb==='show_process_node')menu=false;
   if(verb==='execute_graph_node'){
    assert.ok(!wizard&&selectedNode===node);
    launched=true;
    return {...receipt,action_revision:'1',output:{gesture_applied:true}};
   }
   if(verb==='cancel_process'){state='cancelled';menu=false;}
   if(ref===uiRef('toast;p.h;close'))toast=false;
   return receipt;
 };
 const adapter={observe:async()=>structuredClone(graph),preflight:async()=>{},
  verifyWorkflow:async binding=>({...binding,status:'SUCCEEDED',verified:true,cleanup_complete:true,effect_possible:false}),
  mutate:async()=>assert.fail('Unexpected graph mutation')};
 const now=()=>Date.now()+clockOffset;
 const driver=nodeApplyDriverFactory({operation:{...operation,nodeTargetAdapter:adapter,deadline},now,receiptOptions:()=>({}),onRecord,execute});
 const runtime=createActionRuntime({pinned:{actions:new Map(),selectors:new Map(),pins:{}},allowCandidate:true,now,onRecord,
  nodeApplyHandlers,nodeApplyDriverFactory,nodeTargetAdapterFactory:()=>adapter,
  execute:async code=>({status:'SUCCEEDED',output:{value:await execute(code)}})});
 const ctx={document_id:node.document_id,workflow_ref,node,deadline,stopSignal:controller.signal};
 return {actions,records,driver,runtime,ctx,waiting:waiting.promise,
  changeGraph:()=>{graph.dom_epoch.revision++;},
  expireWait:()=>{clockOffset=records.find(e=>e.phase==='node_phase_paused').receipt.deadline-Date.now();},
  stop:()=>controller.abort(Error('User requested Stop')),
  showMessageBox:(ui,readDetail)=>{messageBox={ui,readDetail};},
  fail:({withToast=false,ui={}}={})=>{state='failed';toast=withToast;failureUi=ui;},
  journal:()=>readFile(join(directory,'execution-events.jsonl'),'utf8')};
}

async function executionFixture(t,options){
 const fixture=await warehouseBrowserFixture(t,{...makeRequest(),finish:'execute'},options);
 const {driver,ctx}=fixture;
 await driver.openWizard(ctx);
 const launchedExecution=await driver.finish('execute',ctx);
 return {...fixture,run:()=>driver.waitExecution({...ctx,execution:launchedExecution.execution_group})};
}

test('warehouse export identifies one graph execution after DW activation creates a wizard process group',async t=>{
 const request={...makeRequest(),finish:'execute'};
 const {driver,ctx,actions,records}=await warehouseBrowserFixture(t,request,{priorFailure:true});
 await driver.openWizard(ctx);
 await driver.configureWarehouseExport(ctx,request.parameters);
 const finish=await driver.finish('execute',ctx);

 const doneIndex=records.findIndex(e=>e.phase==='node_step_prepared'&&e.action.verb==='finish_wizard');
 const baselineIndex=records.findIndex(e=>e.phase==='node_observation_sample'
  &&e.readiness.condition==='completed process menu closed');
 const launchIndex=records.findIndex(e=>e.phase==='node_step_prepared'&&e.action.verb==='execute_graph_node');
 assert.ok(doneIndex>=0&&doneIndex<baselineIndex&&baselineIndex<launchIndex);
 const baseline=records[baselineIndex].outcome.output;
 assert.equal(baseline.prepared_node_context.surface,'graph');
 assert.deepEqual(baseline.node_processes.processes.map(p=>p.record_id),['previous','activation']);
 assert.deepEqual(actions.filter(a=>['finish_wizard','execute_wizard','execute_graph_node'].includes(a.verb)).map(a=>a.verb),
  ['finish_wizard','execute_graph_node']);
 assert.equal(finish.effect_possible,true);
 assert.equal(finish.execution_started,true);
 assert.equal(finish.execution_group.group_record_id,'group');
 assert.equal(finish.execution_id,'doc:root:4');
 assert.equal(finish.launch_receipt.gesture_applied,true);
 assert.equal(finish.continuation_surface.wizard.status,'absent');
 assert.deepEqual(finish.continuation_surface.node_processes.processes.filter(p=>p.parent_id===null).map(p=>p.record_id),
  ['previous','activation','group']);
 assert.equal(finish.continuation_surface.node_processes.processes[0].error_details,'[redacted]');
});

test('warehouse export validates a retained input mapping in the owned wizard',async t=>{
 const request=makeRequest();
 request.target={kind:'existing',type:'exports.warehouse',ref:node};
 request.inputs=[];
 const fixture=await warehouseBrowserFixture(t,request);
 const result=await fixture.runtime.runNodeApply(request);
 assert.equal(result.status,'SUCCEEDED',JSON.stringify(result.output));
 assert.deepEqual(result.output.configuration.readback.links,links);
 assert.ok(fixture.records.some(e=>e.phase==='node_step_completed'
  &&e.outcome?.action_key==='node.rest.warehouse_export_configure.internal'
  &&e.outcome.output.configuration.links[0].source_column==='ProductKey'));
 assert.ok(!fixture.actions.some(a=>a.key==='F3'));
 assert.deepEqual(fixture.actions.filter(a=>['finish_wizard','execute_graph_node'].includes(a.verb)).map(a=>a.verb),['finish_wizard']);
 assert.ok(!fixture.records.some(e=>e.phase==='node_observation_sample'&&e.readiness.condition==='completed process menu closed'));
});

for(const target of ['new','replacement','retained'])test('warehouse export refuses an unknown field on a '+target+' input',async t=>{
 const request=makeRequest();
 if(target!=='new')request.target={kind:'existing',type:'exports.warehouse',ref:node};
 if(target==='replacement')request.inputs[0].replace_existing=true;
 if(target==='retained')request.inputs=[];
 request.parameters.warehouse.links[0].source_column='MissingProductKey';
 const fixture=await warehouseBrowserFixture(t,request);
 const result=await fixture.runtime.runNodeApply(request);
 assert.equal(result.cleanup_complete,true,JSON.stringify(result.output));
 assert.ok(!fixture.actions.some(a=>['finish_wizard','execute_wizard','execute_graph_node'].includes(a.verb)));
 assert.ok(!fixture.records.some(e=>e.phase==='node_target_effect_prepared'));
 if(target==='retained'){
  assert.equal(result.status,'FAILED',JSON.stringify(result.output));
  assert.ok(fixture.records.some(e=>e.phase==='node_phase_refused'&&e.receipt.verification==='warehouse_export_draft_discarded'));
  assert.ok(fixture.actions.some(a=>a.ref==='ui-W-btnClose'));
 }else{
  assert.equal(result.status,'NOT_APPLIED',JSON.stringify(result.output));
  assert.match(result.output.error.message,/source column must exist/);
  assert.ok(fixture.actions.some(a=>a.key==='F3'));
  assert.ok(!fixture.actions.some(a=>a.verb==='begin_wizard'));
 }
});

for(const checkpoint of ['unchanged','changed graph','expired'])test('warehouse export resume after cancel with '+checkpoint+' checkpoint',async t=>{
 const request={...makeRequest(),target:{kind:'existing',type:'exports.warehouse',ref:node},inputs:[],finish:'execute',
  budgets:{configure_ms:5000,execute_ms:5000,total_ms:15000}};
 const fixture=await warehouseBrowserFixture(t,request,{priorFailure:checkpoint==='unchanged'});
 const {runtime}=fixture,id=request.operation_id;
 runtime.startNodeApply(request);
 const beforePause=await Promise.race([fixture.waiting,runtime.waitNodeApply(id,{timeoutMs:2500})]);
 assert.equal(beforePause,undefined,JSON.stringify(beforePause));
 runtime.cancelNodeApply(id);
 const paused=await runtime.waitNodeApply(id,{timeoutMs:1000});
 assert.equal(paused.outcome.status,'AMBIGUOUS');
 assert.equal(paused.outcome.cleanup_complete,true);
 assert.equal(paused.progress.pending_phase,null);
 const pause=fixture.records.find(e=>e.phase==='node_phase_paused').receipt;
 assert.equal(pause.execution_id,paused.progress.execution.execution_id);
 if(checkpoint==='changed graph')fixture.changeGraph();
 if(checkpoint==='expired')fixture.expireWait();
 runtime.startNodeApply({operation_id:id},{resume:true});
 const resumed=await runtime.waitNodeApply(id,{timeoutMs:1000});
 const checks=fixture.records.filter(e=>e.phase==='node_continuation_checked'&&e.boundary==='warehouse_export_execute_wait');
 if(checkpoint==='unchanged'){
  assert.equal(resumed.outcome.status,'SUCCEEDED',JSON.stringify(resumed.outcome.output));
  assert.deepEqual(resumed.outcome.output.execution,{status:'completed',execution_id:pause.execution_id});
  assert.deepEqual(checks.map(e=>e.verified),[true]);
  assert.equal(checks[0].surface.node_processes.processes.find(p=>p.record_id==='previous').error_details,'[redacted]');
  assert.ok(!(await fixture.journal()).includes(databasePath));
  runtime.assertPreparationAllowed();
 }else{
  assert.equal(resumed.outcome.status,'AMBIGUOUS');
  assert.match(resumed.outcome.output.error.message,/differ from checkpoint/);
  assert.deepEqual(checks.map(e=>e.verified),checkpoint==='expired'?[]:[false]);
 }
 assert.equal(fixture.actions.filter(a=>a.verb==='rest_warehouse_export_configure').length,1);
 assert.deepEqual(fixture.actions.filter(a=>['execute_wizard','execute_graph_node'].includes(a.verb)).map(a=>a.verb),
  ['execute_graph_node']);
 assert.equal(fixture.records.filter(e=>e.phase==='node_phase_prepared'&&e.receipt.phase==='execute').length,
  checkpoint==='unchanged'?2:1);
});

for(const processUi of [false,true])test(processUi
 ?'warehouse export resume redacts process UI evidence when the Firebird toast blocks continuation (LAB-9717)'
 :'warehouse export resume leaves the native Firebird error toast untouched and redacts its evidence',async t=>{
 const request={...makeRequest(),target:{kind:'existing',type:'exports.warehouse',ref:node},inputs:[],finish:'execute',
  budgets:{configure_ms:5000,execute_ms:5000,total_ms:15000}};
 const fixture=await warehouseBrowserFixture(t,request);
 const operation={operation_id:request.operation_id};
 const call=(name,args=operation)=>dispatchNodeApi(fixture.runtime,name,args);
 await call('dock_node_apply',request);
 assert.equal(await Promise.race([fixture.waiting,call('dock_node_wait',{...operation,timeout_ms:2500})]),undefined);
 await call('dock_node_cancel');
 const paused=await call('dock_node_wait');
 assert.equal(paused.outcome.status,'AMBIGUOUS');
 assert.ok(fixture.records.some(e=>e.phase==='node_phase_paused'));

 const elements=[
  {tid:'MF;ConsoleForm;btnDetails',kind:'button'},
  {tid:'progressform;grd',kind:'control'},
  {tid:'ErrorDetails',kind:'control'},
  {tid:'toast;body',kind:'control'},
  {tid:'process-status',kind:'region'},
 ].map(element=>({...element,text:firebirdError,label:firebirdError,value:firebirdError,
  signature:{tid:element.tid,label:firebirdError,text:firebirdError}}));
 const failureUi={
  table_cells:[{text:firebirdError,data_cell:{display_text:firebirdError}}],
  masks:[{kind:'busy',text:firebirdError}],
  elements:[...elements,{tid:'Form;btnHelp',kind:'button',label:'Help'}],
 };
 fixture.fail({withToast:true,ui:processUi?failureUi:undefined});
 const actionCount=fixture.actions.length;
 const resume=await call('dock_node_resume');
 const settled=await call('dock_node_wait',{...operation,timeout_ms:7500});
 assert.equal(settled.outcome.status,'AMBIGUOUS');
 const journal=await fixture.journal();
 assert.equal(fixture.records.filter(e=>e.phase==='completed'&&e.operation_id===request.operation_id).length,2);
 const evidence={resume:JSON.stringify(resume),wait:JSON.stringify(settled),journal};
 const leaks=Object.entries(evidence).filter(([,value])=>value.includes(databasePath)
  ||value.includes('I/O error during')||value.includes('Error while trying to open file')).map(([name])=>name);
 assert.deepEqual({mutations:fixture.actions.slice(actionCount).map(({verb,ref})=>({verb,ref})),leaks},
  {mutations:[],leaks:[]});
 assert.ok(fixture.records.some(e=>e.phase==='node_observation_context_refused'
  &&e.outcome?.output?.ui?.dialogs?.some(d=>d.ref==='ui-toast'&&d.text==='[redacted]')));
 if(processUi){
  const refusal=journal.trimEnd().split('\n').map(line=>JSON.parse(line)).find(e=>
   e.phase==='node_observation_context_refused'&&e.stage==='error_toast_gate'&&e.checks.launch_bound===false);
  assert.ok(refusal,'missing continuation toast refusal in journal');
  const ui=refusal.outcome.output.ui;
  assert.deepEqual(ui.table_cells,[{text:'[redacted]',data_cell:{display_text:'[redacted]'}}]);
  assert.deepEqual(ui.masks,[{kind:'busy',text:'[redacted]'}]);
  assert.deepEqual(ui.elements.slice(-failureUi.elements.length),[
   ...elements.map(element=>({...element,text:'[redacted]',label:'[redacted]',value:'[redacted]',
    signature:{...element.signature,label:'[redacted]',text:'[redacted]'}})),
   failureUi.elements.at(-1),
  ]);
 }
});

test('warehouse export records Stop before cancelling the owned server process',async t=>{
 const fixture=await executionFixture(t);
 fixture.stop();
 const result=await fixture.run();
 assert.equal(result.status,'cancelled');
 assert.equal(result.stop_verified,true);
 const request=fixture.records.findIndex(e=>e.phase==='node_server_stop_requested');
 const cancel=fixture.records.findIndex(e=>e.phase==='node_step_prepared'&&e.action.verb==='cancel_process');
 assert.ok(request>=0&&cancel>request);
 assert.equal(fixture.records[request].execution.execution_id,result.execution_id);
 assert.equal(fixture.actions.filter(a=>a.verb==='cancel_process').length,1);
});

test('warehouse export does not cancel the server process without a Stop acknowledgement',async t=>{
 const fixture=await executionFixture(t,{acknowledgeStop:false});
 fixture.stop();
 await assert.rejects(fixture.run(),/stop request not acknowledged/);
 assert.equal(fixture.actions.some(a=>a.verb==='cancel_process'),false);
});

test('warehouse export removes Firebird ErrorDetails before journaling and returning failure',async t=>{
 const fixture=await executionFixture(t);
 fixture.fail();
 const result=await fixture.run();
 assert.equal(result.status,'failed');
 assert.equal(result.error.code,'NODE_EXECUTION_FAILED');
 const sample=fixture.records.find(e=>e.phase==='node_observation_sample'&&e.outcome?.output?.node_processes?.processes[0]?.error===true);
 assert.ok(sample,'failed process was observed');
 const process=sample.outcome.output.node_processes.processes[0];
 assert.deepEqual([process.process_id,process.state,process.error],['4','pending_or_failed',true]);
 assert.equal(JSON.stringify(result).includes(databasePath),false);
 assert.equal(JSON.stringify(fixture.records).includes(databasePath),false,'onRecord received a database path');
 assert.equal((await fixture.journal()).includes(databasePath),false,'journal retained a database path');
});

test('warehouse export redacts an owned native error toast and still closes it',async t=>{
 const fixture=await executionFixture(t);
 fixture.fail({withToast:true});
 await assert.rejects(fixture.run(),error=>{
  assert.equal(error.nodeExecutionFailure?.code,'NODE_EXECUTION_FAILED');
  assert.equal(error.nodeExecutionFailure?.native.process_id,'4.1');
  assert.equal(error.message.includes(databasePath),false);
  assert.equal(JSON.stringify(error.nodeExecutionFailure).includes(databasePath),false);
  return true;
 });
 assert.equal(fixture.actions.filter(a=>a.ref==='ui-toast-p-h-close').length,1);
 assert.ok(fixture.records.some(e=>e.phase==='node_execution_error_toast_observed'));
 assert.equal(JSON.stringify(fixture.records).includes(databasePath),false);
 assert.equal((await fixture.journal()).includes(databasePath),false);
});

test('warehouse export redacts Firebird message boxes in execution evidence',async t=>{
 const page=new Page();
 const root=page.add('button','Form;btnSection','Workspace');
 const dialog=page.add('div','msgbox',firebirdError,{x:300,y:200,width:400,height:200});
 dialog.attrs.class='x-window x-message-box';
 dialog.attrs['aria-label']=databasePath;
 page.add('button','msgbox;tlb;details',firebirdError,{x:450,y:350,width:180,height:30},dialog);
 const direct=await page.observe();
 const rootRef=direct.ui.elements.find(e=>e.tid===root.attrs['data-tid']).ref;
 const dialogRef=direct.ui.dialogs[0].ref;
 const scoped=await page.execute({mode:'observe',root_ref:rootRef});
 assert.equal(scoped.output.ui.dialogs[0].text,'[outside selected root]');
 const detail=await page.execute({mode:'observe',root_ref:dialogRef});
 assert.equal(detail.status,'SUCCEEDED');
 assert.ok(direct.ui.messages[0].text.includes(databasePath));
 assert.ok(detail.output.ui.messages[0].text.includes(databasePath));
 const control=detail.output.ui.elements.find(e=>e.tid==='msgbox;tlb;details');
 assert.ok(control.label.includes(databasePath));
 control.text=detail.output.ui.messages[0].text;

 const checkJournal=async (t,ui,phase,readDetail)=>{
  const fixture=await executionFixture(t);
  fixture.showMessageBox(ui,readDetail);
  await assert.rejects(fixture.run(),/blocked by a mask or dialog/);
  const journal=await fixture.journal();
  const event=journal.trimEnd().split('\n').map(line=>JSON.parse(line)).find(e=>e.phase===phase);
  assert.ok(event,'missing '+phase);
  assert.equal(journal.includes(databasePath),false,'journal retained a database path');
  return event;
 };

 await t.test('workspace message entries',async t=>{
  const event=await checkJournal(t,direct.ui,'node_observation_context_refused');
  const {dialogs,messages}=event.outcome.output.ui;
  assert.deepEqual(dialogs[0],{...direct.ui.dialogs[0],text:'[redacted]',title:'[redacted]'});
  assert.deepEqual(messages,[{...direct.ui.messages[0],text:'[redacted]'}]);
 });
 await t.test('string message entries',async t=>{
  const event=await checkJournal(t,{...direct.ui,messages:[firebirdError,'']},'node_observation_context_refused');
  assert.deepEqual(event.outcome.output.ui.messages,['[redacted]','']);
 });
 await t.test('blocking dialog detail',async t=>{
  const event=await checkJournal(t,scoped.output.ui,'node_blocking_dialog_observed',()=>detail);
  const {dialogs,messages,elements}=event.outcome.output.ui;
  assert.equal(event.dialog_ref,dialogRef);
  assert.deepEqual(dialogs[0],{...detail.output.ui.dialogs[0],text:'[redacted]',title:'[redacted]'});
  assert.deepEqual(messages,[{...detail.output.ui.messages[0],text:'[redacted]'}]);
  assert.deepEqual(elements.find(e=>e.ref===control.ref),{
   ...control,label:'[redacted]',text:'[redacted]',signature:{...control.signature,label:'[redacted]'},
  });
 });
 await t.test('blocking dialog inspection failure',async t=>{
  const event=await checkJournal(t,scoped.output.ui,'node_blocking_dialog_observation_failed',()=>{throw Error(firebirdError);});
  assert.equal(event.dialog_ref,dialogRef);
  assert.equal(event.reason,'[redacted]');
 });
});

test('warehouse export refuses unsupported settings and ports at request admission',()=>{
 const changes=[
  r=>{r.mode='process';},
  r=>{r.parameters.warehouse.connection_id='wrong';},
  r=>{r.parameters.warehouse.object_id='Product>Export';},
  r=>{r.parameters.warehouse.links=[];},
  r=>{r.parameters.warehouse.links[1].source_column='ProductKey';},
  r=>{r.parameters.warehouse.links[1].target_field='product_export';},
  r=>{r.parameters.warehouse.links[1].aggregation='max';},
  r=>{r.parameters.warehouse.auto_link=true;},
  r=>{r.parameters.warehouse.delete_mode='all';},
  r=>{r.inputs[0].input=1;},
  r=>{r.inputs=[];},
  r=>{r.variable_inputs=[{...r.inputs[0],kind:'variables'}];},
  r=>{r.mappings=[{direction:'output',port:0}];},
  r=>{r.finish='execute';r.read.ports=[0];},
  r=>{r.finish='execute';r.read.variable_ports=[0];},
 ];
 for(const change of changes){
  const request=makeRequest();change(request);
  assert.throws(()=>validate(request),undefined,change.toString());
 }
});

test('one DW link verifier checks both component icons and rejects foreign edges',()=>{
 const ref={node_id:'dw',connection_id,output_port:'Output_Connection-0'};
 const graph={nodes:[{id:'export',input:true}],references:[ref],
  edges:[{source:'dw',target:'export',input:'Input_Connection-0',output:'Output_Connection-0'}]};
 for(const icon of ['bg-vendor-icon-ddwimport','bg-vendor-icon-ddwexport']){
  graph.nodes[0].type=icon;
  assert.equal(warehouseConnectionReference(graph,'export',connection_id).linked,ref);
  assert.equal(warehouseConnectionReference(graph,'export',connection_id,icon).linked,ref);
  assert.throws(()=>warehouseConnectionReference(graph,'export','other',icon),/different connection/);
  assert.throws(()=>warehouseConnectionReference({...graph,references:[]},'export',connection_id,icon),/foreign/);
 }
});

test('warehouse export table input and service connection have separate identities',()=>{
 const data={source:'csv',target:node.node_id,output:0,input:0};
 const service={source:'dw',target:node.node_id,output:'connection:0',input:'connection:0',tid:'dw-edge'};
 const graph={complete:true,document_id:node.document_id,workflow_ref:{workflow_id:node.workflow_id},
  links:[data],rest_connection_links:[service],foreign_links:[],
  nodes:[{ref:node,type:'exports.warehouse',inputs:[0],outputs:[]},
   {ref:{...node,node_id:'csv'},type:'imports.text',inputs:[],outputs:[0]},
   {ref:{...node,node_id:'dw'},type:'bg-vendor-icon-fbddwconnection'}]};
 const recovered=inputMappingGraph(graph,node);
 assert.deepEqual(recovered.links,[data]);
 assert.deepEqual(recovered.rest_connection_links,[service]);
 assert.throws(()=>inputMappingGraph({...graph,foreign_links:[service.tid]},node),/prepared graph/);
});

test('warehouse export plans exact name links, supported types and the dimension key',()=>{
 const source=[{name:'ProductKey',type:5},{name:'Amount',type:4}];
 const leaves=[{name:'PRODUCT_EXPORT',type:5,group:1},{name:'AMOUNT',type:4,group:6}];
 assert.deepEqual(planWarehouseExportLinks(source,leaves,links,'PRODUCT_EXPORT'),links);
 assert.throws(()=>planWarehouseExportLinks(source,leaves,[links[1]],'PRODUCT_EXPORT'),/key/i);
 assert.throws(()=>planWarehouseExportLinks(source,[leaves[0],{...leaves[1],type:5}],links,'PRODUCT_EXPORT'),/type/i);
 assert.throws(()=>planWarehouseExportLinks(source,leaves,[{...links[0],source_column:'productkey'}],'PRODUCT_EXPORT'),/source/i);
});

for(const maskMs of [12000,21000]){
 const settlesInTime=maskMs===12000;
 test(`warehouse export activation ${settlesInTime?'waits through 12 seconds of loading':'stops at the task deadline'}`,async t=>{
  let now=1000;
  t.mock.method(Date,'now',()=>now);
  const deadline=now+20000;
  const request=makeRequest(),settings=request.parameters.warehouse;
  const task={document_id:node.document_id,workflow_ref:request.workflow_ref,node,deadline,settings};
  const owner={...node,verified:true,surface:'wizard'};
  const sources=links.map(({source_column:name},index)=>({name,index,type:5}));
  const leaves=links.map(({target_field:name},index)=>({
   name,type:5,group:index===0?1:6,linked:{...sources[index],current:true},
  }));
  const stages=['DWObjectWizard','DWExportWizard','DoneWizard'],clicks=[];
  let stage=0,activationReadyAt;
  const page={
   evaluate:async code=>{
    if(typeof code==='function')return owner;
    if(code.includes(',"state",null,')){
     const connected=activationReadyAt!==undefined&&now>=activationReadyAt;
     return {stage:stages[stage],quiet:activationReadyAt===undefined||connected,
      connection_present:true,can_connect:activationReadyAt===undefined,connected};
    }
    if(code.includes(',"control","btnConnect",'))return 'btnConnect';
    if(code.includes(',"control","btnNext",'))return 'btnNext';
    if(code.includes(',"object",null,'))return {item:'dimension',id:settings.object_id};
    if(code.includes(',"links",null,'))return {sources,leaves,branches:[]};
    assert.fail('Unexpected wizard observation');
   },
   waitForTimeout:async ms=>{now+=ms;},
   locator:control=>({click:async options=>{
    if(options.trial)return;
    clicks.push(control);
    if(control==='btnConnect')activationReadyAt=now+maskMs;
    if(control==='btnNext')stage++;
   }}),
  };
  const run=Function('return '+makeWarehouseExportConfigureCode(task))();
  const result=await run(page);
  assert.equal(now,settlesInTime?activationReadyAt:deadline);
  assert.equal(result.verified,settlesInTime,result.error);
  if(settlesInTime){
   assert.deepEqual(clicks,['btnConnect','btnNext','btnNext']);
   assert.deepEqual(result.configuration,{node_context:owner,object_id:settings.object_id,links});
  }else{
   assert.deepEqual(clicks,['btnConnect']);
   assert.equal(result.effect_possible,true);
   assert.match(result.error,/could not verify Firebird activation/);
  }
 });
}

for(const [failure,activationMs,diagnosticMs] of [
 ['masked error button',0,0],
 ['rejected error click',0,1000],
 ['missing MessagesView',0,5000],
 ['missing MessagesView near the deadline',16800,2200],
 ['unavailable error close control',0,5000],
]){
 test('warehouse export leaves time to discard the draft after '+failure,async t=>{
  let now=1000,activatedAt,openedError=false,modalReads=0;
  const errorClickTimeouts=[];
  t.mock.method(Date,'now',()=>now);
  const deadline=now+20000;
  const {workflow_ref,parameters:{warehouse:settings}}=makeRequest();
  const run=Function('return '+makeWarehouseExportConfigureCode({document_id:node.document_id,workflow_ref,node,deadline,settings}))();
  const page={
   evaluate:async code=>{
    if(typeof code==='function')return {...node,verified:true,surface:'wizard'};
    if(code.includes(',"state",null,')){
     const btn_error=activatedAt!==undefined&&now>=activatedAt;
     return {stage:'DWObjectWizard',connection_present:true,can_connect:activatedAt===undefined,connected:false,
      quiet:activatedAt===undefined||btn_error&&failure!=='masked error button'&&!openedError,btn_error,
      dialog:openedError?'error':null};
    }
    if(code.includes(',"control","btnConnect",'))return 'btnConnect';
    if(code.includes(',"control","btnError",'))return 'btnError';
    if(code.includes(',"modal",')){
     modalReads++;
     return openedError&&code.includes('"read":true')?'Studio rejected the wizard step':null;
    }
    assert.fail('Unexpected wizard observation');
   },
   waitForTimeout:async ms=>{now+=ms;},
   locator:control=>({click:async options=>{
    if(control==='btnError')errorClickTimeouts.push(options.timeout);
    if(options.trial)return;
    if(control==='btnConnect'){activatedAt=now+activationMs;return;}
    now+=1000;
    if(failure==='rejected error click')throw Error('Control unavailable');
    openedError=failure==='unavailable error close control';
   }}),
  };
  const result=await run(page);
  assert.equal(result.verified,false);
  assert.match(result.error,/Firebird connection did not activate/);
  assert.ok(now<deadline,'wizard cleanup still has time to run');
  assert.equal(now-activatedAt,diagnosticMs);
  assert.equal(modalReads>0,diagnosticMs>=2000);
  const clickTimeout=activationMs?2200:5000;
  assert.deepEqual(errorClickTimeouts,diagnosticMs?[clickTimeout,clickTimeout]:[]);
 });
}

test('warehouse export readback requires owned receipts and projects only allowed fields',()=>{
 const phase=(name,value)=>({phase:name,receipt_id:'dw:'+name,status:'verified',value:{verified:true,cleanup_complete:true,...value}});
 const phases=[
  phase('input_mapping',{connection:{provider:'warehouse',connection_id,reference_node_id:'dw-ref',password:'private'},
   source:{node:{...node,node_id:'csv',login:'private'},output:0}}),
  phase('configure',{configuration:{node_context:node,object_id:'PRODUCT_EXPORT',links:links.map(link=>({...link,connection_string:'private'}))}}),
  phase('finish',{node_context:node,mode:'done',settings_applied:true,execution_started:false}),
 ];
 const readback=warehouseExportReadback({node,phases,operation_id:'dw'});
 assert.equal(readback.kind,'warehouse_export');
 assert.deepEqual(readback.connection,{provider:'warehouse',connection_id,reference_node_id:'dw-ref'});
 assert.deepEqual(readback.links,links);
 assert.deepEqual(readback.source,{node:{...node,node_id:'csv'},output:0});
 assert.equal(readback.package_persistence_verified,false);
 assert.throws(()=>warehouseExportReadback({node,phases:phases.slice(0,2),operation_id:'dw'}),/finish/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createExecutionJournal} from '../lib/execution-journal.mjs';
import {NODE_TYPES} from '../lib/node-contracts.mjs';
import {nodeApplyInputSchema,validateNodeApplyEnvelope} from '../lib/node-api.mjs';
import {createCandidateNodeSupport} from '../lib/node-support.mjs';
import {validateNodeApplyRequest} from '../lib/node-apply.mjs';
import {inputMappingGraph} from '../lib/node-input-mapping-recovery.mjs';
import {warehouseConnectionReference} from '../lib/imports-warehouse-connection.mjs';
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
 budgets:{configure_ms:1000,execute_ms:1000,total_ms:2000},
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
async function executionFixture(t,{acknowledgeStop=true}={}){
 const parameters={...makeRequest(),finish:'execute'};
 const {workflow_ref}=parameters;
 const deadline=Date.now()+15000,records=[],actions=[];
 const directory=await mkdtemp(join(tmpdir(),'warehouse-journal-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 const record=createExecutionJournal({directory,metadata:{sessionId:'test',clientRevision:'test'}});
 const controller=new AbortController();
 const operation={id:parameters.operation_id,action:{action_key:'node.apply',revision:'1'},parameters};
 const toolbar='MF;cntMain;tlbMainToolbar;btnProgress',grid='ConsoleForm;ProgressForm;trpProgress;grd;tbl';
 const close='ConsoleForm;btnClose',filter='mnContextMenu;mniShowCompletedProcesses',cancel='mnContextMenu;mniCancel';
 const proof={root_id:'root',record_id:'child',process_id:'1.1',node_id:node.node_id,owner_verified:true,
  can_cancel:true,source:'native_process_model_identity'};
 let pending,consoleOpen=false,menu=false,wizard=false,launched=false,toast=false,messageBox,state='running';
 const uiRef=tid=>'ui-'+tid.replace(/[^a-zA-Z0-9-]/g,'-');
 const element=(tid,allowed_actions=['click'],extra={})=>({tid,ref:uiRef(tid),signature:{tid},enabled:true,allowed_actions,...extra});
 const context=()=>({...node,tid:'body',verified:true,surface:wizard?'wizard':'graph',locked:false});
 const inventory=()=>{
  const progress_state={verified:true,state,terminal:state!=='running',can_cancel:state==='running',source:'native_progress_record'};
  const error=state==='failed';
  return {verified:consoleOpen,inventory_complete:true,root_id:'root',show_completed:true,node_context:context(),
   processes:launched?[
    {process_id:'1',record_id:'group',parent_id:null,rendered:true,expanded:true,children_loaded:true,
     progress_state,state:'pending_or_failed',error,...(error?{error_details:firebirdError}:{})},
    {process_id:'1.1',record_id:'child',parent_id:'1',rendered:true,process_tid:'child-row',caption:'Export',
     progress_state,state:'pending_or_failed',error,...(error?{error_details:firebirdError}:{}),
     owner:{verified:true,node_id:node.node_id,source:'native_process_model_identity'}},
   ]:[]};
 };
 const owner={tid:'a>Export',label:'Export'};
 const snapshot=withToast=>({origin:'https://example.test',loginom_build:'7.4.2',workflow_ref,
  dom_epoch:{document:'browser',revision:1},scan:{complete:true},geometry:{viewport:{width:1280,height:800}},
  navigation_context:{status:'observed'},prepared_node_context:context(),
  wizard:wizard?{status:'observed',stage:'done',root_tid:'W',owner_context:{status:'observed',
   node:owner,path:[...workflow_ref.navigation_path,owner,{tid:'settings',label:'Settings'}]}}:{status:'absent'},
  ui:{dialogs:toast?[{ref:'ui-toast',identity:{anchor_tid:'toast'},text:firebirdError,
   ...(withToast?{error_toast:{kind:'error',caption:'Export:',message:firebirdError,text:firebirdError,details:firebirdError}}:{})}]
   :messageBox?.ui.dialogs??[],
   messages:messageBox?.ui.messages??[],
   masks:[],truncated:{elements:false,dialogs:false,masks:false},elements:[
   element(toolbar),
   element(workflow_ref.prefix+';NavigationBar;NavigationPanel'),
   ...(consoleOpen?[element(grid,['right_click']),element(close),
    element('child-row',['right_click'],{process_row:{record_id:'child'}})]:[]),
   ...(menu?[element(filter,['click','press']),element(cancel,['cancel_process'],{process_menu:{cancellation:proof}})]:[]),
   element('body',['click'],{graph_node:{part:'body'},interaction:{state:'point_observed',point:{x:200,y:200}},
    bounding_box:{x:180,y:160,width:40,height:80}}),
   element('body;Setting',['begin_wizard'],{wizard_open:{node:{node_label:'Export'},workflow_path:workflow_ref.navigation_path}}),
   ...(wizard?[element('W;btnExecute',['execute_wizard'])]:[]),
   ...(toast&&withToast?[element('toast;p.h;close',['click'],{signature:{dialog_ref:'ui-toast'}})]:[]),
  ]}});
 const driver=nodeApplyDriverFactory({operation,now:Date.now,receiptOptions:()=>({}),
  onRecord:async event=>{
   records.push(structuredClone(event));
   if(event.phase==='node_server_stop_requested'&&!acknowledgeStop)return null;
   if(event.phase==='node_step_prepared')pending=event;
   return record(event);
  },
  execute:async code=>{
   const withToast=code.includes('"node_error_toast_observation":true');
   if(messageBox&&code.includes('function readBlockingWindows'))return {status:'observed',windows:[]};
   if(messageBox?.readDetail&&code.includes('"root_ref":'+JSON.stringify(messageBox.ui.dialogs[0].ref)))
    return messageBox.readDetail();
   if(code.includes('return {nativeProcesses,result}'))
    return {nativeProcesses:inventory(),result:{status:'SUCCEEDED',output:snapshot(withToast)}};
   if(code.includes('function readNodeProcesses'))return inventory();
   if(!pending)return {status:'SUCCEEDED',output:snapshot(withToast)};
   const step=pending;pending=null;
   const {verb,ref}=step.action;
   actions.push(step.action);
   const receipt={status:'SUCCEEDED',operation_id:step.internal_operation_id,action_key:'ui.act',effect_possible:true,cleanup_complete:true};
   if(verb==='reveal_prepared_node')return {...receipt,action_key:'node.viewport.reveal.internal',
    output:{verified:true,graph_unchanged:true,fully_visible:true,settings_applied:false,node}};
   if(ref===uiRef(toolbar))consoleOpen=true;
   if(ref===uiRef(close))consoleOpen=false;
   if(verb==='right_click')menu=true;
   if(verb==='press')menu=false;
   if(verb==='begin_wizard')wizard=true;
   if(verb==='execute_wizard'){wizard=false;launched=true;}
   if(verb==='cancel_process'){state='cancelled';menu=false;}
   if(ref===uiRef('toast;p.h;close'))toast=false;
   return receipt;
  }});
 const ctx={document_id:node.document_id,workflow_ref,node,deadline,stopSignal:controller.signal};
 await driver.openWizard(ctx);
 const launchedExecution=await driver.finish('execute',ctx);
 return {actions,records,run:()=>driver.waitExecution({...ctx,execution:launchedExecution.execution_group}),
  stop:()=>controller.abort(Error('User requested Stop')),
  showMessageBox:(ui,readDetail)=>{messageBox={ui,readDetail};},
  fail:({withToast=false}={})=>{state='failed';toast=withToast;},
  journal:()=>readFile(join(directory,'execution-events.jsonl'),'utf8')};
}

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
 assert.deepEqual([process.process_id,process.state,process.error],['1','pending_or_failed',true]);
 assert.equal(JSON.stringify(result).includes(databasePath),false);
 assert.equal(JSON.stringify(fixture.records).includes(databasePath),false,'onRecord received a database path');
 assert.equal((await fixture.journal()).includes(databasePath),false,'journal retained a database path');
});

test('warehouse export redacts an owned native error toast and still closes it',async t=>{
 const fixture=await executionFixture(t);
 fixture.fail({withToast:true});
 await assert.rejects(fixture.run(),error=>{
  assert.equal(error.nodeExecutionFailure?.code,'NODE_EXECUTION_FAILED');
  assert.equal(error.nodeExecutionFailure?.native.process_id,'1.1');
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
